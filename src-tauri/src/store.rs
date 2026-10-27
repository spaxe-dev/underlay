use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const SCHEMA_VERSION: u32 = 1;
const BOARD_EXTENSION: &str = ".underlay.json";
const LEGACY_BOARD_EXTENSION: &str = ".vanvas.json";
const MAX_NAME_CHARS: usize = 120;
const MAX_BOARD_BYTES: usize = 128 * 1024 * 1024;
const MAX_SETTINGS_BYTES: usize = 1024 * 1024;
const MAX_SNAPSHOTS: usize = 8;
const SNAPSHOT_INTERVAL_SECS: u64 = 10 * 60;
const LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    #[serde(default)]
    pub elements: Vec<Value>,
    #[serde(default = "empty_object")]
    pub app_state: Value,
    #[serde(default = "empty_object")]
    pub files: Value,
}

fn empty_object() -> Value {
    json!({})
}

impl Default for Scene {
    fn default() -> Self {
        Self {
            elements: Vec::new(),
            app_state: json!({ "viewBackgroundColor": "#F7F3EA" }),
            files: json!({}),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardFile {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub scene: Scene,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSummary {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub element_count: usize,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedBoard {
    pub board: BoardFile,
    /// None for a normal load, otherwise "backup", "pending-save", or "backup+pending-save".
    pub recovered_from: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedBoard {
    pub updated_at: String,
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub data_root: String,
    pub board_count: usize,
    pub backup_count: usize,
    pub trash_count: usize,
    pub board_bytes: u64,
    pub schema_version: u32,
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn resolve_root_early() -> PathBuf {
    for key in ["UNDERLAY_DATA_DIR", "VANVAS_DATA_DIR"] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
    }
    #[cfg(windows)]
    {
        if Path::new("D:\\").exists() {
            return prefer_existing("D:\\Underlay", "D:\\Vanvas");
        }
    }
    match std::env::var("LOCALAPPDATA") {
        Ok(base) => prefer_existing(
            Path::new(&base).join("Underlay"),
            Path::new(&base).join("Vanvas"),
        ),
        Err(_) => PathBuf::from("UnderlayData"),
    }
}

/// Reuse the pre-rename folder in place when it already holds data, so an
/// existing installation keeps its boards after the rename.
fn prefer_existing(current: impl AsRef<Path>, legacy: impl AsRef<Path>) -> PathBuf {
    let current = current.as_ref();
    let legacy = legacy.as_ref();
    if !current.exists() && legacy.exists() {
        legacy.to_path_buf()
    } else {
        current.to_path_buf()
    }
}

pub fn ensure_layout(root: &Path) -> Result<(), String> {
    for sub in ["boards", "backups", "trash", "logs", "exports"] {
        let path = root.join(sub);
        fs::create_dir_all(&path)
            .map_err(|e| format!("Cannot create data directory {}: {e}", path.display()))?;
    }
    Ok(())
}

pub fn append_log(root: &Path, level: &str, message: &str) {
    let logs = root.join("logs");
    if fs::create_dir_all(&logs).is_err() {
        return;
    }
    let path = logs.join("underlay.log");
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > LOG_MAX_BYTES {
            let rotated = logs.join("underlay.log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&path, &rotated);
        }
    }
    let safe_message: String = message.chars().take(4000).collect();
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(
            file,
            "{} [{}] {}",
            now_iso(),
            level.to_uppercase(),
            safe_message
        );
    }
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 {
        return Err("Invalid board id.".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid characters in board id.".into());
    }
    Ok(())
}

fn validate_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Board name cannot be empty.".into());
    }
    if trimmed.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Board name is too long (max {MAX_NAME_CHARS} characters)."
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_board(board: &BoardFile) -> Result<(), String> {
    validate_id(&board.id)?;
    validate_name(&board.name)?;
    if board.schema_version > SCHEMA_VERSION {
        return Err(format!(
            "This board uses a newer format (v{}) than this version of Underlay supports (v{}). Update Underlay to open it.",
            board.schema_version, SCHEMA_VERSION
        ));
    }
    if board.created_at.trim().is_empty() {
        return Err("Board is missing its creation timestamp.".into());
    }
    Ok(())
}

pub fn boards_dir(root: &Path) -> PathBuf {
    root.join("boards")
}

pub fn board_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    validate_id(id)?;
    let current = boards_dir(root).join(format!("{id}{BOARD_EXTENSION}"));
    if current.exists() {
        return Ok(current);
    }
    let legacy = boards_dir(root).join(format!("{id}{LEGACY_BOARD_EXTENSION}"));
    if legacy.exists() {
        return Ok(legacy);
    }
    Ok(current)
}

fn parse_board(bytes: &[u8], origin: &Path) -> Result<BoardFile, String> {
    let board: BoardFile = serde_json::from_slice(bytes).map_err(|e| {
        format!(
            "Board file {} is not valid Underlay JSON: {e}",
            origin.display()
        )
    })?;
    validate_board(&board)?;
    Ok(board)
}

fn read_board_file(path: &Path) -> Result<BoardFile, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    if meta.len() > MAX_BOARD_BYTES as u64 {
        return Err(format!(
            "Board file {} is larger than the supported {} MB limit.",
            path.display(),
            MAX_BOARD_BYTES / (1024 * 1024)
        ));
    }
    let bytes = fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    parse_board(&bytes, path)
}

fn newest_pending_save(root: &Path, id: &str) -> Option<PathBuf> {
    let prefix = format!(".tmp-{id}-");
    let entries = fs::read_dir(boards_dir(root)).ok()?;
    let mut newest: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(&prefix) && name.ends_with(".json") {
            if let Ok(meta) = entry.metadata() {
                let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                if newest.as_ref().map(|(t, _)| modified > *t).unwrap_or(true) {
                    newest = Some((modified, entry.path()));
                }
            }
        }
    }
    newest.map(|(_, path)| path)
}

fn snapshot_if_due(backups_dir: &Path, current: &Path) -> Result<Option<String>, String> {
    let mut snapshots: Vec<PathBuf> = fs::read_dir(backups_dir)
        .map_err(|e| format!("Cannot read backups: {e}"))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .map(|n| n.to_string_lossy().starts_with("snapshot-"))
                .unwrap_or(false)
        })
        .collect();
    snapshots.sort();

