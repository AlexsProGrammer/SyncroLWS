//! Backups of a profile: its database, all workspace databases and all files.
//!
//! ```text
//! backups/<profile>/files/<sha256>           each file content once
//! backups/<profile>/<name>/manifest.json
//! backups/<profile>/<name>/profile.sqlite
//! backups/<profile>/<name>/workspace_<id>.sqlite
//! ```
//!
//! A restore is only recorded while the app runs. It is carried out at the next
//! start, before any database is open.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::commands::validate_uuid;

/// Creating and pruning must not overlap: pruning removes unreferenced files.
static LOCK: Mutex<()> = Mutex::new(());

const MARKER: &str = "pending_restore.json";
const RESULT: &str = "restore_result.json";
const SAFETY_PREFIX: &str = "before-restore-";

#[derive(Serialize, Deserialize)]
struct Database {
    /// File name inside the backup folder.
    file: String,
    /// Path relative to the profile folder.
    target: String,
    sha256: String,
    size: u64,
}

#[derive(Serialize, Deserialize)]
struct StoredFile {
    /// Path relative to the profile folder.
    path: String,
    sha256: String,
    size: u64,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    app_version: String,
    created_at: String,
    workspaces: Vec<String>,
    databases: Vec<Database>,
    files: Vec<StoredFile>,
}

#[derive(Serialize)]
pub struct BackupInfo {
    name: String,
    created_at: Option<String>,
    size: u64,
}

#[derive(Serialize)]
pub struct BackupList {
    folder: String,
    /// Disk space of all backups together; shared files count once.
    total_size: u64,
    /// Newest first.
    backups: Vec<BackupInfo>,
}

#[derive(Serialize, Deserialize)]
struct Marker {
    profile_id: String,
    name: String,
    /// Name for the copy of the state that the restore replaces.
    safety_name: String,
    created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct RestoreResult {
    ok: bool,
    message: String,
}

type Result<T> = std::result::Result<T, String>;

fn context<T, E: std::fmt::Display>(result: std::result::Result<T, E>, what: &Path) -> Result<T> {
    result.map_err(|e| format!("{}: {e}", what.display()))
}

fn profile_dir(app_data: &Path, profile_id: &str) -> PathBuf {
    app_data.join("profiles").join(profile_id)
}

fn backup_root(app_data: &Path, profile_id: &str) -> PathBuf {
    app_data.join("backups").join(profile_id)
}

fn validate_name(name: &str) -> Result<()> {
    let ok = !name.is_empty()
        && name != "files"
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then_some(())
        .ok_or_else(|| format!("Invalid backup name: {name}"))
}

/// Paths from a manifest must stay inside the profile folder.
fn inside(base: &Path, relative: &str) -> Result<PathBuf> {
    let path = Path::new(relative);
    if relative.is_empty() || !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Invalid path in backup: {relative}"));
    }
    Ok(base.join(path))
}

fn hash_file(path: &Path) -> Result<(String, u64)> {
    let mut file = context(fs::File::open(path), path)?;
    let mut hasher = Sha256::new();
    let size = context(io::copy(&mut file, &mut hasher), path)?;
    let hash = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok((hash, size))
}

/// A consistent copy of a database that may be in use.
fn snapshot_database(source: &Path, destination: &Path) -> Result<()> {
    let conn = context(
        Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_WRITE),
        source,
    )?;
    context(conn.busy_timeout(Duration::from_secs(30)), source)?;
    let destination = destination
        .to_str()
        .ok_or_else(|| "Backup path contains non-UTF8 characters".to_string())?;
    context(conn.execute("VACUUM INTO ?1", [destination]), source)?;
    Ok(())
}

/// All files below `dir`, or nothing if it does not exist.
fn walk(dir: &Path, found: &mut Vec<PathBuf>) -> Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("{}: {e}", dir.display())),
    };
    for entry in entries {
        let entry = context(entry, dir)?;
        let path = entry.path();
        if context(entry.file_type(), &path)?.is_dir() {
            walk(&path, found)?;
        } else {
            found.push(path);
        }
    }
    Ok(())
}

