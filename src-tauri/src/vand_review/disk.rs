//! Keep directory handles open across the final check and the write. Opening
//! the leaf exclusively lets us compare and restore on the same handle.
use super::{patch::Patch, Result, MAX_BYTES};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};

pub(super) fn allowed(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.contains(['\\', ':'])
        && !path.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        && path.split('/').all(|part| {
            let name = part.to_ascii_lowercase();
            let stem = name.split('.').next().unwrap_or("").trim_end();
            !part.is_empty()
                && !part.ends_with(['.', ' '])
                && !matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
                && !(stem.len() == 4
                    && (stem.starts_with("com") || stem.starts_with("lpt"))
                    && stem.as_bytes()[3].is_ascii_digit())
                && !matches!(
                    name.as_str(),
                    ".git"
                        | ".svn"
                        | ".hg"
                        | ".ssh"
                        | ".aws"
                        | ".gnupg"
                        | ".codex"
                        | ".vand-code"
                        | ".npmrc"
                        | ".netrc"
                        | "auth.json"
                        | "credentials"
                        | "credentials.json"
                        | "id_rsa"
                        | "id_ed25519"
                )
                && !name.starts_with(".env")
                && !name.ends_with(".key")
                && !name.ends_with(".pem")
        })
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::*;

    fn info(file: &File, dir: bool) -> Result<BY_HANDLE_FILE_INFORMATION> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the file owns this handle throughout the call.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "io")?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != dir
            || (!dir && info.nNumberOfLinks != 1)
            || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
        {
            return Err("unavailable");
        }
        Ok(info)
    }

    pub fn stamp(file: &File, dir: bool) -> Result<String> {
        let i = info(file, dir)?;
        let mut out = format!(
            "{}:{}:{}:{}:{}",
            i.dwVolumeSerialNumber,
            i.nFileIndexHigh,
            i.nFileIndexLow,
            i.ftCreationTime.dwHighDateTime,
            i.ftCreationTime.dwLowDateTime
        );
        if !dir {
            out.push_str(&format!(
                ":{}:{}",
                i.ftLastWriteTime.dwHighDateTime, i.ftLastWriteTime.dwLowDateTime
            ));
        }
        Ok(out)
    }

    pub fn lock_dir(path: &Path) -> Result<File> {
        let file = OpenOptions::new()
            .access_mode(0)
            .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
            .map_err(|_| "changed")?;
        info(&file, true)?;
        Ok(file)
    }

    pub fn options(delete: bool, write: bool) -> OpenOptions {
        let mut flags = OpenOptions::new();
        flags
            .read(true)
            .write(write)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
        if delete {
            flags.access_mode(0x80000000 | 0x00010000 | if write { 0x40000000 } else { 0 });
        } // GENERIC_READ | DELETE and optional GENERIC_WRITE
        flags
    }

    pub fn disposition(file: &File, delete: bool) -> Result<()> {
        let mut disposition = FILE_DISPOSITION_INFO {
            DeleteFile: delete.into(),
        };
        // SAFETY: this exclusive handle still refers to the verified file.
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                (&mut disposition as *mut FILE_DISPOSITION_INFO).cast(),
                std::mem::size_of_val(&disposition) as u32,
            )
        }
        .map_err(|_| "io")
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    fn info(file: &File, dir: bool) -> Result<std::fs::Metadata> {
        let meta = file.metadata().map_err(|_| "io")?;
        if meta.file_type().is_symlink()
            || meta.is_dir() != dir
            || (!dir && meta.nlink() != 1)
            || meta.ino() == 0
        {
            return Err("unavailable");
        }
        Ok(meta)
    }

    pub fn stamp(file: &File, dir: bool) -> Result<String> {
        let m = info(file, dir)?;
        let mut out = format!(
            "{}:{}:{}:{}",
            m.dev(),
            m.ino(),
            m.ctime(),
            m.ctime_nsec()
        );
        if !dir {
            out.push_str(&format!(
                ":{}:{}:{}",
                m.mtime(),
                m.mtime_nsec(),
                m.len()
            ));
        }
        Ok(out)
    }

    pub fn lock_dir(path: &Path) -> Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
            .open(path)
            .map_err(|_| "changed")?;
        info(&file, true)?;
        Ok(file)
    }

    pub fn options(_delete: bool, write: bool) -> OpenOptions {
        let mut flags = OpenOptions::new();
        flags
            .read(true)
            .write(write)
            .custom_flags(libc::O_NOFOLLOW);
        flags
    }

    pub fn remove_verified(path: &Path, file: &File) -> Result<()> {
        let expected = file.metadata().map_err(|_| "io")?;
        let current = std::fs::symlink_metadata(path).map_err(|_| "changed")?;
        if current.file_type().is_symlink()
            || current.dev() != expected.dev()
            || current.ino() != expected.ino()
        {
            return Err("changed");
        }
        std::fs::remove_file(path).map_err(|_| "io")
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    use super::*;
    pub fn lock_dir(_: &Path) -> Result<File> {
        Err("unavailable")
    }
    pub fn options(_: bool, _: bool) -> OpenOptions {
        OpenOptions::new()
    }
    pub fn stamp(_: &File, _: bool) -> Result<String> {
        Err("unavailable")
    }
}