    let due = match snapshots.last().and_then(|p| fs::metadata(p).ok()) {
        Some(meta) => meta
            .modified()
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .map(|elapsed| elapsed.as_secs() >= SNAPSHOT_INTERVAL_SECS)
            .unwrap_or(true),
        None => true,
    };
    if !due {
        return Ok(None);
    }

    let stamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let destination = backups_dir.join(format!("snapshot-{stamp}.json"));
    fs::copy(current, &destination)
        .map_err(|e| format!("Could not create backup snapshot: {e}"))?;

    snapshots.push(destination.clone());
    while snapshots.len() > MAX_SNAPSHOTS {
        if let Some(oldest) = snapshots.first().cloned() {
            let _ = fs::remove_file(oldest);
            snapshots.remove(0);
        } else {
            break;
        }
    }
    Ok(Some(destination.display().to_string()))
}

pub fn save_board(root: &Path, mut board: BoardFile) -> Result<SavedBoard, String> {
    ensure_layout(root)?;
    board.schema_version = SCHEMA_VERSION;
    validate_board(&board)?;
    if board.updated_at.trim().is_empty() {
        board.updated_at = now_iso();
    }
    board.updated_at = now_iso();

    let path = board_path(root, &board.id)?;
    let mut backup_path = None;

    if path.exists() {
        let backups_dir = root.join("backups").join(&board.id);
        fs::create_dir_all(&backups_dir)
            .map_err(|e| format!("Cannot create backups directory: {e}"))?;
        fs::copy(&path, backups_dir.join("previous.underlay.json"))
            .map_err(|e| format!("Could not create a recovery copy: {e}"))?;
        backup_path = snapshot_if_due(&backups_dir, &path)?;
    }

    let bytes =
        serde_json::to_vec_pretty(&board).map_err(|e| format!("Could not serialize board: {e}"))?;
    if bytes.len() > MAX_BOARD_BYTES {
        return Err(format!(
            "Board is too large to save ({} MB). The limit is {} MB.",
            bytes.len() / (1024 * 1024),
            MAX_BOARD_BYTES / (1024 * 1024)
        ));
    }

    fs::create_dir_all(boards_dir(root))
        .map_err(|e| format!("Cannot create boards directory: {e}"))?;
    let tmp = boards_dir(root).join(format!(".tmp-{}-{}.json", board.id, Uuid::new_v4()));
    fs::write(&tmp, &bytes).map_err(|e| format!("Could not write board: {e}"))?;

    // Rename within the same directory is atomic on NTFS; std::fs::rename
    // replaces an existing destination on Windows.
    if let Err(error) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not finalize board save: {error}"));
    }

    append_log(
        root,
        "info",
        &format!(
            "Saved board '{}' ({}), {} bytes",
            board.name,
            board.id,
            bytes.len()
        ),
    );

    Ok(SavedBoard {
        updated_at: board.updated_at,
        backup_path,
    })
}

