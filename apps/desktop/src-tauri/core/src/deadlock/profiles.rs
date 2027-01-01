//! Deadlock profile storage, live projection (`pakNN_dir.vpk`, `gameinfo.gi`,
//! user `.cfg` files), mod library actions, and launch option sync.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::archive::{
    extract_archive, extract_archive_file_filtered, ArchiveLimits, MAX_IMPORTED_CFG_BYTES,
};
use crate::finder::{discover_steam_roots, normalize_deadlock_root, read_deadlock_client_version};
use crate::game::GameId;
use crate::hash::{
    copy_verified_atomic_within, create_dir_all_within, metadata_is_link, read_small_file_bounded,
    read_small_text_bounded, remove_file_force_within, remove_tree_within, sha256_file, sha256_hex,
    some_at_once, validate_dir_within, validate_file_within, write_atomic_within, PART_SUFFIX,
};
use crate::launch::{
    pick_steam_account_for_app_from, read_steam_launch_options_for_app_from,
    sanitize_deadlock_launch_options, write_steam_launch_options_for_app_from, LaunchWriteReason,
    DEADLOCK_APP,
};
use crate::mods::{
    oversized_mod_message_for, DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES, DEADLOCK_MAX_MOD_BYTES,
};
use crate::process_lock::{live_process_names, refuse_if_game_running_among, steam_running_among};
use crate::profile::ProfileError;

const PROFILE_NAME_MAX: usize = 80;

use super::binds::{
    apply_deadlock_keybinds_file, apply_deadlock_user_keys, inspect_binds_status,
    resolve_binds_archive_convars, validate_and_normalize_binds_config, DeadlockBindsConfig,
    DeadlockBindsStatus,
};
use super::crosshair::{
    apply_hero_settings_entries, inspect_crosshair_status, resolve_crosshair_archive_convars,
    resolve_crosshair_hero_settings_entries, validate_and_normalize_crosshair_config,
    DeadlockCrosshairConfig, DeadlockCrosshairStatus,
};
use super::gameinfo::{
    has_addons_search_path, is_custom_gameinfo_against, load_stock_snapshot, parse_pgi_version,
    patch_addons_search_path, patch_gameinfo_convars, snapshot_stock_gameinfo,
    strip_execs_perf_markers, GameInfoCheck, GameInfoMode, MAX_GAMEINFO_BYTES,
};
use super::gameplay::{
    inspect_gameplay_status, resolve_gameplay_archive_convars,
    resolve_gameplay_hero_settings_entries, validate_and_normalize_gameplay_config,
    DeadlockGameplayConfig, DeadlockGameplayStatus,
};
use super::hitsounds::{
    build_hitsound_pack_bytes_in, import_hitsound_audio_in, inspect_hitsound_source_in,
    render_hitsound_preview_wav_in, validate_hitsound_config, DeadlockHitsoundAssetInfo,
    DeadlockHitsoundConfig, DeadlockHitsoundSlot, DeadlockHitsoundSource, DeadlockHitsoundWaveform,
    EXECS_DEADLOCK_HITSOUNDS_FILE_NAME, EXECS_DEADLOCK_HITSOUNDS_MOD_ID,
    EXECS_DEADLOCK_HITSOUNDS_TITLE,
};
use super::hpbars::{
    build_hp_bars_pack_bytes_for_root, resolve_hp_bars_gameinfo_convars,
    validate_and_normalize_hp_bars_config, DeadlockHeroNameMode, DeadlockHpBarConfig,
    DeadlockHpValueMode, EXECS_DEADLOCK_HPBARS_FILE_NAME, EXECS_DEADLOCK_HPBARS_MOD_ID,
    EXECS_DEADLOCK_HPBARS_TITLE, HP_BARS_PACK_VERSION,
};
use super::importers::{DeadlockImportCfgEntry, DeadlockSetupImportTarget, StagedImportModPayload};
use super::live_undo::LiveUndo;
use super::perf::{
    apply_perf_user_files, clean_video_dead_keys_in, inspect_deadlock_config_import,
    inspect_perf_status, merge_import_review_into, merge_perf_import, resolve_perf_targets,
    validate_perf_config, DeadlockConfigImportReview, DeadlockParticlePruning, DeadlockPerfConfig,
    DeadlockPerfModsConfig, DeadlockPerfOverrides, DeadlockPerfStatus,
};
use super::perf_mods::{
    build_perf_mod_vpk, DeadlockPerfModPack, EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID,
    EXECS_PERF_LOW_DETAIL_MAP_MOD_ID, EXECS_PERF_PARTICLES_MOD_ID, EXECS_PERF_SOUND_CAP_MOD_ID,
};
use super::steam_files::steam_is_updating;
use super::vpk_meta::{
    check_mods_stock_layout_compatibility, compute_mod_conflicts, inspect_vpk_bytes,
    inspect_vpk_file, parse_mods_txt_titles, DeadlockLayoutIssue, DeadlockModConflict,
    DeadlockVpkInfo,
};
use super::{
    deadlock_blobs_dir, deadlock_gameinfo_stock_dir, deadlock_profiles_dir, deadlock_staging_dir,
    live_addons_dir, live_cfg_dir, live_gameinfo_path, try_default_deadlock_data_dir,
};

mod live_gameinfo;
mod live_settings;
mod unfinished;

use live_gameinfo::{
    applied_gameinfo_path, disown_live_gameinfo, record_taken_in, write_live_gameinfo, Game,
    ProfileEdits, Side, GAMEINFO,
};
pub use live_gameinfo::{DeadlockGameinfo, DeadlockGameinfoState};
use live_settings::{take_changed_settings, write_live_settings};
use unfinished::{change_is_done, start_change, unfinished_change};
pub use unfinished::{finish_deadlock_change, finish_deadlock_change_in};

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
    HitsoundPack,
    HpBarPack,
    PerfMod {
        #[serde(rename = "packId")]
        pack_id: String,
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
    #[serde(default, skip_serializing_if = "is_false")]
    pub pack_outdated: bool,
    pub conflict_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layout_issues: Vec<DeadlockLayoutIssue>,
}

fn is_false(value: &bool) -> bool {
    !*value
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
pub enum DeadlockStagedSource {
    Bytes(Vec<u8>),
    File {
        path: PathBuf,
        _keep_alive: Option<Arc<tempfile::TempDir>>,
    },
}

#[derive(Debug, Clone)]
pub struct DeadlockStagedVpk {
    pub entry: DeadlockArchiveVpkEntry,
    pub payload: DeadlockStagedSource,
    pub info: DeadlockVpkInfo,
}

#[derive(Debug, Clone)]
pub struct DeadlockStagedPackImport {
    pub review: DeadlockConfigImportReview,
    pub staged_vpks: Vec<DeadlockStagedVpk>,
}

#[derive(Debug)]
pub struct DeadlockDownloadScratch {
    dir: Arc<tempfile::TempDir>,
    file_path: PathBuf,
}

impl DeadlockDownloadScratch {
    pub fn path(&self) -> &Path {
        &self.file_path
    }
}

pub fn create_deadlock_download_scratch() -> Result<DeadlockDownloadScratch, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    create_deadlock_download_scratch_in(&data_dir)
}

pub fn create_deadlock_download_scratch_in(
    data_dir: &Path,
) -> Result<DeadlockDownloadScratch, ProfileError> {
    let staging = deadlock_staging_dir(data_dir);
    fs::create_dir_all(&staging).map_err(|err| ProfileError::Io(err.to_string()))?;
    let dir = Arc::new(
        tempfile::Builder::new()
            .prefix("dl-")
            .tempdir_in(&staging)
            .map_err(|err| ProfileError::Io(err.to_string()))?,
    );
    let file_path = dir.path().join("download.bin");
    Ok(DeadlockDownloadScratch { dir, file_path })
}

pub fn cleanup_stale_deadlock_staging() {
    if let Ok(data_dir) = try_default_deadlock_data_dir() {
        cleanup_stale_deadlock_staging_in(&data_dir);
    }
}

pub fn cleanup_stale_deadlock_staging_in(data_dir: &Path) {
    let staging = deadlock_staging_dir(data_dir);
    let Ok(meta) = fs::symlink_metadata(&staging) else {
        return;
    };
    if metadata_is_link(&meta) || !meta.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(&staging) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.starts_with("dl-") || name.starts_with("stage-")) {
            continue;
        }
        if let Ok(entry_meta) = fs::symlink_metadata(&path) {
            if metadata_is_link(&entry_meta) {
                continue;
            }
            if entry_meta.is_dir() {
                let _ = remove_tree_within(&staging, &path);
            }
        }
    }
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_mods: Option<DeadlockKeptMods>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_edits: Option<DeadlockKeptEdits>,
}

/// Files the player edited outside execs, saved before a change replaced them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockKeptEdits {
    pub files: Vec<String>,
    pub profile_name: String,
    /// True when they went into a new profile instead of the active one.
    pub new_profile: bool,
}

/// Mods found in the game folder that no profile had, saved before a change replaced them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockKeptMods {
    pub count: usize,
    pub profile_name: String,
    /// True when they went into a new profile instead of the active one.
    pub new_profile: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockProfileDetail {
    pub id: String,
    pub name: String,
    pub gameinfo_mode: GameInfoMode,
    pub gameinfo_pgi: Option<String>,
    pub gameinfo_check: GameInfoCheck,
    pub gameinfo: DeadlockGameinfo,
    pub launch_options: String,
    pub mods: Vec<DeadlockModView>,
    pub conflicts: Vec<DeadlockModConflict>,
    pub cfg_files: Vec<DeadlockCfgFile>,
    pub client_version: Option<String>,
    pub performance: DeadlockPerfConfig,
    pub performance_status: DeadlockPerfStatus,
    pub hitsounds: DeadlockHitsoundConfig,
    pub hp_bars: DeadlockHpBarConfig,
    pub crosshair: DeadlockCrosshairConfig,
    pub crosshair_status: DeadlockCrosshairStatus,
    pub gameplay: DeadlockGameplayConfig,
    pub gameplay_status: DeadlockGameplayStatus,
    pub binds: DeadlockBindsConfig,
    pub binds_status: DeadlockBindsStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_mods: Option<DeadlockKeptMods>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_edits: Option<DeadlockKeptEdits>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockVideoCleanupResult {
    pub removed_keys: Vec<String>,
    pub detail: DeadlockProfileDetail,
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
    #[serde(default)]
    performance: DeadlockPerfConfig,
    #[serde(default)]
    hitsounds: DeadlockHitsoundConfig,
    #[serde(default)]
    hp_bars: DeadlockHpBarConfig,
    #[serde(default)]
    crosshair: DeadlockCrosshairConfig,
    #[serde(default)]
    gameplay: DeadlockGameplayConfig,
    #[serde(default)]
    binds: DeadlockBindsConfig,
    #[serde(default)]
    edits: ProfileEdits,
}

impl DeadlockManifest {
    /// A profile with nothing in it, on Deadlock's own `gameinfo.gi`.
    fn new(id: &str, name: &str, gameinfo_pgi: Option<String>) -> Self {
        Self {
            version: SCHEMA_VERSION,
            id: id.to_string(),
            name: name.to_string(),
            gameinfo_mode: GameInfoMode::StockManaged,
            gameinfo_pgi,
            has_custom_gameinfo: false,
            launch_options: String::new(),
            mods: Vec::new(),
            cfg_files: Vec::new(),
            performance: DeadlockPerfConfig::default(),
            hitsounds: DeadlockHitsoundConfig::default(),
            hp_bars: DeadlockHpBarConfig::default(),
            crosshair: DeadlockCrosshairConfig::default(),
            gameplay: DeadlockGameplayConfig::default(),
            binds: DeadlockBindsConfig::default(),
            edits: ProfileEdits::default(),
        }
    }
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
    let mut manifest = manifest.clone();
    live_gameinfo::forget_replaced_values(&mut manifest);
    let bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|err| ProfileError::Io(err.to_string()))?;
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

fn store_blob_file_and_index(
    data_dir: &Path,
    vpk_path: &Path,
    entry_paths: &[String],
) -> Result<String, ProfileError> {
    let blobs_dir = deadlock_blobs_dir(data_dir);
    fs::create_dir_all(&blobs_dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    let sha = sha256_file(vpk_path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let blob_path = blobs_dir.join(format!("{sha}.vpk"));
    if !blob_path.exists() {
        copy_verified_atomic_within(&blobs_dir, vpk_path, &blob_path, &sha)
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

pub(super) fn load_blob_entry_paths(
    data_dir: &Path,
    sha: &str,
) -> Result<Vec<String>, ProfileError> {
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
    let info = inspect_vpk_file(&blob_path)?;
    let _ = serde_json::to_vec(&info.entry_paths).map(|json| {
        let _ = write_atomic_within(&blobs_dir, &idx_path, &json);
    });
    Ok(info.entry_paths)
}

/// The active profile's mods in the order of their slots, turned on or not.
/// `None` without an active profile.
pub(super) fn active_mods(data_dir: &Path) -> Result<Option<Vec<DeadlockModRecord>>, ProfileError> {
    let active = load_index(data_dir)?.active_profile_id;
    active
        .map(|id| load_manifest(data_dir, &id).map(|manifest| manifest.mods))
        .transpose()
}

/// Where a stored mod is, when its name is a valid one.
pub(super) fn blob_path(data_dir: &Path, sha: &str) -> Option<PathBuf> {
    is_valid_token(sha).then(|| deadlock_blobs_dir(data_dir).join(format!("{sha}.vpk")))
}

/// The mods in the game's own folder, in the order of their slots.
pub(super) fn live_addon_paths(root: &Path) -> Vec<PathBuf> {
    let slots = scan_live_addon_slots(root).unwrap_or_default();
    slots.into_iter().map(|(_, _, path)| path).collect()
}

fn prune_unused_blobs(data_dir: &Path, index: &DeadlockIndex) {
    let blobs_dir = deadlock_blobs_dir(data_dir);
    if !blobs_dir.is_dir() {
        return;
    }
    let mut keep_vpk = BTreeSet::new();
    let mut keep_audio = BTreeSet::new();
    for meta in &index.profiles {
        // Never prune if any listed profile's manifest cannot be read; missing
        // a single manifest would delete that profile's VPKs and audio blobs.
        let Ok(manifest) = load_manifest(data_dir, &meta.id) else {
            return;
        };
        for m in manifest.mods {
            keep_vpk.insert(m.blob_sha256);
        }
        for (_, slot) in manifest.hitsounds.all_slots() {
            if let DeadlockHitsoundSource::Custom { sha256, .. } = &slot.source {
                keep_audio.insert(sha256.clone());
            }
        }
    }
    let Ok(entries) = fs::read_dir(&blobs_dir) else {
        return;
    };
    let audio_grace = std::time::Duration::from_secs(3600);
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(sha) = name
            .strip_suffix(".vpk")
            .or_else(|| name.strip_suffix(".index.json"))
        {
            if !keep_vpk.contains(sha) {
                let _ = remove_file_force_within(&blobs_dir, &path);
            }
        } else if let Some(sha) = name
            .strip_prefix("audio-")
            .and_then(|s| s.strip_suffix(".wav"))
        {
            if !keep_audio.contains(sha) {
                // Keep recently imported draft clips so an unsaved Sounds edit is not evicted.
                let is_recent = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mtime| now.duration_since(mtime).ok())
                    .is_some_and(|age| age < audio_grace);
                if !is_recent {
                    let _ = remove_file_force_within(&blobs_dir, &path);
                }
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
                live_is_custom: m.gameinfo_mode == GameInfoMode::Custom,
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
                if !out
                    .iter()
                    .any(|(existing, _)| existing.eq_ignore_ascii_case(&rel_norm))
                {
                    let text = read_small_text_bounded(&path, MAX_IMPORTED_CFG_BYTES)
                        .map_err(|err| ProfileError::Io(format!("{rel_norm}: {err}")))?;
                    out.push((rel_norm, text));
                    if out.len() >= MAX_CFG_FILES_PER_PROFILE {
                        break;
                    }
                }
            }
        }
    }
    Ok(())
}

/// The profile is saved as it is in the game.
fn change_is_saved(data_dir: &Path, root: &Path, profile_id: &str) -> Result<(), ProfileError> {
    touch_profile_updated(data_dir, profile_id)?;
    if load_index(data_dir)?.active_profile_id.as_deref() == Some(profile_id) {
        change_is_done(data_dir, root)?;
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

fn hp_bars_mod_enabled(manifest: &DeadlockManifest) -> bool {
    manifest
        .mods
        .iter()
        .find(|m| m.id == EXECS_DEADLOCK_HPBARS_MOD_ID)
        .map(|m| m.enabled)
        .unwrap_or(true)
}

/// The gameplay settings the game gets. HP Bars owns names and health numbers while it is
/// active: Deadlock keeps them in its own settings files too, which would win over
/// `gameinfo.gi`. The profile keeps the Gameplay choices for when HP Bars goes off.
fn resolve_live_gameplay(manifest: &DeadlockManifest) -> DeadlockGameplayConfig {
    let mut config = manifest.gameplay.clone();
    let bars = &manifest.hp_bars;
    if bars.enabled && hp_bars_mod_enabled(manifest) {
        let shown = bars.hp_value_mode != DeadlockHpValueMode::Hidden;
        config.hero_name_mode = Some(match bars.hero_name_mode {
            DeadlockHeroNameMode::Player => 0,
            DeadlockHeroNameMode::Hero => 1,
            DeadlockHeroNameMode::Hidden => 2,
        });
        config.show_health_value = Some(shown);
        config.show_ally_health_value = Some(shown && bars.show_ally_hp_value);
    }
    config
}

fn resolve_manifest_gameinfo_convars(
    manifest: &DeadlockManifest,
) -> Result<Vec<(String, String)>, ProfileError> {
    let perf_targets = resolve_perf_targets(&manifest.performance)?;
    let mut gameinfo_convars = perf_targets.gameinfo_convars;
    if hp_bars_mod_enabled(manifest) {
        if manifest.hp_bars.enabled {
            // HP Bars owns health bar breakpoint ticks while active, so a 250 HP
            // selection clears any older Performance pane tick override.
            gameinfo_convars.retain(|(k, _)| {
                !k.eq_ignore_ascii_case("citadel_unit_status_breakpoint_line_small_amt")
                    && !k.eq_ignore_ascii_case("citadel_unit_status_breakpoint_line_large_amt")
            });
        }
        for (key, value) in resolve_hp_bars_gameinfo_convars(&manifest.hp_bars) {
            if let Some(existing) = gameinfo_convars
                .iter_mut()
                .find(|(k, _)| k.eq_ignore_ascii_case(&key))
            {
                existing.1 = value;
            } else {
                gameinfo_convars.push((key, value));
            }
        }
    }
    Ok(gameinfo_convars)
}

#[cfg(unix)]
fn is_same_file_entry(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let (Ok(ma), Ok(mb)) = (fs::symlink_metadata(a), fs::symlink_metadata(b)) else {
        return false;
    };
    ma.dev() == mb.dev() && ma.ino() == mb.ino()
}

#[cfg(not(unix))]
fn is_same_file_entry(_a: &Path, _b: &Path) -> bool {
    true
}

/// Lists the running processes each time it is iterated, so a check repeated
/// after slow work does not see an old list.
#[derive(Clone)]
struct LiveProcessNames;

impl IntoIterator for LiveProcessNames {
    type Item = String;
    type IntoIter = std::vec::IntoIter<String>;

    fn into_iter(self) -> Self::IntoIter {
        live_process_names().into_iter()
    }
}

const UPDATING: &str = "Deadlock is being updated by Steam. Try again when it is done.";

pub fn is_deadlock_updating(err: &ProfileError) -> bool {
    matches!(err, ProfileError::Io(message) if message == UPDATING)
}

/// Refuses to change the game's files while Deadlock runs or Steam replaces them.
fn refuse_if_busy<I, S>(root: &Path, process_names: I) -> Result<(), ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let names = process_names.into_iter();
    let names: Vec<String> = names.map(|name| name.as_ref().to_string()).collect();
    refuse_if_game_running_among(GameId::Deadlock, &names)?;
    // Steam leaves its mark behind when it is closed in the middle of an update.
    if steam_running_among(&names) && steam_is_updating(root) {
        return Err(ProfileError::Io(UPDATING.into()));
    }
    Ok(())
}

fn remove_stale_file_within(root: &Path, path: &Path) -> Result<(), ProfileError> {
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        return Ok(());
    }
    remove_file_force_within(root, path)
        .map_err(|err| ProfileError::Io(format!("Could not remove {}: {err}", path.display())))
}

fn project_live_deadlock_with<F, I, S>(
    data_dir: &Path,
    root: &Path,
    previous_manifest: Option<&DeadlockManifest>,
    target: &DeadlockManifest,
    steam_roots: &[PathBuf],
    process_names: F,
) -> Result<(), ProfileError>
where
    F: FnMut() -> I,
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    change_live_deadlock(
        data_dir,
        root,
        previous_manifest,
        target,
        steam_roots,
        process_names,
    )
    .map(|_| ())
}

/// Puts `target` in the game, or leaves the game as it was. The result can undo a finished change
/// when a later step fails.
fn change_live_deadlock<F, I, S>(
    data_dir: &Path,
    root: &Path,
    previous_manifest: Option<&DeadlockManifest>,
    target: &DeadlockManifest,
    steam_roots: &[PathBuf],
    mut process_names: F,
) -> Result<LiveUndo, ProfileError>
where
    F: FnMut() -> I,
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    let mut undo = LiveUndo::new(data_dir, &root);
    match write_live_deadlock(
        data_dir,
        &root,
        previous_manifest,
        target,
        steam_roots,
        &mut process_names,
        &mut undo,
    ) {
        Ok(()) => Ok(undo),
        Err(err) => Err(undo_live_change(&undo, err, process_names())),
    }
}

/// Undoes a live change because of `err`, and returns what to report. While Deadlock runs nothing
/// is written: the records cover both sets of files, so the next change cleans up.
fn undo_live_change<I, S>(undo: &LiveUndo, err: ProfileError, process_names: I) -> ProfileError
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    if let Err(running) = refuse_if_game_running_among(GameId::Deadlock, process_names) {
        return running.into();
    }
    let Err(undo_err) = undo.put_back() else {
        return err;
    };
    let reason = match err {
        ProfileError::Io(reason) => reason,
        other => other.message(),
    };
    ProfileError::Io(format!(
        "{reason} The previous setup could not be put back: {undo_err}. Fix that and try again."
    ))
}

/// Read independent VPKs together, keeping the results in slot order. All checks
/// finish before the caller can use the results to change the profile or game.
fn check_mods<T: Sync, R: Send + Sync>(
    items: impl IntoIterator<Item = T>,
    check: impl Fn(&T) -> Result<R, ProfileError> + Sync,
) -> Result<Vec<R>, ProfileError> {
    let jobs: Vec<_> = items
        .into_iter()
        .map(|item| (item, OnceLock::new()))
        .collect();
    // Leave room for the window on machines with few cores.
    let readers = std::thread::available_parallelism()
        .map_or(1, |count| count.get().saturating_sub(1).clamp(1, 4));
    some_at_once(readers, &jobs, |(item, result)| {
        let _ = result.set(check(item)?);
        Ok::<_, ProfileError>(())
    })?;
    Ok(jobs
        .into_iter()
        .map(|(_, result)| result.into_inner().expect("every mod was checked"))
        .collect())
}

fn write_live_deadlock<F, I, S>(
    data_dir: &Path,
    root: &Path,
    previous_manifest: Option<&DeadlockManifest>,
    target: &DeadlockManifest,
    steam_roots: &[PathBuf],
    process_names: &mut F,
    undo: &mut LiveUndo,
) -> Result<(), ProfileError>
where
    F: FnMut() -> I,
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let io_err = |err: std::io::Error| ProfileError::Io(err.to_string());
    refuse_if_busy(root, process_names())?;

    validate_perf_config(&target.performance)?;

    // Checking and copying mods can take minutes. A file that turns up meanwhile was never saved.
    let at_start: BTreeSet<FileStamp> = scan_live_addon_slots(root)?
        .iter()
        .filter_map(|(_, _, path)| file_stamp(path))
        .collect();
    let turned_up = |path: &Path| file_stamp(path).is_some_and(|stamp| !at_start.contains(&stamp));

    let enabled_mods: Vec<&DeadlockModRecord> = target.mods.iter().filter(|m| m.enabled).collect();
    if enabled_mods.len() > MAX_ADDON_SLOTS {
        return Err(ProfileError::Io(format!(
            "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addon VPKs at once."
        )));
    }

    let blobs_dir = deadlock_blobs_dir(data_dir);
    let staged_blobs = check_mods(enabled_mods.into_iter().enumerate(), |&(idx, record)| {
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
        Ok((slot, record.blob_sha256.clone(), blob_path))
    })?;

    // Work out gameinfo.gi before touching live files.
    let side = Side::of(data_dir, target.clone())?;
    let game = Game::read(data_dir, root, steam_roots)?;
    side.check_target(&game)?;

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
    let citadel = citadel_dir_validated(root)?;
    let addons = citadel.join("addons");
    create_dir_all_within(root, &addons).map_err(|err| ProfileError::Io(err.to_string()))?;

    let expected_slots: BTreeSet<String> = staged_blobs
        .iter()
        .map(|(slot, _, _)| format_pak_slot_name(*slot))
        .collect();

    let destinations = check_mods(&staged_blobs, |(slot, _, _)| {
        let dest = addons.join(format_pak_slot_name(*slot));
        let replaced = if dest.exists() && validate_file_within(root, &dest).is_ok() {
            Some(sha256_file(&dest).map_err(io_err)?)
        } else {
            None
        };
        Ok((dest, replaced))
    })?;
    let mut pending_copies: Vec<(&PathBuf, PathBuf, &str, Option<String>)> = Vec::new();
    let mut needed_bytes: u64 = 0;
    for ((_, sha, blob_path), (dest, replaced)) in staged_blobs.iter().zip(destinations) {
        if replaced.as_ref() != Some(sha) {
            let len = fs::metadata(blob_path)
                .map_err(|err| ProfileError::Io(err.to_string()))?
                .len();
            needed_bytes = needed_bytes.saturating_add(len);
            pending_copies.push((blob_path, dest, sha.as_str(), replaced));
        }
    }
    // Hashing and copying several GB can take minutes, enough to start the game.
    refuse_if_busy(root, process_names())?;
    if needed_bytes > 0 {
        crate::disk_space::ensure_space(&addons, needed_bytes)?;
    }
    start_change(data_dir, root, &target.id, undo)?;
    let profiles_dir = deadlock_profiles_dir(data_dir);
    for record in [
        applied_mods_path(data_dir),
        applied_cfgs_path(data_dir),
        applied_gameinfo_path(data_dir),
    ] {
        undo.keep_record(&profiles_dir, record).map_err(io_err)?;
    }
    // Recorded before and after: a projection that stops partway leaves files from both sets.
    let target_shas: BTreeSet<String> =
        staged_blobs.iter().map(|(_, sha, _)| sha.clone()).collect();
    let mut either_set = read_applied_mods(data_dir, root).unwrap_or_default();
    either_set.extend(target_shas.iter().cloned());
    record_applied_mods(data_dir, root, either_set)?;
    for (blob_path, dest, sha, replaced) in pending_copies {
        if turned_up(&dest) {
            return Err(ProfileError::Io(
                "The addons folder changed while mods were being copied. Try again.".into(),
            ));
        }
        copy_verified_atomic_within(root, blob_path, &dest, sha).map_err(io_err)?;
        match replaced {
            Some(old_sha) => undo.lost_mod(dest, old_sha),
            None => undo.added_mod(dest),
        }
    }
    if needed_bytes > 0 {
        refuse_if_busy(root, process_names())?;
    }

    // Remove stale pakNN_dir.vpk files beyond our enabled slots, as well as
    // differently-cased duplicates (e.g. PAK01_DIR.VPK beside pak01_dir.vpk on Linux).
    if let Ok(entries) = fs::read_dir(&addons) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let cut_off = name.strip_suffix(PART_SUFFIX).and_then(is_pak_slot_name);
            if cut_off.is_some() {
                remove_stale_file_within(root, &entry.path())?;
            } else if is_pak_slot_name(&name).is_some() {
                let lower = name.to_ascii_lowercase();
                let should_remove = if !expected_slots.contains(&lower) {
                    true
                } else if !expected_slots.contains(&name) {
                    !is_same_file_entry(&entry.path(), &addons.join(&lower))
                } else {
                    false
                };
                // A new file is saved by the next change instead.
                if should_remove && !turned_up(&entry.path()) {
                    if let Ok(sha) = sha256_file(&entry.path()) {
                        undo.lost_mod(entry.path(), sha);
                    }
                    remove_stale_file_within(root, &entry.path())?;
                }
            }
        }
    }

    // Keep the small files as they are now, before the first of them changes.
    let live_cfg = citadel.join("cfg");
    let target_cfg_set: BTreeSet<String> = target_cfgs.iter().map(|(p, _)| p.clone()).collect();
    // The record also covers a deleted profile and a change that stopped partway.
    let applied = read_applied_cfgs(data_dir, root);
    let listed = previous_manifest.map_or(&[][..], |prev| &prev.cfg_files);
    let stale_cfgs: BTreeSet<String> = listed
        .iter()
        .chain(applied.iter().map(|(rel, _)| rel))
        .filter_map(|rel| normalize_deadlock_cfg_path(rel).ok())
        .filter(|rel| !target_cfg_set.contains(rel))
        .collect();
    undo.keep_live_file(live_gameinfo_path(root))
        .map_err(io_err)?;
    for rel in stale_cfgs.iter().chain(&target_cfg_set) {
        undo.keep_live_file(live_cfg.join(rel)).map_err(io_err)?;
    }
    undo.keep_settings_files(steam_roots).map_err(io_err)?;

    write_live_gameinfo(data_dir, root, &side, &game)?;

    // Project managed user .cfg files inside game/citadel/cfg/.
    create_dir_all_within(root, &live_cfg).map_err(|err| ProfileError::Io(err.to_string()))?;
    for rel in &stale_cfgs {
        remove_stale_file_within(root, &live_cfg.join(rel))?;
    }
    let target_applied: BTreeSet<(String, String)> = target_cfgs
        .iter()
        .map(|(rel, bytes)| (rel.clone(), sha256_hex(bytes)))
        .collect();
    // Recorded before and after, as with mods.
    let mut either_set = applied;
    either_set.extend(target_applied.iter().cloned());
    record_applied_cfgs(data_dir, root, either_set)?;
    for (rel, bytes) in target_cfgs {
        let dest = live_cfg.join(&rel);
        if let Some(parent) = dest.parent() {
            create_dir_all_within(root, parent).map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        write_atomic_within(root, &dest, &bytes)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    // Project video.txt, machine_convars.vcfg, citadel_hero_settings.lst, user_convars, and binds in-place.
    write_live_settings(data_dir, root, steam_roots, target)?;
    undo.remove_leftovers();

    let _ = record_applied_mods(data_dir, root, target_shas);
    record_applied_cfgs(data_dir, root, target_applied)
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
        kept_mods: None,
        kept_edits: None,
    })
}

/// Refuses a change made for a profile that is no longer the active one.
pub fn refuse_inactive_deadlock_profile(profile_id: Option<&str>) -> Result<(), ProfileError> {
    refuse_inactive_deadlock_profile_in(&try_default_deadlock_data_dir()?, profile_id)
}

pub fn refuse_inactive_deadlock_profile_in(
    data_dir: &Path,
    profile_id: Option<&str>,
) -> Result<(), ProfileError> {
    if load_index(data_dir)?.active_profile_id.as_deref() == profile_id {
        Ok(())
    } else {
        Err(ProfileError::DeadlockProfileChanged)
    }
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
    load_deadlock_profile_detail_with_steam_in(data_dir, root, profile_id, &discover_steam_roots())
}

/// A profile with the installed game taken into account. The active one also has what the player
/// changed in the game's files, which the next change saves.
fn side_as_it_is_now(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    profile_id: &str,
) -> Result<(Side, Game), ProfileError> {
    let mut side = Side::read(data_dir, profile_id)?;
    let game = Game::read(data_dir, root, steam_roots)?;
    let mut now = side.clone();
    let active = load_index(data_dir)?.active_profile_id;
    let read = if active.as_deref() == Some(profile_id) {
        now.take_in(&game)
    } else {
        now.settle(&game)
    };
    // A mistake in the file is reported by the change that would write over it.
    if read.is_ok() {
        side = now;
    }
    if active.as_deref() == Some(profile_id) {
        take_changed_settings(data_dir, root, steam_roots, &mut side.manifest);
    }
    Ok((side, game))
}

