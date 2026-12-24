//! Deadlock setup and mod-manager importers.
//!
//! Read-only detection and inspection of external Deadlock mod managers
//! (Deadlock Mod Manager, Grimoire), open interchange bundles
//! (`deadlock-mod-interchange` v1), portable `mp1` profiles (`.modprofile.json`
//! and `mp1:...` share codes), and community setup folders or archives.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::archive::{extract_archive_file_filtered, ArchiveLimits, MAX_IMPORTED_CFG_BYTES};
use crate::hash::{metadata_is_link, read_small_text_bounded, validate_file_within};
use crate::mods::{DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES, DEADLOCK_MAX_MOD_BYTES};
use crate::profile::ProfileError;

use super::binds::{
    parse_binds_from_keybinds_text, parse_console_binds_vcfg_text,
    validate_and_normalize_binds_config, DeadlockBindsConfig,
};
use super::crosshair::{
    parse_crosshair_from_map, parse_hero_settings_base_map,
    validate_and_normalize_crosshair_config, DeadlockCrosshairConfig, MAX_OPACITY_PCT,
    MAX_OUTLINE_BORDER, MAX_PIP_GAP, MAX_PIP_HEIGHT, MAX_PIP_WIDTH, MIN_PIP_GAP, MIN_PIP_HEIGHT,
    MIN_PIP_WIDTH,
};
use super::gameinfo::MAX_GAMEINFO_BYTES;
use super::gameplay::{
    parse_convars_vcfg_text, parse_gameplay_from_maps, validate_and_normalize_gameplay_config,
    DeadlockGameplayConfig,
};
use super::perf::{
    inspect_deadlock_config_import, merge_import_review_into, DeadlockConfigImportReview,
    DeadlockPerfConfig,
};
use super::profiles::{
    derive_deadlock_mod_title, is_protected_deadlock_cfg_path, normalize_deadlock_cfg_path,
    DeadlockArchiveVpkEntry, DeadlockModSource, DeadlockStagedSource, DeadlockStagedVpk,
};
use super::vpk_meta::{inspect_vpk_file, parse_mods_txt_titles};
use super::{citadel_dir, deadlock_staging_dir, live_addons_dir};

pub const DEADLOCK_STEAM_APP_ID: u64 = 1422450;
pub const DEADLOCK_GAMEBANANA_GAME_ID: u64 = 20948;

/// Maximum decompressed payload size for a portable `mp1:` share code (256 KiB).
pub const MAX_MP1_INFLATED_BYTES: usize = 256 * 1024;
const MAX_MP1_ENCODED_BYTES: usize = 256 * 1024;
const MAX_INTERCHANGE_JSON_BYTES: usize = 4 * 1024 * 1024;
const MAX_MANAGER_STORE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SCAN_DEPTH: usize = 6;
const MAX_SCAN_FILES: usize = 2048;
const MAX_IMPORT_CFG_FILES: usize = 32;
const MAX_AUTOEXEC_LINES: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlockExternalManagerKind {
    DeadlockModManager,
    Grimoire,
}

