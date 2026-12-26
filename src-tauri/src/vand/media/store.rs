use super::{Asset, Kind, Result, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES};
use image::{ImageFormat, ImageReader, Limits};
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::fs::File;
use std::fs::{self, Metadata, OpenOptions};
use std::io::{Cursor, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const MAX_PIXELS: u64 = 16_777_216;
const MAX_DIMENSION: u32 = 8192;
// Publication only. No network operation holds this lock.
static PUBLISH: Mutex<()> = Mutex::new(());
#[cfg(test)]
pub(super) static TEST_HOME: Mutex<Option<PathBuf>> = Mutex::new(None);

#[derive(Clone)]
pub(super) struct MediaStore {
    home: PathBuf,
    scope: String,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn valid_asset_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

impl MediaStore {
    pub(super) fn for_account(email: &str) -> Result<Self> {
        #[cfg(test)]
        return Self::at_home(
            TEST_HOME.lock().clone().ok_or("media_test_home_unset")?,
            email,
        );
        #[cfg(not(test))]
        Self::at_home(crate::paths::app_home(), email)
    }

    pub(super) fn at_home(home: PathBuf, email: &str) -> Result<Self> {
        if email.is_empty() || email.len() > 320 || email.chars().any(char::is_control) {
            return Err("media_unauthorized");
        }
        Ok(Self {
            home,
            scope: digest(email.as_bytes()),
        })
    }

    fn directory(&self, name: &str) -> Result<PathBuf> {
        fs::create_dir_all(&self.home).map_err(|_| "media_storage")?;
        // app_home may be an explicitly configured portable location. Resolve it
        // once, then reject symlinks/junctions in all media-owned descendants.
        let home = fs::canonicalize(&self.home).map_err(|_| "media_storage")?;
        let root = child_directory(&home, "canvas-media")?;
        let account = child_directory(&root, &self.scope)?;
        child_directory(&account, name)
    }

    pub(super) fn read(&self, id: &str) -> Result<(Asset, Vec<u8>)> {
        if !valid_asset_id(id) {
            return Err("media_invalid_asset_id");
        }
        let bytes = read_file(&self.directory("assets")?.join(id), MAX_VIDEO_BYTES)?;
        if digest(&bytes) != id {
            return Err("media_asset_corrupt");
        }
        let (mime, _) = inspect(&bytes)?;
        let asset = Asset {
            id: id.into(),
            mime: mime.into(),
            bytes: bytes.len() as u64,
        };
        Ok((asset, bytes))
    }

    pub(super) fn import(&self, selected: &Path) -> Result<Asset> {
        if !selected.is_absolute() {
            return Err("media_invalid_path");
        }
        let bytes = read_file(selected, MAX_VIDEO_BYTES)?;
        self.save(&bytes, None)
    }

    pub(super) fn save(&self, bytes: &[u8], expected: Option<Kind>) -> Result<Asset> {
        let (mime, kind) = inspect(bytes)?;
        if expected.is_some_and(|expected| expected != kind) {
            return Err("media_invalid_format");
        }
        if kind == Kind::Image {
            // Parse and decode with explicit bounds before exposing imported or
            // downloaded raster data to the webview. Keep the original encoding.
            let format = image::guess_format(bytes).map_err(|_| "media_invalid_format")?;
            let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
            reader.limits(image_limits());
            reader.decode().map_err(|_| "media_invalid_format")?;
        }
        let asset = Asset {
            id: digest(bytes),
            mime: mime.into(),
            bytes: bytes.len() as u64,
        };
        let directory = self.directory("assets")?;
        atomic_write(&directory.join(&asset.id), bytes)?;
        Ok(asset)
    }

    fn receipt_path(&self, kind: Kind, task: &str) -> Result<PathBuf> {
        if !super::valid_task_id(task) {
            return Err("media_invalid_task_id");
        }
        let name = digest(format!("{}\0{task}", kind.name()).as_bytes());
        Ok(self.directory("tasks")?.join(format!("{name}.json")))
    }

    pub(super) fn completed(&self, kind: Kind, task: &str) -> Result<Option<Asset>> {
        let path = self.receipt_path(kind, task)?;
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("media_storage"),
            Ok(_) => {}
        }
        let saved: Asset =
            serde_json::from_slice(&read_file(&path, 4096)?).map_err(|_| "media_asset_corrupt")?;
        let (asset, _) = self.read(&saved.id)?;
        if saved != asset || (kind == Kind::Image) != asset.mime.starts_with("image/") {
            return Err("media_asset_corrupt");
        }
        Ok(Some(asset))
    }

    pub(super) fn save_completed(&self, kind: Kind, task: &str, bytes: &[u8]) -> Result<Asset> {
        let _guard = PUBLISH.lock();
        if let Some(asset) = self.completed(kind, task)? {
            return Ok(asset);
        }
        let asset = self.save(bytes, Some(kind))?;
        let receipt = serde_json::to_vec(&asset).map_err(|_| "media_storage")?;
        // The asset is durable before its small receipt becomes visible. A retry
        // after interruption reuses the content-addressed file.
        atomic_write(&self.receipt_path(kind, task)?, &receipt)?;
        Ok(asset)
    }
}

fn is_link(metadata: &Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Covers junctions and other reparse points as well as ordinary symlinks.
        return metadata.file_attributes() & 0x400 != 0;
    }
    #[cfg(not(windows))]
    false
}