pub fn load_deadlock_profile_detail_with_steam_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
) -> Result<DeadlockProfileDetail, ProfileError> {
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    let (side, game) = side_as_it_is_now(data_dir, &root, steam_roots, profile_id)?;
    let active = load_index(data_dir)?.active_profile_id;
    let gameinfo = DeadlockGameinfo {
        updating: steam_is_updating(&root),
        unfinished: unfinished_change(data_dir, &root).and_then(|to| {
            let index = load_index(data_dir).ok()?;
            let profile = index.profiles.into_iter().find(|p| p.id == to);
            profile.map(|p| p.name)
        }),
        ..side.describe(&game, active.as_deref() == Some(profile_id))
    };
    let manifest = side.manifest;
    let client_version = read_deadlock_client_version(&root);
    let gameinfo_check = check_gameinfo_status(data_dir, &root, Some(&manifest));

    let blobs_dir = deadlock_blobs_dir(data_dir);
    let mut enabled_inputs: Vec<(String, String, u8, Vec<String>)> = Vec::new();
    let mut layout_inputs: Vec<(String, PathBuf, Vec<String>)> = Vec::new();
    let mut slot_by_id: BTreeMap<String, u8> = BTreeMap::new();
    let mut next_slot = 1u8;
    let live_slots: BTreeMap<u8, PathBuf> = if active.as_deref() == Some(profile_id) {
        let slots = scan_live_addon_slots(&root).unwrap_or_default();
        slots
            .into_iter()
            .map(|(slot, _, path)| (slot, path))
            .collect()
    } else {
        BTreeMap::new()
    };
    for record in &manifest.mods {
        let paths = load_blob_entry_paths(data_dir, &record.blob_sha256).unwrap_or_default();
        // A mod the player updated in the game's folder is judged by the file the game loads.
        let replaced = live_slots.get(&next_slot).filter(|path| {
            record.enabled && fs::metadata(path).is_ok_and(|meta| meta.len() != record.bytes)
        });
        if paths
            .iter()
            .any(|p| super::vpk_meta::is_panorama_layout_path(p))
        {
            layout_inputs.push((
                record.id.clone(),
                replaced
                    .cloned()
                    .unwrap_or_else(|| blobs_dir.join(format!("{}.vpk", record.blob_sha256))),
                paths.clone(),
            ));
        }
        if record.enabled {
            slot_by_id.insert(record.id.clone(), next_slot);
            enabled_inputs.push((record.id.clone(), record.name.clone(), next_slot, paths));
            next_slot = next_slot.saturating_add(1);
        }
    }

    let conflicts = compute_mod_conflicts(&enabled_inputs);
    let mut layout_issues_by_id = check_mods_stock_layout_compatibility(&root, &layout_inputs);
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
            let current_version = match record.source {
                DeadlockModSource::PerfMod { .. } => {
                    desired_perf_mod_pack(&manifest.performance.mods, &record.id)
                        .map(DeadlockPerfModPack::version)
                }
                DeadlockModSource::HpBarPack => {
                    manifest.hp_bars.enabled.then_some(HP_BARS_PACK_VERSION)
                }
                _ => None,
            };
            let pack_outdated =
                current_version.is_some_and(|version| record.version.as_deref() != Some(version));
            let conflict_count = conflict_counts.get(&record.id).copied().unwrap_or(0);
            let layout_issues = layout_issues_by_id.remove(&record.id).unwrap_or_default();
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
                pack_outdated,
                conflict_count,
                layout_issues,
            }
        })
        .collect();

    let cfg_files = read_deadlock_cfg_files_in(data_dir, &root, profile_id, steam_roots)?;
    let performance_status =
        inspect_perf_status(data_dir, &root, steam_roots, &manifest.performance);
    let crosshair_status = inspect_crosshair_status(data_dir, &root, steam_roots);
    let gameplay_status = inspect_gameplay_status(data_dir, &root, steam_roots, &manifest.gameplay);
    let binds_status = inspect_binds_status(data_dir, &root, steam_roots, &manifest.binds);

    Ok(DeadlockProfileDetail {
        id: manifest.id,
        name: manifest.name,
        gameinfo_mode: manifest.gameinfo_mode,
        gameinfo_pgi: manifest.gameinfo_pgi,
        gameinfo_check,
        gameinfo,
        launch_options: manifest.launch_options,
        mods,
        conflicts,
        cfg_files,
        client_version,
        performance: manifest.performance,
        performance_status,
        hitsounds: manifest.hitsounds,
        hp_bars: manifest.hp_bars,
        crosshair: manifest.crosshair,
        crosshair_status,
        gameplay: manifest.gameplay,
        gameplay_status,
        binds: manifest.binds,
        binds_status,
        kept_mods: None,
        kept_edits: None,
    })
}

pub fn capture_deadlock_profile(root: &Path, name: &str) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    capture_deadlock_profile_in(
        &data_dir,
        root,
        &discover_steam_roots(),
        name,
        live_process_names(),
    )
}

pub fn capture_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    name: &str,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;
    ensure_store_dirs(data_dir)?;
    let profile_name = validate_profile_name(name)?;

    save_live_setup(data_dir, &root, steam_roots, &profile_name, true)?;
    load_deadlock_library_in(data_dir, &root)
}

/// Saves everything Deadlock is using now as a new profile, with the active profile's settings.
/// Returns how many mods it holds.
fn save_live_setup(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    profile_name: &str,
    activate: bool,
) -> Result<usize, ProfileError> {
    let existing_index = load_index(data_dir)?;
    let active_side = existing_index
        .active_profile_id
        .as_deref()
        .and_then(|id| Side::read(data_dir, id).ok());
    let mut side = active_side.unwrap_or_else(|| Side::new(DeadlockManifest::new("", "", None)));
    let game = Game::read(data_dir, root, steam_roots)?;
    side.take_in(&game)?;
    game.remember_original(data_dir, &side.manifest)?;
    let titles = live_mods_txt_titles(root);
    let slots = scan_live_addon_slots(root)?;
    let mut listed = std::mem::take(&mut side.manifest.mods);
    let mut mods = Vec::with_capacity(slots.len());
    for (_, file_name, path) in slots {
        let found = record_live_mod(data_dir, &titles, file_name, &path)?;
        let known = listed
            .iter()
            .position(|m| m.blob_sha256 == found.blob_sha256);
        mods.push(match known.map(|at| listed.remove(at)) {
            Some(known) => DeadlockModRecord {
                id: if is_generated_mod(&known) {
                    known.id
                } else {
                    found.id
                },
                enabled: true,
                ..known
            },
            None => found,
        });
    }
    let mod_count = mods.len();
    let live_shas = mods.iter().map(|m| m.blob_sha256.clone()).collect();
    // Their settings are saved too, so a generated mod that is turned off stays listed.
    mods.extend(
        listed
            .into_iter()
            .filter(is_generated_mod)
            .map(|m| DeadlockModRecord {
                enabled: false,
                ..m
            }),
    );
    let user_cfgs = scan_user_cfg_files(root)?;
    let launch_options =
        read_steam_launch_options_for_app_from(DEADLOCK_APP, steam_roots).unwrap_or_default();

    let profile_id = Uuid::new_v4().to_string();
    let prof_dir = profile_dir(data_dir, &profile_id)?;
    let write_res: Result<(), ProfileError> = (|| {
        create_dir_all_within(&deadlock_profiles_dir(data_dir), &prof_dir)
            .map_err(|err| ProfileError::Io(err.to_string()))?;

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

        let manifest = &mut side.manifest;
        manifest.id = profile_id.clone();
        manifest.name = profile_name.to_string();
        manifest.launch_options = launch_options;
        manifest.mods = mods;
        manifest.cfg_files = cfg_paths;
        side.save(data_dir)?;

        let mut index = load_index(data_dir)?;
        index.version = SCHEMA_VERSION;
        index.deadlock_root = root.to_string_lossy().to_string();
        let ts = now_millis();
        index.profiles.push(DeadlockProfileMeta {
            id: profile_id.clone(),
            name: profile_name.to_string(),
            created_at: ts,
            updated_at: ts,
        });
        if activate {
            index.active_profile_id = Some(profile_id);
        }
        save_index(data_dir, &index)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        if prof_dir.exists() {
            let _ = remove_tree_within(&deadlock_profiles_dir(data_dir), &prof_dir);
        }
        return Err(err);
    }
    if activate {
        // Every live mod now belongs to this profile, so earlier records no longer apply.
        let _ = record_applied_mods(data_dir, root, live_shas);
        let _ = record_taken_in(data_dir, root, &side, &game);
    }
    Ok(mod_count)
}

/// Whether execs built this mod from the profile's settings.
fn is_generated_mod(record: &DeadlockModRecord) -> bool {
    matches!(
        record.source,
        DeadlockModSource::HitsoundPack
            | DeadlockModSource::HpBarPack
            | DeadlockModSource::PerfMod { .. }
    )
}

fn live_mods_txt_titles(root: &Path) -> BTreeMap<String, String> {
    let path = live_addons_dir(root).join("mods.txt");
    if !path.exists() || validate_file_within(root, &path).is_err() {
        return BTreeMap::new();
    }
    read_small_text_bounded(&path, 256 * 1024)
        .map(|text| parse_mods_txt_titles(&text))
        .unwrap_or_default()
}

/// Stores a copy of one live addon and describes it as a mod.
fn record_live_mod(
    data_dir: &Path,
    titles: &BTreeMap<String, String>,
    file_name: String,
    path: &Path,
) -> Result<DeadlockModRecord, ProfileError> {
    let save = || -> Result<_, ProfileError> {
        let bytes = fs::metadata(path)
            .map_err(|err| ProfileError::Io(err.to_string()))?
            .len();
        if bytes > DEADLOCK_MAX_MOD_BYTES {
            return Err(ProfileError::Io(oversized_mod_message_for(
                GameId::Deadlock,
                Some(bytes),
            )));
        }
        let info = inspect_vpk_file(path)?;
        let sha = store_blob_file_and_index(data_dir, path, &info.entry_paths)?;
        Ok((bytes, info, sha))
    };
    let (bytes, info, blob_sha256) = save().map_err(|err| could_not_save(&file_name, &err))?;
    let name = info
        .title
        .or_else(|| titles.get(&file_name.to_ascii_lowercase()).cloned())
        .unwrap_or_else(|| {
            file_name
                .strip_suffix(".vpk")
                .unwrap_or(&file_name)
                .to_string()
        });
    Ok(DeadlockModRecord {
        id: Uuid::new_v4().to_string(),
        name,
        author: info.author,
        version: info.version,
        built_for_client: info.built_for_client,
        source: DeadlockModSource::External,
        enabled: true,
        blob_sha256,
        bytes,
        files_count: info.entry_count,
        original_name: file_name,
        installed_at: now_millis() / 1000,
    })
}

fn could_not_save(file_name: &str, err: &ProfileError) -> ProfileError {
    let reason = match err {
        ProfileError::Io(reason) => reason.trim_end_matches('.').to_string(),
        other => other.message().trim_end_matches('.').to_string(),
    };
    ProfileError::Io(format!(
        "{file_name} in the addons folder can't be saved ({reason}). Nothing was changed. Move the file out and try again."
    ))
}

/// Which mods execs last put in the addons folder, so they are never mistaken for the player's own.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppliedMods {
    deadlock_root: String,
    mods: BTreeSet<String>,
}

fn applied_mods_path(data_dir: &Path) -> PathBuf {
    deadlock_profiles_dir(data_dir).join("applied.json")
}

/// `None` when nothing was recorded for this Deadlock folder.
fn read_applied_mods(data_dir: &Path, root: &Path) -> Option<BTreeSet<String>> {
    let text = read_small_text_bounded(&applied_mods_path(data_dir), 64 * 1024).ok()?;
    let applied: AppliedMods = serde_json::from_str(&text).ok()?;
    (applied.deadlock_root == root.to_string_lossy()).then_some(applied.mods)
}

fn record_applied_mods(
    data_dir: &Path,
    root: &Path,
    mods: BTreeSet<String>,
) -> Result<(), ProfileError> {
    let bytes = serde_json::to_vec_pretty(&AppliedMods {
        deadlock_root: root.to_string_lossy().to_string(),
        mods,
    })
    .map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(
        &deadlock_profiles_dir(data_dir),
        &applied_mods_path(data_dir),
        &bytes,
    )
    .map_err(|err| ProfileError::Io(err.to_string()))
}

/// Path and hash of each cfg execs last wrote to the game, so edits made outside it are noticed.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppliedCfgs {
    deadlock_root: String,
    files: BTreeSet<(String, String)>,
}

fn applied_cfgs_path(data_dir: &Path) -> PathBuf {
    deadlock_profiles_dir(data_dir).join("applied-cfgs.json")
}

fn read_applied_cfgs(data_dir: &Path, root: &Path) -> BTreeSet<(String, String)> {
    read_small_text_bounded(&applied_cfgs_path(data_dir), 256 * 1024)
        .ok()
        .and_then(|text| serde_json::from_str::<AppliedCfgs>(&text).ok())
        .filter(|applied| applied.deadlock_root == root.to_string_lossy())
        .map(|applied| applied.files)
        .unwrap_or_default()
}

fn record_applied_cfgs(
    data_dir: &Path,
    root: &Path,
    files: BTreeSet<(String, String)>,
) -> Result<(), ProfileError> {
    let bytes = serde_json::to_vec_pretty(&AppliedCfgs {
        deadlock_root: root.to_string_lossy().to_string(),
        files,
    })
    .map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(
        &deadlock_profiles_dir(data_dir),
        &applied_cfgs_path(data_dir),
        &bytes,
    )
    .map_err(|err| ProfileError::Io(err.to_string()))
}

/// A profile's own copy of a cfg.
fn read_stored_cfg(data_dir: &Path, profile_id: &str, rel: &str) -> Option<String> {
    let cfg_root = profile_dir(data_dir, profile_id).ok()?.join("cfg");
    read_regular_text_within(&cfg_root, &cfg_root.join(rel))
}

/// The cfgs among `paths`, and those execs last wrote, whose live text neither execs wrote nor one
/// of `profile_ids` holds.
fn edited_live_cfgs<'a>(
    data_dir: &Path,
    root: &Path,
    profile_ids: &[&str],
    paths: impl Iterator<Item = &'a String>,
) -> Result<Vec<(String, String)>, ProfileError> {
    let applied = read_applied_cfgs(data_dir, root);
    let live_cfg = live_cfg_dir(root);
    let mut edited = Vec::new();
    let mut wanted: BTreeSet<&String> = paths.collect();
    wanted.extend(applied.iter().map(|(rel, _)| rel));
    for rel in wanted {
        let rel = normalize_deadlock_cfg_path(rel)?;
        let path = live_cfg.join(&rel);
        if file_stamp(&path).is_none() {
            continue;
        }
        let text = validate_file_within(root, &path)
            .and_then(|_| read_small_text_bounded(&path, MAX_IMPORTED_CFG_BYTES))
            .map_err(|err| {
                ProfileError::Io(format!(
                    "{rel} in the cfg folder can't be saved ({err}). Nothing was changed. Move the file out and try again."
                ))
            })?;
        if applied.contains(&(rel.clone(), sha256_hex(text.as_bytes())))
            || profile_ids
                .iter()
                .any(|id| read_stored_cfg(data_dir, id, &rel).as_ref() == Some(&text))
        {
            continue;
        }
        edited.push((rel, text));
    }
    Ok(edited)
}

/// Saves cfgs the player edited outside execs into the active profile, before a change writes over
/// them. `incoming` are the cfgs that change will write.
fn keep_edited_cfgs(
    data_dir: &Path,
    root: &Path,
    manifest: &mut DeadlockManifest,
    incoming: &[String],
) -> Result<Vec<String>, ProfileError> {
    let paths = manifest.cfg_files.iter().chain(incoming);
    let edited = edited_live_cfgs(data_dir, root, &[&manifest.id], paths)?;
    if edited.is_empty() {
        return Ok(Vec::new());
    }
    let files = edited.iter().map(|(rel, _)| rel.clone()).collect();
    let cfg_root = profile_dir(data_dir, &manifest.id)?.join("cfg");
    for (rel, text) in edited {
        write_atomic_within(&cfg_root, &cfg_root.join(&rel), text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        if !manifest.cfg_files.contains(&rel) {
            manifest.cfg_files.push(rel);
        }
    }
    manifest.cfg_files.sort();
    save_manifest(data_dir, manifest)?;
    touch_profile_updated(data_dir, &manifest.id)?;
    Ok(files)
}

/// What was saved from the game folder before a change.
#[derive(Default)]
struct Kept {
    mods: Option<DeadlockKeptMods>,
    edits: Option<DeadlockKeptEdits>,
    /// The profile before it took anything in.
    before: Option<DeadlockManifest>,
}

impl Kept {
    /// Settings sent from a page that may not show yet what was just taken in: what the page left
    /// alone keeps the value from the game.
    fn merge<T>(
        &self,
        of: impl Fn(&DeadlockManifest) -> &T,
        sent: &T,
        now: &DeadlockManifest,
    ) -> Result<T, ProfileError>
    where
        T: Serialize + serde::de::DeserializeOwned,
    {
        let json = |value: &T| serde_json::to_value(value);
        let before = self.before.as_ref().map_or_else(|| of(now), &of);
        let merged = (|| {
            let (before, sent, now) = (json(before)?, json(sent)?, json(of(now))?);
            serde_json::from_value(
                merge_sent(Some(before), Some(sent), Some(now)).unwrap_or_default(),
            )
        })();
        merged.map_err(|err: serde_json::Error| ProfileError::Io(err.to_string()))
    }
}

fn merge_sent(before: Option<Value>, sent: Option<Value>, now: Option<Value>) -> Option<Value> {
    if sent == before {
        return now;
    }
    let (Some(Value::Object(mut sent)), Some(Value::Object(mut now))) = (sent.clone(), now) else {
        return sent;
    };
    let mut before = match before {
        Some(Value::Object(before)) => before,
        _ => Default::default(),
    };
    let names: BTreeSet<String> = sent.keys().chain(now.keys()).cloned().collect();
    let merged = names.into_iter().filter_map(|name| {
        let value = merge_sent(before.remove(&name), sent.remove(&name), now.remove(&name))?;
        Some((name, value))
    });
    Some(Value::Object(merged.collect()))
}

/// Saves what the player changed in the game's files into the profile they belong to.
fn keep_edits(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    profile_id: &str,
    incoming_cfgs: &[String],
) -> Result<(DeadlockManifest, Option<DeadlockKeptEdits>), ProfileError> {
    let before = Side::read(data_dir, profile_id)?;
    let mut side = before.clone();
    let game = Game::read(data_dir, root, steam_roots)?;
    let edited = side.take_in(&game)?;
    game.remember_original(data_dir, &side.manifest)?;
    let left_alone = take_changed_settings(data_dir, root, steam_roots, &mut side.manifest);
    if side.save_if_changed(data_dir, &before)? {
        touch_profile_updated(data_dir, profile_id)?;
    }
    if edited {
        record_taken_in(data_dir, root, &side, &game)?;
    }
    let mut manifest = side.manifest;
    let mut files: Vec<String> = edited.then(|| GAMEINFO.to_string()).into_iter().collect();
    files.extend(keep_edited_cfgs(
        data_dir,
        root,
        &mut manifest,
        incoming_cfgs,
    )?);
    files.extend(left_alone);
    let kept = (!files.is_empty()).then(|| DeadlockKeptEdits {
        files,
        profile_name: manifest.name.clone(),
        new_profile: false,
    });
    Ok((manifest, kept))
}

/// Name in lower case, size and modified time.
type FileStamp = (String, u64, Option<std::time::SystemTime>);

/// `None` when there is no regular file.
fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::symlink_metadata(path).ok()?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return None;
    }
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    Some((name, meta.len(), meta.modified().ok()))
}

struct LiveMod {
    slot: u8,
    file_name: String,
    path: PathBuf,
    sha: String,
}

fn hash_live_mods(root: &Path) -> Result<Vec<LiveMod>, ProfileError> {
    check_mods(scan_live_addon_slots(root)?, |(slot, file_name, path)| {
        let sha = sha256_file(path)
            .map_err(|err| could_not_save(file_name, &ProfileError::Io(err.to_string())))?;
        Ok(LiveMod {
            slot: *slot,
            file_name: file_name.clone(),
            path: path.clone(),
            sha,
        })
    })
}

/// Digests of live mods that a profile already holds or that execs put there itself.
fn known_live_mods(
    data_dir: &Path,
    root: &Path,
    index: &DeadlockIndex,
    active: Option<&DeadlockManifest>,
) -> BTreeSet<String> {
    let shas = |manifest: &DeadlockManifest| -> Vec<String> {
        let mods = manifest.mods.iter();
        mods.map(|m| m.blob_sha256.clone()).collect()
    };
    let applied = read_applied_mods(data_dir, root);
    let mut known: BTreeSet<String> = match (active, &applied) {
        (Some(manifest), Some(_)) => shas(manifest).into_iter().collect(),
        _ => {
            let manifests = index.profiles.iter();
            manifests
                .filter_map(|meta| load_manifest(data_dir, &meta.id).ok())
                .flat_map(|manifest| shas(&manifest))
                .collect()
        }
    };
    known.extend(applied.unwrap_or_default());
    // Without a stored copy the file can't be put back, so it doesn't count.
    let blobs = deadlock_blobs_dir(data_dir);
    known.retain(|sha| is_valid_token(sha) && blobs.join(format!("{sha}.vpk")).is_file());
    known
}

/// Whether execs put this mod in this Deadlock folder. Setups older than `applied.json` count as yes.
fn was_applied(data_dir: &Path, root: &Path, sha: &str) -> bool {
    match read_applied_mods(data_dir, root) {
        Some(applied) => applied.contains(sha),
        None => !applied_mods_path(data_dir).exists(),
    }
}

/// Saves mods the player put in the addons folder by hand and cfgs they edited, before a change
/// writes over them. They join the active profile, or a new "Previous setup" profile when none is
/// active. `incoming_cfgs` are the cfgs that change will write.
fn keep_unknown_live_files(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    incoming_cfgs: &[String],
) -> Result<Kept, ProfileError> {
    let index = load_index(data_dir)?;
    let active = index.active_profile_id.as_deref();
    if let Some(id) = active.filter(|id| load_manifest(data_dir, id).is_ok()) {
        let (mut manifest, edits) = keep_edits(data_dir, root, steam_roots, id, incoming_cfgs)?;
        let mods = keep_in_active_profile(data_dir, root, &index, &mut manifest)?;
        return Ok(Kept {
            mods,
            edits,
            before: None,
        });
    }

    let live = hash_live_mods(root)?;
    let known = known_live_mods(data_dir, root, &index, None);
    let profile_ids: Vec<&str> = index.profiles.iter().map(|p| p.id.as_str()).collect();
    let edited_cfgs = edited_live_cfgs(data_dir, root, &profile_ids, incoming_cfgs.iter())?;
    let game = Game::read(data_dir, root, steam_roots)?;
    let own_gameinfo = Side::new(DeadlockManifest::new("", "", None)).take_in(&game)?;
    let mut files: Vec<String> = own_gameinfo
        .then(|| GAMEINFO.to_string())
        .into_iter()
        .collect();
    files.extend(edited_cfgs.into_iter().map(|(rel, _)| rel));
    if live.iter().all(|m| known.contains(&m.sha)) && files.is_empty() {
        return Ok(Kept::default());
    }
    ensure_room_for(data_dir, live.iter().filter(|m| !known.contains(&m.sha)))?;
    let taken = |name: &str| index.profiles.iter().any(|p| p.name == name);
    let mut profile_name = "Previous setup".to_string();
    let mut number = 2;
    while taken(&profile_name) {
        profile_name = format!("Previous setup {number}");
        number += 1;
    }
    let count = save_live_setup(data_dir, root, steam_roots, &profile_name, false)?;
    let edits = (!files.is_empty()).then(|| DeadlockKeptEdits {
        files,
        profile_name: profile_name.clone(),
        new_profile: true,
    });
    Ok(Kept {
        mods: Some(DeadlockKeptMods {
            count,
            profile_name,
            new_profile: true,
        }),
        edits,
        before: None,
    })
}

fn ensure_room_for<'a>(
    data_dir: &Path,
    mods: impl Iterator<Item = &'a LiveMod>,
) -> Result<(), ProfileError> {
    let bytes = mods
        .filter_map(|m| fs::metadata(&m.path).ok())
        .fold(0u64, |acc, meta| acc.saturating_add(meta.len()));
    if bytes == 0 {
        return Ok(());
    }
    crate::disk_space::ensure_space(&deadlock_blobs_dir(data_dir), bytes)
}

fn keep_in_active_profile(
    data_dir: &Path,
    root: &Path,
    index: &DeadlockIndex,
    manifest: &mut DeadlockManifest,
) -> Result<Option<DeadlockKeptMods>, ProfileError> {
    let live = hash_live_mods(root)?;
    let mut known = known_live_mods(data_dir, root, index, Some(manifest));
    let live_shas: BTreeSet<&str> = live.iter().map(|m| m.sha.as_str()).collect();
    let unknown: Vec<&LiveMod> = live
        .iter()
        .filter(|m| known.insert(m.sha.clone()))
        .collect();
    if unknown.is_empty() {
        return Ok(None);
    }
    ensure_room_for(data_dir, unknown.iter().copied())?;

    let slot_owners: Vec<String> = manifest
        .mods
        .iter()
        .filter(|m| m.enabled)
        .map(|m| m.id.clone())
        .collect();
    let titles = live_mods_txt_titles(root);
    let mut replaced = BTreeSet::new();
    let mut count = 0;
    for found in &unknown {
        let mut record = record_live_mod(data_dir, &titles, found.file_name.clone(), &found.path)?;
        if manifest.mods.iter().any(|m| m.blob_sha256 == found.sha) {
            // Already listed: only its stored copy was missing.
            continue;
        }
        count += 1;
        let owner = usize::from(found.slot)
            .checked_sub(1)
            .and_then(|slot| slot_owners.get(slot))
            .filter(|id| replaced.insert((*id).clone()))
            .and_then(|id| manifest.mods.iter().position(|m| m.id == *id))
            .filter(|at| {
                unfinished_change(data_dir, root).is_none()
                    && was_applied(data_dir, root, &manifest.mods[*at].blob_sha256)
            });
        if let Some(at) = owner {
            // The file took this mod's place, unless the mod only moved to another slot.
            if !live_shas.contains(manifest.mods[at].blob_sha256.as_str()) {
                manifest.mods[at].enabled = false;
            }
        }
        record.enabled = manifest.mods.iter().filter(|m| m.enabled).count() < MAX_ADDON_SLOTS;
        manifest
            .mods
            .insert(owner.unwrap_or(manifest.mods.len()), record);
    }
    if count == 0 {
        return Ok(None);
    }
    save_manifest(data_dir, manifest)?;
    touch_profile_updated(data_dir, &manifest.id)?;
    Ok(Some(DeadlockKeptMods {
        count,
        profile_name: manifest.name.clone(),
        new_profile: false,
    }))
}

/// Loads a profile to change it. Changing the active one rewrites the addons folder, so mods the
/// player added there by hand join the profile first, as do files edited outside execs.
fn load_manifest_for_edit(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    profile_id: &str,
) -> Result<(DeadlockManifest, Kept), ProfileError> {
    let before = load_manifest(data_dir, profile_id)?;
    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() != Some(profile_id) {
        return Ok((before, Kept::default()));
    }
    let (mut manifest, edits) = keep_edits(data_dir, root, steam_roots, profile_id, &[])?;
    let mods = keep_in_active_profile(data_dir, root, &index, &mut manifest)?;
    let kept = Kept {
        mods,
        edits,
        before: Some(before),
    };
    Ok((manifest, kept))
}

fn listed_mod_ids(data_dir: &Path, profile_id: &str) -> Result<BTreeSet<String>, ProfileError> {
    let mods = load_manifest(data_dir, profile_id)?.mods;
    Ok(mods.into_iter().map(|m| m.id).collect())
}

/// Mods that joined the profile from the game folder at the start of the change being made. When the
/// player is adding the same file, the two are one mod.
#[derive(Default)]
struct JustKept {
    ids: BTreeSet<String>,
    kept: Option<DeadlockKeptMods>,
    edits: Option<DeadlockKeptEdits>,
}

impl JustKept {
    fn new(manifest: &DeadlockManifest, before: &BTreeSet<String>, kept: Kept) -> Self {
        let ids = manifest.mods.iter().map(|m| m.id.clone());
        Self {
            ids: ids.filter(|id| !before.contains(id)).collect(),
            kept: kept.mods,
            edits: kept.edits,
        }
    }

    /// How many of the enabled mods are about to be added again.
    fn enabled_among(
        &self,
        manifest: &DeadlockManifest,
        incoming: &[&DeadlockStagedVpk],
    ) -> Result<usize, ProfileError> {
        if self.ids.is_empty() {
            return Ok(0);
        }
        let shas = incoming
            .iter()
            .map(|item| staged_sha(item))
            .collect::<Result<BTreeSet<_>, _>>()?;
        let mods = manifest.mods.iter();
        Ok(mods
            .filter(|m| m.enabled && self.ids.contains(&m.id) && shas.contains(&m.blob_sha256))
            .count())
    }

    /// Adds the mod, in place of the copy found in the game folder if there is one.
    fn add(&mut self, mods: &mut Vec<DeadlockModRecord>, record: DeadlockModRecord) {
        let found = mods
            .iter_mut()
            .find(|m| m.blob_sha256 == record.blob_sha256 && self.ids.contains(&m.id));
        let Some(found) = found else {
            mods.push(record);
            return;
        };
        self.ids.remove(&found.id);
        *found = record;
        self.kept = self.kept.take().filter(|kept| kept.count > 1);
        if let Some(kept) = &mut self.kept {
            kept.count -= 1;
        }
    }
}

fn staged_sha(item: &DeadlockStagedVpk) -> Result<String, ProfileError> {
    match &item.payload {
        DeadlockStagedSource::Bytes(bytes) => Ok(sha256_hex(bytes)),
        DeadlockStagedSource::File { path, .. } => {
            sha256_file(path).map_err(|err| ProfileError::Io(err.to_string()))
        }
    }
}

/// How many mods will be on after an import, where a file the profile already has isn't added again.
fn enabled_after_import(
    manifest: &DeadlockManifest,
    incoming: &[(StagedImportModPayload, bool)],
) -> Result<usize, ProfileError> {
    let mods = manifest.mods.iter();
    let mut after: Vec<(String, bool)> = mods.map(|m| (m.blob_sha256.clone(), m.enabled)).collect();
    for (payload, enabled) in incoming {
        for item in &payload.vpks {
            let sha = staged_sha(item)?;
            match after.iter_mut().find(|(known, _)| *known == sha) {
                Some(existing) => existing.1 = *enabled,
                None => after.push((sha, *enabled)),
            }
        }
    }
    Ok(after.iter().filter(|(_, enabled)| *enabled).count())
}

/// Adds just-kept mods to an order chosen before they were listed, each ahead of the mod it precedes
/// in the profile.
fn place_kept_mods(
    ordered_ids: &[String],
    mods: &[DeadlockModRecord],
    kept: &BTreeSet<&str>,
) -> Vec<String> {
    let mut order = ordered_ids.to_vec();
    for (at, record) in mods.iter().enumerate().rev() {
        if !kept.contains(record.id.as_str()) || order.contains(&record.id) {
            continue;
        }
        let next = mods.get(at + 1);
        let place = next.and_then(|next| order.iter().position(|id| *id == next.id));
        order.insert(place.unwrap_or(order.len()), record.id.clone());
    }
    order
}

pub fn create_deadlock_profile(
    root: &Path,
    name: &str,
    activate: bool,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    create_deadlock_profile_in(&data_dir, root, name, activate, LiveProcessNames)
}

pub fn create_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    name: &str,
    activate: bool,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names.clone())?;
    ensure_store_dirs(data_dir)?;
    let profile_name = validate_profile_name(name)?;
    let kept = if activate {
        keep_unknown_live_files(data_dir, &root, &discover_steam_roots(), &[])?
    } else {
        Kept::default()
    };

    let live_gi = read_live_gameinfo(&root)?;
    let pgi = parse_pgi_version(&live_gi);

    let profile_id = Uuid::new_v4().to_string();
    let manifest = DeadlockManifest::new(&profile_id, &profile_name, pgi);

    let mut index = load_index(data_dir)?;
    index.version = SCHEMA_VERSION;
    index.deadlock_root = root.to_string_lossy().to_string();
    let before = index.clone();
    let ts = now_millis();
    index.profiles.push(DeadlockProfileMeta {
        id: profile_id.clone(),
        name: profile_name,
        created_at: ts,
        updated_at: ts,
    });

    let prof_dir = profile_dir(data_dir, &profile_id)?;
    let prev = if activate {
        index
            .active_profile_id
            .as_deref()
            .and_then(|id| load_manifest(data_dir, id).ok())
    } else {
        None
    };
    let mut undo = None;
    let commit_res: Result<(), ProfileError> = (|| {
        save_manifest(data_dir, &manifest)?;
        if activate {
            // Listed first, so that the change can be finished when it is cut off.
            save_index(data_dir, &index)?;
            undo = Some(change_live_deadlock(
                data_dir,
                &root,
                prev.as_ref(),
                &manifest,
                &discover_steam_roots(),
                || process_names.clone(),
            )?);
            index.active_profile_id = Some(profile_id.clone());
        }
        save_index(data_dir, &index)?;
        if activate {
            let _ = change_is_done(data_dir, &root);
        }
        Ok(())
    })();
    if let Err(err) = commit_res {
        let err = match undo {
            Some(undo) => undo_live_change(&undo, err, process_names),
            None => err,
        };
        let _ = save_index(data_dir, &before);
        if prof_dir.exists() {
            let _ = remove_tree_within(&deadlock_profiles_dir(data_dir), &prof_dir);
        }
        return Err(err);
    }
    Ok(DeadlockLibrary {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_library_in(data_dir, &root)?
    })
}

pub fn switch_deadlock_profile(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    switch_deadlock_profile_with_steam_in(
        &data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        LiveProcessNames,
    )
}

pub fn switch_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    switch_deadlock_profile_with_steam_in(
        data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        process_names,
    )
}

pub fn switch_deadlock_profile_with_steam_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names.clone())?;
    ensure_store_dirs(data_dir)?;
    let known = load_index(data_dir)?.profiles;
    if !known.iter().any(|p| p.id == profile_id) {
        return Err(ProfileError::Io("Deadlock profile not found.".into()));
    }
    let incoming_cfgs = load_manifest(data_dir, profile_id)?.cfg_files;
    let kept = keep_unknown_live_files(data_dir, &root, steam_roots, &incoming_cfgs)?;
    let mut index = load_index(data_dir)?;
    let before = Side::read(data_dir, profile_id)?;
    let mut target = before.clone();
    let game = Game::read(data_dir, &root, steam_roots)?;
    target.settle(&game)?;
    if game.unfinished {
        target.keep_late_edit(&game)?;
    }
    target.save_if_changed(data_dir, &before)?;
    let target = target.manifest;
    let prev = index
        .active_profile_id
        .as_deref()
        .filter(|id| *id != profile_id)
        .and_then(|id| load_manifest(data_dir, id).ok());

    let undo = change_live_deadlock(data_dir, &root, prev.as_ref(), &target, steam_roots, || {
        process_names.clone()
    })?;

    index.deadlock_root = root.to_string_lossy().to_string();
    index.active_profile_id = Some(profile_id.to_string());
    if let Err(err) = save_index(data_dir, &index) {
        return Err(undo_live_change(&undo, err, process_names));
    }
    // All of it is saved. A note that stays only makes execs write it once more.
    let _ = change_is_done(data_dir, &root);
    Ok(DeadlockLibrary {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_library_in(data_dir, &root)?
    })
}

pub fn rename_deadlock_profile(
    root: &Path,
    profile_id: &str,
    new_name: &str,
) -> Result<DeadlockLibrary, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    rename_deadlock_profile_in(&data_dir, root, profile_id, new_name, live_process_names())
}

pub fn rename_deadlock_profile_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    new_name: &str,
    process_names: I,
) -> Result<DeadlockLibrary, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_game_running_among(GameId::Deadlock, process_names)?;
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
    delete_deadlock_profile_in(&data_dir, root, profile_id, live_process_names())
}

