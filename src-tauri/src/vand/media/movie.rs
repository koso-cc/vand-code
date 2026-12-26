//! A user-selected MP4 destination never crosses IPC. Only a single, short-lived
//! write handle may exist. The webview sends sequential fragmented MP4 chunks.
use super::super::{authorize, blocking, Result};
use super::{export_destination, publish, safe_options, StagedFile};
use parking_lot::Mutex;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const MAX_MOVIE: usize = 192 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(180);
static ACTIVE: Mutex<Option<Movie>> = Mutex::new(None);

struct Movie {
    file: File, // close before StagedFile tries to unlink on Windows
    staged: StagedFile,
    destination: PathBuf,
    token: String,
    owner: String,
    offset: usize,
    touched: Instant,
}

impl Movie {
    fn new(selected: &Path, owner: String) -> Result<Self> {
        let destination = export_destination(selected, "mp4")?;
        let parent = destination.parent().ok_or("media_invalid_path")?;
        let staged = StagedFile(parent.join(format!(".{}.part", Uuid::new_v4())));
        let file = safe_options()
            .write(true)
            .create_new(true)
            .open(&staged.0)
            .map_err(|_| "media_storage")?;
        Ok(Self {
            file,
            staged,
            destination,
            token: Uuid::new_v4().to_string(),
            owner,
            offset: 0,
            touched: Instant::now(),
        })
    }

    fn append(&mut self, offset: usize, bytes: &[u8]) -> Result<()> {
        if offset != self.offset
            || bytes.is_empty()
            || bytes.len() > 1024 * 1024
            || (offset == 0 && bytes.get(4..8) != Some(b"ftyp"))
        {
            return Err("media_invalid_request");
        }
        if bytes.len() > MAX_MOVIE - offset {
            return Err("media_too_large");
        }
        self.file.write_all(bytes).map_err(|_| "media_storage")?;
        self.offset += bytes.len();
        self.touched = Instant::now();
        Ok(())
    }

    fn commit(self, size: usize) -> Result<()> {
        if size < 32 || size != self.offset {
            return Err("media_invalid_format");
        }
        self.file.sync_all().map_err(|_| "media_storage")?;
        drop(self.file);
        publish(&self.staged, &self.destination)
    }
}

#[tauri::command]
pub(crate) async fn vand_movie_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    email: String,
) -> Result<Option<String>> {
    authorize(&email, None)?;
    if ACTIVE.lock().is_some() {
        return Err("media_busy");
    }
    let selected = blocking(move || {
        app.dialog()
            .file()
            .add_filter("MP4", &["mp4"])
            .set_file_name("VandCode.mp4")
            .blocking_save_file()
            .map(|p| p.into_path().map_err(|_| "media_invalid_path"))
            .transpose()
    })
    .await?;
    let Some(path) = selected else {
        return Ok(None);
    };
    authorize(&email, None)?;
    let movie = blocking(move || Movie::new(&path, email)).await?;
    let token = movie.token.clone();
    let mut slot = ACTIVE.lock();
    if slot.is_some() {
        return Err("media_busy");
    }
    *slot = Some(movie);
    let id = token.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let mut slot = ACTIVE.lock();
            match slot.as_ref() {
                Some(m) if m.token == id && m.touched.elapsed() < TIMEOUT => continue,
                Some(m) if m.token == id => {
                    slot.take();
                }
                _ => {}
            }
            break;
        }
    });
    Ok(Some(token))
}

fn packet(bytes: &[u8]) -> Result<(&str, usize, &[u8])> {
    if !(41..=40 + 1024 * 1024).contains(&bytes.len()) {
        return Err("media_invalid_request");
    }
    let token = std::str::from_utf8(&bytes[..36]).map_err(|_| "media_invalid_request")?;
    let position = u32::from_be_bytes(bytes[36..40].try_into().unwrap());
    Ok((token, position as usize, &bytes[40..]))
}

#[tauri::command]
pub(crate) async fn vand_movie_write(request: tauri::ipc::Request<'_>) -> Result<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("media_invalid_request");
    };
    let (token, offset, data) = packet(bytes)?;
    let token = token.to_owned();
    let data = data.to_vec();
    blocking(move || {
        let mut slot = ACTIVE.lock();
        let movie = slot
            .as_mut()
            .filter(|m| m.token == token)
            .ok_or("media_invalid_request")?;
        authorize(&movie.owner, None)?;
        movie.append(offset, &data)
    })
    .await
}

#[tauri::command]
pub(crate) async fn vand_movie_finish(token: String, size: Option<usize>) -> Result<()> {
    blocking(move || {
        let movie = {
            let mut slot = ACTIVE.lock();
            if slot.as_ref().map(|m| &m.token) != Some(&token) {
                return Err("media_invalid_request");
            }
            slot.take().ok_or("media_invalid_request")?
        };
        if let Some(size) = size {
            authorize(&movie.owner, None)?;
            movie.commit(size)?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streamed_movie_rejects_bad_order_and_only_replaces_on_complete_write() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("existing.mp4");
        std::fs::write(&path, b"original").unwrap();
        let data = b"\0\0\0\x18ftypisom000000000000000000000";
        assert!(Movie::new(&path.with_extension("exe"), "qa".into()).is_err());
        for finish in [None, Some(7), Some(data.len())] {
            let mut movie = Movie::new(&path, "qa".into()).unwrap();
            assert!(movie.append(0, b"garbage").is_err());
            assert!(movie.append(1, data).is_err());
            movie.append(0, &data[..12]).unwrap();
            assert!(movie.append(0, data).is_err());
            movie.append(12, &data[12..]).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), b"original");
            match finish {
                Some(n) => assert_eq!(movie.commit(n).is_ok(), n == data.len()),
                None => drop(movie),
            }
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        }
        assert_eq!(std::fs::read(&path).unwrap(), data);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn rejects_oversized_or_truncated_movie_packets() {
        assert!(packet(&[0; 40]).is_err());
        assert!(packet(&vec![0; 41 + 1024 * 1024]).is_err());
        let mut bytes = [0; 41];
        bytes[38] = 1;
        assert_eq!(packet(&bytes).unwrap().1, 256);
    }
}