pub(super) fn root_id(root: &Path) -> Result<String> {
    platform::stamp(&platform::lock_dir(root)?, true)
}

struct Target {
    path: PathBuf,
    _dirs: Vec<File>,
    file: Option<File>,
    text: Option<String>,
    stamp: String,
}

fn target(root: &Path, root_id: &str, rel: &str, kind: &str, undo: bool) -> Result<Target> {
    if !allowed(rel) {
        return Err("unavailable");
    }
    let mut path = root.to_owned();
    let mut dirs = vec![platform::lock_dir(root)?];
    if platform::stamp(&dirs[0], true)? != root_id {
        return Err("changed");
    }
    let mut parts = rel.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        if parts.peek().is_some() {
            dirs.push(platform::lock_dir(&path)?);
        }
    }
    let mut stamp = platform::stamp(dirs.last().ok_or("io")?, true)?;
    let (file, text) = if kind == "deleted" {
        if !matches!(path.symlink_metadata(),Err(err) if err.kind()==std::io::ErrorKind::NotFound) {
            return Err("changed");
        }
        (None, None)
    } else {
        let mut f = platform::options(undo && kind == "added", undo && kind == "modified")
            .open(&path)
            .map_err(|_| "changed")?;
        stamp.push_str(&format!("/{}", platform::stamp(&f, false)?));
        let mut text = String::new();
        (&mut f)
            .take(MAX_BYTES as u64 + 1)
            .read_to_string(&mut text)
            .map_err(|_| "changed")?;
        if text.len() > MAX_BYTES || text.contains('\0') {
            return Err("unavailable");
        }
        (Some(f), Some(text))
    };
    Ok(Target {
        path,
        _dirs: dirs,
        file,
        text,
        stamp,
    })
}

pub(super) fn capture(
    root: &Path,
    id: &str,
    path: &str,
    patch: &mut Patch,
    edits: &[super::Edit],
) -> Result<()> {
    let target = target(root, id, path, patch.kind(), false)?;
    if !patch.verified(target.text.as_deref(), edits) {
        return Err("unverified");
    }
    patch.stamp = Some(target.stamp);
    Ok(())
}

fn replace(file: &mut File, text: &str) -> std::io::Result<()> {
    file.rewind()?;
    file.write_all(text.as_bytes())?;
    file.set_len(text.len() as u64)?;
    file.sync_all()
}

// A prepared restore owns all ancestor and leaf handles until the database
// commit has succeeded or compensation has finished. Never reopen a checked
// file by name, even to compensate a failed write.
pub(super) struct Restore {
    target: Target,
    before: Option<String>,
    modified: Option<std::time::SystemTime>,
    touched: bool,
}

