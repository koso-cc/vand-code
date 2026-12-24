//! Windows file handles keep verified directories and files in place while applying a batch.
use super::{Result, MAX_FILE_BYTES};
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, Write as _};
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{
    FileDispositionInfo, GetDriveTypeW, GetFileInformationByHandle, SetFileInformationByHandle,
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
};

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Identity([u32; 5]);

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
    // A directory-listing handle participates in Win32 share checks. Denying
    // write/delete sharing keeps the directory from being renamed or retargeted.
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

fn optional_file(file: std::io::Result<File>) -> Result<Option<File>> {
    match file {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err("io"),
    }
}

pub(super) struct Root {
    pub(super) path: PathBuf,
    pub(super) ids: Vec<Identity>,
    _locks: Vec<File>,
}

impl Root {
    pub(super) fn open(path: &Path) -> Result<Self> {
        super::super::local(path)?;
        let raw = super::super::plain_path(path)?;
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
            // removable, fixed or RAM disk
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
pub(super) struct Snapshot {
    pub(super) bytes: Option<Vec<u8>>,
    directories: Vec<Identity>,
    file: Option<(Identity, u32, u32, u32)>,
}

pub(super) struct CheckedFile {
    pub(super) snapshot: Snapshot,
    file: Option<File>,
    _directories: Vec<File>,
}

fn leaf_options(write: bool, delete: bool) -> OpenOptions {
    let mut options = OpenOptions::new();
    // GENERIC_READ, GENERIC_WRITE and DELETE from the Win32 access mask.
    options
        .read(true)
        .write(write)
        .access_mode(
            0x8000_0000 | if write { 0x4000_0000 } else { 0 } | if delete { 0x10000 } else { 0 },
        )
        .share_mode(if write || delete {
            0
        } else {
            FILE_SHARE_READ.0
        })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0);
    options
}

pub(super) fn marker(path: &Path) -> Result<File> {
    let file = leaf_options(false, false)
        .open(path)
        .map_err(|_| "register")?;
    file_info(&file, false)?;
    Ok(file)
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

impl CheckedFile {
    pub(super) fn read(root: &Root, relative: &str) -> Result<Self> {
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

fn write_bytes(file: &mut File, bytes: &[u8]) -> Result<()> {
    file.rewind()
        .and_then(|_| file.write_all(bytes))
        .and_then(|_| file.set_len(bytes.len() as u64))
        .and_then(|_| file.sync_all())
        .map_err(|_| "io")
}

pub(super) struct Write<'a> {
    pub(super) path: &'a str,
    pub(super) before: &'a Snapshot,
    pub(super) after: Option<&'a [u8]>,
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
                    // CREATE_DIRECTORY and CREATE_NEW fail if another process got here first.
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

// Preflight every existing leaf on an exclusive, verified handle. Keep deletes
// pending until the batch succeeds so compensation can cancel them by handle.
pub(super) fn apply<'a>(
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
