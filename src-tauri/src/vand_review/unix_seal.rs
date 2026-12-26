//! Authenticated encryption for `reviews.db` records on Unix/macOS.
//! Each record is sealed with AES-256-GCM bound to its domain AAD.

use super::Result;
use parking_lot::Mutex;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

const MAGIC: &[u8; 4] = b"VR01";
const NONCE_LEN: usize = 12;
const KEY_LEN: usize = 32;

static CACHED_KEY: LazyLock<Mutex<Option<(PathBuf, [u8; KEY_LEN])>>> =
    LazyLock::new(|| Mutex::new(None));

#[cfg(all(target_os = "macos", not(test)))]
mod key_store {
    use super::*;
    use security_framework::passwords::{
        generic_password, set_generic_password_options, PasswordOptions,
    };
    use uuid::Uuid;

    const SERVICE: &str = "app.vand.code.review-journal.v1";
    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
    const ACCOUNT_LEN: u64 = 36;

    fn marker_path(home: &Path) -> PathBuf {
        home.join("vand-review.keychain-id")
    }

    fn read_account(path: &Path) -> Result<Option<Uuid>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("io"),
        };
        if !file
            .metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() == ACCOUNT_LEN)
        {
            return Err("io");
        }
        let mut text = String::new();
        file.take(ACCOUNT_LEN + 1)
            .read_to_string(&mut text)
            .map_err(|_| "io")?;
        Uuid::parse_str(&text)
            .ok()
            .filter(|id| id.get_version_num() == 4 && id.hyphenated().to_string() == text)
            .map(Some)
            .ok_or("io")
    }

    fn entry(account: Uuid) -> PasswordOptions {
        PasswordOptions::new_generic_password(SERVICE, &account.hyphenated().to_string())
    }

    pub(super) fn load_or_create(home: &Path) -> Result<[u8; KEY_LEN]> {
        let marker = marker_path(home);
        if let Some(account) = read_account(&marker)? {
            match generic_password(entry(account)) {
                Ok(bytes) if bytes.len() == KEY_LEN => {
                    let mut key = [0u8; KEY_LEN];
                    key.copy_from_slice(&bytes);
                    return Ok(key);
                }
                Ok(_) => return Err("io"),
                Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => {}
                Err(_) => return Err("io"),
            }
        }
        let mut key = [0u8; KEY_LEN];
        getrandom::fill(&mut key).map_err(|_| "io")?;
        let account = read_account(&marker)?.unwrap_or_else(Uuid::new_v4);
        crate::settings::atomic_replace(&marker, &account.hyphenated().to_string())
            .map_err(|_| "io")?;
        set_generic_password_options(&key, entry(account)).map_err(|_| "io")?;
        Ok(key)
    }
}

#[cfg(any(not(target_os = "macos"), test))]
mod key_store {
    use super::*;

    pub(super) fn load_or_create(home: &Path) -> Result<[u8; KEY_LEN]> {
        let path = home.join("vand-review.key");
        match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)
        {
            Ok(mut file) => {
                let meta = file.metadata().map_err(|_| "io")?;
                if !meta.is_file() || meta.len() != KEY_LEN as u64 {
                    return Err("io");
                }
                let mut key = [0u8; KEY_LEN];
                file.read_exact(&mut key).map_err(|_| "io")?;
                return Ok(key);
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err("io"),
        }
        let _ = fs::create_dir_all(home);
        let mut key = [0u8; KEY_LEN];
        getrandom::fill(&mut key).map_err(|_| "io")?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)
            .map_err(|_| "io")?;
        file.write_all(&key).map_err(|_| "io")?;
        file.sync_all().map_err(|_| "io")?;
        Ok(key)
    }
}

fn master_key() -> Result<[u8; KEY_LEN]> {
    let home = crate::paths::app_home();
    let mut guard = CACHED_KEY.lock();
    if let Some((cached_home, key)) = guard.as_ref() {
        if *cached_home == home {
            return Ok(*key);
        }
    }
    let key = key_store::load_or_create(&home)?;
    *guard = Some((home, key));
    Ok(key)
}

pub(super) fn seal_bytes(plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    let key_bytes = master_key()?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| "io")?;
    let cipher = LessSafeKey::new(unbound);
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes).map_err(|_| "io")?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = plaintext.to_vec();
    cipher
        .seal_in_place_append_tag(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| "io")?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + in_out.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&in_out);
    Ok(out)
}

pub(super) fn unseal_bytes(ciphertext: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    if ciphertext.len() <= MAGIC.len() + NONCE_LEN || &ciphertext[..MAGIC.len()] != MAGIC {
        return Err("io");
    }
    let key_bytes = master_key()?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| "io")?;
    let cipher = LessSafeKey::new(unbound);
    let mut nonce_bytes = [0u8; NONCE_LEN];
    nonce_bytes.copy_from_slice(&ciphertext[MAGIC.len()..MAGIC.len() + NONCE_LEN]);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = ciphertext[MAGIC.len() + NONCE_LEN..].to_vec();
    let plain = cipher
        .open_in_place(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| "io")?;
    Ok(plain.to_vec())
}