impl DeadlockExternalManagerKind {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::DeadlockModManager => "Deadlock Mod Manager",
            Self::Grimoire => "Grimoire",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedDeadlockManager {
    pub kind: DeadlockExternalManagerKind,
    pub name: String,
    pub root_path: String,
    pub summary: String,
    pub profile_count: usize,
    pub mod_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlockImportSourceKind {
    DeadlockModManager,
    Grimoire,
    ModInterchange,
    PortableProfile,
    CommunitySetup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlockImportModStatus {
    Local,
    GameBananaExact,
    GameBananaUpgraded,
    GameBananaPending,
    Missing,
    Unresolvable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockImportGameBananaRef {
    pub submission_id: u64,
    pub section: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_file_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_file_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vpk_stem: Option<String>,
    pub page_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockImportModEntry {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub enabled: bool,
    pub order: usize,
    pub status: DeadlockImportModStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gamebanana: Option<DeadlockImportGameBananaRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockImportProfileOption {
    pub key: String,
    pub name: String,
    pub active: bool,
    pub mod_keys: Vec<String>,
    #[serde(default)]
    pub mod_enabled: BTreeMap<String, bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crosshair: Option<DeadlockCrosshairConfig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub autoexec_commands: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockImportCfgEntry {
    pub path: String,
    pub text: String,
    pub line_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockSetupImportReview {
    pub staging_id: String,
    pub source_kind: DeadlockImportSourceKind,
    pub source_label: String,
    pub suggested_profile_name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profiles: Vec<DeadlockImportProfileOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_profile_key: Option<String>,
    #[serde(default)]
    pub mods: Vec<DeadlockImportModEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crosshair: Option<DeadlockCrosshairConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub perf_review: Option<DeadlockConfigImportReview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gameplay: Option<DeadlockGameplayConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binds: Option<DeadlockBindsConfig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cfg_files: Vec<DeadlockImportCfgEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockSetupImportTarget {
    CreateNew { name: String, activate: bool },
    ActiveProfile,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockSetupImportSelection {
    pub staging_id: String,
    pub target: DeadlockSetupImportTarget,
    #[serde(default)]
    pub selected_mod_keys: Vec<String>,
    #[serde(default)]
    pub enabled_mod_keys: Vec<String>,
    #[serde(default)]
    pub import_crosshair: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crosshair_override: Option<DeadlockCrosshairConfig>,
    #[serde(default)]
    pub import_perf: bool,
    #[serde(default)]
    pub import_gameplay: bool,
    #[serde(default)]
    pub import_binds: bool,
    #[serde(default)]
    pub selected_cfg_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autoexec_commands_override: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
pub struct StagedImportModPayload {
    pub mod_key: String,
    pub display_name: String,
    pub author: Option<String>,
    pub source: DeadlockModSource,
    pub vpks: Vec<DeadlockStagedVpk>,
}

#[derive(Debug, Clone)]
pub struct DeadlockStagedSetupImport {
    pub review: DeadlockSetupImportReview,
    pub staged_mods: BTreeMap<String, StagedImportModPayload>,
    pub _keep_alive: Option<Arc<tempfile::TempDir>>,
}

// ---------------------------------------------------------------------------
// Text sanitization & path safety helpers
// ---------------------------------------------------------------------------

fn sanitize_label(raw: &str, max_len: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.chars().count() <= max_len {
        trimmed
    } else {
        trimmed.chars().take(max_len).collect()
    }
}

fn sanitize_profile_name(raw: &str, fallback: &str) -> String {
    let label = sanitize_label(raw, 80);
    if label.is_empty() {
        fallback.to_string()
    } else {
        label
    }
}

fn validate_relative_subpath(rel: &str) -> Result<PathBuf, ProfileError> {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(ProfileError::Io(
            "Empty or invalid file path in import.".into(),
        ));
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(ProfileError::Io(format!(
            "Refused absolute path '{trimmed}' inside import."
        )));
    }
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.contains(':') {
                    return Err(ProfileError::Io(format!(
                        "Refused drive-prefixed path '{trimmed}' inside import."
                    )));
                }
                out.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(ProfileError::Io(format!(
                    "Refused path traversal '{trimmed}' inside import."
                )));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err(ProfileError::Io(format!(
            "Invalid relative path '{trimmed}' inside import."
        )));
    }
    Ok(out)
}

fn is_vpk_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("vpk"))
}

fn pak_slot_number(file_name: &str) -> Option<u32> {
    let lower = file_name.to_ascii_lowercase();
    let stem = lower
        .strip_suffix("_dir.vpk")
        .or_else(|| lower.strip_suffix(".vpk"))?;
    let digits = stem.strip_prefix("pak")?;
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
        digits.parse::<u32>().ok()
    } else {
        None
    }
}

fn stage_local_vpk(
    root: &Path,
    path: &Path,
    display_name: Option<&str>,
    keep_alive: Option<Arc<tempfile::TempDir>>,
) -> Result<DeadlockStagedVpk, ProfileError> {
    let meta = fs::symlink_metadata(path).map_err(|err| ProfileError::Io(err.to_string()))?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return Err(ProfileError::Io(format!(
            "Refused non-regular file '{}'.",
            path.display()
        )));
    }
    validate_file_within(root, path).map_err(|err| ProfileError::Io(err.to_string()))?;
    if meta.len() > DEADLOCK_MAX_MOD_BYTES {
        return Err(ProfileError::Io(format!(
            "'{}' exceeds the maximum mod size.",
            path.display()
        )));
    }
    let info = inspect_vpk_file(path)?;
    let archive_path = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/");
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("mod.vpk");
    let title = display_name
        .map(|s| sanitize_label(s, 120))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            derive_deadlock_mod_title(
                info.title.as_deref(),
                &archive_path,
                file_name,
                None,
                None,
                1,
            )
        });

    Ok(DeadlockStagedVpk {
        entry: DeadlockArchiveVpkEntry {
            archive_path,
            title,
            bytes: meta.len(),
            files_count: info.entry_count,
            built_for_client: info.built_for_client.clone(),
        },
        payload: DeadlockStagedSource::File {
            path: path.to_path_buf(),
            _keep_alive: keep_alive,
        },
        info,
    })
}

fn gamebanana_page_url(section: &str, submission_id: u64) -> String {
    let seg = if section.eq_ignore_ascii_case("sound") {
        "sounds"
    } else {
        "mods"
    };
    format!("https://gamebanana.com/{seg}/{submission_id}")
}

fn parse_gamebanana_url(url: &str) -> Option<(String, u64)> {
    let trimmed = url.trim();
    for (needle, section) in [
        ("gamebanana.com/mods/", "mod"),
        ("gamebanana.com/sounds/", "sound"),
    ] {
        if let Some(pos) = trimmed.find(needle) {
            let rest = &trimmed[pos + needle.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(id) = digits.parse::<u64>() {
                if id > 0 {
                    return Some((section.to_string(), id));
                }
            }
        }
    }
    None
}

fn autoexec_cfg_entry(commands: &[String]) -> Option<DeadlockImportCfgEntry> {
    let clean: Vec<String> = commands
        .iter()
        .take(MAX_AUTOEXEC_LINES)
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if clean.is_empty() {
        return None;
    }
    let line_count = clean.len();
    let text = format!("{}\n", clean.join("\n"));
    Some(DeadlockImportCfgEntry {
        path: "autoexec.cfg".to_string(),
        text,
        line_count,
    })
}

// ---------------------------------------------------------------------------
// Base64url decoding & bounded gzip decompression for `mp1:` share codes
// ---------------------------------------------------------------------------

fn decode_base64url(input: &str) -> Result<Vec<u8>, ProfileError> {
    let filtered: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if filtered.is_empty() {
        return Err(ProfileError::Io("Share code payload is empty.".into()));
    }
    let trimmed = match filtered.iter().rposition(|&b| b != b'=') {
        Some(end) => &filtered[..=end],
        None => return Err(ProfileError::Io("Share code payload is empty.".into())),
    };
    if trimmed.len() % 4 == 1 {
        return Err(ProfileError::Io(
            "Share code is truncated or malformed.".into(),
        ));
    }

    let mut out = Vec::with_capacity((trimmed.len() * 3) / 4);
    let mut buf = [0u8; 4];
    let mut count = 0usize;

    for &byte in trimmed {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => {
                return Err(ProfileError::Io(
                    "Share code contains invalid base64url characters.".into(),
                ));
            }
        };
        buf[count] = val;
        count += 1;
        if count == 4 {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            out.push((buf[1] << 4) | (buf[2] >> 2));
            out.push((buf[2] << 6) | buf[3]);
            count = 0;
        }
    }

    if count == 2 {
        out.push((buf[0] << 2) | (buf[1] >> 4));
    } else if count == 3 {
        out.push((buf[0] << 2) | (buf[1] >> 4));
        out.push((buf[1] << 4) | (buf[2] >> 2));
    }

    Ok(out)
}

pub fn decode_mp1_share_code_json(code: &str) -> Result<String, ProfileError> {
    let trimmed = code.trim();
    if trimmed.len() > MAX_MP1_ENCODED_BYTES {
        return Err(ProfileError::Io(
            "Share code exceeds the 256 KiB size limit.".into(),
        ));
    }
    let payload = trimmed
        .strip_prefix("mp1:")
        .or_else(|| trimmed.strip_prefix("MP1:"))
        .ok_or_else(|| ProfileError::Io("Share code must start with 'mp1:'.".into()))?;
    let compressed = decode_base64url(payload)?;
    let decoder = GzDecoder::new(Cursor::new(compressed));
    let mut limited = decoder.take((MAX_MP1_INFLATED_BYTES as u64) + 1);
    let mut inflated = Vec::new();
    limited
        .read_to_end(&mut inflated)
        .map_err(|err| ProfileError::Io(format!("Could not decompress mp1 share code: {err}")))?;
    if inflated.len() > MAX_MP1_INFLATED_BYTES {
        return Err(ProfileError::Io(
            "Share code exceeds the 256 KiB decompressed size limit.".into(),
        ));
    }
    String::from_utf8(inflated)
        .map_err(|_| ProfileError::Io("Share code payload is not valid UTF-8 JSON.".into()))
}

// ---------------------------------------------------------------------------
// Portable `mp1` (Grimoire / Mod Profile v1) parser
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1Document {
    format: String,
    schema_version: String,
    game: Mp1Game,
    profile: Mp1ProfileMeta,
    #[serde(default)]
    mods: Vec<Mp1ModEntry>,
    #[serde(default)]
    extensions: Option<Mp1Extensions>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1Game {
    #[serde(default)]
    steam_app_id: Option<u64>,
    #[serde(default)]
    game_banana_game_id: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1ProfileMeta {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1ModEntry {
    source: String,
    #[serde(rename = "ref")]
    mod_ref: Mp1ModRef,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    priority: Option<i64>,
    #[serde(default)]
    hint: Option<Mp1ModHint>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1ModRef {
    #[serde(default)]
    submission_id: Option<u64>,
    #[serde(default)]
    file_id: Option<u64>,
    #[serde(default)]
    section: Option<String>,
    #[serde(default)]
    vpk_stem: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1ModHint {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    file_label: Option<String>,
    #[serde(default)]
    original_file_name: Option<String>,
    #[serde(default)]
    is_archived: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mp1Extensions {
    #[serde(default)]
    grimoire: Option<GrimoirePortableExtension>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrimoirePortableExtension {
    #[serde(default)]
    crosshair: Option<GrimoirePortableCrosshair>,
    #[serde(default)]
    autoexec_commands: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrimoirePortableCrosshair {
    #[serde(default)]
    pip_gap: Option<f32>,
    #[serde(default)]
    pip_height: Option<f32>,
    #[serde(default)]
    pip_width: Option<f32>,
    #[serde(default)]
    pip_opacity: Option<f32>,
    #[serde(default)]
    pip_border: Option<bool>,
    #[serde(default)]
    pip_outline_border: Option<u8>,
    #[serde(default)]
    pip_gap_static: Option<bool>,
    #[serde(default)]
    dot_opacity: Option<f32>,
    #[serde(default)]
    dot_outline_opacity: Option<f32>,
    #[serde(default)]
    dot_size: Option<u8>,
    #[serde(default)]
    color_r: Option<u8>,
    #[serde(default)]
    color_g: Option<u8>,
    #[serde(default)]
    color_b: Option<u8>,
}

fn default_true() -> bool {
    true
}

fn convert_grimoire_crosshair(src: &GrimoirePortableCrosshair) -> Option<DeadlockCrosshairConfig> {
    let mut cfg = DeadlockCrosshairConfig {
        enabled: true,
        ..DeadlockCrosshairConfig::default()
    };
    let mut matched = false;
    let to_pct = |v: f32| -> u8 {
        let pct = if (0.0..=1.0).contains(&v) {
            (v * 100.0).round()
        } else {
            v.round()
        };
        pct.clamp(0.0, f32::from(MAX_OPACITY_PCT)) as u8
    };
    if let Some(v) = src.pip_gap.filter(|v| v.is_finite()) {
        cfg.pip_gap = (v.round() as i32).clamp(MIN_PIP_GAP, MAX_PIP_GAP);
        matched = true;
    }
    if let Some(v) = src.pip_height.filter(|v| v.is_finite()) {
        cfg.pip_height = (v.round() as i32).clamp(MIN_PIP_HEIGHT, MAX_PIP_HEIGHT);
        matched = true;
    }
    if let Some(v) = src.pip_width.filter(|v| v.is_finite()) {
        cfg.pip_width = (v.round() as i32).clamp(MIN_PIP_WIDTH, MAX_PIP_WIDTH);
        matched = true;
    }
    if let Some(v) = src.pip_opacity.filter(|v| v.is_finite()) {
        cfg.pip_opacity_pct = to_pct(v);
        matched = true;
    }
    if let Some(v) = src.pip_outline_border {
        cfg.pip_outline_border = v.min(MAX_OUTLINE_BORDER);
        matched = true;
    } else if let Some(border) = src.pip_border {
        cfg.pip_outline_border = u8::from(border);
        matched = true;
    }
    if let Some(v) = src.pip_gap_static {
        cfg.pip_gap_static = v;
        matched = true;
    }
    if let Some(v) = src.dot_opacity.filter(|v| v.is_finite()) {
        cfg.dot_opacity_pct = to_pct(v);
        matched = true;
    }
    if let Some(v) = src.dot_outline_opacity.filter(|v| v.is_finite()) {
        cfg.dot_outline_opacity_pct = to_pct(v);
        matched = true;
    }
    if let Some(v) = src.dot_size {
        cfg.dot_size = v.min(20);
        matched = true;
    }
    if src.color_r.is_some() || src.color_g.is_some() || src.color_b.is_some() {
        cfg.color = format!(
            "#{:02X}{:02X}{:02X}",
            src.color_r.unwrap_or(255),
            src.color_g.unwrap_or(255),
            src.color_b.unwrap_or(255)
        );
        matched = true;
    }
    if !matched {
        return None;
    }
    validate_and_normalize_crosshair_config(&cfg).ok()
}

pub fn inspect_mp1_json(
    json_text: &str,
    source_label: &str,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    let doc: Mp1Document = serde_json::from_str(json_text)
        .map_err(|err| ProfileError::Io(format!("Could not parse portable profile JSON: {err}")))?;

    if !doc.format.eq_ignore_ascii_case("mod-profile") {
        return Err(ProfileError::Io(format!(
            "Unsupported profile format '{}'; expected 'mod-profile'.",
            sanitize_label(&doc.format, 40)
        )));
    }
    let major = doc.schema_version.trim().split('.').next().unwrap_or("");
    if major != "1" {
        return Err(ProfileError::Io(format!(
            "Unsupported portable profile schema version '{}'.",
            sanitize_label(&doc.schema_version, 24)
        )));
    }
    let is_deadlock = doc.game.steam_app_id == Some(DEADLOCK_STEAM_APP_ID)
        || doc.game.game_banana_game_id == Some(DEADLOCK_GAMEBANANA_GAME_ID);
    if !is_deadlock {
        return Err(ProfileError::Io(
            "This portable profile is for a different game, not Deadlock.".into(),
        ));
    }

    let mut indexed: Vec<(usize, &Mp1ModEntry)> = doc.mods.iter().enumerate().collect();
    indexed.sort_by_key(|(idx, m)| (m.priority.unwrap_or((*idx) as i64), *idx));

    let mut mods = Vec::with_capacity(indexed.len());
    let mut warnings = Vec::new();
    for (order, (_, entry)) in indexed.into_iter().enumerate() {
        let hint_name = entry
            .hint
            .as_ref()
            .and_then(|h| h.name.as_deref())
            .map(|s| sanitize_label(s, 120))
            .filter(|s| !s.is_empty());
        let category = entry
            .hint
            .as_ref()
            .and_then(|h| h.category.as_deref())
            .map(|s| sanitize_label(s, 60))
            .filter(|s| !s.is_empty());
        let file_name = entry
            .hint
            .as_ref()
            .and_then(|h| h.original_file_name.as_deref().or(h.file_label.as_deref()))
            .map(|s| sanitize_label(s, 120))
            .filter(|s| !s.is_empty());

        let key = format!("mp1-mod-{order}");
        if entry.source.eq_ignore_ascii_case("gamebanana") {
            if let Some(sub_id) = entry.mod_ref.submission_id.filter(|&id| id > 0) {
                let section = match entry.mod_ref.section.as_deref() {
                    Some(s) if s.eq_ignore_ascii_case("sound") => "sound".to_string(),
                    _ => "mod".to_string(),
                };
                let name = hint_name.unwrap_or_else(|| format!("GameBanana #{sub_id}"));
                let note = if entry
                    .hint
                    .as_ref()
                    .and_then(|h| h.is_archived)
                    .unwrap_or(false)
                {
                    Some("Original file was archived; will check for latest version.".into())
                } else {
                    None
                };
                mods.push(DeadlockImportModEntry {
                    key,
                    name,
                    author: None,
                    category,
                    enabled: entry.enabled,
                    order,
                    status: DeadlockImportModStatus::GameBananaPending,
                    file_name,
                    bytes: None,
                    note,
                    gamebanana: Some(DeadlockImportGameBananaRef {
                        submission_id: sub_id,
                        section: section.clone(),
                        file_id: entry.mod_ref.file_id.filter(|&id| id > 0),
                        resolved_file_id: None,
                        resolved_file_name: None,
                        vpk_stem: entry
                            .mod_ref
                            .vpk_stem
                            .as_deref()
                            .map(|s| sanitize_label(s, 120))
                            .filter(|s| !s.is_empty()),
                        page_url: gamebanana_page_url(&section, sub_id),
                    }),
                });
            } else {
                mods.push(DeadlockImportModEntry {
                    key,
                    name: hint_name.unwrap_or_else(|| format!("Mod #{}", order + 1)),
                    author: None,
                    category,
                    enabled: false,
                    order,
                    status: DeadlockImportModStatus::Unresolvable,
                    file_name,
                    bytes: None,
                    note: Some("Missing GameBanana submission ID.".into()),
                    gamebanana: None,
                });
            }
        } else {
            let src_label = sanitize_label(&entry.source, 32);
            mods.push(DeadlockImportModEntry {
                key,
                name: hint_name.unwrap_or_else(|| format!("Mod #{}", order + 1)),
                author: None,
                category,
                enabled: false,
                order,
                status: DeadlockImportModStatus::Unresolvable,
                file_name,
                bytes: None,
                note: Some(format!(
                    "Source '{src_label}' cannot be downloaded automatically."
                )),
                gamebanana: None,
            });
        }
    }

    let crosshair = doc
        .extensions
        .as_ref()
        .and_then(|e| e.grimoire.as_ref())
        .and_then(|g| g.crosshair.as_ref())
        .and_then(convert_grimoire_crosshair);

    let mut cfg_files = Vec::new();
    if let Some(ext) = doc.extensions.as_ref().and_then(|e| e.grimoire.as_ref()) {
        if let Some(entry) = autoexec_cfg_entry(&ext.autoexec_commands) {
            cfg_files.push(entry);
        }
    }

    if mods.is_empty() && crosshair.is_none() && cfg_files.is_empty() {
        warnings.push("This portable profile does not contain any mods or settings.".into());
    }

    let suggested_profile_name = sanitize_profile_name(&doc.profile.name, "Imported profile");
    let review = DeadlockSetupImportReview {
        staging_id: String::new(),
        source_kind: DeadlockImportSourceKind::PortableProfile,
        source_label: source_label.to_string(),
        suggested_profile_name,
        profiles: Vec::new(),
        selected_profile_key: None,
        mods,
        crosshair,
        perf_review: None,
        gameplay: None,
        binds: None,
        cfg_files,
        warnings,
    };

    Ok(DeadlockStagedSetupImport {
        review,
        staged_mods: BTreeMap::new(),
        _keep_alive: None,
    })
}

pub fn inspect_deadlock_share_code(code: &str) -> Result<DeadlockStagedSetupImport, ProfileError> {
    let trimmed = code.trim();
    if trimmed.starts_with('{') {
        if trimmed.len() > MAX_INTERCHANGE_JSON_BYTES {
            return Err(ProfileError::Io(
                "Pasted JSON exceeds the size limit.".into(),
            ));
        }
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|err| ProfileError::Io(format!("Invalid JSON: {err}")))?;
        if val
            .get("format")
            .and_then(Value::as_str)
            .is_some_and(|f| f.eq_ignore_ascii_case("deadlock-mod-interchange"))
        {
            return inspect_mod_interchange_json(trimmed, None, None, "Pasted interchange JSON");
        }
        return inspect_mp1_json(trimmed, "Pasted .modprofile.json");
    }
    let json_text = decode_mp1_share_code_json(trimmed)?;
    inspect_mp1_json(&json_text, "Portable mp1 share code")
}

// ---------------------------------------------------------------------------
// `deadlock-mod-interchange` v1 parser (JSON, bundle folder, or ZIP)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeDocument {
    format: String,
    version: u32,
    #[serde(default)]
    source: Option<InterchangeSource>,
    #[serde(default)]
    mods: Vec<InterchangeMod>,
    #[serde(default)]
    profiles: Vec<InterchangeProfile>,
    #[serde(default)]
    crosshairs: Vec<InterchangeCrosshair>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeSource {
    #[serde(default)]
    manager: Option<String>,
    #[serde(default)]
    profile_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeMod {
    key: String,
    name: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    order: Option<usize>,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    origin: Option<InterchangeOrigin>,
    #[serde(default)]
    files: Vec<InterchangeFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeOrigin {
    provider: String,
    #[serde(default)]
    submission_type: Option<String>,
    #[serde(default)]
    submission_id: Option<Value>,
    #[serde(default)]
    file_id: Option<Value>,
    #[serde(default)]
    file_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeFile {
    name: String,
    path: String,
    #[serde(default)]
    selected: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeProfile {
    key: String,
    name: String,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    mods: Vec<InterchangeProfileModRef>,
    #[serde(default)]
    crosshair_key: Option<String>,
    #[serde(default)]
    autoexec: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeProfileModRef {
    mod_key: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    order: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterchangeCrosshair {
    key: String,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    convars: BTreeMap<String, String>,
}

fn json_value_to_u64(v: Option<&Value>) -> Option<u64> {
    match v? {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

pub fn inspect_mod_interchange_json(
    json_text: &str,
    bundle_root: Option<&Path>,
    keep_alive: Option<Arc<tempfile::TempDir>>,
    source_label: &str,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    let doc: InterchangeDocument = serde_json::from_str(json_text)
        .map_err(|err| ProfileError::Io(format!("Could not parse mod-interchange.json: {err}")))?;

    if !doc.format.eq_ignore_ascii_case("deadlock-mod-interchange") {
        return Err(ProfileError::Io(format!(
            "Unsupported interchange format '{}'.",
            sanitize_label(&doc.format, 48)
        )));
    }
    if doc.version != 1 {
        return Err(ProfileError::Io(format!(
            "Unsupported mod-interchange version {} (expected 1).",
            doc.version
        )));
    }

    let mut warnings = Vec::new();
    let mut indexed_mods: Vec<(usize, &InterchangeMod)> = doc.mods.iter().enumerate().collect();
    indexed_mods.sort_by_key(|(idx, m)| (m.order.unwrap_or(*idx), *idx));

    let mut mods = Vec::with_capacity(indexed_mods.len());
    let mut staged_mods = BTreeMap::new();
    let mut used_keys = BTreeSet::new();

    for (order, (_, entry)) in indexed_mods.into_iter().enumerate() {
        let base_key = sanitize_label(&entry.key, 96);
        let key = if base_key.is_empty() || used_keys.contains(&base_key) {
            format!("mod-{order}")
        } else {
            base_key
        };
        used_keys.insert(key.clone());

        let name = sanitize_label(&entry.name, 120);
        let name = if name.is_empty() {
            format!("Mod #{}", order + 1)
        } else {
            name
        };
        let author = entry
            .author
            .as_deref()
            .map(|s| sanitize_label(s, 80))
            .filter(|s| !s.is_empty());
        let category = entry
            .category
            .as_deref()
            .map(|s| sanitize_label(s, 60))
            .filter(|s| !s.is_empty());

        let gb_ref = entry.origin.as_ref().and_then(|origin| {
            if !origin.provider.eq_ignore_ascii_case("gamebanana") {
                return None;
            }
            let submission_id = json_value_to_u64(origin.submission_id.as_ref())?;
            if submission_id == 0 {
                return None;
            }
            let section = match origin.submission_type.as_deref() {
                Some(s) if s.eq_ignore_ascii_case("sound") => "sound".to_string(),
                _ => "mod".to_string(),
            };
            let file_id = json_value_to_u64(origin.file_id.as_ref()).filter(|&id| id > 0);
            Some(DeadlockImportGameBananaRef {
                submission_id,
                section: section.clone(),
                file_id,
                resolved_file_id: None,
                resolved_file_name: origin
                    .file_name
                    .as_deref()
                    .map(|s| sanitize_label(s, 120))
                    .filter(|s| !s.is_empty()),
                vpk_stem: None,
                page_url: gamebanana_page_url(&section, submission_id),
            })
        });

        let selected_files: Vec<&InterchangeFile> = entry
            .files
            .iter()
            .filter(|f| f.selected.unwrap_or(true))
            .collect();

        let mut vpks = Vec::new();
        let mut missing_local = false;
        if let Some(root) = bundle_root {
            for f in &selected_files {
                let rel = validate_relative_subpath(&f.path)?;
                let full = root.join(&rel);
                if full.is_file() && is_vpk_path(&full) {
                    let vpk_label = if selected_files.len() == 1 {
                        Some(name.as_str())
                    } else {
                        None
                    };
                    match stage_local_vpk(root, &full, vpk_label, keep_alive.clone()) {
                        Ok(staged) => vpks.push(staged),
                        Err(err) => {
                            warnings.push(format!("Skipped '{}': {}", f.name, err.message()));
                        }
                    }
                } else {
                    missing_local = true;
                }
            }
        } else if !selected_files.is_empty() {
            missing_local = true;
        }

        let (status, file_name, bytes, note) = if !vpks.is_empty() {
            let total_bytes: u64 = vpks.iter().map(|v| v.entry.bytes).sum();
            let first_name = selected_files
                .first()
                .map(|f| sanitize_label(&f.name, 120))
                .or_else(|| Some(vpks[0].entry.archive_path.clone()));
            let source = if let Some(ref gb) = gb_ref {
                DeadlockModSource::GameBanana {
                    id: gb.submission_id,
                    section: gb.section.clone(),
                    file_id: gb.file_id.unwrap_or(0),
                    file_name: first_name.clone().unwrap_or_else(|| "mod.vpk".to_string()),
                    page_url: gb.page_url.clone(),
                    author: author.clone(),
                    version: None,
                }
            } else {
                DeadlockModSource::Local {
                    file_name: first_name.clone().unwrap_or_else(|| "mod.vpk".to_string()),
                }
            };
            staged_mods.insert(
                key.clone(),
                StagedImportModPayload {
                    mod_key: key.clone(),
                    display_name: name.clone(),
                    author: author.clone(),
                    source,
                    vpks,
                },
            );
            (
                DeadlockImportModStatus::Local,
                first_name,
                Some(total_bytes),
                None,
            )
        } else if let Some(ref gb) = gb_ref {
            (
                DeadlockImportModStatus::GameBananaPending,
                gb.resolved_file_name.clone(),
                None,
                Some("Bundled VPK not present; will download from GameBanana.".into()),
            )
        } else {
            let note = if missing_local {
                Some("Bundled VPK file was not found next to mod-interchange.json.".into())
            } else {
                Some("No VPK files listed for this mod.".into())
            };
            (DeadlockImportModStatus::Missing, None, None, note)
        };

        mods.push(DeadlockImportModEntry {
            key,
            name,
            author,
            category,
            enabled: entry.enabled && status != DeadlockImportModStatus::Missing,
            order,
            status,
            file_name,
            bytes,
            note,
            gamebanana: gb_ref,
        });
    }

    let mut crosshairs_by_key: BTreeMap<String, DeadlockCrosshairConfig> = BTreeMap::new();
    let mut active_crosshair: Option<DeadlockCrosshairConfig> = None;
    for ch in &doc.crosshairs {
        if let Some(parsed) = parse_crosshair_from_map(&ch.convars) {
            if ch.active && active_crosshair.is_none() {
                active_crosshair = Some(parsed.clone());
            }
            crosshairs_by_key.insert(ch.key.clone(), parsed);
        }
    }
    if active_crosshair.is_none() {
        active_crosshair = crosshairs_by_key.values().next().cloned();
    }

    let valid_mod_keys: BTreeSet<&str> = mods.iter().map(|m| m.key.as_str()).collect();
    let mut profiles = Vec::new();
    for (idx, p) in doc.profiles.iter().enumerate() {
        let mut refs: Vec<(usize, &InterchangeProfileModRef)> = p.mods.iter().enumerate().collect();
        refs.sort_by_key(|(i, r)| (r.order.unwrap_or(*i), *i));
        let mut mod_keys = Vec::new();
        let mut mod_enabled = BTreeMap::new();
        for (_, r) in refs {
            if valid_mod_keys.contains(r.mod_key.as_str()) {
                mod_keys.push(r.mod_key.clone());
                mod_enabled.insert(r.mod_key.clone(), r.enabled);
            }
        }
        let p_crosshair = p
            .crosshair_key
            .as_deref()
            .and_then(|ck| crosshairs_by_key.get(ck).cloned());
        let autoexec_commands: Vec<String> = p
            .autoexec
            .iter()
            .take(MAX_AUTOEXEC_LINES)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        profiles.push(DeadlockImportProfileOption {
            key: if p.key.trim().is_empty() {
                format!("profile-{idx}")
            } else {
                sanitize_label(&p.key, 64)
            },
            name: sanitize_profile_name(&p.name, &format!("Profile {}", idx + 1)),
            active: p.active,
            mod_keys,
            mod_enabled,
            crosshair: p_crosshair,
            autoexec_commands,
        });
    }

    let selected_profile = profiles
        .iter()
        .find(|p| p.active)
        .or_else(|| profiles.first())
        .cloned();
    let selected_profile_key = selected_profile.as_ref().map(|p| p.key.clone());

    let crosshair = selected_profile
        .as_ref()
        .and_then(|p| p.crosshair.clone())
        .or(active_crosshair);

    let mut cfg_files = Vec::new();
    if let Some(ref sp) = selected_profile {
        if let Some(entry) = autoexec_cfg_entry(&sp.autoexec_commands) {
            cfg_files.push(entry);
        }
    }

    let manager_name = doc
        .source
        .as_ref()
        .and_then(|s| s.manager.as_deref())
        .map(|s| sanitize_label(s, 64))
        .filter(|s| !s.is_empty());
    let full_source_label = match manager_name {
        Some(ref mgr) => format!("{source_label} ({mgr})"),
        None => source_label.to_string(),
    };

    let suggested_profile_name = selected_profile
        .as_ref()
        .map(|p| p.name.clone())
        .or_else(|| {
            doc.source
                .as_ref()
                .and_then(|s| s.profile_name.as_deref())
                .map(|n| sanitize_profile_name(n, "Imported setup"))
        })
        .unwrap_or_else(|| "Imported setup".to_string());

    let review = DeadlockSetupImportReview {
        staging_id: String::new(),
        source_kind: DeadlockImportSourceKind::ModInterchange,
        source_label: full_source_label,
        suggested_profile_name,
        profiles,
        selected_profile_key,
        mods,
        crosshair,
        perf_review: None,
        gameplay: None,
        binds: None,
        cfg_files,
        warnings,
    };

    Ok(DeadlockStagedSetupImport {
        review,
        staged_mods,
        _keep_alive: keep_alive,
    })
}

// ---------------------------------------------------------------------------
// External mod manager auto-detection (DMM & Grimoire)
// ---------------------------------------------------------------------------

#[cfg(not(test))]
fn default_external_manager_search_dirs() -> Vec<(DeadlockExternalManagerKind, PathBuf)> {
    let mut out = Vec::new();

    #[cfg(target_os = "windows")]
    {
        for var in ["APPDATA", "LOCALAPPDATA"] {
            if let Ok(base) = std::env::var(var) {
                let p = PathBuf::from(base);
                out.push((
                    DeadlockExternalManagerKind::DeadlockModManager,
                    p.join("dev.stormix.deadlock-mod-manager"),
                ));
                out.push((DeadlockExternalManagerKind::Grimoire, p.join("grimoire")));
                out.push((DeadlockExternalManagerKind::Grimoire, p.join("Grimoire")));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(xdg_data) = std::env::var("XDG_DATA_HOME") {
            let p = PathBuf::from(xdg_data);
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                p.join("dev.stormix.deadlock-mod-manager"),
            ));
            out.push((DeadlockExternalManagerKind::Grimoire, p.join("grimoire")));
        }
        if let Ok(xdg_cfg) = std::env::var("XDG_CONFIG_HOME") {
            let p = PathBuf::from(xdg_cfg);
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                p.join("dev.stormix.deadlock-mod-manager"),
            ));
            out.push((DeadlockExternalManagerKind::Grimoire, p.join("grimoire")));
            out.push((DeadlockExternalManagerKind::Grimoire, p.join("Grimoire")));
        }
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                h.join(".local/share/dev.stormix.deadlock-mod-manager"),
            ));
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                h.join(".config/dev.stormix.deadlock-mod-manager"),
            ));
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                h.join(".var/app/dev.stormix.deadlock-mod-manager/data/dev.stormix.deadlock-mod-manager"),
            ));
            out.push((
                DeadlockExternalManagerKind::DeadlockModManager,
                h.join(".var/app/dev.stormix.deadlock-mod-manager/config/dev.stormix.deadlock-mod-manager"),
            ));
            out.push((
                DeadlockExternalManagerKind::Grimoire,
                h.join(".config/grimoire"),
            ));
            out.push((
                DeadlockExternalManagerKind::Grimoire,
                h.join(".config/Grimoire"),
            ));
            out.push((
                DeadlockExternalManagerKind::Grimoire,
                h.join(".local/share/grimoire"),
            ));
            out.push((
                DeadlockExternalManagerKind::Grimoire,
                h.join(".var/app/com.grimoire.modmanager/config/grimoire"),
            ));
        }
    }

    out
}

#[cfg(test)]
fn default_external_manager_search_dirs() -> Vec<(DeadlockExternalManagerKind, PathBuf)> {
    // Tests must pass explicit search roots so they never read real user app data.
    Vec::new()
}

fn is_dmm_dir(dir: &Path) -> bool {
    dir.join("state.json").is_file()
        || dir.join(".dmm.json").is_file()
        || (dir.join("mods").is_dir() && dir.join("settings.json").is_file())
}

fn is_grimoire_dir(dir: &Path) -> bool {
    dir.join("profiles.json").is_file()
        || dir.join("mod-metadata.json").is_file()
        || dir.join("grimoire.json").is_file()
}

pub fn detect_deadlock_external_managers(deadlock_root: &Path) -> Vec<DetectedDeadlockManager> {
    let candidates = default_external_manager_search_dirs();
    detect_deadlock_external_managers_in(deadlock_root, &candidates)
}

pub fn detect_deadlock_external_managers_in(
    deadlock_root: &Path,
    candidates: &[(DeadlockExternalManagerKind, PathBuf)],
) -> Vec<DetectedDeadlockManager> {
    let mut found = Vec::new();
    let mut seen_paths = BTreeSet::new();
    let mut found_dmm = false;
    let mut found_grimoire = false;

    for (kind, path) in candidates {
        if !path.is_dir() {
            continue;
        }
        let Ok(canon) = fs::canonicalize(path) else {
            continue;
        };
        if !seen_paths.insert(canon.clone()) {
            continue;
        }
        match kind {
            DeadlockExternalManagerKind::DeadlockModManager if is_dmm_dir(&canon) => {
                if let Ok(staged) = inspect_dmm_directory(&canon, Some(deadlock_root)) {
                    let mod_count = staged.review.mods.len();
                    let profile_count = staged.review.profiles.len();
                    found.push(DetectedDeadlockManager {
                        kind: *kind,
                        name: kind.display_name().to_string(),
                        root_path: canon.display().to_string(),
                        summary: format_manager_summary(mod_count, profile_count),
                        profile_count,
                        mod_count,
                    });
                    found_dmm = true;
                }
            }
            DeadlockExternalManagerKind::Grimoire if is_grimoire_dir(&canon) => {
                if let Ok(staged) = inspect_grimoire_directory(&canon, Some(deadlock_root)) {
                    let mod_count = staged.review.mods.len();
                    let profile_count = staged.review.profiles.len();
                    found.push(DetectedDeadlockManager {
                        kind: *kind,
                        name: kind.display_name().to_string(),
                        root_path: canon.display().to_string(),
                        summary: format_manager_summary(mod_count, profile_count),
                        profile_count,
                        mod_count,
                    });
                    found_grimoire = true;
                }
            }
            _ => {}
        }
    }

    // Fallback: detect DMM directly from Deadlock's `game/citadel/addons/.dmm.json`
    let addons_dir = live_addons_dir(deadlock_root);
    if !found_dmm && addons_dir.join(".dmm.json").is_file() {
        if let Ok(staged) = inspect_dmm_directory(&addons_dir, Some(deadlock_root)) {
            let mod_count = staged.review.mods.len();
            let profile_count = staged.review.profiles.len();
            found.push(DetectedDeadlockManager {
                kind: DeadlockExternalManagerKind::DeadlockModManager,
                name: DeadlockExternalManagerKind::DeadlockModManager
                    .display_name()
                    .to_string(),
                root_path: addons_dir.display().to_string(),
                summary: format_manager_summary(mod_count, profile_count),
                profile_count,
                mod_count,
            });
        }
    }

    // Fallback: detect Grimoire directly from `game/citadel/grimoire`
    let grimoire_game_dir = citadel_dir(deadlock_root).join("grimoire");
    if !found_grimoire && grimoire_game_dir.is_dir() {
        if let Ok(staged) = inspect_grimoire_directory(&grimoire_game_dir, Some(deadlock_root)) {
            if !staged.review.mods.is_empty() {
                let mod_count = staged.review.mods.len();
                let profile_count = staged.review.profiles.len();
                found.push(DetectedDeadlockManager {
                    kind: DeadlockExternalManagerKind::Grimoire,
                    name: DeadlockExternalManagerKind::Grimoire
                        .display_name()
                        .to_string(),
                    root_path: grimoire_game_dir.display().to_string(),
                    summary: format_manager_summary(mod_count, profile_count),
                    profile_count,
                    mod_count,
                });
            }
        }
    }

    found
}

fn format_manager_summary(mod_count: usize, profile_count: usize) -> String {
    let mods_part = if mod_count == 1 {
        "1 mod".to_string()
    } else {
        format!("{mod_count} mods")
    };
    if profile_count > 0 {
        let profiles_part = if profile_count == 1 {
            "1 profile".to_string()
        } else {
            format!("{profile_count} profiles")
        };
        format!("{mods_part} · {profiles_part}")
    } else {
        mods_part
    }
}

// ---------------------------------------------------------------------------
// Deadlock Mod Manager (DMM) reader (`state.json` + `.dmm.json` + cache)
// ---------------------------------------------------------------------------

#[derive(Debug, Default)]
struct DmmManifestMod {
    enabled: bool,
    order: Option<usize>,
    shard: Option<u8>,
    current_vpks: Vec<String>,
    disabled_vpks: Vec<String>,
    original_vpk_names: Vec<String>,
}

fn parse_dmm_manifest(path: &Path) -> BTreeMap<String, DmmManifestMod> {
    let Ok(text) = read_small_text_bounded(path, MAX_INTERCHANGE_JSON_BYTES) else {
        return BTreeMap::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&text) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    let Some(mods_obj) = val.get("mods").and_then(Value::as_object) else {
        return out;
    };
    for (mod_id, item) in mods_obj {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let str_vec = |k: &str| -> Vec<String> {
            obj.get(k)
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };
        out.insert(
            mod_id.clone(),
            DmmManifestMod {
                enabled: obj.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                order: obj.get("order").and_then(Value::as_u64).map(|n| n as usize),
                shard: obj.get("shard").and_then(Value::as_u64).map(|n| n as u8),
                current_vpks: str_vec("currentVpks"),
                disabled_vpks: str_vec("disabledVpks"),
                original_vpk_names: str_vec("originalVpkNames"),
            },
        );
    }
    out
}

fn find_vpks_in_dir(dir: &Path, max_depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((cur, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if metadata_is_link(&meta) {
                continue;
            }
            if meta.is_file() && is_vpk_path(&path) {
                out.push(path);
            } else if meta.is_dir() && depth < max_depth {
                stack.push((path, depth + 1));
            }
        }
    }
    out.sort();
    out
}

fn dmm_addon_search_roots(deadlock_root: Option<&Path>, dmm_dir: &Path) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(root) = deadlock_root {
        let citadel = citadel_dir(root);
        let addons = citadel.join("addons");
        if addons.is_dir() {
            roots.push(addons);
        }
        for i in 1..=9 {
            let shard = citadel.join(format!("addons{i}"));
            if shard.is_dir() {
                roots.push(shard);
            }
        }
    }
    if dmm_dir.join(".dmm.json").is_file() && !roots.iter().any(|r| r == dmm_dir) {
        roots.push(dmm_dir.to_path_buf());
    }
    roots
}

fn parse_dmm_state_root(val: &Value) -> Option<Value> {
    // DMM's Tauri store (`state.json`) may store Zustand state under `"local-config"`,
    // `"state"`, or directly at the top level. Sometimes the value is a JSON string.
    for key in ["local-config", "persisted-state", "state"] {
        if let Some(inner) = val.get(key) {
            if let Some(s) = inner.as_str() {
                if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                    if let Some(st) = parsed.get("state") {
                        return Some(st.clone());
                    }
                    return Some(parsed);
                }
            } else if inner.is_object() {
                if let Some(st) = inner.get("state") {
                    return Some(st.clone());
                }
                return Some(inner.clone());
            }
        }
    }
    if val.get("localMods").is_some() || val.get("profiles").is_some() {
        return Some(val.clone());
    }
    None
}

fn extract_dmm_crosshair_from_value(val: &Value) -> Option<DeadlockCrosshairConfig> {
    if let Some(convars_obj) = val.get("convars").and_then(Value::as_object) {
        let map: BTreeMap<String, String> = convars_obj
            .iter()
            .filter_map(|(k, v)| match v {
                Value::String(s) => Some((k.clone(), s.clone())),
                Value::Number(n) => Some((k.clone(), n.to_string())),
                Value::Bool(b) => Some((k.clone(), if *b { "1" } else { "0" }.to_string())),
                _ => None,
            })
            .collect();
        if let Some(cfg) = parse_crosshair_from_map(&map) {
            return Some(cfg);
        }
    }
    if let Ok(grimoire_like) = serde_json::from_value::<GrimoirePortableCrosshair>(val.clone()) {
        if let Some(cfg) = convert_grimoire_crosshair(&grimoire_like) {
            return Some(cfg);
        }
    }
    None
}

pub fn inspect_dmm_directory(
    dmm_dir: &Path,
    deadlock_root: Option<&Path>,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    if !dmm_dir.is_dir() {
        return Err(ProfileError::Io(format!(
            "Deadlock Mod Manager folder not found: {}",
            dmm_dir.display()
        )));
    }

    let mut warnings = Vec::new();
    let addon_roots = dmm_addon_search_roots(deadlock_root, dmm_dir);

    // Load `.dmm.json` manifests from addons dir or chosen folder.
    let mut manifest_mods = BTreeMap::new();
    if dmm_dir.join(".dmm.json").is_file() {
        manifest_mods.extend(parse_dmm_manifest(&dmm_dir.join(".dmm.json")));
    }
    if let Some(root) = deadlock_root {
        let live_manifest = live_addons_dir(root).join(".dmm.json");
        if live_manifest.is_file() {
            for (k, v) in parse_dmm_manifest(&live_manifest) {
                manifest_mods.entry(k).or_insert(v);
            }
        }
    }

    // Load `state.json` if present.
    let state_val = dmm_dir
        .join("state.json")
        .is_file()
        .then(|| read_small_text_bounded(&dmm_dir.join("state.json"), MAX_MANAGER_STORE_BYTES).ok())
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|root_val| parse_dmm_state_root(&root_val));

    let mut mods = Vec::new();
    let mut staged_mods = BTreeMap::new();
    let mut seen_ids = BTreeSet::new();
    let mut profiles = Vec::new();
    let mut selected_profile_key = None;
    let mut crosshair = None;

    if let Some(ref st) = state_val {
        if let Some(local_mods) = st.get("localMods").and_then(Value::as_array) {
            for (idx, item) in local_mods.iter().enumerate() {
                let Some(obj) = item.as_object() else {
                    continue;
                };
                let mod_id = obj
                    .get("remoteId")
                    .or_else(|| obj.get("id"))
                    .and_then(|v| match v {
                        Value::String(s) => Some(s.clone()),
                        Value::Number(n) => Some(n.to_string()),
                        _ => None,
                    })
                    .unwrap_or_else(|| format!("dmm-{idx}"));
                if !seen_ids.insert(mod_id.clone()) {
                    continue;
                }

                let name = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .map(|s| sanitize_label(s, 120))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| mod_id.clone());
                let author = obj
                    .get("author")
                    .and_then(Value::as_str)
                    .map(|s| sanitize_label(s, 80))
                    .filter(|s| !s.is_empty());
                let category = obj
                    .get("category")
                    .and_then(Value::as_str)
                    .map(|s| sanitize_label(s, 60))
                    .filter(|s| !s.is_empty());
                let manifest_entry = manifest_mods.get(&mod_id);
                let enabled = obj
                    .get("status")
                    .and_then(Value::as_str)
                    .map(|s| s.eq_ignore_ascii_case("installed"))
                    .or_else(|| manifest_entry.map(|m| m.enabled))
                    .unwrap_or(true);
                let order = obj
                    .get("loadOrder")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .or_else(|| manifest_entry.and_then(|m| m.order))
                    .unwrap_or(idx);

                let gb_ref = obj
                    .get("remoteUrl")
                    .and_then(Value::as_str)
                    .and_then(parse_gamebanana_url)
                    .or_else(|| {
                        mod_id
                            .parse::<u64>()
                            .ok()
                            .filter(|&id| id > 0)
                            .map(|id| ("mod".to_string(), id))
                    })
                    .map(|(section, submission_id)| DeadlockImportGameBananaRef {
                        submission_id,
                        section: section.clone(),
                        file_id: None,
                        resolved_file_id: None,
                        resolved_file_name: None,
                        vpk_stem: None,
                        page_url: gamebanana_page_url(&section, submission_id),
                    });

                // Resolve local VPKs from DMM cache or Deadlock addons shards.
                let mut found_vpks: Vec<(PathBuf, PathBuf)> = Vec::new();
                for sub in [
                    dmm_dir.join("mods").join(&mod_id).join("files"),
                    dmm_dir.join("mods").join(&mod_id),
                ] {
                    if sub.is_dir() {
                        for p in find_vpks_in_dir(&sub, 2) {
                            found_vpks.push((dmm_dir.to_path_buf(), p));
                        }
                        if !found_vpks.is_empty() {
                            break;
                        }
                    }
                }
                if found_vpks.is_empty() {
                    let mut wanted_names: Vec<String> = obj
                        .get("installedVpks")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    if let Some(m) = manifest_entry {
                        wanted_names.extend(m.current_vpks.iter().cloned());
                        wanted_names.extend(m.disabled_vpks.iter().cloned());
                    }
                    for vpk_name in wanted_names {
                        if let Ok(rel) = validate_relative_subpath(&vpk_name) {
                            for root in &addon_roots {
                                let candidate = root.join(&rel);
                                if candidate.is_file() && is_vpk_path(&candidate) {
                                    found_vpks.push((root.clone(), candidate));
                                    break;
                                }
                            }
                        }
                    }
                }

                let mut vpks = Vec::new();
                for (base_root, vpk_path) in &found_vpks {
                    let label = if found_vpks.len() == 1 {
                        Some(name.as_str())
                    } else {
                        None
                    };
                    match stage_local_vpk(base_root, vpk_path, label, None) {
                        Ok(staged) => vpks.push(staged),
                        Err(err) => {
                            warnings.push(format!("Skipped '{}': {}", name, err.message()));
                        }
                    }
                }

                let (status, file_name, bytes, note) = if !vpks.is_empty() {
                    let total_bytes: u64 = vpks.iter().map(|v| v.entry.bytes).sum();
                    let fname = found_vpks
                        .first()
                        .and_then(|(_, p)| p.file_name())
                        .and_then(|n| n.to_str())
                        .map(str::to_string);
                    let source = if let Some(ref gb) = gb_ref {
                        DeadlockModSource::GameBanana {
                            id: gb.submission_id,
                            section: gb.section.clone(),
                            file_id: gb.file_id.unwrap_or(0),
                            file_name: fname.clone().unwrap_or_else(|| "mod.vpk".into()),
                            page_url: gb.page_url.clone(),
                            author: author.clone(),
                            version: None,
                        }
                    } else {
                        DeadlockModSource::Local {
                            file_name: fname.clone().unwrap_or_else(|| "mod.vpk".into()),
                        }
                    };
                    staged_mods.insert(
                        mod_id.clone(),
                        StagedImportModPayload {
                            mod_key: mod_id.clone(),
                            display_name: name.clone(),
                            author: author.clone(),
                            source,
                            vpks,
                        },
                    );
                    (
                        DeadlockImportModStatus::Local,
                        fname,
                        Some(total_bytes),
                        None,
                    )
                } else if gb_ref.is_some() {
                    (
                        DeadlockImportModStatus::GameBananaPending,
                        None,
                        None,
                        Some("Local VPK cache not found; can re-download from GameBanana.".into()),
                    )
                } else {
                    (
                        DeadlockImportModStatus::Missing,
                        None,
                        None,
                        Some("Local VPK file not found in Deadlock Mod Manager.".into()),
                    )
                };

                mods.push(DeadlockImportModEntry {
                    key: mod_id,
                    name,
                    author,
                    category,
                    enabled: enabled && status != DeadlockImportModStatus::Missing,
                    order,
                    status,
                    file_name,
                    bytes,
                    note,
                    gamebanana: gb_ref,
                });
            }
        }

        // Parse DMM profiles if present.
        let active_id = st
            .get("activeProfileId")
            .and_then(Value::as_str)
            .map(str::to_string);
        if let Some(prof_map) = st.get("profiles").and_then(Value::as_object) {
            for (pkey, pval) in prof_map {
                let Some(pobj) = pval.as_object() else {
                    continue;
                };
                let pname = pobj
                    .get("name")
                    .and_then(Value::as_str)
                    .map(|s| sanitize_profile_name(s, pkey))
                    .unwrap_or_else(|| sanitize_profile_name(pkey, "DMM Profile"));
                let is_active = active_id.as_deref() == Some(pkey.as_str());
                let mut mod_keys = Vec::new();
                let mut mod_enabled = BTreeMap::new();
                if let Some(enabled_map) = pobj.get("enabledMods").and_then(Value::as_object) {
                    for (mid, entry_val) in enabled_map {
                        if seen_ids.contains(mid) {
                            let en = entry_val
                                .get("enabled")
                                .and_then(Value::as_bool)
                                .or_else(|| entry_val.as_bool())
                                .unwrap_or(true);
                            mod_keys.push(mid.clone());
                            mod_enabled.insert(mid.clone(), en);
                        }
                    }
                }
                let p_crosshair = pobj
                    .get("crosshair")
                    .and_then(extract_dmm_crosshair_from_value);
                profiles.push(DeadlockImportProfileOption {
                    key: pkey.clone(),
                    name: pname,
                    active: is_active,
                    mod_keys,
                    mod_enabled,
                    crosshair: p_crosshair,
                    autoexec_commands: Vec::new(),
                });
            }
        }

        // Parse DMM crosshair config if present.
        crosshair = st
            .get("activeCrosshair")
            .or_else(|| st.get("crosshair"))
            .and_then(extract_dmm_crosshair_from_value)
            .or_else(|| {
                st.get("crosshairs")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.iter().find_map(extract_dmm_crosshair_from_value))
            });
    }

    // Also include any `.dmm.json` manifest mods not already found via `state.json`.
    for (mod_id, m) in &manifest_mods {
        if !seen_ids.insert(mod_id.clone()) {
            continue;
        }
        let mut found_vpks = Vec::new();
        for name in m.current_vpks.iter().chain(m.disabled_vpks.iter()) {
            if let Ok(rel) = validate_relative_subpath(name) {
                for root in &addon_roots {
                    let candidate = root.join(&rel);
                    if candidate.is_file() && is_vpk_path(&candidate) {
                        found_vpks.push((root.clone(), candidate));
                        break;
                    }
                }
            }
        }
        let display_name = m
            .original_vpk_names
            .first()
            .map(|n| derive_deadlock_mod_title(None, n, n, None, None, 1))
            .unwrap_or_else(|| format!("DMM mod {mod_id}"));
        let mut vpks = Vec::new();
        for (base_root, vpk_path) in &found_vpks {
            let label = if found_vpks.len() == 1 {
                Some(display_name.as_str())
            } else {
                None
            };
            if let Ok(staged) = stage_local_vpk(base_root, vpk_path, label, None) {
                vpks.push(staged);
            }
        }
        let order = m.order.unwrap_or(mods.len());
        let (status, file_name, bytes, note) = if !vpks.is_empty() {
            let total_bytes: u64 = vpks.iter().map(|v| v.entry.bytes).sum();
            let fname = found_vpks
                .first()
                .and_then(|(_, p)| p.file_name())
                .and_then(|n| n.to_str())
                .map(str::to_string);
            staged_mods.insert(
                mod_id.clone(),
                StagedImportModPayload {
                    mod_key: mod_id.clone(),
                    display_name: display_name.clone(),
                    author: None,
                    source: DeadlockModSource::Local {
                        file_name: fname.clone().unwrap_or_else(|| "mod.vpk".into()),
                    },
                    vpks,
                },
            );
            (
                DeadlockImportModStatus::Local,
                fname,
                Some(total_bytes),
                None,
            )
        } else {
            (
                DeadlockImportModStatus::Missing,
                m.current_vpks.first().cloned(),
                None,
                Some("VPK file referenced in .dmm.json was not found in addons.".into()),
            )
        };
        let shard_note = m
            .shard
            .filter(|&s| s > 0)
            .map(|s| format!("From addons shard {s}"));
        mods.push(DeadlockImportModEntry {
            key: mod_id.clone(),
            name: display_name,
            author: None,
            category: None,
            enabled: m.enabled && status == DeadlockImportModStatus::Local,
            order,
            status,
            file_name,
            bytes,
            note: note.or(shard_note),
            gamebanana: None,
        });
    }

    mods.sort_by_key(|m| m.order);
    for (idx, m) in mods.iter_mut().enumerate() {
        m.order = idx;
    }

    if let Some(active) = profiles
        .iter()
        .find(|p| p.active)
        .or_else(|| profiles.first())
    {
        selected_profile_key = Some(active.key.clone());
        if crosshair.is_none() {
            crosshair = active.crosshair.clone();
        }
    }

    if mods.is_empty() && crosshair.is_none() {
        warnings.push("No Deadlock Mod Manager mods or profiles were found in this folder.".into());
    }

    let suggested_profile_name = profiles
        .iter()
        .find(|p| Some(p.key.as_str()) == selected_profile_key.as_deref())
        .map(|p| p.name.clone())
        .unwrap_or_else(|| "Deadlock Mod Manager".to_string());

    Ok(DeadlockStagedSetupImport {
        review: DeadlockSetupImportReview {
            staging_id: String::new(),
            source_kind: DeadlockImportSourceKind::DeadlockModManager,
            source_label: format!("Deadlock Mod Manager ({})", dmm_dir.display()),
            suggested_profile_name,
            profiles,
            selected_profile_key,
            mods,
            crosshair,
            perf_review: None,
            gameplay: None,
            binds: None,
            cfg_files: Vec::new(),
            warnings,
        },
        staged_mods,
        _keep_alive: None,
    })
}

// ---------------------------------------------------------------------------
// Grimoire local directory reader
// ---------------------------------------------------------------------------

pub fn inspect_grimoire_directory(
    grimoire_dir: &Path,
    deadlock_root: Option<&Path>,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    if !grimoire_dir.is_dir() {
        return Err(ProfileError::Io(format!(
            "Grimoire folder not found: {}",
            grimoire_dir.display()
        )));
    }

    let mut warnings = Vec::new();
    let mut mods = Vec::new();
    let mut staged_mods = BTreeMap::new();
    let mut profiles = Vec::new();
    let mut crosshair = None;
    let mut cfg_files = Vec::new();

    // Collect metadata from `mod-metadata.json` if present (maps filename/stem -> metadata).
    let mut meta_by_file: BTreeMap<String, Value> = BTreeMap::new();
    let meta_path = grimoire_dir.join("mod-metadata.json");
    if meta_path.is_file() {
        if let Ok(text) = read_small_text_bounded(&meta_path, MAX_MANAGER_STORE_BYTES) {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                if let Some(obj) = val.as_object() {
                    for (k, v) in obj {
                        meta_by_file.insert(k.to_ascii_lowercase(), v.clone());
                    }
                } else if let Some(arr) = val.as_array() {
                    for item in arr {
                        if let Some(fname) = item
                            .get("fileName")
                            .or_else(|| item.get("vpkName"))
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                        {
                            meta_by_file.insert(fname.to_ascii_lowercase(), item.clone());
                        }
                    }
                }
            }
        }
    }

    // Collect VPK candidates across Grimoire's priority folder, addons shards, disabled folder, and chosen dir.
    let mut vpk_sources: Vec<(PathBuf, PathBuf, bool)> = Vec::new();
    let mut seen_canon = BTreeSet::new();
    let mut scan_root = |root: &Path, enabled_default: bool| {
        if !root.is_dir() {
            return;
        }
        for p in find_vpks_in_dir(root, 2) {
            let Ok(canon) = fs::canonicalize(&p) else {
                continue;
            };
            if seen_canon.insert(canon) {
                let is_disabled = p.components().any(|c| {
                    c.as_os_str()
                        .to_string_lossy()
                        .eq_ignore_ascii_case(".disabled")
                });
                vpk_sources.push((root.to_path_buf(), p, enabled_default && !is_disabled));
            }
        }
    };

    if let Some(root) = deadlock_root {
        let citadel = citadel_dir(root);
        scan_root(&citadel.join("grimoire"), true);
        scan_root(&citadel.join("addons"), true);
        for i in 1..=9 {
            scan_root(&citadel.join(format!("addons{i}")), true);
        }
        scan_root(&citadel.join("addons").join(".disabled"), false);
    }
    scan_root(grimoire_dir, true);

    let citadel = deadlock_root.map(citadel_dir);
    for (idx, (base_root, vpk_path, enabled_default)) in vpk_sources.iter().enumerate() {
        let file_name = vpk_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        let meta = meta_by_file.get(&file_name.to_ascii_lowercase());
        let name = meta
            .and_then(|m| m.get("name").and_then(Value::as_str))
            .map(|s| sanitize_label(s, 120))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                derive_deadlock_mod_title(None, &file_name, &file_name, None, None, 1)
            });
        let author = meta
            .and_then(|m| m.get("author").and_then(Value::as_str))
            .map(|s| sanitize_label(s, 80))
            .filter(|s| !s.is_empty());
        let category = meta
            .and_then(|m| m.get("category").and_then(Value::as_str))
            .map(|s| sanitize_label(s, 60))
            .filter(|s| !s.is_empty());
        let gb_ref = meta.and_then(|m| {
            let sub_id = json_value_to_u64(
                m.get("gameBananaId")
                    .or_else(|| m.get("submissionId"))
                    .or_else(|| m.get("modId")),
            )?;
            if sub_id == 0 {
                return None;
            }
            let section = match m.get("section").and_then(Value::as_str) {
                Some(s) if s.eq_ignore_ascii_case("sound") => "sound".to_string(),
                _ => "mod".to_string(),
            };
            Some(DeadlockImportGameBananaRef {
                submission_id: sub_id,
                section: section.clone(),
                file_id: json_value_to_u64(m.get("fileId")),
                resolved_file_id: None,
                resolved_file_name: Some(file_name.clone()),
                vpk_stem: None,
                page_url: gamebanana_page_url(&section, sub_id),
            })
        });

        match stage_local_vpk(base_root, vpk_path, Some(&name), None) {
            Ok(staged) => {
                let bytes = staged.entry.bytes;
                // Several folders can hold the same pakNN_dir.vpk name.
                let key = citadel
                    .as_deref()
                    .and_then(|citadel| vpk_path.strip_prefix(citadel).ok())
                    .unwrap_or(vpk_path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let source = if let Some(ref gb) = gb_ref {
                    DeadlockModSource::GameBanana {
                        id: gb.submission_id,
                        section: gb.section.clone(),
                        file_id: gb.file_id.unwrap_or(0),
                        file_name: file_name.clone(),
                        page_url: gb.page_url.clone(),
                        author: author.clone(),
                        version: None,
                    }
                } else {
                    DeadlockModSource::Local {
                        file_name: file_name.clone(),
                    }
                };
                staged_mods.insert(
                    key.clone(),
                    StagedImportModPayload {
                        mod_key: key.clone(),
                        display_name: name.clone(),
                        author: author.clone(),
                        source,
                        vpks: vec![staged],
                    },
                );
                mods.push(DeadlockImportModEntry {
                    key,
                    name,
                    author,
                    category,
                    enabled: *enabled_default,
                    order: idx,
                    status: DeadlockImportModStatus::Local,
                    file_name: Some(file_name),
                    bytes: Some(bytes),
                    note: None,
                    gamebanana: gb_ref,
                });
            }
            Err(err) => {
                warnings.push(format!("Skipped '{file_name}': {}", err.message()));
            }
        }
    }

    // Parse Grimoire `profiles.json` if present.
    let profiles_path = grimoire_dir.join("profiles.json");
    if profiles_path.is_file() {
        if let Ok(text) = read_small_text_bounded(&profiles_path, MAX_INTERCHANGE_JSON_BYTES) {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                let items: Vec<&Value> = if let Some(arr) = val.as_array() {
                    arr.iter().collect()
                } else if let Some(arr) = val.get("profiles").and_then(Value::as_array) {
                    arr.iter().collect()
                } else {
                    Vec::new()
                };
                let active_id = val.get("activeProfileId").and_then(Value::as_str);
                for (idx, p) in items.into_iter().enumerate() {
                    let Some(obj) = p.as_object() else {
                        continue;
                    };
                    let key = obj
                        .get("id")
                        .and_then(Value::as_str)
                        .map(|s| sanitize_label(s, 64))
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| format!("grimoire-profile-{idx}"));
                    let name = obj
                        .get("name")
                        .and_then(Value::as_str)
                        .map(|s| sanitize_profile_name(s, &format!("Grimoire Profile {}", idx + 1)))
                        .unwrap_or_else(|| format!("Grimoire Profile {}", idx + 1));
                    let active = obj.get("active").and_then(Value::as_bool).unwrap_or(false)
                        || active_id == Some(key.as_str());
                    let mut mod_keys = Vec::new();
                    let mut mod_enabled = BTreeMap::new();
                    if let Some(m_arr) = obj.get("mods").and_then(Value::as_array) {
                        for item in m_arr {
                            let mk = item
                                .as_str()
                                .or_else(|| item.get("fileName").and_then(Value::as_str))
                                .or_else(|| item.get("vpkName").and_then(Value::as_str));
                            if let Some(k) = mk {
                                let en =
                                    item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                                let matches: Vec<&DeadlockImportModEntry> = mods
                                    .iter()
                                    .filter(|m| m.file_name.as_deref() == Some(k))
                                    .collect();
                                // A name shared by several files does not say which one is meant.
                                let ambiguous = matches.len() > 1;
                                for m in matches {
                                    if !mod_enabled.contains_key(&m.key) {
                                        mod_keys.push(m.key.clone());
                                    }
                                    *mod_enabled.entry(m.key.clone()).or_insert(false) |=
                                        en && (m.enabled || !ambiguous);
                                }
                            }
                        }
                    }
                    let p_crosshair = obj
                        .get("crosshair")
                        .and_then(extract_dmm_crosshair_from_value);
                    let autoexec_commands: Vec<String> = obj
                        .get("autoexecCommands")
                        .or_else(|| obj.get("autoexec"))
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .take(MAX_AUTOEXEC_LINES)
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty())
                                .collect()
                        })
                        .unwrap_or_default();
                    profiles.push(DeadlockImportProfileOption {
                        key,
                        name,
                        active,
                        mod_keys,
                        mod_enabled,
                        crosshair: p_crosshair,
                        autoexec_commands,
                    });
                }
            }
        }
    }

    let selected_profile = profiles
        .iter()
        .find(|p| p.active)
        .or_else(|| profiles.first())
        .cloned();
    let selected_profile_key = selected_profile.as_ref().map(|p| p.key.clone());
    if let Some(ref sp) = selected_profile {
        crosshair = sp.crosshair.clone();
        if let Some(entry) = autoexec_cfg_entry(&sp.autoexec_commands) {
            cfg_files.push(entry);
        }
    }

    if mods.is_empty() && crosshair.is_none() && cfg_files.is_empty() {
        warnings.push("No Grimoire mods or profiles were found in this folder.".into());
    }

    let suggested_profile_name = selected_profile
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_else(|| "Grimoire".to_string());

    Ok(DeadlockStagedSetupImport {
        review: DeadlockSetupImportReview {
            staging_id: String::new(),
            source_kind: DeadlockImportSourceKind::Grimoire,
            source_label: format!("Grimoire ({})", grimoire_dir.display()),
            suggested_profile_name,
            profiles,
            selected_profile_key,
            mods,
            crosshair,
            perf_review: None,
            gameplay: None,
            binds: None,
            cfg_files,
            warnings,
        },
        staged_mods,
        _keep_alive: None,
    })
}