pub fn delete_deadlock_profile_in<I, S>(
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
    refuse_if_game_running_among(GameId::Deadlock, process_names)?;
    ensure_store_dirs(data_dir)?;
    let mut index = load_index(data_dir)?;
    let before = index.profiles.len();
    index.profiles.retain(|p| p.id != profile_id);
    if index.profiles.len() == before {
        return Err(ProfileError::Io("Deadlock profile not found.".into()));
    }
    let was_active = index.active_profile_id.as_deref() == Some(profile_id);
    if was_active {
        index.active_profile_id = None;
        // Its cfgs stay in the game but no profile has them now. Without a hash, the next change
        // saves them before it removes them.
        let recorded = read_applied_cfgs(data_dir, &root).into_iter();
        let listed = load_manifest(data_dir, profile_id).map(|m| m.cfg_files);
        let left_behind = recorded
            .map(|(rel, _)| rel)
            .chain(listed.unwrap_or_default())
            .map(|rel| (rel, String::new()))
            .collect();
        record_applied_cfgs(data_dir, &root, left_behind)?;
        disown_live_gameinfo(data_dir, &root)?;
    }
    save_index(data_dir, &index)?;
    if was_active {
        // Its mods stay in the game but no profile has them now, so the next change saves them.
        let _ = remove_file_force_within(
            &deadlock_profiles_dir(data_dir),
            &applied_mods_path(data_dir),
        );
    }

    let dir = profile_dir(data_dir, profile_id)?;
    if dir.exists() {
        let _ = remove_tree_within(&deadlock_profiles_dir(data_dir), &dir);
    }
    prune_unused_blobs(data_dir, &index);
    load_deadlock_library_in(data_dir, &root)
}

/// Goes back to Deadlock's own `gameinfo.gi`.
pub fn reset_deadlock_profile_gameinfo_to_stock(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    let names = live_process_names();
    reset_deadlock_profile_gameinfo_to_stock_in(
        &data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        names,
    )
}

pub fn reset_deadlock_profile_gameinfo_to_stock_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;
    let mut side = Side::read(data_dir, profile_id)?;
    let game = Game::read(data_dir, &root, steam_roots)?;
    side.use_game_file(&game)?;
    change_gameinfo(data_dir, &root, &side, &game)?;
    load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)
}

/// Puts what fits of the player's older `gameinfo.gi` into the one of the installed Deadlock.
pub fn repair_deadlock_gameinfo(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    let names = live_process_names();
    repair_deadlock_gameinfo_in(&data_dir, root, profile_id, &discover_steam_roots(), names)
}

pub fn repair_deadlock_gameinfo_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;
    let mut side = Side::read(data_dir, profile_id)?;
    let game = Game::read(data_dir, &root, steam_roots)?;
    let edited = if load_index(data_dir)?.active_profile_id.as_deref() == Some(profile_id) {
        side.take_in(&game)?
    } else {
        side.settle(&game)?;
        false
    };
    side.repair(&game)?;
    change_gameinfo(data_dir, &root, &side, &game)?;
    let mut detail =
        load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?;
    detail.kept_edits = edited.then(|| DeadlockKeptEdits {
        files: vec![GAMEINFO.to_string()],
        profile_name: detail.name.clone(),
        new_profile: false,
    });
    Ok(detail)
}

/// Saves edits made outside execs to `gameinfo.gi` and the profile's cfgs, so that an update of
/// Deadlock can't take them. It never writes to the game folder. What can't be saved is left for the
/// next change to name.
pub fn take_in_deadlock_edits(
    root: &Path,
    profile_id: &str,
) -> Result<Option<DeadlockKeptEdits>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    take_in_deadlock_edits_in(
        &data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn take_in_deadlock_edits_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<Option<DeadlockKeptEdits>, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    let names = process_names.into_iter();
    let names: Vec<String> = names.map(|name| name.as_ref().to_string()).collect();
    if load_index(data_dir)?.active_profile_id.as_deref() != Some(profile_id)
        || refuse_if_busy(&root, &names).is_err()
    {
        return Ok(None);
    }
    let before = Side::read(data_dir, profile_id)?;
    let mut side = before.clone();
    let game = Game::read(data_dir, &root, steam_roots)?;
    // An update that began just now may have written half of the file.
    if refuse_if_busy(&root, &names).is_err() {
        return Ok(None);
    }
    let mut files = Vec::new();
    if let Ok(edited) = side.take_in(&game) {
        game.remember_original(data_dir, &side.manifest)?;
        if side.save_if_changed(data_dir, &before)? {
            touch_profile_updated(data_dir, profile_id)?;
        }
        if edited {
            record_taken_in(data_dir, &root, &side, &game)?;
            files.push(GAMEINFO.to_string());
        }
    } else {
        side = before;
    }
    let mut manifest = side.manifest;
    let cfgs = keep_edited_cfgs(data_dir, &root, &mut manifest, &[]).unwrap_or_default();
    if !cfgs.is_empty() {
        let mut applied = read_applied_cfgs(data_dir, &root);
        applied.retain(|(rel, _)| !cfgs.contains(rel));
        applied.extend(cfgs.iter().filter_map(|rel| {
            let text = read_stored_cfg(data_dir, profile_id, rel)?;
            Some((rel.clone(), sha256_hex(text.as_bytes())))
        }));
        record_applied_cfgs(data_dir, &root, applied)?;
        files.extend(cfgs);
    }
    Ok((!files.is_empty()).then_some(DeadlockKeptEdits {
        files,
        profile_name: manifest.name,
        new_profile: false,
    }))
}

/// Puts back what an update took out of `gameinfo.gi`, right before Deadlock
/// starts. Returns whether anything was missing.
pub fn restore_deadlock_gameinfo(root: &Path) -> Result<bool, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    restore_deadlock_gameinfo_in(
        &data_dir,
        root,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn restore_deadlock_gameinfo_in<I, S>(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<bool, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    let names = process_names.into_iter();
    let names: Vec<String> = names.map(|name| name.as_ref().to_string()).collect();
    refuse_if_game_running_among(GameId::Deadlock, &names)?;
    let finished = finish_deadlock_change_in(data_dir, &root, steam_roots, &names)?;
    let Some(active) = load_index(data_dir)?.active_profile_id else {
        return Ok(finished);
    };
    // Steam starts the game itself once it is done with the files.
    if steam_is_updating(&root) {
        return Ok(finished);
    }
    let mut side = Side::read(data_dir, &active)?;
    let game = Game::read(data_dir, &root, steam_roots)?;
    let missing = side.restore(&game)?;
    if missing {
        change_gameinfo(data_dir, &root, &side, &game)?;
    }
    Ok(missing || finished)
}

/// Saves a changed profile of which only `gameinfo.gi` is different in the game.
fn change_gameinfo(
    data_dir: &Path,
    root: &Path,
    side: &Side,
    game: &Game,
) -> Result<(), ProfileError> {
    let io_err = |err: std::io::Error| ProfileError::Io(err.to_string());
    side.check_target(game)?;
    let profile_id = &side.manifest.id;
    let before = Side::read(data_dir, profile_id)?;
    let mut undo = LiveUndo::new(data_dir, root);
    let active = load_index(data_dir)?.active_profile_id.as_ref() == Some(profile_id);
    let noted = active && unfinished_change(data_dir, root).is_none();
    let changed = (|| {
        if noted {
            start_change(data_dir, root, profile_id, &mut undo)?;
        }
        side.save(data_dir)?;
        if active {
            let profiles_dir = deadlock_profiles_dir(data_dir);
            undo.keep_record(&profiles_dir, applied_gameinfo_path(data_dir))
                .map_err(io_err)?;
            undo.keep_live_file(live_gameinfo_path(root))
                .map_err(io_err)?;
            write_live_gameinfo(data_dir, root, side, game)?;
        }
        touch_profile_updated(data_dir, profile_id)
    })();
    if changed.is_err() {
        before.save(data_dir)?;
        undo.put_back().map_err(io_err)?;
    } else if noted {
        let _ = change_is_done(data_dir, root);
    }
    changed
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
    strip_suffix_ignore_case(name, ".vpk").unwrap_or(name)
}

fn strip_suffix_ignore_case<'a>(name: &'a str, suffix: &str) -> Option<&'a str> {
    let split = name.len().checked_sub(suffix.len())?;
    name.get(split..)?
        .eq_ignore_ascii_case(suffix)
        .then(|| &name[..split])
}

fn strip_mod_extension(file_name: &str) -> &str {
    let leaf = Path::new(file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(file_name)
        .trim();
    for ext in [".vpk", ".zip", ".7z", ".rar"] {
        if let Some(stem) = strip_suffix_ignore_case(leaf, ext).filter(|s| !s.is_empty()) {
            return stem;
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

fn is_deadlock_vpk_member(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    lower.ends_with(".vpk") && !is_split_vpk_chunk_name(rel)
}

fn extract_vpks_from_payload(
    file_name: &str,
    bytes: &[u8],
) -> Result<Vec<(String, Vec<u8>)>, ProfileError> {
    if bytes.len() as u64 > DEADLOCK_MAX_MOD_BYTES {
        return Err(ProfileError::Io(oversized_mod_message_for(
            GameId::Deadlock,
            Some(bytes.len() as u64),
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

    let limits = ArchiveLimits::new(
        20_000,
        DEADLOCK_MAX_MOD_BYTES,
        DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES,
    );
    let members = extract_archive(bytes, limits)?;
    let mut vpks = Vec::new();
    for (rel, body) in members {
        if is_deadlock_vpk_member(&rel) {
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
            payload: DeadlockStagedSource::Bytes(vpk_bytes),
            info,
        });
    }
    Ok(staged)
}

/// Inspect a local `.vpk` or archive on disk without buffering the payload or
/// extracted VPKs in RAM. Extracted multi-VPK entries live inside a temporary
/// folder under `deadlock/staging/` and are deleted automatically on drop.
pub fn inspect_deadlock_mod_file(
    source_path: &Path,
    file_name: &str,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    inspect_deadlock_mod_file_in(
        &data_dir,
        source_path,
        file_name,
        listing_name,
        variant_label,
    )
}

pub fn inspect_deadlock_mod_file_in(
    data_dir: &Path,
    source_path: &Path,
    file_name: &str,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    inspect_deadlock_mod_path_in(
        data_dir,
        source_path,
        file_name,
        false,
        None,
        listing_name,
        variant_label,
    )
}

/// Inspect a downloaded `.vpk` or archive from [`DeadlockDownloadScratch`]. When
/// the download is an archive, the downloaded archive is deleted right after
/// extraction; for a bare VPK, ownership transfers into the staged entry.
pub fn inspect_deadlock_mod_download(
    download: DeadlockDownloadScratch,
    file_name: &str,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    inspect_deadlock_mod_download_in(&data_dir, download, file_name, listing_name, variant_label)
}

pub fn inspect_deadlock_mod_download_in(
    data_dir: &Path,
    download: DeadlockDownloadScratch,
    file_name: &str,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    let path = download.file_path.clone();
    inspect_deadlock_mod_path_in(
        data_dir,
        &path,
        file_name,
        true,
        Some(download.dir),
        listing_name,
        variant_label,
    )
}

fn inspect_deadlock_mod_path_in(
    data_dir: &Path,
    source_path: &Path,
    file_name: &str,
    source_is_private: bool,
    download_owner: Option<Arc<tempfile::TempDir>>,
    listing_name: Option<&str>,
    variant_label: Option<&str>,
) -> Result<Vec<DeadlockStagedVpk>, ProfileError> {
    let meta =
        fs::symlink_metadata(source_path).map_err(|err| ProfileError::Io(err.to_string()))?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return Err(ProfileError::Io(format!(
            "Refusing a linked or non-regular mod file: {}",
            source_path.display()
        )));
    }
    if meta.len() > DEADLOCK_MAX_MOD_BYTES {
        return Err(ProfileError::Io(oversized_mod_message_for(
            GameId::Deadlock,
            Some(meta.len()),
        )));
    }
    let mut magic = [0u8; 4];
    let mut file = fs::File::open(source_path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let is_vpk = file.read_exact(&mut magic).is_ok() && magic == VPK_MAGIC;
    drop(file);

    if is_vpk {
        let info = inspect_vpk_file(source_path)?;
        let leaf = Path::new(file_name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        let title = derive_deadlock_mod_title(
            info.title.as_deref(),
            &leaf,
            file_name,
            listing_name,
            variant_label,
            1,
        );
        return Ok(vec![DeadlockStagedVpk {
            entry: DeadlockArchiveVpkEntry {
                archive_path: leaf,
                title,
                bytes: meta.len(),
                files_count: info.entry_count,
                built_for_client: info.built_for_client.clone(),
            },
            payload: DeadlockStagedSource::File {
                path: source_path.to_path_buf(),
                _keep_alive: download_owner,
            },
            info,
        }]);
    }

    let staging_root = deadlock_staging_dir(data_dir);
    fs::create_dir_all(&staging_root).map_err(|err| ProfileError::Io(err.to_string()))?;
    crate::disk_space::ensure_space(&staging_root, meta.len())?;
    let stage_dir = Arc::new(
        tempfile::Builder::new()
            .prefix("stage-")
            .tempdir_in(&staging_root)
            .map_err(|err| ProfileError::Io(err.to_string()))?,
    );
    let limits = ArchiveLimits::new(
        20_000,
        DEADLOCK_MAX_MOD_BYTES,
        DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES,
    );
    let extracted = extract_archive_file_filtered(
        source_path,
        limits,
        source_is_private,
        stage_dir.path(),
        &is_deadlock_vpk_member,
    )?;
    // Once extracted, the downloaded archive file is no longer needed.
    drop(download_owner);

    let mut vpks = Vec::new();
    for (rel, extracted_path) in extracted {
        let norm = normalize_archive_vpk_path(&rel).ok_or_else(|| {
            ProfileError::Io("Archive contains an invalid .vpk member path.".into())
        })?;
        vpks.push((norm, extracted_path));
    }
    if vpks.is_empty() {
        return Err(ProfileError::Io(
            "No .vpk mod files were found inside that archive.".into(),
        ));
    }
    vpks.sort_by(|a, b| a.0.cmp(&b.0));

    let total_vpks = vpks.len();
    let mut staged = Vec::with_capacity(total_vpks);
    for (archive_path, extracted_path) in vpks {
        let vpk_len = fs::metadata(&extracted_path)
            .map_err(|err| ProfileError::Io(err.to_string()))?
            .len();
        let info = inspect_vpk_file(&extracted_path)?;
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
                bytes: vpk_len,
                files_count: info.entry_count,
                built_for_client: info.built_for_client.clone(),
            },
            payload: DeadlockStagedSource::File {
                path: extracted_path,
                _keep_alive: Some(Arc::clone(&stage_dir)),
            },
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
    install_deadlock_staged_vpks_with(
        &data_dir,
        root,
        profile_id,
        staged,
        selected_paths,
        source,
        live_process_names,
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
    let procs: Vec<String> = process_names
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    install_deadlock_staged_vpks_with(
        data_dir,
        root,
        profile_id,
        staged,
        selected_paths,
        source,
        || procs.clone(),
    )
}

fn install_deadlock_staged_vpks_with<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    staged: &[DeadlockStagedVpk],
    selected_paths: &[String],
    source: DeadlockModSource,
    sample_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: Fn() -> Vec<String>,
{
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    refuse_if_busy(&root, sample_processes())?;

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

    let before = listed_mod_ids(data_dir, profile_id)?;
    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, &discover_steam_roots(), profile_id)?;
    let mut manifest = previous_manifest.clone();
    let mut just_kept = JustKept::new(&manifest, &before, kept);
    let current_enabled = manifest.mods.iter().filter(|m| m.enabled).count()
        - just_kept.enabled_among(&manifest, &selected)?;
    if current_enabled + selected.len() > MAX_ADDON_SLOTS {
        return Err(ProfileError::Io(format!(
            "Installing {} mod(s) would exceed Deadlock's {MAX_ADDON_SLOTS}-addon limit.",
            selected.len()
        )));
    }

    let selected_bytes: u64 = selected
        .iter()
        .fold(0u64, |acc, item| acc.saturating_add(item.entry.bytes));
    if selected_bytes > 0 {
        crate::disk_space::ensure_space(&deadlock_blobs_dir(data_dir), selected_bytes)?;
    }

    let installed_at = now_millis() / 1000;
    for item in selected {
        let sha = match &item.payload {
            DeadlockStagedSource::Bytes(vpk_bytes) => {
                store_blob_and_index(data_dir, vpk_bytes, &item.info.entry_paths)?
            }
            DeadlockStagedSource::File { path, .. } => {
                store_blob_file_and_index(data_dir, path, &item.info.entry_paths)?
            }
        };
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
        let record = DeadlockModRecord {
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
        };
        just_kept.add(&mut manifest.mods, record);
    }

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            &discover_steam_roots(),
            &sample_processes,
        )?;
    } else {
        refuse_if_busy(&root, sample_processes())?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;

    Ok(DeadlockProfileDetail {
        kept_mods: just_kept.kept,
        kept_edits: just_kept.edits,
        ..load_deadlock_profile_detail_in(data_dir, &root, profile_id)?
    })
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
        LiveProcessNames,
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

/// Turns one of a profile's mods on or off.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DeadlockModSwitch {
    pub id: String,
    pub enabled: bool,
}

pub fn set_deadlock_mods(
    root: &Path,
    profile_id: &str,
    switches: &[DeadlockModSwitch],
    order: Option<&[String]>,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_mods_in(
        &data_dir,
        root,
        profile_id,
        switches,
        order,
        LiveProcessNames,
    )
}

/// Turns mods on and off and puts them in a new order, all of it or nothing. `order` names every
/// mod of the profile once.
pub fn set_deadlock_mods_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    switches: &[DeadlockModSwitch],
    order: Option<&[String]>,
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names.clone())?;

    let before = listed_mod_ids(data_dir, profile_id)?;
    if switches.iter().any(|switch| !before.contains(&switch.id)) {
        return Err(ProfileError::Io("Deadlock mod not found.".into()));
    }
    if let Some(order) = order {
        let given: BTreeSet<&String> = order.iter().collect();
        if order.len() != before.len() || !given.into_iter().eq(&before) {
            return Err(ProfileError::Io(
                "Reorder list must contain every mod in the profile exactly once.".into(),
            ));
        }
    }

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, &discover_steam_roots(), profile_id)?;
    let mut manifest = previous_manifest.clone();
    for switch in switches {
        for m in manifest.mods.iter_mut().filter(|m| m.id == switch.id) {
            m.enabled = switch.enabled;
        }
    }
    let enabled = manifest.mods.iter().filter(|m| m.enabled).count();
    if enabled > MAX_ADDON_SLOTS && switches.iter().any(|switch| switch.enabled) {
        return Err(ProfileError::Io(format!(
            "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addons."
        )));
    }
    if let Some(order) = order {
        let ids = previous_manifest.mods.iter().map(|m| m.id.as_str());
        let kept_ids: BTreeSet<&str> = ids.filter(|id| !before.contains(*id)).collect();
        let order = place_kept_mods(order, &previous_manifest.mods, &kept_ids);
        let place: BTreeMap<&str, usize> = order
            .iter()
            .enumerate()
            .map(|(at, id)| (id.as_str(), at))
            .collect();
        manifest
            .mods
            .sort_by_key(|m| place.get(m.id.as_str()).copied().unwrap_or(usize::MAX));
    }

    let index = load_index(data_dir)?;
    let mut undo = None;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        undo = Some(change_live_deadlock(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            &discover_steam_roots(),
            || process_names.clone(),
        )?);
    }
    if let Err(err) = save_manifest(data_dir, &manifest) {
        return Err(match undo {
            Some(undo) => undo_live_change(&undo, err, process_names),
            None => err,
        });
    }
    change_is_saved(data_dir, &root, profile_id)?;

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_in(data_dir, &root, profile_id)?
    })
}

pub fn remove_deadlock_mod(
    root: &Path,
    profile_id: &str,
    mod_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    remove_deadlock_mod_in(&data_dir, root, profile_id, mod_id, LiveProcessNames)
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
    refuse_if_busy(&root, process_names.clone())?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, &discover_steam_roots(), profile_id)?;
    let mut manifest = previous_manifest.clone();
    let before = manifest.mods.len();
    manifest.mods.retain(|m| m.id != mod_id);
    if manifest.mods.len() == before {
        return Err(ProfileError::Io("Deadlock mod not found.".into()));
    }
    if mod_id == EXECS_DEADLOCK_HITSOUNDS_MOD_ID {
        manifest.hitsounds = DeadlockHitsoundConfig::default();
    } else if mod_id == EXECS_PERF_SOUND_CAP_MOD_ID {
        manifest.performance.mods.sound_update_cap = false;
    } else if mod_id == EXECS_PERF_PARTICLES_MOD_ID {
        manifest.performance.mods.particle_pruning = DeadlockParticlePruning::Off;
    } else if mod_id == EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID {
        manifest.performance.mods.brighter_lighting = false;
    } else if mod_id == EXECS_PERF_LOW_DETAIL_MAP_MOD_ID {
        manifest.performance.mods.low_detail_map = false;
    }
    if mod_id == EXECS_DEADLOCK_HPBARS_MOD_ID {
        manifest.hp_bars = DeadlockHpBarConfig::default();
    }

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            &discover_steam_roots(),
            || process_names.clone(),
        )?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_in(data_dir, &root, profile_id)?
    })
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
    let index = load_index(data_dir)?;
    let mut edited: BTreeMap<String, String> = BTreeMap::new();
    if index.active_profile_id.as_deref() == Some(profile_id) {
        // A file that can't be read is reported by the change that would write over it.
        edited = edited_live_cfgs(data_dir, &root, &[profile_id], manifest.cfg_files.iter())
            .unwrap_or_default()
            .into_iter()
            .collect();
    }
    let mut files = Vec::with_capacity(manifest.cfg_files.len());
    for rel in &manifest.cfg_files {
        let norm = normalize_deadlock_cfg_path(rel)?;
        let path = cfg_root.join(&norm);
        if let Some(text) = edited.remove(&norm) {
            files.push(DeadlockCfgFile {
                path: norm,
                text,
                read_only: false,
            });
        } else if path.exists() {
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
    let (side, game) = side_as_it_is_now(data_dir, &root, steam_roots, profile_id)?;
    let active = index.active_profile_id.as_deref() == Some(profile_id);
    if let Some(text) = side.shown_text(&game, active) {
        files.insert(
            0,
            DeadlockCfgFile {
                path: GAMEINFO.to_string(),
                text,
                read_only: false,
            },
        );
    }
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
    if rel_path == GAMEINFO {
        let steam_roots = discover_steam_roots();
        return save_gameinfo_text(
            data_dir,
            root,
            profile_id,
            text,
            &steam_roots,
            process_names,
        );
    }
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;

    let norm = normalize_deadlock_cfg_path(rel_path)?;
    if text.len() > MAX_IMPORTED_CFG_BYTES {
        return Err(ProfileError::Io("Cfg file exceeds maximum size.".into()));
    }

    let mut manifest = load_manifest(data_dir, profile_id)?;
    let existing_idx = manifest
        .cfg_files
        .iter()
        .position(|p| p.eq_ignore_ascii_case(&norm));
    if existing_idx.is_none() && manifest.cfg_files.len() >= MAX_CFG_FILES_PER_PROFILE {
        return Err(ProfileError::Io(format!(
            "A Deadlock profile supports up to {MAX_CFG_FILES_PER_PROFILE} user .cfg files."
        )));
    }
    let target_path = match existing_idx {
        Some(idx) => manifest.cfg_files[idx].clone(),
        None => norm,
    };

    let prof_dir = profile_dir(data_dir, profile_id)?;
    let cfg_root = prof_dir.join("cfg");
    create_dir_all_within(&prof_dir, &cfg_root).map_err(|err| ProfileError::Io(err.to_string()))?;
    let lib_dest = cfg_root.join(&target_path);
    if let Some(parent) = lib_dest.parent() {
        create_dir_all_within(&cfg_root, parent)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    write_atomic_within(&cfg_root, &lib_dest, text.as_bytes())
        .map_err(|err| ProfileError::Io(err.to_string()))?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let live_cfg = citadel_dir_validated(&root)?.join("cfg");
        create_dir_all_within(&root, &live_cfg).map_err(|err| ProfileError::Io(err.to_string()))?;
        let live_dest = live_cfg.join(&target_path);
        if let Some(parent) = live_dest.parent() {
            create_dir_all_within(&root, parent)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        write_atomic_within(&root, &live_dest, text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let mut applied = read_applied_cfgs(data_dir, &root);
        applied.retain(|(path, _)| *path != target_path);
        applied.insert((target_path.clone(), sha256_hex(text.as_bytes())));
        record_applied_cfgs(data_dir, &root, applied)?;
    }

    if existing_idx.is_none() {
        manifest.cfg_files.push(target_path);
        manifest.cfg_files.sort();
        save_manifest(data_dir, &manifest)?;
    }
    touch_profile_updated(data_dir, profile_id)?;

    read_deadlock_cfg_files_in(data_dir, &root, profile_id, &discover_steam_roots())
}

fn save_gameinfo_text<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    text: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<Vec<DeadlockCfgFile>, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;
    let mut side = Side::read(data_dir, profile_id)?;
    let game = Game::read(data_dir, &root, steam_roots)?;
    side.settle(&game)?;
    side.use_text(text, &game)?;
    change_gameinfo(data_dir, &root, &side, &game)?;
    read_deadlock_cfg_files_in(data_dir, &root, profile_id, steam_roots)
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
    refuse_if_busy(&root, process_names)?;

    let norm = normalize_deadlock_cfg_path(rel_path)?;
    let mut manifest = load_manifest(data_dir, profile_id)?;
    let Some(existing_idx) = manifest
        .cfg_files
        .iter()
        .position(|p| p.eq_ignore_ascii_case(&norm))
    else {
        return Err(ProfileError::Io("Cfg file not found in profile.".into()));
    };
    let stored_path = manifest.cfg_files.remove(existing_idx);

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        let live_file = live_cfg_dir(&root).join(&stored_path);
        if live_file.exists() {
            remove_file_force_within(&root, &live_file)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
    }

    save_manifest(data_dir, &manifest)?;
    touch_profile_updated(data_dir, profile_id)?;

    let cfg_root = profile_dir(data_dir, profile_id)?.join("cfg");
    let lib_file = cfg_root.join(&stored_path);
    if lib_file.exists() {
        let _ = remove_file_force_within(&cfg_root, &lib_file);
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
    refuse_if_game_running_among(GameId::Deadlock, process_names.clone())?;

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
    adopt_deadlock_steam_launch_options_in(
        &data_dir,
        profile_id,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn adopt_deadlock_steam_launch_options_in<I, S>(
    data_dir: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockSetLaunchResult, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    refuse_if_game_running_among(GameId::Deadlock, process_names)?;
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

pub fn set_deadlock_perf_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockPerfConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_perf_config_with(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

fn desired_perf_mod_pack(
    mods_cfg: &DeadlockPerfModsConfig,
    mod_id: &str,
) -> Option<DeadlockPerfModPack> {
    match mod_id {
        EXECS_PERF_SOUND_CAP_MOD_ID if mods_cfg.sound_update_cap => {
            Some(DeadlockPerfModPack::SoundUpdateCap)
        }
        EXECS_PERF_PARTICLES_MOD_ID
            if mods_cfg.particle_pruning != DeadlockParticlePruning::Off =>
        {
            Some(DeadlockPerfModPack::ParticlePruning(
                mods_cfg.particle_pruning,
            ))
        }
        EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID if mods_cfg.brighter_lighting => {
            Some(DeadlockPerfModPack::BrighterLighting)
        }
        EXECS_PERF_LOW_DETAIL_MAP_MOD_ID if mods_cfg.low_detail_map => {
            Some(DeadlockPerfModPack::LowDetailMap)
        }
        _ => None,
    }
}

fn reconcile_perf_mod_vpks(
    data_dir: &Path,
    root: &Path,
    manifest: &mut DeadlockManifest,
    mods_cfg: &DeadlockPerfModsConfig,
    force_rebuild: bool,
) -> Result<(), ProfileError> {
    const ALL_PERF_MOD_IDS: [&str; 4] = [
        EXECS_PERF_SOUND_CAP_MOD_ID,
        EXECS_PERF_PARTICLES_MOD_ID,
        EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID,
        EXECS_PERF_LOW_DETAIL_MAP_MOD_ID,
    ];
    let current_client = read_deadlock_client_version(root);

    for mod_id in ALL_PERF_MOD_IDS {
        let existing_idx = manifest.mods.iter().position(|m| m.id == mod_id);
        let Some(pack) = desired_perf_mod_pack(mods_cfg, mod_id) else {
            if let Some(idx) = existing_idx {
                manifest.mods.remove(idx);
            }
            continue;
        };

        let expected_source = DeadlockModSource::PerfMod {
            pack_id: pack.pack_id().to_string(),
        };
        let needs_build = match existing_idx {
            Some(idx) => {
                let rec = &manifest.mods[idx];
                force_rebuild
                    || rec.source != expected_source
                    || rec.version.as_deref() != Some(pack.version())
                    || (current_client.is_some() && rec.built_for_client != current_client)
            }
            None => true,
        };
        if !needs_build {
            continue;
        }

        let was_enabled = existing_idx.map(|i| manifest.mods[i].enabled);
        let next_enabled = match (was_enabled, force_rebuild) {
            (Some(prev), true) => prev,
            (Some(prev), false) => prev,
            (None, _) => true,
        };
        let enabled_count = manifest.mods.iter().filter(|m| m.enabled).count();
        if next_enabled && !was_enabled.unwrap_or(false) && enabled_count >= MAX_ADDON_SLOTS {
            return Err(ProfileError::Io(format!(
                "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addon slots per profile."
            )));
        }

        let vpk_bytes = build_perf_mod_vpk(root, pack)?;
        let info = inspect_vpk_bytes(&vpk_bytes)?;
        let sha = store_blob_and_index(data_dir, &vpk_bytes, &info.entry_paths)?;
        let record = DeadlockModRecord {
            id: pack.mod_id().to_string(),
            name: pack.title().to_string(),
            author: Some("execs".to_string()),
            version: Some(pack.version().to_string()),
            built_for_client: info.built_for_client.or_else(|| current_client.clone()),
            source: expected_source,
            enabled: next_enabled,
            blob_sha256: sha,
            bytes: vpk_bytes.len() as u64,
            files_count: info.entry_count,
            original_name: pack.file_name().to_string(),
            installed_at: now_millis() / 1000,
        };
        if let Some(idx) = existing_idx {
            manifest.mods[idx] = record;
        } else {
            manifest.mods.push(record);
        }
    }
    Ok(())
}

fn set_deadlock_perf_config_with<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockPerfConfig,
    steam_roots: &[PathBuf],
    sample_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: Fn() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, sample_processes())?;
    validate_perf_config(&config)?;
    let mut config = config;
    config.extra_convars = config
        .extra_convars
        .into_iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v))
        .collect();

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    let config = kept.merge(|m| &m.performance, &config, &previous_manifest)?;
    validate_perf_config(&config)?;
    reconcile_perf_mod_vpks(data_dir, &root, &mut manifest, &config.mods, false)?;
    manifest.performance = config;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &sample_processes,
        )?;
    } else {
        refuse_if_busy(&root, sample_processes())?;
    }
    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn set_deadlock_perf_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockPerfConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let procs: Vec<String> = process_names
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    set_deadlock_perf_config_with(data_dir, root, profile_id, config, steam_roots, || {
        procs.clone()
    })
}

pub fn rebuild_deadlock_perf_mods(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    rebuild_deadlock_perf_mods_with(
        &data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        live_process_names,
    )
}

fn rebuild_deadlock_perf_mods_with<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    sample_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: Fn() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, sample_processes())?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    let mods_cfg = manifest.performance.mods.clone();
    reconcile_perf_mod_vpks(data_dir, &root, &mut manifest, &mods_cfg, true)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &sample_processes,
        )?;
    } else {
        refuse_if_busy(&root, sample_processes())?;
    }
    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn rebuild_deadlock_perf_mods_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let procs: Vec<String> = process_names
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    rebuild_deadlock_perf_mods_with(data_dir, root, profile_id, steam_roots, || procs.clone())
}

pub fn clean_deadlock_video_dead_keys(
    root: &Path,
    profile_id: &str,
) -> Result<DeadlockVideoCleanupResult, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    clean_deadlock_video_dead_keys_in(
        &data_dir,
        root,
        profile_id,
        &discover_steam_roots(),
        live_process_names(),
    )
}

pub fn clean_deadlock_video_dead_keys_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockVideoCleanupResult, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names)?;

    let removed_keys = clean_video_dead_keys_in(data_dir, &root, steam_roots)?;
    let detail =
        load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?;
    Ok(DeadlockVideoCleanupResult {
        removed_keys,
        detail,
    })
}

pub fn import_deadlock_hitsound_audio(
    file_name: &str,
    bytes: &[u8],
) -> Result<DeadlockHitsoundAssetInfo, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    import_deadlock_hitsound_audio_in(&data_dir, file_name, bytes)
}

pub fn import_deadlock_hitsound_audio_in(
    data_dir: &Path,
    file_name: &str,
    bytes: &[u8],
) -> Result<DeadlockHitsoundAssetInfo, ProfileError> {
    ensure_store_dirs(data_dir)?;
    import_hitsound_audio_in(data_dir, file_name, bytes)
}

pub fn inspect_deadlock_hitsound_source(
    source: &DeadlockHitsoundSource,
) -> Result<Option<DeadlockHitsoundWaveform>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    inspect_deadlock_hitsound_source_in(&data_dir, source)
}

pub fn inspect_deadlock_hitsound_source_in(
    data_dir: &Path,
    source: &DeadlockHitsoundSource,
) -> Result<Option<DeadlockHitsoundWaveform>, ProfileError> {
    ensure_store_dirs(data_dir)?;
    inspect_hitsound_source_in(data_dir, source)
}

pub fn render_deadlock_hitsound_preview_wav(
    slot: &DeadlockHitsoundSlot,
) -> Result<Option<Vec<u8>>, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    render_deadlock_hitsound_preview_wav_in(&data_dir, slot)
}

pub fn render_deadlock_hitsound_preview_wav_in(
    data_dir: &Path,
    slot: &DeadlockHitsoundSlot,
) -> Result<Option<Vec<u8>>, ProfileError> {
    ensure_store_dirs(data_dir)?;
    render_hitsound_preview_wav_in(data_dir, slot)
}

pub fn set_deadlock_hitsounds_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockHitsoundConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_hitsounds_config_with(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn set_deadlock_hitsounds_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockHitsoundConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let procs: Vec<String> = process_names
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    set_deadlock_hitsounds_config_with(data_dir, root, profile_id, config, steam_roots, || {
        procs.clone()
    })
}

