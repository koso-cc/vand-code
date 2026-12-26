//! Cross-platform file handle verification keeps directories and files in place
//! while previewing and applying a V& Team integration batch.
use super::{Result, MAX_FILE_BYTES};
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, Write as _};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub(super) fn path_allowed(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && path.split('/').count() <= 32
        && !path.contains(['\\', ':', '<', '>', '"', '|', '?', '*', '~'])
        && !path.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        && path.split('/').all(|part| {
            let name = part.to_ascii_lowercase();
            let stem = name.split('.').next().unwrap_or("").trim_end();
            !part.is_empty()
                && !part.ends_with(['.', ' '])
                && !matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
                && !["com", "lpt"].iter().any(|prefix| {
                    stem.strip_prefix(*prefix).is_some_and(|n| {
                        matches!(
                            n,
                            "0" | "1"
                                | "2"
                                | "3"
                                | "4"
                                | "5"
                                | "6"
                                | "7"
                                | "8"
                                | "9"
                                | "¹"
                                | "²"
                                | "³"
                        )
                    })
                })
        })
}

pub(super) fn sensitive(path: &str) -> bool {
    path.split('/').any(|part| {
        let name = part.to_ascii_lowercase();
        matches!(
            name.as_str(),
            ".git"
                | ".gitmodules"
                | ".gitattributes"
                | ".hg"
                | ".svn"
                | ".ssh"
                | ".aws"
                | ".gnupg"
                | ".codex"
                | ".claude"
                | ".vand-code"
                | ".npmrc"
                | ".netrc"
                | ".pypirc"
                | ".docker"
                | ".kube"
                | ".mcp.json"
                | "auth.json"
                | "credentials"
                | "credentials.json"
                | "secrets"
                | "secrets.json"
                | "secret.json"
                | "shadow"
        ) || name.starts_with(".env")
            || name.starts_with("id_rsa")
            || name.starts_with("id_ed25519")
            || name.starts_with("id_ecdsa")
            || [".key", ".pem", ".p12", ".pfx", ".ppk", ".jks"]
                .iter()
                .any(|ext| name.ends_with(*ext))
    })
}

fn optional_file(file: std::io::Result<File>) -> Result<Option<File>> {
    match file {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err("io"),
    }
}

fn read_bytes(file: &mut File, limit: usize) -> Result<Vec<u8>> {
    if file.metadata().map_err(|_| "io")?.len() > limit as u64 {
        return Err("limit");
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "io")?;
    if bytes.len() > limit {
        return Err("limit");
    }
    super::validate_text(&bytes)?;
    Ok(bytes)
}

