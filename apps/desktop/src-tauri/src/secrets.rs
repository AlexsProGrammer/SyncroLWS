//! Tokens: in the keychain of the operating system, or, if the user agreed,
//! in a file that only this user can read.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::Manager;

const SERVICE: &str = "com.syncrohws.app";
const FILE: &str = "secrets.json";

/// Two writes to the file must not overwrite each other.
static FILE_LOCK: Mutex<()> = Mutex::new(());

fn entry(key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, key).map_err(|e| format!("Keychain: {e}"))
}

fn read_file(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("Damaged {FILE}: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Could not read {FILE}: {e}")),
    }
}

fn write_file(path: &Path, secrets: &BTreeMap<String, String>) -> Result<(), String> {
    use std::io::Write;
    let text = serde_json::to_string(secrets).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(&tmp)
        .and_then(|mut file| file.write_all(text.as_bytes()).and_then(|()| file.sync_all()))
        .and_then(|()| std::fs::rename(&tmp, path))
        .map_err(|e| format!("Could not write {FILE}: {e}"))
}

fn file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    Ok(dir.join(FILE))
}

/// `store` is "keychain" or "file".
fn access(
    app: &tauri::AppHandle,
    store: &str,
    key: &str,
    change: Option<Option<&str>>,
) -> Result<Option<String>, String> {
    if store == "file" {
        let _guard = FILE_LOCK.lock().map_err(|_| "Lock poisoned".to_string())?;
        let path = file_path(app)?;
        let mut secrets = read_file(&path)?;
        match change {
            None => return Ok(secrets.get(key).cloned()),
            Some(Some(value)) => {
                secrets.insert(key.to_string(), value.to_string());
            }
            Some(None) => {
                secrets.remove(key);
            }
        }
        write_file(&path, &secrets)?;
        return Ok(None);
    }
    let entry = entry(key)?;
    let missing = |result: keyring::Result<()>| match result {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Keychain: {e}")),
    };
    match change {
        None => match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Keychain: {e}")),
        },
        Some(Some(value)) => missing(entry.set_password(value)),
        Some(None) => missing(entry.delete_credential()),
    }
}

// `async` keeps a keychain that asks the user for a password off the UI thread.

#[tauri::command]
pub async fn secret_set(
    app: tauri::AppHandle,
    store: String,
    key: String,
    value: String,
) -> Result<(), String> {
    access(&app, &store, &key, Some(Some(&value))).map(|_| ())
}

#[tauri::command]
pub async fn secret_get(
    app: tauri::AppHandle,
    store: String,
    key: String,
) -> Result<Option<String>, String> {
    access(&app, &store, &key, None)
}

#[tauri::command]
pub async fn secret_delete(app: tauri::AppHandle, store: String, key: String) -> Result<(), String> {
    access(&app, &store, &key, Some(None)).map(|_| ())
}