/// Copy a file into the shared store, named after the content that was copied.
fn store_file(source: &Path, store: &Path) -> Result<Option<(String, u64)>> {
    let incoming = store.join(".incoming");
    match fs::copy(source, &incoming) {
        Ok(_) => {}
        // Deleted since the folder was listed.
        Err(e) if e.kind() == io::ErrorKind::NotFound && !source.exists() => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", source.display())),
    }
    let (hash, size) = hash_file(&incoming)?;
    let stored = store.join(&hash);
    if stored.exists() && hash_file(&stored)?.0 == hash {
        context(fs::remove_file(&incoming), &incoming)?;
    } else {
        context(fs::rename(&incoming, &stored), &stored)?;
    }
    Ok(Some((hash, size)))
}

fn workspace_ids(profile: &Path) -> Result<Vec<String>> {
    let dir = profile.join("workspaces");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut ids = Vec::new();
    for entry in context(fs::read_dir(&dir), &dir)? {
        let entry = context(entry, &dir)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() && validate_uuid(&name).is_ok() {
            ids.push(name);
        }
    }
    ids.sort();
    Ok(ids)
}

fn write_backup(
    profile: &Path,
    store: &Path,
    folder: &Path,
    created_at: &str,
    app_version: &str,
) -> Result<()> {
    let workspaces = workspace_ids(profile)?;

    let mut sources = vec![("profile.sqlite".to_string(), "data.sqlite".to_string())];
    for id in &workspaces {
        let target = format!("workspaces/{id}/data.sqlite");
        if profile.join(&target).exists() {
            sources.push((format!("workspace_{id}.sqlite"), target));
        }
    }
    let mut databases = Vec::new();
    for (file, target) in sources {
        let copy = folder.join(&file);
        snapshot_database(&profile.join(&target), &copy)?;
        let (sha256, size) = hash_file(&copy)?;
        databases.push(Database {
            file,
            target,
            sha256,
            size,
        });
    }

    // After the databases: a file is written before the row that points to it.
    let mut found = Vec::new();
    walk(&profile.join("files"), &mut found)?;
    for id in &workspaces {
        walk(
            &profile.join("workspaces").join(id).join("files"),
            &mut found,
        )?;
    }
    let mut files = Vec::new();
    for source in found {
        let Some((sha256, size)) = store_file(&source, store)? else {
            continue;
        };
        let relative = context(source.strip_prefix(profile), &source)?;
        let parts: Vec<_> = relative
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect();
        files.push(StoredFile {
            path: parts.join("/"),
            sha256,
            size,
        });
    }

    let manifest = Manifest {
        app_version: app_version.to_string(),
        created_at: created_at.to_string(),
        workspaces,
        databases,
        files,
    };
    let path = folder.join("manifest.json");
    let json = context(serde_json::to_vec_pretty(&manifest), &path)?;
    context(fs::write(&path, json), &path)
}

fn create(
    app_data: &Path,
    profile_id: &str,
    name: &str,
    created_at: &str,
    app_version: &str,
) -> Result<()> {
    validate_uuid(profile_id)?;
    validate_name(name)?;
    let root = backup_root(app_data, profile_id);
    let store = root.join("files");
    context(fs::create_dir_all(&store), &store)?;

    let target = root.join(name);
    if target.exists() {
        return Err(format!("Backup {name} exists already"));
    }
    // Written under another name, so an interrupted backup is never listed.
    let partial = root.join(format!("{name}.partial"));
    let _ = fs::remove_dir_all(&partial);
    context(fs::create_dir_all(&partial), &partial)?;

    let written = write_backup(
        &profile_dir(app_data, profile_id),
        &store,
        &partial,
        created_at,
        app_version,
    );
    match written {
        Ok(()) => context(fs::rename(&partial, &target), &target),
        Err(e) => {
            let _ = fs::remove_dir_all(&partial);
            Err(e)
        }
    }
}

fn read_manifest(folder: &Path) -> Result<Option<Manifest>> {
    let path = folder.join("manifest.json");
    if !path.exists() {
        return Ok(None);
    }
    let bytes = context(fs::read(&path), &path)?;
    context(serde_json::from_slice(&bytes), &path).map(Some)
}