fn child_directory(parent: &Path, name: &str) -> Result<PathBuf> {
    let path = parent.join(name);
    #[allow(unused_mut)]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(_) => return Err("media_storage"),
    }
    let metadata = fs::symlink_metadata(&path).map_err(|_| "media_storage")?;
    if is_link(&metadata) || !metadata.is_dir() {
        return Err("media_invalid_path");
    }
    let resolved = fs::canonicalize(&path).map_err(|_| "media_storage")?;
    if resolved.parent() != Some(parent) {
        return Err("media_invalid_path");
    }
    Ok(resolved)
}

fn safe_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    options
}

fn regular_metadata(path: &Path) -> Result<Metadata> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == ErrorKind::NotFound {
            "media_asset_not_found"
        } else {
            "media_storage"
        }
    })?;
    if is_link(&metadata) || !metadata.is_file() {
        return Err("media_invalid_path");
    }
    Ok(metadata)
}

fn read_file(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let before = regular_metadata(path)?;
    if before.len() > limit as u64 {
        return Err("media_too_large");
    }
    let file = safe_options()
        .read(true)
        .open(path)
        .map_err(|_| "media_storage")?;
    let opened = file.metadata().map_err(|_| "media_storage")?;
    if is_link(&opened) || !opened.is_file() {
        return Err("media_invalid_path");
    }
    if opened.len() > limit as u64 {
        return Err("media_too_large");
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "media_storage")?;
    if bytes.len() > limit {
        return Err("media_too_large");
    }
    Ok(bytes)
}

struct StagedFile(PathBuf);

impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn atomic_write(destination: &Path, bytes: &[u8]) -> Result<()> {
    let parent = destination.parent().ok_or("media_invalid_path")?;
    match fs::symlink_metadata(destination) {
        Ok(_) => {
            regular_metadata(destination)?;
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => return Err("media_storage"),
    }
    let staged = StagedFile(parent.join(format!(".{}.part", Uuid::new_v4())));
    let mut file = safe_options()
        .write(true)
        .create_new(true)
        .open(&staged.0)
        .map_err(|_| "media_storage")?;
    file.write_all(bytes).map_err(|_| "media_storage")?;
    file.sync_all().map_err(|_| "media_storage")?;
    drop(file);
    // Recheck after staging, before replacing an existing destination.
    match fs::symlink_metadata(destination) {
        Ok(_) => {
            regular_metadata(destination)?;
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => return Err("media_storage"),
    }
    replace(&staged.0, destination).map_err(|_| "media_storage")?;
    #[cfg(unix)]
    File::open(parent)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| "media_storage")?;
    Ok(())
}

#[cfg(not(windows))]
fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)
}

#[cfg(windows)]
fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let from: Vec<_> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(std::io::Error::other)
}

pub(super) fn extension(mime: &str) -> Result<&'static str> {
    match mime {
        "image/png" => Ok("png"),
        "image/jpeg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        "video/mp4" => Ok("mp4"),
        _ => Err("media_invalid_format"),
    }
}