pub fn load_board(root: &Path, id: &str) -> Result<LoadedBoard, String> {
    ensure_layout(root)?;
    let path = board_path(root, id)?;
    let main = read_board_file(&path).ok();
    let main_mtime = fs::metadata(&path).and_then(|m| m.modified()).ok();

    let pending_path = newest_pending_save(root, id);
    let pending = pending_path.as_ref().and_then(|p| {
        let newer_than_main = match (p.metadata().and_then(|m| m.modified()).ok(), main_mtime) {
            (Some(pending), Some(main)) => pending >= main,
            _ => true,
        };
        if newer_than_main {
            read_board_file(p).ok()
        } else {
            None
        }
    });

    if let Some(board) = pending {
        append_log(
            root,
            "warn",
            &format!("Recovered board '{}' from an interrupted save", id),
        );
        return Ok(LoadedBoard {
            board,
            recovered_from: Some("pending-save".into()),
        });
    }

    if let Some(board) = main {
        return Ok(LoadedBoard {
            board,
            recovered_from: None,
        });
    }

    let backups = root.join("backups").join(id);
    let previous = [
        backups.join("previous.underlay.json"),
        backups.join("previous.vanvas.json"),
    ]
    .into_iter()
    .find(|candidate| candidate.exists());
    if let Some(previous) = previous {
        let board = read_board_file(&previous)?;
        append_log(
            root,
            "warn",
            &format!("Recovered board '{}' from backup", id),
        );
        return Ok(LoadedBoard {
            board,
            recovered_from: Some("backup".into()),
        });
    }

    Err(format!("Board '{id}' was not found."))
}