fn write_bytes(file: &mut File, bytes: &[u8]) -> Result<()> {
    file.rewind()
        .and_then(|_| file.write_all(bytes))
        .and_then(|_| file.set_len(bytes.len() as u64))
        .and_then(|_| file.sync_all())
        .map_err(|_| "io")
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        FileDispositionInfo, GetDriveTypeW, GetFileInformationByHandle, SetFileInformationByHandle,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    };

    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
    pub(in super::super) struct Identity([u32; 5]);

    fn file_info(file: &File, directory: bool) -> Result<BY_HANDLE_FILE_INFORMATION> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the file and output struct are valid throughout this call.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "io")?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != directory
            || (!directory && info.nNumberOfLinks != 1)
            || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
        {
            return Err("unsupported");
        }
        Ok(info)
    }

    fn identity(info: &BY_HANDLE_FILE_INFORMATION) -> Identity {
        Identity([
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
            info.ftCreationTime.dwHighDateTime,
            info.ftCreationTime.dwLowDateTime,
        ])
    }

    fn directory(path: &Path, delete: bool) -> Result<Option<(File, Identity)>> {
        let file = OpenOptions::new()
            .access_mode(
                FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0 | if delete { 0x10000 } else { 0 },
            )
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path);
        let Some(file) = optional_file(file)? else {
            return Ok(None);
        };
        let id = identity(&file_info(&file, true)?);
        Ok(Some((file, id)))
    }

    pub(in super::super) struct Root {
        pub(in super::super) path: PathBuf,
        pub(in super::super) ids: Vec<Identity>,
        _locks: Vec<File>,
    }

    impl Root {
        pub(in super::super) fn open(path: &Path) -> Result<Self> {
            super::super::super::local(path)?;
            let raw = super::super::super::plain_path(path)?;
            if raw.as_bytes().get(1..3) != Some(b":/") {
                return Err("location");
            }
            let drive: Vec<u16> = raw[..3]
                .replace('/', "\\")
                .encode_utf16()
                .chain([0])
                .collect();
            // SAFETY: the drive root is a NUL-terminated UTF-16 string.
            let drive_type = unsafe { GetDriveTypeW(windows::core::PCWSTR(drive.as_ptr())) };
            if !matches!(drive_type, 2 | 3 | 6) {
                return Err("location");
            }
            let ancestors: Vec<_> = path.ancestors().filter(|p| p.has_root()).collect();
            let mut ids = Vec::new();
            let mut locks = Vec::new();
            for part in ancestors.into_iter().rev() {
                let (file, id) = directory(part, false)?.ok_or("location")?;
                ids.push(id);
                locks.push(file);
            }
            let path = path.canonicalize().map_err(|_| "location")?;
            Ok(Self {
                path,
                ids,
                _locks: locks,
            })
        }
    }

    #[derive(Debug, PartialEq, Eq, Serialize)]
    pub(in super::super) struct Snapshot {
        pub(in super::super) bytes: Option<Vec<u8>>,
        directories: Vec<Identity>,
        file: Option<(Identity, u32, u32, u32)>,
    }

    pub(in super::super) struct CheckedFile {
        pub(in super::super) snapshot: Snapshot,
        file: Option<File>,
        _directories: Vec<File>,
    }

    fn leaf_options(write: bool, delete: bool) -> OpenOptions {
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(write)
            .access_mode(
                0x8000_0000
                    | if write { 0x4000_0000 } else { 0 }
                    | if delete { 0x10000 } else { 0 },
            )
            .share_mode(if write || delete {
                0
            } else {
                FILE_SHARE_READ.0
            })
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0);
        options
    }

    pub(in super::super) fn marker(path: &Path) -> Result<File> {
        let file = leaf_options(false, false)
            .open(path)
            .map_err(|_| "register")?;
        file_info(&file, false)?;
        Ok(file)
    }

    impl CheckedFile {
        pub(in super::super) fn read(root: &Root, relative: &str) -> Result<Self> {
            Self::open(root, relative, false, false)
        }

        fn open(root: &Root, relative: &str, write: bool, delete: bool) -> Result<Self> {
            if !path_allowed(relative) || sensitive(relative) {
                return Err("unsupported");
            }
            let mut path = root.path.clone();
            let mut parts = relative.split('/').peekable();
            let mut directories = Vec::new();
            let mut ids = Vec::new();
            let mut file = None;
            while let Some(part) = parts.next() {
                path.push(part);
                if parts.peek().is_none() {
                    file = optional_file(leaf_options(write, delete).open(&path))?;
                } else if let Some((handle, id)) = directory(&path, false)? {
                    match fs::symlink_metadata(path.join(".git")) {
                        Err(e) if e.kind() == ErrorKind::NotFound => {}
                        _ => return Err("unsupported"),
                    }
                    directories.push(handle);
                    ids.push(id);
                } else {
                    break;
                }
            }
            let mut snapshot = Snapshot {
                bytes: None,
                directories: ids,
                file: None,
            };
            if let Some(handle) = file.as_mut() {
                let info = file_info(handle, false)?;
                snapshot.file = Some((
                    identity(&info),
                    info.ftLastWriteTime.dwHighDateTime,
                    info.ftLastWriteTime.dwLowDateTime,
                    info.dwFileAttributes,
                ));
                snapshot.bytes = Some(read_bytes(handle, MAX_FILE_BYTES)?);
            }
            Ok(Self {
                snapshot,
                file,
                _directories: directories,
            })
        }
    }

    fn set_delete(file: &File, delete: bool) -> Result<()> {
        let info = FILE_DISPOSITION_INFO {
            DeleteFile: delete.into(),
        };
        // SAFETY: the exclusive handle refers to the file checked during preflight.
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        }
        .map_err(|_| "io")
    }

    pub(in super::super) struct Write<'a> {
        pub(in super::super) path: &'a str,
        pub(in super::super) before: &'a Snapshot,
        pub(in super::super) after: Option<&'a [u8]>,
    }

    struct Edit<'a> {
        change: Write<'a>,
        checked: CheckedFile,
        modified: Option<SystemTime>,
        touched: bool,
    }

    impl<'a> Edit<'a> {
        fn prepare(root: &Root, change: Write<'a>) -> Result<Self> {
            let checked = CheckedFile::open(
                root,
                change.path,
                change.after.is_some(),
                change.after.is_none(),
            )?;
            if checked.snapshot != *change.before {
                return Err("changed");
            }
            let modified = match checked.file.as_ref() {
                Some(file) => Some(
                    file.metadata()
                        .and_then(|m| m.modified())
                        .map_err(|_| "io")?,
                ),
                None => None,
            };
            Ok(Self {
                change,
                checked,
                modified,
                touched: false,
            })
        }

        fn apply(&mut self, root: &Root, created: &mut Vec<(PathBuf, File)>) -> Result<()> {
            if self.checked.file.is_none() {
                let mut path = root.path.clone();
                let mut parts = self.change.path.split('/').enumerate().peekable();
                while let Some((index, part)) = parts.next() {
                    path.push(part);
                    if parts.peek().is_some()
                        && index >= self.change.before.directories.len()
                        && !created.iter().any(|(dir, _)| dir == &path)
                    {
                        fs::create_dir(&path).map_err(|_| "changed")?;
                        match directory(&path, true) {
                            Ok(Some((handle, _))) => created.push((path.clone(), handle)),
                            _ => return Err("incomplete"),
                        }
                    }
                }
                self.checked.file = Some(
                    leaf_options(true, true)
                        .create_new(true)
                        .open(&path)
                        .map_err(|_| "changed")?,
                );
                self.touched = true;
            }
            let file = self.checked.file.as_mut().ok_or("changed")?;
            if let Some(bytes) = self.change.after {
                self.touched = true;
                write_bytes(file, bytes)
            } else {
                set_delete(file, true)?;
                self.touched = true;
                Ok(())
            }
        }

        fn compensate(&mut self) -> Result<()> {
            if !self.touched {
                return Ok(());
            }
            let file = self.checked.file.as_mut().ok_or("io")?;
            match (&self.change.before.bytes, self.change.after) {
                (None, _) => set_delete(file, true),
                (Some(_), None) => set_delete(file, false),
                (Some(bytes), Some(_)) => {
                    write_bytes(file, bytes)?;
                    file.set_modified(self.modified.ok_or("io")?)
                        .map_err(|_| "io")
                }
            }
        }
    }

    pub(in super::super) fn apply<'a>(
        root: &Root,
        writes: impl IntoIterator<Item = Write<'a>>,
        before_write: impl FnOnce() -> Result<()>,
        check_step: impl Fn(usize) -> Result<()>,
    ) -> Result<()> {
        let mut edits = writes
            .into_iter()
            .map(|change| Edit::prepare(root, change))
            .collect::<Result<Vec<_>>>()?;
        before_write()?;
        let mut created = Vec::new();
        let result = edits.iter_mut().enumerate().try_for_each(|(index, edit)| {
            check_step(index)?;
            edit.apply(root, &mut created)
        });
        if let Err(mut error) = result {
            for edit in edits.iter_mut().rev() {
                if edit.compensate().is_err() {
                    error = "incomplete";
                }
            }
            drop(edits);
            for (_, handle) in created.into_iter().rev() {
                if set_delete(&handle, true).is_err() {
                    error = "incomplete";
                }
            }
            return Err(error);
        }
        Ok(())
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
    pub(in super::super) struct Identity([u64; 4]);

    fn file_meta(file: &File, is_dir: bool) -> Result<fs::Metadata> {
        let meta = file.metadata().map_err(|_| "io")?;
        if meta.file_type().is_symlink()
            || meta.is_dir() != is_dir
            || (!is_dir && meta.nlink() != 1)
            || meta.ino() == 0
        {
            return Err("unsupported");
        }
        Ok(meta)
    }

    fn identity(meta: &fs::Metadata) -> Identity {
        Identity([
            meta.dev(),
            meta.ino(),
            meta.ctime() as u64,
            meta.ctime_nsec() as u64,
        ])
    }

    fn directory(path: &Path) -> Result<Option<(File, Identity)>> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
            .open(path);
        let Some(file) = optional_file(file)? else {
            return Ok(None);
        };
        let id = identity(&file_meta(&file, true)?);
        Ok(Some((file, id)))
    }

    fn leaf_options(write: bool) -> OpenOptions {
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(write)
            .custom_flags(libc::O_NOFOLLOW);
        options
    }

    pub(in super::super) struct Root {
        pub(in super::super) path: PathBuf,
        pub(in super::super) ids: Vec<Identity>,
        _locks: Vec<File>,
    }

    impl Root {
        pub(in super::super) fn open(path: &Path) -> Result<Self> {
            super::super::super::local(path)?;
            let raw = super::super::super::plain_path(path)?;
            if !raw.starts_with('/') || raw.starts_with("//") {
                return Err("location");
            }
            let ancestors: Vec<_> = path.ancestors().filter(|p| p.has_root()).collect();
            let mut ids = Vec::new();
            let mut locks = Vec::new();
            for part in ancestors.into_iter().rev() {
                let (file, id) = directory(part)?.ok_or("location")?;
                ids.push(id);
                locks.push(file);
            }
            let path = path.canonicalize().map_err(|_| "location")?;
            Ok(Self {
                path,
                ids,
                _locks: locks,
            })
        }
    }

    #[derive(Debug, PartialEq, Eq, Serialize)]
    pub(in super::super) struct Snapshot {
        pub(in super::super) bytes: Option<Vec<u8>>,
        directories: Vec<Identity>,
        file: Option<(Identity, i64, i64, u32)>,
    }

    pub(in super::super) struct CheckedFile {
        pub(in super::super) snapshot: Snapshot,
        file: Option<File>,
        _directories: Vec<File>,
    }

    pub(in super::super) fn marker(path: &Path) -> Result<File> {
        let file = leaf_options(false).open(path).map_err(|_| "register")?;
        file_meta(&file, false)?;
        Ok(file)
    }

    impl CheckedFile {
        pub(in super::super) fn read(root: &Root, relative: &str) -> Result<Self> {
            Self::open(root, relative, false)
        }

        fn open(root: &Root, relative: &str, write: bool) -> Result<Self> {
            if !path_allowed(relative) || sensitive(relative) {
                return Err("unsupported");
            }
            let mut path = root.path.clone();
            let mut parts = relative.split('/').peekable();
            let mut directories = Vec::new();
            let mut ids = Vec::new();
            let mut file = None;
            while let Some(part) = parts.next() {
                path.push(part);
                if parts.peek().is_none() {
                    file = optional_file(leaf_options(write).open(&path))?;
                } else if let Some((handle, id)) = directory(&path)? {
                    match fs::symlink_metadata(path.join(".git")) {
                        Err(e) if e.kind() == ErrorKind::NotFound => {}
                        _ => return Err("unsupported"),
                    }
                    directories.push(handle);
                    ids.push(id);
                } else {
                    break;
                }
            }
            let mut snapshot = Snapshot {
                bytes: None,
                directories: ids,
                file: None,
            };
            if let Some(handle) = file.as_mut() {
                let meta = file_meta(handle, false)?;
                snapshot.file = Some((
                    identity(&meta),
                    meta.mtime(),
                    meta.mtime_nsec(),
                    meta.mode() & 0o7777,
                ));
                snapshot.bytes = Some(read_bytes(handle, MAX_FILE_BYTES)?);
            }
            Ok(Self {
                snapshot,
                file,
                _directories: directories,
            })
        }
    }

    fn remove_verified(path: &Path, expected: &File) -> Result<()> {
        let exp = expected.metadata().map_err(|_| "io")?;
        let cur = fs::symlink_metadata(path).map_err(|_| "changed")?;
        if cur.file_type().is_symlink() || cur.dev() != exp.dev() || cur.ino() != exp.ino() {
            return Err("changed");
        }
        fs::remove_file(path).map_err(|_| "io")
    }

    pub(in super::super) struct Write<'a> {
        pub(in super::super) path: &'a str,
        pub(in super::super) before: &'a Snapshot,
        pub(in super::super) after: Option<&'a [u8]>,
    }

    struct Edit<'a> {
        change: Write<'a>,
        target_path: PathBuf,
        checked: CheckedFile,
        modified: Option<SystemTime>,
        mode: Option<u32>,
        touched: bool,
    }

    impl<'a> Edit<'a> {
        fn prepare(root: &Root, change: Write<'a>) -> Result<Self> {
            let checked = CheckedFile::open(root, change.path, change.after.is_some())?;
            if checked.snapshot != *change.before {
                return Err("changed");
            }
            let (modified, mode) = match checked.file.as_ref() {
                Some(file) => {
                    let meta = file.metadata().map_err(|_| "io")?;
                    (
                        Some(meta.modified().map_err(|_| "io")?),
                        Some(meta.mode() & 0o7777),
                    )
                }
                None => (None, None),
            };
            Ok(Self {
                target_path: root.path.join(change.path),
                change,
                checked,
                modified,
                mode,
                touched: false,
            })
        }

        fn apply(&mut self, root: &Root, created: &mut Vec<(PathBuf, File)>) -> Result<()> {
            if self.checked.file.is_none() {
                let mut path = root.path.clone();
                let mut parts = self.change.path.split('/').enumerate().peekable();
                while let Some((index, part)) = parts.next() {
                    path.push(part);
                    if parts.peek().is_some()
                        && index >= self.change.before.directories.len()
                        && !created.iter().any(|(dir, _)| dir == &path)
                    {
                        fs::create_dir(&path).map_err(|_| "changed")?;
                        match directory(&path) {
                            Ok(Some((handle, _))) => created.push((path.clone(), handle)),
                            _ => return Err("incomplete"),
                        }
                    }
                }
                self.checked.file = Some(
                    leaf_options(true)
                        .create_new(true)
                        .open(&path)
                        .map_err(|_| "changed")?,
                );
                self.touched = true;
            }
            if let Some(bytes) = self.change.after {
                let file = self.checked.file.as_mut().ok_or("changed")?;
                self.touched = true;
                write_bytes(file, bytes)
            } else {
                let file = self.checked.file.as_ref().ok_or("changed")?;
                remove_verified(&self.target_path, file)?;
                self.touched = true;
                Ok(())
            }
        }

        fn compensate(&mut self) -> Result<()> {
            if !self.touched {
                return Ok(());
            }
            match (&self.change.before.bytes, self.change.after) {
                (None, _) => {
                    let file = self.checked.file.as_ref().ok_or("io")?;
                    remove_verified(&self.target_path, file)
                }
                (Some(bytes), None) => {
                    let mut file = leaf_options(true)
                        .create_new(true)
                        .open(&self.target_path)
                        .map_err(|_| "io")?;
                    write_bytes(&mut file, bytes)?;
                    if let Some(mode) = self.mode {
                        let _ = file.set_permissions(fs::Permissions::from_mode(mode));
                    }
                    if let Some(modified) = self.modified {
                        let _ = file.set_modified(modified);
                    }
                    self.checked.file = Some(file);
                    Ok(())
                }
                (Some(bytes), Some(_)) => {
                    let file = self.checked.file.as_mut().ok_or("io")?;
                    write_bytes(file, bytes)?;
                    file.set_modified(self.modified.ok_or("io")?)
                        .map_err(|_| "io")
                }
            }
        }
    }

    pub(in super::super) fn apply<'a>(
        root: &Root,
        writes: impl IntoIterator<Item = Write<'a>>,
        before_write: impl FnOnce() -> Result<()>,
        check_step: impl Fn(usize) -> Result<()>,
    ) -> Result<()> {
        let mut edits = writes
            .into_iter()
            .map(|change| Edit::prepare(root, change))
            .collect::<Result<Vec<_>>>()?;
        before_write()?;
        let mut created = Vec::new();
        let result = edits.iter_mut().enumerate().try_for_each(|(index, edit)| {
            check_step(index)?;
            edit.apply(root, &mut created)
        });
        if let Err(mut error) = result {
            for edit in edits.iter_mut().rev() {
                if edit.compensate().is_err() {
                    error = "incomplete";
                }
            }
            drop(edits);
            for (path, handle) in created.into_iter().rev() {
                let ok = handle
                    .metadata()
                    .ok()
                    .zip(fs::symlink_metadata(&path).ok())
                    .is_some_and(|(a, b)| !b.file_type().is_symlink() && a.dev() == b.dev() && a.ino() == b.ino());
                if !ok || fs::remove_dir(&path).is_err() {
                    error = "incomplete";
                }
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(super) use platform::{apply, marker, CheckedFile, Root, Snapshot, Write};
