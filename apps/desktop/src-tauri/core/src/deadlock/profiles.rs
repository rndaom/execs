//! Deadlock profile storage, live projection (`pakNN_dir.vpk`, `gameinfo.gi`,
//! user `.cfg` files), mod library actions, and launch option sync.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::archive::{extract_archive, ArchiveLimits, MAX_IMPORTED_CFG_BYTES};
use crate::finder::{discover_steam_roots, normalize_deadlock_root, read_deadlock_client_version};
use crate::game::GameId;
use crate::hash::{
    create_dir_all_within, metadata_is_link, read_small_file_bounded, read_small_text_bounded,
    remove_file_force_within, remove_tree_within, sha256_file, sha256_hex, validate_dir_within,
    validate_file_within, write_atomic_within,
};
use crate::launch::{
    pick_steam_account_for_app_from, read_steam_launch_options_for_app_from,
    sanitize_deadlock_launch_options, write_steam_launch_options_for_app_from, LaunchWriteReason,
    DEADLOCK_APP,
};
use crate::mods::MAX_MOD_BYTES;
use crate::process_lock::{live_process_names, refuse_if_game_running_among, steam_running_among};
use crate::profile::ProfileError;

const PROFILE_NAME_MAX: usize = 80;

use super::gameinfo::{
    has_addons_search_path, is_custom_gameinfo_against, load_stock_snapshot, parse_pgi_version,
    patch_addons_search_path, snapshot_stock_gameinfo, verify_custom_gameinfo_pgi, GameInfoCheck,
    GameInfoMode, MAX_GAMEINFO_BYTES, PGI_MISMATCH_PREFIX,
};
use super::vpk_meta::{
    compute_mod_conflicts, inspect_vpk_bytes, parse_mods_txt_titles, DeadlockModConflict,
    DeadlockVpkInfo,
};
use super::{
    deadlock_blobs_dir, deadlock_gameinfo_stock_dir, deadlock_profiles_dir, live_addons_dir,
    live_cfg_dir, live_gameinfo_path, try_default_deadlock_data_dir,
};