pub(super) fn export(selected: &Path, extension: &str, bytes: &[u8]) -> Result<()> {
    if !selected.is_absolute() {
        return Err("media_invalid_path");
    }
    let filename = selected
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("media_invalid_path")?;
    let actual = selected
        .extension()
        .and_then(|value| value.to_str())
        .ok_or("media_export_extension")?;
    if filename
        .chars()
        .any(|ch| ch.is_control() || matches!(ch, ':' | '/' | '\\'))
        || (!actual.eq_ignore_ascii_case(extension)
            && !(extension == "jpg" && actual.eq_ignore_ascii_case("jpeg")))
    {
        return Err("media_export_extension");
    }
    let parent = fs::canonicalize(selected.parent().ok_or("media_invalid_path")?)
        .map_err(|_| "media_invalid_path")?;
    atomic_write(&parent.join(filename), bytes)
}

pub(super) fn inspect(bytes: &[u8]) -> Result<(&'static str, Kind)> {
    if bytes.is_empty() || bytes.len() > MAX_VIDEO_BYTES {
        return Err("media_too_large");
    }
    if let Ok(format) = image::guess_format(bytes) {
        let mime = match format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::WebP => "image/webp",
            _ => return Err("media_invalid_format"),
        };
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err("media_too_large");
        }
        let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
        reader.limits(image_limits());
        let (width, height) = reader
            .into_dimensions()
            .map_err(|_| "media_invalid_format")?;
        if width == 0
            || height == 0
            || width > MAX_DIMENSION
            || height > MAX_DIMENSION
            || u64::from(width) * u64::from(height) > MAX_PIXELS
        {
            return Err("media_image_dimensions");
        }
        return Ok((mime, Kind::Image));
    }
    if is_mp4_video(bytes) {
        return Ok(("video/mp4", Kind::Video));
    }
    Err("media_invalid_format")
}

fn image_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(128 * 1024 * 1024);
    limits
}

// Inspect the ISO BMFF container, including an actual video handler. An MP4
// extension, an audio-only file or a bare ftyp signature is insufficient.
fn boxes(mut bytes: &[u8]) -> Option<Vec<(&[u8], &[u8])>> {
    let mut boxes = Vec::new();
    while !bytes.is_empty() {
        if bytes.len() < 8 || boxes.len() >= 4096 {
            return None;
        }
        let short_size = u32::from_be_bytes(bytes[..4].try_into().ok()?) as usize;
        let (size, header) = match short_size {
            0 => (bytes.len(), 8),
            1 => (
                usize::try_from(u64::from_be_bytes(bytes.get(8..16)?.try_into().ok()?)).ok()?,
                16,
            ),
            size => (size, 8),
        };
        if size < header || size > bytes.len() {
            return None;
        }
        boxes.push((&bytes[4..8], &bytes[header..size]));
        bytes = &bytes[size..];
    }
    Some(boxes)
}

fn is_mp4_video(bytes: &[u8]) -> bool {
    let Some(top) = boxes(bytes) else {
        return false;
    };
    let valid_brand = top.iter().any(|(name, payload)| {
        *name == b"ftyp"
            && payload.len() >= 8
            && matches!(
                &payload[..4],
                b"isom"
                    | b"iso2"
                    | b"iso3"
                    | b"iso4"
                    | b"iso5"
                    | b"iso6"
                    | b"avc1"
                    | b"mp41"
                    | b"mp42"
                    | b"M4V "
                    | b"dash"
            )
    });
    valid_brand
        && top
            .iter()
            .any(|(name, payload)| *name == b"mdat" && !payload.is_empty())
        && top
            .iter()
            .filter(|(name, _)| *name == b"moov")
            .any(|(_, moov)| {
                boxes(moov)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|(name, _)| *name == b"trak")
                    .any(|(_, trak)| {
                        boxes(trak)
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|(name, _)| *name == b"mdia")
                            .any(|(_, mdia)| {
                                boxes(mdia).unwrap_or_default().into_iter().any(
                                    |(name, payload)| {
                                        name == b"hdlr" && payload.get(8..12) == Some(b"vide")
                                    },
                                )
                            })
                    })
            })
}
