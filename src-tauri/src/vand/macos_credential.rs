use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use security_framework::passwords::{
    delete_generic_password_options, generic_password, set_generic_password_options,
    PasswordOptions,
};
use uuid::Uuid;

use super::StoredCredential;

const SERVICE: &str = "app.vand.code.desktop-device-credential.v1";
const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
const ACCOUNT_LEN: u64 = 36;
const MARKER_ERROR: &str = "VandCredentialError: invalid Keychain credential marker";

fn marker_path() -> PathBuf {
    crate::paths::app_home().join("vand-credential.keychain-id")
}

// The login screen checks the local marker on mount. A Keychain operation
// can ask the user for access and is reserved for an explicit login action.
pub(super) fn can_restore() -> bool {
    has_marker(&marker_path())
}

fn has_marker(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == ACCOUNT_LEN)
}

fn read_account(path: &Path) -> Result<Option<Uuid>, String> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(MARKER_ERROR.into()),
    };
    if !file
        .metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() == ACCOUNT_LEN)
    {
        return Err(MARKER_ERROR.into());
    }
    let mut text = String::new();
    file.take(ACCOUNT_LEN + 1)
        .read_to_string(&mut text)
        .map_err(|_| MARKER_ERROR.to_string())?;
    Uuid::parse_str(&text)
        .ok()
        .filter(|account| {
            account.get_version_num() == 4 && account.hyphenated().to_string() == text
        })
        .map(Some)
        .ok_or_else(|| MARKER_ERROR.to_string())
}

fn keychain_entry(account: Uuid) -> PasswordOptions {
    // A random account keeps separate app data directories and tests isolated.
    PasswordOptions::new_generic_password(SERVICE, &account.hyphenated().to_string())
}

pub(super) fn save_credential(credential: &StoredCredential) -> Result<(), String> {
    save_at(&marker_path(), credential)
}

fn save_at(path: &Path, credential: &StoredCredential) -> Result<(), String> {
    let bytes = serde_json::to_vec(credential)
        .map_err(|_| "VandCredentialError: could not encode credential".to_string())?;
    let existing = read_account(path)?;
    let account = existing.unwrap_or_else(Uuid::new_v4);
    if existing.is_none() {
        // Write the lookup ID first so an interrupted save cannot orphan a key.
        crate::settings::atomic_replace(path, &account.hyphenated().to_string()).map_err(|_| {
            "VandCredentialError: could not save Keychain credential marker".to_string()
        })?;
    }
    if let Err(error) = set_generic_password_options(&bytes, keychain_entry(account)) {
        if existing.is_none() {
            let _ = remove_marker(path);
        }
        return Err(format!(
            "VandCredentialError: could not save to macOS Keychain ({})",
            error.code()
        ));
    }
    Ok(())
}

pub(super) fn load_credential() -> Result<Option<StoredCredential>, String> {
    load_at(&marker_path())
}

fn load_at(path: &Path) -> Result<Option<StoredCredential>, String> {
    let Some(account) = read_account(path)? else {
        return Ok(None);
    };
    let bytes = match generic_password(keychain_entry(account)) {
        Ok(bytes) => bytes,
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => {
            remove_marker(path)?;
            return Ok(None);
        }
        Err(error) => {
            return Err(format!(
                "VandCredentialError: could not restore from macOS Keychain ({})",
                error.code()
            ));
        }
    };
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "VandCredentialError: invalid macOS Keychain credential".to_string())
}

pub(super) fn remove_credential() -> Result<(), String> {
    remove_at(&marker_path())
}

fn remove_at(path: &Path) -> Result<(), String> {
    let Some(account) = read_account(path)? else {
        return Ok(());
    };
    match delete_generic_password_options(keychain_entry(account)) {
        Ok(()) => {}
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => {}
        Err(error) => {
            return Err(format!(
                "VandCredentialError: could not remove from macOS Keychain ({})",
                error.code()
            ));
        }
    }
    remove_marker(path)
}

fn remove_marker(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err("VandCredentialError: could not remove Keychain credential marker".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_marker_contains_only_a_local_lookup_id() {
        let folder = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&folder).unwrap();
        let path = folder.join("marker");
        let account = Uuid::new_v4();
        assert!(!has_marker(&path));
        assert_eq!(read_account(&path).unwrap(), None);

        crate::settings::atomic_replace(&path, &account.to_string()).unwrap();
        assert!(has_marker(&path));
        assert_eq!(read_account(&path).unwrap(), Some(account));
        let linked = folder.join("linked");
        std::os::unix::fs::symlink(&path, &linked).unwrap();
        assert!(!has_marker(&linked));
        assert!(read_account(&linked).is_err());

        fs::write(&path, Uuid::nil().to_string()).unwrap();
        assert!(read_account(&path).is_err());
        remove_marker(&path).unwrap();
        remove_marker(&path).unwrap();
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    #[ignore = "requires an unlocked macOS login Keychain"]
    fn keychain_round_trip_uses_an_isolated_account() {
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if remove_at(&self.0.join("marker")).is_ok() {
                    let _ = fs::remove_dir_all(&self.0);
                }
            }
        }

        let folder = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&folder).unwrap();
        let cleanup = Cleanup(folder);
        let path = cleanup.0.join("marker");
        let mut fixture = StoredCredential {
            api_key: "fixture-device-key".into(),
            profile: super::super::Profile {
                email: "fixture@example.invalid".into(),
                group_id: 1,
                group_name: "fixture".into(),
                group_ids: vec![1],
                group_names: vec!["fixture".into()],
                expires_at: "2030-01-01T00:00:00Z".into(),
            },
        };

        assert!(load_at(&path).unwrap().is_none());
        save_at(&path, &fixture).unwrap();
        let account = read_account(&path).unwrap().unwrap();
        let restored = load_at(&path).unwrap().unwrap();
        assert_eq!(restored.api_key, fixture.api_key);
        assert_eq!(restored.profile, fixture.profile);

        fixture.api_key = "replacement-fixture-device-key".into();
        save_at(&path, &fixture).unwrap();
        assert_eq!(read_account(&path).unwrap(), Some(account));
        assert_eq!(load_at(&path).unwrap().unwrap().api_key, fixture.api_key);

        remove_at(&path).unwrap();
        remove_at(&path).unwrap();
        assert!(!has_marker(&path));
        assert_eq!(
            generic_password(keychain_entry(account))
                .unwrap_err()
                .code(),
            ERR_SEC_ITEM_NOT_FOUND
        );
    }
}