const SCHEMA_VERSION: u32 = 1;
const MAX_ADDON_SLOTS: usize = 99;
const MAX_CFG_FILES_PER_PROFILE: usize = 64;
const MAX_READONLY_GAME_CFGS: usize = 64;
const LIVE_DEADLOCK_SETTINGS_FILES: &[&str] = &[
    "user_convars_0_slot0.vcfg",
    "user_keys_0_slot0.vcfg",
    "machine_convars.vcfg",
    "video.txt",
];
const MAX_MANIFEST_BYTES: usize = 4 * 1024 * 1024;
const MAX_INDEX_BYTES: usize = 16 * 1024 * 1024;
const VPK_MAGIC: [u8; 4] = [0x34, 0x12, 0xAA, 0x55];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockModSource {
    External,
    Local {
        #[serde(rename = "fileName")]
        file_name: String,
    },
    GameBanana {
        id: u64,
        section: String,
        #[serde(rename = "fileId")]
        file_id: u64,
        #[serde(rename = "fileName")]
        file_name: String,
        #[serde(rename = "pageUrl")]
        page_url: String,
        author: Option<String>,
        version: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockModRecord {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_for_client: Option<String>,
    pub source: DeadlockModSource,
    pub enabled: bool,
    pub blob_sha256: String,
    pub bytes: u64,
    pub files_count: usize,
    pub original_name: String,
    pub installed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockModView {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_for_client: Option<String>,
    pub source: DeadlockModSource,
    pub enabled: bool,
    pub blob_sha256: String,
    pub bytes: u64,
    pub files_count: usize,
    pub original_name: String,
    pub installed_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pak_name: Option<String>,
    pub client_mismatch: bool,
    pub conflict_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockArchiveVpkEntry {
    pub archive_path: String,
    pub title: String,
    pub bytes: u64,
    pub files_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_for_client: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DeadlockStagedVpk {
    pub entry: DeadlockArchiveVpkEntry,
    pub vpk_bytes: Vec<u8>,
    pub info: DeadlockVpkInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockCfgFile {
    pub path: String,
    pub text: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockProfileSummary {
    pub id: String,
    pub name: String,
    pub mod_count: usize,
    pub enabled_mod_count: usize,
    pub gameinfo_mode: GameInfoMode,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockLibrary {
    pub deadlock_root: String,
    pub active_profile_id: Option<String>,
    pub profiles: Vec<DeadlockProfileSummary>,
    pub client_version: Option<String>,
    pub gameinfo: GameInfoCheck,
    pub live_addon_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockProfileDetail {
    pub id: String,
    pub name: String,
    pub gameinfo_mode: GameInfoMode,
    pub gameinfo_pgi: Option<String>,
    pub gameinfo_check: GameInfoCheck,
    pub launch_options: String,
    pub mods: Vec<DeadlockModView>,
    pub conflicts: Vec<DeadlockModConflict>,
    pub cfg_files: Vec<DeadlockCfgFile>,
    pub client_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockLaunchSyncStatus {
    pub profile_options: String,
    pub steam_options: Option<String>,
    pub in_sync: bool,
    pub steam_running: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockSetLaunchResult {
    pub launch_options: String,
    pub steam_write: LaunchWriteReason,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeadlockIndex {
    version: u32,
    deadlock_root: String,
    active_profile_id: Option<String>,
    profiles: Vec<DeadlockProfileMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeadlockProfileMeta {
    id: String,
    name: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeadlockManifest {
    version: u32,
    id: String,
    name: String,
    gameinfo_mode: GameInfoMode,
    gameinfo_pgi: Option<String>,
    #[serde(default)]
    has_custom_gameinfo: bool,
    #[serde(default)]
    launch_options: String,
    #[serde(default)]
    mods: Vec<DeadlockModRecord>,
    #[serde(default)]
    cfg_files: Vec<String>,
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_token(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn validate_profile_id(id: &str) -> Result<(), ProfileError> {
    if is_valid_token(id) {
        Ok(())
    } else {
        Err(ProfileError::Io(
            "Invalid Deadlock profile identifier.".into(),
        ))
    }
}

fn normalize_root(root: &Path) -> Result<PathBuf, ProfileError> {
    normalize_deadlock_root(root).map_err(|err| ProfileError::Io(err.message()))
}

fn validate_profile_name(raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > PROFILE_NAME_MAX
        || trimmed.chars().any(char::is_control)
    {
        return Err(ProfileError::Io(
            "Enter a profile name up to 80 characters without control characters.".into(),
        ));
    }
    Ok(trimmed.to_string())
}

fn is_pak_slot_name(name: &str) -> Option<u8> {
    let lower = name.to_ascii_lowercase();
    let num = lower.strip_prefix("pak")?.strip_suffix("_dir.vpk")?;
    if num.len() != 2 || !num.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let slot: u8 = num.parse().ok()?;
    (1..=MAX_ADDON_SLOTS as u8).contains(&slot).then_some(slot)
}

pub fn format_pak_slot_name(slot: u8) -> String {
    format!("pak{slot:02}_dir.vpk")
}

/// Only editable plain user `.cfg` files belong to profiles; Valve's own
/// shipped configs (`citadel_*.cfg`, `.vcfg`, `.lst`, `.vdf`, `video.txt`)
/// are always left untouched.
pub fn is_protected_deadlock_cfg_path(rel: &str) -> bool {
    let lower = rel.trim().replace('\\', "/").to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    !file_name.ends_with(".cfg")
        || file_name.starts_with("citadel_")
        || file_name.contains(".vcfg")
        || file_name == "video.txt"
}

pub fn normalize_deadlock_cfg_path(raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed.trim_start_matches('/');
    if stripped.is_empty()
        || stripped.len() > 160
        || stripped.contains('\0')
        || stripped.chars().any(char::is_control)
    {
        return Err(ProfileError::Io("Invalid cfg file path.".into()));
    }
    let path = Path::new(stripped);
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(seg) => {
                let s = seg
                    .to_str()
                    .ok_or_else(|| ProfileError::Io("Invalid UTF-8 cfg path.".into()))?;
                if s.contains(':') || s.starts_with('.') {
                    return Err(ProfileError::Io("Invalid cfg file name.".into()));
                }
                parts.push(s.to_string());
            }
            _ => return Err(ProfileError::Io("Cfg path must be relative.".into())),
        }
    }
    if parts.is_empty() || parts.len() > 6 {
        return Err(ProfileError::Io("Cfg path depth is unsupported.".into()));
    }
    let normalized = parts.join("/");
    if is_protected_deadlock_cfg_path(&normalized) {
        return Err(ProfileError::Io(
            "Only user .cfg files can be edited here; shipped Valve configs are protected.".into(),
        ));
    }
    Ok(normalized)
}

fn ensure_store_dirs(data_dir: &Path) -> Result<(), ProfileError> {
    for dir in [
        deadlock_profiles_dir(data_dir),
        deadlock_blobs_dir(data_dir),
        deadlock_gameinfo_stock_dir(data_dir),
    ] {
        fs::create_dir_all(&dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    Ok(())
}

fn load_index(data_dir: &Path) -> Result<DeadlockIndex, ProfileError> {
    let profiles_dir = deadlock_profiles_dir(data_dir);
    let path = profiles_dir.join("index.json");
    if !path.exists() {
        return Ok(DeadlockIndex {
            version: SCHEMA_VERSION,
            ..Default::default()
        });
    }
    validate_file_within(&profiles_dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_MANIFEST_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid Deadlock profile index: {err}")))
}

fn save_index(data_dir: &Path, index: &DeadlockIndex) -> Result<(), ProfileError> {
    let profiles_dir = deadlock_profiles_dir(data_dir);
    let bytes =
        serde_json::to_vec_pretty(index).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(&profiles_dir, &profiles_dir.join("index.json"), &bytes)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

fn profile_dir(data_dir: &Path, profile_id: &str) -> Result<PathBuf, ProfileError> {
    validate_profile_id(profile_id)?;
    Ok(deadlock_profiles_dir(data_dir).join(profile_id))
}

fn load_manifest(data_dir: &Path, profile_id: &str) -> Result<DeadlockManifest, ProfileError> {
    let dir = profile_dir(data_dir, profile_id)?;
    let path = dir.join("manifest.json");
    validate_file_within(&dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_MANIFEST_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid Deadlock profile manifest: {err}")))
}

fn save_manifest(data_dir: &Path, manifest: &DeadlockManifest) -> Result<(), ProfileError> {
    let dir = profile_dir(data_dir, &manifest.id)?;
    create_dir_all_within(&deadlock_profiles_dir(data_dir), &dir)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes =
        serde_json::to_vec_pretty(manifest).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(&dir, &dir.join("manifest.json"), &bytes)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

fn store_blob_and_index(
    data_dir: &Path,
    vpk_bytes: &[u8],
    entry_paths: &[String],
) -> Result<String, ProfileError> {
    let blobs_dir = deadlock_blobs_dir(data_dir);
    fs::create_dir_all(&blobs_dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    let sha = sha256_hex(vpk_bytes);
    let blob_path = blobs_dir.join(format!("{sha}.vpk"));
    if !blob_path.exists() {
        write_atomic_within(&blobs_dir, &blob_path, vpk_bytes)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    let idx_path = blobs_dir.join(format!("{sha}.index.json"));
    if !idx_path.exists() {
        let json =
            serde_json::to_vec(entry_paths).map_err(|err| ProfileError::Io(err.to_string()))?;
        write_atomic_within(&blobs_dir, &idx_path, &json)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    Ok(sha)
}

fn load_blob_entry_paths(data_dir: &Path, sha: &str) -> Result<Vec<String>, ProfileError> {
    if !is_valid_token(sha) {
        return Err(ProfileError::Io("Invalid blob digest.".into()));
    }
    let blobs_dir = deadlock_blobs_dir(data_dir);
    let idx_path = blobs_dir.join(format!("{sha}.index.json"));
    if idx_path.exists() {
        validate_file_within(&blobs_dir, &idx_path)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let text = read_small_text_bounded(&idx_path, MAX_INDEX_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        if let Ok(paths) = serde_json::from_str::<Vec<String>>(&text) {
            return Ok(paths);
        }
    }
    let blob_path = blobs_dir.join(format!("{sha}.vpk"));
    validate_file_within(&blobs_dir, &blob_path)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes = fs::read(&blob_path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let info = inspect_vpk_bytes(&bytes)?;
    let _ = serde_json::to_vec(&info.entry_paths).map(|json| {
        let _ = write_atomic_within(&blobs_dir, &idx_path, &json);
    });
    Ok(info.entry_paths)
}

fn prune_unused_blobs(data_dir: &Path, index: &DeadlockIndex) {
    let blobs_dir = deadlock_blobs_dir(data_dir);
    if !blobs_dir.is_dir() {
        return;
    }
    let mut keep = BTreeSet::new();
    for meta in &index.profiles {
        if let Ok(manifest) = load_manifest(data_dir, &meta.id) {
            for m in manifest.mods {
                keep.insert(m.blob_sha256);
            }
        }
    }
    let Ok(entries) = fs::read_dir(&blobs_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let stem = name
            .strip_suffix(".vpk")
            .or_else(|| name.strip_suffix(".index.json"));
        if let Some(sha) = stem {
            if !keep.contains(sha) {
                let _ = remove_file_force_within(&blobs_dir, &path);
            }
        }
    }
}

fn read_live_gameinfo(root: &Path) -> Result<String, ProfileError> {
    let path = live_gameinfo_path(root);
    validate_file_within(root, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    read_small_text_bounded(&path, MAX_GAMEINFO_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

fn read_profile_gameinfo(
    data_dir: &Path,
    profile_id: &str,
) -> Result<Option<String>, ProfileError> {
    let dir = profile_dir(data_dir, profile_id)?;
    let path = dir.join("gameinfo.gi");
    if !path.exists() {
        return Ok(None);
    }
    validate_file_within(&dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    read_small_text_bounded(&path, MAX_GAMEINFO_BYTES)
        .map(Some)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

fn check_gameinfo_status(
    data_dir: &Path,
    root: &Path,
    manifest: Option<&DeadlockManifest>,
) -> GameInfoCheck {
    let live_text = read_live_gameinfo(root).ok();
    let live_pgi_version = live_text.as_deref().and_then(parse_pgi_version);
    let addons_enabled = live_text.as_deref().is_some_and(has_addons_search_path);
    let stock_baseline = live_pgi_version
        .as_deref()
        .and_then(|pgi| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), pgi));
    let live_is_custom = live_text
        .as_deref()
        .is_some_and(|text| is_custom_gameinfo_against(text, stock_baseline.as_deref()));

    match manifest {
        Some(m) => {
            let profile_pgi_version = m.gameinfo_pgi.clone();
            let pgi_mismatch = match (
                m.gameinfo_mode,
                live_pgi_version.as_deref(),
                profile_pgi_version.as_deref(),
            ) {
                (GameInfoMode::Custom, Some(live), Some(prof)) => live != prof,
                _ => false,
            };
            GameInfoCheck {
                mode: m.gameinfo_mode,
                live_pgi_version,
                profile_pgi_version,
                pgi_mismatch,
                addons_enabled,
                live_is_custom,
            }
        }
        None => GameInfoCheck {
            mode: if live_is_custom {
                GameInfoMode::Custom
            } else {
                GameInfoMode::StockManaged
            },
            live_pgi_version,
            profile_pgi_version: None,
            pgi_mismatch: false,
            addons_enabled,
            live_is_custom,
        },
    }
}

fn scan_live_addon_slots(root: &Path) -> Result<Vec<(u8, String, PathBuf)>, ProfileError> {
    let addons = live_addons_dir(root);
    if !addons.exists() {
        return Ok(Vec::new());
    }
    validate_dir_within(root, &addons).map_err(|err| ProfileError::Io(err.to_string()))?;
    let mut items = Vec::new();
    let entries = fs::read_dir(&addons).map_err(|err| ProfileError::Io(err.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if metadata_is_link(&meta) || !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(slot) = is_pak_slot_name(&name) {
            items.push((slot, name, path));
        }
    }
    items.sort_by_key(|(slot, _, _)| *slot);
    Ok(items)
}

fn scan_user_cfg_files(root: &Path) -> Result<Vec<(String, String)>, ProfileError> {
    let cfg_dir = live_cfg_dir(root);
    if !cfg_dir.exists() {
        return Ok(Vec::new());
    }
    validate_dir_within(root, &cfg_dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    let mut found = Vec::new();
    collect_user_cfgs_recursive(&cfg_dir, &cfg_dir, 0, &mut found)?;
    found.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(found)
}

fn collect_user_cfgs_recursive(
    cfg_root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<(String, String)>,
) -> Result<(), ProfileError> {
    if depth > 6 {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if metadata_is_link(&meta) {
            continue;
        }
        if meta.is_dir() {
            collect_user_cfgs_recursive(cfg_root, &path, depth + 1, out)?;
        } else if meta.is_file() {
            let rel = path
                .strip_prefix(cfg_root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if is_protected_deadlock_cfg_path(&rel) {
                continue;
            }
            if let Ok(rel_norm) = normalize_deadlock_cfg_path(&rel) {
                let text = read_small_text_bounded(&path, MAX_IMPORTED_CFG_BYTES)
                    .map_err(|err| ProfileError::Io(err.to_string()))?;
                out.push((rel_norm, text));
                if out.len() >= MAX_CFG_FILES_PER_PROFILE {
                    break;
                }
            }
        }
    }
    Ok(())
}

fn touch_profile_updated(data_dir: &Path, profile_id: &str) -> Result<(), ProfileError> {
    let mut index = load_index(data_dir)?;
    if let Some(meta) = index.profiles.iter_mut().find(|p| p.id == profile_id) {
        meta.updated_at = now_millis();
    }
    save_index(data_dir, &index)
}

fn resolve_target_gameinfo_text(
    data_dir: &Path,
    root: &Path,
    manifest: &DeadlockManifest,
) -> Result<String, ProfileError> {
    let live_text = read_live_gameinfo(root)?;
    let enable_addons = manifest.mods.iter().any(|m| m.enabled);
    match manifest.gameinfo_mode {
        GameInfoMode::StockManaged => {
            let _ = snapshot_stock_gameinfo(&deadlock_gameinfo_stock_dir(data_dir), &live_text)?;
            let stock_dir = deadlock_gameinfo_stock_dir(data_dir);
            let baseline = if let Some(pgi) = parse_pgi_version(&live_text) {
                if let Some(stock) = load_stock_snapshot(&stock_dir, &pgi) {
                    stock
                } else {
                    live_text
                }
            } else {
                live_text
            };
            patch_addons_search_path(&baseline, enable_addons)
        }
        GameInfoMode::Custom => {
            let profile_text = read_profile_gameinfo(data_dir, &manifest.id)?.ok_or_else(|| {
                ProfileError::Io(
                    "This profile's custom gameinfo.gi file is missing. Reset it to stock or recapture from live."
                        .into(),
                )
            })?;
            verify_custom_gameinfo_pgi(&live_text, &profile_text)?;
            patch_addons_search_path(&profile_text, enable_addons)
        }
    }
}

fn project_live_deadlock_with<I, S>(
    data_dir: &Path,
    root: &Path,
    previous_manifest: Option<&DeadlockManifest>,
    target: &DeadlockManifest,
    process_names: I,
) -> Result<(), ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let enabled_mods: Vec<&DeadlockModRecord> = target.mods.iter().filter(|m| m.enabled).collect();
    if enabled_mods.len() > MAX_ADDON_SLOTS {
        return Err(ProfileError::Io(format!(
            "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addon VPKs at once."
        )));
    }

    let blobs_dir = deadlock_blobs_dir(data_dir);
    let mut staged_blobs: Vec<(u8, String, PathBuf)> = Vec::with_capacity(enabled_mods.len());
    for (idx, record) in enabled_mods.iter().enumerate() {
        if !is_valid_token(&record.blob_sha256) {
            return Err(ProfileError::Io(format!(
                "Mod {} has an invalid stored digest.",
                record.name
            )));
        }
        let blob_path = blobs_dir.join(format!("{}.vpk", record.blob_sha256));
        validate_file_within(&blobs_dir, &blob_path)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let actual_sha =
            sha256_file(&blob_path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if actual_sha != record.blob_sha256 {
            return Err(ProfileError::Io(format!(
                "Stored blob for mod {} failed checksum verification.",
                record.name
            )));
        }
        let slot = (idx + 1) as u8;
        staged_blobs.push((slot, record.blob_sha256.clone(), blob_path));
    }

    // Verify custom/stock gameinfo.gi and PGIVersion BEFORE touching live files.
    let target_gameinfo = resolve_target_gameinfo_text(data_dir, &root, target)?;

    // Validate & read all target user cfgs before mutating live cfg/ folder.
    let prof_dir = profile_dir(data_dir, &target.id)?;
    let prof_cfg_root = prof_dir.join("cfg");
    let mut target_cfgs: Vec<(String, Vec<u8>)> = Vec::with_capacity(target.cfg_files.len());
    for rel in &target.cfg_files {
        let norm = normalize_deadlock_cfg_path(rel)?;
        let src = prof_cfg_root.join(&norm);
        validate_file_within(&prof_cfg_root, &src)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let bytes = read_small_file_bounded(&src, MAX_IMPORTED_CFG_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        target_cfgs.push((norm, bytes));
    }

    // Project addons/pak01_dir.vpk..pakNN_dir.vpk.
    let citadel = citadel_dir_validated(&root)?;
    let addons = citadel.join("addons");
    create_dir_all_within(&root, &addons).map_err(|err| ProfileError::Io(err.to_string()))?;

    let expected_slots: BTreeSet<String> = staged_blobs
        .iter()
        .map(|(slot, _, _)| format_pak_slot_name(*slot))
        .collect();

    for (slot, sha, blob_path) in staged_blobs {
        let dest = addons.join(format_pak_slot_name(slot));
        let unchanged = dest.exists()
            && validate_file_within(&root, &dest).is_ok()
            && sha256_file(&dest).ok().as_deref() == Some(sha.as_str());
        if !unchanged {
            let bytes = fs::read(&blob_path).map_err(|err| ProfileError::Io(err.to_string()))?;
            write_atomic_within(&root, &dest, &bytes)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
    }

    // Remove only stale pakNN_dir.vpk files beyond our enabled slots.
    if let Ok(entries) = fs::read_dir(&addons) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_pak_slot_name(&name).is_some()
                && !expected_slots.contains(&name.to_ascii_lowercase())
            {
                let _ = remove_file_force_within(&root, &entry.path());
            }
        }
    }

    // Write gameinfo.gi if its bytes changed.
    let current_gi = read_live_gameinfo(&root)?;
    if current_gi != target_gameinfo {
        write_atomic_within(
            &root,
            &live_gameinfo_path(&root),
            target_gameinfo.as_bytes(),
        )
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    // Project managed user .cfg files inside game/citadel/cfg/.
    let live_cfg = citadel.join("cfg");
    create_dir_all_within(&root, &live_cfg).map_err(|err| ProfileError::Io(err.to_string()))?;
    let target_cfg_set: BTreeSet<String> = target_cfgs.iter().map(|(p, _)| p.clone()).collect();
    if let Some(prev) = previous_manifest {
        for old_rel in &prev.cfg_files {
            if let Ok(norm) = normalize_deadlock_cfg_path(old_rel) {
                if !target_cfg_set.contains(&norm) {
                    let _ = remove_file_force_within(&root, &live_cfg.join(&norm));
                }
            }
        }
    }
    for (rel, bytes) in target_cfgs {
        let dest = live_cfg.join(&rel);
        if let Some(parent) = dest.parent() {
            create_dir_all_within(&root, parent)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        write_atomic_within(&root, &dest, &bytes)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    Ok(())
}

fn citadel_dir_validated(root: &Path) -> Result<PathBuf, ProfileError> {
    let citadel = super::citadel_dir(root);
    validate_dir_within(root, &citadel).map_err(|err| ProfileError::Io(err.to_string()))?;
    Ok(citadel)
}

fn load_summary(
    data_dir: &Path,
    meta: &DeadlockProfileMeta,
) -> Result<DeadlockProfileSummary, ProfileError> {
    let manifest = load_manifest(data_dir, &meta.id)?;
    let enabled_mod_count = manifest.mods.iter().filter(|m| m.enabled).count();
    Ok(DeadlockProfileSummary {
        id: manifest.id,
        name: manifest.name,
        mod_count: manifest.mods.len(),
        enabled_mod_count,
        gameinfo_mode: manifest.gameinfo_mode,
        created_at: meta.created_at,
        updated_at: meta.updated_at,
    })
}

pub fn load_deadlock_library(root: &Path) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    load_deadlock_library_in(&data_dir, root)
}

pub fn load_deadlock_library_in(
    data_dir: &Path,
    root: &Path,
) -> Result<DeadlockLibrary, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let index = load_index(data_dir)?;
    let client_version = read_deadlock_client_version(&root);

    let mut summaries = Vec::with_capacity(index.profiles.len());
    for meta in &index.profiles {
        summaries.push(load_summary(data_dir, meta)?);
    }

    let active_manifest = index
        .active_profile_id
        .as_deref()
        .and_then(|id| load_manifest(data_dir, id).ok());
    let gameinfo = check_gameinfo_status(data_dir, &root, active_manifest.as_ref());
    let live_addon_count = scan_live_addon_slots(&root).map(|v| v.len()).unwrap_or(0);

    Ok(DeadlockLibrary {
        deadlock_root: root.to_string_lossy().to_string(),
        active_profile_id: index.active_profile_id,
        profiles: summaries,
        client_version,
        gameinfo,
        live_addon_count,
    })
}

pub fn load_deadlock_profile_detail(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    load_deadlock_profile_detail_in(&data_dir, root, profile_id)
}

pub fn load_deadlock_profile_detail_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let manifest = load_manifest(data_dir, profile_id)?;
    let client_version = read_deadlock_client_version(&root);
    let gameinfo_check = check_gameinfo_status(data_dir, &root, Some(&manifest));

    let mut enabled_inputs: Vec<(String, String, u8, Vec<String>)> = Vec::new();
    let mut slot_by_id: BTreeMap<String, u8> = BTreeMap::new();
    let mut next_slot = 1u8;
    for record in &manifest.mods {
        if record.enabled {
            slot_by_id.insert(record.id.clone(), next_slot);
            let paths = load_blob_entry_paths(data_dir, &record.blob_sha256).unwrap_or_default();
            enabled_inputs.push((record.id.clone(), record.name.clone(), next_slot, paths));
            next_slot = next_slot.saturating_add(1);
        }
    }

    let conflicts = compute_mod_conflicts(&enabled_inputs);
    let mut conflict_counts: BTreeMap<String, usize> = BTreeMap::new();
    for c in &conflicts {
        *conflict_counts.entry(c.winner_id.clone()).or_default() += c.shared_count;
        *conflict_counts.entry(c.loser_id.clone()).or_default() += c.shared_count;
    }

    let mods = manifest
        .mods
        .iter()
        .map(|record| {
            let slot = slot_by_id.get(&record.id).copied();
            let pak_name = slot.map(format_pak_slot_name);
            let client_mismatch = match (
                record.built_for_client.as_deref(),
                client_version.as_deref(),
            ) {
                (Some(built), Some(live)) => built != live,
                _ => false,
            };
            let conflict_count = conflict_counts.get(&record.id).copied().unwrap_or(0);
            DeadlockModView {
                id: record.id.clone(),
                name: record.name.clone(),
                author: record.author.clone(),
                version: record.version.clone(),
                built_for_client: record.built_for_client.clone(),
                source: record.source.clone(),
                enabled: record.enabled,
                blob_sha256: record.blob_sha256.clone(),
                bytes: record.bytes,
                files_count: record.files_count,
                original_name: record.original_name.clone(),
                installed_at: record.installed_at,
                slot,
                pak_name,
                client_mismatch,
                conflict_count,
            }
        })
        .collect();

    let cfg_files =
        read_deadlock_cfg_files_in(data_dir, &root, profile_id, &discover_steam_roots())?;

    Ok(DeadlockProfileDetail {
        id: manifest.id,
        name: manifest.name,
        gameinfo_mode: manifest.gameinfo_mode,
        gameinfo_pgi: manifest.gameinfo_pgi,
        gameinfo_check,
        launch_options: manifest.launch_options,
        mods,
        conflicts,
        cfg_files,
        client_version,
    })
}

pub fn capture_deadlock_profile(root: &Path, name: &str) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    capture_deadlock_profile_in(&data_dir, root, &discover_steam_roots(), name)
}

pub fn capture_deadlock_profile_in(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    name: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let profile_name = validate_profile_name(name)?;

    let live_gi = read_live_gameinfo(&root)?;
    let _ = snapshot_stock_gameinfo(&deadlock_gameinfo_stock_dir(data_dir), &live_gi)?;
    let pgi = parse_pgi_version(&live_gi);
    let stock_baseline = pgi
        .as_deref()
        .and_then(|hash| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), hash));
    let is_custom = is_custom_gameinfo_against(&live_gi, stock_baseline.as_deref());
    let gameinfo_mode = if is_custom {
        GameInfoMode::Custom
    } else {
        GameInfoMode::StockManaged
    };

    let mods_txt_path = live_addons_dir(&root).join("mods.txt");
    let mods_txt_titles =
        if mods_txt_path.exists() && validate_file_within(&root, &mods_txt_path).is_ok() {
            read_small_text_bounded(&mods_txt_path, 256 * 1024)
                .map(|text| parse_mods_txt_titles(&text))
                .unwrap_or_default()
        } else {
            BTreeMap::new()
        };

    let slots = scan_live_addon_slots(&root)?;
    let installed_at = now_millis() / 1000;
    let mut mods = Vec::with_capacity(slots.len());
    for (_, file_name, path) in slots {
        let meta = fs::metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if meta.len() > MAX_MOD_BYTES {
            return Err(ProfileError::Io(format!(
                "{file_name} exceeds the {} MiB mod size limit.",
                MAX_MOD_BYTES / (1024 * 1024)
            )));
        }
        let bytes = fs::read(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        let info = inspect_vpk_bytes(&bytes)?;
        let sha = store_blob_and_index(data_dir, &bytes, &info.entry_paths)?;
        let title = info
            .title
            .or_else(|| {
                mods_txt_titles
                    .get(&file_name.to_ascii_lowercase())
                    .cloned()
            })
            .unwrap_or_else(|| {
                file_name
                    .strip_suffix(".vpk")
                    .unwrap_or(&file_name)
                    .to_string()
            });
        mods.push(DeadlockModRecord {
            id: Uuid::new_v4().to_string(),
            name: title,
            author: info.author,
            version: info.version,
            built_for_client: info.built_for_client,
            source: DeadlockModSource::External,
            enabled: true,
            blob_sha256: sha,
            bytes: bytes.len() as u64,
            files_count: info.entry_count,
            original_name: file_name,
            installed_at,
        });
    }

    let profile_id = Uuid::new_v4().to_string();
    let prof_dir = profile_dir(data_dir, &profile_id)?;
    create_dir_all_within(&deadlock_profiles_dir(data_dir), &prof_dir)
        .map_err(|err| ProfileError::Io(err.to_string()))?;

    if gameinfo_mode == GameInfoMode::Custom {
        write_atomic_within(&prof_dir, &prof_dir.join("gameinfo.gi"), live_gi.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    let user_cfgs = scan_user_cfg_files(&root)?;
    let prof_cfg_dir = prof_dir.join("cfg");
    create_dir_all_within(&prof_dir, &prof_cfg_dir)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let mut cfg_paths = Vec::with_capacity(user_cfgs.len());
    for (rel, text) in user_cfgs {
        let dest = prof_cfg_dir.join(&rel);
        if let Some(parent) = dest.parent() {
            create_dir_all_within(&prof_cfg_dir, parent)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        write_atomic_within(&prof_cfg_dir, &dest, text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        cfg_paths.push(rel);
    }

    let launch_options =
        read_steam_launch_options_for_app_from(DEADLOCK_APP, steam_roots).unwrap_or_default();

    let manifest = DeadlockManifest {
        version: SCHEMA_VERSION,
        id: profile_id.clone(),
        name: profile_name.clone(),
        gameinfo_mode,
        gameinfo_pgi: pgi,
        has_custom_gameinfo: gameinfo_mode == GameInfoMode::Custom,
        launch_options,
        mods,
        cfg_files: cfg_paths,
    };
    save_manifest(data_dir, &manifest)?;

    let mut index = load_index(data_dir)?;
    index.version = SCHEMA_VERSION;
    index.deadlock_root = root.to_string_lossy().to_string();
    let ts = now_millis();
    index.profiles.push(DeadlockProfileMeta {
        id: profile_id.clone(),
        name: profile_name,
        created_at: ts,
        updated_at: ts,
    });
    index.active_profile_id = Some(profile_id);
    save_index(data_dir, &index)?;

    load_deadlock_library_in(data_dir, &root)
}

pub fn create_deadlock_profile(
    root: &Path,
    name: &str,
    activate: bool,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    create_deadlock_profile_in(&data_dir, root, name, activate, live_process_names())
}

pub fn create_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    name: &str,
    activate: bool,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let profile_name = validate_profile_name(name)?;

    let live_gi = read_live_gameinfo(&root)?;
    let _ = snapshot_stock_gameinfo(&deadlock_gameinfo_stock_dir(data_dir), &live_gi)?;
    let pgi = parse_pgi_version(&live_gi);

    let profile_id = Uuid::new_v4().to_string();
    let manifest = DeadlockManifest {
        version: SCHEMA_VERSION,
        id: profile_id.clone(),
        name: profile_name.clone(),
        gameinfo_mode: GameInfoMode::StockManaged,
        gameinfo_pgi: pgi,
        has_custom_gameinfo: false,
        launch_options: String::new(),
        mods: Vec::new(),
        cfg_files: Vec::new(),
    };
    save_manifest(data_dir, &manifest)?;

    let mut index = load_index(data_dir)?;
    index.version = SCHEMA_VERSION;
    index.deadlock_root = root.to_string_lossy().to_string();
    let ts = now_millis();
    index.profiles.push(DeadlockProfileMeta {
        id: profile_id.clone(),
        name: profile_name,
        created_at: ts,
        updated_at: ts,
    });

    if activate {
        let prev = index
            .active_profile_id
            .as_deref()
            .and_then(|id| load_manifest(data_dir, id).ok());
        project_live_deadlock_with(data_dir, &root, prev.as_ref(), &manifest, process_names)?;
        index.active_profile_id = Some(profile_id);
    }
    save_index(data_dir, &index)?;
    load_deadlock_library_in(data_dir, &root)
}

pub fn switch_deadlock_profile(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    switch_deadlock_profile_in(&data_dir, root, profile_id, live_process_names())
}

pub fn switch_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let mut index = load_index(data_dir)?;
    if !index.profiles.iter().any(|p| p.id == profile_id) {
        return Err(ProfileError::Io("Deadlock profile not found.".into()));
    }
    let target = load_manifest(data_dir, profile_id)?;
    let prev = index
        .active_profile_id
        .as_deref()
        .filter(|id| *id != profile_id)
        .and_then(|id| load_manifest(data_dir, id).ok());

    project_live_deadlock_with(data_dir, &root, prev.as_ref(), &target, process_names)?;

    index.deadlock_root = root.to_string_lossy().to_string();
    index.active_profile_id = Some(profile_id.to_string());
    save_index(data_dir, &index)?;
    load_deadlock_library_in(data_dir, &root)
}

pub fn rename_deadlock_profile(
    root: &Path,
    profile_id: &str,
    new_name: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    rename_deadlock_profile_in(&data_dir, root, profile_id, new_name)
}

pub fn rename_deadlock_profile_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    new_name: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let trimmed = validate_profile_name(new_name)?;
    let mut index = load_index(data_dir)?;
    let Some(meta) = index.profiles.iter_mut().find(|p| p.id == profile_id) else {
        return Err(ProfileError::Io("Deadlock profile not found.".into()));
    };
    meta.name = trimmed.to_string();
    meta.updated_at = now_millis();

    let mut manifest = load_manifest(data_dir, profile_id)?;
    manifest.name = trimmed.to_string();
    save_manifest(data_dir, &manifest)?;
    save_index(data_dir, &index)?;
    load_deadlock_library_in(data_dir, &root)
}

pub fn delete_deadlock_profile(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    delete_deadlock_profile_in(&data_dir, root, profile_id)
}

pub fn delete_deadlock_profile_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let mut index = load_index(data_dir)?;
    let before = index.profiles.len();
    index.profiles.retain(|p| p.id != profile_id);
    if index.profiles.len() == before {
        return Err(ProfileError::Io("Deadlock profile not found.".into()));
    }
    if index.active_profile_id.as_deref() == Some(profile_id) {
        index.active_profile_id = None;
    }
    save_index(data_dir, &index)?;

    let dir = profile_dir(data_dir, profile_id)?;
    if dir.exists() {
        let _ = remove_tree_within(&deadlock_profiles_dir(data_dir), &dir);
    }
    prune_unused_blobs(data_dir, &index);
    load_deadlock_library_in(data_dir, &root)
}

pub fn adopt_deadlock_live_gameinfo(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    adopt_deadlock_live_gameinfo_in(&data_dir, root, profile_id, live_process_names())
}

pub fn adopt_deadlock_live_gameinfo_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let live_gi = read_live_gameinfo(&root)?;
    let pgi = parse_pgi_version(&live_gi);
    let _ = snapshot_stock_gameinfo(&deadlock_gameinfo_stock_dir(data_dir), &live_gi)?;
    let stock_baseline = pgi
        .as_deref()
        .and_then(|hash| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), hash));
    let is_custom = is_custom_gameinfo_against(&live_gi, stock_baseline.as_deref());

    let mut manifest = load_manifest(data_dir, profile_id)?;
    manifest.gameinfo_pgi = pgi;
    if is_custom {
        manifest.gameinfo_mode = GameInfoMode::Custom;
        manifest.has_custom_gameinfo = true;
        let dir = profile_dir(data_dir, profile_id)?;
        write_atomic_within(&dir, &dir.join("gameinfo.gi"), live_gi.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    } else {
        manifest.gameinfo_mode = GameInfoMode::StockManaged;
        manifest.has_custom_gameinfo = false;
    }
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let patched = patch_addons_search_path(&live_gi, manifest.mods.iter().any(|m| m.enabled))?;
        if patched != live_gi {
            write_atomic_within(&root, &live_gameinfo_path(&root), patched.as_bytes())
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
    }

    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

pub fn reset_deadlock_profile_gameinfo_to_stock(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    reset_deadlock_profile_gameinfo_to_stock_in(&data_dir, root, profile_id, live_process_names())
}

pub fn reset_deadlock_profile_gameinfo_to_stock_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let live_gi = read_live_gameinfo(&root)?;
    let live_pgi = parse_pgi_version(&live_gi);
    let mut manifest = load_manifest(data_dir, profile_id)?;
    manifest.gameinfo_mode = GameInfoMode::StockManaged;
    manifest.has_custom_gameinfo = false;
    manifest.gameinfo_pgi = live_pgi.clone();
    save_manifest(data_dir, &manifest)?;
    let gi_copy = profile_dir(data_dir, profile_id)?.join("gameinfo.gi");
    if gi_copy.exists() {
        let _ = remove_file_force_within(&deadlock_profiles_dir(data_dir), &gi_copy);
    }
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let enable = manifest.mods.iter().any(|m| m.enabled);
        let base = live_pgi
            .as_deref()
            .and_then(|pgi| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), pgi))
            .unwrap_or(live_gi);
        let target = patch_addons_search_path(&base, enable)?;
        write_atomic_within(&root, &live_gameinfo_path(&root), target.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

fn is_split_vpk_chunk_name(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    let Some(stem) = lower.strip_suffix(".vpk") else {
        return false;
    };
    let Some((_, tail)) = stem.rsplit_once('_') else {
        return false;
    };
    tail.len() == 3 && tail.bytes().all(|b| b.is_ascii_digit())
}

fn normalize_archive_vpk_path(raw: &str) -> Option<String> {
    let normalized = raw.trim().replace('\\', "/");
    let stripped = normalized.trim_start_matches('/');
    if stripped.is_empty()
        || stripped
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return None;
    }
    Some(stripped.to_string())
}

fn is_generic_pak_stem(stem: &str) -> bool {
    let lower = stem.trim().to_ascii_lowercase();
    let digits = lower
        .strip_prefix("pak")
        .map(|rest| rest.strip_suffix("_dir").unwrap_or(rest));
    digits.is_some_and(|d| d.len() == 2 && d.bytes().all(|b| b.is_ascii_digit()))
}

fn strip_vpk_suffix(name: &str) -> &str {
    if name.len() >= 4 && name[name.len() - 4..].eq_ignore_ascii_case(".vpk") {
        &name[..name.len() - 4]
    } else {
        name
    }
}

fn strip_mod_extension(file_name: &str) -> &str {
    let leaf = Path::new(file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(file_name)
        .trim();
    for ext in [".vpk", ".zip", ".7z", ".rar"] {
        if leaf.len() > ext.len() && leaf[leaf.len() - ext.len()..].eq_ignore_ascii_case(ext) {
            return &leaf[..leaf.len() - ext.len()];
        }
    }
    leaf
}

fn clean_variant_label(variant_label: Option<&str>, listing_name: Option<&str>) -> Option<String> {
    let raw = variant_label?;
    let first_line = raw.lines().map(str::trim).find(|line| !line.is_empty())?;
    let truncated: String = first_line.chars().take(60).collect();
    let label = truncated.trim().to_string();
    if label.is_empty() {
        return None;
    }
    if listing_name.is_some_and(|listing| listing.trim().eq_ignore_ascii_case(&label)) {
        return None;
    }
    Some(label)
}

fn derive_entry_hint(archive_path: &str) -> Option<String> {
    let segments: Vec<&str> = archive_path.split('/').filter(|s| !s.is_empty()).collect();
    let leaf = segments.last().copied().unwrap_or(archive_path);
    let stem = strip_vpk_suffix(leaf).trim();
    if !stem.is_empty() && !is_generic_pak_stem(stem) {
        return Some(stem.to_string());
    }
    for &dir in segments[..segments.len().saturating_sub(1)].iter().rev() {
        let trimmed = dir.trim();
        let lower = trimmed.to_ascii_lowercase();
        if !trimmed.is_empty() && !matches!(lower.as_str(), "addons" | "citadel" | "game") {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub fn derive_deadlock_mod_title(
    info_title: Option<&str>,
    archive_path: &str,
    archive_file_name: &str,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
    total_vpks: usize,
) -> String {
    if let Some(title) = info_title.map(str::trim).filter(|t| !t.is_empty()) {
        if !is_generic_pak_stem(strip_vpk_suffix(title)) {
            return title.to_string();
        }
    }

    let entry_hint = derive_entry_hint(archive_path);
    let clean_listing = listing_name.map(str::trim).filter(|s| !s.is_empty());
    let clean_variant = clean_variant_label(variant_label, clean_listing);

    if let Some(listing) = clean_listing {
        return match (clean_variant, entry_hint) {
            (Some(variant), Some(hint))
                if total_vpks > 1
                    && !variant
                        .to_ascii_lowercase()
                        .contains(&hint.to_ascii_lowercase()) =>
            {
                format!("{listing} — {variant} ({hint})")
            }
            (Some(variant), _) => format!("{listing} — {variant}"),
            (None, Some(hint))
                if !listing
                    .to_ascii_lowercase()
                    .contains(&hint.to_ascii_lowercase()) =>
            {
                format!("{listing} — {hint}")
            }
            (None, _) => listing.to_string(),
        };
    }

    let archive_stem = strip_mod_extension(archive_file_name).trim();
    let is_bare_vpk = archive_file_name
        .trim()
        .to_ascii_lowercase()
        .ends_with(".vpk");
    if is_bare_vpk {
        if let Some(hint) = entry_hint {
            return hint;
        }
    }
    match (
        !archive_stem.is_empty() && !is_generic_pak_stem(archive_stem),
        entry_hint,
    ) {
        (true, Some(hint)) if total_vpks > 1 || !archive_stem.eq_ignore_ascii_case(&hint) => {
            format!("{archive_stem} — {hint}")
        }
        (true, _) => archive_stem.to_string(),
        (false, Some(hint)) => hint,
        (false, None) => {
            let leaf = Path::new(archive_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("mod.vpk");
            strip_vpk_suffix(leaf).to_string()
        }
    }
}

fn extract_vpks_from_payload(
    file_name: &str,
    bytes: &[u8],
) -> Result<Vec<(String, Vec<u8>)>, ProfileError> {
    if bytes.len() as u64 > MAX_MOD_BYTES {
        return Err(ProfileError::Io(format!(
            "{file_name} is larger than {} MiB.",
            MAX_MOD_BYTES / (1024 * 1024)
        )));
    }
    if bytes.starts_with(&VPK_MAGIC) {
        let leaf = Path::new(file_name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        return Ok(vec![(leaf, bytes.to_vec())]);
    }

    let limits = ArchiveLimits::new(20_000, MAX_MOD_BYTES, 2 * MAX_MOD_BYTES);
    let members = extract_archive(bytes, limits)?;
    let mut vpks = Vec::new();
    for (rel, body) in members {
        let lower = rel.to_ascii_lowercase();
        if lower.ends_with(".vpk") && !is_split_vpk_chunk_name(&rel) {
            let norm = normalize_archive_vpk_path(&rel).ok_or_else(|| {
                ProfileError::Io("Archive contains an invalid .vpk member path.".into())
            })?;
            vpks.push((norm, body));
        }
    }
    if vpks.is_empty() {
        return Err(ProfileError::Io(
            "No .vpk mod files were found inside that archive.".into(),
        ));
    }
    vpks.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(vpks)
}

pub fn inspect_deadlock_mod_payload(
    file_name: &str,
    bytes: &[u8],
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    let vpks = extract_vpks_from_payload(file_name, bytes)?;
    let total_vpks = vpks.len();
    let mut staged = Vec::with_capacity(total_vpks);
    for (archive_path, vpk_bytes) in vpks {
        let info = inspect_vpk_bytes(&vpk_bytes)?;
        let title = derive_deadlock_mod_title(
            info.title.as_deref(),
            &archive_path,
            file_name,
            listing_name,
            variant_label,
            total_vpks,
        );
        staged.push(DeadlockStagedVpk {
            entry: DeadlockArchiveVpkEntry {
                archive_path,
                title,
                bytes: vpk_bytes.len() as u64,
                files_count: info.entry_count,
                built_for_client: info.built_for_client.clone(),
            },
            vpk_bytes,
            info,
        });
    }
    Ok(staged)
}

pub fn install_deadlock_staged_vpks(
    root: &Path,
    profile_id: &str,
    staged: &[DeadlockStagedVpk],
    selected_paths: &[String],
    source: DeadlockModSource,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    install_deadlock_staged_vpks_in(
        &data_dir,
        root,
        profile_id,
        staged,
        selected_paths,
        source,
        live_process_names(),
    )
}

pub fn install_deadlock_staged_vpks_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    staged: &[DeadlockStagedVpk],
    selected_paths: &[String],
    source: DeadlockModSource,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    if selected_paths.is_empty() {
        return Err(ProfileError::Io(
            "Select at least one .vpk to install.".into(),
        ));
    }
    let chosen: BTreeSet<&str> = selected_paths.iter().map(String::as_str).collect();
    for path in &chosen {
        if !staged.iter().any(|s| s.entry.archive_path == *path) {
            return Err(ProfileError::Io(format!(
                "Selected .vpk is not in the staged archive: {path}"
            )));
        }
    }
    let selected: Vec<&DeadlockStagedVpk> = staged
        .iter()
        .filter(|s| chosen.contains(s.entry.archive_path.as_str()))
        .collect();

    let mut manifest = load_manifest(data_dir, profile_id)?;
    let current_enabled = manifest.mods.iter().filter(|m| m.enabled).count();
    if current_enabled + selected.len() > MAX_ADDON_SLOTS {
        return Err(ProfileError::Io(format!(
            "Installing {} mod(s) would exceed Deadlock's {MAX_ADDON_SLOTS}-addon limit.",
            selected.len()
        )));
    }

    let installed_at = now_millis() / 1000;
    for item in selected {
        let sha = store_blob_and_index(data_dir, &item.vpk_bytes, &item.info.entry_paths)?;
        let (author, version) = match &source {
            DeadlockModSource::GameBanana {
                author: gb_author,
                version: gb_ver,
                ..
            } => (
                item.info.author.clone().or_else(|| gb_author.clone()),
                item.info.version.clone().or_else(|| gb_ver.clone()),
            ),
            _ => (item.info.author.clone(), item.info.version.clone()),
        };
        let original_name = Path::new(&item.entry.archive_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        manifest.mods.push(DeadlockModRecord {
            id: Uuid::new_v4().to_string(),
            name: item.entry.title.clone(),
            author,
            version,
            built_for_client: item.info.built_for_client.clone(),
            source: source.clone(),
            enabled: true,
            blob_sha256: sha,
            bytes: item.entry.bytes,
            files_count: item.entry.files_count,
            original_name,
            installed_at,
        });
    }

    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(data_dir, &root, Some(&manifest), &manifest, process_names)?;
    }

    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

pub fn install_deadlock_mod_bytes(
    root: &Path,
    profile_id: &str,
    file_name: &str,
    bytes: &[u8],
    source: DeadlockModSource,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    install_deadlock_mod_bytes_in(
        &data_dir,
        root,
        profile_id,
        file_name,
        bytes,
        source,
        live_process_names(),
    )
}

pub fn install_deadlock_mod_bytes_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    file_name: &str,
    bytes: &[u8],
    source: DeadlockModSource,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let staged = inspect_deadlock_mod_payload(file_name, bytes, None, None)?;
    let all_paths: Vec<String> = staged
        .iter()
        .map(|item| item.entry.archive_path.clone())
        .collect();
    install_deadlock_staged_vpks_in(
        data_dir,
        root,
        profile_id,
        &staged,
        &all_paths,
        source,
        process_names,
    )
}

pub fn set_deadlock_mod_enabled(
    root: &Path,
    profile_id: &str,
    mod_id: &str,
    enabled: bool,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_mod_enabled_in(
        &data_dir,
        root,
        profile_id,
        mod_id,
        enabled,
        live_process_names(),
    )
}

pub fn set_deadlock_mod_enabled_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    mod_id: &str,
    enabled: bool,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let mut manifest = load_manifest(data_dir, profile_id)?;
    let target_exists = manifest.mods.iter().any(|m| m.id == mod_id);
    if !target_exists {
        return Err(ProfileError::Io("Deadlock mod not found.".into()));
    }
    if enabled {
        let already = manifest
            .mods
            .iter()
            .filter(|m| m.enabled && m.id != mod_id)
            .count();
        if already + 1 > MAX_ADDON_SLOTS {
            return Err(ProfileError::Io(format!(
                "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addons."
            )));
        }
    }
    for m in &mut manifest.mods {
        if m.id == mod_id {
            m.enabled = enabled;
        }
    }
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(data_dir, &root, Some(&manifest), &manifest, process_names)?;
    }

    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

pub fn reorder_deadlock_mods(
    root: &Path,
    profile_id: &str,
    ordered_ids: &[String],
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    reorder_deadlock_mods_in(
        &data_dir,
        root,
        profile_id,
        ordered_ids,
        live_process_names(),
    )
}

pub fn reorder_deadlock_mods_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    ordered_ids: &[String],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let mut manifest = load_manifest(data_dir, profile_id)?;
    let current_set: BTreeSet<&str> = manifest.mods.iter().map(|m| m.id.as_str()).collect();
    let given_set: BTreeSet<&str> = ordered_ids.iter().map(String::as_str).collect();
    if ordered_ids.len() != manifest.mods.len() || current_set != given_set {
        return Err(ProfileError::Io(
            "Reorder list must contain every mod in the profile exactly once.".into(),
        ));
    }

    let mut by_id: BTreeMap<String, DeadlockModRecord> =
        manifest.mods.drain(..).map(|m| (m.id.clone(), m)).collect();
    for id in ordered_ids {
        if let Some(m) = by_id.remove(id) {
            manifest.mods.push(m);
        }
    }
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(data_dir, &root, Some(&manifest), &manifest, process_names)?;
    }

    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

pub fn remove_deadlock_mod(
    root: &Path,
    profile_id: &str,
    mod_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    remove_deadlock_mod_in(&data_dir, root, profile_id, mod_id, live_process_names())
}

pub fn remove_deadlock_mod_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    mod_id: &str,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let mut manifest = load_manifest(data_dir, profile_id)?;
    let before = manifest.mods.len();
    manifest.mods.retain(|m| m.id != mod_id);
    if manifest.mods.len() == before {
        return Err(ProfileError::Io("Deadlock mod not found.".into()));
    }
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(data_dir, &root, Some(&manifest), &manifest, process_names)?;
    }
    prune_unused_blobs(data_dir, &index);

    load_deadlock_profile_detail_in(data_dir, &root, profile_id)
}

fn read_regular_text_within(base: &Path, path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return None;
    }
    validate_file_within(base, path).ok()?;
    read_small_text_bounded(path, MAX_IMPORTED_CFG_BYTES).ok()
}

fn read_live_readonly_deadlock_cfgs(root: &Path, steam_roots: &[PathBuf]) -> Vec<DeadlockCfgFile> {
    let mut files = Vec::new();
    let live_cfg = live_cfg_dir(root);
    let steam_cfg_dir = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP).map(|account| {
        let dir = account
            .steam_root
            .join("userdata")
            .join(&account.account_id)
            .join(DEADLOCK_APP)
            .join("local")
            .join("cfg");
        (account.steam_root, dir)
    });

    for &name in LIVE_DEADLOCK_SETTINGS_FILES {
        let steam_text = steam_cfg_dir
            .as_ref()
            .and_then(|(steam_root, dir)| read_regular_text_within(steam_root, &dir.join(name)));
        let text = steam_text.or_else(|| read_regular_text_within(root, &live_cfg.join(name)));
        if let Some(text) = text {
            files.push(DeadlockCfgFile {
                path: name.to_string(),
                text,
                read_only: true,
            });
        }
    }

    if live_cfg.is_dir() && validate_dir_within(root, &live_cfg).is_ok() {
        if let Ok(entries) = fs::read_dir(&live_cfg) {
            let mut valve_cfgs: Vec<(String, PathBuf)> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if metadata_is_link(&meta) || !meta.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let lower = name.to_ascii_lowercase();
                if lower.starts_with("citadel_") && lower.ends_with(".cfg") {
                    valve_cfgs.push((name, path));
                }
            }
            valve_cfgs.sort_by(|a, b| a.0.cmp(&b.0));
            for (name, path) in valve_cfgs.into_iter().take(MAX_READONLY_GAME_CFGS) {
                if let Some(text) = read_regular_text_within(root, &path) {
                    files.push(DeadlockCfgFile {
                        path: name,
                        text,
                        read_only: true,
                    });
                }
            }
        }
    }

    files
}

pub fn read_deadlock_cfg_files(
    root: &Path,
    profile_id: &str,
) -> Result<Vec<DeadlockCfgFile>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    read_deadlock_cfg_files_in(&data_dir, root, profile_id, &discover_steam_roots())
}

pub fn read_deadlock_cfg_files_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
) -> Result<Vec<DeadlockCfgFile>, ProfileError> {
    let root = normalize_root(root)?;
    let manifest = load_manifest(data_dir, profile_id)?;
    let prof_dir = profile_dir(data_dir, profile_id)?;
    let cfg_root = prof_dir.join("cfg");
    let mut files = Vec::with_capacity(manifest.cfg_files.len());
    for rel in &manifest.cfg_files {
        let norm = normalize_deadlock_cfg_path(rel)?;
        let path = cfg_root.join(&norm);
        if path.exists() {
            validate_file_within(&cfg_root, &path)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            let text = read_small_text_bounded(&path, MAX_IMPORTED_CFG_BYTES)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            files.push(DeadlockCfgFile {
                path: norm,
                text,
                read_only: false,
            });
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.extend(read_live_readonly_deadlock_cfgs(&root, steam_roots));
    Ok(files)
}

pub fn save_deadlock_cfg_file(
    root: &Path,
    profile_id: &str,
    rel_path: &str,
    text: &str,
) -> Result<Vec<DeadlockCfgFile>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    save_deadlock_cfg_file_in(
        &data_dir,
        root,
        profile_id,
        rel_path,
        text,
        live_process_names(),
    )
}

pub fn save_deadlock_cfg_file_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    rel_path: &str,
    text: &str,
    process_names: I,
) -> Result<Vec<DeadlockCfgFile>, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let norm = normalize_deadlock_cfg_path(rel_path)?;
    if text.len() > MAX_IMPORTED_CFG_BYTES {
        return Err(ProfileError::Io("Cfg file exceeds maximum size.".into()));
    }

    let mut manifest = load_manifest(data_dir, profile_id)?;
    if !manifest.cfg_files.contains(&norm) && manifest.cfg_files.len() >= MAX_CFG_FILES_PER_PROFILE
    {
        return Err(ProfileError::Io(format!(
            "A Deadlock profile supports up to {MAX_CFG_FILES_PER_PROFILE} user .cfg files."
        )));
    }

    let prof_dir = profile_dir(data_dir, profile_id)?;
    let cfg_root = prof_dir.join("cfg");
    create_dir_all_within(&prof_dir, &cfg_root).map_err(|err| ProfileError::Io(err.to_string()))?;
    let lib_dest = cfg_root.join(&norm);
    if let Some(parent) = lib_dest.parent() {
        create_dir_all_within(&cfg_root, parent)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    write_atomic_within(&cfg_root, &lib_dest, text.as_bytes())
        .map_err(|err| ProfileError::Io(err.to_string()))?;

    if !manifest.cfg_files.contains(&norm) {
        manifest.cfg_files.push(norm.clone());
        manifest.cfg_files.sort();
        save_manifest(data_dir, &manifest)?;
    }
    touch_profile_updated(data_dir, profile_id)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let live_cfg = citadel_dir_validated(&root)?.join("cfg");
        create_dir_all_within(&root, &live_cfg).map_err(|err| ProfileError::Io(err.to_string()))?;
        let live_dest = live_cfg.join(&norm);
        if let Some(parent) = live_dest.parent() {
            create_dir_all_within(&root, parent)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        write_atomic_within(&root, &live_dest, text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    read_deadlock_cfg_files_in(data_dir, &root, profile_id, &discover_steam_roots())
}

pub fn delete_deadlock_cfg_file(
    root: &Path,
    profile_id: &str,
    rel_path: &str,
) -> Result<Vec<DeadlockCfgFile>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    delete_deadlock_cfg_file_in(&data_dir, root, profile_id, rel_path, live_process_names())
}

pub fn delete_deadlock_cfg_file_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    rel_path: &str,
    process_names: I,
) -> Result<Vec<DeadlockCfgFile>, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let norm = normalize_deadlock_cfg_path(rel_path)?;
    let mut manifest = load_manifest(data_dir, profile_id)?;
    let before = manifest.cfg_files.len();
    manifest.cfg_files.retain(|p| p != &norm);
    if manifest.cfg_files.len() == before {
        return Err(ProfileError::Io("Cfg file not found in profile.".into()));
    }
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let cfg_root = profile_dir(data_dir, profile_id)?.join("cfg");
    let lib_file = cfg_root.join(&norm);
    if lib_file.exists() {
        let _ = remove_file_force_within(&cfg_root, &lib_file);
    }

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let live_file = live_cfg_dir(&root).join(&norm);
        if live_file.exists() {
            let _ = remove_file_force_within(&root, &live_file);
        }
    }

    read_deadlock_cfg_files_in(data_dir, &root, profile_id, &discover_steam_roots())
}

pub fn deadlock_launch_sync_status(
    profile_id: &str,
) -> Result<DeadlockLaunchSyncStatus, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    deadlock_launch_sync_status_in(
        &data_dir,
        profile_id,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn deadlock_launch_sync_status_in<I, S>(
    data_dir: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockLaunchSyncStatus, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let manifest = load_manifest(data_dir, profile_id)?;
    let steam_options = read_steam_launch_options_for_app_from(DEADLOCK_APP, steam_roots);
    let in_sync = steam_options
        .as_deref()
        .is_some_and(|steam| steam == manifest.launch_options);
    Ok(DeadlockLaunchSyncStatus {
        profile_options: manifest.launch_options,
        steam_options,
        in_sync,
        steam_running: steam_running_among(process_names),
    })
}

pub fn set_deadlock_launch_options(
    profile_id: &str,
    options: &str,
    write_steam: bool,
) -> Result<DeadlockSetLaunchResult, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_launch_options_in(
        &data_dir,
        profile_id,
        options,
        write_steam,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn set_deadlock_launch_options_in<I, S>(
    data_dir: &Path,
    profile_id: &str,
    options: &str,
    write_steam: bool,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockSetLaunchResult, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())
        .map_err(|err| ProfileError::Io(err.message().to_string()))?;

    let sanitized = sanitize_deadlock_launch_options(options);
    let mut manifest = load_manifest(data_dir, profile_id)?;
    manifest.launch_options = sanitized.clone();
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let steam_write = if write_steam {
        match write_steam_launch_options_for_app_from(
            DEADLOCK_APP,
            steam_roots,
            &sanitized,
            process_names,
        ) {
            Ok(res) => res.reason,
            Err(_) => LaunchWriteReason::WriteFailed,
        }
    } else {
        LaunchWriteReason::NotRequested
    };

    Ok(DeadlockSetLaunchResult {
        launch_options: sanitized,
        steam_write,
    })
}

pub fn adopt_deadlock_steam_launch_options(
    profile_id: &str,
) -> Result<DeadlockSetLaunchResult, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    adopt_deadlock_steam_launch_options_in(&data_dir, profile_id, &discover_steam_roots())
}

pub fn adopt_deadlock_steam_launch_options_in(
    data_dir: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
) -> Result<DeadlockSetLaunchResult, ProfileError> {
    let steam_options =
        read_steam_launch_options_for_app_from(DEADLOCK_APP, steam_roots).unwrap_or_default();
    let mut manifest = load_manifest(data_dir, profile_id)?;
    manifest.launch_options = steam_options.clone();
    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;
    Ok(DeadlockSetLaunchResult {
        launch_options: steam_options,
        steam_write: LaunchWriteReason::Written,
    })
}

pub fn is_pgi_mismatch_error(err: &ProfileError) -> bool {
    matches!(err, ProfileError::Io(msg) if msg.starts_with(PGI_MISMATCH_PREFIX))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vpk::write_vpk_v2;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn setup_deadlock_fixture(dir: &Path, pgi: &str, complock: bool) -> PathBuf {
        let root = dir.join("Deadlock");
        let citadel = root.join("game/citadel");
        fs::create_dir_all(citadel.join("addons")).unwrap();
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nProductName=citadel\nClientVersion=6895\n",
        )
        .unwrap();
        let banner = if complock {
            "// deadlockconfig.com - by jcStani\n"
        } else {
            ""
        };
        let gi = format!(
            "{banner}\"GameInfo\"\n{{\n\tgame\t\"citadel\"\n\tPGIVersion \"{pgi}\"\n\tFileSystem\n\t{{\n\t\tSearchPaths\n\t\t{{\n\t\t\tGame\t\t\t\tcitadel\n\t\t\tGame\t\t\t\tcore\n\t\t}}\n\t}}\n}}\n"
        );
        fs::write(citadel.join("gameinfo.gi"), gi).unwrap();
        fs::write(citadel.join("cfg/citadel_server.cfg"), "// shipped valve\n").unwrap();
        root
    }

    fn make_vpk(title: &str, asset_path: &str, asset_body: &[u8], client: &str) -> Vec<u8> {
        let mut files = BTreeMap::new();
        files.insert(
            "modinfo.json".into(),
            format!(r#"{{"title":"{title}","author":"Tester","version":"1.0"}}"#).into_bytes(),
        );
        files.insert(
            "addoninfo.txt".into(),
            format!("\"AddonInfo\"\n{{\n\tbuiltforclient \"{client}\"\n}}\n").into_bytes(),
        );
        files.insert(asset_path.into(), asset_body.to_vec());
        write_vpk_v2(&files)
    }

    #[test]
    fn captures_switches_and_projects_addons_gameinfo_and_user_cfgs() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_A", true);

        let vpk1 = make_vpk("HUD++", "panorama/styles/top.vcss_c", b"v1", "6895");
        let vpk2 = make_vpk("Old Hud", "panorama/styles/top.vcss_c", b"v2", "6800");
        fs::write(root.join("game/citadel/addons/pak01_dir.vpk"), &vpk1).unwrap();
        fs::write(root.join("game/citadel/addons/pak02_dir.vpk"), &vpk2).unwrap();
        fs::write(root.join("game/citadel/addons/mods.txt"), "note").unwrap();
        fs::write(root.join("game/citadel/cfg/autoexec.cfg"), "fps_max 240\n").unwrap();

        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "CompLock").unwrap();
        assert_eq!(lib.profiles.len(), 1);
        let complock_id = lib.active_profile_id.clone().unwrap();
        assert_eq!(lib.gameinfo.mode, GameInfoMode::Custom);

        let detail = load_deadlock_profile_detail_in(&data_dir, &root, &complock_id).unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(detail.mods[0].slot, Some(1));
        assert!(!detail.mods[0].client_mismatch);
        assert!(detail.mods[1].client_mismatch);
        assert_eq!(detail.conflicts.len(), 1);
        assert_eq!(detail.conflicts[0].winner_name, "HUD++");
        assert_eq!(detail.cfg_files.len(), 2);
        assert_eq!(detail.cfg_files[0].path, "autoexec.cfg");
        assert!(!detail.cfg_files[0].read_only);
        assert_eq!(detail.cfg_files[1].path, "citadel_server.cfg");
        assert!(detail.cfg_files[1].read_only);

        // Create and activate a clean Vanilla profile.
        let lib2 =
            create_deadlock_profile_in(&data_dir, &root, "Vanilla", true, Vec::<String>::new())
                .unwrap();
        assert_eq!(lib2.profiles.len(), 2);
        assert!(!root.join("game/citadel/addons/pak01_dir.vpk").exists());
        assert!(!root.join("game/citadel/addons/pak02_dir.vpk").exists());
        assert!(root.join("game/citadel/addons/mods.txt").exists());
        assert!(!root.join("game/citadel/cfg/autoexec.cfg").exists());
        assert!(root.join("game/citadel/cfg/citadel_server.cfg").exists());

        // Switch back to CompLock -> mods and autoexec return.
        switch_deadlock_profile_in(&data_dir, &root, &complock_id, Vec::<String>::new()).unwrap();
        assert!(root.join("game/citadel/addons/pak01_dir.vpk").is_file());
        assert!(root.join("game/citadel/addons/pak02_dir.vpk").is_file());
        assert!(root.join("game/citadel/cfg/autoexec.cfg").is_file());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_writes_while_deadlock_is_running_and_handles_pgi_mismatch() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_1", true);
        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Custom").unwrap();
        let custom_id = lib.active_profile_id.unwrap();
        create_deadlock_profile_in(&data_dir, &root, "Stock", true, Vec::<String>::new()).unwrap();

        // While deadlock.exe runs, switch/install/cfg save refuse.
        assert!(
            switch_deadlock_profile_in(&data_dir, &root, &custom_id, ["deadlock.exe"]).is_err()
        );

        // Simulate Deadlock patch bumping PGIVersion in live gameinfo.gi.
        let new_live =
            "\"GameInfo\"\n{\n\tgame\t\"citadel\"\n\tPGIVersion \"PGI_2\"\n\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n\t\t\tGame\t\t\t\tcitadel\n\t\t\tGame\t\t\t\tcore\n\t\t}\n\t}}\n";
        fs::write(root.join("game/citadel/gameinfo.gi"), new_live).unwrap();

        let err = switch_deadlock_profile_in(&data_dir, &root, &custom_id, Vec::<String>::new())
            .unwrap_err();
        assert!(is_pgi_mismatch_error(&err));

        // Reset custom profile to stock allows switching safely.
        reset_deadlock_profile_gameinfo_to_stock_in(
            &data_dir,
            &root,
            &custom_id,
            Vec::<String>::new(),
        )
        .unwrap();
        switch_deadlock_profile_in(&data_dir, &root, &custom_id, Vec::<String>::new()).unwrap();

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn installs_from_zip_reorders_slots_and_protects_valve_cfgs() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_1", false);
        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        let vpk_a = make_vpk("Mod A", "models/hero.vmdl_c", b"A", "6895");
        let vpk_b = make_vpk("Mod B", "models/hero.vmdl_c", b"B", "6895");

        let mut zip_buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut zip_buf);
            zw.start_file("nested/mod_a.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_a).unwrap();
            zw.start_file("nested/mod_b.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_b).unwrap();
            zw.finish().unwrap();
        }

        let detail = install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &id,
            "bundle.zip",
            zip_buf.get_ref(),
            DeadlockModSource::Local {
                file_name: "bundle.zip".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(detail.mods[0].slot, Some(1));
        assert_eq!(detail.conflicts[0].winner_id, detail.mods[0].id);

        // Reorder Mod B before Mod A -> Mod B becomes pak01 and conflict winner.
        let reordered = reorder_deadlock_mods_in(
            &data_dir,
            &root,
            &id,
            &[detail.mods[1].id.clone(), detail.mods[0].id.clone()],
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(reordered.conflicts[0].winner_id, detail.mods[1].id);
        assert_eq!(
            fs::read(root.join("game/citadel/addons/pak01_dir.vpk")).unwrap(),
            vpk_b
        );

        // User cfg writes work, Valve citadel_*.cfg writes are refused.
        assert!(save_deadlock_cfg_file_in(
            &data_dir,
            &root,
            &id,
            "citadel_server.cfg",
            "sv_cheats 1",
            Vec::<String>::new()
        )
        .is_err());
        let cfgs = save_deadlock_cfg_file_in(
            &data_dir,
            &root,
            &id,
            "autoexec.cfg",
            "fps_max 300\n",
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(cfgs.len(), 2);
        assert_eq!(cfgs[0].path, "autoexec.cfg");
        assert!(!cfgs[0].read_only);
        assert_eq!(cfgs[1].path, "citadel_server.cfg");
        assert!(cfgs[1].read_only);
        assert_eq!(
            fs::read_to_string(root.join("game/citadel/cfg/autoexec.cfg")).unwrap(),
            "fps_max 300\n"
        );

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_steam_userdata_settings_with_game_fallback_and_ignores_symlinks() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_1", false);
        let steam_root = dir.join("Steam");
        let userdata_cfg = steam_root.join("userdata/12345/1422450/local/cfg");
        fs::create_dir_all(steam_root.join("userdata/12345/config")).unwrap();
        fs::create_dir_all(&userdata_cfg).unwrap();
        fs::write(
            steam_root.join("userdata/12345/config/localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" {} } } } } }\n",
        )
        .unwrap();

        fs::write(
            root.join("game/citadel/cfg/user_convars_0_slot0.vcfg"),
            "older-game-copy\n",
        )
        .unwrap();
        fs::write(
            userdata_cfg.join("user_convars_0_slot0.vcfg"),
            "newer-cloud-copy\n",
        )
        .unwrap();
        fs::write(root.join("game/citadel/cfg/video.txt"), "game-video\n").unwrap();

        let outside = dir.join("secret.cfg");
        fs::write(&outside, "secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("game/citadel/cfg/citadel_symlink.cfg"))
            .unwrap();

        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        let files = read_deadlock_cfg_files_in(&data_dir, &root, &id, &[steam_root]).unwrap();
        let convars = files
            .iter()
            .find(|f| f.path == "user_convars_0_slot0.vcfg")
            .unwrap();
        assert_eq!(convars.text, "newer-cloud-copy\n");
        assert!(convars.read_only);

        let video = files.iter().find(|f| f.path == "video.txt").unwrap();
        assert_eq!(video.text, "game-video\n");
        assert!(video.read_only);

        let server = files
            .iter()
            .find(|f| f.path == "citadel_server.cfg")
            .unwrap();
        assert!(server.read_only);

        assert!(!files.iter().any(|f| f.path == "citadel_symlink.cfg"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn derives_readable_deadlock_mod_titles_without_generic_pak_names() {
        assert_eq!(
            derive_deadlock_mod_title(
                None,
                "pak37_dir.vpk",
                "engineer_as_mcginnis_blue_50392.rar",
                Some("Engineer as McGinnis [FIX VIOLET]"),
                Some("Only Blue"),
                1,
            ),
            "Engineer as McGinnis [FIX VIOLET] — Only Blue"
        );
        assert_eq!(
            derive_deadlock_mod_title(
                Some("pak37_dir"),
                "addons/pak37_dir.vpk",
                "voicelines.rar",
                Some("Engineer as McGinnis [FIX VIOLET]"),
                Some("VOICELINES"),
                1,
            ),
            "Engineer as McGinnis [FIX VIOLET] — VOICELINES"
        );
        assert_eq!(
            derive_deadlock_mod_title(
                Some("Custom Embedded Title"),
                "pak37_dir.vpk",
                "mod.zip",
                Some("Listing Title"),
                Some("Blue"),
                1,
            ),
            "Custom Embedded Title"
        );
        assert_eq!(
            derive_deadlock_mod_title(
                None,
                "Blue/pak01_dir.vpk",
                "bundle.zip",
                Some("Hero Rework"),
                None,
                2,
            ),
            "Hero Rework — Blue"
        );
        assert_eq!(
            derive_deadlock_mod_title(None, "pak01_dir.vpk", "Local Cool Mod.zip", None, None, 1),
            "Local Cool Mod"
        );
        assert_eq!(
            derive_deadlock_mod_title(None, "custom_sound.vpk", "custom_sound.vpk", None, None, 1),
            "custom_sound"
        );
    }

    #[test]
    fn inspects_and_installs_selected_subset_from_multi_vpk_archive() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_1", false);
        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        let vpk_blue = write_vpk_v2(&BTreeMap::from([(
            "models/blue.vmdl_c".to_string(),
            b"B".to_vec(),
        )]));
        let vpk_red = write_vpk_v2(&BTreeMap::from([(
            "models/red.vmdl_c".to_string(),
            b"R".to_vec(),
        )]));
        let vpk_voice = write_vpk_v2(&BTreeMap::from([(
            "sounds/voice.vsnd_c".to_string(),
            b"V".to_vec(),
        )]));

        let mut zip_buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut zip_buf);
            zw.start_file("Blue/pak01_dir.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_blue).unwrap();
            zw.start_file("Red/pak01_dir.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_red).unwrap();
            zw.start_file("Voicelines/pak02_dir.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_voice).unwrap();
            zw.finish().unwrap();
        }

        let staged = inspect_deadlock_mod_payload(
            "mcginnis_bundle.zip",
            zip_buf.get_ref(),
            Some("Engineer as McGinnis"),
            Some("All Variants"),
        )
        .unwrap();
        assert_eq!(staged.len(), 3);
        assert_eq!(staged[0].entry.archive_path, "Blue/pak01_dir.vpk");
        assert_eq!(
            staged[0].entry.title,
            "Engineer as McGinnis — All Variants (Blue)"
        );

        let selected = vec![
            "Blue/pak01_dir.vpk".to_string(),
            "Voicelines/pak02_dir.vpk".to_string(),
        ];
        let detail = install_deadlock_staged_vpks_in(
            &data_dir,
            &root,
            &id,
            &staged,
            &selected,
            DeadlockModSource::GameBanana {
                id: 670908,
                section: "mod".into(),
                file_id: 1861274,
                file_name: "mcginnis_bundle.zip".into(),
                page_url: "https://gamebanana.com/mods/670908".into(),
                author: Some("Marbix".into()),
                version: None,
            },
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(
            detail.mods[0].name,
            "Engineer as McGinnis — All Variants (Blue)"
        );
        assert_eq!(detail.mods[0].author.as_deref(), Some("Marbix"));
        assert_eq!(
            detail.mods[1].name,
            "Engineer as McGinnis — All Variants (Voicelines)"
        );
        assert_eq!(
            fs::read(root.join("game/citadel/addons/pak01_dir.vpk")).unwrap(),
            vpk_blue
        );
        assert_eq!(
            fs::read(root.join("game/citadel/addons/pak02_dir.vpk")).unwrap(),
            vpk_voice
        );
        assert!(!root.join("game/citadel/addons/pak03_dir.vpk").exists());

        fs::remove_dir_all(dir).unwrap();
    }
}
