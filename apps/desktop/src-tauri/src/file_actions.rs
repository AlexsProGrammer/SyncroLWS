//! "Open" and "Save as…" for files of a workspace. Files are stored under their
//! hash, so both work on a copy with the real name.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

/// What may be handed to the default program. Everything else could be run by
/// the system (programs, scripts, shortcuts) or has to be saved first.
const OPENABLE: &[&str] = &[
    "7z", "aac", "avi", "bmp", "csv", "doc", "docx", "epub", "flac", "gif", "gz", "heic", "ics",
    "jpeg", "jpg", "json", "key", "log", "m4a", "m4v", "md", "mkv", "mov", "mp3", "mp4", "numbers",
    "odg", "odp", "ods", "odt", "ogg", "opus", "pages", "pdf", "png", "ppt", "pptx", "rar", "rtf",
    "tar", "tif", "tiff", "tsv", "txt", "vcf", "wav", "webm", "webp", "xls", "xlsx", "xml", "yaml",
    "yml", "zip",
];

/// The name without folders and characters that file systems refuse.
fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let clean = clean.trim().trim_start_matches('.').trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        "file".into()
    } else {
        // Keeps the extension, which stands at the end.
        let skip = clean.chars().count().saturating_sub(120);
        clean.chars().skip(skip).collect()
    }
}

fn openable(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| OPENABLE.contains(&e.to_ascii_lowercase().as_str()))
}

/// Only files of the app may be opened or copied by these commands.
fn inside(root: &Path, path: &str) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let file = Path::new(path).canonicalize().map_err(|e| e.to_string())?;
    if !file.starts_with(&root) || !file.is_file() {
        return Err("This file does not belong to the app.".into());
    }
    Ok(file)
}

fn app_file(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    inside(&root, path)
}

/// Opens a copy with the default program; `false` if this kind is not opened.
#[tauri::command]
pub async fn open_file(app: AppHandle, path: String, name: String) -> Result<bool, String> {
    let source = app_file(&app, &path)?;
    let name = safe_name(&name);
    if !openable(&name) {
        return Ok(false);
    }
    // One folder for each content, so that equal names do not collide.
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("open")
        .join(source.file_stem().ok_or("Invalid file")?);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let target = folder.join(name);
    std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
    open::that_detached(&target).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Asks where to, and copies; `false` if the user cancelled.
#[tauri::command]
pub async fn save_file_as(app: AppHandle, path: String, name: String) -> Result<bool, String> {
    let source = app_file(&app, &path)?;
    let dialog = app.dialog().file().set_file_name(safe_name(&name));
    let chosen = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| e.to_string())?;
    let Some(chosen) = chosen else {
        return Ok(false);
    };
    let target = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_in_their_folder() {
        assert_eq!(safe_name("../../.bashrc"), "bashrc");
        assert_eq!(safe_name("a\\b\\c:d?.pdf"), "cd.pdf");
        assert_eq!(safe_name(".."), "file");
        assert!(safe_name(&format!("{}.pdf", "x".repeat(300))).ends_with(".pdf"));
    }

    #[test]
    fn programs_are_not_opened() {
        assert!(openable("Report.PDF"));
        for name in ["a.exe", "a.sh", "a.desktop", "a.html", "a.pdf.bat", "script", "a.docm"] {
            assert!(!openable(name), "{name}");
        }
    }

    #[test]
    fn only_files_of_the_app() {
        let app = tempfile::tempdir().unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(app.path().join("in"), b"x").unwrap();
        assert!(inside(app.path(), app.path().join("in").to_str().unwrap()).is_ok());
        assert!(inside(app.path(), other.path().to_str().unwrap()).is_err());
    }
}
