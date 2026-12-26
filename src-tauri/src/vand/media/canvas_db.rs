//! Native SQLite persistence for V& Canvas boards, timelines, and job metadata.
//! Replaces single-key WebView localStorage (~5 MB cap) with zstd-compressed
//! per-account rows in `app_home()/canvas.db`.

use super::{account_result, authorize, blocking, Result};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_CANVAS_JSON_BYTES: usize = 32 * 1024 * 1024;

fn scope_for(email: &str) -> Result<String> {
    let normalized = email.trim().to_ascii_lowercase();
    if normalized.is_empty() || normalized.len() > 320 || normalized.chars().any(char::is_control) {
        return Err("media_unauthorized");
    }
    Ok(format!("{:x}", Sha256::digest(normalized.as_bytes())))
}

fn db_path() -> PathBuf {
    crate::paths::app_home().join("canvas.db")
}

fn open_at(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "media_storage")?;
    }
    let db = Connection::open(path).map_err(|_| "media_storage")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS canvas_libraries (
             scope TEXT PRIMARY KEY,
             updated_at INTEGER NOT NULL,
             compressed INTEGER NOT NULL,
             payload BLOB NOT NULL
         );",
    )
    .map_err(|_| "media_storage")?;
    Ok(db)
}

pub(super) fn save_at(path: &Path, email: &str, payload: &str) -> Result<()> {
    let scope = scope_for(email)?;
    if payload.is_empty()
        || payload.len() > MAX_CANVAS_JSON_BYTES
        || !payload.trim_start().starts_with('{')
    {
        return Err("media_invalid_request");
    }
    let compressed =
        zstd::stream::encode_all(payload.as_bytes(), 3).map_err(|_| "media_storage")?;
    let db = open_at(path)?;
    let now = chrono::Utc::now().timestamp_millis();
    db.execute(
        "INSERT INTO canvas_libraries (scope, updated_at, compressed, payload)
         VALUES (?1, ?2, 1, ?3)
         ON CONFLICT(scope) DO UPDATE SET
           updated_at = excluded.updated_at,
           compressed = excluded.compressed,
           payload = excluded.payload",
        params![scope, now, compressed],
    )
    .map_err(|_| "media_storage")?;
    Ok(())
}

pub(super) fn load_at(path: &Path, email: &str) -> Result<Option<String>> {
    let scope = scope_for(email)?;
    if !path.exists() {
        return Ok(None);
    }
    let db = open_at(path)?;
    let row: Option<(i64, Vec<u8>)> = db
        .query_row(
            "SELECT compressed, payload FROM canvas_libraries WHERE scope = ?1",
            [&scope],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| "media_storage")?;
    let Some((compressed, bytes)) = row else {
        return Ok(None);
    };
    let raw = if compressed != 0 {
        let decoder = zstd::stream::read::Decoder::new(bytes.as_slice())
            .map_err(|_| "media_storage")?;
        let mut out = Vec::new();
        decoder
            .take(MAX_CANVAS_JSON_BYTES as u64 + 1)
            .read_to_end(&mut out)
            .map_err(|_| "media_storage")?;
        if out.len() > MAX_CANVAS_JSON_BYTES {
            return Err("media_too_large");
        }
        out
    } else {
        if bytes.len() > MAX_CANVAS_JSON_BYTES {
            return Err("media_too_large");
        }
        bytes
    };
    String::from_utf8(raw).map(Some).map_err(|_| "media_storage")
}

#[tauri::command]
pub(crate) async fn vand_canvas_load(email: String) -> Result<Option<String>> {
    authorize(&email, None)?;
    let path = db_path();
    let owner = email.clone();
    account_result(&email, blocking(move || load_at(&path, &owner))).await
}

#[tauri::command]
pub(crate) async fn vand_canvas_save(email: String, payload: String) -> Result<()> {
    authorize(&email, None)?;
    let path = db_path();
    let owner = email.clone();
    account_result(&email, blocking(move || save_at(&path, &owner, &payload))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canvas_db_round_trips_compressed_payloads_and_isolates_accounts() {
        let dir = std::env::temp_dir().join(format!("vand-canvas-db-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("canvas.db");

        assert_eq!(load_at(&path, "a@example.test").unwrap(), None);

        let large_text = "x".repeat(6 * 1024 * 1024);
        let payload = format!(r#"{{"current":"b1","boards":[],"text":"{large_text}"}}"#);
        save_at(&path, "A@Example.Test", &payload).unwrap();

        assert_eq!(
            load_at(&path, "a@example.test").unwrap().as_deref(),
            Some(payload.as_str())
        );
        assert_eq!(load_at(&path, "b@example.test").unwrap(), None);

        assert_eq!(save_at(&path, "a@example.test", "[]"), Err("media_invalid_request"));
        assert_eq!(save_at(&path, "a@example.test", ""), Err("media_invalid_request"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