fn backup_names(root: &Path) -> Result<Vec<String>> {
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut names = Vec::new();
    for entry in context(fs::read_dir(root), root)? {
        let entry = context(entry, root)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() && validate_name(&name).is_ok() {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

fn folder_size(dir: &Path) -> Result<u64> {
    let mut found = Vec::new();
    walk(dir, &mut found)?;
    Ok(found
        .iter()
        .filter_map(|p| p.metadata().ok())
        .map(|m| m.len())
        .sum())
}

fn list(app_data: &Path, profile_id: &str) -> Result<BackupList> {
    validate_uuid(profile_id)?;
    let root = backup_root(app_data, profile_id);
    let mut backups = Vec::new();
    for name in backup_names(&root)? {
        let folder = root.join(&name);
        let manifest = read_manifest(&folder).ok().flatten();
        let files: u64 = manifest
            .as_ref()
            .map_or(0, |m| m.files.iter().map(|f| f.size).sum());
        backups.push(BackupInfo {
            created_at: manifest.map(|m| m.created_at),
            size: folder_size(&folder)? + files,
            name,
        });
    }
    // Names are timestamps; the safety copies carry one after their prefix.
    backups.sort_by(|a, b| {
        let key = |i: &BackupInfo| i.name.trim_start_matches(SAFETY_PREFIX).to_string();
        key(b).cmp(&key(a))
    });
    Ok(BackupList {
        folder: root.to_string_lossy().into_owned(),
        total_size: folder_size(&root)?,
        backups,
    })
}

/// Keep the newest `keep` backups (0 = all). Safety copies are never removed.
fn prune(app_data: &Path, profile_id: &str, keep: usize) -> Result<()> {
    validate_uuid(profile_id)?;
    let root = backup_root(app_data, profile_id);
    if keep == 0 {
        return Ok(());
    }
    let mut regular = backup_names(&root)?;
    regular.retain(|n| !n.starts_with(SAFETY_PREFIX));
    for name in regular.iter().take(regular.len().saturating_sub(keep)) {
        let folder = root.join(name);
        context(fs::remove_dir_all(&folder), &folder)?;
    }

    // Remove files no backup refers to. An unreadable manifest stops this.
    let mut used = HashSet::new();
    for name in backup_names(&root)? {
        if let Some(manifest) = read_manifest(&root.join(name))? {
            used.extend(manifest.files.into_iter().map(|f| f.sha256));
        }
    }
    let mut stored = Vec::new();
    walk(&root.join("files"), &mut stored)?;
    for path in stored {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
        if name.is_some_and(|n| !used.contains(&n)) {
            context(fs::remove_file(&path), &path)?;
        }
    }
    Ok(())
}

/// The manifest of a backup after checking every checksum. Backups from before
/// manifests existed hold databases only and cannot be checked.
fn verify(root: &Path, name: &str) -> Result<Manifest> {
    let folder = root.join(name);
    if let Some(manifest) = read_manifest(&folder)? {
        for db in &manifest.databases {
            let path = inside(&folder, &db.file)?;
            if hash_file(&path)?.0 != db.sha256 {
                return Err(format!("{} is damaged", path.display()));
            }
        }
        for file in &manifest.files {
            let path = root.join("files").join(&file.sha256);
            if hash_file(&path)?.0 != file.sha256 {
                return Err(format!("The stored copy of {} is damaged", file.path));
            }
        }
        return Ok(manifest);
    }

    let mut databases = Vec::new();
    let mut workspaces = Vec::new();
    let mut found = Vec::new();
    walk(&folder, &mut found)?;
    for path in found {
        let Some(file) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        let workspace = file
            .strip_prefix("workspace_")
            .and_then(|n| n.strip_suffix(".sqlite"));
        let target = match workspace {
            Some(id) if validate_uuid(id).is_ok() => {
                workspaces.push(id.to_string());
                format!("workspaces/{id}/data.sqlite")
            }
            _ if file == "profile.sqlite" => "data.sqlite".to_string(),
            _ => continue,
        };
        let (sha256, size) = hash_file(&path)?;
        databases.push(Database {
            file,
            target,
            sha256,
            size,
        });
    }
    if databases.is_empty() {
        return Err(format!("Backup {name} holds no database"));
    }
    Ok(Manifest {
        app_version: String::new(),
        created_at: String::new(),
        workspaces,
        databases,
        files: Vec::new(),
    })
}

fn request_restore(app_data: &Path, marker: &Marker) -> Result<()> {
    validate_uuid(&marker.profile_id)?;
    validate_name(&marker.name)?;
    validate_name(&marker.safety_name)?;
    verify(&backup_root(app_data, &marker.profile_id), &marker.name)?;
    let path = app_data.join(MARKER);
    let json = context(serde_json::to_vec(marker), &path)?;
    context(fs::write(&path, json), &path)
}

/// Copy under a temporary name first, so the target is never half written.
fn replace_file(source: &Path, target: &Path) -> Result<()> {
    if let Some(parent) = target.parent() {
        context(fs::create_dir_all(parent), parent)?;
    }
    let mut temporary = target.as_os_str().to_owned();
    temporary.push(".restore");
    let temporary = PathBuf::from(temporary);
    context(fs::copy(source, &temporary), source)?;
    context(fs::rename(&temporary, target), target)
}

/// Keep the state that is about to be replaced. A damaged database cannot be
/// snapshotted, so then the raw files are copied.
fn save_current_state(app_data: &Path, marker: &Marker, app_version: &str) -> Result<()> {
    let profile = profile_dir(app_data, &marker.profile_id);
    if !profile.join("data.sqlite").exists() {
        return Ok(());
    }
    let created = create(
        app_data,
        &marker.profile_id,
        &marker.safety_name,
        &marker.created_at,
        app_version,
    );
    if created.is_ok() {
        return Ok(());
    }
    let raw = backup_root(app_data, &marker.profile_id).join(format!("{}-raw", marker.safety_name));
    let mut found = Vec::new();
    walk(&profile, &mut found)?;
    for path in found {
        let relative = context(path.strip_prefix(&profile), &path)?;
        replace_file(&path, &raw.join(relative))?;
    }
    Ok(())
}

fn restore(app_data: &Path, marker: &Marker, app_version: &str) -> Result<()> {
    validate_uuid(&marker.profile_id)?;
    validate_name(&marker.name)?;
    let root = backup_root(app_data, &marker.profile_id);
    let profile = profile_dir(app_data, &marker.profile_id);
    let manifest = verify(&root, &marker.name)?;
    save_current_state(app_data, marker, app_version)?;

    for db in &manifest.databases {
        let target = inside(&profile, &db.target)?;
        // Journals belong to the replaced database and would corrupt the new one.
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut journal = target.as_os_str().to_owned();
            journal.push(suffix);
            let journal = PathBuf::from(journal);
            if journal.exists() {
                context(fs::remove_file(&journal), &journal)?;
            }
        }
        replace_file(&root.join(&marker.name).join(&db.file), &target)?;
        rewind_sync(&target)?;
    }
    for file in &manifest.files {
        replace_file(
            &root.join("files").join(&file.sha256),
            &inside(&profile, &file.path)?,
        )?;
    }
    Ok(())
}

/// The restored sync position is from the past; pull everything again.
fn rewind_sync(database: &Path) -> Result<()> {
    let conn = context(Connection::open(database), database)?;
    let has_table: bool = context(
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'sync_state')",
            [],
            |row| row.get(0),
        ),
        database,
    )?;
    if has_table {
        context(
            conn.execute("UPDATE sync_state SET last_pull_revision = 0", []),
            database,
        )?;
    }
    Ok(())
}