pub fn list_boards(root: &Path) -> Result<Vec<BoardSummary>, String> {
    ensure_layout(root)?;
    let mut summaries: HashMap<String, (bool, BoardSummary)> = HashMap::new();
    let entries =
        fs::read_dir(boards_dir(root)).map_err(|e| format!("Cannot read boards directory: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_current = name.ends_with(BOARD_EXTENSION);
        if name.starts_with('.') || !(is_current || name.ends_with(LEGACY_BOARD_EXTENSION)) {
            continue;
        }
        match fs::read(&path)
            .map_err(|e| e.to_string())
            .and_then(|bytes| parse_board(&bytes, &path))
        {
            Ok(board) => {
                let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let preferred = summaries
                    .get(&board.id)
                    .map(|(existing_current, _)| is_current && !existing_current)
                    .unwrap_or(true);
                if preferred {
                    summaries.insert(
                        board.id.clone(),
                        (
                            is_current,
                            BoardSummary {
                                id: board.id,
                                name: board.name,
                                created_at: board.created_at,
                                updated_at: board.updated_at,
                                element_count: board.scene.elements.len(),
                                size_bytes,
                            },
                        ),
                    );
                }
            }
            Err(error) => {
                append_log(
                    root,
                    "error",
                    &format!("Skipping unreadable board: {error}"),
                );
            }
        }
    }
    let mut summaries: Vec<BoardSummary> = summaries
        .into_values()
        .map(|(_, summary)| summary)
        .collect();
    summaries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(summaries)
}

pub fn create_board(
    root: &Path,
    name: &str,
    app_state: Option<Value>,
) -> Result<BoardFile, String> {
    ensure_layout(root)?;
    let name = validate_name(name)?;
    let id = Uuid::new_v4().to_string();
    let stamp = now_iso();
    let board = BoardFile {
        schema_version: SCHEMA_VERSION,
        id,
        name,
        created_at: stamp.clone(),
        updated_at: stamp,
        scene: Scene {
            elements: Vec::new(),
            app_state: app_state.unwrap_or_else(|| json!({ "viewBackgroundColor": "#F7F3EA" })),
            files: json!({}),
        },
    };
    save_board(root, board.clone())?;
    Ok(board)
}

pub fn rename_board(root: &Path, id: &str, name: &str) -> Result<BoardFile, String> {
    let mut loaded = load_board(root, id)?;
    loaded.board.name = validate_name(name)?;
    save_board(root, loaded.board.clone())?;
    Ok(loaded.board)
}

pub fn duplicate_board(root: &Path, id: &str) -> Result<BoardFile, String> {
    let loaded = load_board(root, id)?;
    let stamp = now_iso();
    let name = format!("{} (copy)", loaded.board.name);
    let board = BoardFile {
        schema_version: SCHEMA_VERSION,
        id: Uuid::new_v4().to_string(),
        name: truncate_name(&name),
        created_at: stamp.clone(),
        updated_at: stamp,
        scene: loaded.board.scene,
    };
    save_board(root, board.clone())?;
    Ok(board)
}

fn truncate_name(name: &str) -> String {
    name.chars().take(MAX_NAME_CHARS).collect()
}

pub fn delete_board(root: &Path, id: &str) -> Result<String, String> {
    let path = board_path(root, id)?;
    if !path.exists() {
        return Err(format!("Board '{id}' was not found."));
    }
    ensure_layout(root)?;
    let stamp = Utc::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    let trash_path = root
        .join("trash")
        .join(format!("{id}-{stamp}{BOARD_EXTENSION}"));
    fs::rename(&path, &trash_path)
        .map_err(|e| format!("Could not move board to the trash: {e}"))?;
    let sibling = if path.to_string_lossy().ends_with(BOARD_EXTENSION) {
        boards_dir(root).join(format!("{id}{LEGACY_BOARD_EXTENSION}"))
    } else {
        boards_dir(root).join(format!("{id}{BOARD_EXTENSION}"))
    };
    if sibling.exists() {
        let sibling_trash = root
            .join("trash")
            .join(format!("{id}-{stamp}-duplicate{BOARD_EXTENSION}"));
        let _ = fs::rename(&sibling, &sibling_trash);
    }
    append_log(
        root,
        "info",
        &format!("Moved board '{}' to {}", id, trash_path.display()),
    );
    Ok(trash_path.display().to_string())
}

pub fn export_board(
    root: &Path,
    id: &str,
    destination: &Path,
    format: &str,
) -> Result<String, String> {
    let loaded = load_board(root, id)?;
    let value = if format == "excalidraw" {
        json!({
            "type": "excalidraw",
            "version": 2,
            "source": "underlay",
            "elements": loaded.board.scene.elements,
            "appState": loaded.board.scene.app_state,
            "files": loaded.board.scene.files,
        })
    } else {
        serde_json::to_value(&loaded.board)
            .map_err(|e| format!("Could not serialize board: {e}"))?
    };
    let bytes = serde_json::to_vec_pretty(&value)
        .map_err(|e| format!("Could not serialize export: {e}"))?;
    fs::write(destination, bytes)
        .map_err(|e| format!("Could not write {}: {e}", destination.display()))?;
    Ok(destination.display().to_string())
}

pub fn import_board(
    root: &Path,
    source: &Path,
    requested_name: Option<String>,
) -> Result<BoardFile, String> {
    ensure_layout(root)?;
    let meta =
        fs::metadata(source).map_err(|e| format!("Cannot read {}: {e}", source.display()))?;
    if meta.len() > MAX_BOARD_BYTES as u64 {
        return Err("That file is too large to import.".into());
    }
    let bytes = fs::read(source).map_err(|e| format!("Cannot read {}: {e}", source.display()))?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("{} is not valid JSON: {e}", source.display()))?;

    let fallback_name = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Imported board".to_string());

    let mut board = if value.get("schemaVersion").is_some() {
        serde_json::from_value::<BoardFile>(value)
            .map_err(|e| format!("This is not a valid Underlay board file: {e}"))?
    } else if value.get("type").and_then(Value::as_str) == Some("excalidraw") {
        BoardFile {
            schema_version: SCHEMA_VERSION,
            id: Uuid::new_v4().to_string(),
            name: fallback_name.clone(),
            created_at: now_iso(),
            updated_at: now_iso(),
            scene: Scene {
                elements: value
                    .get("elements")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
                app_state: value.get("appState").cloned().unwrap_or_else(empty_object),
                files: value.get("files").cloned().unwrap_or_else(empty_object),
            },
        }
    } else {
        return Err(
            "Unrecognized file. Import an Underlay board (.underlay.json or legacy .vanvas.json) or an Excalidraw scene (.excalidraw)."
                .into(),
        );
    };

    board.id = Uuid::new_v4().to_string();
    board.schema_version = SCHEMA_VERSION;
    board.name = validate_name(requested_name.as_deref().unwrap_or_else(|| {
        if board.name.trim().is_empty() {
            &fallback_name
        } else {
            &board.name
        }
    }))?;
    let stamp = now_iso();
    board.created_at = stamp.clone();
    board.updated_at = stamp;
    save_board(root, board.clone())?;
    Ok(board)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
    let tmp = parent.join(format!(".tmp-settings-{}.json", Uuid::new_v4()));
    fs::write(&tmp, bytes).map_err(|e| format!("Could not write settings: {e}"))?;
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not finalize settings save: {error}"));
    }
    Ok(())
}

