#[path = "audio_format.rs"]
mod audio_format;

use super::{Asset, Kind, Result, MAX_AUDIO_BYTES, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES};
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
const MAX_AUDIO_TOTAL_BYTES: usize = 64 * 1024 * 1024;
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

fn audio_track_limit(kind: Kind) -> Result<usize> {
    match kind {
        Kind::Audio => Ok(1),
        Kind::Music => Ok(4),
        _ => Err("media_invalid_request"),
    }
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
        let suffix = selected.extension().and_then(|value| value.to_str());
        let audio_suffix = suffix.is_some_and(|value| {
            value.eq_ignore_ascii_case("wav") || value.eq_ignore_ascii_case("mp3")
        });
        let limit = if audio_suffix {
            MAX_AUDIO_BYTES
        } else {
            MAX_VIDEO_BYTES
        };
        let bytes = read_file(selected, limit)?;
        let (mime, kind) = inspect(&bytes)?;
        if kind == Kind::Audio || audio_suffix {
            let expected = extension(mime)?;
            if kind != Kind::Audio
                || !suffix.is_some_and(|value| value.eq_ignore_ascii_case(expected))
            {
                return Err("media_invalid_format");
            }
        }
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

    fn read_receipt(&self, kind: Kind, task: &str) -> Result<Option<Vec<u8>>> {
        let path = self.receipt_path(kind, task)?;
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("media_storage"),
            Ok(_) => {}
        }
        read_file(&path, 4096).map(Some)
    }

    pub(super) fn completed(&self, kind: Kind, task: &str) -> Result<Option<Asset>> {
        let Some(receipt) = self.read_receipt(kind, task)? else {
            return Ok(None);
        };
        let saved: Asset = serde_json::from_slice(&receipt).map_err(|_| "media_asset_corrupt")?;
        let (asset, _) = self.read(&saved.id)?;
        let matches_kind = match kind {
            Kind::Image => matches!(
                asset.mime.as_str(),
                "image/png" | "image/jpeg" | "image/webp"
            ),
            Kind::Video => asset.mime == "video/mp4",
            Kind::Audio | Kind::Music => matches!(asset.mime.as_str(), "audio/wav" | "audio/mpeg"),
        };
        if saved != asset || !matches_kind {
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

    pub(super) fn completed_audio(&self, kind: Kind, task: &str) -> Result<Option<Vec<Asset>>> {
        let limit = audio_track_limit(kind)?;
        let Some(receipt) = self.read_receipt(kind, task)? else {
            return Ok(None);
        };
        let assets: Vec<Asset> =
            serde_json::from_slice(&receipt).map_err(|_| "media_asset_corrupt")?;
        if assets.is_empty() || assets.len() > limit {
            return Err("media_asset_corrupt");
        }
        let mut total = 0;
        for asset in &assets {
            if asset.bytes == 0
                || asset.bytes > MAX_AUDIO_BYTES as u64
                || !matches!(asset.mime.as_str(), "audio/wav" | "audio/mpeg")
            {
                return Err("media_asset_corrupt");
            }
            total += asset.bytes;
        }
        if total > MAX_AUDIO_TOTAL_BYTES as u64 {
            return Err("media_asset_corrupt");
        }
        for saved in &assets {
            let (asset, _) = self.read(&saved.id).map_err(|_| "media_asset_corrupt")?;
            if &asset != saved {
                return Err("media_asset_corrupt");
            }
        }
        Ok(Some(assets))
    }

    pub(super) fn save_audio(
        &self,
        kind: Kind,
        task: &str,
        tracks: &[Vec<u8>],
    ) -> Result<Vec<Asset>> {
        let limit = audio_track_limit(kind)?;
        if tracks.is_empty() || tracks.len() > limit {
            return Err("media_invalid_request");
        }
        let mut total = 0;
        for track in tracks {
            if track.len() > MAX_AUDIO_BYTES {
                return Err("media_too_large");
            }
            total += track.len();
        }
        if total > MAX_AUDIO_TOTAL_BYTES {
            return Err("media_too_large");
        }
        let _guard = PUBLISH.lock();
        if let Some(assets) = self.completed_audio(kind, task)? {
            return Ok(assets);
        }
        let assets = tracks
            .iter()
            .map(|bytes| self.save(bytes, Some(Kind::Audio)))
            .collect::<Result<Vec<_>>>()?;
        let receipt = serde_json::to_vec(&assets).map_err(|_| "media_storage")?;
        // Publish one ordered Asset list only after every immutable track is durable.
        // An interrupted attempt can safely reuse assets without a visible receipt.
        atomic_write(&self.receipt_path(kind, task)?, &receipt)?;
        Ok(assets)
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

#[path = "movie.rs"]
pub(crate) mod movie;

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
    publish(&staged, destination)
}

fn publish(staged: &StagedFile, destination: &Path) -> Result<()> {
    #[cfg(unix)]
    let parent = destination.parent().ok_or("media_invalid_path")?;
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
        "audio/wav" => Ok("wav"),
        "audio/mpeg" => Ok("mp3"),
        _ => Err("media_invalid_format"),
    }
}

fn export_destination(selected: &Path, extension: &str) -> Result<PathBuf> {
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
    Ok(parent.join(filename))
}

pub(super) fn export(selected: &Path, extension: &str, bytes: &[u8]) -> Result<()> {
    let destination = export_destination(selected, extension)?;
    if matches!(extension, "wav" | "mp3") || audio_format::is_candidate(bytes) {
        let (mime, kind) = inspect(bytes)?;
        if kind != Kind::Audio || self::extension(mime)? != extension {
            return Err("media_invalid_format");
        }
    }
    atomic_write(&destination, bytes)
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
    if audio_format::is_candidate(bytes) {
        if bytes.len() > MAX_AUDIO_BYTES {
            return Err("media_too_large");
        }
        let mime = audio_format::inspect(bytes).ok_or("media_invalid_format")?;
        return Ok((mime, Kind::Audio));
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

#[cfg(test)]
mod audio_tests {
    use super::audio_format::fixtures;
    use super::*;

    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new() -> Self {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target/media-tests")
                .join(Uuid::new_v4().to_string());
            fs::create_dir_all(&root).unwrap();
            Self(root)
        }

        fn store(&self) -> MediaStore {
            MediaStore::at_home(self.0.clone(), "audio@example.invalid").unwrap()
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn png() -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(1, 1)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    fn mp4() -> Vec<u8> {
        fn atom(name: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
            let mut result = ((bytes.len() + 8) as u32).to_be_bytes().to_vec();
            result.extend(name);
            result.extend(bytes);
            result
        }
        let mut bytes = atom(b"ftyp", b"isom\0\0\0\0");
        bytes.extend(atom(
            b"moov",
            &atom(
                b"trak",
                &atom(b"mdia", &atom(b"hdlr", b"\0\0\0\0\0\0\0\0vide")),
            ),
        ));
        bytes.extend(atom(b"mdat", b"fixture"));
        bytes
    }

    #[test]
    fn wav_and_mp3_import_save_read_export_keep_validated_mime_and_original_bytes() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for (suffix, mime, bytes) in [
            ("wav", "audio/wav", fixtures::wav()),
            ("mp3", "audio/mpeg", fixtures::mp3()),
        ] {
            assert_eq!(inspect(&bytes), Ok((mime, Kind::Audio)));
            assert_eq!(extension(mime), Ok(suffix));
            let source = sandbox.0.join(format!("input.{}", suffix.to_uppercase()));
            fs::write(&source, &bytes).unwrap();
            let imported = store.import(&source).unwrap();
            assert_eq!(imported.mime, mime);
            assert_eq!(imported.bytes, bytes.len() as u64);
            assert_eq!(store.save(&bytes, Some(Kind::Audio)).unwrap(), imported);
            assert_eq!(store.read(&imported.id).unwrap(), (imported, bytes.clone()));
            let destination = sandbox.0.join(format!("output.{}", suffix.to_uppercase()));
            export(&destination, suffix, &bytes).unwrap();
            export(&destination, suffix, &bytes).unwrap();
            assert_eq!(fs::read(&destination).unwrap(), bytes);
        }
    }

    #[test]
    fn audio_import_requires_a_matching_extension_without_publishing_rejected_assets() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for (name, bytes) in [
            ("wav.mp3", fixtures::wav()),
            ("mp3.wav", fixtures::mp3()),
            ("audio.html", fixtures::wav()),
            ("no_extension", fixtures::mp3()),
            ("image.wav", png()),
            ("video.mp3", mp4()),
        ] {
            let path = sandbox.0.join(name);
            fs::write(&path, &bytes).unwrap();
            assert_eq!(store.import(&path), Err("media_invalid_format"), "{name}");
        }
        assert!(!sandbox.0.join("canvas-media").exists());
        let image = sandbox.0.join("legacy-image.html");
        fs::write(&image, png()).unwrap();
        assert_eq!(store.import(&image).unwrap().mime, "image/png");
    }

    #[test]
    fn audio_exports_revalidate_bytes_and_do_not_replace_existing_files_on_failure() {
        let sandbox = Sandbox::new();
        let destination = sandbox.0.join("chosen.wav");
        fs::write(&destination, b"existing").unwrap();
        for bytes in [fixtures::mp3(), png(), b"RIFFxxxxWAVEfake".to_vec()] {
            assert_eq!(
                export(&destination, "wav", &bytes),
                Err("media_invalid_format")
            );
            assert_eq!(fs::read(&destination).unwrap(), b"existing");
        }
        for (name, suffix, bytes, error) in [
            (
                "wrong.mp3",
                "wav",
                fixtures::wav(),
                "media_export_extension",
            ),
            (
                "wrong.wav",
                "mp3",
                fixtures::mp3(),
                "media_export_extension",
            ),
            ("wrong.png", "png", fixtures::wav(), "media_invalid_format"),
            ("wrong.mp4", "mp4", fixtures::mp3(), "media_invalid_format"),
            (
                "unsafe.html",
                "wav",
                fixtures::wav(),
                "media_export_extension",
            ),
            (
                "stream:unsafe.wav",
                "wav",
                fixtures::wav(),
                "media_export_extension",
            ),
        ] {
            let path = sandbox.0.join(name);
            assert_eq!(export(&path, suffix, &bytes), Err(error));
            assert!(!path.exists());
        }
    }

    #[test]
    fn audio_kind_is_checked_when_saving_assets() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for bytes in [fixtures::wav(), fixtures::mp3()] {
            for kind in [Kind::Image, Kind::Video] {
                assert_eq!(store.save(&bytes, Some(kind)), Err("media_invalid_format"));
            }
        }
        for bytes in [png(), mp4()] {
            assert_eq!(
                store.save(&bytes, Some(Kind::Audio)),
                Err("media_invalid_format")
            );
        }
        assert!(!sandbox.0.join("canvas-media").exists());
    }

    #[test]
    fn audio_limit_is_enforced_for_inspection_save_import_export_and_read() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let fmt = fixtures::chunk(b"fmt ", &fixtures::pcm_format(1, 16_000, 16));
        let samples = vec![0; MAX_AUDIO_BYTES - 44];
        let limit = fixtures::riff(&[fmt, fixtures::chunk(b"data", &samples)]);
        assert_eq!(limit.len(), MAX_AUDIO_BYTES);
        assert_eq!(inspect(&limit), Ok(("audio/wav", Kind::Audio)));
        let asset = store.save(&limit, Some(Kind::Audio)).unwrap();
        assert_eq!(store.read(&asset.id).unwrap().1.len(), MAX_AUDIO_BYTES);
        for mut bytes in [limit, fixtures::mp3()] {
            bytes.resize(MAX_AUDIO_BYTES + 2, 0);
            assert_eq!(inspect(&bytes), Err("media_too_large"));
            assert_eq!(
                store.save(&bytes, Some(Kind::Audio)),
                Err("media_too_large")
            );
            let source = sandbox.0.join("oversized.wav");
            fs::write(&source, &bytes).unwrap();
            assert_eq!(store.import(&source), Err("media_too_large"));
            let destination = sandbox.0.join("oversized-export.wav");
            assert_eq!(export(&destination, "wav", &bytes), Err("media_too_large"));
            assert!(!destination.exists());
            let id = digest(&bytes);
            fs::write(store.directory("assets").unwrap().join(&id), &bytes).unwrap();
            assert_eq!(store.read(&id), Err("media_too_large"));
        }
    }

    #[test]
    fn reads_reject_corrupt_audio_even_when_the_digest_matches() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for mut bytes in [fixtures::wav(), fixtures::mp3()] {
            bytes.pop();
            let id = digest(&bytes);
            fs::write(store.directory("assets").unwrap().join(&id), &bytes).unwrap();
            assert_eq!(store.read(&id), Err("media_invalid_format"));
        }
        let valid = fixtures::wav();
        let asset = store.save(&valid, Some(Kind::Audio)).unwrap();
        let path = store.directory("assets").unwrap().join(&asset.id);
        fs::write(&path, b"changed").unwrap();
        assert_eq!(store.read(&asset.id), Err("media_asset_corrupt"));
    }

    #[test]
    fn completed_receipts_require_the_exact_image_video_or_audio_kind() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "kind_receipt_fixture";
        let kinds = [Kind::Image, Kind::Video, Kind::Audio];
        for (actual, bytes) in [
            (Kind::Image, png()),
            (Kind::Video, mp4()),
            (Kind::Audio, fixtures::wav()),
            (Kind::Audio, fixtures::mp3()),
        ] {
            let asset = store.save(&bytes, Some(actual)).unwrap();
            let receipt = serde_json::to_vec(&asset).unwrap();
            for kind in kinds {
                fs::write(store.receipt_path(kind, task).unwrap(), &receipt).unwrap();
                if actual == kind {
                    assert_eq!(store.completed(kind, task).unwrap(), Some(asset.clone()));
                } else {
                    assert_eq!(store.completed(kind, task), Err("media_asset_corrupt"));
                }
            }
        }
    }

    #[test]
    fn audio_completed_retry_reuses_the_receipt_and_validates_its_metadata() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "audio_completion_fixture";
        assert_eq!(store.completed(Kind::Audio, task).unwrap(), None);
        let asset = store
            .save_completed(Kind::Audio, task, &fixtures::wav())
            .unwrap();
        assert_eq!(
            store
                .save_completed(Kind::Audio, task, &fixtures::mp3())
                .unwrap(),
            asset
        );
        assert_eq!(
            store.completed(Kind::Audio, task).unwrap(),
            Some(asset.clone())
        );
        let mut forged = asset;
        forged.mime = "video/mp4".into();
        fs::write(
            store.receipt_path(Kind::Audio, task).unwrap(),
            serde_json::to_vec(&forged).unwrap(),
        )
        .unwrap();
        assert_eq!(
            store.completed(Kind::Audio, task),
            Err("media_asset_corrupt")
        );
    }

    #[test]
    fn standard_image_and_video_completion_flows_remain_idempotent() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for (kind, bytes) in [(Kind::Image, png()), (Kind::Video, mp4())] {
            let task = "standard_completion_fixture";
            assert_eq!(store.completed(kind, task).unwrap(), None);
            let asset = store.save_completed(kind, task, &bytes).unwrap();
            assert_eq!(store.completed(kind, task).unwrap(), Some(asset.clone()));
            assert_eq!(store.save_completed(kind, task, b"retry").unwrap(), asset);
            assert_eq!(store.read(&asset.id).unwrap(), (asset, bytes));
        }
    }

    #[test]
    fn multi_audio_receipts_store_only_ordered_assets_and_keep_task_kinds_separate() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "shared_audio_music_task";
        let audio = [fixtures::wav()];
        let music = [
            fixtures::mp3(),
            fixtures::wav(),
            fixtures::mp3(),
            fixtures::wav(),
        ];
        for (kind, tracks) in [
            (Kind::Audio, audio.as_slice()),
            (Kind::Music, music.as_slice()),
        ] {
            assert_eq!(store.completed_audio(kind, task).unwrap(), None);
            let assets = store.save_audio(kind, task, tracks).unwrap();
            assert_eq!(assets.len(), tracks.len());
            for (asset, track) in assets.iter().zip(tracks) {
                assert_eq!(
                    store.read(&asset.id).unwrap(),
                    (asset.clone(), track.clone())
                );
            }
            assert_eq!(
                store.completed_audio(kind, task).unwrap(),
                Some(assets.clone())
            );
            let path = store.receipt_path(kind, task).unwrap();
            let json: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
            assert_eq!(json, serde_json::to_value(&assets).unwrap());
            assert!(json
                .as_array()
                .unwrap()
                .iter()
                .all(|asset| asset.as_object().unwrap().len() == 3));
            assert_eq!(
                store.save_audio(kind, task, &[fixtures::wav()]).unwrap(),
                assets
            );
        }
        assert_eq!(
            store
                .completed_audio(Kind::Audio, task)
                .unwrap()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            store
                .completed_audio(Kind::Music, task)
                .unwrap()
                .unwrap()
                .len(),
            4
        );
    }

    #[test]
    fn multi_audio_rejects_invalid_kinds_counts_and_task_ids() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        for kind in [Kind::Image, Kind::Video] {
            assert_eq!(
                store.completed_audio(kind, "fixture"),
                Err("media_invalid_request")
            );
            assert_eq!(
                store.save_audio(kind, "fixture", &[fixtures::wav()]),
                Err("media_invalid_request")
            );
        }
        for (kind, count) in [
            (Kind::Audio, 0),
            (Kind::Audio, 2),
            (Kind::Music, 0),
            (Kind::Music, 5),
        ] {
            assert_eq!(
                store.save_audio(kind, "count_fixture", &vec![fixtures::wav(); count]),
                Err("media_invalid_request")
            );
            assert_eq!(store.completed_audio(kind, "count_fixture").unwrap(), None);
        }
        for kind in [Kind::Audio, Kind::Music] {
            assert_eq!(
                store.completed_audio(kind, "../invalid"),
                Err("media_invalid_task_id")
            );
            assert_eq!(
                store.save_audio(kind, "../invalid", &[fixtures::wav()]),
                Err("media_invalid_task_id")
            );
        }
    }

    #[test]
    fn multi_audio_bounds_individual_and_combined_sizes_before_publishing() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        assert_eq!(
            store.save_audio(Kind::Music, "large_track", &[vec![0; MAX_AUDIO_BYTES + 1]]),
            Err("media_too_large")
        );
        let tracks = vec![vec![0; MAX_AUDIO_TOTAL_BYTES / 4 + 1]; 4];
        assert_eq!(
            store.save_audio(Kind::Music, "large_total", &tracks),
            Err("media_too_large")
        );
        assert!(!sandbox.0.join("canvas-media").exists());
        assert_eq!(
            store.save_audio(Kind::Audio, "empty_track", &[Vec::new()]),
            Err("media_too_large")
        );
        assert_eq!(
            store.completed_audio(Kind::Audio, "empty_track").unwrap(),
            None
        );
    }

    #[test]
    fn multi_audio_accepts_the_exact_combined_size_limit() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let fmt = fixtures::chunk(b"fmt ", &fixtures::pcm_format(1, 16_000, 16));
        let bytes = fixtures::riff(&[
            fmt,
            fixtures::chunk(b"data", &vec![0; MAX_AUDIO_TOTAL_BYTES / 4 - 44]),
        ]);
        assert_eq!(bytes.len() * 4, MAX_AUDIO_TOTAL_BYTES);
        let tracks = vec![bytes; 4];
        let assets = store
            .save_audio(Kind::Music, "exact_combined_limit", &tracks)
            .unwrap();
        assert_eq!(
            assets.iter().map(|asset| asset.bytes).sum::<u64>(),
            MAX_AUDIO_TOTAL_BYTES as u64
        );
        assert_eq!(
            store
                .completed_audio(Kind::Music, "exact_combined_limit")
                .unwrap(),
            Some(assets)
        );
    }

    #[test]
    fn multi_audio_rejects_broken_receipts_without_replacing_them_on_retry() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "corrupt_receipt";
        let tracks = [fixtures::wav(), fixtures::mp3()];
        let assets = store.save_audio(Kind::Music, task, &tracks).unwrap();
        let path = store.receipt_path(Kind::Music, task).unwrap();
        let mut forged_mime = assets[0].clone();
        forged_mime.mime = "video/mp4".into();
        let mut forged_size = assets[0].clone();
        forged_size.bytes += 1;
        let mut oversized = assets[0].clone();
        oversized.bytes = MAX_AUDIO_BYTES as u64 + 1;
        let mut missing = assets[0].clone();
        missing.id = "a".repeat(64);
        let mut traversal = assets[0].clone();
        traversal.id = "../private".into();
        let image = store.save(&png(), Some(Kind::Image)).unwrap();
        let mut extra_field = serde_json::to_value(&assets).unwrap();
        extra_field[0]["private"] = serde_json::json!("forged");
        for value in [
            serde_json::Value::Null,
            serde_json::json!({"assets": assets}),
            serde_json::to_value(&assets[0]).unwrap(),
            serde_json::json!([]),
            serde_json::to_value(vec![assets[0].clone(); 5]).unwrap(),
            serde_json::to_value(vec![forged_mime]).unwrap(),
            serde_json::to_value(vec![forged_size]).unwrap(),
            serde_json::to_value(vec![oversized]).unwrap(),
            serde_json::to_value(vec![missing]).unwrap(),
            serde_json::to_value(vec![traversal]).unwrap(),
            serde_json::to_value(vec![image]).unwrap(),
            extra_field,
        ] {
            let bytes = serde_json::to_vec(&value).unwrap();
            fs::write(&path, &bytes).unwrap();
            assert_eq!(
                store.completed_audio(Kind::Music, task),
                Err("media_asset_corrupt")
            );
            assert_eq!(
                store.save_audio(Kind::Music, task, &tracks),
                Err("media_asset_corrupt")
            );
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
        fs::write(&path, b"[truncated").unwrap();
        assert_eq!(
            store.completed_audio(Kind::Music, task),
            Err("media_asset_corrupt")
        );
        fs::write(&path, serde_json::to_vec(&assets).unwrap()).unwrap();
        let audio_path = store.receipt_path(Kind::Audio, task).unwrap();
        fs::write(audio_path, serde_json::to_vec(&assets).unwrap()).unwrap();
        assert_eq!(
            store.completed_audio(Kind::Audio, task),
            Err("media_asset_corrupt")
        );
        fs::write(
            store.directory("assets").unwrap().join(&assets[1].id),
            b"changed",
        )
        .unwrap();
        assert_eq!(
            store.completed_audio(Kind::Music, task),
            Err("media_asset_corrupt")
        );
    }

    #[test]
    fn multi_audio_rejects_receipt_totals_and_cross_account_tracks() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let other = MediaStore::at_home(sandbox.0.clone(), "other@example.invalid").unwrap();
        let asset = other.save(&fixtures::wav(), Some(Kind::Audio)).unwrap();
        let path = store.receipt_path(Kind::Music, "foreign").unwrap();
        fs::write(&path, serde_json::to_vec(&[asset.clone()]).unwrap()).unwrap();
        assert_eq!(
            store.completed_audio(Kind::Music, "foreign"),
            Err("media_asset_corrupt")
        );
        let mut large = asset;
        large.bytes = MAX_AUDIO_BYTES as u64;
        fs::write(&path, serde_json::to_vec(&vec![large; 4]).unwrap()).unwrap();
        assert_eq!(
            store.completed_audio(Kind::Music, "foreign"),
            Err("media_asset_corrupt")
        );
    }

    #[test]
    fn failed_multi_audio_saves_publish_no_partial_receipt_and_can_retry() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "retry_after_track_failure";
        for bad in [b"ID3forged".to_vec(), png(), mp4()] {
            assert_eq!(
                store.save_audio(Kind::Music, task, &[fixtures::wav(), bad]),
                Err("media_invalid_format")
            );
            assert_eq!(store.completed_audio(Kind::Music, task).unwrap(), None);
            assert!(!store.receipt_path(Kind::Music, task).unwrap().exists());
        }
        let expected = store
            .save_audio(Kind::Music, task, &[fixtures::wav(), fixtures::mp3()])
            .unwrap();
        assert_eq!(expected.len(), 2);
        assert_eq!(
            store.completed_audio(Kind::Music, task).unwrap(),
            Some(expected)
        );
        assert!(!fs::read_dir(store.directory("tasks").unwrap())
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".part")));
    }

    #[test]
    fn concurrent_multi_audio_retries_publish_one_complete_ordered_result() {
        let sandbox = Sandbox::new();
        let store = sandbox.store();
        let task = "concurrent_music_fixture";
        let barrier = std::sync::Barrier::new(2);
        let (first, second) = std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                barrier.wait();
                store
                    .save_audio(Kind::Music, task, &[fixtures::wav(), fixtures::mp3()])
                    .unwrap()
            });
            let second = scope.spawn(|| {
                barrier.wait();
                store
                    .save_audio(Kind::Music, task, &[fixtures::mp3(), fixtures::wav()])
                    .unwrap()
            });
            (first.join().unwrap(), second.join().unwrap())
        });
        assert_eq!(first, second);
        assert_eq!(first.len(), 2);
        assert_eq!(
            store.completed_audio(Kind::Music, task).unwrap(),
            Some(first)
        );
    }
}