/// Carry out a restore requested before the restart. Must run before the UI
/// opens a database. The outcome is kept for the UI to show.
pub fn apply_pending_restore(app_data: &Path, app_version: &str) {
    let marker_path = app_data.join(MARKER);
    let Ok(bytes) = fs::read(&marker_path) else {
        return;
    };
    // Removed first: a failing restore must not repeat on every start.
    if let Err(e) = fs::remove_file(&marker_path) {
        eprintln!("[backup] cannot remove restore marker, not restoring: {e}");
        return;
    }
    let outcome = serde_json::from_slice::<Marker>(&bytes)
        .map_err(|e| format!("Unreadable restore request: {e}"))
        .and_then(|marker| {
            restore(app_data, &marker, app_version)
                .map(|()| format!("Restored the backup {}.", marker.name))
                .map_err(|e| format!("{e}. The previous state is kept as {}.", marker.safety_name))
        });
    let result = match outcome {
        Ok(message) => RestoreResult { ok: true, message },
        Err(message) => RestoreResult { ok: false, message },
    };
    println!("[backup] {}", result.message);
    if let Ok(json) = serde_json::to_vec(&result) {
        let _ = fs::write(app_data.join(RESULT), json);
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        work()
    })
    .await
    .map_err(|e| format!("spawn_blocking failed: {e}"))?
}