pub fn read_settings(root: &Path) -> Value {
    let path = root.join("settings.json");
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
        Err(_) => json!({}),
    }
}

pub fn write_settings(root: &Path, settings: Value) -> Result<(), String> {
    ensure_layout(root)?;
    if !settings.is_object() {
        return Err("Settings must be a JSON object.".into());
    }
    let bytes = serde_json::to_vec_pretty(&settings)
        .map_err(|e| format!("Could not serialize settings: {e}"))?;
    if bytes.len() > MAX_SETTINGS_BYTES {
        return Err("Settings file is unexpectedly large.".into());
    }
    let path = root.join("settings.json");
    if path.exists() {
        let _ = fs::copy(&path, root.join("settings.previous.json"));
    }
    atomic_write(&path, &bytes)
}

pub fn storage_info(root: &Path) -> StorageInfo {
    let list = list_boards(root).unwrap_or_default();
    let board_bytes = list.iter().map(|b| b.size_bytes).sum();
    let backup_count = count_files(&root.join("backups"));
    let trash_count = count_files(&root.join("trash"));
    StorageInfo {
        data_root: root.display().to_string(),
        board_count: list.len(),
        backup_count,
        trash_count,
        board_bytes,
        schema_version: SCHEMA_VERSION,
    }
}

fn count_files(dir: &Path) -> usize {
    fn walk(dir: &Path) -> usize {
        fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| {
                        if entry.path().is_dir() {
                            walk(&entry.path())
                        } else {
                            1
                        }
                    })
                    .sum()
            })
            .unwrap_or(0)
    }
    walk(dir)
}