fn set_deadlock_hitsounds_config_with<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockHitsoundConfig,
    steam_roots: &[PathBuf],
    sample_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: Fn() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, sample_processes())?;
    validate_hitsound_config(&config)?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    let existing_idx = manifest
        .mods
        .iter()
        .position(|m| m.id == EXECS_DEADLOCK_HITSOUNDS_MOD_ID);
    let was_enabled = existing_idx
        .map(|idx| manifest.mods[idx].enabled)
        .unwrap_or(true);

    if let Some(vpk_bytes) = build_hitsound_pack_bytes_in(data_dir, &config)? {
        let enabled_count = manifest.mods.iter().filter(|m| m.enabled).count();
        if existing_idx.is_none() && was_enabled && enabled_count >= MAX_ADDON_SLOTS {
            return Err(ProfileError::Io(format!(
                "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addon slots per profile."
            )));
        }
        let info = inspect_vpk_bytes(&vpk_bytes)?;
        let sha = store_blob_and_index(data_dir, &vpk_bytes, &info.entry_paths)?;
        let record = DeadlockModRecord {
            id: EXECS_DEADLOCK_HITSOUNDS_MOD_ID.to_string(),
            name: EXECS_DEADLOCK_HITSOUNDS_TITLE.to_string(),
            author: Some("execs".to_string()),
            version: None,
            built_for_client: None,
            source: DeadlockModSource::HitsoundPack,
            enabled: was_enabled,
            blob_sha256: sha,
            bytes: vpk_bytes.len() as u64,
            files_count: info.entry_count,
            original_name: EXECS_DEADLOCK_HITSOUNDS_FILE_NAME.to_string(),
            installed_at: now_millis() / 1000,
        };
        if let Some(idx) = existing_idx {
            manifest.mods[idx] = record;
        } else {
            manifest.mods.insert(0, record);
        }
    } else if let Some(idx) = existing_idx {
        manifest.mods.remove(idx);
    }

    manifest.hitsounds = config;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &sample_processes,
        )?;
    } else {
        refuse_if_busy(&root, sample_processes())?;
    }
    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn set_deadlock_hpbars_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockHpBarConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_hpbars_config_with_checker(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn set_deadlock_hpbars_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockHpBarConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    set_deadlock_hpbars_config_with_checker(
        data_dir,
        root,
        profile_id,
        config,
        steam_roots,
        move || {
            process_names
                .clone()
                .into_iter()
                .map(|s| s.as_ref().to_string())
                .collect()
        },
    )
}

fn set_deadlock_hpbars_config_with_checker<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockHpBarConfig,
    steam_roots: &[PathBuf],
    mut current_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: FnMut() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, current_processes())?;
    let normalized = validate_and_normalize_hp_bars_config(&config)?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let normalized = kept.merge(|m| &m.hp_bars, &normalized, &previous_manifest)?;
    let mut manifest = previous_manifest.clone();
    let existing_idx = manifest
        .mods
        .iter()
        .position(|m| m.id == EXECS_DEADLOCK_HPBARS_MOD_ID);
    let was_enabled = existing_idx
        .map(|idx| manifest.mods[idx].enabled)
        .unwrap_or(true);

    if let Some(vpk_bytes) = build_hp_bars_pack_bytes_for_root(&root, &normalized)? {
        let enabled_count = manifest.mods.iter().filter(|m| m.enabled).count();
        if existing_idx.is_none() && was_enabled && enabled_count >= MAX_ADDON_SLOTS {
            return Err(ProfileError::Io(format!(
                "Deadlock supports at most {MAX_ADDON_SLOTS} enabled addon slots per profile."
            )));
        }
        let info = inspect_vpk_bytes(&vpk_bytes)?;
        let sha = store_blob_and_index(data_dir, &vpk_bytes, &info.entry_paths)?;
        let record = DeadlockModRecord {
            id: EXECS_DEADLOCK_HPBARS_MOD_ID.to_string(),
            name: EXECS_DEADLOCK_HPBARS_TITLE.to_string(),
            author: Some("execs".to_string()),
            version: Some(HP_BARS_PACK_VERSION.to_string()),
            built_for_client: info.built_for_client,
            source: DeadlockModSource::HpBarPack,
            enabled: was_enabled,
            blob_sha256: sha,
            bytes: vpk_bytes.len() as u64,
            files_count: info.entry_count,
            original_name: EXECS_DEADLOCK_HPBARS_FILE_NAME.to_string(),
            installed_at: now_millis() / 1000,
        };
        if let Some(idx) = existing_idx {
            manifest.mods[idx] = record;
        } else {
            manifest.mods.insert(0, record);
        }
    } else if let Some(idx) = existing_idx {
        manifest.mods.remove(idx);
    }

    manifest.hp_bars = normalized;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &mut current_processes,
        )?;
    } else {
        refuse_if_busy(&root, current_processes())?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn set_deadlock_crosshair_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockCrosshairConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_crosshair_config_with_checker(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn set_deadlock_crosshair_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockCrosshairConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    set_deadlock_crosshair_config_with_checker(
        data_dir,
        root,
        profile_id,
        config,
        steam_roots,
        move || {
            process_names
                .clone()
                .into_iter()
                .map(|s| s.as_ref().to_string())
                .collect()
        },
    )
}

fn set_deadlock_crosshair_config_with_checker<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockCrosshairConfig,
    steam_roots: &[PathBuf],
    mut current_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: FnMut() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, current_processes())?;
    let normalized = validate_and_normalize_crosshair_config(&config)?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    manifest.crosshair = kept.merge(|m| &m.crosshair, &normalized, &previous_manifest)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &mut current_processes,
        )?;
    } else {
        refuse_if_busy(&root, current_processes())?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn set_deadlock_gameplay_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockGameplayConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_gameplay_config_with_checker(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn set_deadlock_gameplay_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockGameplayConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    set_deadlock_gameplay_config_with_checker(
        data_dir,
        root,
        profile_id,
        config,
        steam_roots,
        move || {
            process_names
                .clone()
                .into_iter()
                .map(|s| s.as_ref().to_string())
                .collect()
        },
    )
}

fn set_deadlock_gameplay_config_with_checker<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockGameplayConfig,
    steam_roots: &[PathBuf],
    mut current_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: FnMut() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, current_processes())?;
    let normalized = validate_and_normalize_gameplay_config(&config)?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    manifest.gameplay = kept.merge(|m| &m.gameplay, &normalized, &previous_manifest)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &mut current_processes,
        )?;
    } else {
        refuse_if_busy(&root, current_processes())?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn set_deadlock_binds_config(
    root: &Path,
    profile_id: &str,
    config: DeadlockBindsConfig,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    set_deadlock_binds_config_with_checker(
        &data_dir,
        root,
        profile_id,
        config,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn set_deadlock_binds_config_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockBindsConfig,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    set_deadlock_binds_config_with_checker(
        data_dir,
        root,
        profile_id,
        config,
        steam_roots,
        move || {
            process_names
                .clone()
                .into_iter()
                .map(|s| s.as_ref().to_string())
                .collect()
        },
    )
}

fn set_deadlock_binds_config_with_checker<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    config: DeadlockBindsConfig,
    steam_roots: &[PathBuf],
    mut current_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: FnMut() -> Vec<String>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, current_processes())?;
    let normalized = validate_and_normalize_binds_config(&config)?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut manifest = previous_manifest.clone();
    manifest.binds = kept.merge(|m| &m.binds, &normalized, &previous_manifest)?;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &mut current_processes,
        )?;
    } else {
        refuse_if_busy(&root, current_processes())?;
    }

    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

pub fn inspect_deadlock_config_import_for_profile(
    root: &Path,
    profile_id: &str,
    file_name: &str,
    text: &str,
) -> Result<DeadlockConfigImportReview, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    inspect_deadlock_config_import_for_profile_in(&data_dir, root, profile_id, file_name, text)
}

pub fn inspect_deadlock_config_import_for_profile_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    file_name: &str,
    text: &str,
) -> Result<DeadlockConfigImportReview, ProfileError> {
    let root = normalize_root(root)?;
    let manifest = load_manifest(data_dir, profile_id)?;
    let live_gi = read_live_gameinfo(&root).ok();
    let stock_gi = live_gi
        .as_deref()
        .and_then(parse_pgi_version)
        .and_then(|pgi| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), &pgi))
        .or_else(|| {
            live_gi.filter(|gi| {
                !super::gameinfo::has_execs_perf_marker(gi)
                    && !super::gameinfo::is_custom_gameinfo(gi)
            })
        });
    inspect_deadlock_config_import(file_name, text, stock_gi.as_deref(), &manifest.performance)
}

fn is_deadlock_pack_member(rel: &str) -> bool {
    if is_deadlock_vpk_member(rel) {
        return true;
    }
    let leaf = rel
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        leaf.as_str(),
        "gameinfo.gi" | "video.txt" | "autoexec.cfg" | "mods.txt"
    )
}

/// Inspect a community pack `.zip` (such as a CompLock archive containing
/// `gameinfo.gi`, `mods.txt`, and `pakNN_dir.vpk` addons). Extracts safe
/// config overrides into a review and stages all `.vpk` files so they can be
/// installed as normal profile mods alongside existing mods.
pub fn inspect_deadlock_pack_archive(
    root: &Path,
    profile_id: &str,
    archive_path: &Path,
    file_name: &str,
) -> Result<DeadlockStagedPackImport, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    inspect_deadlock_pack_archive_in(&data_dir, root, profile_id, archive_path, file_name)
}

pub fn inspect_deadlock_pack_archive_in(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    archive_path: &Path,
    file_name: &str,
) -> Result<DeadlockStagedPackImport, ProfileError> {
    let root = normalize_root(root)?;
    let meta =
        fs::symlink_metadata(archive_path).map_err(|err| ProfileError::Io(err.to_string()))?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return Err(ProfileError::Io(format!(
            "Refusing a linked or non-regular pack archive: {}",
            archive_path.display()
        )));
    }
    if meta.len() > DEADLOCK_MAX_MOD_BYTES {
        return Err(ProfileError::Io(oversized_mod_message_for(
            GameId::Deadlock,
            Some(meta.len()),
        )));
    }

    let manifest = load_manifest(data_dir, profile_id)?;
    let live_gi = read_live_gameinfo(&root).ok();
    let stock_gi = live_gi
        .as_deref()
        .and_then(parse_pgi_version)
        .and_then(|pgi| load_stock_snapshot(&deadlock_gameinfo_stock_dir(data_dir), &pgi))
        .or_else(|| {
            live_gi.filter(|gi| {
                !super::gameinfo::has_execs_perf_marker(gi)
                    && !super::gameinfo::is_custom_gameinfo(gi)
            })
        });

    let staging_root = deadlock_staging_dir(data_dir);
    fs::create_dir_all(&staging_root).map_err(|err| ProfileError::Io(err.to_string()))?;
    crate::disk_space::ensure_space(&staging_root, meta.len())?;
    let stage_dir = Arc::new(
        tempfile::Builder::new()
            .prefix("stage-")
            .tempdir_in(&staging_root)
            .map_err(|err| ProfileError::Io(err.to_string()))?,
    );
    let limits = ArchiveLimits::new(
        20_000,
        DEADLOCK_MAX_MOD_BYTES,
        DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES,
    );
    let extracted = extract_archive_file_filtered(
        archive_path,
        limits,
        false,
        stage_dir.path(),
        &is_deadlock_pack_member,
    )?;

    let mut mods_txt_titles: BTreeMap<String, String> = BTreeMap::new();
    let mut config_files: Vec<(String, PathBuf)> = Vec::new();
    let mut vpks: Vec<(String, PathBuf)> = Vec::new();

    for (rel, path) in extracted {
        let leaf = rel
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if is_deadlock_vpk_member(&rel) {
            let norm = normalize_archive_vpk_path(&rel).ok_or_else(|| {
                ProfileError::Io("Archive contains an invalid .vpk member path.".into())
            })?;
            vpks.push((norm, path));
        } else if leaf == "mods.txt" {
            if let Ok(text) = read_small_text_bounded(&path, MAX_IMPORTED_CFG_BYTES) {
                for (pak, title) in parse_mods_txt_titles(&text) {
                    mods_txt_titles.insert(pak.to_ascii_lowercase(), title);
                }
            }
        } else if matches!(leaf.as_str(), "gameinfo.gi" | "video.txt" | "autoexec.cfg") {
            config_files.push((leaf, path));
        }
    }

    if vpks.is_empty() && config_files.is_empty() {
        return Err(ProfileError::Io(
            "No Deadlock config files or .vpk mods were found inside that archive.".into(),
        ));
    }

    // Order config files deterministically: gameinfo.gi, video.txt, autoexec.cfg.
    config_files.sort_by_key(|(leaf, _)| match leaf.as_str() {
        "gameinfo.gi" => 0,
        "video.txt" => 1,
        _ => 2,
    });

    let mut review = DeadlockConfigImportReview {
        file_name: file_name.to_string(),
        file_kind: "pack".to_string(),
        matched_settings: Vec::new(),
        overrides_patch: DeadlockPerfOverrides::default(),
        extra_convars: BTreeMap::new(),
        pgi_section_warnings: Vec::new(),
        blocked_convars: Vec::new(),
        ignored_keys: Vec::new(),
        skipped_hardware_keys: Vec::new(),
        skipped_line_count: 0,
        pack_staging_id: None,
        pack_vpks: Vec::new(),
    };
    for (leaf, path) in config_files {
        let text = read_small_text_bounded(&path, MAX_GAMEINFO_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let part = inspect_deadlock_config_import(
            &leaf,
            &text,
            stock_gi.as_deref(),
            &manifest.performance,
        )?;
        merge_import_review_into(&mut review, part);
    }

    vpks.sort_by(|a, b| a.0.cmp(&b.0));
    let total_vpks = vpks.len();
    let mut staged_vpks = Vec::with_capacity(total_vpks);
    for (archive_path_str, extracted_path) in vpks {
        let vpk_len = fs::metadata(&extracted_path)
            .map_err(|err| ProfileError::Io(err.to_string()))?
            .len();
        let info = inspect_vpk_file(&extracted_path)?;
        let leaf_lower = archive_path_str
            .rsplit('/')
            .next()
            .unwrap_or(&archive_path_str)
            .to_ascii_lowercase();
        let mods_txt_title = mods_txt_titles.get(&leaf_lower).map(String::as_str);
        let non_generic_info_title = info
            .title
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty() && !is_generic_pak_stem(strip_vpk_suffix(t)));
        let title = if let Some(explicit) = non_generic_info_title.or(mods_txt_title) {
            explicit.to_string()
        } else {
            derive_deadlock_mod_title(None, &archive_path_str, file_name, None, None, total_vpks)
        };
        let entry = DeadlockArchiveVpkEntry {
            archive_path: archive_path_str,
            title,
            bytes: vpk_len,
            files_count: info.entry_count,
            built_for_client: info.built_for_client.clone(),
        };
        review.pack_vpks.push(entry.clone());
        staged_vpks.push(DeadlockStagedVpk {
            entry,
            payload: DeadlockStagedSource::File {
                path: extracted_path,
                _keep_alive: Some(Arc::clone(&stage_dir)),
            },
            info,
        });
    }

    Ok(DeadlockStagedPackImport {
        review,
        staged_vpks,
    })
}

pub fn apply_deadlock_config_import(
    root: &Path,
    profile_id: &str,
    overrides_patch: DeadlockPerfOverrides,
    extra_convars: BTreeMap<String, String>,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    apply_deadlock_config_import_with(
        &data_dir,
        root,
        profile_id,
        overrides_patch,
        extra_convars,
        None,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn apply_deadlock_config_import_with_staged_vpks(
    root: &Path,
    profile_id: &str,
    overrides_patch: DeadlockPerfOverrides,
    extra_convars: BTreeMap<String, String>,
    staged_vpks: Option<(&[DeadlockStagedVpk], &[String], DeadlockModSource)>,
) -> Result<DeadlockProfileDetail, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    apply_deadlock_config_import_with(
        &data_dir,
        root,
        profile_id,
        overrides_patch,
        extra_convars,
        staged_vpks,
        &discover_steam_roots(),
        live_process_names,
    )
}

pub fn apply_deadlock_config_import_in<I, S>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    overrides_patch: DeadlockPerfOverrides,
    extra_convars: BTreeMap<String, String>,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let procs: Vec<String> = process_names
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    apply_deadlock_config_import_with(
        data_dir,
        root,
        profile_id,
        overrides_patch,
        extra_convars,
        None,
        steam_roots,
        || procs.clone(),
    )
}