/// Back up a profile, then drop backups beyond `keep`.
#[tauri::command]
pub async fn create_backup(
    app: tauri::AppHandle,
    profile_id: String,
    name: String,
    created_at: String,
    keep: usize,
) -> Result<()> {
    let app_data = app_data_dir(&app)?;
    let version = app.package_info().version.to_string();
    blocking(move || {
        create(&app_data, &profile_id, &name, &created_at, &version)?;
        if let Err(e) = prune(&app_data, &profile_id, keep) {
            eprintln!("[backup] pruning failed: {e}");
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn list_backups(app: tauri::AppHandle, profile_id: String) -> Result<BackupList> {
    let app_data = app_data_dir(&app)?;
    blocking(move || list(&app_data, &profile_id)).await
}

/// Check a backup, record the wish to restore it and restart the app.
#[tauri::command]
pub async fn restore_backup(
    app: tauri::AppHandle,
    profile_id: String,
    name: String,
    safety_name: String,
    created_at: String,
) -> Result<()> {
    let app_data = app_data_dir(&app)?;
    let marker = Marker {
        profile_id,
        name,
        safety_name,
        created_at,
    };
    blocking(move || request_restore(&app_data, &marker)).await?;
    app.restart()
}

/// The outcome of a restore at this start, once.
#[tauri::command]
pub fn take_restore_result(app: tauri::AppHandle) -> Result<Option<RestoreResult>> {
    let path = app_data_dir(&app)?.join(RESULT);
    let Ok(bytes) = fs::read(&path) else {
        return Ok(None);
    };
    context(fs::remove_file(&path), &path)?;
    Ok(serde_json::from_slice(&bytes).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROFILE: &str = "11111111-1111-1111-1111-111111111111";

    fn workspace(n: u8) -> String {
        format!("22222222-2222-2222-2222-22222222222{n}")
    }

    fn open(path: &Path) -> Connection {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = Connection::open(path).unwrap();
        conn.busy_timeout(Duration::from_secs(30)).unwrap();
        conn
    }

    fn count(path: &Path) -> i64 {
        open(path)
            .query_row("SELECT COUNT(*) FROM t", [], |r| r.get(0))
            .unwrap()
    }

    /// A profile with three workspaces, each with rows and a file.
    fn profile(app_data: &Path) -> PathBuf {
        let dir = profile_dir(app_data, PROFILE);
        let schema = "CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);";
        open(&dir.join("data.sqlite"))
            .execute_batch(schema)
            .unwrap();
        for n in 1..=3 {
            let ws = dir.join("workspaces").join(workspace(n));
            open(&ws.join("data.sqlite")).execute_batch(schema).unwrap();
            open(&ws.join("data.sqlite"))
                .execute_batch(
                    "CREATE TABLE sync_state (last_pull_revision INTEGER);
                     INSERT INTO sync_state VALUES (42);",
                )
                .unwrap();
            fs::create_dir_all(ws.join("files")).unwrap();
            fs::write(ws.join("files/a.txt"), "same content").unwrap();
        }
        dir
    }

    fn marker(name: &str) -> Marker {
        Marker {
            profile_id: PROFILE.to_string(),
            name: name.to_string(),
            safety_name: format!("{SAFETY_PREFIX}2026-03-01"),
            created_at: "2026-03-01".to_string(),
        }
    }

    fn backup(app_data: &Path, name: &str) {
        create(app_data, PROFILE, name, name, "1.0.0").unwrap();
    }

    #[test]
    fn restores_everything_after_the_data_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let profile = profile(app_data);
        backup(app_data, "2026-01-01");
        fs::remove_dir_all(&profile).unwrap();

        request_restore(app_data, &marker("2026-01-01")).unwrap();
        apply_pending_restore(app_data, "1.0.0");

        assert_eq!(count(&profile.join("data.sqlite")), 1);
        for n in 1..=3 {
            let ws = profile.join("workspaces").join(workspace(n));
            assert_eq!(count(&ws.join("data.sqlite")), 1);
            assert_eq!(
                fs::read_to_string(ws.join("files/a.txt")).unwrap(),
                "same content"
            );
            let position: i64 = open(&ws.join("data.sqlite"))
                .query_row("SELECT last_pull_revision FROM sync_state", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(position, 0);
        }
        // Identical files are stored once.
        let store = backup_root(app_data, PROFILE).join("files");
        assert_eq!(fs::read_dir(store).unwrap().count(), 1);
        assert!(!app_data.join(MARKER).exists());
    }

    #[test]
    fn keeps_the_replaced_state() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let profile = profile(app_data);
        backup(app_data, "2026-01-01");
        open(&profile.join("data.sqlite"))
            .execute_batch("INSERT INTO t VALUES (2)")
            .unwrap();

        request_restore(app_data, &marker("2026-01-01")).unwrap();
        apply_pending_restore(app_data, "1.0.0");

        assert_eq!(count(&profile.join("data.sqlite")), 1);
        let safety = backup_root(app_data, PROFILE).join("before-restore-2026-03-01");
        assert_eq!(count(&safety.join("profile.sqlite")), 2);
    }

    #[test]
    fn refuses_a_damaged_backup_without_touching_the_data() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        profile(app_data);
        backup(app_data, "2026-01-01");
        let root = backup_root(app_data, PROFILE);
        fs::write(root.join("2026-01-01/profile.sqlite"), "garbage").unwrap();

        assert!(request_restore(app_data, &marker("2026-01-01")).is_err());
        assert!(!app_data.join(MARKER).exists());
    }

    #[test]
    fn prunes_old_backups_and_unused_files() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let profile = profile(app_data);
        let extra = profile
            .join("workspaces")
            .join(workspace(1))
            .join("files/b.txt");
        fs::write(&extra, "only in the first backup").unwrap();
        backup(app_data, "2026-01-01");
        fs::remove_file(&extra).unwrap();
        backup(app_data, "before-restore-2025-01-01");
        backup(app_data, "2026-01-02");
        backup(app_data, "2026-01-03");

        prune(app_data, PROFILE, 2).unwrap();

        let root = backup_root(app_data, PROFILE);
        assert_eq!(
            backup_names(&root).unwrap(),
            ["2026-01-02", "2026-01-03", "before-restore-2025-01-01"]
        );
        assert_eq!(fs::read_dir(root.join("files")).unwrap().count(), 1);
    }

    #[test]
    fn backs_up_while_the_app_writes() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().to_path_buf();
        let db = profile(&app_data).join("data.sqlite");
        let writer = std::thread::spawn({
            let db = db.clone();
            move || {
                let conn = open(&db);
                for i in 100..600 {
                    conn.execute("INSERT INTO t VALUES (?1)", [i]).unwrap();
                }
            }
        });
        for i in 0..5 {
            backup(&app_data, &format!("2026-01-0{i}"));
        }
        writer.join().unwrap();

        let root = backup_root(&app_data, PROFILE);
        for name in backup_names(&root).unwrap() {
            let check: String = open(&root.join(name).join("profile.sqlite"))
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .unwrap();
            assert_eq!(check, "ok");
        }
    }
}