pub fn write_bytes(destination: &Path, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_BOARD_BYTES {
        return Err("Export is too large.".into());
    }
    if let Some(parent) = destination.parent() {
        if !parent.exists() {
            return Err(format!("Folder does not exist: {}", parent.display()));
        }
    }
    fs::write(destination, bytes)
        .map_err(|e| format!("Could not write {}: {e}", destination.display()))?;
    Ok(destination.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn test_root() -> TempDir {
        tempfile::tempdir().expect("temp dir")
    }

    fn sample(name: &str) -> BoardFile {
        let stamp = now_iso();
        BoardFile {
            schema_version: SCHEMA_VERSION,
            id: Uuid::new_v4().to_string(),
            name: name.into(),
            created_at: stamp.clone(),
            updated_at: stamp,
            scene: Scene {
                elements: vec![json!({"type": "rectangle", "id": "abc"})],
                app_state: json!({"viewBackgroundColor": "#ffffff"}),
                files: json!({}),
            },
        }
    }

    #[test]
    fn save_load_roundtrip_and_atomic_cleanup() {
        let root = test_root();
        let board = sample("Roundtrip");
        save_board(root.path(), board.clone()).unwrap();
        let loaded = load_board(root.path(), &board.id).unwrap();
        assert_eq!(loaded.board.id, board.id);
        assert_eq!(loaded.board.name, "Roundtrip");
        assert_eq!(loaded.board.scene.elements.len(), 1);
        assert!(loaded.recovered_from.is_none());

        let leftovers: Vec<_> = fs::read_dir(boards_dir(root.path()))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with(".tmp-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temporary save files should be cleaned up"
        );
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let root = test_root();
        assert!(board_path(root.path(), "../../evil").is_err());
        assert!(load_board(root.path(), "../settings").is_err());
        assert!(delete_board(root.path(), "..\\evil").is_err());
    }

    #[test]
    fn rejects_empty_names() {
        let root = test_root();
        assert!(create_board(root.path(), "   ", None).is_err());
    }

    #[test]
    fn keeps_previous_backup_and_recovers_corrupt_main() {
        let root = test_root();
        let mut board = sample("Recoverable");
        save_board(root.path(), board.clone()).unwrap();
        board.name = "Second version".into();
        save_board(root.path(), board.clone()).unwrap();

        // Corrupt the main file; load should fall back to the previous copy.
        let main = board_path(root.path(), &board.id).unwrap();
        fs::write(&main, b"{ not valid json").unwrap();
        let loaded = load_board(root.path(), &board.id).unwrap();
        assert_eq!(loaded.recovered_from.as_deref(), Some("backup"));
        assert!(!loaded.board.name.is_empty());
    }

    #[test]
    fn recovers_newer_pending_save() {
        let root = test_root();
        let board = sample("Pending");
        save_board(root.path(), board.clone()).unwrap();
        let pending = boards_dir(root.path()).join(format!(".tmp-{}-crash.json", board.id));
        let mut recovering = board.clone();
        recovering.name = "Recovered from tmp".into();
        fs::write(&pending, serde_json::to_vec(&recovering).unwrap()).unwrap();
        let loaded = load_board(root.path(), &board.id).unwrap();
        assert_eq!(loaded.recovered_from.as_deref(), Some("pending-save"));
        assert_eq!(loaded.board.name, "Recovered from tmp");
    }

    #[test]
    fn delete_moves_to_trash_and_hides_from_list() {
        let root = test_root();
        let board = sample("Trash me");
        save_board(root.path(), board.clone()).unwrap();
        let trashed = delete_board(root.path(), &board.id).unwrap();
        assert!(Path::new(&trashed).exists());
        assert!(list_boards(root.path()).unwrap().is_empty());
        assert!(!board_path(root.path(), &board.id).unwrap().exists());
    }

    #[test]
    fn duplicate_assigns_new_identity() {
        let root = test_root();
        let board = sample("Original");
        save_board(root.path(), board.clone()).unwrap();
        let copy = duplicate_board(root.path(), &board.id).unwrap();
        assert_ne!(copy.id, board.id);
        assert_eq!(copy.name, "Original (copy)");
        assert_eq!(list_boards(root.path()).unwrap().len(), 2);
    }

    #[test]
    fn imports_excalidraw_scene_with_new_id() {
        let root = test_root();
        let source = root.path().join("scene.excalidraw");
        fs::write(
            &source,
            serde_json::to_vec(&json!({
                "type": "excalidraw",
                "version": 2,
                "source": "test",
                "elements": [{"type": "ellipse", "id": "one"}],
                "appState": {"viewBackgroundColor": "#eee"},
                "files": {}
            }))
            .unwrap(),
        )
        .unwrap();
        let imported = import_board(root.path(), &source, None).unwrap();
        assert_eq!(imported.scene.elements.len(), 1);
        assert_eq!(imported.name, "scene");
        assert!(load_board(root.path(), &imported.id).is_ok());
    }

    #[test]
    fn rejects_unknown_import_format() {
        let root = test_root();
        let source = root.path().join("notes.txt");
        fs::write(&source, "hello").unwrap();
        assert!(import_board(root.path(), &source, None).is_err());
    }

    #[test]
    fn settings_roundtrip_and_previous_copy() {
        let root = test_root();
        write_settings(root.path(), json!({"theme": "dark"})).unwrap();
        assert_eq!(read_settings(root.path())["theme"], "dark");
        write_settings(root.path(), json!({"theme": "light"})).unwrap();
        assert!(root.path().join("settings.previous.json").exists());
        assert_eq!(read_settings(root.path())["theme"], "light");
    }

    #[test]
    fn storage_info_counts_boards() {
        let root = test_root();
        save_board(root.path(), sample("One")).unwrap();
        save_board(root.path(), sample("Two")).unwrap();
        let info = storage_info(root.path());
        assert_eq!(info.board_count, 2);
        assert!(info.board_bytes > 0);
    }

    #[test]
    fn exports_underlay_and_excalidraw_json() {
        let root = test_root();
        let board = sample("Exportable");
        save_board(root.path(), board.clone()).unwrap();
        let underlay_path = root.path().join("out.underlay.json");
        export_board(root.path(), &board.id, &underlay_path, "underlay").unwrap();
        let parsed: Value = serde_json::from_slice(&fs::read(&underlay_path).unwrap()).unwrap();
        assert_eq!(parsed["schemaVersion"], SCHEMA_VERSION);

        let excalidraw_path = root.path().join("out.excalidraw");
        export_board(root.path(), &board.id, &excalidraw_path, "excalidraw").unwrap();
        let parsed: Value = serde_json::from_slice(&fs::read(&excalidraw_path).unwrap()).unwrap();
        assert_eq!(parsed["type"], "excalidraw");
        assert_eq!(parsed["source"], "underlay");
    }

    fn write_legacy_board(root: &Path, board: &BoardFile) -> PathBuf {
        let path = boards_dir(root).join(format!("{}{LEGACY_BOARD_EXTENSION}", board.id));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, serde_json::to_vec_pretty(board).unwrap()).unwrap();
        path
    }

    #[test]
    fn lists_and_saves_legacy_vanvas_boards_in_place() {
        let root = test_root();
        let mut board = sample("Legacy board");
        board.name = "Legacy renamed".into();
        let legacy_path = write_legacy_board(root.path(), &board);

        let listed = list_boards(root.path()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, board.id);
        assert_eq!(
            load_board(root.path(), &board.id).unwrap().board.name,
            "Legacy renamed"
        );

        board.name = "Legacy saved".into();
        save_board(root.path(), board.clone()).unwrap();
        assert!(legacy_path.exists());
        assert!(!boards_dir(root.path())
            .join(format!("{}{BOARD_EXTENSION}", board.id))
            .exists());
        assert!(root
            .path()
            .join("backups")
            .join(&board.id)
            .join("previous.underlay.json")
            .exists());
        assert_eq!(
            load_board(root.path(), &board.id).unwrap().board.name,
            "Legacy saved"
        );
    }

    #[test]
    fn recovers_legacy_previous_backup() {
        let root = test_root();
        let board = sample("Legacy backup");
        let backup = root
            .path()
            .join("backups")
            .join(&board.id)
            .join("previous.vanvas.json");
        fs::create_dir_all(backup.parent().unwrap()).unwrap();
        fs::write(&backup, serde_json::to_vec(&board).unwrap()).unwrap();

        let loaded = load_board(root.path(), &board.id).unwrap();
        assert_eq!(loaded.recovered_from.as_deref(), Some("backup"));
        assert_eq!(loaded.board.name, "Legacy backup");
    }

    #[test]
    fn duplicate_board_files_are_listed_once() {
        let root = test_root();
        let board = sample("Duplicate");
        write_legacy_board(root.path(), &board);
        let current = boards_dir(root.path()).join(format!("{}{BOARD_EXTENSION}", board.id));
        let mut newest = board.clone();
        newest.name = "Current copy".into();
        fs::write(&current, serde_json::to_vec(&newest).unwrap()).unwrap();

        let listed = list_boards(root.path()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "Current copy");
        assert_eq!(
            load_board(root.path(), &board.id).unwrap().board.name,
            "Current copy"
        );

        delete_board(root.path(), &board.id).unwrap();
        assert!(list_boards(root.path()).unwrap().is_empty());
        assert!(!current.exists());
        assert!(!boards_dir(root.path())
            .join(format!("{}{LEGACY_BOARD_EXTENSION}", board.id))
            .exists());
    }
}