#[allow(clippy::too_many_arguments)]
fn apply_deadlock_config_import_with<F>(
    data_dir: &Path,
    root: &Path,
    profile_id: &str,
    overrides_patch: DeadlockPerfOverrides,
    extra_convars: BTreeMap<String, String>,
    staged_vpks: Option<(&[DeadlockStagedVpk], &[String], DeadlockModSource)>,
    steam_roots: &[PathBuf],
    sample_processes: F,
) -> Result<DeadlockProfileDetail, ProfileError>
where
    F: Fn() -> Vec<String>,
{
    let root = normalize_root(root)?;
    ensure_store_dirs(data_dir)?;
    refuse_if_busy(&root, sample_processes())?;

    let (previous_manifest, kept) =
        load_manifest_for_edit(data_dir, &root, steam_roots, profile_id)?;
    let mut merged = merge_perf_import(
        &previous_manifest.performance,
        &overrides_patch,
        &extra_convars,
    )?;
    validate_perf_config(&merged)?;
    merged.extra_convars = merged
        .extra_convars
        .into_iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v))
        .collect();

    let mut manifest = previous_manifest.clone();

    // Validate selected staged pack VPKs before copying or modifying any files.
    let selected_pack = match staged_vpks {
        Some((staged, selected_paths, source)) if !selected_paths.is_empty() => {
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
            let selected_bytes: u64 = selected
                .iter()
                .fold(0u64, |acc, item| acc.saturating_add(item.entry.bytes));
            Some((selected, source, selected_bytes))
        }
        _ => None,
    };

    reconcile_perf_mod_vpks(data_dir, &root, &mut manifest, &merged.mods, false)?;

    if let Some((selected, source, selected_bytes)) = selected_pack {
        let current_enabled = manifest.mods.iter().filter(|m| m.enabled).count();
        if current_enabled + selected.len() > MAX_ADDON_SLOTS {
            return Err(ProfileError::Io(format!(
                "Installing {} mod(s) would exceed Deadlock's {MAX_ADDON_SLOTS}-addon limit.",
                selected.len()
            )));
        }
        if selected_bytes > 0 {
            crate::disk_space::ensure_space(&deadlock_blobs_dir(data_dir), selected_bytes)?;
        }
        let installed_at = now_millis() / 1000;
        for item in selected {
            let sha = match &item.payload {
                DeadlockStagedSource::Bytes(vpk_bytes) => {
                    store_blob_and_index(data_dir, vpk_bytes, &item.info.entry_paths)?
                }
                DeadlockStagedSource::File { path, .. } => {
                    store_blob_file_and_index(data_dir, path, &item.info.entry_paths)?
                }
            };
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
    }

    manifest.performance = merged;

    let index = load_index(data_dir)?;
    if index.active_profile_id.as_deref() == Some(profile_id) {
        project_live_deadlock_with(
            data_dir,
            &root,
            Some(&previous_manifest),
            &manifest,
            steam_roots,
            &sample_processes,
        )?;
    } else {
        refuse_if_busy(&root, sample_processes())?;
    }
    save_manifest(data_dir, &manifest)?;
    change_is_saved(data_dir, &root, profile_id)?;
    prune_unused_blobs(data_dir, &index);

    Ok(DeadlockProfileDetail {
        kept_mods: kept.mods,
        kept_edits: kept.edits,
        ..load_deadlock_profile_detail_with_steam_in(data_dir, &root, profile_id, steam_roots)?
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockSetupImportResult {
    pub library: DeadlockLibrary,
    pub detail: DeadlockProfileDetail,
    pub imported_mods: usize,
    pub downloaded_mods: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped_mods: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub applied_sections: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DeadlockSetupImportCommit {
    pub target: DeadlockSetupImportTarget,
    pub mods: Vec<(StagedImportModPayload, bool)>,
    pub downloaded_mods: usize,
    pub skipped_mods: Vec<String>,
    pub crosshair: Option<DeadlockCrosshairConfig>,
    pub perf_patch: Option<(DeadlockPerfOverrides, BTreeMap<String, String>)>,
    pub gameplay: Option<DeadlockGameplayConfig>,
    pub binds: Option<DeadlockBindsConfig>,
    pub cfg_files: Vec<DeadlockImportCfgEntry>,
}

fn merge_gameplay_configs(
    base: &DeadlockGameplayConfig,
    incoming: &DeadlockGameplayConfig,
) -> DeadlockGameplayConfig {
    DeadlockGameplayConfig {
        mouse_sensitivity: incoming.mouse_sensitivity.or(base.mouse_sensitivity),
        mouse_sensitivity_y_scale: incoming
            .mouse_sensitivity_y_scale
            .or(base.mouse_sensitivity_y_scale),
        mouse_zoom_sensitivity_ratio: incoming
            .mouse_zoom_sensitivity_ratio
            .or(base.mouse_zoom_sensitivity_ratio),
        invert_y: incoming.invert_y.or(base.invert_y),
        camera_fov: incoming.camera_fov.or(base.camera_fov),
        reduce_camera_shake: incoming.reduce_camera_shake.or(base.reduce_camera_shake),
        light_sensitivity_mode: incoming
            .light_sensitivity_mode
            .or(base.light_sensitivity_mode),
        zoom_is_toggle: incoming.zoom_is_toggle.or(base.zoom_is_toggle),
        crouch_is_toggle: incoming.crouch_is_toggle.or(base.crouch_is_toggle),
        cancel_with_ability_key: incoming
            .cancel_with_ability_key
            .or(base.cancel_with_ability_key),
        auto_fire: incoming.auto_fire.or(base.auto_fire),
        auto_mantle_forward: incoming.auto_mantle_forward.or(base.auto_mantle_forward),
        auto_mantle_backward: incoming.auto_mantle_backward.or(base.auto_mantle_backward),
        auto_mantle_in_air: incoming.auto_mantle_in_air.or(base.auto_mantle_in_air),
        alt_cast_hold_ms: incoming.alt_cast_hold_ms.or(base.alt_cast_hold_ms),
        alt_cast_double_tap_ms: incoming
            .alt_cast_double_tap_ms
            .or(base.alt_cast_double_tap_ms),
        damage_text_mode: incoming.damage_text_mode.or(base.damage_text_mode),
        hero_name_mode: incoming.hero_name_mode.or(base.hero_name_mode),
        show_health_value: incoming.show_health_value.or(base.show_health_value),
        show_ally_health_value: incoming
            .show_ally_health_value
            .or(base.show_ally_health_value),
        show_unit_distance: incoming.show_unit_distance.or(base.show_unit_distance),
        speedometer_enabled: incoming.speedometer_enabled.or(base.speedometer_enabled),
        quickbuy_enabled: incoming.quickbuy_enabled.or(base.quickbuy_enabled),
        quickbuy_auto_buy: incoming.quickbuy_auto_buy.or(base.quickbuy_auto_buy),
        auto_queue_build: incoming.auto_queue_build.or(base.auto_queue_build),
        shop_focus_search: incoming.shop_focus_search.or(base.shop_focus_search),
        telemetry_fps_show: incoming.telemetry_fps_show.or(base.telemetry_fps_show),
        telemetry_ping_show: incoming.telemetry_ping_show.or(base.telemetry_ping_show),
        telemetry_net_show: incoming.telemetry_net_show.or(base.telemetry_net_show),
        telemetry_net_detailed: incoming
            .telemetry_net_detailed
            .or(base.telemetry_net_detailed),
        clamp_hud_ultrawide: incoming.clamp_hud_ultrawide.or(base.clamp_hud_ultrawide),
        streaming_mode: incoming.streaming_mode.or(base.streaming_mode),
        mute_unfocused: incoming.mute_unfocused.or(base.mute_unfocused),
        console_enabled: incoming.console_enabled.or(base.console_enabled),
    }
}

fn merge_binds_configs(
    base: &DeadlockBindsConfig,
    incoming: &DeadlockBindsConfig,
) -> DeadlockBindsConfig {
    let mut actions = base.actions.clone();
    for (k, v) in &incoming.actions {
        actions.insert(k.clone(), v.clone());
    }
    let mut console_binds = base.console_binds.clone();
    for (k, v) in &incoming.console_binds {
        console_binds.insert(k.clone(), v.clone());
    }
    DeadlockBindsConfig {
        actions,
        ability_quick_cast_1: incoming.ability_quick_cast_1.or(base.ability_quick_cast_1),
        ability_quick_cast_2: incoming.ability_quick_cast_2.or(base.ability_quick_cast_2),
        ability_quick_cast_3: incoming.ability_quick_cast_3.or(base.ability_quick_cast_3),
        ability_quick_cast_4: incoming.ability_quick_cast_4.or(base.ability_quick_cast_4),
        item_quick_cast: incoming.item_quick_cast.or(base.item_quick_cast),
        alt_cast_mode: incoming.alt_cast_mode.or(base.alt_cast_mode),
        console_binds,
    }
}

pub fn apply_deadlock_setup_import(
    root: &Path,
    commit: DeadlockSetupImportCommit,
) -> Result<DeadlockSetupImportResult, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    apply_deadlock_setup_import_in(
        &data_dir,
        root,
        commit,
        &discover_steam_roots(),
        LiveProcessNames,
    )
}

pub fn apply_deadlock_setup_import_in<I, S>(
    data_dir: &Path,
    root: &Path,
    commit: DeadlockSetupImportCommit,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<DeadlockSetupImportResult, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    refuse_if_busy(&root, process_names.clone())?;
    ensure_store_dirs(data_dir)?;

    let mut just_kept = JustKept::default();
    match &commit.target {
        DeadlockSetupImportTarget::CreateNew { name, activate } => {
            validate_profile_name(name)?;
            if *activate {
                let incoming_cfgs: Vec<String> =
                    commit.cfg_files.iter().map(|f| f.path.clone()).collect();
                let kept = keep_unknown_live_files(data_dir, &root, steam_roots, &incoming_cfgs)?;
                (just_kept.kept, just_kept.edits) = (kept.mods, kept.edits);
            }
        }
        DeadlockSetupImportTarget::ActiveProfile => {
            if let Some(id) = load_index(data_dir)?.active_profile_id {
                let before = listed_mod_ids(data_dir, &id)?;
                let (current, kept) = load_manifest_for_edit(data_dir, &root, steam_roots, &id)?;
                just_kept = JustKept::new(&current, &before, kept);
            }
        }
    }

    let mut index = load_index(data_dir)?;
    index.version = SCHEMA_VERSION;
    index.deadlock_root = root.to_string_lossy().to_string();
    let index_before = index.clone();

    let (is_new, activate_target, profile_id, previous_active, mut manifest) = match commit.target {
        DeadlockSetupImportTarget::CreateNew { name, activate } => {
            let profile_name = validate_profile_name(&name)?;
            let live_gi = read_live_gameinfo(&root)?;
            let pgi = parse_pgi_version(&live_gi);
            let id = Uuid::new_v4().to_string();
            let prev = if activate {
                index
                    .active_profile_id
                    .as_deref()
                    .and_then(|aid| load_manifest(data_dir, aid).ok())
            } else {
                None
            };
            let fresh = DeadlockManifest::new(&id, &profile_name, pgi);
            let ts = now_millis();
            index.profiles.push(DeadlockProfileMeta {
                id: id.clone(),
                name: profile_name,
                created_at: ts,
                updated_at: ts,
            });
            (true, activate, id, prev, fresh)
        }
        DeadlockSetupImportTarget::ActiveProfile => {
            let active_id = index.active_profile_id.clone().ok_or_else(|| {
                ProfileError::Io("Save or create a Deadlock profile first.".into())
            })?;
            let current = load_manifest(data_dir, &active_id)?;
            (false, true, active_id, Some(current.clone()), current)
        }
    };

    let mut applied_sections = Vec::new();

    // Validate total enabled mod count and disk space before copying blobs.
    let incoming_enabled_vpks: usize = commit
        .mods
        .iter()
        .filter(|(_, enabled)| *enabled)
        .map(|(m, _)| m.vpks.len())
        .sum();
    let existing_enabled = manifest.mods.iter().filter(|m| m.enabled).count();
    if existing_enabled + incoming_enabled_vpks > MAX_ADDON_SLOTS
        && enabled_after_import(&manifest, &commit.mods)? > MAX_ADDON_SLOTS
    {
        return Err(ProfileError::Io(format!(
            "Importing these mods would exceed Deadlock's {MAX_ADDON_SLOTS}-addon limit."
        )));
    }
    let total_vpk_bytes: u64 = commit
        .mods
        .iter()
        .flat_map(|(m, _)| m.vpks.iter())
        .fold(0u64, |acc, v| acc.saturating_add(v.entry.bytes));
    if total_vpk_bytes > 0 {
        crate::disk_space::ensure_space(&deadlock_blobs_dir(data_dir), total_vpk_bytes)?;
    }

    // Install staged mods into blobs while preserving order and enabled state.
    let installed_at = now_millis() / 1000;
    let mut imported_mods = 0usize;
    for (payload, enabled) in &commit.mods {
        for item in &payload.vpks {
            let sha = match &item.payload {
                DeadlockStagedSource::Bytes(bytes) => {
                    store_blob_and_index(data_dir, bytes, &item.info.entry_paths)?
                }
                DeadlockStagedSource::File { path, .. } => {
                    store_blob_file_and_index(data_dir, path, &item.info.entry_paths)?
                }
            };
            let existing = manifest.mods.iter_mut().find(|m| m.blob_sha256 == sha);
            if let Some(existing) = existing.filter(|m| !just_kept.ids.contains(&m.id)) {
                existing.enabled = *enabled;
                continue;
            }
            let title = if payload.vpks.len() == 1 && !payload.display_name.trim().is_empty() {
                payload.display_name.clone()
            } else {
                item.entry.title.clone()
            };
            let original_name = Path::new(&item.entry.archive_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("mod.vpk")
                .to_string();
            let author = item.info.author.clone().or_else(|| payload.author.clone());
            let record = DeadlockModRecord {
                id: Uuid::new_v4().to_string(),
                name: title,
                author,
                version: item.info.version.clone(),
                built_for_client: item.info.built_for_client.clone(),
                source: payload.source.clone(),
                enabled: *enabled,
                blob_sha256: sha,
                bytes: item.entry.bytes,
                files_count: item.entry.files_count,
                original_name,
                installed_at,
            };
            just_kept.add(&mut manifest.mods, record);
            imported_mods += 1;
        }
    }
    if imported_mods > 0 {
        applied_sections.push(format!("Mods ({imported_mods})"));
    }

    if let Some(ch) = commit.crosshair {
        let validated = validate_and_normalize_crosshair_config(&ch)?;
        manifest.crosshair = validated;
        applied_sections.push("Crosshair".to_string());
    }

    if let Some((overrides_patch, extra_convars)) = commit.perf_patch {
        let mut merged =
            merge_perf_import(&manifest.performance, &overrides_patch, &extra_convars)?;
        validate_perf_config(&merged)?;
        merged.extra_convars = merged
            .extra_convars
            .into_iter()
            .map(|(k, v)| (k.to_ascii_lowercase(), v))
            .collect();
        manifest.performance = merged;
        applied_sections.push("Performance".to_string());
    }

    if let Some(gp) = commit.gameplay {
        let merged = merge_gameplay_configs(&manifest.gameplay, &gp);
        manifest.gameplay = validate_and_normalize_gameplay_config(&merged)?;
        applied_sections.push("Gameplay".to_string());
    }

    if let Some(binds) = commit.binds {
        let merged = merge_binds_configs(&manifest.binds, &binds);
        manifest.binds = validate_and_normalize_binds_config(&merged)?;
        applied_sections.push("Binds".to_string());
    }

    // Validate `.cfg` entries before writing anything.
    let mut validated_cfgs = Vec::new();
    for entry in &commit.cfg_files {
        let norm = normalize_deadlock_cfg_path(&entry.path)?;
        if entry.text.len() > MAX_IMPORTED_CFG_BYTES {
            return Err(ProfileError::Io(format!(
                "Config file '{norm}' exceeds the maximum allowed size."
            )));
        }
        validated_cfgs.push((norm, entry.text.as_bytes()));
    }
    let existing_cfg_count = manifest.cfg_files.len();
    if existing_cfg_count + validated_cfgs.len() > MAX_CFG_FILES_PER_PROFILE {
        return Err(ProfileError::Io(format!(
            "Importing these config files would exceed the {MAX_CFG_FILES_PER_PROFILE}-file limit."
        )));
    }

    let prof_dir = profile_dir(data_dir, &profile_id)?;
    let mut undo = None;
    let mut replaced_cfgs: Vec<(PathBuf, Option<Vec<u8>>)> = Vec::new();
    let commit_res: Result<(), ProfileError> = (|| {
        if !validated_cfgs.is_empty() {
            let cfg_root = prof_dir.join("cfg");
            fs::create_dir_all(&cfg_root).map_err(|err| ProfileError::Io(err.to_string()))?;
            for (rel, bytes) in &validated_cfgs {
                let dst = cfg_root.join(rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent).map_err(|err| ProfileError::Io(err.to_string()))?;
                }
                let previous = match fs::read(&dst) {
                    Ok(previous) => Some(previous),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
                    Err(err) => return Err(ProfileError::Io(err.to_string())),
                };
                replaced_cfgs.push((dst.clone(), previous));
                write_atomic_within(&cfg_root, &dst, bytes)
                    .map_err(|err| ProfileError::Io(err.to_string()))?;
                if !manifest
                    .cfg_files
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(rel))
                {
                    manifest.cfg_files.push(rel.clone());
                }
            }
            manifest.cfg_files.sort();
            applied_sections.push(format!("Config files ({})", validated_cfgs.len()));
        }

        save_manifest(data_dir, &manifest)?;
        if activate_target {
            save_index(data_dir, &index)?;
            undo = Some(change_live_deadlock(
                data_dir,
                &root,
                previous_active.as_ref(),
                &manifest,
                steam_roots,
                || process_names.clone(),
            )?);
            index.active_profile_id = Some(profile_id.clone());
        }
        if !is_new {
            if let Some(meta) = index.profiles.iter_mut().find(|p| p.id == profile_id) {
                meta.updated_at = now_millis();
            }
        }
        save_index(data_dir, &index)?;
        if activate_target {
            let _ = change_is_done(data_dir, &root);
        }
        Ok(())
    })();

    if let Err(err) = commit_res {
        if !is_new {
            let cfg_root = prof_dir.join("cfg");
            for (path, previous) in replaced_cfgs.iter().rev() {
                let _ = match previous {
                    Some(bytes) => write_atomic_within(&cfg_root, path, bytes),
                    None => remove_file_force_within(&cfg_root, path),
                };
            }
            if let Some(prev_manifest) = previous_active.as_ref() {
                let _ = save_manifest(data_dir, prev_manifest);
            }
        }
        let err = match undo {
            Some(undo) => undo_live_change(&undo, err, process_names),
            None => err,
        };
        if is_new {
            let _ = save_index(data_dir, &index_before);
        }
        if is_new && prof_dir.exists() {
            let _ = remove_tree_within(&deadlock_profiles_dir(data_dir), &prof_dir);
        }
        return Err(err);
    }

    prune_unused_blobs(data_dir, &index);
    let library = DeadlockLibrary {
        kept_mods: just_kept.kept,
        kept_edits: just_kept.edits,
        ..load_deadlock_library_in(data_dir, &root)?
    };
    let detail =
        load_deadlock_profile_detail_with_steam_in(data_dir, &root, &profile_id, steam_roots)?;
    Ok(DeadlockSetupImportResult {
        library,
        detail,
        imported_mods,
        downloaded_mods: commit.downloaded_mods,
        skipped_mods: commit.skipped_mods,
        applied_sections,
    })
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

        let lib =
            capture_deadlock_profile_in(&data_dir, &root, &[], "CompLock", Vec::<String>::new())
                .unwrap();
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
        let files: Vec<(&str, bool)> = detail
            .cfg_files
            .iter()
            .map(|file| (file.path.as_str(), file.read_only))
            .collect();
        assert_eq!(
            files,
            [
                ("gameinfo.gi", false),
                ("autoexec.cfg", false),
                ("citadel_server.cfg", true),
            ]
        );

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
    fn refuses_writes_while_deadlock_is_running_and_follows_a_new_pgi_version() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI_1", true);
        let gameinfo = live_gameinfo_path(&root);
        let mine = fs::read_to_string(&gameinfo).unwrap();
        fs::write(&gameinfo, mine.replacen('{', "{\n\t\"mine\" \"1\"", 1)).unwrap();
        let lib =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Custom", Vec::<String>::new())
                .unwrap();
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

        // The game keeps its new file, and the profile's own waits for Repair.
        switch_deadlock_profile_in(&data_dir, &root, &custom_id, Vec::<String>::new()).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("game/citadel/gameinfo.gi")).unwrap(),
            new_live
        );
        let detail =
            load_deadlock_profile_detail_with_steam_in(&data_dir, &root, &custom_id, &[]).unwrap();
        assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Updated);

        reset_deadlock_profile_gameinfo_to_stock_in(
            &data_dir,
            &root,
            &custom_id,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();

        fs::remove_dir_all(dir).unwrap();
    }

    fn set_deadlock_mod_enabled_in(
        data_dir: &Path,
        root: &Path,
        profile_id: &str,
        mod_id: &str,
        enabled: bool,
        names: Vec<String>,
    ) -> Result<DeadlockProfileDetail, ProfileError> {
        let id = mod_id.to_string();
        let switch = [DeadlockModSwitch { id, enabled }];
        set_deadlock_mods_in(data_dir, root, profile_id, &switch, None, names)
    }

    fn reorder_deadlock_mods_in(
        data_dir: &Path,
        root: &Path,
        profile_id: &str,
        order: &[String],
        names: Vec<String>,
    ) -> Result<DeadlockProfileDetail, ProfileError> {
        set_deadlock_mods_in(data_dir, root, profile_id, &[], Some(order), names)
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
        assert_eq!(cfgs.len(), 3);
        assert_eq!(cfgs[1].path, "autoexec.cfg");
        assert!(!cfgs[1].read_only);
        assert_eq!(cfgs[2].path, "citadel_server.cfg");
        assert!(cfgs[2].read_only);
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
    fn derives_mod_title_from_names_outside_ascii() {
        for title in ["模组包", "名前", "Café é"] {
            assert_eq!(
                derive_deadlock_mod_title(Some(title), "pak01_dir.vpk", "mod.zip", None, None, 1),
                title
            );
        }
        for (archive, title) in [
            ("мод.7z", "мод"),
            ("模组.7Z", "模组"),
            ("模组包", "模组包"),
            ("名前.zip", "名前"),
        ] {
            assert_eq!(
                derive_deadlock_mod_title(None, "pak01_dir.vpk", archive, None, None, 1),
                title
            );
        }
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

    #[test]
    fn performance_config_coexists_with_addons_reverts_cleanly_and_blocks_while_running() {
        use super::super::kv::scan_kv;
        use super::super::perf::DeadlockPerfPreset;

        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = dir.join("Deadlock");
        let citadel = root.join("game/citadel");
        fs::create_dir_all(citadel.join("addons")).unwrap();
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nProductName=citadel\nClientVersion=6895\n",
        )
        .unwrap();
        let stock_gi = concat!(
            "\"GameInfo\"\r\n",
            "{\r\n",
            "\tgame\t\"citadel\"\r\n",
            "\tPGIVersion \"PGI_PERF\"\r\n",
            "\tFileSystem\r\n",
            "\t{\r\n",
            "\t\tSearchPaths\r\n",
            "\t\t{\r\n",
            "\t\t\tGame\t\t\t\tcitadel\r\n",
            "\t\t\tGame\t\t\t\tcore\r\n",
            "\t\t}\r\n",
            "\t}\r\n",
            "\tSceneSystem\r\n",
            "\t{\r\n",
            "\t\tCSMCascadeResolution\t2048\r\n",
            "\t}\r\n",
            "\tConVars\r\n",
            "\t{\r\n",
            "\t\t\"fps_max\"\t\"400\"\r\n",
            "\t}\r\n",
            "}\r\n",
        );
        fs::write(citadel.join("gameinfo.gi"), stock_gi).unwrap();

        let steam_root = dir.join("Steam");
        let userdata_cfg = steam_root.join("userdata/12345/1422450/local/cfg");
        fs::create_dir_all(steam_root.join("userdata/12345/config")).unwrap();
        fs::create_dir_all(&userdata_cfg).unwrap();
        fs::write(
            steam_root.join("userdata/12345/config/localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" {} } } } } }\n",
        )
        .unwrap();
        let orig_video = "\"video.cfg\"\r\n{\r\n\t\"Version\"\t\t\"20\"\r\n\t\"VendorID\"\t\t\"4098\"\r\n\t\"setting.r_citadel_upscaling\"\t\t\"4\"\r\n\t\"setting.mem_level\"\t\t\"1\"\r\n}\r\n";
        let orig_machine = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"fps_max\"\t\t\"400\"\n\t\t\"rate\"\t\t\"196608\"\n\t}\n}\n";
        fs::write(userdata_cfg.join("video.txt"), orig_video).unwrap();
        fs::write(userdata_cfg.join("machine_convars.vcfg"), orig_machine).unwrap();

        let steam_roots = vec![steam_root.clone()];
        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        // Install a mod so citadel/addons + Mod/Write pins are active.
        let vpk = write_vpk_v2(&BTreeMap::from([(
            "models/hero.vmdl_c".to_string(),
            b"H".to_vec(),
        )]));
        install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &id,
            "hero_mod.vpk",
            &vpk,
            DeadlockModSource::Local {
                file_name: "hero_mod.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();

        // Write lock blocks perf writes while Deadlock runs.
        let running_err = set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockPerfConfig {
                preset: DeadlockPerfPreset::CompetitivePlus,
                ..Default::default()
            },
            &steam_roots,
            ["project8.exe"],
        )
        .unwrap_err();
        assert!(running_err.message().contains("Deadlock"));

        // Apply CompetitivePlus + FOV override.
        let detail = set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockPerfConfig {
                preset: DeadlockPerfPreset::CompetitivePlus,
                overrides: DeadlockPerfOverrides {
                    aspect_ratio: Some(2.15),
                    ..Default::default()
                },
                ..Default::default()
            },
            &steam_roots,
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(detail.performance_status.video_file_found);
        assert!(detail.performance_status.machine_convars_found);
        assert_eq!(
            detail.performance_status.dead_video_keys,
            vec!["setting.mem_level"]
        );

        // gameinfo.gi has BOTH citadel/addons and performance ConVars while SceneSystem stays untouched.
        let live_gi = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(has_addons_search_path(&live_gi));
        assert!(live_gi.contains("CSMCascadeResolution\t2048"));
        let gi_vals = scan_kv(&live_gi)
            .unwrap()
            .values_of(&["GameInfo", "ConVars"]);
        assert_eq!(gi_vals.get("cloth_update"), Some(&vec!["false".into()]));
        assert_eq!(gi_vals.get("r_aspectratio"), Some(&vec!["2.15".into()]));

        // Clean dead video.txt keys.
        let cleanup = clean_deadlock_video_dead_keys_in(
            &data_dir,
            &root,
            &id,
            &steam_roots,
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(cleanup.removed_keys, vec!["setting.mem_level"]);
        assert!(cleanup.detail.performance_status.dead_video_keys.is_empty());

        // Safe community config import extracts overrides and skips blocked/PGI sections.
        let imported_gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tSceneSystem { CSMCascadeResolution 512 }\n",
            "\tConVars {\n",
            "\t\t\"r_shadows\" \"0\"\n",
            "\t\t\"citadel_death_ragdoll_duration\" \"2\"\n",
            "\t}\n",
            "}\n",
        );
        let review = inspect_deadlock_config_import_for_profile_in(
            &data_dir,
            &root,
            &id,
            "community.gi",
            imported_gi,
        )
        .unwrap();
        assert!(!review.pgi_section_warnings.is_empty());
        assert_eq!(review.blocked_convars, vec!["r_shadows"]);
        assert_eq!(review.overrides_patch.ragdoll_duration, Some(2));

        let after_import = apply_deadlock_config_import_in(
            &data_dir,
            &root,
            &id,
            review.overrides_patch,
            review.extra_convars,
            &steam_roots,
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(after_import.performance.overrides.ragdoll_duration, Some(2));
        let gi_after_import = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(has_addons_search_path(&gi_after_import));
        assert!(gi_after_import.contains("CSMCascadeResolution\t2048"));

        // Revert to Stock -> gameinfo.gi keeps addons (since mod is enabled) and drops perf ConVars.
        set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockPerfConfig::default(),
            &steam_roots,
            Vec::<String>::new(),
        )
        .unwrap();
        let gi_stock = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(has_addons_search_path(&gi_stock));
        assert!(!gi_stock.contains("cloth_update"));
        assert!(!gi_stock.contains("r_aspectratio"));

        // video.txt reverted upscaling back to 4 while keeping VendorID and without resurrecting dead mem_level.
        let video_after_stock = fs::read_to_string(userdata_cfg.join("video.txt")).unwrap();
        assert!(!video_after_stock.contains("setting.mem_level"));
        assert!(video_after_stock.contains("\"VendorID\"\t\t\"4098\""));
        assert!(video_after_stock.contains("\"setting.r_citadel_upscaling\"\t\t\"4\""));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_backed_mod_staging_cleans_up_temp_files_and_projects_via_streaming_copy() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "6900", false);
        let citadel = root.join("game/citadel");

        let captured =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Stream", Vec::<String>::new())
                .unwrap();
        let profile_id = captured.active_profile_id.unwrap();

        let vpk_a = write_vpk_v2(&BTreeMap::from([(
            "models/stream_a.vmdl_c".to_string(),
            b"AAAA".to_vec(),
        )]));
        let vpk_b = write_vpk_v2(&BTreeMap::from([(
            "models/stream_b.vmdl_c".to_string(),
            b"BBBB".to_vec(),
        )]));

        // Bare downloaded VPK staged through DeadlockDownloadScratch.
        let scratch = create_deadlock_download_scratch_in(&data_dir).unwrap();
        let dl_path = scratch.path().to_path_buf();
        fs::write(&dl_path, &vpk_a).unwrap();
        let bare = inspect_deadlock_mod_download_in(
            &data_dir,
            scratch,
            "stream_a.vpk",
            Some("Stream Mod A"),
            None,
        )
        .unwrap();
        assert_eq!(bare.len(), 1);
        assert!(dl_path.exists());
        install_deadlock_staged_vpks_in(
            &data_dir,
            &root,
            &profile_id,
            &bare,
            &[bare[0].entry.archive_path.clone()],
            DeadlockModSource::Local {
                file_name: "stream_a.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        drop(bare);
        assert!(
            !dl_path.exists(),
            "download scratch should clean up on drop"
        );
        assert_eq!(
            fs::read(citadel.join("addons/pak01_dir.vpk")).unwrap(),
            vpk_a
        );

        // Multi-VPK ZIP archive imported from a user file deletes staging files when dropped.
        let mut zip_buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut zip_buf);
            zw.start_file("VariantA/mod.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_a).unwrap();
            zw.start_file("VariantB/mod.vpk", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(&vpk_b).unwrap();
            zw.finish().unwrap();
        }
        let local_zip = dir.join("local_pack.zip");
        fs::write(&local_zip, zip_buf.into_inner()).unwrap();
        let staged =
            inspect_deadlock_mod_file_in(&data_dir, &local_zip, "local_pack.zip", None, None)
                .unwrap();
        assert_eq!(staged.len(), 2);
        let stage_file_path = match &staged[1].payload {
            DeadlockStagedSource::File { path, .. } => path.clone(),
            DeadlockStagedSource::Bytes(_) => panic!("expected file-backed staged mod"),
        };
        assert!(stage_file_path.exists());
        install_deadlock_staged_vpks_in(
            &data_dir,
            &root,
            &profile_id,
            &staged,
            &[staged[1].entry.archive_path.clone()],
            DeadlockModSource::Local {
                file_name: "local_pack.zip".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        drop(staged);
        assert!(
            !stage_file_path.exists(),
            "extracted staging folder should clean up on drop"
        );
        assert_eq!(
            fs::read(citadel.join("addons/pak02_dir.vpk")).unwrap(),
            vpk_b
        );

        // Stale staging folders from a prior crashed session are swept on startup.
        let orphan = deadlock_staging_dir(&data_dir).join("stage-orphan");
        fs::create_dir_all(&orphan).unwrap();
        fs::write(orphan.join("0.bin"), b"stale").unwrap();
        cleanup_stale_deadlock_staging_in(&data_dir);
        assert!(!orphan.exists());

        // Recapturing live addons copies and hashes from disk via inspect_vpk_file.
        let recaptured =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Recaptured", Vec::<String>::new())
                .unwrap();
        let recaptured_id = recaptured.active_profile_id.unwrap();
        let recaptured_detail =
            load_deadlock_profile_detail_in(&data_dir, &root, &recaptured_id).unwrap();
        assert_eq!(recaptured_detail.mods.len(), 2);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hitsound_pack_compiles_coexists_with_mods_switches_reverts_and_blocks_while_running() {
        let dir = crate::test_temp_dir();
        let root = dir.join("Deadlock");
        let citadel = root.join("game/citadel");
        fs::create_dir_all(citadel.join("addons")).unwrap();
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nClientVersion=6910\n",
        )
        .unwrap();
        let stock_gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tPGIVersion\t\"HITSOUND_PGI\"\n",
            "\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n",
            "\t\t\tGame\t\t\t\tcitadel\n",
            "\t\t\tGame\t\t\t\tcore\n",
            "\t\t}\n\t}\n",
            "\tConVars\n\t{\n\t}\n",
            "}\n",
        );
        fs::write(citadel.join("gameinfo.gi"), stock_gi).unwrap();

        let data_dir = dir.join("data");
        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        // Install a regular addon first so coexistence and slot ordering are verified.
        let mut other_files = BTreeMap::new();
        other_files.insert("materials/hud/test.vmat_c".to_string(), b"mat".to_vec());
        let other_vpk = crate::vpk::write_vpk_v2(&other_files);
        install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &main_id,
            "other.vpk",
            &other_vpk,
            DeadlockModSource::Local {
                file_name: "other.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();

        // Import custom WAV audio clips for body hit, headshot, and heavy melee.
        let body_wav = super::super::vsnd::encode_mono_44100_wav(
            &super::super::vsnd::test_sine_wave(1400.0, 70),
        )
        .unwrap();
        let body_asset =
            import_deadlock_hitsound_audio_in(&data_dir, "body.wav", &body_wav).unwrap();

        let head_wav = super::super::vsnd::encode_mono_44100_wav(
            &super::super::vsnd::test_sine_wave(2200.0, 90),
        )
        .unwrap();
        let head_asset =
            import_deadlock_hitsound_audio_in(&data_dir, "headshot.wav", &head_wav).unwrap();

        let melee_wav = super::super::vsnd::encode_mono_44100_wav(
            &super::super::vsnd::test_sine_wave(340.0, 140),
        )
        .unwrap();
        let melee_asset =
            import_deadlock_hitsound_audio_in(&data_dir, "heavy-melee.wav", &melee_wav).unwrap();

        let config = DeadlockHitsoundConfig {
            body: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Custom {
                    sha256: body_asset.sha256.clone(),
                    name: body_asset.name.clone(),
                },
                trim_start_ms: 0,
                trim_end_ms: None,
                gain_db: 2,
                pitch_pct: 105,
            },
            headshot: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Custom {
                    sha256: head_asset.sha256.clone(),
                    name: head_asset.name.clone(),
                },
                trim_start_ms: 0,
                trim_end_ms: Some(80),
                gain_db: 0,
                pitch_pct: 100,
            },
            heavy_melee: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Custom {
                    sha256: melee_asset.sha256.clone(),
                    name: melee_asset.name.clone(),
                },
                trim_start_ms: 0,
                trim_end_ms: Some(120),
                gain_db: -2,
                pitch_pct: 95,
            },
            ..DeadlockHitsoundConfig::default()
        };

        // Refuses while Deadlock is running.
        assert!(set_deadlock_hitsounds_config_in(
            &data_dir,
            &root,
            &main_id,
            config.clone(),
            &[],
            vec!["deadlock.exe"],
        )
        .is_err());

        // Saves, compiles VPK, places execs Custom Sounds in slot 1 alongside the existing mod.
        let detail = set_deadlock_hitsounds_config_in(
            &data_dir,
            &root,
            &main_id,
            config.clone(),
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.hitsounds, config);
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(detail.mods[0].id, EXECS_DEADLOCK_HITSOUNDS_MOD_ID);
        assert_eq!(detail.mods[0].source, DeadlockModSource::HitsoundPack);
        assert_eq!(detail.mods[0].slot, Some(1));
        assert_eq!(detail.mods[1].slot, Some(2));
        assert!(has_addons_search_path(
            &fs::read_to_string(citadel.join("gameinfo.gi")).unwrap()
        ));

        let pak1 = fs::read(citadel.join("addons/pak01_dir.vpk")).unwrap();
        let archive = crate::vpk::read_vpk_dir_bytes(&pak1).unwrap();
        let body_vsnd = archive
            .files
            .get("sounds/hit_indicators/damage_send_default_01.vsnd_c")
            .expect("body vsnd_c in pak01");
        let summary = super::super::vsnd::parse_vsnd_v5_summary(body_vsnd).unwrap();
        assert_eq!(summary.format, "PCM16");
        assert_eq!(summary.sample_rate, 44_100);
        assert!(archive
            .files
            .contains_key("sounds/hit_indicators/damage_send_crit_06.vsnd_c"));
        assert!(archive
            .files
            .contains_key("sounds/hit_indicators/melee_impact_heavy_01.vsnd_c"));
        assert!(archive
            .files
            .contains_key("sounds/hit_indicators/melee_impact_heavy_npc_04.vsnd_c"));
        assert!(!archive
            .files
            .contains_key("sounds/hit_indicators/damage_send_lethal_01.vsnd_c"));
        assert!(!archive
            .files
            .contains_key("sounds/player/melee/shared/melee_parry_success.vsnd_c"));

        // Switching to a blank profile removes pak01, switching back restores it.
        let lib2 =
            create_deadlock_profile_in(&data_dir, &root, "Clean", true, Vec::<String>::new())
                .unwrap();
        let clean_id = lib2.active_profile_id.unwrap();
        assert_ne!(clean_id, main_id);
        assert!(!citadel.join("addons/pak01_dir.vpk").exists());

        switch_deadlock_profile_in(&data_dir, &root, &main_id, Vec::<String>::new()).unwrap();
        assert!(citadel.join("addons/pak01_dir.vpk").exists());
        assert!(citadel.join("addons/pak02_dir.vpk").exists());

        // Reverting all slots to Stock removes the managed hitsound pack while keeping other mods.
        let reverted = set_deadlock_hitsounds_config_in(
            &data_dir,
            &root,
            &main_id,
            DeadlockHitsoundConfig::default(),
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(reverted.mods.len(), 1);
        assert_eq!(reverted.mods[0].slot, Some(1));
        assert!(!citadel.join("addons/pak02_dir.vpk").exists());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hpbars_pack_projects_detects_conflicts_merges_convars_and_reverts() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = dir.join("Deadlock");
        let citadel = root.join("game/citadel");
        fs::create_dir_all(citadel.join("addons")).unwrap();
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nClientVersion=6910\n",
        )
        .unwrap();
        let stock_gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tPGIVersion\t\"HPBARS_PGI\"\n",
            "\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n",
            "\t\t\tGame\t\t\t\tcitadel\n",
            "\t\t\tGame\t\t\t\tcore\n",
            "\t\t}\n\t}\n",
            "\tConVars\n\t{\n\t}\n",
            "}\n",
        );
        fs::write(citadel.join("gameinfo.gi"), stock_gi).unwrap();

        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        // Install a competing mod touching unit_status_v2.vcss_c to verify conflict reporting.
        let competing = crate::vpk::write_vpk_v2(&BTreeMap::from([(
            super::super::hpbars::UNIT_STATUS_VCSS_PATH.to_string(),
            b"stub-css".to_vec(),
        )]));
        install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &main_id,
            "community-hud.vpk",
            &competing,
            DeadlockModSource::Local {
                file_name: "community-hud.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();

        let cfg = DeadlockHpBarConfig {
            enabled: true,
            shape: super::super::hpbars::DeadlockHpBarShape::Slanted,
            flat_fill: true,
            width_pct: 112,
            height_pct: 108,
            border_px: 2,
            enemy_color: "#ff3b5c".to_string(),
            tick_amount: 500,
            damage_wiggle: false,
            damage_trail_speed: super::super::hpbars::DeadlockDamageTrailSpeed::Instant,
            ..Default::default()
        };

        // Write lock rejects while Deadlock is running.
        assert!(set_deadlock_hpbars_config_in(
            &data_dir,
            &root,
            &main_id,
            cfg.clone(),
            &[],
            vec!["deadlock.exe"],
        )
        .is_err());

        let detail = set_deadlock_hpbars_config_in(
            &data_dir,
            &root,
            &main_id,
            cfg,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();

        assert!(detail.hp_bars.enabled);
        assert_eq!(detail.hp_bars.enemy_color, "#FF3B5C");
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(detail.mods[0].id, EXECS_DEADLOCK_HPBARS_MOD_ID);
        assert_eq!(detail.mods[0].source, DeadlockModSource::HpBarPack);
        assert_eq!(detail.mods[0].slot, Some(1));
        assert_eq!(detail.conflicts.len(), 1);
        assert_eq!(detail.conflicts[0].winner_id, EXECS_DEADLOCK_HPBARS_MOD_ID);

        let gi = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(has_addons_search_path(&gi));
        assert!(gi.contains("citadel_unit_status_breakpoint_line_small_amt"));
        assert!(gi.contains("\"500\""));
        assert!(gi.contains("citadel_unit_status_healthbar_highlight_speed"));

        let pak1 = fs::read(citadel.join("addons/pak01_dir.vpk")).unwrap();
        let archive = crate::vpk::read_vpk_dir_bytes(&pak1).unwrap();
        assert!(archive
            .files
            .contains_key(super::super::hpbars::UNIT_STATUS_VCSS_PATH));
        assert!(archive
            .files
            .contains_key(super::super::hpbars::HEALTHBAR_MASK_VSVG_PATH));
        assert!(archive
            .files
            .contains_key(super::super::hpbars::HEALTHBAR_BORDER_VSVG_PATH));

        // Performance tick override (500) must be cleared when HP Bars selects 250 HP ticks.
        let mut perf = DeadlockPerfConfig::default();
        perf.overrides.health_bar_tick_amount = Some(500);
        set_deadlock_perf_config_in(&data_dir, &root, &main_id, perf, &[], Vec::<String>::new())
            .unwrap();
        let gi_perf = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(gi_perf.contains("citadel_unit_status_breakpoint_line_small_amt"));
        assert!(gi_perf.contains("\"500\""));

        let default_ticks_cfg = DeadlockHpBarConfig {
            enabled: true,
            tick_amount: 250,
            ..Default::default()
        };
        set_deadlock_hpbars_config_in(
            &data_dir,
            &root,
            &main_id,
            default_ticks_cfg,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        let gi_250 = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(!gi_250.contains("citadel_unit_status_breakpoint_line_small_amt"));

        // A pack for an older game build or from an older generator is out of date until the same
        // settings are applied again.
        let pack = |detail: &DeadlockProfileDetail| {
            let mods = detail.mods.iter();
            let pack = mods.clone().find(|m| m.id == EXECS_DEADLOCK_HPBARS_MOD_ID);
            let pack = pack.unwrap();
            (pack.client_mismatch, pack.pack_outdated)
        };
        let load = || load_deadlock_profile_detail_in(&data_dir, &root, &main_id).unwrap();
        let reapply = || {
            let hp_bars = load().hp_bars;
            set_deadlock_hpbars_config_in(
                &data_dir,
                &root,
                &main_id,
                hp_bars,
                &[],
                Vec::<String>::new(),
            )
            .unwrap()
        };
        assert_eq!(pack(&load()), (false, false));
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nClientVersion=6911\n",
        )
        .unwrap();
        assert_eq!(pack(&load()), (true, false));
        assert_eq!(pack(&reapply()), (false, false));
        let mut older = load_manifest(&data_dir, &main_id).unwrap();
        older.mods[0].version = None;
        save_manifest(&data_dir, &older).unwrap();
        assert_eq!(pack(&load()), (false, true));
        assert_eq!(pack(&reapply()), (false, false));

        // Reverting to Stock removes the managed pack and HP bar ConVars.
        let reverted = set_deadlock_hpbars_config_in(
            &data_dir,
            &root,
            &main_id,
            DeadlockHpBarConfig::default(),
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(!reverted.hp_bars.enabled);
        assert_eq!(reverted.mods.len(), 1);
        assert!(reverted.conflicts.is_empty());
        let gi_after = fs::read_to_string(citadel.join("gameinfo.gi")).unwrap();
        assert!(!gi_after.contains("citadel_unit_status_healthbar_highlight_speed"));

        // Failed live projection must leave manifest.json unchanged.
        let mut broken_manifest = load_manifest(&data_dir, &main_id).unwrap();
        broken_manifest.gameinfo_mode = GameInfoMode::Custom;
        save_manifest(&data_dir, &broken_manifest).unwrap();
        let failed = set_deadlock_hpbars_config_in(
            &data_dir,
            &root,
            &main_id,
            DeadlockHpBarConfig {
                enabled: true,
                ..Default::default()
            },
            &[],
            Vec::<String>::new(),
        );
        assert!(failed.is_err());
        let untouched = load_manifest(&data_dir, &main_id).unwrap();
        assert!(!untouched.hp_bars.enabled);
        assert!(!untouched
            .mods
            .iter()
            .any(|m| m.id == EXECS_DEADLOCK_HPBARS_MOD_ID));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn perf_mods_build_project_sync_removal_and_rebuild_on_client_update() {
        use super::super::kv3::{
            encode_kv3_v5, Kv3Document, Kv3Node, Kv3Value, Source2Block, Source2Resource,
            KV3_FORMAT_GENERIC_GUID,
        };

        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-1", false);
        let citadel = root.join("game/citadel");

        // Build a synthetic stock pak01_dir.vpk covering all 4 performance packs.
        let soundstack = Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data: encode_kv3_v5(&Kv3Document {
                    format_guid: KV3_FORMAT_GENERIC_GUID,
                    root: Kv3Node::object(vec![(
                        "citadel_base_3d".into(),
                        Kv3Node::object(vec![(
                            "operators".into(),
                            Kv3Node::plain(Kv3Value::Array(vec![Kv3Node::object(vec![
                                ("name".into(), Kv3Node::string("set_output_opvar_distance")),
                                ("operator".into(), Kv3Node::string("opvar_set_float")),
                            ])])),
                        )]),
                    )]),
                }),
            }],
            streaming_tail: Vec::new(),
        }
        .serialize();

        let vpost = Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data: encode_kv3_v5(&Kv3Document {
                    format_guid: KV3_FORMAT_GENERIC_GUID,
                    root: Kv3Node::object(vec![
                        ("m_bHasTonemapParams".into(), Kv3Node::bool(true)),
                        (
                            "m_toneMapParams".into(),
                            Kv3Node::object(vec![(
                                "m_flExposureBias".into(),
                                Kv3Node::double(0.1),
                            )]),
                        ),
                        ("m_bHasVignetteParams".into(), Kv3Node::bool(true)),
                        ("m_bHasBloomParams".into(), Kv3Node::bool(true)),
                    ]),
                }),
            }],
            streaming_tail: Vec::new(),
        }
        .serialize();

        let mut vtex_data = vec![0u8; 40];
        vtex_data[0..2].copy_from_slice(&1u16.to_le_bytes());
        vtex_data[20..22].copy_from_slice(&256u16.to_le_bytes());
        vtex_data[22..24].copy_from_slice(&256u16.to_le_bytes());
        vtex_data[24..26].copy_from_slice(&1u16.to_le_bytes());
        vtex_data[26] = 1; // DXT1 (8 B per 4x4)
        vtex_data[27] = 7; // 256..4
        let vtex_stream_len: usize = [256u32, 128, 64, 32, 16, 8, 4]
            .iter()
            .map(|&d| ((d.div_ceil(4) * d.div_ceil(4)) * 8) as usize)
            .sum();
        let vtex = Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data: vtex_data,
            }],
            streaming_tail: vec![0x5Au8; vtex_stream_len],
        }
        .serialize();

        let mut stock_files = BTreeMap::new();
        stock_files.insert(
            "soundstacks/soundstacks_citadel_base_3d.vsndstck_c".into(),
            soundstack,
        );
        stock_files.insert("postprocessing/caldera.vpost_c".into(), vpost);
        stock_files.insert("particles/empty.vpcf_c".into(), b"EMPTY".to_vec());
        stock_files.insert(
            "particles/abilities/abrams/abrams_charge_glow.vpcf_c".into(),
            b"GLOW".to_vec(),
        );
        stock_files.insert("materials/brick/brick_01.vtex_c".into(), vtex);
        fs::write(citadel.join("pak01_dir.vpk"), write_vpk_v2(&stock_files)).unwrap();

        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        let perf_cfg = DeadlockPerfConfig {
            preset: super::super::perf::DeadlockPerfPreset::Stock,
            mods: DeadlockPerfModsConfig {
                sound_update_cap: true,
                particle_pruning: DeadlockParticlePruning::Standard,
                brighter_lighting: true,
                low_detail_map: true,
            },
            ..Default::default()
        };
        let detail = set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &main_id,
            perf_cfg,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 4);
        assert!(detail
            .mods
            .iter()
            .all(|m| matches!(m.source, DeadlockModSource::PerfMod { .. })));
        assert!(detail
            .mods
            .iter()
            .all(|m| m.built_for_client.as_deref() == Some("6895")));
        assert!(citadel.join("addons/pak04_dir.vpk").exists());

        // Removing Brighter lighting from Installed mods syncs manifest.performance.mods.
        let after_remove = remove_deadlock_mod_in(
            &data_dir,
            &root,
            &main_id,
            EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID,
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(after_remove.mods.len(), 3);
        assert!(!after_remove.performance.mods.brighter_lighting);
        assert!(after_remove.performance.mods.sound_update_cap);

        // Simulate a Valve client version update and rebuild enabled performance packs.
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nProductName=citadel\nClientVersion=6900\n",
        )
        .unwrap();
        let mismatched = load_deadlock_profile_detail_in(&data_dir, &root, &main_id).unwrap();
        assert!(mismatched.mods.iter().all(|m| m.client_mismatch));

        let rebuilt =
            rebuild_deadlock_perf_mods_in(&data_dir, &root, &main_id, &[], Vec::<String>::new())
                .unwrap();
        assert_eq!(rebuilt.mods.len(), 3);
        assert!(rebuilt.mods.iter().all(|m| !m.client_mismatch));
        assert!(rebuilt
            .mods
            .iter()
            .all(|m| m.built_for_client.as_deref() == Some("6900")));

        // An outdated builder version on an existing Brighter lighting pack marks it stale
        // and rebuilds cleanly to v2 with the valid 32×32×32 identity LUT.
        let mut stale_manifest = load_manifest(&data_dir, &main_id).unwrap();
        stale_manifest.performance.mods.brighter_lighting = true;
        save_manifest(&data_dir, &stale_manifest).unwrap();
        let with_bright =
            rebuild_deadlock_perf_mods_in(&data_dir, &root, &main_id, &[], Vec::<String>::new())
                .unwrap();
        let bright_mod = with_bright
            .mods
            .iter()
            .find(|m| m.id == EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID)
            .unwrap();
        assert_eq!(bright_mod.version.as_deref(), Some("2"));
        assert!(!bright_mod.client_mismatch);
        assert!(!bright_mod.pack_outdated);

        let mut downgraded = load_manifest(&data_dir, &main_id).unwrap();
        downgraded
            .mods
            .iter_mut()
            .find(|m| m.id == EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID)
            .unwrap()
            .version = Some("1".to_string());
        save_manifest(&data_dir, &downgraded).unwrap();
        let flagged = load_deadlock_profile_detail_in(&data_dir, &root, &main_id).unwrap();
        let flagged_bright = flagged
            .mods
            .iter()
            .find(|m| m.id == EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID)
            .unwrap();
        assert!(!flagged_bright.client_mismatch);
        assert!(flagged_bright.pack_outdated);
        let upgraded = set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &main_id,
            flagged.performance,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        let bright_after = upgraded
            .mods
            .iter()
            .find(|m| m.id == EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID)
            .unwrap();
        assert_eq!(bright_after.version.as_deref(), Some("2"));
        assert!(!bright_after.client_mismatch);
        assert!(!bright_after.pack_outdated);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pack_zip_import_extracts_configs_and_stages_vpks_as_normal_mods() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-1", false);
        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        let hud_vpk = write_vpk_v2(&BTreeMap::from([(
            "panorama/styles/hud.vcss_c".to_string(),
            b"/* hud */".to_vec(),
        )]));
        let hpbars_vpk = write_vpk_v2(&BTreeMap::from([(
            "panorama/styles/unit_status_v2.vcss_c".to_string(),
            b"/* hp */".to_vec(),
        )]));
        let gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tPGIVersion \"PGI-1\"\n",
            "\tConVars {\n",
            "\t\t\"r_aspectratio\" \"2.15\"\n",
            "\t\t\"citadel_unit_status_breakpoint_line_small_amt\" \"1000000\"\n",
            "\t\t\"r_shadows\" \"0\"\n",
            "\t}\n}\n",
        );
        let mods_txt = "pak01_dir.vpk - HUD++\npak02_dir.vpk - jcStani's HP Bars\n";

        let zip_path = dir.join("complock-pack.zip");
        {
            let f = fs::File::create(&zip_path).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            z.start_file("game/citadel/gameinfo.gi", opts).unwrap();
            z.write_all(gi.as_bytes()).unwrap();
            z.start_file("game/citadel/addons/mods.txt", opts).unwrap();
            z.write_all(mods_txt.as_bytes()).unwrap();
            z.start_file("game/citadel/addons/pak01_dir.vpk", opts)
                .unwrap();
            z.write_all(&hud_vpk).unwrap();
            z.start_file("game/citadel/addons/pak02_dir.vpk", opts)
                .unwrap();
            z.write_all(&hpbars_vpk).unwrap();
            z.finish().unwrap();
        }

        let staged = inspect_deadlock_pack_archive_in(
            &data_dir,
            &root,
            &main_id,
            &zip_path,
            "complock-pack.zip",
        )
        .unwrap();
        assert_eq!(staged.review.file_kind, "pack");
        assert_eq!(staged.review.overrides_patch.aspect_ratio, Some(2.15));
        assert_eq!(
            staged.review.overrides_patch.health_bar_tick_amount,
            Some(super::super::perf::HEALTH_BAR_TICKS_OFF)
        );
        assert_eq!(staged.review.blocked_convars, vec!["r_shadows"]);
        assert_eq!(staged.review.pack_vpks.len(), 2);
        assert_eq!(staged.review.pack_vpks[0].title, "HUD++");
        assert_eq!(staged.review.pack_vpks[1].title, "jcStani's HP Bars");

        // Installing those staged VPKs adds them as normal Local mods, not PerfMod toggles.
        let selected: Vec<String> = staged
            .review
            .pack_vpks
            .iter()
            .map(|e| e.archive_path.clone())
            .collect();
        let detail = install_deadlock_staged_vpks_in(
            &data_dir,
            &root,
            &main_id,
            &staged.staged_vpks,
            &selected,
            DeadlockModSource::Local {
                file_name: "complock-pack.zip".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert!(detail
            .mods
            .iter()
            .all(|m| matches!(m.source, DeadlockModSource::Local { .. })));
        assert!(detail.performance.mods.is_all_off());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_all_library_mutations_while_deadlock_is_running() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-LOCK", false);

        assert!(
            capture_deadlock_profile_in(&data_dir, &root, &[], "Blocked", ["deadlock.exe"])
                .is_err()
        );
        assert!(
            create_deadlock_profile_in(&data_dir, &root, "Blocked", false, ["deadlock.exe"])
                .is_err()
        );

        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        assert!(
            rename_deadlock_profile_in(&data_dir, &root, &id, "Renamed", ["deadlock.exe"]).is_err()
        );
        assert!(delete_deadlock_profile_in(&data_dir, &root, &id, ["deadlock.exe"]).is_err());
        assert!(
            adopt_deadlock_steam_launch_options_in(&data_dir, &id, &[], ["deadlock.exe"]).is_err()
        );

        // Failed create(activate=true) leaves no orphaned profile directory behind.
        assert!(
            create_deadlock_profile_in(&data_dir, &root, "Orphan", true, ["deadlock.exe"]).is_err()
        );
        let profile_dirs: Vec<_> = fs::read_dir(deadlock_profiles_dir(&data_dir))
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_dir())
            .collect();
        assert_eq!(profile_dirs.len(), 1);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_live_projection_does_not_commit_manifest_changes() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-1", true);
        let vpk1 = make_vpk("Mod 1", "models/a.vmdl_c", b"A", "6895");
        let vpk2 = make_vpk("Mod 2", "models/b.vmdl_c", b"B", "6895");
        fs::write(root.join("game/citadel/addons/pak01_dir.vpk"), &vpk1).unwrap();
        fs::write(root.join("game/citadel/addons/pak02_dir.vpk"), &vpk2).unwrap();

        let lib =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Custom", Vec::<String>::new())
                .unwrap();
        let id = lib.active_profile_id.unwrap();
        let before = load_deadlock_profile_detail_in(&data_dir, &root, &id).unwrap();
        assert_eq!(before.mods.len(), 2);
        let mod1_id = before.mods[0].id.clone();
        let mod2_id = before.mods[1].id.clone();

        fs::write(root.join("game/citadel/gameinfo.gi"), "\"GameInfo\"\n{\n").unwrap();

        assert!(set_deadlock_mod_enabled_in(
            &data_dir,
            &root,
            &id,
            &mod1_id,
            false,
            Vec::<String>::new(),
        )
        .is_err());
        assert!(reorder_deadlock_mods_in(
            &data_dir,
            &root,
            &id,
            &[mod2_id.clone(), mod1_id.clone()],
            Vec::<String>::new(),
        )
        .is_err());
        assert!(
            remove_deadlock_mod_in(&data_dir, &root, &id, &mod1_id, Vec::<String>::new()).is_err()
        );

        let after = load_deadlock_profile_detail_in(&data_dir, &root, &id).unwrap();
        assert_eq!(after.mods.len(), 2);
        assert_eq!(after.mods[0].id, mod1_id);
        assert!(after.mods[0].enabled);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reset_to_stock_refuses_when_no_stock_snapshot_exists_and_live_is_custom() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-CUSTOM", true);
        let lib =
            capture_deadlock_profile_in(&data_dir, &root, &[], "CompLock", Vec::<String>::new())
                .unwrap();
        let id = lib.active_profile_id.unwrap();
        let saved_gi_path = profile_dir(&data_dir, &id).unwrap().join("gameinfo.gi");
        assert!(saved_gi_path.is_file());

        let err = reset_deadlock_profile_gameinfo_to_stock_in(
            &data_dir,
            &root,
            &id,
            &[],
            Vec::<String>::new(),
        )
        .unwrap_err();
        assert!(err.message().contains("verify Deadlock's files"));
        assert!(saved_gi_path.is_file());
        let detail = load_deadlock_profile_detail_in(&data_dir, &root, &id).unwrap();
        assert_eq!(detail.gameinfo_mode, GameInfoMode::Custom);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn execs_patched_stock_gameinfo_is_not_custom_and_capture_strips_perf_markers() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-STOCK", false);
        // Add an existing stock ConVar inside ConVars so patching it edits in place.
        let stock_with_convars = concat!(
            "\"GameInfo\"\n{\n",
            "\tgame\t\"citadel\"\n",
            "\tPGIVersion \"PGI-STOCK\"\n",
            "\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n",
            "\t\t\tGame\t\t\t\tcitadel\n",
            "\t\t\tGame\t\t\t\tcore\n",
            "\t\t}\n\t}\n",
            "\tConVars\n\t{\n",
            "\t\t\"citadel_custom_test_cvar\" \"1\"\n",
            "\t}\n}\n",
        );
        fs::write(root.join("game/citadel/gameinfo.gi"), stock_with_convars).unwrap();

        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        let mut perf = DeadlockPerfConfig::default();
        perf.extra_convars
            .insert("citadel_custom_test_cvar".into(), "2".into());
        perf.overrides.cloth_simulation = Some(false);
        let detail = set_deadlock_perf_config_in(
            &data_dir,
            &root,
            &main_id,
            perf,
            &[],
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(!detail.gameinfo_check.live_is_custom);
        assert_eq!(detail.gameinfo_mode, GameInfoMode::StockManaged);

        // Capturing a new profile from a custom gameinfo that has execs perf markers
        // strips the markers before saving profiles/<id>/gameinfo.gi.
        let custom_live = format!("// deadlockconfig.com\n{}", stock_with_convars);
        let patched_custom =
            patch_gameinfo_convars(&custom_live, &[("cloth_update".into(), "false".into())])
                .unwrap();
        fs::write(root.join("game/citadel/gameinfo.gi"), &patched_custom).unwrap();
        let captured =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Captured", Vec::<String>::new())
                .unwrap();
        let cap_id = captured.active_profile_id.unwrap();
        let own = profile_dir(&data_dir, &cap_id).unwrap().join(GAMEINFO);
        let stored_gi = fs::read_to_string(own).unwrap();
        assert!(!super::super::gameinfo::has_execs_perf_marker(&stored_gi));
        assert!(!stored_gi.contains("execs-convars"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn blob_pruning_aborts_if_any_profile_manifest_cannot_be_read() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-BLOB", false);

        let lib1 = create_deadlock_profile_in(&data_dir, &root, "One", true, Vec::<String>::new())
            .unwrap();
        let id1 = lib1.active_profile_id.unwrap();
        let vpk1 = make_vpk("Keep Me", "models/keep.vmdl_c", b"KEEP", "6895");
        let detail1 = install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &id1,
            "keep.vpk",
            &vpk1,
            DeadlockModSource::Local {
                file_name: "keep.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        let keep_sha = detail1.mods[0].blob_sha256.clone();

        let lib2 = create_deadlock_profile_in(&data_dir, &root, "Two", true, Vec::<String>::new())
            .unwrap();
        let id2 = lib2.active_profile_id.unwrap();
        let vpk2 = make_vpk("Remove Me", "models/drop.vmdl_c", b"DROP", "6895");
        let detail2 = install_deadlock_mod_bytes_in(
            &data_dir,
            &root,
            &id2,
            "drop.vpk",
            &vpk2,
            DeadlockModSource::Local {
                file_name: "drop.vpk".into(),
            },
            Vec::<String>::new(),
        )
        .unwrap();
        let drop_mod_id = detail2.mods[0].id.clone();

        // Corrupt profile One's manifest so load_manifest fails, then remove a mod
        // on profile Two (which triggers prune_unused_blobs).
        fs::write(
            profile_dir(&data_dir, &id1).unwrap().join("manifest.json"),
            "{corrupt json",
        )
        .unwrap();
        remove_deadlock_mod_in(&data_dir, &root, &id2, &drop_mod_id, Vec::<String>::new()).unwrap();

        assert!(deadlock_blobs_dir(&data_dir)
            .join(format!("{keep_sha}.vpk"))
            .is_file());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn deduplicates_cfg_case_collisions_and_cleans_uppercase_pak_slots() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(&dir, "PGI-CASE", false);
        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        save_deadlock_cfg_file_in(
            &data_dir,
            &root,
            &id,
            "autoexec.cfg",
            "fps_max 240\n",
            Vec::<String>::new(),
        )
        .unwrap();
        // Saving with different casing updates the existing entry rather than duplicating it.
        let cfgs = save_deadlock_cfg_file_in(
            &data_dir,
            &root,
            &id,
            "Autoexec.cfg",
            "fps_max 300\n",
            Vec::<String>::new(),
        )
        .unwrap();
        let editable: Vec<_> = cfgs.iter().filter(|f| !f.read_only).collect();
        assert_eq!(editable.len(), 2);
        assert_eq!(editable[1].path, "autoexec.cfg");
        assert_eq!(editable[1].text, "fps_max 300\n");

        // Deleting with different casing removes it cleanly.
        let after_del = delete_deadlock_cfg_file_in(
            &data_dir,
            &root,
            &id,
            "AUTOEXEC.CFG",
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(after_del
            .iter()
            .all(|f| f.read_only || f.path == "gameinfo.gi"));

        // On case-sensitive Unix filesystems, an uppercase PAK01_DIR.VPK is removed
        // when pak01_dir.vpk is projected.
        #[cfg(unix)]
        {
            let vpk = make_vpk("Mod", "models/m.vmdl_c", b"M", "6895");
            let upper = root.join("game/citadel/addons/PAK01_DIR.VPK");
            fs::write(&upper, &vpk).unwrap();
            install_deadlock_mod_bytes_in(
                &data_dir,
                &root,
                &id,
                "mod.vpk",
                &vpk,
                DeadlockModSource::Local {
                    file_name: "mod.vpk".into(),
                },
                Vec::<String>::new(),
            )
            .unwrap();
            assert!(root.join("game/citadel/addons/pak01_dir.vpk").is_file());
            if !is_same_file_entry(&upper, &root.join("game/citadel/addons/pak01_dir.vpk")) {
                assert!(!upper.exists());
            }
        }

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn capture_after_in_place_stock_convar_edit_keeps_new_profile_stock_managed() {
        let dir = crate::test_temp_dir();
        let root = setup_deadlock_fixture(&dir, "99999999", false);
        let data_dir = dir.join("data");

        // Use a stock gameinfo.gi that already contains fps_max so overriding it edits in place.
        let stock_gi = "\
\"GameInfo\"
{
\tPGIVersion\t\"99999999\"
\tFileSystem
\t{
\t\tSearchPaths
\t\t{
\t\t\tGame\tcitadel
\t\t}
\t}
\tConVars
\t{
\t\t\"fps_max\" \"400\"
\t}
}
";
        fs::write(root.join("game/citadel/gameinfo.gi"), stock_gi).unwrap();

        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let main_id = lib.active_profile_id.unwrap();

        let mut perf = DeadlockPerfConfig::default();
        perf.extra_convars.insert("fps_max".into(), "144".into());
        set_deadlock_perf_config_in(&data_dir, &root, &main_id, perf, &[], Vec::<String>::new())
            .unwrap();

        let lib2 =
            capture_deadlock_profile_in(&data_dir, &root, &[], "Captured", Vec::<String>::new())
                .unwrap();
        let cap_id = lib2.active_profile_id.unwrap();
        let detail = load_deadlock_profile_detail_in(&data_dir, &root, &cap_id).unwrap();
        assert_eq!(detail.gameinfo_mode, GameInfoMode::StockManaged);
        assert!(!detail.gameinfo_check.live_is_custom);
        assert_eq!(
            detail
                .performance
                .extra_convars
                .get("fps_max")
                .map(String::as_str),
            Some("144")
        );

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pack_import_is_atomic_and_preserves_game_running_error_code() {
        let dir = crate::test_temp_dir();
        let root = setup_deadlock_fixture(&dir, "PGI-1", false);
        let data_dir = dir.join("data");

        let lib = capture_deadlock_profile_in(&data_dir, &root, &[], "Main", Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        let vpk = make_vpk("Pack Mod", "models/p.vmdl_c", b"P", "6895");
        let info = inspect_vpk_bytes(&vpk).unwrap();
        let staged = vec![DeadlockStagedVpk {
            entry: DeadlockArchiveVpkEntry {
                archive_path: "pack/mod.vpk".into(),
                title: "Pack Mod".into(),
                files_count: info.entry_count,
                bytes: vpk.len() as u64,
                built_for_client: info.built_for_client.clone(),
            },
            info,
            payload: DeadlockStagedSource::Bytes(vpk),
        }];
        let selected = vec!["pack/mod.vpk".to_string()];

        // Rejecting a blocked extra convar must not install the selected VPK.
        let mut bad_convars = BTreeMap::new();
        bad_convars.insert("citadel_player_glow_disabled".into(), "1".into());
        let err = apply_deadlock_config_import_with(
            &data_dir,
            &root,
            &id,
            DeadlockPerfOverrides::default(),
            bad_convars,
            Some((
                &staged,
                &selected,
                DeadlockModSource::Local {
                    file_name: "pack.zip".into(),
                },
            )),
            &[],
            Vec::new,
        )
        .unwrap_err();
        assert!(err
            .message()
            .to_lowercase()
            .contains("citadel_player_glow_disabled"));
        let after_bad = load_deadlock_profile_detail_in(&data_dir, &root, &id).unwrap();
        assert!(after_bad.mods.is_empty());

        // Deadlock starting mid-operation returns ProfileError::DeadlockRunning (code GameRunning)
        // and leaves both mods and performance untouched.
        let calls = std::cell::Cell::new(0usize);
        let err = apply_deadlock_config_import_with(
            &data_dir,
            &root,
            &id,
            DeadlockPerfOverrides {
                fps_max: Some(240),
                ..Default::default()
            },
            BTreeMap::new(),
            Some((
                &staged,
                &selected,
                DeadlockModSource::Local {
                    file_name: "pack.zip".into(),
                },
            )),
            &[],
            || {
                let n = calls.get();
                calls.set(n + 1);
                if n == 0 {
                    Vec::new()
                } else {
                    vec!["deadlock.exe".into()]
                }
            },
        )
        .unwrap_err();
        assert_eq!(err, ProfileError::DeadlockRunning);
        assert_eq!(err.code(), "GameRunning");
        let after_running = load_deadlock_profile_detail_in(&data_dir, &root, &id).unwrap();
        assert!(after_running.mods.is_empty());
        assert_eq!(after_running.performance.overrides.fps_max, None);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn crosshair_config_projects_to_hero_settings_and_machine_convars_and_reverts() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let steam_root = dir.join("steam");
        let root = setup_deadlock_fixture(&dir, "PGI_A", false);

        let local_cfg = steam_root
            .join("userdata")
            .join("555001")
            .join("1422450")
            .join("local")
            .join("cfg");
        let remote_cfg = steam_root
            .join("userdata")
            .join("555001")
            .join("1422450")
            .join("remote")
            .join("cfg");
        let vdf_cfg = steam_root.join("userdata").join("555001").join("config");
        fs::create_dir_all(&local_cfg).unwrap();
        fs::create_dir_all(&remote_cfg).unwrap();
        fs::create_dir_all(&vdf_cfg).unwrap();
        fs::write(
            vdf_cfg.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();
        let orig_machine = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_crosshair_hit_marker_duration\"\t\t\"0.1\"\n\t}\n}\n";
        let orig_hero = "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tcrosshair_pip_width = \"2\"\n\t\tcrosshair_pip_height = \"16\"\n\t\tmouse_sensitivity = \"1.6\"\n\t}\n\theroes = \n\t{\n\t}\n}\n";
        fs::write(local_cfg.join("machine_convars.vcfg"), orig_machine).unwrap();
        fs::write(remote_cfg.join("citadel_hero_settings.lst"), orig_hero).unwrap();

        let lib = capture_deadlock_profile_in(
            &data_dir,
            &root,
            std::slice::from_ref(&steam_root),
            "Main",
            Vec::<String>::new(),
        )
        .unwrap();
        let id = lib.active_profile_id.unwrap();

        // Refuses while Deadlock is running.
        let running_err = set_deadlock_crosshair_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockCrosshairConfig {
                enabled: true,
                color: "#00FF88".into(),
                ..DeadlockCrosshairConfig::default()
            },
            std::slice::from_ref(&steam_root),
            vec!["deadlock.exe"],
        )
        .unwrap_err();
        assert_eq!(running_err, ProfileError::DeadlockRunning);

        // Save custom crosshair + disabled hitmarker.
        let detail = set_deadlock_crosshair_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockCrosshairConfig {
                enabled: true,
                pip_gap_static: true,
                pip_width: 3,
                pip_height: 10,
                pip_gap: 2,
                pip_opacity_pct: 100,
                color: "#00FF88".into(),
                hit_marker_duration_ms: 0,
                ..DeadlockCrosshairConfig::default()
            },
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(detail.crosshair.enabled);
        assert!(detail.crosshair_status.hero_settings_found);
        assert!(detail.crosshair_status.machine_convars_found);
        assert!(detail.crosshair_status.has_baseline_backup);

        let patched_hero =
            fs::read_to_string(remote_cfg.join("citadel_hero_settings.lst")).unwrap();
        assert!(patched_hero.contains("crosshair_pip_width = \"3\""));
        assert!(patched_hero.contains("crosshair_color_g = \"255\""));
        assert!(patched_hero.contains("mouse_sensitivity = \"1.6\""));

        let patched_machine = fs::read_to_string(local_cfg.join("machine_convars.vcfg")).unwrap();
        assert!(patched_machine.contains("\"citadel_crosshair_hit_marker_duration\"\t\t\"0\""));

        // Revert to Stock -> restores both files byte-exact.
        let reverted = set_deadlock_crosshair_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockCrosshairConfig::default(),
            &[steam_root],
            Vec::<String>::new(),
        )
        .unwrap();
        assert!(!reverted.crosshair.enabled);
        assert_eq!(
            fs::read_to_string(remote_cfg.join("citadel_hero_settings.lst")).unwrap(),
            orig_hero
        );
        assert_eq!(
            fs::read_to_string(local_cfg.join("machine_convars.vcfg")).unwrap(),
            orig_machine
        );

        fs::remove_dir_all(dir).unwrap();
    }

    const HP_BAR_KEYS: [&str; 3] = [
        "citadel_unit_status_hero_name_mode",
        "citadel_unit_status_show_health_value",
        "citadel_unit_status_show_ally_health_value",
    ];

    /// A profile over a game folder and a Steam account whose settings files hold `machine` and
    /// `user`.
    struct OwnBarSettings {
        dir: PathBuf,
        root: PathBuf,
        data_dir: PathBuf,
        steam_root: PathBuf,
        id: String,
    }

    impl OwnBarSettings {
        fn new(machine: &str, user: &str) -> Self {
            let dir = crate::test_temp_dir();
            let root = setup_deadlock_fixture(&dir, "PGI-1", false);
            let gameinfo = root.join("game/citadel/gameinfo.gi");
            let stock = fs::read_to_string(&gameinfo).unwrap();
            let with_convars =
                stock.replacen("\tFileSystem\n", "\tConVars\n\t{\n\t}\n\tFileSystem\n", 1);
            fs::write(&gameinfo, with_convars).unwrap();
            let data_dir = dir.join("data");
            let steam_root = dir.join("Steam");
            let account = steam_root.join("userdata").join("12345");
            fs::create_dir_all(account.join("config")).unwrap();
            fs::write(
                account.join("config").join("localconfig.vdf"),
                "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
            )
            .unwrap();
            let lib =
                create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
                    .unwrap();
            let own = Self {
                dir,
                root,
                data_dir,
                steam_root,
                id: lib.active_profile_id.unwrap(),
            };
            let [machine_path, local_path, remote_path] = own.settings_files();
            for (path, convars) in [
                (machine_path, machine),
                (local_path, user),
                (remote_path, user),
            ] {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(
                    path,
                    format!("\"config\"\n{{\n\t\"convars\"\n\t{{\n{convars}\t}}\n}}\n"),
                )
                .unwrap();
            }
            own
        }

        fn settings_files(&self) -> [PathBuf; 3] {
            let app = self
                .steam_root
                .join("userdata")
                .join("12345")
                .join(DEADLOCK_APP);
            [
                app.join("local/cfg/machine_convars.vcfg"),
                app.join("local/cfg/user_convars_0_slot0.vcfg"),
                app.join("remote/user_convars.vcfg"),
            ]
        }

        /// The text of every file these settings reach.
        fn texts(&self) -> Vec<String> {
            self.settings_files()
                .into_iter()
                .chain([self.root.join("game/citadel/gameinfo.gi")])
                .map(|path| fs::read_to_string(path).unwrap())
                .collect()
        }

        /// The names, numbers and ally numbers the game reads, `-` where a file has none.
        fn live(&self) -> [String; 3] {
            let [machine, local, remote] = self.settings_files().map(|path| {
                super::super::gameplay::parse_convars_vcfg_text(&fs::read_to_string(path).unwrap())
            });
            let read = |user: &BTreeMap<String, String>| {
                HP_BAR_KEYS.map(|key| {
                    let found = machine.get(key).or_else(|| user.get(key));
                    found.cloned().unwrap_or_else(|| "-".to_string())
                })
            };
            assert_eq!(read(&local), read(&remote));
            read(&local)
        }

        fn ticks(&self) -> Option<String> {
            let gameinfo = fs::read_to_string(self.root.join("game/citadel/gameinfo.gi")).unwrap();
            let line = gameinfo
                .lines()
                .find(|line| line.contains("citadel_unit_status_breakpoint_line_small_amt"))?;
            line.split('"').nth(3).map(str::to_string)
        }

        fn detail(&self) -> DeadlockProfileDetail {
            load_deadlock_profile_detail_with_steam_in(
                &self.data_dir,
                &self.root,
                &self.id,
                std::slice::from_ref(&self.steam_root),
            )
            .unwrap()
        }

        fn set_bars(&self, config: DeadlockHpBarConfig) -> DeadlockProfileDetail {
            set_deadlock_hpbars_config_in(
                &self.data_dir,
                &self.root,
                &self.id,
                config,
                std::slice::from_ref(&self.steam_root),
                Vec::<String>::new(),
            )
            .unwrap()
        }

        fn set_gameplay(&self, config: DeadlockGameplayConfig) {
            set_deadlock_gameplay_config_in(
                &self.data_dir,
                &self.root,
                &self.id,
                config,
                std::slice::from_ref(&self.steam_root),
                Vec::<String>::new(),
            )
            .unwrap();
        }

        fn set_ticks(&self, amount: u32) -> DeadlockProfileDetail {
            let mut config = DeadlockPerfConfig::default();
            config.overrides.health_bar_tick_amount = Some(amount);
            set_deadlock_perf_config_in(
                &self.data_dir,
                &self.root,
                &self.id,
                config,
                std::slice::from_ref(&self.steam_root),
                Vec::<String>::new(),
            )
            .unwrap()
        }
    }

    impl Drop for OwnBarSettings {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn hero_name_bars() -> DeadlockHpBarConfig {
        DeadlockHpBarConfig {
            enabled: true,
            hero_name_mode: DeadlockHeroNameMode::Hero,
            show_ally_hp_value: true,
            tick_amount: 1000,
            ..DeadlockHpBarConfig::default()
        }
    }

    fn own_names_and_numbers() -> DeadlockGameplayConfig {
        DeadlockGameplayConfig {
            hero_name_mode: Some(2),
            show_ally_health_value: Some(false),
            ..DeadlockGameplayConfig::default()
        }
    }

    #[test]
    fn hp_bars_own_names_numbers_and_ticks_until_they_go_off() {
        let own = OwnBarSettings::new(
            "\t\t\"citadel_unit_status_show_health_value\"\t\t\"true\"\n",
            "\t\t\"citadel_unit_status_hero_name_mode\"\t\t\"0\"\n\t\t\"citadel_unit_status_show_ally_health_value\"\t\t\"false\"\n",
        );
        let gameplay = own_names_and_numbers();
        own.set_gameplay(gameplay.clone());
        let performance = own.set_ticks(500).performance;
        assert_eq!(own.live(), ["2", "true", "false"]);
        assert_eq!(own.ticks().as_deref(), Some("500"));
        let before = own.texts();

        let detail = own.set_bars(hero_name_bars());
        assert_eq!(own.live(), ["1", "true", "true"]);
        assert_eq!(own.ticks().as_deref(), Some("1000"));
        assert_eq!(detail.gameplay, gameplay);
        assert_eq!(detail.performance, performance);

        own.set_bars(DeadlockHpBarConfig {
            hp_value_mode: DeadlockHpValueMode::Hidden,
            ..hero_name_bars()
        });
        assert_eq!(own.live(), ["1", "false", "false"]);

        // Another choice made meanwhile waits for the bars to go off.
        own.set_gameplay(DeadlockGameplayConfig {
            show_health_value: Some(true),
            ..gameplay.clone()
        });
        assert_eq!(own.live(), ["1", "false", "false"]);
        own.set_gameplay(gameplay);

        own.set_bars(DeadlockHpBarConfig::default());
        assert_eq!(own.live(), ["2", "true", "false"]);
        assert_eq!(own.texts(), before);
    }

    #[test]
    fn hp_bars_leave_no_names_numbers_or_ticks_where_there_were_none() {
        let own = OwnBarSettings::new("", "\t\t\"sensitivity\"\t\t\"1.5\"\n");
        let before = own.texts();
        own.set_bars(hero_name_bars());
        assert_eq!(own.live(), ["1", "true", "true"]);
        own.set_bars(DeadlockHpBarConfig::default());
        assert_eq!(own.texts(), before);

        // The same once the game has saved its files over ours.
        own.set_bars(hero_name_bars());
        for path in own.settings_files() {
            let text = fs::read_to_string(&path).unwrap();
            let saved = text.replacen("\t{\n", "\t{\n\t\t\"volume\"\t\t\"0.4\"\n", 1);
            assert_ne!(saved, text);
            fs::write(&path, saved).unwrap();
        }
        own.set_bars(DeadlockHpBarConfig::default());
        assert_eq!(own.live(), ["-", "-", "-"]);
        assert_eq!(own.ticks(), None);
        for path in own.settings_files() {
            let convars = super::super::gameplay::parse_convars_vcfg_text(
                &fs::read_to_string(&path).unwrap(),
            );
            assert_eq!(convars.get("volume").map(String::as_str), Some("0.4"));
            assert!(HP_BAR_KEYS.iter().all(|key| !convars.contains_key(*key)));
        }
    }

    #[test]
    fn a_profile_with_bars_and_other_own_settings_loses_nothing() {
        let own = OwnBarSettings::new(
            "\t\t\"citadel_unit_status_show_health_value\"\t\t\"true\"\n",
            "\t\t\"citadel_unit_status_hero_name_mode\"\t\t\"0\"\n",
        );
        let gameplay = own_names_and_numbers();
        own.set_bars(hero_name_bars());
        own.set_gameplay(gameplay.clone());
        let performance = own.set_ticks(500).performance;
        // Changed in the game while the bars set them.
        for path in own.settings_files() {
            let text = fs::read_to_string(&path).unwrap();
            let changed: String = text
                .split_inclusive('\n')
                .map(|line| {
                    if line.contains(HP_BAR_KEYS[0]) {
                        line.replace("\"1\"", "\"2\"")
                    } else if line.contains(HP_BAR_KEYS[2]) {
                        line.replace("\"true\"", "\"false\"")
                    } else {
                        line.to_string()
                    }
                })
                .collect();
            fs::write(&path, changed).unwrap();
        }
        assert_eq!(own.live(), ["2", "true", "false"]);

        let manifest = profile_dir(&own.data_dir, &own.id)
            .unwrap()
            .join("manifest.json");
        let before = (own.texts(), fs::read_to_string(&manifest).unwrap());
        let detail = own.detail();
        assert_eq!(detail.gameplay, gameplay);
        assert_eq!(detail.performance, performance);
        assert!(detail.hp_bars.enabled);
        assert_eq!(
            (own.texts(), fs::read_to_string(&manifest).unwrap()),
            before
        );

        let detail = own.set_bars(hero_name_bars());
        assert_eq!(own.live(), ["2", "true", "false"]);
        assert_eq!(detail.gameplay, gameplay);
        let detail = own.set_bars(DeadlockHpBarConfig::default());
        assert_eq!(own.live(), ["2", "true", "false"]);
        assert_eq!(own.ticks().as_deref(), Some("500"));
        assert_eq!(detail.gameplay, gameplay);
        assert_eq!(detail.performance, performance);
    }

    #[test]
    fn hp_bars_turned_off_in_mods_give_names_and_numbers_back() {
        let own = OwnBarSettings::new("", "");
        own.set_gameplay(own_names_and_numbers());
        own.set_bars(hero_name_bars());
        let mut manifest = load_manifest(&own.data_dir, &own.id).unwrap();
        assert_eq!(resolve_live_gameplay(&manifest).hero_name_mode, Some(1));
        let bars = manifest
            .mods
            .iter_mut()
            .find(|m| m.id == EXECS_DEADLOCK_HPBARS_MOD_ID)
            .unwrap();
        bars.enabled = false;
        assert_eq!(resolve_live_gameplay(&manifest), own_names_and_numbers());
    }

    #[test]
    fn gameplay_and_crosshair_coexist_on_hero_settings_and_revert_independently() {
        let dir = crate::test_temp_dir();
        let root = setup_deadlock_fixture(&dir, "PGI-1", false);
        let data_dir = dir.join("data");

        let steam_root = dir.join("Steam");
        let app_dir = steam_root.join("userdata").join("12345").join(DEADLOCK_APP);
        let vdf_dir = steam_root.join("userdata").join("12345").join("config");
        let local_cfg = app_dir.join("local").join("cfg");
        let remote_dir = app_dir.join("remote");
        let remote_cfg = remote_dir.join("cfg");
        fs::create_dir_all(&vdf_dir).unwrap();
        fs::create_dir_all(&local_cfg).unwrap();
        fs::create_dir_all(&remote_cfg).unwrap();
        fs::write(
            vdf_dir.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();

        let orig_machine = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_damage_text_cumulative_mode\"\t\t\"0\"\n\t\t\"cl_hud_telemetry_frametime_show\"\t\t\"1\"\n\t}\n}\n";
        let orig_local_uc = "\"config\"\r\n{\r\n\t\"convars\"\r\n\t{\r\n\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\r\n\t\t\"sensitivity\"\t\t\"1.25\"\r\n\t}\r\n}\r\n";
        let orig_remote_uc = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\n\t\t\"sensitivity\"\t\t\"1.25\"\n\t}\n}\n";
        let orig_hero = "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tcrosshair_pip_width = \"2\"\n\t\tmouse_sensitivity = \"1.25\"\n\t\tcancel_with_ability_key = \"false\"\n\t}\n\theroes = \n\t{\n\t}\n}\n";
        fs::write(local_cfg.join("machine_convars.vcfg"), orig_machine).unwrap();
        fs::write(local_cfg.join("user_convars_0_slot0.vcfg"), orig_local_uc).unwrap();
        fs::write(remote_dir.join("user_convars.vcfg"), orig_remote_uc).unwrap();
        fs::write(remote_cfg.join("citadel_hero_settings.lst"), orig_hero).unwrap();

        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        // Enable custom crosshair first.
        set_deadlock_crosshair_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockCrosshairConfig {
                enabled: true,
                pip_width: 4,
                ..DeadlockCrosshairConfig::default()
            },
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();

        // Apply Gameplay overrides across all three file families.
        let detail = set_deadlock_gameplay_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockGameplayConfig {
                mouse_sensitivity: Some(2.1),
                cancel_with_ability_key: Some(true),
                camera_fov: Some(83),
                damage_text_mode: Some(2),
                telemetry_fps_show: Some(2),
                ..DeadlockGameplayConfig::default()
            },
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();

        assert_eq!(detail.gameplay.mouse_sensitivity, Some(2.1));
        assert_eq!(detail.gameplay_status.managed_count, 5);
        assert!(detail.gameplay_status.user_convars_found);
        assert!(detail.gameplay_status.remote_user_convars_found);
        assert!(detail.gameplay_status.has_baseline_backup);

        let hero_both = fs::read_to_string(remote_cfg.join("citadel_hero_settings.lst")).unwrap();
        assert!(hero_both.contains("crosshair_pip_width = \"4\""));
        assert!(hero_both.contains("mouse_sensitivity = \"2.1\""));
        assert!(hero_both.contains("cancel_with_ability_key = \"true\""));

        let local_uc = fs::read_to_string(local_cfg.join("user_convars_0_slot0.vcfg")).unwrap();
        let remote_uc = fs::read_to_string(remote_dir.join("user_convars.vcfg")).unwrap();
        assert!(local_uc.contains("\"citadel_camera_hero_fov\"\t\t\"83\""));
        assert!(local_uc.contains("\"sensitivity\"\t\t\"2.1\""));
        assert!(remote_uc.contains("\"citadel_camera_hero_fov\"\t\t\"83\""));
        assert!(remote_uc.contains("\"sensitivity\"\t\t\"2.1\""));

        let machine = fs::read_to_string(local_cfg.join("machine_convars.vcfg")).unwrap();
        assert!(machine.contains("\"citadel_damage_text_cumulative_mode\"\t\t\"2\""));
        assert!(machine.contains("\"cl_hud_telemetry_frametime_show\"\t\t\"2\""));

        // Clear Gameplay while Crosshair stays active: Gameplay keys restore, Crosshair stays.
        let cleared = set_deadlock_gameplay_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockGameplayConfig::default(),
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(cleared.gameplay_status.managed_count, 0);

        let hero_after_clear =
            fs::read_to_string(remote_cfg.join("citadel_hero_settings.lst")).unwrap();
        assert!(hero_after_clear.contains("crosshair_pip_width = \"4\""));
        assert!(hero_after_clear.contains("mouse_sensitivity = \"1.25\""));
        assert!(hero_after_clear.contains("cancel_with_ability_key = \"false\""));
        assert_eq!(
            fs::read_to_string(local_cfg.join("user_convars_0_slot0.vcfg")).unwrap(),
            orig_local_uc
        );
        assert_eq!(
            fs::read_to_string(remote_dir.join("user_convars.vcfg")).unwrap(),
            orig_remote_uc
        );
        assert_eq!(
            fs::read_to_string(local_cfg.join("machine_convars.vcfg")).unwrap(),
            orig_machine
        );

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn binds_config_projects_to_keybinds_user_keys_and_machine_convars_and_reverts() {
        let dir = crate::test_temp_dir();
        let root = setup_deadlock_fixture(&dir, "PGI-1", false);
        let data_dir = dir.join("data");

        let steam_root = dir.join("Steam");
        let app_dir = steam_root.join("userdata").join("12345").join(DEADLOCK_APP);
        let vdf_dir = steam_root.join("userdata").join("12345").join("config");
        let local_cfg = app_dir.join("local").join("cfg");
        let remote_dir = app_dir.join("remote");
        let remote_cfg = remote_dir.join("cfg");
        fs::create_dir_all(&vdf_dir).unwrap();
        fs::create_dir_all(&local_cfg).unwrap();
        fs::create_dir_all(&remote_cfg).unwrap();
        fs::write(
            vdf_dir.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();

        let orig_kb = "\"KeyBindings\"\n{\n\t\"Name\"\t\t\"DEFAULT\"\n\t\"Version\"\t\t\"1\"\n\t\"Keys\"\n\t{\n\t\t\"Ability1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"1\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t\t\"AbilityQuickCastMode1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"0\"\n\t\t}\n\t}\n}\n";
        let orig_local_uk = "\"config\"\r\n{\r\n\t\"bindings\"\r\n\t{\r\n\t\t\"F7\"\t\t\"toggleconsole\"\r\n\t}\r\n}\r\n";
        let orig_remote_uk =
            "\"config\"\n{\n\t\"bindings\"\n\t{\n\t\t\"F7\"\t\t\"toggleconsole\"\n\t}\n}\n";
        let orig_machine = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"cl_citadel_quickcast_ability1\"\t\t\"0\"\n\t}\n}\n";
        fs::write(remote_cfg.join("citadelkeys_personal.lst"), orig_kb).unwrap();
        fs::write(local_cfg.join("user_keys_0_slot0.vcfg"), orig_local_uk).unwrap();
        fs::write(remote_dir.join("user_keys.vcfg"), orig_remote_uk).unwrap();
        fs::write(local_cfg.join("machine_convars.vcfg"), orig_machine).unwrap();

        let lib = create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new())
            .unwrap();
        let id = lib.active_profile_id.unwrap();

        let mut actions = BTreeMap::new();
        actions.insert(
            "Ability1".to_string(),
            super::super::binds::DeadlockActionBind {
                key: "Q".to_string(),
                modifier: None,
                key2: Some("MOUSE5".to_string()),
                modifier2: None,
            },
        );
        let mut console_binds = BTreeMap::new();
        console_binds.insert("F8".to_string(), "disconnect".to_string());

        let detail = set_deadlock_binds_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockBindsConfig {
                actions,
                ability_quick_cast_1: Some(3),
                console_binds,
                ..Default::default()
            },
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.binds_status.managed_count, 3);
        assert!(detail.binds_status.keybinds_file_found);
        assert!(detail.binds_status.user_keys_found);
        assert!(detail.binds_status.remote_user_keys_found);
        assert!(detail.binds_status.has_baseline_backup);

        let kb_after = fs::read_to_string(remote_cfg.join("citadelkeys_personal.lst")).unwrap();
        assert!(kb_after.contains("\"Key\"\t\t\"Q\""));
        assert!(kb_after.contains("\"Key2\"\t\t\"MOUSE5\""));
        assert!(kb_after.contains("\"Key\"\t\t\"3\""));
        assert!(fs::read_to_string(local_cfg.join("user_keys_0_slot0.vcfg"))
            .unwrap()
            .contains("\"F8\"\t\t\"disconnect\""));
        assert!(fs::read_to_string(remote_dir.join("user_keys.vcfg"))
            .unwrap()
            .contains("\"F8\"\t\t\"disconnect\""));
        assert!(fs::read_to_string(local_cfg.join("machine_convars.vcfg"))
            .unwrap()
            .contains("\"cl_citadel_quickcast_ability1\"\t\t\"3\""));

        // Revert to Stock restores all files byte-exact.
        let reverted = set_deadlock_binds_config_in(
            &data_dir,
            &root,
            &id,
            DeadlockBindsConfig::default(),
            std::slice::from_ref(&steam_root),
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(reverted.binds_status.managed_count, 0);
        assert_eq!(
            fs::read_to_string(remote_cfg.join("citadelkeys_personal.lst")).unwrap(),
            orig_kb
        );
        assert_eq!(
            fs::read_to_string(local_cfg.join("user_keys_0_slot0.vcfg")).unwrap(),
            orig_local_uk
        );
        assert_eq!(
            fs::read_to_string(remote_dir.join("user_keys.vcfg")).unwrap(),
            orig_remote_uk
        );
        assert_eq!(
            fs::read_to_string(local_cfg.join("machine_convars.vcfg")).unwrap(),
            orig_machine
        );

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn apply_setup_import_creates_profile_with_mods_crosshair_gameplay_binds_and_cfg() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(dir, "6895", false);

        let pack_dir = dir.join("community-pack");
        fs::create_dir_all(&pack_dir).unwrap();
        let mut files_a = BTreeMap::new();
        files_a.insert("materials/a.txt".to_string(), b"aaa".to_vec());
        let mut files_b = BTreeMap::new();
        files_b.insert("materials/b.txt".to_string(), b"bbb".to_vec());
        let vpk_a = write_vpk_v2(&files_a);
        let vpk_b = write_vpk_v2(&files_b);
        fs::write(pack_dir.join("pak01_dir.vpk"), &vpk_a).unwrap();
        fs::write(pack_dir.join("pak02_dir.vpk"), &vpk_b).unwrap();
        fs::write(
            pack_dir.join("mods.txt"),
            "pak01_dir.vpk = First Mod\npak02_dir.vpk = Second Mod\n",
        )
        .unwrap();
        fs::write(
            pack_dir.join("citadel_hero_settings.lst"),
            "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tmouse_sensitivity = 1.75\n\t\tcrosshair_pip_width = 4\n\t\tcrosshair_color_r = 0\n\t\tcrosshair_color_g = 255\n\t\tcrosshair_color_b = 0\n\t}\n}\n",
        )
        .unwrap();
        fs::write(
            pack_dir.join("citadelkeys_personal.lst"),
            "\"KeyBindings\"\n{\n\t\"Name\"\t\t\"DEFAULT\"\n\t\"Version\"\t\t\"1\"\n\t\"Keys\"\n\t{\n\t\t\"Ability1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"E\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t}\n}\n",
        )
        .unwrap();
        fs::write(pack_dir.join("autoexec.cfg"), "fps_max 240\n").unwrap();

        let staged = super::super::importers::inspect_deadlock_setup_path_in(
            &data_dir,
            Some(&root),
            &pack_dir,
        )
        .unwrap();

        let mods: Vec<_> = staged
            .review
            .mods
            .iter()
            .enumerate()
            .map(|(idx, entry)| {
                (
                    staged.staged_mods.get(&entry.key).unwrap().clone(),
                    idx == 0, // enable first mod, keep second disabled
                )
            })
            .collect();

        let result = apply_deadlock_setup_import_in(
            &data_dir,
            &root,
            DeadlockSetupImportCommit {
                target: DeadlockSetupImportTarget::CreateNew {
                    name: "Imported Pack".to_string(),
                    activate: true,
                },
                mods,
                downloaded_mods: 0,
                skipped_mods: Vec::new(),
                crosshair: staged.review.crosshair.clone(),
                perf_patch: staged
                    .review
                    .perf_review
                    .as_ref()
                    .map(|r| (r.overrides_patch.clone(), r.extra_convars.clone())),
                gameplay: staged.review.gameplay.clone(),
                binds: staged.review.binds.clone(),
                cfg_files: staged.review.cfg_files.clone(),
            },
            &[],
            Vec::<String>::new(),
        )
        .unwrap();

        assert_eq!(result.detail.name, "Imported Pack");
        assert_eq!(
            result.library.active_profile_id.as_deref(),
            Some(result.detail.id.as_str())
        );
        assert_eq!(result.imported_mods, 2);
        assert_eq!(result.detail.mods.len(), 2);
        assert_eq!(result.detail.mods[0].name, "First Mod");
        assert!(result.detail.mods[0].enabled);
        assert_eq!(result.detail.mods[1].name, "Second Mod");
        assert!(!result.detail.mods[1].enabled);
        assert!(result.detail.crosshair.enabled);
        assert_eq!(result.detail.crosshair.color, "#00FF00");
        assert_eq!(result.detail.gameplay.mouse_sensitivity, Some(1.75));
        assert_eq!(
            result.detail.binds.actions.get("Ability1").unwrap().key,
            "E"
        );
        assert!(root.join("game/citadel/addons/pak01_dir.vpk").is_file());
        assert!(!root.join("game/citadel/addons/pak02_dir.vpk").exists());
        assert!(root.join("game/citadel/cfg/autoexec.cfg").is_file());
    }

    #[test]
    fn failed_setup_import_leaves_the_active_profile_unchanged() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let data_dir = dir.join("data");
        let root = setup_deadlock_fixture(dir, "6895", false);
        let import = |target, cfg_files: &[(&str, &str)], fov| {
            apply_deadlock_setup_import_in(
                &data_dir,
                &root,
                DeadlockSetupImportCommit {
                    target,
                    mods: Vec::new(),
                    downloaded_mods: 0,
                    skipped_mods: Vec::new(),
                    crosshair: None,
                    perf_patch: None,
                    gameplay: Some(DeadlockGameplayConfig {
                        camera_fov: Some(fov),
                        ..Default::default()
                    }),
                    binds: None,
                    cfg_files: cfg_files
                        .iter()
                        .map(|(path, text)| DeadlockImportCfgEntry {
                            path: path.to_string(),
                            text: text.to_string(),
                            line_count: 1,
                        })
                        .collect(),
                },
                &[],
                Vec::<String>::new(),
            )
        };
        let id = import(
            DeadlockSetupImportTarget::CreateNew {
                name: "Main".to_string(),
                activate: true,
            },
            &[("autoexec.cfg", "fps_max 240\n")],
            78,
        )
        .unwrap()
        .detail
        .id;
        let profile = profile_dir(&data_dir, &id).unwrap();
        let manifest = fs::read_to_string(profile.join("manifest.json")).unwrap();

        let addons = root.join("game/citadel/addons");
        fs::remove_dir_all(&addons).unwrap();
        fs::write(&addons, "").unwrap();
        assert!(import(
            DeadlockSetupImportTarget::ActiveProfile,
            &[
                ("autoexec.cfg", "fps_max 60\n"),
                ("extra.cfg", "fps_max 30\n"),
                ("autoexec.cfg", "fps_max 10\n"),
            ],
            88,
        )
        .is_err());

        assert_eq!(
            fs::read_to_string(profile.join("manifest.json")).unwrap(),
            manifest
        );
        assert_eq!(
            fs::read_to_string(profile.join("cfg/autoexec.cfg")).unwrap(),
            "fps_max 240\n"
        );
        assert!(!profile.join("cfg/extra.cfg").exists());
    }

    fn project_with_mods(
        data_dir: &Path,
        root: &Path,
        mods: Vec<DeadlockModRecord>,
        process_names: impl FnMut() -> Vec<&'static str>,
    ) -> Result<(), ProfileError> {
        let mut target = load_manifest(
            data_dir,
            load_index(data_dir)
                .unwrap()
                .active_profile_id
                .as_deref()
                .unwrap(),
        )
        .unwrap();
        target.mods = mods;
        project_live_deadlock_with(data_dir, root, None, &target, &[], process_names)
    }

    #[test]
    fn projection_stops_when_deadlock_starts_during_the_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let root = setup_deadlock_fixture(tmp.path(), "6895", false);
        create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new()).unwrap();
        let bytes = b"mod".to_vec();
        let sha = store_blob_and_index(&data_dir, &bytes, &[]).unwrap();
        let record = DeadlockModRecord {
            id: "mod".to_string(),
            name: "Mod".to_string(),
            author: None,
            version: None,
            built_for_client: None,
            source: DeadlockModSource::HitsoundPack,
            enabled: true,
            blob_sha256: sha,
            bytes: bytes.len() as u64,
            files_count: 0,
            original_name: "mod.vpk".to_string(),
            installed_at: 0,
        };
        let addons = root.join("game/citadel/addons");
        let stale = addons.join("pak02_dir.vpk");
        fs::write(&stale, "stale").unwrap();

        let copied = addons.join("pak01_dir.vpk");
        let result = project_with_mods(&data_dir, &root, vec![record], || {
            if copied.exists() {
                vec!["deadlock.exe"]
            } else {
                Vec::new()
            }
        });

        assert!(result.is_err());
        assert!(stale.exists());
    }

    #[cfg(unix)]
    #[test]
    fn projection_reports_an_old_slot_it_cannot_remove() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let root = setup_deadlock_fixture(tmp.path(), "6895", false);
        create_deadlock_profile_in(&data_dir, &root, "Main", true, Vec::<String>::new()).unwrap();
        let addons = root.join("game/citadel/addons");
        fs::write(addons.join("pak01_dir.vpk"), "stale").unwrap();

        fs::set_permissions(&addons, fs::Permissions::from_mode(0o555)).unwrap();
        let result = project_with_mods(&data_dir, &root, Vec::new(), Vec::new);
        fs::set_permissions(&addons, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(result, Err(ProfileError::Io(msg)) if msg.contains("pak01_dir.vpk")));
    }

    fn no_processes() -> Vec<String> {
        Vec::new()
    }

    fn hand_mod(title: &str) -> Vec<u8> {
        make_vpk(
            title,
            "panorama/styles/top.vcss_c",
            title.as_bytes(),
            "6895",
        )
    }

    struct KeepFixture {
        _tmp: tempfile::TempDir,
        data_dir: PathBuf,
        root: PathBuf,
    }

    impl KeepFixture {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let data_dir = tmp.path().join("data");
            let root = setup_deadlock_fixture(tmp.path(), "PGI_A", false);
            Self {
                _tmp: tmp,
                data_dir,
                root,
            }
        }

        fn pak(&self, slot: u8) -> PathBuf {
            self.root
                .join("game/citadel/addons")
                .join(format_pak_slot_name(slot))
        }

        fn drop_in(&self, slot: u8, title: &str) {
            fs::write(self.pak(slot), hand_mod(title)).unwrap();
        }

        /// What is in the game folder, by slot.
        fn live(&self) -> Vec<(u8, String)> {
            scan_live_addon_slots(&self.root)
                .unwrap()
                .into_iter()
                .map(|(slot, _, path)| (slot, inspect_vpk_file(&path).unwrap().title.unwrap()))
                .collect()
        }

        fn create(&self, name: &str) -> DeadlockLibrary {
            create_deadlock_profile_in(&self.data_dir, &self.root, name, true, no_processes())
                .unwrap()
        }

        fn switch(&self, id: &str) -> DeadlockLibrary {
            switch_deadlock_profile_with_steam_in(
                &self.data_dir,
                &self.root,
                id,
                &[],
                no_processes(),
            )
            .unwrap()
        }

        fn install(&self, id: &str, title: &str) -> DeadlockProfileDetail {
            install_deadlock_mod_bytes_in(
                &self.data_dir,
                &self.root,
                id,
                &format!("{title}.vpk"),
                &hand_mod(title),
                DeadlockModSource::Local {
                    file_name: format!("{title}.vpk"),
                },
                no_processes(),
            )
            .unwrap()
        }

        fn delete(&self, id: &str) {
            delete_deadlock_profile_in(&self.data_dir, &self.root, id, no_processes()).unwrap();
        }

        /// A profile's mods in order, with whether each is on.
        fn mods(&self, id: &str) -> Vec<(String, bool)> {
            let manifest = load_manifest(&self.data_dir, id).unwrap();
            let mods = manifest.mods.into_iter();
            mods.map(|m| (m.name, m.enabled)).collect()
        }
    }

    fn profile_id(library: &DeadlockLibrary, name: &str) -> String {
        let found = library.profiles.iter().find(|p| p.name == name);
        found.unwrap().id.clone()
    }

    fn slots(titles: &[&str]) -> Vec<(u8, String)> {
        (1..).zip(titles.iter().map(|t| t.to_string())).collect()
    }

    fn listed(mods: &[(&str, bool)]) -> Vec<(String, bool)> {
        mods.iter().map(|(n, on)| (n.to_string(), *on)).collect()
    }

    fn kept_in(count: usize, profile_name: &str, new_profile: bool) -> Option<DeadlockKeptMods> {
        Some(DeadlockKeptMods {
            count,
            profile_name: profile_name.to_string(),
            new_profile,
        })
    }

    #[test]
    fn first_empty_profile_saves_the_mods_already_in_the_game() {
        let fx = KeepFixture::new();
        fx.drop_in(1, "One");
        fx.drop_in(2, "Two");
        fs::write(fx.root.join("game/citadel/cfg/autoexec.cfg"), "fps_max 1\n").unwrap();

        let library = fx.create("Main");

        assert_eq!(library.kept_mods, kept_in(2, "Previous setup", true));
        assert_eq!(
            library.active_profile_id,
            Some(profile_id(&library, "Main"))
        );
        assert!(fx.live().is_empty());

        let library = fx.switch(&profile_id(&library, "Previous setup"));
        assert_eq!(library.kept_mods, None);
        assert_eq!(fx.live(), slots(&["One", "Two"]));
        assert_eq!(
            fs::read_to_string(fx.root.join("game/citadel/cfg/autoexec.cfg")).unwrap(),
            "fps_max 1\n"
        );
    }

    #[test]
    fn a_mod_updated_in_the_game_folder_is_no_longer_called_old() {
        const TOP_BAR: &str = "panorama/layout/citadel_hud_top_bar_player.vxml_c";
        let layout = |ids: &[&str]| {
            let page = super::super::vpk_meta::tests::sample_vxml_with_ids(ids);
            write_vpk_v2(&BTreeMap::from([(TOP_BAR.into(), page)]))
        };
        let fx = KeepFixture::new();
        let stock = fx.root.join("game/citadel/pak01_dir.vpk");
        fs::write(stock, layout(&["HeroBadge", "NewPanel"])).unwrap();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "Other");
        install_deadlock_mod_bytes_in(
            &fx.data_dir,
            &fx.root,
            &main,
            "Top bar.vpk",
            &layout(&["HeroBadge"]),
            DeadlockModSource::Local {
                file_name: "Top bar.vpk".into(),
            },
            no_processes(),
        )
        .unwrap();
        let old = || {
            let detail =
                load_deadlock_profile_detail_with_steam_in(&fx.data_dir, &fx.root, &main, &[]);
            let mods = detail.unwrap().mods.into_iter();
            mods.map(|m| !m.layout_issues.is_empty())
                .collect::<Vec<_>>()
        };
        assert_eq!(old(), [false, true]);
        fs::write(fx.pak(2), layout(&["HeroBadge", "NewPanel"])).unwrap();
        assert_eq!(old(), [false, false]);
    }

    #[test]
    fn an_empty_addons_folder_saves_no_previous_setup() {
        let fx = KeepFixture::new();
        let library = fx.create("Main");
        assert_eq!(library.kept_mods, None);
        assert_eq!(library.profiles.len(), 1);
    }

    #[test]
    fn a_profile_that_is_not_switched_to_leaves_the_game_folder_alone() {
        let fx = KeepFixture::new();
        fx.drop_in(1, "One");
        let library =
            create_deadlock_profile_in(&fx.data_dir, &fx.root, "Later", false, no_processes())
                .unwrap();
        assert_eq!(library.kept_mods, None);
        assert_eq!(library.profiles.len(), 1);
        assert_eq!(fx.live(), slots(&["One"]));
    }

    #[test]
    fn importing_into_a_new_active_profile_saves_the_mods_already_in_the_game() {
        let fx = KeepFixture::new();
        fx.drop_in(1, "One");
        let result = apply_deadlock_setup_import_in(
            &fx.data_dir,
            &fx.root,
            empty_import(DeadlockSetupImportTarget::CreateNew {
                name: "Imported".into(),
                activate: true,
            }),
            &[],
            no_processes(),
        )
        .unwrap();
        assert_eq!(result.library.kept_mods, kept_in(1, "Previous setup", true));
        assert_eq!(result.library.profiles.len(), 2);
        assert!(fx.live().is_empty());
        let previous = profile_id(&result.library, "Previous setup");
        assert_eq!(fx.mods(&previous), listed(&[("One", true)]));
    }

    #[test]
    fn importing_into_the_active_profile_keeps_hand_added_mods() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.drop_in(1, "Mine");
        let result = apply_deadlock_setup_import_in(
            &fx.data_dir,
            &fx.root,
            empty_import(DeadlockSetupImportTarget::ActiveProfile),
            &[],
            no_processes(),
        )
        .unwrap();
        assert_eq!(result.library.kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.mods(&main), listed(&[("Mine", true)]));
        assert_eq!(fx.live(), slots(&["Mine"]));
    }

    #[test]
    fn installing_a_mod_found_in_the_game_folder_lists_it_once() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.drop_in(5, "Mine");
        fx.drop_in(6, "Other");
        let detail = fx.install(&main, "Mine");
        assert_eq!(detail.kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.mods(&main), listed(&[("Mine", true), ("Other", true)]));
        let mods = load_manifest(&fx.data_dir, &main).unwrap().mods;
        assert!(matches!(mods[0].source, DeadlockModSource::Local { .. }));
        assert_eq!(fx.live(), slots(&["Mine", "Other"]));

        fx.drop_in(3, "Third");
        assert_eq!(fx.install(&main, "Third").kept_mods, None);
        assert_eq!(fx.live(), slots(&["Mine", "Other", "Third"]));
    }

    #[test]
    fn importing_the_mods_in_the_game_folder_lists_them_once_with_their_details() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        // More than half the limit, so counting them twice would go over it.
        let titles: Vec<String> = (1..=60).map(|n| format!("Mod {n:02}")).collect();
        let mut commit = empty_import(DeadlockSetupImportTarget::ActiveProfile);
        for (slot, title) in (1..).zip(&titles) {
            fx.drop_in(slot, title);
            commit.mods.push((imported_mod(title), true));
        }
        let result = apply_deadlock_setup_import_in(
            &fx.data_dir,
            &fx.root,
            commit.clone(),
            &[],
            no_processes(),
        )
        .unwrap();
        assert_eq!(result.library.kept_mods, None);
        assert_eq!(result.applied_sections, vec!["Mods (60)".to_string()]);
        let mods = load_manifest(&fx.data_dir, &main).unwrap().mods;
        assert_eq!(mods.len(), 60);
        assert!(mods.iter().all(|m| m.author.as_deref() == Some("Maker")));
        assert_eq!(fx.live().len(), 60);

        // Importing them again changes nothing.
        apply_deadlock_setup_import_in(&fx.data_dir, &fx.root, commit, &[], no_processes())
            .unwrap();
        assert_eq!(fx.mods(&main).len(), 60);
    }

    #[test]
    fn retrying_a_failed_import_does_not_save_its_own_mods() {
        let fx = KeepFixture::new();
        let mut commit = empty_import(DeadlockSetupImportTarget::CreateNew {
            name: "Imported".into(),
            activate: true,
        });
        commit.mods.push((imported_mod("One"), true));
        commit.mods.push((imported_mod("Two"), true));
        let import = || {
            apply_deadlock_setup_import_in(
                &fx.data_dir,
                &fx.root,
                commit.clone(),
                &[],
                no_processes(),
            )
        };

        let blocker = fx.root.join("game/citadel/addons/pak02_dir.vpk");
        fs::create_dir_all(blocker.join("in the way")).unwrap();
        import().unwrap_err();
        assert!(fx.live().is_empty());

        fs::remove_dir_all(&blocker).unwrap();
        let result = import().unwrap();
        assert_eq!(result.library.kept_mods, None);
        assert_eq!(result.library.profiles.len(), 1);
        assert_eq!(fx.live(), slots(&["One", "Two"]));
    }

    fn imported_mod(title: &str) -> StagedImportModPayload {
        let bytes = hand_mod(title);
        let mut info = inspect_vpk_bytes(&bytes).unwrap();
        info.author = None;
        StagedImportModPayload {
            mod_key: title.to_string(),
            display_name: title.to_string(),
            author: Some("Maker".into()),
            source: DeadlockModSource::Local {
                file_name: format!("{title}.vpk"),
            },
            vpks: vec![DeadlockStagedVpk {
                entry: DeadlockArchiveVpkEntry {
                    archive_path: format!("{title}.vpk"),
                    title: title.to_string(),
                    bytes: bytes.len() as u64,
                    files_count: info.entry_count,
                    built_for_client: None,
                },
                payload: DeadlockStagedSource::Bytes(bytes),
                info,
            }],
        }
    }

    #[test]
    fn mods_in_another_deadlock_folder_do_not_turn_the_profile_off() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");

        let moved = tempfile::tempdir().unwrap();
        let root = setup_deadlock_fixture(moved.path(), "PGI_A", false);
        fs::write(
            root.join("game/citadel/addons/pak01_dir.vpk"),
            hand_mod("Mine"),
        )
        .unwrap();
        switch_deadlock_profile_with_steam_in(&fx.data_dir, &root, &main, &[], no_processes())
            .unwrap();
        assert_eq!(fx.mods(&main), listed(&[("One", true), ("Mine", true)]));
    }

    #[test]
    fn a_mod_added_while_others_are_being_copied_is_not_removed() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let second = profile_id(&fx.create("Second"), "Second");

        let target = load_manifest(&fx.data_dir, &main).unwrap();
        let checks = std::cell::Cell::new(0);
        project_live_deadlock_with(&fx.data_dir, &fx.root, None, &target, &[], || {
            checks.set(checks.get() + 1);
            if checks.get() == 2 {
                fx.drop_in(7, "Late");
            }
            no_processes()
        })
        .unwrap();
        assert_eq!(fx.live(), vec![(1, "One".into()), (7, "Late".into())]);

        assert_eq!(fx.switch(&main).kept_mods, kept_in(1, "Second", false));
        assert_eq!(fx.mods(&second), listed(&[("Late", true)]));
    }

    #[test]
    fn a_listed_mod_whose_stored_copy_is_gone_is_saved_from_the_game_folder() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let sha = sha256_hex(&hand_mod("One"));
        let blob = deadlock_blobs_dir(&fx.data_dir).join(format!("{sha}.vpk"));
        fs::remove_file(&blob).unwrap();
        assert_eq!(fx.switch(&main).kept_mods, None);
        assert!(blob.is_file());
        assert_eq!(fx.mods(&main), listed(&[("One", true)]));
    }

    fn empty_import(target: DeadlockSetupImportTarget) -> DeadlockSetupImportCommit {
        DeadlockSetupImportCommit {
            target,
            mods: Vec::new(),
            downloaded_mods: 0,
            skipped_mods: Vec::new(),
            crosshair: None,
            perf_patch: None,
            gameplay: None,
            binds: None,
            cfg_files: Vec::new(),
        }
    }

    #[test]
    fn hand_added_mods_stay_with_the_profile_being_left() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "Installed");
        fx.drop_in(7, "Mine");

        let library = fx.create("Second");
        assert_eq!(library.kept_mods, kept_in(1, "Main", false));
        assert_eq!(library.profiles.len(), 2);
        assert!(fx.live().is_empty());
        assert!(fx.mods(&profile_id(&library, "Second")).is_empty());
        assert_eq!(
            fx.mods(&main),
            listed(&[("Installed", true), ("Mine", true)])
        );

        assert_eq!(fx.switch(&main).kept_mods, None);
        assert_eq!(fx.live(), slots(&["Installed", "Mine"]));
    }

    #[test]
    fn a_mod_only_another_profile_has_joins_the_active_one() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "Shared");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.drop_in(1, "Shared");

        let library = fx.switch(&main);
        assert_eq!(library.kept_mods, kept_in(1, "Second", false));
        assert_eq!(fx.mods(&second), listed(&[("Shared", true)]));
        assert_eq!(fx.mods(&main), listed(&[("Shared", true)]));
    }

    #[test]
    fn changing_the_active_profile_keeps_hand_added_mods() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.drop_in(3, "Mine");

        let detail = fx.install(&main, "Installed");
        assert_eq!(detail.kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.live(), slots(&["Mine", "Installed"]));
        assert_eq!(fx.install(&main, "Another").kept_mods, None);

        fx.drop_in(9, "Late");
        let first = detail.mods[0].id.clone();
        let detail = set_deadlock_mod_enabled_in(
            &fx.data_dir,
            &fx.root,
            &main,
            &first,
            false,
            no_processes(),
        )
        .unwrap();
        assert_eq!(detail.kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.live(), slots(&["Installed", "Another", "Late"]));
    }

    #[test]
    fn changing_another_profile_does_not_touch_hand_added_mods() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.drop_in(1, "Mine");

        assert_eq!(fx.install(&main, "Installed").kept_mods, None);
        assert_eq!(fx.mods(&main), listed(&[("Installed", true)]));
        assert!(fx.mods(&second).is_empty());
        assert_eq!(fx.live(), slots(&["Mine"]));
    }

    #[test]
    fn a_replaced_mod_gives_up_its_place_and_is_turned_off() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        fx.install(&main, "Two");
        fx.drop_in(1, "Mine");

        assert_eq!(
            fx.switch(&main).kept_mods,
            kept_in(1, "Main", false),
            "applying the active profile again also saves first"
        );
        assert_eq!(
            fx.mods(&main),
            listed(&[("Mine", true), ("One", false), ("Two", true)])
        );
        assert_eq!(fx.live(), slots(&["Mine", "Two"]));
    }

    #[test]
    fn moving_mods_by_hand_does_not_duplicate_or_turn_them_off() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        fx.install(&main, "Two");
        fs::rename(fx.pak(1), fx.pak(5)).unwrap();
        assert_eq!(fx.switch(&main).kept_mods, None);
        assert_eq!(fx.live(), slots(&["One", "Two"]));

        fs::rename(fx.pak(1), fx.pak(5)).unwrap();
        fx.drop_in(1, "Mine");
        assert_eq!(fx.switch(&main).kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.live(), slots(&["Mine", "One", "Two"]));
    }

    #[test]
    fn two_copies_of_one_hand_added_mod_are_kept_once() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.drop_in(1, "Mine");
        fx.drop_in(4, "Mine");
        assert_eq!(fx.switch(&main).kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.live(), slots(&["Mine"]));
    }

    #[test]
    fn reordering_keeps_mods_the_new_order_does_not_know_about() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let mods = fx.install(&main, "Two").mods;
        fx.drop_in(1, "Mine");
        fx.drop_in(8, "Late");

        let order = vec![mods[1].id.clone(), mods[0].id.clone()];
        let detail =
            reorder_deadlock_mods_in(&fx.data_dir, &fx.root, &main, &order, no_processes())
                .unwrap();
        assert_eq!(detail.kept_mods, kept_in(2, "Main", false));
        assert_eq!(
            fx.mods(&main),
            listed(&[
                ("Two", true),
                ("Mine", true),
                ("One", false),
                ("Late", true)
            ])
        );

        let incomplete = vec![mods[1].id.clone()];
        assert!(reorder_deadlock_mods_in(
            &fx.data_dir,
            &fx.root,
            &main,
            &incomplete,
            no_processes()
        )
        .is_err());
    }

    #[test]
    fn several_switches_and_an_order_are_one_change() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        fx.install(&main, "Two");
        let mods = fx.install(&main, "Three").mods;
        let ids: Vec<String> = mods.iter().map(|m| m.id.clone()).collect();
        let switch = |at: usize, enabled| DeadlockModSwitch {
            id: ids[at].clone(),
            enabled,
        };
        let set = |switches: &[DeadlockModSwitch], order: Option<&[String]>, names: &[&str]| {
            let names = names.to_vec();
            set_deadlock_mods_in(&fx.data_dir, &fx.root, &main, switches, order, names)
        };
        let order = [ids[2].clone(), ids[0].clone(), ids[1].clone()];
        set(&[switch(0, false), switch(2, true)], Some(&order), &[]).unwrap();
        let changed = listed(&[("Three", true), ("One", false), ("Two", true)]);
        assert_eq!(fx.mods(&main), changed);
        assert_eq!(fx.live(), slots(&["Three", "Two"]));

        let unknown = DeadlockModSwitch {
            id: "gone".into(),
            enabled: false,
        };
        let twice = [ids[0].clone(), ids[0].clone(), ids[1].clone()];
        let on = [switch(0, true)];
        assert!(set(&[switch(0, true), unknown], None, &[]).is_err());
        assert!(set(&on, Some(&order[..2]), &[]).is_err());
        assert!(set(&on, Some(&twice), &[]).is_err());
        let running = set(&on, None, &["deadlock.exe"]);
        assert!(matches!(running, Err(ProfileError::DeadlockRunning)));
        assert_eq!(fx.mods(&main), changed);
        assert_eq!(fx.live(), slots(&["Three", "Two"]));
    }

    #[test]
    fn mod_checks_keep_slot_order_and_refuse_a_damaged_later_copy() {
        let fx = KeepFixture::new();
        let names = ["One", "Two", "Three", "Four", "Five", "Six"];
        for (slot, name) in (1..).zip(names) {
            fx.drop_in(slot, name);
        }
        let library =
            capture_deadlock_profile_in(&fx.data_dir, &fx.root, &[], "Main", no_processes())
                .unwrap();
        let main = library.active_profile_id.unwrap();
        let mods = load_manifest(&fx.data_dir, &main).unwrap().mods;
        let order: Vec<_> = mods.iter().rev().map(|m| m.id.clone()).collect();
        let reverse =
            || reorder_deadlock_mods_in(&fx.data_dir, &fx.root, &main, &order, no_processes());
        let last = blob_path(&fx.data_dir, &mods[0].blob_sha256).unwrap();
        let mut bytes = fs::read(&last).unwrap();
        bytes[0] ^= 1;
        fs::write(&last, &bytes).unwrap();
        let before = files_under(&fx.root);
        assert!(
            matches!(reverse(), Err(ProfileError::Io(message)) if message.contains("checksum"))
        );
        assert_eq!(files_under(&fx.root), before);
        assert_eq!(load_manifest(&fx.data_dir, &main).unwrap().mods, mods);

        bytes[0] ^= 1;
        fs::write(&last, bytes).unwrap();
        reverse().unwrap();
        assert_eq!(
            fx.live(),
            slots(&["Six", "Five", "Four", "Three", "Two", "One"])
        );
    }

    #[test]
    fn a_change_of_several_mods_that_fails_puts_everything_back() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let mods = fx.install(&main, "Two").mods;
        let order = [mods[1].id.clone(), mods[0].id.clone()];
        set_deadlock_mod_enabled_in(
            &fx.data_dir,
            &fx.root,
            &main,
            &mods[1].id,
            false,
            no_processes(),
        )
        .unwrap();
        let before = files_under(&fx.root);
        let switches = [DeadlockModSwitch {
            id: mods[1].id.clone(),
            enabled: true,
        }];
        let set = || {
            set_deadlock_mods_in(
                &fx.data_dir,
                &fx.root,
                &main,
                &switches,
                Some(&order),
                no_processes(),
            )
        };

        let blob = blob_path(&fx.data_dir, &mods[0].blob_sha256).unwrap();
        let whole = fs::read(&blob).unwrap();
        fs::write(&blob, b"damaged").unwrap();
        assert!(set().is_err());
        assert_eq!(files_under(&fx.root), before);
        assert_eq!(fx.mods(&main), listed(&[("One", true), ("Two", false)]));

        fs::write(&blob, whole).unwrap();
        set().unwrap();
        assert_eq!(fx.live(), slots(&["Two", "One"]));
    }

    #[test]
    fn a_mod_that_cannot_be_saved_stops_the_change() {
        let fx = KeepFixture::new();
        fx.drop_in(1, "Fine");
        fs::write(fx.pak(2), "not a vpk").unwrap();

        let failed =
            create_deadlock_profile_in(&fx.data_dir, &fx.root, "Main", true, no_processes());
        assert!(matches!(failed, Err(ProfileError::Io(msg)) if msg.contains("pak02_dir.vpk")));
        let library = load_deadlock_library_in(&fx.data_dir, &fx.root).unwrap();
        assert!(library.profiles.is_empty());
        assert!(fx.pak(1).exists());

        fs::remove_file(fx.pak(2)).unwrap();
        let main = profile_id(&fx.create("Main"), "Main");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.drop_in(1, "Fine too");
        fs::write(fx.pak(2), "not a vpk").unwrap();
        let failed = switch_deadlock_profile_with_steam_in(
            &fx.data_dir,
            &fx.root,
            &main,
            &[],
            no_processes(),
        );
        assert!(matches!(failed, Err(ProfileError::Io(msg)) if msg.contains("pak02_dir.vpk")));
        let library = load_deadlock_library_in(&fx.data_dir, &fx.root).unwrap();
        assert_eq!(library.active_profile_id, Some(second.clone()));
        assert!(fx.mods(&second).is_empty());
        assert!(fx.pak(1).exists());
        assert_eq!(fs::read_to_string(fx.pak(2)).unwrap(), "not a vpk");
    }

    #[test]
    fn nothing_is_saved_while_deadlock_runs() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.drop_in(1, "Mine");
        let refused = switch_deadlock_profile_with_steam_in(
            &fx.data_dir,
            &fx.root,
            &main,
            &[],
            vec!["deadlock.exe"],
        );
        assert!(matches!(refused, Err(ProfileError::DeadlockRunning)));
        assert!(fx.mods(&main).is_empty());
    }

    #[test]
    fn a_change_that_stopped_partway_is_not_taken_for_hand_added_mods() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        fx.install(&main, "Two");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.install(&second, "Three");

        // Deadlock starts once the first file of the other profile is in place.
        let target = load_manifest(&fx.data_dir, &main).unwrap();
        let copied = fx.pak(2);
        let stopped =
            project_live_deadlock_with(&fx.data_dir, &fx.root, None, &target, &[], || {
                if copied.exists() {
                    vec!["deadlock.exe"]
                } else {
                    Vec::new()
                }
            });
        assert!(stopped.is_err());
        assert_eq!(fx.live(), slots(&["One", "Two"]));

        assert_eq!(fx.switch(&main).kept_mods, None);
        assert_eq!(fx.mods(&second), listed(&[("Three", true)]));
    }

    #[test]
    fn a_removed_mod_put_back_by_hand_is_kept() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        let id = fx.install(&main, "One").mods[0].id.clone();
        remove_deadlock_mod_in(&fx.data_dir, &fx.root, &main, &id, no_processes()).unwrap();
        fx.drop_in(1, "One");
        assert_eq!(fx.switch(&main).kept_mods, kept_in(1, "Main", false));
        assert_eq!(fx.live(), slots(&["One"]));
    }

    #[test]
    fn mods_left_by_a_deleted_active_profile_are_saved() {
        let fx = KeepFixture::new();
        let library = fx.create("Main");
        let main = profile_id(&library, "Main");
        fx.install(&main, "One");
        fx.delete(&main);
        assert_eq!(fx.live(), slots(&["One"]));

        let library = fx.create("Fresh");
        assert_eq!(library.kept_mods, kept_in(1, "Previous setup", true));

        // A second time, the name is taken.
        let fresh = profile_id(&library, "Fresh");
        fx.install(&fresh, "Other");
        fx.delete(&fresh);
        let library = fx.create("Fresh");
        assert_eq!(library.kept_mods, kept_in(1, "Previous setup 2", true));
    }

    #[test]
    fn mods_every_profile_already_has_are_not_saved_again() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.delete(&second);
        fx.drop_in(1, "One");
        let library = fx.create("Third");
        assert_eq!(library.kept_mods, None);
        assert_eq!(library.profiles.len(), 2);
    }

    #[test]
    fn setups_from_before_applied_mods_were_recorded_are_recognised() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let second = profile_id(&fx.create("Second"), "Second");
        fs::remove_file(applied_mods_path(&fx.data_dir)).unwrap();
        fx.drop_in(1, "One");
        assert_eq!(fx.switch(&main).kept_mods, None);
        assert!(fx.mods(&second).is_empty());
    }

    #[test]
    fn hand_added_mods_past_the_limit_are_kept_turned_off() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        let mut manifest = load_manifest(&fx.data_dir, &main).unwrap();
        for n in 1..MAX_ADDON_SLOTS {
            let mut copy = manifest.mods[0].clone();
            copy.id = format!("copy-{n}");
            manifest.mods.push(copy);
        }
        save_manifest(&fx.data_dir, &manifest).unwrap();
        fx.drop_in(99, "Mine");

        assert_eq!(fx.switch(&main).kept_mods, kept_in(1, "Main", false));
        let mods = fx.mods(&main);
        assert_eq!(mods.len(), MAX_ADDON_SLOTS + 1);
        assert!(mods.contains(&("Mine".to_string(), false)));
        assert_eq!(fx.live().len(), MAX_ADDON_SLOTS);
    }

    #[test]
    fn saving_the_current_setup_keeps_the_active_profiles_settings() {
        let fx = KeepFixture::new();
        let (data_dir, root) = (&fx.data_dir, &fx.root);
        let gameinfo = fs::read_to_string(live_gameinfo_path(root)).unwrap();
        let with_convars =
            gameinfo.replace("\tFileSystem\n", "\tConVars\n\t{\n\t}\n\tFileSystem\n");
        fs::write(live_gameinfo_path(root), with_convars).unwrap();
        let main_id = profile_id(&fx.create("Main"), "Main");
        fx.install(&main_id, "Mine");
        let tone = super::super::vsnd::test_sine_wave(1400.0, 70);
        let wav = super::super::vsnd::encode_mono_44100_wav(&tone).unwrap();
        let sound = import_deadlock_hitsound_audio_in(data_dir, "body.wav", &wav).unwrap();
        let mut hitsounds = DeadlockHitsoundConfig::default();
        hitsounds.body.source = DeadlockHitsoundSource::Custom {
            sha256: sound.sha256,
            name: sound.name,
        };
        let crosshair = DeadlockCrosshairConfig {
            enabled: true,
            pip_width: 5,
            ..Default::default()
        };
        let gameplay = DeadlockGameplayConfig {
            camera_fov: Some(82),
            ..Default::default()
        };
        let binds = DeadlockBindsConfig {
            console_binds: BTreeMap::from([("F8".to_string(), "disconnect".to_string())]),
            ..Default::default()
        };
        let performance = DeadlockPerfConfig {
            extra_convars: BTreeMap::from([("fps_max".to_string(), "144".to_string())]),
            ..Default::default()
        };
        let hp_bars = DeadlockHpBarConfig {
            enabled: true,
            tick_amount: 500,
            ..Default::default()
        };
        let none = no_processes;
        set_deadlock_hitsounds_config_in(data_dir, root, &main_id, hitsounds, &[], none()).unwrap();
        set_deadlock_crosshair_config_in(data_dir, root, &main_id, crosshair, &[], none()).unwrap();
        set_deadlock_gameplay_config_in(data_dir, root, &main_id, gameplay, &[], none()).unwrap();
        set_deadlock_binds_config_in(data_dir, root, &main_id, binds, &[], none()).unwrap();
        set_deadlock_perf_config_in(data_dir, root, &main_id, performance, &[], none()).unwrap();
        set_deadlock_hpbars_config_in(data_dir, root, &main_id, hp_bars.clone(), &[], none())
            .unwrap();
        set_deadlock_mod_enabled_in(
            data_dir,
            root,
            &main_id,
            EXECS_DEADLOCK_HITSOUNDS_MOD_ID,
            false,
            none(),
        )
        .unwrap();

        let library = capture_deadlock_profile_in(data_dir, root, &[], "Copy", none()).unwrap();

        let copy_id = profile_id(&library, "Copy");
        let main = load_manifest(data_dir, &main_id).unwrap();
        let copy = load_manifest(data_dir, &copy_id).unwrap();
        assert_eq!(copy.hitsounds, main.hitsounds);
        assert_eq!(copy.hp_bars, main.hp_bars);
        assert_eq!(copy.crosshair, main.crosshair);
        assert_eq!(copy.gameplay, main.gameplay);
        assert_eq!(copy.binds, main.binds);
        assert_eq!(copy.performance, main.performance);
        let kept = |manifest: &DeadlockManifest| -> Vec<_> {
            let mods = manifest.mods.iter();
            let mut kept: Vec<_> = mods
                .map(|m| (m.name.clone(), format!("{:?}", m.source), m.enabled))
                .collect();
            kept.sort();
            kept
        };
        assert_eq!(kept(&copy), kept(&main));

        let hp_bars = DeadlockHpBarConfig {
            tick_amount: 250,
            ..hp_bars
        };
        set_deadlock_hpbars_config_in(data_dir, root, &copy_id, hp_bars, &[], none()).unwrap();
        assert_eq!(fx.mods(&copy_id).len(), 3);
    }

    impl KeepFixture {
        fn live_cfg(&self, rel: &str) -> PathBuf {
            live_cfg_dir(&self.root).join(rel)
        }

        fn save_cfg(&self, id: &str, rel: &str, text: &str) {
            save_deadlock_cfg_file_in(&self.data_dir, &self.root, id, rel, text, no_processes())
                .unwrap();
        }

        fn stored_cfg(&self, id: &str, rel: &str) -> Option<String> {
            read_stored_cfg(&self.data_dir, id, rel)
        }

        fn change_gameplay(&self, id: &str) -> Result<DeadlockProfileDetail, ProfileError> {
            let config = DeadlockGameplayConfig {
                camera_fov: Some(82),
                ..Default::default()
            };
            set_deadlock_gameplay_config_in(
                &self.data_dir,
                &self.root,
                id,
                config,
                &[],
                no_processes(),
            )
        }
    }

    #[test]
    fn a_cfg_edited_outside_execs_is_saved_into_the_active_profile() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.save_cfg(&main, "autoexec.cfg", "fps_max 240\n");
        fs::write(fx.live_cfg("autoexec.cfg"), "fps_max 300\n").unwrap();

        let files = read_deadlock_cfg_files_in(&fx.data_dir, &fx.root, &main, &[]).unwrap();
        assert_eq!(files[1].text, "fps_max 300\n");
        fx.change_gameplay(&main).unwrap();

        let live = fs::read_to_string(fx.live_cfg("autoexec.cfg")).unwrap();
        assert_eq!(live, "fps_max 300\n");
        assert_eq!(fx.stored_cfg(&main, "autoexec.cfg").unwrap(), live);
    }

    #[test]
    fn edited_cfgs_stay_with_the_profile_being_left() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.save_cfg(&main, "autoexec.cfg", "fps_max 240\n");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.save_cfg(&second, "autoexec.cfg", "fps_max 60\n");
        fx.save_cfg(&second, "extra.cfg", "// second\n");
        fx.switch(&main);
        fs::write(fx.live_cfg("autoexec.cfg"), "fps_max 300\n").unwrap();
        fs::write(fx.live_cfg("extra.cfg"), "// by hand\n").unwrap();

        fx.switch(&second);

        let stored = |id: &str, rel: &str| fx.stored_cfg(id, rel).unwrap();
        assert_eq!(stored(&main, "autoexec.cfg"), "fps_max 300\n");
        assert_eq!(stored(&main, "extra.cfg"), "// by hand\n");
        assert_eq!(stored(&second, "autoexec.cfg"), "fps_max 60\n");
        assert_eq!(stored(&second, "extra.cfg"), "// second\n");
        fx.switch(&main);
        let live = fs::read_to_string(fx.live_cfg("extra.cfg")).unwrap();
        assert_eq!(live, "// by hand\n");
    }

    #[test]
    fn a_cfg_written_by_hand_is_saved_when_no_profile_is_active() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.save_cfg(&main, "autoexec.cfg", "fps_max 240\n");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.delete(&second);
        fs::write(fx.live_cfg("autoexec.cfg"), "fps_max 300\n").unwrap();

        let library = fx.switch(&main);

        assert_eq!(library.kept_mods, kept_in(0, "Previous setup", true));
        let previous = profile_id(&library, "Previous setup");
        let kept = fx.stored_cfg(&previous, "autoexec.cfg").unwrap();
        assert_eq!(kept, "fps_max 300\n");
        let live = fs::read_to_string(fx.live_cfg("autoexec.cfg")).unwrap();
        assert_eq!(live, "fps_max 240\n");
    }

    #[test]
    fn an_edited_cfg_that_cannot_be_saved_stops_the_change() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.save_cfg(&main, "autoexec.cfg", "fps_max 240\n");
        fs::write(fx.live_cfg("autoexec.cfg"), b"say \xff\n").unwrap();

        let err = fx.change_gameplay(&main).unwrap_err();

        assert!(err.message().contains("autoexec.cfg"));
        let live = fs::read(fx.live_cfg("autoexec.cfg")).unwrap();
        assert_eq!(live, b"say \xff\n");
    }

    #[test]
    fn a_deleted_profiles_cfgs_leave_the_game_with_the_next_switch() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.save_cfg(&second, "autoexec.cfg", "fps_max 60\n");
        fx.save_cfg(&second, "scripts/aim.cfg", "sensitivity 2\n");
        fs::write(fx.live_cfg("mine.cfg"), "// by hand\n").unwrap();
        fx.delete(&second);

        let library = fx.switch(&main);

        assert!(!fx.live_cfg("autoexec.cfg").exists());
        assert!(!fx.live_cfg("scripts/aim.cfg").exists());
        assert!(fx.live_cfg("mine.cfg").exists());
        assert_eq!(library.kept_mods, kept_in(0, "Previous setup", true));
        let previous = profile_id(&library, "Previous setup");
        let kept = fx.stored_cfg(&previous, "autoexec.cfg").unwrap();
        assert_eq!(kept, "fps_max 60\n");
        assert_eq!(fx.switch(&main).profiles.len(), 2);
    }

    #[test]
    fn a_captured_profiles_cfgs_leave_the_game_after_it_is_deleted() {
        let fx = KeepFixture::new();
        fs::write(fx.live_cfg("autoexec.cfg"), "fps_max 60\n").unwrap();
        let captured =
            capture_deadlock_profile_in(&fx.data_dir, &fx.root, &[], "Mine", no_processes())
                .unwrap();
        fx.delete(&profile_id(&captured, "Mine"));

        let library = fx.create("Fresh");

        assert!(!fx.live_cfg("autoexec.cfg").exists());
        let previous = profile_id(&library, "Previous setup");
        assert!(fx.stored_cfg(&previous, "autoexec.cfg").is_some());
    }

    #[test]
    fn a_deleted_profiles_cfg_that_another_profile_has_is_not_saved_again() {
        let fx = KeepFixture::new();
        let main = profile_id(&fx.create("Main"), "Main");
        fx.save_cfg(&main, "autoexec.cfg", "fps_max 60\n");
        let second = profile_id(&fx.create("Second"), "Second");
        fx.save_cfg(&second, "autoexec.cfg", "fps_max 60\n");
        fx.delete(&second);

        assert_eq!(fx.create("Fresh").kept_mods, None);

        assert!(!fx.live_cfg("autoexec.cfg").exists());
    }

    /// Every file under `dir` with its contents.
    fn files_under(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut found = BTreeMap::new();
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                found.extend(files_under(&path));
            } else {
                found.insert(path.clone(), fs::read(&path).unwrap());
            }
        }
        found
    }

    /// `Main` is active with settings in the player's files; `Second` differs in everything.
    fn two_profiles_with_steam_settings(fx: &KeepFixture) -> (PathBuf, String, String) {
        let steam_root = fx.data_dir.with_file_name("Steam");
        let account = steam_root.join("userdata/12345");
        let app_dir = account.join(DEADLOCK_APP);
        for (path, text) in [
            (
                account.join("config/localconfig.vdf"),
                "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
            ),
            (
                app_dir.join("local/cfg/machine_convars.vcfg"),
                "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_damage_text_cumulative_mode\"\t\t\"0\"\n\t}\n}\n",
            ),
            (
                app_dir.join("local/cfg/user_convars_0_slot0.vcfg"),
                "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\n\t}\n}\n",
            ),
            (
                app_dir.join("remote/user_keys.vcfg"),
                "\"config\"\n{\n\t\"bindings\"\n\t{\n\t}\n}\n",
            ),
        ] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        fs::create_dir_all(app_dir.join("remote/cfg")).unwrap();

        let steam_roots = std::slice::from_ref(&steam_root);
        let set_gameplay = |id: &str, gameplay| {
            set_deadlock_gameplay_config_in(
                &fx.data_dir,
                &fx.root,
                id,
                gameplay,
                steam_roots,
                no_processes(),
            )
            .unwrap()
        };
        let second = profile_id(&fx.create("Second"), "Second");
        fx.install(&second, "Three");
        fx.save_cfg(&second, "autoexec.cfg", "fps_max 60\n");
        fx.save_cfg(&second, "shared.cfg", "say second\n");
        let main = profile_id(&fx.create("Main"), "Main");
        fx.install(&main, "One");
        fx.install(&main, "Two");
        fx.save_cfg(&main, "main.cfg", "say main\n");
        fx.save_cfg(&main, "shared.cfg", "say main\n");
        set_gameplay(
            &main,
            DeadlockGameplayConfig {
                camera_fov: Some(78),
                ..DeadlockGameplayConfig::default()
            },
        );
        set_gameplay(
            &second,
            DeadlockGameplayConfig {
                camera_fov: Some(88),
                damage_text_mode: Some(2),
                mouse_sensitivity: Some(2.1),
                ..DeadlockGameplayConfig::default()
            },
        );
        let mut manifest = load_manifest(&fx.data_dir, &second).unwrap();
        manifest.gameinfo_mode = GameInfoMode::StockManaged;
        manifest.binds.console_binds = BTreeMap::from([("f5".to_string(), "say hi".to_string())]);
        save_manifest(&fx.data_dir, &manifest).unwrap();
        (steam_root, main, second)
    }

    type Change = fn(&KeepFixture, &str, &[PathBuf]) -> Result<(), ProfileError>;

    type Save<C, T> = fn(&Path, &Path, &str, C, &[PathBuf], Vec<String>) -> Result<T, ProfileError>;

    fn save_config<C, T>(
        save: Save<C, T>,
        config: C,
        fx: &KeepFixture,
        id: &str,
        steam: &[PathBuf],
    ) -> Result<(), ProfileError> {
        save(&fx.data_dir, &fx.root, id, config, steam, no_processes()).map(drop)
    }

    fn import_setup(
        fx: &KeepFixture,
        target: DeadlockSetupImportTarget,
        steam: &[PathBuf],
    ) -> Result<(), ProfileError> {
        let commit = DeadlockSetupImportCommit {
            target,
            mods: Vec::new(),
            downloaded_mods: 0,
            skipped_mods: Vec::new(),
            crosshair: None,
            perf_patch: None,
            gameplay: Some(DeadlockGameplayConfig {
                camera_fov: Some(85),
                ..Default::default()
            }),
            binds: None,
            cfg_files: Vec::new(),
        };
        apply_deadlock_setup_import_in(&fx.data_dir, &fx.root, commit, steam, no_processes())
            .map(drop)
    }

    /// Every change the app makes to the active profile. None finds its own result there
    /// already, so each has to change what a file says.
    const CHANGES: [(&str, Change); 20] = [
        ("own gameinfo", |fx, id, _| {
            let (data_dir, root) = (&fx.data_dir, &fx.root);
            let text = fs::read_to_string(live_gameinfo_path(root)).unwrap();
            let text = text.replacen("\"GameInfo\"\n{", "\"GameInfo\"\n{\n\t\"mine\" \"1\"", 1);
            save_deadlock_cfg_file_in(data_dir, root, id, GAMEINFO, &text, no_processes()).map(drop)
        }),
        ("stock gameinfo", |fx, id, steam| {
            let (data_dir, root) = (&fx.data_dir, &fx.root);
            reset_deadlock_profile_gameinfo_to_stock_in(data_dir, root, id, steam, no_processes())
                .map(drop)
        }),
        ("video.txt", |fx, id, steam| {
            clean_deadlock_video_dead_keys_in(&fx.data_dir, &fx.root, id, steam, no_processes())
                .map(drop)
        }),
        ("rebuilt packs", |fx, id, steam| {
            rebuild_deadlock_perf_mods_in(&fx.data_dir, &fx.root, id, steam, no_processes())
                .map(drop)
        }),
        ("Steam launch options", |fx, id, steam| {
            adopt_deadlock_steam_launch_options_in(&fx.data_dir, id, steam, no_processes())
                .map(drop)
        }),
        ("launch options", |fx, id, steam| {
            let data_dir = &fx.data_dir;
            set_deadlock_launch_options_in(data_dir, id, "-novid", true, steam, no_processes())
                .map(drop)
        }),
        ("mods", |fx, id, _| {
            let mods = load_manifest(&fx.data_dir, id)?.mods;
            let off = |m: &DeadlockModRecord| DeadlockModSwitch {
                id: m.id.clone(),
                enabled: false,
            };
            let off: Vec<_> = mods.iter().map(off).collect();
            set_deadlock_mods_in(&fx.data_dir, &fx.root, id, &off, None, no_processes()).map(drop)
        }),
        ("mod files", |fx, id, _| {
            let staged = inspect_deadlock_mod_payload("New.vpk", &hand_mod("New"), None, None)?;
            let picked = [staged[0].entry.archive_path.clone()];
            let source = DeadlockModSource::Local {
                file_name: "New.vpk".into(),
            };
            let (data_dir, root) = (&fx.data_dir, &fx.root);
            install_deadlock_staged_vpks_in(
                data_dir,
                root,
                id,
                &staged,
                &picked,
                source,
                no_processes(),
            )
            .map(drop)
        }),
        ("mod removal", |fx, id, _| {
            let first = load_manifest(&fx.data_dir, id)?.mods[0].id.clone();
            remove_deadlock_mod_in(&fx.data_dir, &fx.root, id, &first, no_processes()).map(drop)
        }),
        ("cfg", |fx, id, _| {
            let (data_dir, root, new) = (&fx.data_dir, &fx.root, "say new\n");
            save_deadlock_cfg_file_in(data_dir, root, id, "shared.cfg", new, no_processes())
                .map(drop)
        }),
        ("cfg removal", |fx, id, _| {
            let (data_dir, root) = (&fx.data_dir, &fx.root);
            delete_deadlock_cfg_file_in(data_dir, root, id, "shared.cfg", no_processes()).map(drop)
        }),
        ("performance", |fx, id, steam| {
            let config = DeadlockPerfConfig {
                overrides: DeadlockPerfOverrides {
                    cloth_simulation: Some(false),
                    ..Default::default()
                },
                ..Default::default()
            };
            save_config(set_deadlock_perf_config_in, config, fx, id, steam)
        }),
        ("sounds", |fx, id, steam| {
            let config = DeadlockHitsoundConfig {
                body: DeadlockHitsoundSlot {
                    gain_db: 3,
                    ..Default::default()
                },
                ..Default::default()
            };
            save_config(set_deadlock_hitsounds_config_in, config, fx, id, steam)
        }),
        ("HP bars", |fx, id, steam| {
            let config = DeadlockHpBarConfig {
                width_pct: 120,
                ..Default::default()
            };
            save_config(set_deadlock_hpbars_config_in, config, fx, id, steam)
        }),
        ("crosshair", |fx, id, steam| {
            let config = DeadlockCrosshairConfig {
                themed: true,
                ..Default::default()
            };
            save_config(set_deadlock_crosshair_config_in, config, fx, id, steam)
        }),
        ("gameplay", |fx, id, steam| {
            let config = DeadlockGameplayConfig {
                camera_fov: Some(79),
                ..Default::default()
            };
            save_config(set_deadlock_gameplay_config_in, config, fx, id, steam)
        }),
        ("binds", |fx, id, steam| {
            let config = DeadlockBindsConfig {
                ability_quick_cast_1: Some(1),
                ..Default::default()
            };
            save_config(set_deadlock_binds_config_in, config, fx, id, steam)
        }),
        ("config import", |fx, id, steam| {
            let patch = DeadlockPerfOverrides {
                color_correction: Some(false),
                ..Default::default()
            };
            let (data_dir, root) = (&fx.data_dir, &fx.root);
            apply_deadlock_config_import_in(
                data_dir,
                root,
                id,
                patch,
                BTreeMap::new(),
                steam,
                no_processes(),
            )
            .map(drop)
        }),
        ("setup import", |fx, _, steam| {
            import_setup(fx, DeadlockSetupImportTarget::ActiveProfile, steam)
        }),
        ("new setup", |fx, _, steam| {
            let target = DeadlockSetupImportTarget::CreateNew {
                name: "Imported".into(),
                activate: true,
            };
            import_setup(fx, target, steam)
        }),
    ];

    #[test]
    fn a_change_for_another_profile_is_refused_before_anything_is_written() {
        let fx = KeepFixture::new();
        let gameinfo = fs::read_to_string(live_gameinfo_path(&fx.root)).unwrap();
        let with_convars =
            gameinfo.replace("\tFileSystem\n", "\tConVars\n\t{\n\t}\n\tFileSystem\n");
        fs::write(live_gameinfo_path(&fx.root), with_convars).unwrap();
        let (steam_root, main, second) = two_profiles_with_steam_settings(&fx);
        let localconfig = steam_root.join("userdata/12345/config/localconfig.vdf");
        let options = fs::read_to_string(&localconfig).unwrap();
        let options = options.replace("\"LaunchOptions\" \"\"", "\"LaunchOptions\" \"-high\"");
        fs::write(&localconfig, options).unwrap();
        let video = steam_root.join("userdata/12345/1422450/local/cfg/video.txt");
        let dead = "\"video.cfg\"\n{\n\t\"setting.mem_level\"\t\t\"1\"\n}\n";
        fs::write(video, dead).unwrap();
        let mut held = load_manifest(&fx.data_dir, &main).unwrap();
        // A pack that its settings no longer ask for.
        held.mods.push(DeadlockModRecord {
            id: EXECS_PERF_SOUND_CAP_MOD_ID.into(),
            enabled: false,
            ..held.mods[0].clone()
        });
        save_manifest(&fx.data_dir, &held).unwrap();

        let steam = [steam_root];
        let all = || files_under(fx._tmp.path());
        let index = deadlock_profiles_dir(&fx.data_dir).join("index.json");
        // Everything but the time of the last change.
        let content = || {
            let mut files = all();
            let text = String::from_utf8(files.remove(&index).unwrap()).unwrap();
            let kept = text.lines().filter(|line| !line.contains("\"updatedAt\""));
            (files, kept.map(str::to_string).collect::<Vec<_>>())
        };
        let run = |change: Change, id: &str| {
            refuse_inactive_deadlock_profile_in(&fx.data_dir, Some(id))
                .and_then(|()| change(&fx, id, &steam))
        };
        fx.switch(&second);

        let before = all();
        for (name, change) in CHANGES {
            assert_eq!(run(change, &main).unwrap_err().code(), "ProfileChanged");
            assert!(all() == before, "{name}");
        }
        let nobody = refuse_inactive_deadlock_profile_in(&fx.data_dir, None);
        assert_eq!(nobody.unwrap_err().code(), "ProfileChanged");

        fx.switch(&main);
        let gameinfo = fs::read_to_string(live_gameinfo_path(&fx.root)).unwrap();
        let own = gameinfo.replace("\tFileSystem\n", "\tOwn \"1\"\n\tFileSystem\n");
        fs::write(live_gameinfo_path(&fx.root), own).unwrap();
        let other = profile_dir(&fx.data_dir, &second).unwrap();
        let untouched = files_under(&other);
        for (name, change) in CHANGES {
            let last = content();
            run(change, &main).unwrap_or_else(|err| panic!("{name}: {}", err.message()));
            assert!(files_under(&other) == untouched, "{name}");
            assert!(content() != last, "{name} changed nothing");
        }
    }

    #[test]
    fn a_switch_that_fails_partway_puts_everything_back() {
        let fx = KeepFixture::new();
        let (steam_root, main, second) = two_profiles_with_steam_settings(&fx);
        // The last file a switch writes. Everything before it has changed by then.
        let last = steam_root.join("userdata/12345/1422450/remote/user_keys.vcfg");
        fs::write(&last, "\"config\"\n{\n}\n").unwrap();
        let watched = [
            fx.root.clone(),
            steam_root.clone(),
            fx.data_dir.join("deadlock/user-baselines"),
            deadlock_profiles_dir(&fx.data_dir),
        ];
        let state = || {
            watched
                .iter()
                .map(|dir| files_under(dir))
                .collect::<Vec<_>>()
        };
        let before = state();
        assert!(before.iter().all(|files| !files.is_empty()));

        let steam_roots = std::slice::from_ref(&steam_root);
        let switch = |id: &str| {
            switch_deadlock_profile_with_steam_in(
                &fx.data_dir,
                &fx.root,
                id,
                steam_roots,
                no_processes(),
            )
        };
        let failed = switch(&second);

        assert!(matches!(failed, Err(ProfileError::Io(msg)) if msg.contains("user_keys.vcfg")));
        assert_eq!(state(), before);

        // The failed profile leaves nothing behind for a third one either.
        let third = profile_id(&fx.create("Third"), "Third");
        assert_eq!(
            load_index(&fx.data_dir).unwrap().active_profile_id,
            Some(third)
        );
        assert!(!fx.live_cfg("autoexec.cfg").exists());

        fs::write(&last, "\"config\"\n{\n\t\"bindings\"\n\t{\n\t}\n}\n").unwrap();
        switch(&second).unwrap();
        assert_eq!(fx.live(), slots(&["Three"]));
        assert_ne!(state(), before);
        switch(&main).unwrap();
        assert_eq!(fx.live(), slots(&["One", "Two"]));
    }

    #[test]
    fn a_finished_change_can_still_be_undone() {
        let fx = KeepFixture::new();
        let (steam_root, _, second) = two_profiles_with_steam_settings(&fx);
        let before = [files_under(&fx.root), files_under(&steam_root)];
        let target = load_manifest(&fx.data_dir, &second).unwrap();
        let steam_roots = std::slice::from_ref(&steam_root);

        let undo = change_live_deadlock(
            &fx.data_dir,
            &fx.root,
            None,
            &target,
            steam_roots,
            no_processes,
        )
        .unwrap();
        let changed = [files_under(&fx.root), files_under(&steam_root)];
        assert_ne!(changed, before);

        let not_saved = || ProfileError::Io("Disk full.".into());
        let refused = undo_live_change(&undo, not_saved(), ["deadlock.exe"]);
        assert!(matches!(refused, ProfileError::DeadlockRunning));
        assert_eq!([files_under(&fx.root), files_under(&steam_root)], changed);

        let err = undo_live_change(&undo, not_saved(), no_processes());
        assert!(matches!(err, ProfileError::Io(msg) if msg == "Disk full."));
        assert_eq!([files_under(&fx.root), files_under(&steam_root)], before);
    }

    #[test]
    fn a_change_that_cannot_be_undone_says_so_and_is_cleaned_up_by_the_next() {
        let fx = KeepFixture::new();
        let (steam_root, main, second) = two_profiles_with_steam_settings(&fx);
        let last = steam_root.join("userdata/12345/1422450/remote/user_keys.vcfg");
        fs::write(&last, "\"config\"\n{\n}\n").unwrap();
        let one = &load_manifest(&fx.data_dir, &main).unwrap().mods[0].blob_sha256;
        let blob = deadlock_blobs_dir(&fx.data_dir).join(format!("{one}.vpk"));
        let aside = blob.with_extension("aside");
        fs::rename(&blob, &aside).unwrap();
        let target = load_manifest(&fx.data_dir, &second).unwrap();
        let steam_roots = std::slice::from_ref(&steam_root);

        let failed = project_live_deadlock_with(
            &fx.data_dir,
            &fx.root,
            None,
            &target,
            steam_roots,
            no_processes,
        );

        let message = failed.unwrap_err().message();
        assert!(message.contains("user_keys.vcfg"), "{message}");
        assert!(message.contains("could not be put back"), "{message}");
        assert!(!fx.live_cfg("autoexec.cfg").exists());

        fs::rename(&aside, &blob).unwrap();
        let library = switch_deadlock_profile_with_steam_in(
            &fx.data_dir,
            &fx.root,
            &main,
            steam_roots,
            no_processes(),
        )
        .unwrap();
        assert_eq!(library.kept_mods, None);
        assert_eq!(fx.live(), slots(&["One", "Two"]));
        assert_eq!(fx.mods(&main).len(), 2);
    }
}