// ---------------------------------------------------------------------------
// Community setup folder / archive / single-file inspector
// ---------------------------------------------------------------------------

fn collect_files_bounded(root: &Path) -> Result<Vec<PathBuf>, ProfileError> {
    let mut files = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let entries = fs::read_dir(&dir).map_err(|err| ProfileError::Io(err.to_string()))?;
        for entry in entries.flatten() {
            let path = entry.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if metadata_is_link(&meta) {
                continue;
            }
            if meta.is_file() {
                files.push(path);
                if files.len() >= MAX_SCAN_FILES {
                    return Ok(files);
                }
            } else if meta.is_dir() && depth < MAX_SCAN_DEPTH {
                stack.push((path, depth + 1));
            }
        }
    }
    files.sort();
    Ok(files)
}

fn inspect_community_directory(
    root: &Path,
    keep_alive: Option<Arc<tempfile::TempDir>>,
    source_label: &str,
    default_profile_name: &str,
    deadlock_root: Option<&Path>,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    // Auto-upgrade to richer formats if recognized markers exist inside the folder/archive!
    let files = collect_files_bounded(root)?;

    // Check for `mod-interchange.json`
    if let Some(interchange_path) = files.iter().find(|p| {
        p.file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("mod-interchange.json"))
    }) {
        validate_file_within(root, interchange_path)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let text = read_small_text_bounded(interchange_path, MAX_INTERCHANGE_JSON_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let bundle_dir = interchange_path.parent().unwrap_or(root);
        return inspect_mod_interchange_json(&text, Some(bundle_dir), keep_alive, source_label);
    }

    // Check for `.modprofile.json`
    if let Some(mp1_path) = files.iter().find(|p| {
        p.file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().ends_with(".modprofile.json"))
    }) {
        validate_file_within(root, mp1_path).map_err(|err| ProfileError::Io(err.to_string()))?;
        let text = read_small_text_bounded(mp1_path, MAX_MP1_INFLATED_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        return inspect_mp1_json(&text, source_label);
    }

    // Check for DMM folder (`state.json` + DMM keys or `.dmm.json`) when not extracted from a community zip
    if keep_alive.is_none() {
        if is_dmm_dir(root) {
            return inspect_dmm_directory(root, deadlock_root);
        }
        if is_grimoire_dir(root) {
            return inspect_grimoire_directory(root, deadlock_root);
        }
    }

    // Generic community setup: VPKs (+ mods.txt), perf configs, crosshair, gameplay, binds, user .cfg files
    let mut warnings = Vec::new();
    let mut mods_txt_titles: BTreeMap<String, String> = BTreeMap::new();
    let mut vpk_paths: Vec<PathBuf> = Vec::new();
    let mut perf_review: Option<DeadlockConfigImportReview> = None;
    let mut hero_vals: BTreeMap<String, String> = BTreeMap::new();
    let mut user_convars: BTreeMap<String, String> = BTreeMap::new();
    let mut machine_convars: BTreeMap<String, String> = BTreeMap::new();
    let mut binds_cfg: Option<DeadlockBindsConfig> = None;
    let mut console_binds: BTreeMap<String, String> = BTreeMap::new();
    let mut cfg_files: Vec<DeadlockImportCfgEntry> = Vec::new();
    let mut seen_cfg_paths: BTreeSet<String> = BTreeSet::new();

    // First pass: find `mods.txt` for titles before staging VPKs.
    for path in &files {
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if fname.eq_ignore_ascii_case("mods.txt") && validate_file_within(root, path).is_ok() {
            if let Ok(text) = read_small_text_bounded(path, 256 * 1024) {
                mods_txt_titles.extend(parse_mods_txt_titles(&text));
            }
        }
    }

    for path in &files {
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = fname.to_ascii_lowercase();
        if is_vpk_path(path) {
            vpk_paths.push(path.clone());
            continue;
        }
        if validate_file_within(root, path).is_err() {
            continue;
        }
        if lower == "citadel_hero_settings.lst" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                match parse_hero_settings_base_map(&text) {
                    Ok(map) => hero_vals.extend(map),
                    Err(err) => warnings.push(format!(
                        "Could not parse citadel_hero_settings.lst: {}",
                        err.message()
                    )),
                }
            }
            continue;
        }
        if lower == "citadelkeys_personal.lst" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                match parse_binds_from_keybinds_text(&text) {
                    Ok(parsed) => binds_cfg = Some(parsed),
                    Err(err) => warnings.push(format!(
                        "Could not parse citadelkeys_personal.lst: {}",
                        err.message()
                    )),
                }
            }
            continue;
        }
        if lower == "user_keys_0_slot0.vcfg" || lower == "user_keys.vcfg" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                console_binds.extend(parse_console_binds_vcfg_text(&text));
            }
            continue;
        }
        if lower == "user_convars_0_slot0.vcfg" || lower == "user_convars.vcfg" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                user_convars.extend(parse_convars_vcfg_text(&text));
            }
            continue;
        }
        let stock_perf = DeadlockPerfConfig::default();
        if lower == "machine_convars.vcfg" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                machine_convars.extend(parse_convars_vcfg_text(&text));
                if let Ok(rev) = inspect_deadlock_config_import(fname, &text, None, &stock_perf) {
                    match perf_review.as_mut() {
                        Some(acc) => merge_import_review_into(acc, rev),
                        None => perf_review = Some(rev),
                    }
                }
            }
            continue;
        }
        if lower == "video.txt" || lower == "gameinfo.gi" {
            if let Ok(text) = read_small_text_bounded(path, MAX_GAMEINFO_BYTES) {
                match inspect_deadlock_config_import(fname, &text, None, &stock_perf) {
                    Ok(rev) => match perf_review.as_mut() {
                        Some(acc) => merge_import_review_into(acc, rev),
                        None => perf_review = Some(rev),
                    },
                    Err(err) => warnings.push(format!("Skipped {fname}: {}", err.message())),
                }
            }
            continue;
        }
        if lower.ends_with(".cfg") {
            if let Ok(text) = read_small_text_bounded(path, MAX_IMPORTED_CFG_BYTES) {
                if let Ok(rev) = inspect_deadlock_config_import(fname, &text, None, &stock_perf) {
                    if !rev.matched_settings.is_empty() || !rev.extra_convars.is_empty() {
                        match perf_review.as_mut() {
                            Some(acc) => merge_import_review_into(acc, rev),
                            None => perf_review = Some(rev),
                        }
                    }
                }
                if cfg_files.len() < MAX_IMPORT_CFG_FILES && !is_protected_deadlock_cfg_path(&lower)
                {
                    if let Ok(norm_path) = normalize_deadlock_cfg_path(fname) {
                        if seen_cfg_paths.insert(norm_path.to_ascii_lowercase()) {
                            let line_count = text.lines().count();
                            cfg_files.push(DeadlockImportCfgEntry {
                                path: norm_path,
                                text,
                                line_count,
                            });
                        }
                    }
                }
            }
        }
    }

    // Order VPKs by `pakNN` slot number first, then path.
    vpk_paths.sort_by(|a, b| {
        let sa = a
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(pak_slot_number);
        let sb = b
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(pak_slot_number);
        match (sa, sb) {
            (Some(na), Some(nb)) => na.cmp(&nb).then_with(|| a.cmp(b)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.cmp(b),
        }
    });

    let mut mods = Vec::new();
    let mut staged_mods = BTreeMap::new();
    for (idx, vpk_path) in vpk_paths.iter().enumerate() {
        let fname = vpk_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        let txt_title = mods_txt_titles
            .get(&fname.to_ascii_lowercase())
            .map(String::as_str);
        match stage_local_vpk(root, vpk_path, txt_title, keep_alive.clone()) {
            Ok(staged) => {
                let key = format!("setup-vpk-{idx}");
                let name = staged.entry.title.clone();
                let bytes = staged.entry.bytes;
                staged_mods.insert(
                    key.clone(),
                    StagedImportModPayload {
                        mod_key: key.clone(),
                        display_name: name.clone(),
                        author: None,
                        source: DeadlockModSource::Local {
                            file_name: fname.clone(),
                        },
                        vpks: vec![staged],
                    },
                );
                mods.push(DeadlockImportModEntry {
                    key,
                    name,
                    author: None,
                    category: None,
                    enabled: true,
                    order: idx,
                    status: DeadlockImportModStatus::Local,
                    file_name: Some(fname),
                    bytes: Some(bytes),
                    note: None,
                    gamebanana: None,
                });
            }
            Err(err) => warnings.push(format!("Skipped '{fname}': {}", err.message())),
        }
    }

    let crosshair = if !hero_vals.is_empty() {
        parse_crosshair_from_map(&hero_vals)
    } else {
        None
    };

    let gameplay =
        if !hero_vals.is_empty() || !user_convars.is_empty() || !machine_convars.is_empty() {
            let parsed = parse_gameplay_from_maps(&hero_vals, &user_convars, &machine_convars);
            if parsed.managed_count() > 0 {
                validate_and_normalize_gameplay_config(&parsed).ok()
            } else {
                None
            }
        } else {
            None
        };

    if !console_binds.is_empty() {
        let target = binds_cfg.get_or_insert_with(DeadlockBindsConfig::default);
        target.console_binds.extend(console_binds);
    }
    let binds = binds_cfg
        .filter(|b| b.managed_count() > 0)
        .and_then(|b| validate_and_normalize_binds_config(&b).ok());

    let perf_review =
        perf_review.filter(|r| !r.matched_settings.is_empty() || !r.extra_convars.is_empty());

    if mods.is_empty()
        && crosshair.is_none()
        && perf_review.is_none()
        && gameplay.is_none()
        && binds.is_none()
        && cfg_files.is_empty()
    {
        return Err(ProfileError::Io(
            "No Deadlock mods, configs, crosshairs, or binds were found in that source.".into(),
        ));
    }

    Ok(DeadlockStagedSetupImport {
        review: DeadlockSetupImportReview {
            staging_id: String::new(),
            source_kind: DeadlockImportSourceKind::CommunitySetup,
            source_label: source_label.to_string(),
            suggested_profile_name: sanitize_profile_name(default_profile_name, "Imported setup"),
            profiles: Vec::new(),
            selected_profile_key: None,
            mods,
            crosshair,
            perf_review,
            gameplay,
            binds,
            cfg_files,
            warnings,
        },
        staged_mods,
        _keep_alive: keep_alive,
    })
}