pub(super) fn prepare(root: &Path, id: &str, path: &str, patch: &Patch) -> Result<Restore> {
    let target = target(root, id, path, patch.kind(), true)?;
    if patch.stamp.as_ref() != Some(&target.stamp) {
        return Err("changed");
    }
    let before = patch.before(target.text.as_deref()).ok_or("changed")?;
    let modified = match (&target.file, &before) {
        (Some(f), Some(_)) => Some(f.metadata().and_then(|m| m.modified()).map_err(|_| "io")?),
        (None, None) => return Err("unavailable"),
        _ => None,
    };
    Ok(Restore {
        target,
        before,
        modified,
        touched: false,
    })
}

impl Restore {
    fn apply(&mut self) -> Result<()> {
        let Some(text) = &self.before else {
            #[cfg(windows)]
            {
                // Deletion remains pending until the handle closes. It can be
                // cancelled if a later write or the journal commit fails.
                platform::disposition(self.target.file.as_ref().ok_or("io")?, true)?;
                self.touched = true;
                return Ok(());
            }
            #[cfg(unix)]
            {
                let file = self.target.file.as_ref().ok_or("io")?;
                platform::remove_verified(&self.target.path, file)?;
                self.touched = true;
                return Ok(());
            }
            #[cfg(not(any(windows, unix)))]
            {
                return Err("unavailable");
            }
        };
        if self.target.file.is_none() {
            // CREATE_NEW also covers a file arriving after preflight.
            self.target.file = Some(
                platform::options(true, true)
                    .create_new(true)
                    .open(&self.target.path)
                    .map_err(|_| "changed")?,
            );
        }
        self.touched = true;
        replace(self.target.file.as_mut().ok_or("io")?, text).map_err(|_| "io")
    }

    fn compensate(&mut self) -> Result<()> {
        if !self.touched {
            return Ok(());
        }
        #[cfg(windows)]
        {
            let file = self.target.file.as_mut().ok_or("io")?;
            match (&self.target.text, &self.before) {
                (None, _) => platform::disposition(file, true),
                (_, None) => platform::disposition(file, false),
                (Some(text), Some(_)) => {
                    replace(file, text).map_err(|_| "io")?;
                    file.set_modified(self.modified.ok_or("io")?)
                        .map_err(|_| "io")
                }
            }
        }
        #[cfg(unix)]
        {
            match (&self.target.text, &self.before) {
                (None, _) => {
                    let file = self.target.file.as_ref().ok_or("io")?;
                    platform::remove_verified(&self.target.path, file)
                }
                (Some(text), None) => {
                    let mut file = platform::options(true, true)
                        .create_new(true)
                        .open(&self.target.path)
                        .map_err(|_| "io")?;
                    replace(&mut file, text).map_err(|_| "io")?;
                    if let Some(modified) = self.modified {
                        let _ = file.set_modified(modified);
                    }
                    self.target.file = Some(file);
                    Ok(())
                }
                (Some(text), Some(_)) => {
                    let file = self.target.file.as_mut().ok_or("io")?;
                    replace(file, text).map_err(|_| "io")?;
                    file.set_modified(self.modified.ok_or("io")?)
                        .map_err(|_| "io")
                }
            }
        }
        #[cfg(not(any(windows, unix)))]
        {
            Err("unavailable")
        }
    }
}

/// SQLite cannot make filesystem writes atomic. On a reported failure,
/// compensate every touched handle in reverse, including a partial write.
/// A crash or failed compensation requires manual review.
pub(super) fn apply(mut restores: Vec<Restore>, commit: impl FnOnce() -> Result<()>) -> Result<()> {
    let result = restores
        .iter_mut()
        .try_for_each(Restore::apply)
        .and_then(|_| commit());
    if let Err(error) = result {
        let mut failure = error;
        for item in restores.iter_mut().rev() {
            if item.compensate().is_err() {
                failure = "incomplete";
            }
        }
        return Err(failure);
    }
    Ok(())
}