pub fn inspect_deadlock_setup_path_in(
    data_dir: &Path,
    deadlock_root: Option<&Path>,
    path: &Path,
) -> Result<DeadlockStagedSetupImport, ProfileError> {
    let meta = fs::symlink_metadata(path).map_err(|err| ProfileError::Io(err.to_string()))?;
    if metadata_is_link(&meta) {
        return Err(ProfileError::Io(
            "Refused symlink as Deadlock import source.".into(),
        ));
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Imported setup")
        .to_string();
    let stem_name = path
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or("Imported setup")
        .to_string();

    if meta.is_dir() {
        return inspect_community_directory(path, None, &file_name, &file_name, deadlock_root);
    }

    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".zip") || lower.ends_with(".7z") || lower.ends_with(".rar") {
        let staging = deadlock_staging_dir(data_dir);
        fs::create_dir_all(&staging).map_err(|err| ProfileError::Io(err.to_string()))?;
        let temp = Arc::new(
            tempfile::Builder::new()
                .prefix("stage-")
                .tempdir_in(&staging)
                .map_err(|err| ProfileError::Io(err.to_string()))?,
        );
        let limits = ArchiveLimits {
            max_entries: 4096,
            max_total_bytes: DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES,
            max_entry_bytes: DEADLOCK_MAX_MOD_BYTES,
        };
        let extracted = extract_archive_file_filtered(path, limits, false, temp.path(), &|rel| {
            let l = rel.to_ascii_lowercase();
            l.ends_with(".vpk")
                || l.ends_with(".json")
                || l.ends_with(".txt")
                || l.ends_with(".gi")
                || l.ends_with(".cfg")
                || l.ends_with(".vcfg")
                || l.ends_with(".lst")
        })?;
        let tree_root = temp.path().join("tree");
        fs::create_dir_all(&tree_root).map_err(|err| ProfileError::Io(err.to_string()))?;
        for (rel, staged_file) in extracted {
            let safe_rel = validate_relative_subpath(&rel)?;
            let dst = tree_root.join(&safe_rel);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|err| ProfileError::Io(err.to_string()))?;
            }
            fs::rename(&staged_file, &dst).map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        return inspect_community_directory(
            &tree_root,
            Some(temp.clone()),
            &file_name,
            &stem_name,
            deadlock_root,
        );
    }

    if lower.ends_with(".modprofile.json") {
        let text = read_small_text_bounded(path, MAX_MP1_INFLATED_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        return inspect_mp1_json(&text, &file_name);
    }

    if lower.ends_with(".json") {
        let text = read_small_text_bounded(path, MAX_INTERCHANGE_JSON_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let val: Value = serde_json::from_str(&text)
            .map_err(|err| ProfileError::Io(format!("Could not parse JSON file: {err}")))?;
        let fmt = val.get("format").and_then(Value::as_str).unwrap_or("");
        if fmt.eq_ignore_ascii_case("deadlock-mod-interchange") {
            let parent = path.parent();
            return inspect_mod_interchange_json(&text, parent, None, &file_name);
        }
        if fmt.eq_ignore_ascii_case("mod-profile") {
            return inspect_mp1_json(&text, &file_name);
        }
        if lower == ".dmm.json" || lower == "state.json" {
            let parent = path.parent().unwrap_or(path);
            return inspect_dmm_directory(parent, deadlock_root);
        }
        return Err(ProfileError::Io(
            "Unrecognized JSON file. Expected mod-interchange.json or a .modprofile.json profile."
                .into(),
        ));
    }

    // Single setup file (.lst, .vcfg, .cfg, video.txt, gameinfo.gi, .vpk)
    let parent = path.parent().unwrap_or(Path::new("."));
    if is_vpk_path(path) {
        let staged = stage_local_vpk(parent, path, None, None)?;
        let key = "single-vpk-0".to_string();
        let name = staged.entry.title.clone();
        let bytes = staged.entry.bytes;
        let mut staged_mods = BTreeMap::new();
        staged_mods.insert(
            key.clone(),
            StagedImportModPayload {
                mod_key: key.clone(),
                display_name: name.clone(),
                author: None,
                source: DeadlockModSource::Local {
                    file_name: file_name.clone(),
                },
                vpks: vec![staged],
            },
        );
        return Ok(DeadlockStagedSetupImport {
            review: DeadlockSetupImportReview {
                staging_id: String::new(),
                source_kind: DeadlockImportSourceKind::CommunitySetup,
                source_label: file_name.clone(),
                suggested_profile_name: sanitize_profile_name(&name, "Imported mod"),
                profiles: Vec::new(),
                selected_profile_key: None,
                mods: vec![DeadlockImportModEntry {
                    key,
                    name,
                    author: None,
                    category: None,
                    enabled: true,
                    order: 0,
                    status: DeadlockImportModStatus::Local,
                    file_name: Some(file_name),
                    bytes: Some(bytes),
                    note: None,
                    gamebanana: None,
                }],
                crosshair: None,
                perf_review: None,
                gameplay: None,
                binds: None,
                cfg_files: Vec::new(),
                warnings: Vec::new(),
            },
            staged_mods,
            _keep_alive: None,
        });
    }

    // Copy single config/settings file into a temp dir and reuse `inspect_community_directory`.
    let staging = deadlock_staging_dir(data_dir);
    fs::create_dir_all(&staging).map_err(|err| ProfileError::Io(err.to_string()))?;
    let temp = Arc::new(
        tempfile::Builder::new()
            .prefix("stage-")
            .tempdir_in(&staging)
            .map_err(|err| ProfileError::Io(err.to_string()))?,
    );
    let text = read_small_text_bounded(path, MAX_GAMEINFO_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    fs::write(temp.path().join(&file_name), text.as_bytes())
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    inspect_community_directory(
        temp.path(),
        Some(temp.clone()),
        &file_name,
        &stem_name,
        deadlock_root,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;
    use tempfile::TempDir;

    fn make_minimal_vpk_bytes() -> Vec<u8> {
        let mut tree = Vec::new();
        tree.extend_from_slice(b"txt\0");
        tree.extend_from_slice(b"materials\0");
        tree.extend_from_slice(b"test\0");
        tree.extend_from_slice(&0u32.to_le_bytes()); // crc
        tree.extend_from_slice(&0u16.to_le_bytes()); // preload
        tree.extend_from_slice(&0x7fffu16.to_le_bytes()); // archive_index
        tree.extend_from_slice(&0u32.to_le_bytes()); // offset
        tree.extend_from_slice(&4u32.to_le_bytes()); // length
        tree.extend_from_slice(&0xffffu16.to_le_bytes()); // terminator
        tree.push(0); // end of files in dir
        tree.push(0); // end of dirs in ext
        tree.push(0); // end of exts

        let mut vpk = Vec::new();
        vpk.extend_from_slice(&0x55aa1234u32.to_le_bytes());
        vpk.extend_from_slice(&2u32.to_le_bytes());
        vpk.extend_from_slice(&(tree.len() as u32).to_le_bytes());
        vpk.extend_from_slice(&4u32.to_le_bytes()); // file_data_section_size
        vpk.extend_from_slice(&0u32.to_le_bytes());
        vpk.extend_from_slice(&0u32.to_le_bytes());
        vpk.extend_from_slice(&0u32.to_le_bytes());
        vpk.extend_from_slice(&tree);
        vpk.extend_from_slice(b"data");
        vpk
    }

    fn encode_base64url(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0];
            let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
            out.push(TABLE[(b0 >> 2) as usize] as char);
            out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
            }
            if chunk.len() > 2 {
                out.push(TABLE[(b2 & 0x3f) as usize] as char);
            }
        }
        out
    }

    fn encode_mp1(json: &str) -> String {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(json.as_bytes()).unwrap();
        let gz = encoder.finish().unwrap();
        format!("mp1:{}", encode_base64url(&gz))
    }

    #[test]
    fn mp1_share_code_round_trip_and_grimoire_extensions() {
        let payload = serde_json::json!({
            "format": "mod-profile",
            "schemaVersion": "1.1",
            "game": { "steamAppId": 1422450, "gameBananaGameId": 20948 },
            "profile": { "name": "Ranked Loadout" },
            "mods": [
                {
                    "source": "gamebanana",
                    "ref": { "submissionId": 551234, "fileId": 998877, "section": "mod", "vpkStem": "hud_clean" },
                    "enabled": true,
                    "priority": 2,
                    "hint": { "name": "Clean HUD", "category": "UI" }
                },
                {
                    "source": "gamebanana",
                    "ref": { "submissionId": 551000, "fileId": 112233, "section": "sound" },
                    "enabled": false,
                    "priority": 1,
                    "hint": { "name": "Crispy Hits", "category": "Audio" }
                }
            ],
            "extensions": {
                "grimoire": {
                    "crosshair": {
                        "pipGap": 2,
                        "pipHeight": 10,
                        "pipWidth": 2,
                        "pipOpacity": 0.9,
                        "pipBorder": true,
                        "dotOpacity": 0.8,
                        "colorR": 0,
                        "colorG": 255,
                        "colorB": 128
                    },
                    "autoexecCommands": ["fps_max 240", "con_enable 1"]
                }
            }
        })
        .to_string();

        let code = encode_mp1(&payload);
        let staged = inspect_deadlock_share_code(&code).unwrap();
        assert_eq!(
            staged.review.source_kind,
            DeadlockImportSourceKind::PortableProfile
        );
        assert_eq!(staged.review.suggested_profile_name, "Ranked Loadout");
        assert_eq!(staged.review.mods.len(), 2);
        // Priority 1 sorted before priority 2
        assert_eq!(staged.review.mods[0].name, "Crispy Hits");
        assert!(!staged.review.mods[0].enabled);
        assert_eq!(
            staged.review.mods[0].gamebanana.as_ref().unwrap().section,
            "sound"
        );
        assert_eq!(staged.review.mods[1].name, "Clean HUD");
        assert!(staged.review.mods[1].enabled);
        assert_eq!(
            staged.review.mods[1]
                .gamebanana
                .as_ref()
                .unwrap()
                .vpk_stem
                .as_deref(),
            Some("hud_clean")
        );
        let ch = staged.review.crosshair.as_ref().unwrap();
        assert!(ch.enabled);
        assert_eq!(ch.pip_gap, 2);
        assert_eq!(ch.pip_height, 10);
        assert_eq!(ch.pip_opacity_pct, 90);
        assert_eq!(ch.color, "#00FF80");
        assert_eq!(staged.review.cfg_files.len(), 1);
        assert_eq!(staged.review.cfg_files[0].path, "autoexec.cfg");
        assert!(staged.review.cfg_files[0].text.contains("fps_max 240"));
    }

    #[test]
    fn mp1_rejects_non_deadlock_and_gzip_bomb() {
        let wrong_game = serde_json::json!({
            "format": "mod-profile",
            "schemaVersion": "1.0",
            "game": { "steamAppId": 440, "gameBananaGameId": 297 },
            "profile": { "name": "TF2 Pack" },
            "mods": []
        })
        .to_string();
        let err = inspect_deadlock_share_code(&encode_mp1(&wrong_game)).unwrap_err();
        assert!(err.message().contains("not Deadlock"));

        // Over 256 KiB inflated payload must be refused cleanly.
        let huge = "a".repeat(MAX_MP1_INFLATED_BYTES + 1024);
        let err = decode_mp1_share_code_json(&encode_mp1(&huge)).unwrap_err();
        assert!(err.message().contains("256 KiB"));
    }

    #[test]
    fn mod_interchange_bundle_parses_mods_profiles_crosshair_and_rejects_traversal() {
        let tmp = TempDir::new().unwrap();
        let bundle = tmp.path().join("bundle");
        fs::create_dir_all(bundle.join("files/hud")).unwrap();
        fs::write(
            bundle.join("files/hud/pak01_dir.vpk"),
            make_minimal_vpk_bytes(),
        )
        .unwrap();

        let doc = serde_json::json!({
            "format": "deadlock-mod-interchange",
            "version": 1,
            "source": { "manager": "deadlock-mod-manager", "profileName": "Scrims" },
            "mods": [
                {
                    "key": "hud-mod",
                    "name": "Minimal HUD",
                    "author": "PlayerOne",
                    "enabled": true,
                    "order": 0,
                    "origin": { "provider": "gamebanana", "submissionType": "mod", "submissionId": 600123, "fileId": 777 },
                    "files": [{ "name": "pak01_dir.vpk", "path": "files/hud/pak01_dir.vpk", "selected": true }]
                }
            ],
            "profiles": [
                {
                    "key": "scrims",
                    "name": "Scrims",
                    "active": true,
                    "mods": [{ "modKey": "hud-mod", "enabled": true, "order": 0 }],
                    "crosshairKey": "ch1",
                    "autoexec": ["con_enable 1"]
                }
            ],
            "crosshairs": [
                {
                    "key": "ch1",
                    "active": true,
                    "convars": {
                        "citadel_crosshair_pip_width": "3",
                        "citadel_crosshair_pip_height": "12",
                        "citadel_crosshair_color_r": "255",
                        "citadel_crosshair_color_g": "0",
                        "citadel_crosshair_color_b": "255"
                    }
                }
            ]
        })
        .to_string();
        fs::write(bundle.join("mod-interchange.json"), &doc).unwrap();

        let staged = inspect_deadlock_setup_path_in(tmp.path(), None, &bundle).unwrap();
        assert_eq!(
            staged.review.source_kind,
            DeadlockImportSourceKind::ModInterchange
        );
        assert_eq!(staged.review.suggested_profile_name, "Scrims");
        assert_eq!(staged.review.mods.len(), 1);
        assert_eq!(staged.review.mods[0].status, DeadlockImportModStatus::Local);
        assert!(staged.staged_mods.contains_key("hud-mod"));
        assert_eq!(staged.review.profiles.len(), 1);
        assert_eq!(staged.review.crosshair.as_ref().unwrap().color, "#FF00FF");
        assert_eq!(staged.review.cfg_files.len(), 1);

        // Path traversal must be refused.
        let evil = serde_json::json!({
            "format": "deadlock-mod-interchange",
            "version": 1,
            "mods": [{
                "key": "bad",
                "name": "Bad",
                "files": [{ "name": "x.vpk", "path": "../outside.vpk" }]
            }]
        })
        .to_string();
        let err = inspect_mod_interchange_json(&evil, Some(&bundle), None, "evil").unwrap_err();
        assert!(err.message().contains("traversal"));
    }

    #[test]
    fn dmm_detection_and_inspection_reads_state_and_manifest() {
        let tmp = TempDir::new().unwrap();
        let deadlock_root = tmp.path().join("Deadlock");
        let addons = deadlock_root.join("game/citadel/addons");
        fs::create_dir_all(&addons).unwrap();
        fs::write(addons.join("pak01_dir.vpk"), make_minimal_vpk_bytes()).unwrap();
        fs::write(
            addons.join(".dmm.json"),
            serde_json::json!({
                "version": 1,
                "mods": {
                    "551234": {
                        "enabled": true,
                        "order": 0,
                        "shard": 0,
                        "currentVpks": ["pak01_dir.vpk"],
                        "disabledVpks": [],
                        "originalVpkNames": ["cool_skin.vpk"]
                    }
                }
            })
            .to_string(),
        )
        .unwrap();

        let dmm_dir = tmp.path().join("dev.stormix.deadlock-mod-manager");
        fs::create_dir_all(&dmm_dir).unwrap();
        fs::write(
            dmm_dir.join("state.json"),
            serde_json::json!({
                "local-config": {
                    "state": {
                        "activeProfileId": "p-main",
                        "localMods": [{
                            "remoteId": "551234",
                            "name": "Cool Skin",
                            "author": "Artist",
                            "status": "installed",
                            "loadOrder": 0,
                            "remoteUrl": "https://gamebanana.com/mods/551234",
                            "installedVpks": ["pak01_dir.vpk"]
                        }],
                        "profiles": {
                            "p-main": {
                                "name": "DMM Main",
                                "enabledMods": { "551234": { "enabled": true } }
                            }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();

        let detected = detect_deadlock_external_managers_in(
            &deadlock_root,
            &[(
                DeadlockExternalManagerKind::DeadlockModManager,
                dmm_dir.clone(),
            )],
        );
        assert_eq!(detected.len(), 1);
        assert_eq!(
            detected[0].kind,
            DeadlockExternalManagerKind::DeadlockModManager
        );
        assert_eq!(detected[0].mod_count, 1);
        assert_eq!(detected[0].profile_count, 1);

        let staged = inspect_dmm_directory(&dmm_dir, Some(&deadlock_root)).unwrap();
        assert_eq!(staged.review.suggested_profile_name, "DMM Main");
        assert_eq!(staged.review.mods.len(), 1);
        assert_eq!(staged.review.mods[0].name, "Cool Skin");
        assert_eq!(staged.review.mods[0].status, DeadlockImportModStatus::Local);
    }

    #[test]
    fn community_setup_folder_reads_vpks_mods_txt_configs_crosshair_gameplay_and_binds() {
        let tmp = TempDir::new().unwrap();
        let pack = tmp.path().join("pro-setup");
        fs::create_dir_all(&pack).unwrap();
        fs::write(pack.join("pak02_dir.vpk"), make_minimal_vpk_bytes()).unwrap();
        fs::write(pack.join("pak01_dir.vpk"), make_minimal_vpk_bytes()).unwrap();
        fs::write(
            pack.join("mods.txt"),
            "pak01_dir.vpk = Clean Particles\npak02_dir.vpk = Sharp Sounds\n",
        )
        .unwrap();
        fs::write(
            pack.join("citadel_hero_settings.lst"),
            "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tmouse_sensitivity = 1.45\n\t\tcrosshair_pip_width = 3\n\t\tcrosshair_color_r = 0\n\t\tcrosshair_color_g = 255\n\t\tcrosshair_color_b = 255\n\t}\n}\n",
        )
        .unwrap();
        fs::write(
            pack.join("citadelkeys_personal.lst"),
            "\"KeyBindings\"\n{\n\t\"Name\"\t\t\"DEFAULT\"\n\t\"Version\"\t\t\"1\"\n\t\"Keys\"\n\t{\n\t\t\"Ability1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"Q\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t}\n}\n",
        )
        .unwrap();
        fs::write(pack.join("autoexec.cfg"), "fps_max 240\n").unwrap();

        let staged = inspect_deadlock_setup_path_in(tmp.path(), None, &pack).unwrap();
        assert_eq!(
            staged.review.source_kind,
            DeadlockImportSourceKind::CommunitySetup
        );
        assert_eq!(staged.review.mods.len(), 2);
        // pak01 sorted before pak02
        assert_eq!(staged.review.mods[0].name, "Clean Particles");
        assert_eq!(staged.review.mods[1].name, "Sharp Sounds");
        assert_eq!(staged.review.crosshair.as_ref().unwrap().color, "#00FFFF");
        assert_eq!(
            staged.review.gameplay.as_ref().unwrap().mouse_sensitivity,
            Some(1.45)
        );
        assert_eq!(
            staged
                .review
                .binds
                .as_ref()
                .unwrap()
                .actions
                .get("Ability1")
                .unwrap()
                .key,
            "Q"
        );
        assert_eq!(staged.review.cfg_files.len(), 1);
        assert_eq!(staged.review.cfg_files[0].path, "autoexec.cfg");
    }

    #[test]
    fn grimoire_detection_and_zip_interchange_import() {
        let tmp = TempDir::new().unwrap();
        let deadlock_root = tmp.path().join("Deadlock");
        let grimoire_game = deadlock_root.join("game/citadel/grimoire");
        let disabled_dir = deadlock_root.join("game/citadel/addons/.disabled");
        fs::create_dir_all(&grimoire_game).unwrap();
        fs::create_dir_all(&disabled_dir).unwrap();
        fs::write(
            grimoire_game.join("hud_priority.vpk"),
            make_minimal_vpk_bytes(),
        )
        .unwrap();
        fs::write(disabled_dir.join("alt_audio.vpk"), make_minimal_vpk_bytes()).unwrap();

        let grimoire_cfg = tmp.path().join("grimoire-cfg");
        fs::create_dir_all(&grimoire_cfg).unwrap();
        fs::write(
            grimoire_cfg.join("mod-metadata.json"),
            serde_json::json!({
                "hud_priority.vpk": { "name": "Priority HUD", "author": "GrimUser", "gameBananaId": 777123 }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            grimoire_cfg.join("profiles.json"),
            serde_json::json!({
                "activeProfileId": "p1",
                "profiles": [{
                    "id": "p1",
                    "name": "Grimoire Ranked",
                    "active": true,
                    "mods": [
                        { "fileName": "hud_priority.vpk", "enabled": true },
                        { "fileName": "alt_audio.vpk", "enabled": false }
                    ],
                    "autoexecCommands": ["con_enable 1"]
                }]
            })
            .to_string(),
        )
        .unwrap();

        let detected = detect_deadlock_external_managers_in(
            &deadlock_root,
            &[(DeadlockExternalManagerKind::Grimoire, grimoire_cfg.clone())],
        );
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0].kind, DeadlockExternalManagerKind::Grimoire);
        assert_eq!(detected[0].mod_count, 2);
        assert_eq!(detected[0].profile_count, 1);

        let staged = inspect_grimoire_directory(&grimoire_cfg, Some(&deadlock_root)).unwrap();
        assert_eq!(staged.review.suggested_profile_name, "Grimoire Ranked");
        assert_eq!(staged.review.mods.len(), 2);
        assert_eq!(staged.review.cfg_files.len(), 1);

        // Also test a ZIP archive containing `mod-interchange.json` + bundled VPK.
        let zip_path = tmp.path().join("export.zip");
        let zip_file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(zip_file);
        let opts = zip::write::SimpleFileOptions::default();
        writer.start_file("mod-interchange.json", opts).unwrap();
        writer
            .write_all(
                serde_json::json!({
                    "format": "deadlock-mod-interchange",
                    "version": 1,
                    "source": { "manager": "grimoire", "profileName": "Zip Export" },
                    "mods": [{
                        "key": "m1",
                        "name": "Bundled Mod",
                        "enabled": true,
                        "order": 0,
                        "files": [{ "name": "pak01_dir.vpk", "path": "files/m1/pak01_dir.vpk" }]
                    }]
                })
                .to_string()
                .as_bytes(),
            )
            .unwrap();
        writer.start_file("files/m1/pak01_dir.vpk", opts).unwrap();
        writer.write_all(&make_minimal_vpk_bytes()).unwrap();
        writer.finish().unwrap();

        let from_zip = inspect_deadlock_setup_path_in(tmp.path(), None, &zip_path).unwrap();
        assert_eq!(
            from_zip.review.source_kind,
            DeadlockImportSourceKind::ModInterchange
        );
        assert_eq!(from_zip.review.suggested_profile_name, "Zip Export");
        assert_eq!(from_zip.review.mods.len(), 1);
        assert_eq!(
            from_zip.review.mods[0].status,
            DeadlockImportModStatus::Local
        );
    }

    #[test]
    fn grimoire_import_keeps_mods_that_share_a_slot_name() {
        let tmp = TempDir::new().unwrap();
        let deadlock_root = tmp.path().join("Deadlock");
        let citadel = deadlock_root.join("game/citadel");
        for dir in ["addons", "addons1", "addons/.disabled"] {
            fs::create_dir_all(citadel.join(dir)).unwrap();
            fs::write(
                citadel.join(dir).join("pak01_dir.vpk"),
                make_minimal_vpk_bytes(),
            )
            .unwrap();
        }
        fs::write(citadel.join("addons/solo.vpk"), make_minimal_vpk_bytes()).unwrap();
        let grimoire_cfg = tmp.path().join("grimoire-cfg");
        fs::create_dir_all(&grimoire_cfg).unwrap();
        fs::write(
            grimoire_cfg.join("profiles.json"),
            r#"[{ "id": "p1", "name": "Main", "mods": ["pak01_dir.vpk", { "fileName": "solo.vpk", "enabled": false }] }]"#,
        )
        .unwrap();

        let staged = inspect_grimoire_directory(&grimoire_cfg, Some(&deadlock_root)).unwrap();
        let keys: BTreeSet<&str> = staged.review.mods.iter().map(|m| m.key.as_str()).collect();
        assert_eq!(
            keys,
            BTreeSet::from([
                "addons/.disabled/pak01_dir.vpk",
                "addons/pak01_dir.vpk",
                "addons/solo.vpk",
                "addons1/pak01_dir.vpk",
            ])
        );
        assert_eq!(staged.staged_mods.len(), 4);
        assert_eq!(
            staged.review.profiles[0].mod_enabled,
            BTreeMap::from([
                ("addons/.disabled/pak01_dir.vpk".to_string(), false),
                ("addons/pak01_dir.vpk".to_string(), true),
                ("addons/solo.vpk".to_string(), false),
                ("addons1/pak01_dir.vpk".to_string(), true),
            ])
        );
        assert_eq!(staged.review.profiles[0].mod_keys.len(), 4);
    }
}
