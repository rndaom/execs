//! Deadlock Binds pane: profile configuration, validation, safe in-place
//! KeyValues1 patching for Steam Cloud `remote/cfg/citadelkeys_personal.lst`,
//! dual-file patching for `local/cfg/user_keys_0_slot0.vcfg` and
//! `remote/user_keys.vcfg`, quick-cast `machine_convars.vcfg` derivation, live
//! inspection, and pristine `.orig` baseline backups for clean revert.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::hash::{
    create_dir_all_within, metadata_is_link, read_small_text_bounded, sha256_hex,
    validate_file_within, write_atomic_within,
};
use crate::launch::{pick_steam_account_for_app_from, DEADLOCK_APP};
use crate::profile::ProfileError;

use super::deadlock_data_dir;
use super::kv::{
    apply_edits, canonical_kv_value, newline_of, remove_block_keys, scan_kv, set_block_values,
    KvSpan, TextEdit,
};
use super::originals::{backup_file_name, SavedOriginal, SavedOriginals};
use super::perf::resolve_deadlock_user_cfg_file;

pub const KEYBINDS_FILE_NAME: &str = "citadelkeys_personal.lst";
pub const LOCAL_USER_KEYS_FILE_NAME: &str = "user_keys_0_slot0.vcfg";
pub const REMOTE_USER_KEYS_FILE_NAME: &str = "user_keys.vcfg";

const KEYBINDS_STATE_FILE: &str = "keybinds-state.json";
const USER_KEYS_STATE_FILE: &str = "user-keys-state.json";
const MAX_KEYBINDS_BYTES: usize = 1024 * 1024;
const MAX_CONSOLE_COMMAND_BYTES: usize = 512;

const RESERVED_MODE_ACTIONS: &[&str] = &[
    "AbilityQuickCastMode1",
    "AbilityQuickCastMode2",
    "AbilityQuickCastMode3",
    "AbilityQuickCastMode4",
    "ItemQuickCastMode",
    "AltCastMode",
];

pub type ContainedKeyFile = (PathBuf, PathBuf);

/// Primary and optional secondary key binding for one Deadlock action inside
/// `remote/cfg/citadelkeys_personal.lst`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockActionBind {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modifier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key2: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modifier2: Option<String>,
}

/// Per-profile Deadlock keybind and casting-mode overrides. Omitted actions and
/// modes keep Deadlock's own settings untouched.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockBindsConfig {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub actions: BTreeMap<String, DeadlockActionBind>,
    /// `0` = ability default, `1` = instant cast, `2` = confirm cast, `3` = quick cast (release).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability_quick_cast_1: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability_quick_cast_2: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability_quick_cast_3: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability_quick_cast_4: Option<u8>,
    /// `0` = item default, `1` = instant cast, `2` = confirm cast, `3` = quick cast (release).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_quick_cast: Option<u8>,
    /// `0` = press and hold, `1` = double tap, `2` = alternate cast button.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_cast_mode: Option<u8>,
    /// Custom Source 2 console binds (`KEY` -> `command`) written to `user_keys_0_slot0.vcfg`
    /// and Steam Cloud `remote/user_keys.vcfg`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub console_binds: BTreeMap<String, String>,
}

impl DeadlockBindsConfig {
    pub fn managed_count(&self) -> usize {
        let mut count = self.actions.len() + self.console_binds.len();
        for mode in [
            self.ability_quick_cast_1,
            self.ability_quick_cast_2,
            self.ability_quick_cast_3,
            self.ability_quick_cast_4,
            self.item_quick_cast,
            self.alt_cast_mode,
        ] {
            if mode.is_some() {
                count += 1;
            }
        }
        count
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockBindsStatus {
    pub keybinds_file_found: bool,
    pub user_keys_found: bool,
    pub remote_user_keys_found: bool,
    pub has_baseline_backup: bool,
    pub managed_count: usize,
    pub live: DeadlockBindsConfig,
}

fn validate_action_name(raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(ProfileError::Io(format!(
            "Invalid Deadlock action name '{raw}'."
        )));
    }
    if RESERVED_MODE_ACTIONS
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(trimmed))
    {
        return Err(ProfileError::Io(format!(
            "Action '{trimmed}' is controlled by the casting mode fields."
        )));
    }
    Ok(trimmed.to_string())
}

fn normalize_key_token(label: &str, raw: &str, allow_none: bool) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("NONE") {
        if allow_none {
            return Ok("NONE".to_string());
        }
        return Err(ProfileError::Io(format!("{label} cannot be empty.")));
    }
    if trimmed.len() > 32
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_graphic() && b != b'"' && b != b'{' && b != b'}' && b != b'\\')
    {
        return Err(ProfileError::Io(format!(
            "{label} '{trimmed}' is not a valid Deadlock key token."
        )));
    }
    Ok(trimmed.to_ascii_uppercase())
}

fn normalize_modifier(raw: Option<&str>) -> Result<Option<String>, ProfileError> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if val.eq_ignore_ascii_case("NONE") {
        return Ok(None);
    }
    match val.to_ascii_uppercase().as_str() {
        "ALT" => Ok(Some("ALT".to_string())),
        "SHIFT" => Ok(Some("SHIFT".to_string())),
        "CTRL" => Ok(Some("CTRL".to_string())),
        _ => Err(ProfileError::Io(format!(
            "Modifier '{val}' must be ALT, SHIFT, or CTRL."
        ))),
    }
}

fn normalize_action_bind(bind: &DeadlockActionBind) -> Result<DeadlockActionBind, ProfileError> {
    let key = normalize_key_token("Key", &bind.key, true)?;
    let modifier = if key == "NONE" {
        None
    } else {
        normalize_modifier(bind.modifier.as_deref())?
    };

    let key2 = match bind.key2.as_deref() {
        Some(raw) => {
            let norm = normalize_key_token("Secondary key", raw, true)?;
            if norm == "NONE" {
                None
            } else {
                Some(norm)
            }
        }
        None => None,
    };
    let modifier2 = if key2.is_some() {
        normalize_modifier(bind.modifier2.as_deref())?
    } else {
        None
    };

    Ok(DeadlockActionBind {
        key,
        modifier,
        key2,
        modifier2,
    })
}

fn validate_console_command(raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ProfileError::Io(
            "Custom console bind command cannot be empty.".into(),
        ));
    }
    if trimmed.len() > MAX_CONSOLE_COMMAND_BYTES {
        return Err(ProfileError::Io(format!(
            "Custom console bind command must be at most {MAX_CONSOLE_COMMAND_BYTES} characters."
        )));
    }
    if trimmed
        .bytes()
        .any(|b| b == b'\r' || b == b'\n' || b == b'\0' || (b < 0x20 && b != b'\t'))
    {
        return Err(ProfileError::Io(
            "Custom console bind command must be a single line.".into(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_enum_u8(label: &str, value: Option<u8>, max: u8) -> Result<Option<u8>, ProfileError> {
    let Some(v) = value else {
        return Ok(None);
    };
    if v > max {
        return Err(ProfileError::Io(format!(
            "{label} must be between 0 and {max}."
        )));
    }
    Ok(Some(v))
}

pub fn validate_and_normalize_binds_config(
    config: &DeadlockBindsConfig,
) -> Result<DeadlockBindsConfig, ProfileError> {
    let mut actions = BTreeMap::new();
    for (raw_action, bind) in &config.actions {
        let action = validate_action_name(raw_action)?;
        actions.insert(action, normalize_action_bind(bind)?);
    }

    let ability_quick_cast_1 =
        validate_enum_u8("Ability 1 quick cast", config.ability_quick_cast_1, 3)?;
    let ability_quick_cast_2 =
        validate_enum_u8("Ability 2 quick cast", config.ability_quick_cast_2, 3)?;
    let ability_quick_cast_3 =
        validate_enum_u8("Ability 3 quick cast", config.ability_quick_cast_3, 3)?;
    let ability_quick_cast_4 =
        validate_enum_u8("Ability 4 quick cast", config.ability_quick_cast_4, 3)?;
    let item_quick_cast = validate_enum_u8("Item quick cast", config.item_quick_cast, 3)?;
    let alt_cast_mode = validate_enum_u8("Alternate cast mode", config.alt_cast_mode, 2)?;

    let mut console_binds = BTreeMap::new();
    for (raw_key, raw_cmd) in &config.console_binds {
        let key = normalize_key_token("Console bind key", raw_key, false)?;
        let cmd = validate_console_command(raw_cmd)?;
        console_binds.insert(key, cmd);
    }

    Ok(DeadlockBindsConfig {
        actions,
        ability_quick_cast_1,
        ability_quick_cast_2,
        ability_quick_cast_3,
        ability_quick_cast_4,
        item_quick_cast,
        alt_cast_mode,
        console_binds,
    })
}

/// Derive `machine_convars.vcfg` quick-cast entries owned by Binds.
pub fn resolve_binds_archive_convars(config: &DeadlockBindsConfig) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(v) = config.ability_quick_cast_1 {
        out.insert("cl_citadel_quickcast_ability1".to_string(), v.to_string());
    }
    if let Some(v) = config.ability_quick_cast_2 {
        out.insert("cl_citadel_quickcast_ability2".to_string(), v.to_string());
    }
    if let Some(v) = config.ability_quick_cast_3 {
        out.insert("cl_citadel_quickcast_ability3".to_string(), v.to_string());
    }
    if let Some(v) = config.ability_quick_cast_4 {
        out.insert("cl_citadel_quickcast_ability4".to_string(), v.to_string());
    }
    if let Some(v) = config.item_quick_cast {
        out.insert("cl_citadel_items_quickcast_mode".to_string(), v.to_string());
    }
    out
}

/// Combine all action bindings and casting-mode pseudo-actions into the final
/// action map written into `KeyBindings/Keys` in `citadelkeys_personal.lst`.
fn resolve_keybinds_file_entries(
    config: &DeadlockBindsConfig,
) -> BTreeMap<String, DeadlockActionBind> {
    let mut out = config.actions.clone();
    let mode_bind = |v: u8| DeadlockActionBind {
        key: v.to_string(),
        modifier: None,
        key2: None,
        modifier2: None,
    };
    if let Some(v) = config.ability_quick_cast_1 {
        out.insert("AbilityQuickCastMode1".to_string(), mode_bind(v));
    }
    if let Some(v) = config.ability_quick_cast_2 {
        out.insert("AbilityQuickCastMode2".to_string(), mode_bind(v));
    }
    if let Some(v) = config.ability_quick_cast_3 {
        out.insert("AbilityQuickCastMode3".to_string(), mode_bind(v));
    }
    if let Some(v) = config.ability_quick_cast_4 {
        out.insert("AbilityQuickCastMode4".to_string(), mode_bind(v));
    }
    if let Some(v) = config.item_quick_cast {
        out.insert("ItemQuickCastMode".to_string(), mode_bind(v));
    }
    if let Some(v) = config.alt_cast_mode {
        out.insert("AltCastMode".to_string(), mode_bind(v));
    }
    out
}

// ---------------------------------------------------------------------------
// File resolution & read helpers
// ---------------------------------------------------------------------------

fn deadlock_user_baselines_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("user-baselines")
}

fn read_regular_file_if_safe(base: &Path, path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return None;
    }
    validate_file_within(base, path).ok()?;
    read_small_text_bounded(path, MAX_KEYBINDS_BYTES).ok()
}

/// Locate Deadlock's Steam Cloud `remote/cfg/citadelkeys_personal.lst`.
pub fn resolve_deadlock_keybinds_file(steam_roots: &[PathBuf]) -> Option<ContainedKeyFile> {
    let account = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP)?;
    let candidate = account
        .steam_root
        .join("userdata")
        .join(&account.account_id)
        .join(DEADLOCK_APP)
        .join("remote")
        .join("cfg")
        .join(KEYBINDS_FILE_NAME);
    read_regular_file_if_safe(&account.steam_root, &candidate)
        .map(|_| (account.steam_root, candidate))
}

/// Locate Deadlock's `local/cfg/user_keys_0_slot0.vcfg` and Steam Cloud
/// `remote/user_keys.vcfg` for the active Steam account.
pub fn resolve_deadlock_user_keys_files(
    root: &Path,
    steam_roots: &[PathBuf],
) -> (Option<ContainedKeyFile>, Option<ContainedKeyFile>) {
    let local = resolve_deadlock_user_cfg_file(root, steam_roots, LOCAL_USER_KEYS_FILE_NAME);
    let remote = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP).and_then(|account| {
        let candidate = account
            .steam_root
            .join("userdata")
            .join(&account.account_id)
            .join(DEADLOCK_APP)
            .join("remote")
            .join(REMOTE_USER_KEYS_FILE_NAME);
        read_regular_file_if_safe(&account.steam_root, &candidate)
            .map(|_| (account.steam_root, candidate))
    });
    (local, remote)
}

// ---------------------------------------------------------------------------
// `citadelkeys_personal.lst` parsing, in-place patching & baseline tracking
// ---------------------------------------------------------------------------

fn read_action_bind_from_span(action_block: &KvSpan) -> Option<DeadlockActionBind> {
    let children = action_block.children.as_deref()?;
    let get = |name: &str| -> Option<String> {
        children
            .iter()
            .find(|c| !c.is_block() && c.key.eq_ignore_ascii_case(name))
            .and_then(|c| c.value.clone())
    };
    let raw_key = get("Key").unwrap_or_else(|| "NONE".to_string());
    let key = normalize_key_token("Key", &raw_key, true).ok()?;
    let modifier = if key == "NONE" {
        None
    } else {
        normalize_modifier(get("Modifier").as_deref())
            .ok()
            .flatten()
    };
    let key2 = get("Key2")
        .and_then(|k| normalize_key_token("Key2", &k, true).ok())
        .filter(|k| k != "NONE");
    let modifier2 = if key2.is_some() {
        normalize_modifier(get("Modifier2").as_deref())
            .ok()
            .flatten()
    } else {
        None
    };
    Some(DeadlockActionBind {
        key,
        modifier,
        key2,
        modifier2,
    })
}

fn parse_keybinds_file_actions(
    text: &str,
) -> Result<BTreeMap<String, DeadlockActionBind>, ProfileError> {
    let root = scan_kv(text)?;
    let keys_block = root.path(&["KeyBindings", "Keys"]).ok_or_else(|| {
        ProfileError::Io("citadelkeys_personal.lst does not have a KeyBindings/Keys block.".into())
    })?;
    let mut map = BTreeMap::new();
    for child in keys_block.children.as_deref().unwrap_or(&[]) {
        if child.is_block() {
            if let Some(bind) = read_action_bind_from_span(child) {
                map.insert(child.key.clone(), bind);
            }
        }
    }
    Ok(map)
}

fn format_new_action_block(action: &str, bind: &DeadlockActionBind, nl: &str) -> String {
    let mut out = format!("\t\t\"{action}\"{nl}\t\t{{{nl}");
    out.push_str(&format!("\t\t\t\"Key\"\t\t\"{}\"{nl}", bind.key));
    if let Some(modifier) = &bind.modifier {
        out.push_str(&format!("\t\t\t\"Modifier\"\t\t\"{modifier}\"{nl}"));
    }
    let key2 = bind.key2.as_deref().unwrap_or("NONE");
    out.push_str(&format!("\t\t\t\"Key2\"\t\t\"{key2}\"{nl}"));
    if let Some(modifier2) = &bind.modifier2 {
        out.push_str(&format!("\t\t\t\"Modifier2\"\t\t\"{modifier2}\"{nl}"));
    }
    out.push_str(&format!("\t\t}}{nl}"));
    out
}

fn patch_keybinds_action_in_place(
    text: &str,
    action: &str,
    bind: &DeadlockActionBind,
) -> Result<String, ProfileError> {
    let root = scan_kv(text)?;
    let keys_block = root.path(&["KeyBindings", "Keys"]).ok_or_else(|| {
        ProfileError::Io("citadelkeys_personal.lst does not have a KeyBindings/Keys block.".into())
    })?;

    if let Some(existing) = keys_block
        .children
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .find(|c| c.is_block() && c.key.eq_ignore_ascii_case(action))
    {
        let existing_name = existing.key.as_str();
        let existing_children = existing.children.as_deref().unwrap_or(&[]);
        let has_key2 = existing_children
            .iter()
            .any(|c| !c.is_block() && c.key.eq_ignore_ascii_case("Key2"));
        let is_mode_action = RESERVED_MODE_ACTIONS
            .iter()
            .any(|m| m.eq_ignore_ascii_case(existing_name));

        let mut sets: Vec<(&str, &str)> = vec![("Key", bind.key.as_str())];
        let mut removes: Vec<&str> = Vec::new();

        if let Some(modifier) = bind.modifier.as_deref() {
            sets.push(("Modifier", modifier));
        } else {
            removes.push("Modifier");
        }

        if let Some(key2) = bind.key2.as_deref() {
            sets.push(("Key2", key2));
        } else if has_key2 && !is_mode_action {
            sets.push(("Key2", "NONE"));
        }

        if let Some(modifier2) = bind.modifier2.as_deref() {
            sets.push(("Modifier2", modifier2));
        } else {
            removes.push("Modifier2");
        }

        let block_path = ["KeyBindings", "Keys", existing_name];
        let mut edits = set_block_values(text, &block_path, &sets, None, None)?;
        if !removes.is_empty() {
            edits.extend(remove_block_keys(text, &block_path, &removes)?);
        }
        if edits.is_empty() {
            return Ok(text.to_string());
        }
        let next = apply_edits(text, edits)?;
        scan_kv(&next)?;
        return Ok(next);
    }

    // Action block does not exist yet: append cleanly before Keys closing brace.
    let nl = newline_of(text);
    let close = keys_block.value_end.saturating_sub(1);
    let mut insert_at = text[..close]
        .rfind('\n')
        .map(|idx| idx + 1)
        .unwrap_or(close);
    let mut lead = "";
    if insert_at <= keys_block.value_start {
        insert_at = close;
        lead = nl;
    }
    let block_text = format!("{lead}{}", format_new_action_block(action, bind, nl));
    let next = apply_edits(
        text,
        vec![TextEdit {
            start: insert_at,
            end: insert_at,
            replacement: block_text,
        }],
    )?;
    scan_kv(&next)?;
    Ok(next)
}

fn remove_keybinds_action_block(text: &str, action: &str) -> Result<String, ProfileError> {
    let root = scan_kv(text)?;
    let Some(keys_block) = root.path(&["KeyBindings", "Keys"]) else {
        return Ok(text.to_string());
    };
    let Some(existing) = keys_block
        .children
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .find(|c| c.is_block() && c.key.eq_ignore_ascii_case(action))
    else {
        return Ok(text.to_string());
    };
    let start = text[..existing.key_start]
        .rfind('\n')
        .map(|idx| idx + 1)
        .unwrap_or(0);
    let end = text[existing.value_end..]
        .find('\n')
        .map(|rel| existing.value_end + rel + 1)
        .unwrap_or(text.len());
    let next = apply_edits(
        text,
        vec![TextEdit {
            start,
            end,
            replacement: String::new(),
        }],
    )?;
    scan_kv(&next)?;
    Ok(next)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedActionRecord {
    original: Option<DeadlockActionBind>,
    written: DeadlockActionBind,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeybindsBaselineState {
    path: String,
    backup_file: String,
    #[serde(default)]
    last_written_sha256: Option<String>,
    #[serde(default)]
    managed_actions: BTreeMap<String, ManagedActionRecord>,
}

impl SavedOriginal for KeybindsBaselineState {
    fn path(&self) -> &str {
        &self.path
    }
}

fn load_keybinds_baseline(
    dir: &Path,
) -> Result<SavedOriginals<KeybindsBaselineState>, ProfileError> {
    let path = dir.join(KEYBINDS_STATE_FILE);
    if !path.exists() {
        return Ok(SavedOriginals::default());
    }
    validate_file_within(dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_KEYBINDS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid keybinds baseline ledger: {err}")))
}

fn save_keybinds_baseline(
    dir: &Path,
    originals: &SavedOriginals<KeybindsBaselineState>,
) -> Result<(), ProfileError> {
    let path = dir.join(KEYBINDS_STATE_FILE);
    if originals.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        return Ok(());
    }
    create_dir_all_within(dir, dir)
        .or_else(|_| fs::create_dir_all(dir))
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes =
        serde_json::to_vec_pretty(originals).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(dir, &path, &bytes).map_err(|err| ProfileError::Io(err.to_string()))
}

/// Apply or revert managed actions and casting modes to
/// `userdata/<account>/1422450/remote/cfg/citadelkeys_personal.lst`.
pub fn apply_deadlock_keybinds_file(
    data_dir: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockBindsConfig,
) -> Result<bool, ProfileError> {
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let mut originals = load_keybinds_baseline(&baselines_dir)?;
    let wanted = resolve_keybinds_file_entries(config);

    let Some((base, path)) = resolve_deadlock_keybinds_file(steam_roots) else {
        return Ok(false);
    };
    let path_str = path.to_string_lossy().to_string();
    let mut state = originals.take(&path_str);
    if wanted.is_empty() && state.is_none() {
        return Ok(true);
    }

    validate_file_within(&base, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let current = read_small_text_bounded(&path, MAX_KEYBINDS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let live_actions = parse_keybinds_file_actions(&current)?;
    let current_sha = sha256_hex(current.as_bytes());

    // Once the file holds edits from outside execs, only a per-key restore is safe.
    let untouched = state
        .as_ref()
        .is_none_or(|b| b.last_written_sha256.as_deref() == Some(current_sha.as_str()));

    // Fast byte-exact restore when reverting to Stock and file is unchanged since our write.
    if wanted.is_empty() {
        let Some(baseline) = state.as_ref() else {
            return Ok(true);
        };
        if baseline.last_written_sha256.as_deref() == Some(current_sha.as_str()) {
            let backup_path = baselines_dir.join(&baseline.backup_file);
            if backup_path.exists() && validate_file_within(&baselines_dir, &backup_path).is_ok() {
                let orig =
                    fs::read(&backup_path).map_err(|err| ProfileError::Io(err.to_string()))?;
                write_atomic_within(&base, &path, &orig)
                    .map_err(|err| ProfileError::Io(err.to_string()))?;
                let _ = fs::remove_file(&backup_path);
                save_keybinds_baseline(&baselines_dir, &originals)?;
                return Ok(true);
            }
        }

        // Surgical restore: only revert actions that still match what execs wrote.
        let mut next = current.clone();
        for (action, rec) in &baseline.managed_actions {
            let still_ours = live_actions
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(action))
                .is_some_and(|(_, v)| v == &rec.written);
            if !still_ours {
                continue;
            }
            next = match &rec.original {
                Some(orig) => patch_keybinds_action_in_place(&next, action, orig)?,
                None => remove_keybinds_action_block(&next, action)?,
            };
        }
        if next != current {
            write_atomic_within(&base, &path, next.as_bytes())
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        let backup_path = baselines_dir.join(&baseline.backup_file);
        if backup_path.exists() {
            let _ = fs::remove_file(&backup_path);
        }
        save_keybinds_baseline(&baselines_dir, &originals)?;
        return Ok(true);
    }

    // Snapshot pristine `.orig` before our first write.
    if state.is_none() {
        create_dir_all_within(&baselines_dir, &baselines_dir)
            .or_else(|_| fs::create_dir_all(&baselines_dir))
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let backup_file = backup_file_name(KEYBINDS_FILE_NAME, &path_str);
        let backup_path = baselines_dir.join(&backup_file);
        write_atomic_within(&baselines_dir, &backup_path, current.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        state = Some(KeybindsBaselineState {
            path: path_str,
            backup_file,
            last_written_sha256: None,
            managed_actions: BTreeMap::new(),
        });
    }

    let baseline = state.as_mut().expect("baseline initialized above");
    let mut next = current.clone();

    // Release previously managed actions no longer present in `wanted`.
    let prev_actions: Vec<String> = baseline.managed_actions.keys().cloned().collect();
    for action in prev_actions {
        if wanted.keys().any(|k| k.eq_ignore_ascii_case(&action)) {
            continue;
        }
        let rec = baseline.managed_actions.remove(&action).unwrap();
        let still_ours = live_actions
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(&action))
            .is_some_and(|(_, v)| v == &rec.written);
        if !still_ours {
            continue;
        }
        next = match &rec.original {
            Some(orig) => patch_keybinds_action_in_place(&next, &action, orig)?,
            None => remove_keybinds_action_block(&next, &action)?,
        };
    }

    // Apply requested actions.
    for (action, bind) in &wanted {
        let existing_live = live_actions
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(action))
            .map(|(_, v)| v.clone());
        let entry = baseline
            .managed_actions
            .entry(action.clone())
            .or_insert_with(|| ManagedActionRecord {
                original: existing_live,
                written: bind.clone(),
            });
        entry.written = bind.clone();
        next = patch_keybinds_action_in_place(&next, action, bind)?;
    }

    if next != current {
        write_atomic_within(&base, &path, next.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    baseline.last_written_sha256 = untouched.then(|| sha256_hex(next.as_bytes()));
    originals.put(state);
    save_keybinds_baseline(&baselines_dir, &originals)?;
    Ok(true)
}

// ---------------------------------------------------------------------------
// Dual-file `user_keys` (`local/cfg/user_keys_0_slot0.vcfg` + `remote/user_keys.vcfg`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedConsoleKeyRecord {
    key: String,
    before: Vec<String>,
    last_written: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserKeysFileBaseline {
    path: String,
    backup_file: String,
    #[serde(default)]
    last_written_sha256: Option<String>,
    #[serde(default)]
    managed_keys: BTreeMap<String, ManagedConsoleKeyRecord>,
}

impl SavedOriginal for UserKeysFileBaseline {
    fn path(&self) -> &str {
        &self.path
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserKeysBaselinesState {
    #[serde(default)]
    local: SavedOriginals<UserKeysFileBaseline>,
    #[serde(default)]
    remote: SavedOriginals<UserKeysFileBaseline>,
}

fn load_user_keys_baselines(dir: &Path) -> Result<UserKeysBaselinesState, ProfileError> {
    let path = dir.join(USER_KEYS_STATE_FILE);
    if !path.exists() {
        return Ok(UserKeysBaselinesState::default());
    }
    validate_file_within(dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_KEYBINDS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid user_keys baseline ledger: {err}")))
}

fn save_user_keys_baselines(
    dir: &Path,
    state: &UserKeysBaselinesState,
) -> Result<(), ProfileError> {
    let path = dir.join(USER_KEYS_STATE_FILE);
    if state.local.is_empty() && state.remote.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        return Ok(());
    }
    create_dir_all_within(dir, dir)
        .or_else(|_| fs::create_dir_all(dir))
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes =
        serde_json::to_vec_pretty(state).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(dir, &path, &bytes).map_err(|err| ProfileError::Io(err.to_string()))
}

fn apply_single_user_keys_file(
    baselines_dir: &Path,
    file_name: &str,
    originals: &mut SavedOriginals<UserKeysFileBaseline>,
    location: Option<&ContainedKeyFile>,
    wanted: &BTreeMap<String, String>,
) -> Result<bool, ProfileError> {
    let Some((base, path)) = location else {
        return Ok(false);
    };
    let path_str = path.to_string_lossy().to_string();
    let mut slot = originals.take(&path_str);
    if wanted.is_empty() && slot.is_none() {
        return Ok(true);
    }

    validate_file_within(base, path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let current = read_small_text_bounded(path, MAX_KEYBINDS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let parsed = scan_kv(&current)?;
    let root_key = parsed.single_root_key()?;
    if !root_key.eq_ignore_ascii_case("config") || parsed.path(&["config", "bindings"]).is_none() {
        return Err(ProfileError::Io(format!(
            "{} does not have a config/bindings block.",
            path.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "user_keys.vcfg".to_string())
        )));
    }
    let block_refs = ["config", "bindings"];
    let current_sha = sha256_hex(current.as_bytes());

    // Once the file holds edits from outside execs, only a per-key restore is safe.
    let untouched = slot
        .as_ref()
        .is_none_or(|b| b.last_written_sha256.as_deref() == Some(current_sha.as_str()));

    if wanted.is_empty() {
        if let Some(baseline) = slot.as_ref() {
            if baseline.last_written_sha256.as_deref() == Some(current_sha.as_str()) {
                let backup_path = baselines_dir.join(&baseline.backup_file);
                if backup_path.exists() && validate_file_within(baselines_dir, &backup_path).is_ok()
                {
                    let orig =
                        fs::read(&backup_path).map_err(|err| ProfileError::Io(err.to_string()))?;
                    write_atomic_within(base, path, &orig)
                        .map_err(|err| ProfileError::Io(err.to_string()))?;
                    let _ = fs::remove_file(&backup_path);
                    return Ok(true);
                }
            }
        } else {
            return Ok(true);
        }
    }

    let existing_vals = parsed.values_of(&block_refs);

    if slot.is_none() && !wanted.is_empty() {
        create_dir_all_within(baselines_dir, baselines_dir)
            .or_else(|_| fs::create_dir_all(baselines_dir))
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let backup_file = backup_file_name(file_name, &path_str);
        let backup_path = baselines_dir.join(&backup_file);
        write_atomic_within(baselines_dir, &backup_path, current.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        slot = Some(UserKeysFileBaseline {
            path: path_str,
            backup_file,
            last_written_sha256: None,
            managed_keys: BTreeMap::new(),
        });
    }

    let Some(baseline) = slot.as_mut() else {
        return Ok(true);
    };

    let wanted_lower: BTreeMap<String, (String, String)> = wanted
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), (k.clone(), v.clone())))
        .collect();

    let mut sets: Vec<(String, String)> = Vec::new();
    let mut removes: Vec<String> = Vec::new();

    let prev_keys: Vec<String> = baseline.managed_keys.keys().cloned().collect();
    for lower_k in prev_keys {
        if wanted_lower.contains_key(&lower_k) {
            continue;
        }
        let rec = baseline.managed_keys.remove(&lower_k).unwrap();
        let current_for_key = existing_vals.get(&lower_k).cloned().unwrap_or_default();
        let still_ours = match rec.last_written.as_deref() {
            Some(written) => {
                !current_for_key.is_empty()
                    && current_for_key
                        .iter()
                        .all(|val| canonical_kv_value(val) == canonical_kv_value(written))
            }
            None => current_for_key.is_empty(),
        };
        if still_ours {
            if let Some(orig_val) = rec.before.first() {
                sets.push((rec.key, orig_val.clone()));
            } else {
                removes.push(rec.key);
            }
        }
    }

    for (lower_k, (key, val)) in &wanted_lower {
        let entry = baseline
            .managed_keys
            .entry(lower_k.clone())
            .or_insert_with(|| ManagedConsoleKeyRecord {
                key: key.clone(),
                before: existing_vals.get(lower_k).cloned().unwrap_or_default(),
                last_written: None,
            });
        entry.key = key.clone();
        entry.last_written = Some(val.clone());
        sets.push((key.clone(), val.clone()));
    }

    let set_refs: Vec<(&str, &str)> = sets.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let remove_refs: Vec<&str> = removes.iter().map(String::as_str).collect();

    let mut edits = if !set_refs.is_empty() {
        set_block_values(&current, &block_refs, &set_refs, None, None)?
    } else {
        Vec::new()
    };
    if !remove_refs.is_empty() {
        edits.extend(remove_block_keys(&current, &block_refs, &remove_refs)?);
    }

    let next_text = if edits.is_empty() {
        current.clone()
    } else {
        let out = apply_edits(&current, edits)?;
        scan_kv(&out)?;
        out
    };

    if next_text != current {
        write_atomic_within(base, path, next_text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }

    if baseline.managed_keys.is_empty() {
        let backup_path = baselines_dir.join(&baseline.backup_file);
        if backup_path.exists() {
            let _ = fs::remove_file(&backup_path);
        }
    } else {
        baseline.last_written_sha256 = untouched.then(|| sha256_hex(next_text.as_bytes()));
        originals.put(slot);
    }

    Ok(true)
}

/// Apply or revert custom console binds identically to
/// `local/cfg/user_keys_0_slot0.vcfg` and Steam Cloud `remote/user_keys.vcfg`.
pub fn apply_deadlock_user_keys(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockBindsConfig,
) -> Result<(bool, bool), ProfileError> {
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let mut state = load_user_keys_baselines(&baselines_dir)?;
    let (local_loc, remote_loc) = resolve_deadlock_user_keys_files(root, steam_roots);

    let local_ok = apply_single_user_keys_file(
        &baselines_dir,
        LOCAL_USER_KEYS_FILE_NAME,
        &mut state.local,
        local_loc.as_ref(),
        &config.console_binds,
    )?;
    // The Cloud copy can still fail; the local file must stay restorable.
    save_user_keys_baselines(&baselines_dir, &state)?;
    let remote_ok = apply_single_user_keys_file(
        &baselines_dir,
        REMOTE_USER_KEYS_FILE_NAME,
        &mut state.remote,
        remote_loc.as_ref(),
        &config.console_binds,
    )?;

    save_user_keys_baselines(&baselines_dir, &state)?;
    Ok((local_ok, remote_ok))
}

/// What the player bound differently since execs wrote the files.
#[derive(Default)]
pub(super) struct ChangedBinds {
    actions: BTreeMap<String, DeadlockActionBind>,
    /// `None` for a console bind that was taken out.
    console: BTreeMap<String, Option<String>>,
}

pub(super) fn changed_binds(data_dir: &Path, root: &Path, steam_roots: &[PathBuf]) -> ChangedBinds {
    let dir = deadlock_user_baselines_dir(data_dir);
    ChangedBinds {
        actions: changed_actions(&dir, steam_roots).unwrap_or_default(),
        console: changed_console_binds(&dir, root, steam_roots).unwrap_or_default(),
    }
}

fn changed_actions(
    dir: &Path,
    steam_roots: &[PathBuf],
) -> Option<BTreeMap<String, DeadlockActionBind>> {
    let (base, path) = resolve_deadlock_keybinds_file(steam_roots)?;
    let mut originals = load_keybinds_baseline(dir).ok()?;
    let record = originals.take(&path.to_string_lossy())?;
    let live = parse_keybinds_file_actions(&read_regular_file_if_safe(&base, &path)?).ok()?;
    let changed = record.managed_actions.into_iter().filter_map(|(name, r)| {
        let (_, now) = live.iter().find(|(k, _)| k.eq_ignore_ascii_case(&name))?;
        let written = normalize_action_bind(&r.written).unwrap_or(r.written);
        (*now != written).then(|| (name, now.clone()))
    });
    Some(changed.collect())
}

/// Deadlock keeps the Cloud copy the same as the local one, so that copy only counts alone.
fn changed_console_binds(
    dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
) -> Option<BTreeMap<String, Option<String>>> {
    let state = load_user_keys_baselines(dir).ok()?;
    let ((base, path), mut originals) = match resolve_deadlock_user_keys_files(root, steam_roots) {
        (Some(local), _) => (local, state.local),
        (None, remote) => (remote?, state.remote),
    };
    let record = originals.take(&path.to_string_lossy())?;
    let text = read_regular_file_if_safe(&base, &path)?;
    scan_kv(&text).ok()?.path(&["config", "bindings"])?;
    let live = parse_console_binds_vcfg_text(&text);
    let changed = record.managed_keys.into_values().filter_map(|r| {
        let key = normalize_key_token("Key", &r.key, false).ok()?;
        let now = live.get(&key).map(|command| command.trim().to_string());
        (now.as_deref() != Some(r.last_written?.trim())).then_some((key, now))
    });
    Some(changed.collect())
}

/// The setting for a casting mode, and its highest value.
fn mode_setting<'a>(
    config: &'a mut DeadlockBindsConfig,
    name: &str,
) -> Option<(&'a mut Option<u8>, u8)> {
    Some(match name.to_ascii_lowercase().as_str() {
        "abilityquickcastmode1" | "cl_citadel_quickcast_ability1" => {
            (&mut config.ability_quick_cast_1, 3)
        }
        "abilityquickcastmode2" | "cl_citadel_quickcast_ability2" => {
            (&mut config.ability_quick_cast_2, 3)
        }
        "abilityquickcastmode3" | "cl_citadel_quickcast_ability3" => {
            (&mut config.ability_quick_cast_3, 3)
        }
        "abilityquickcastmode4" | "cl_citadel_quickcast_ability4" => {
            (&mut config.ability_quick_cast_4, 3)
        }
        "itemquickcastmode" | "cl_citadel_items_quickcast_mode" => (&mut config.item_quick_cast, 3),
        "altcastmode" => (&mut config.alt_cast_mode, 2),
        _ => return None,
    })
}

/// The settings with a casting mode found in `machine_convars.vcfg`.
pub(super) fn hold_quick_cast_convar(
    config: &DeadlockBindsConfig,
    key: &str,
    value: &str,
) -> Option<DeadlockBindsConfig> {
    let mut next = config.clone();
    let (setting, max) = mode_setting(&mut next, key)?;
    let mode = value.trim().parse().ok().filter(|mode| *mode <= max)?;
    *setting = Some(mode);
    Some(next)
}

/// Gives the settings what the player bound. One that can't hold it is unset, which leaves the
/// line to Deadlock.
pub(super) fn take_changed_binds(config: &mut DeadlockBindsConfig, changed: ChangedBinds) {
    for (name, bind) in changed.actions {
        if let Some((setting, max)) = mode_setting(config, &name) {
            if setting.is_some() {
                *setting = bind.key.parse().ok().filter(|mode| *mode <= max);
            }
            continue;
        }
        let mut actions = config.actions.iter_mut();
        if let Some((_, held)) = actions.find(|(k, _)| k.eq_ignore_ascii_case(&name)) {
            *held = bind;
        }
    }
    for (key, command) in changed.console {
        let is_key = |k: &String| normalize_key_token("Key", k, false).is_ok_and(|k| k == key);
        let Some(held) = config.console_binds.keys().find(|k| is_key(k)).cloned() else {
            continue;
        };
        match command.and_then(|command| validate_console_command(&command).ok()) {
            Some(command) => config.console_binds.insert(held, command),
            None => config.console_binds.remove(&held),
        };
    }
}

// ---------------------------------------------------------------------------
// Live inspection (read-only)
// ---------------------------------------------------------------------------

fn read_console_binds_map(loc: Option<&ContainedKeyFile>) -> BTreeMap<String, String> {
    let Some((base, path)) = loc else {
        return BTreeMap::new();
    };
    let Some(text) = read_regular_file_if_safe(base, path) else {
        return BTreeMap::new();
    };
    let Ok(span) = scan_kv(&text) else {
        return BTreeMap::new();
    };
    let Some(block) = span.path(&["config", "bindings"]) else {
        return BTreeMap::new();
    };
    let mut map = BTreeMap::new();
    for child in block.children.as_deref().unwrap_or(&[]) {
        if !child.is_block() {
            if let Some(cmd) = &child.value {
                if let Ok(key) = normalize_key_token("Key", &child.key, false) {
                    map.insert(key, cmd.clone());
                }
            }
        }
    }
    map
}

fn parse_mode_key(map: &BTreeMap<String, DeadlockActionBind>, name: &str, max: u8) -> Option<u8> {
    let bind = map.iter().find(|(k, _)| k.eq_ignore_ascii_case(name))?.1;
    let val = bind.key.parse::<u8>().ok()?;
    (val <= max).then_some(val)
}

/// Parse a `citadelkeys_personal.lst` document into a `DeadlockBindsConfig`.
pub(crate) fn parse_binds_from_keybinds_text(
    text: &str,
) -> Result<DeadlockBindsConfig, ProfileError> {
    let raw_actions = parse_keybinds_file_actions(text)?;
    let ability_quick_cast_1 = parse_mode_key(&raw_actions, "AbilityQuickCastMode1", 3);
    let ability_quick_cast_2 = parse_mode_key(&raw_actions, "AbilityQuickCastMode2", 3);
    let ability_quick_cast_3 = parse_mode_key(&raw_actions, "AbilityQuickCastMode3", 3);
    let ability_quick_cast_4 = parse_mode_key(&raw_actions, "AbilityQuickCastMode4", 3);
    let item_quick_cast = parse_mode_key(&raw_actions, "ItemQuickCastMode", 3);
    let alt_cast_mode = parse_mode_key(&raw_actions, "AltCastMode", 2);

    let mut actions = BTreeMap::new();
    for (k, v) in raw_actions {
        if !RESERVED_MODE_ACTIONS
            .iter()
            .any(|reserved| reserved.eq_ignore_ascii_case(&k))
        {
            actions.insert(k, v);
        }
    }

    Ok(DeadlockBindsConfig {
        actions,
        ability_quick_cast_1,
        ability_quick_cast_2,
        ability_quick_cast_3,
        ability_quick_cast_4,
        item_quick_cast,
        alt_cast_mode,
        console_binds: BTreeMap::new(),
    })
}

/// Parse a `config { bindings { ... } }` VCFG document into a console-bind map.
pub(crate) fn parse_console_binds_vcfg_text(text: &str) -> BTreeMap<String, String> {
    let Ok(span) = scan_kv(text) else {
        return BTreeMap::new();
    };
    let Some(block) = span.path(&["config", "bindings"]) else {
        return BTreeMap::new();
    };
    let mut map = BTreeMap::new();
    for child in block.children.as_deref().unwrap_or(&[]) {
        if !child.is_block() {
            if let Some(cmd) = &child.value {
                if let Ok(key) = normalize_key_token("Key", &child.key, false) {
                    map.insert(key, cmd.clone());
                }
            }
        }
    }
    map
}

/// Inspect live Deadlock keybind files and read current bindings (read-only).
pub fn inspect_binds_status(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockBindsConfig,
) -> DeadlockBindsStatus {
    let keybinds_loc = resolve_deadlock_keybinds_file(steam_roots);
    let (local_uk, remote_uk) = resolve_deadlock_user_keys_files(root, steam_roots);

    let raw_actions = keybinds_loc
        .as_ref()
        .and_then(|(base, path)| read_regular_file_if_safe(base, path))
        .and_then(|text| parse_keybinds_file_actions(&text).ok())
        .unwrap_or_default();

    let ability_quick_cast_1 = parse_mode_key(&raw_actions, "AbilityQuickCastMode1", 3);
    let ability_quick_cast_2 = parse_mode_key(&raw_actions, "AbilityQuickCastMode2", 3);
    let ability_quick_cast_3 = parse_mode_key(&raw_actions, "AbilityQuickCastMode3", 3);
    let ability_quick_cast_4 = parse_mode_key(&raw_actions, "AbilityQuickCastMode4", 3);
    let item_quick_cast = parse_mode_key(&raw_actions, "ItemQuickCastMode", 3);
    let alt_cast_mode = parse_mode_key(&raw_actions, "AltCastMode", 2);

    let mut actions = BTreeMap::new();
    for (k, v) in raw_actions {
        if !RESERVED_MODE_ACTIONS
            .iter()
            .any(|reserved| reserved.eq_ignore_ascii_case(&k))
        {
            actions.insert(k, v);
        }
    }

    let console_binds = if local_uk.is_some() {
        read_console_binds_map(local_uk.as_ref())
    } else {
        read_console_binds_map(remote_uk.as_ref())
    };

    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let kb_backup =
        load_keybinds_baseline(&baselines_dir).is_ok_and(|originals| !originals.is_empty());
    let uk_state = load_user_keys_baselines(&baselines_dir).unwrap_or_default();
    let has_baseline_backup =
        kb_backup || !uk_state.local.is_empty() || !uk_state.remote.is_empty();

    DeadlockBindsStatus {
        keybinds_file_found: keybinds_loc.is_some(),
        user_keys_found: local_uk.is_some(),
        remote_user_keys_found: remote_uk.is_some(),
        has_baseline_backup,
        managed_count: config.managed_count(),
        live: DeadlockBindsConfig {
            actions,
            ability_quick_cast_1,
            ability_quick_cast_2,
            ability_quick_cast_3,
            ability_quick_cast_4,
            item_quick_cast,
            alt_cast_mode,
            console_binds,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    const SAMPLE_KEYBINDS: &str = "\"KeyBindings\"\n{\n\t\"Name\"\t\t\"DEFAULT\"\n\t\"Version\"\t\t\"1\"\n\t\"AlgorithmicUpdateVersion\"\t\t\"5\"\n\t\"Keys\"\n\t{\n\t\t\"AbilityMelee\"\n\t\t{\n\t\t\t\"Key\"\t\t\"MOUSE4\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t\t\"Ability1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"1\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t\t\"AbilityUpgrade1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"1\"\n\t\t\t\"Modifier\"\t\t\"ALT\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t\t\"AbilityQuickCastMode1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"0\"\n\t\t}\n\t\t\"AltCastMode\"\n\t\t{\n\t\t\t\"Key\"\t\t\"2\"\n\t\t}\n\t\t\"PingOption1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"NONE\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t\t\"PingWheelOption\"\t\t\"1\"\n\t\t}\n\t}\n}\n";

    const SAMPLE_LOCAL_USER_KEYS: &str =
        "\"config\"\r\n{\r\n\t\"bindings\"\r\n\t{\r\n\t\t\"F7\"\t\t\"toggleconsole\"\r\n\t}\r\n}\r\n";

    const SAMPLE_REMOTE_USER_KEYS: &str =
        "\"config\"\n{\n\t\"bindings\"\n\t{\n\t\t\"F7\"\t\t\"toggleconsole\"\n\t}\n}\n";

    fn setup_steam_binds(tmp: &TempDir) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
        let data_dir = tmp.path().join("data");
        let game_root = tmp.path().join("Deadlock");
        let steam_root = tmp.path().join("Steam");
        let app_dir = steam_root.join("userdata").join("12345").join(DEADLOCK_APP);
        let vdf_dir = steam_root.join("userdata").join("12345").join("config");
        let local_cfg = app_dir.join("local").join("cfg");
        let remote_dir = app_dir.join("remote");
        let remote_cfg = remote_dir.join("cfg");
        fs::create_dir_all(&vdf_dir).unwrap();
        fs::create_dir_all(&local_cfg).unwrap();
        fs::create_dir_all(&remote_cfg).unwrap();
        fs::create_dir_all(game_root.join("game").join("citadel").join("cfg")).unwrap();
        fs::write(
            vdf_dir.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();

        let kb_path = remote_cfg.join(KEYBINDS_FILE_NAME);
        let local_uk = local_cfg.join(LOCAL_USER_KEYS_FILE_NAME);
        let remote_uk = remote_dir.join(REMOTE_USER_KEYS_FILE_NAME);
        fs::write(&kb_path, SAMPLE_KEYBINDS).unwrap();
        fs::write(&local_uk, SAMPLE_LOCAL_USER_KEYS).unwrap();
        fs::write(&remote_uk, SAMPLE_REMOTE_USER_KEYS).unwrap();

        (
            data_dir, game_root, steam_root, kb_path, local_uk, remote_uk,
        )
    }

    #[test]
    fn validates_and_normalizes_action_and_console_binds() {
        let mut actions = BTreeMap::new();
        actions.insert(
            "Ability1".to_string(),
            DeadlockActionBind {
                key: "q".to_string(),
                modifier: Some("shift".to_string()),
                key2: Some("mouse5".to_string()),
                modifier2: None,
            },
        );
        let mut console_binds = BTreeMap::new();
        console_binds.insert("f8".to_string(), "disconnect".to_string());

        let norm = validate_and_normalize_binds_config(&DeadlockBindsConfig {
            actions,
            ability_quick_cast_1: Some(3),
            item_quick_cast: Some(1),
            alt_cast_mode: Some(2),
            console_binds,
            ..Default::default()
        })
        .unwrap();

        let a1 = norm.actions.get("Ability1").unwrap();
        assert_eq!(a1.key, "Q");
        assert_eq!(a1.modifier.as_deref(), Some("SHIFT"));
        assert_eq!(a1.key2.as_deref(), Some("MOUSE5"));
        assert_eq!(
            norm.console_binds.get("F8").map(String::as_str),
            Some("disconnect")
        );
        assert_eq!(norm.managed_count(), 5);

        // Reject reserved quickcast name in actions map.
        let mut bad_actions = BTreeMap::new();
        bad_actions.insert(
            "AbilityQuickCastMode1".to_string(),
            DeadlockActionBind {
                key: "1".to_string(),
                ..Default::default()
            },
        );
        assert!(validate_and_normalize_binds_config(&DeadlockBindsConfig {
            actions: bad_actions,
            ..Default::default()
        })
        .is_err());

        // Reject multiline console command.
        let mut bad_console = BTreeMap::new();
        bad_console.insert("F9".to_string(), "echo a\necho b".to_string());
        assert!(validate_and_normalize_binds_config(&DeadlockBindsConfig {
            console_binds: bad_console,
            ..Default::default()
        })
        .is_err());
    }

    #[test]
    fn patches_keybinds_in_place_preserving_metadata_and_reverts_byte_exact() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, _game_root, steam_root, kb_path, _, _) = setup_steam_binds(&tmp);

        let mut actions = BTreeMap::new();
        actions.insert(
            "Ability1".to_string(),
            DeadlockActionBind {
                key: "Q".to_string(),
                modifier: None,
                key2: Some("MOUSE5".to_string()),
                modifier2: None,
            },
        );
        actions.insert(
            "AbilityUpgrade1".to_string(),
            DeadlockActionBind {
                key: "1".to_string(),
                modifier: None, // Removes ALT modifier
                key2: None,
                modifier2: None,
            },
        );
        actions.insert(
            "DownDash".to_string(),
            DeadlockActionBind {
                key: "V".to_string(),
                modifier: None,
                key2: None,
                modifier2: None,
            },
        );

        let cfg = DeadlockBindsConfig {
            actions,
            ability_quick_cast_1: Some(3),
            alt_cast_mode: Some(1),
            ..Default::default()
        };

        assert!(
            apply_deadlock_keybinds_file(&data_dir, std::slice::from_ref(&steam_root), &cfg,)
                .unwrap()
        );

        let patched = fs::read_to_string(&kb_path).unwrap();
        let parsed = parse_keybinds_file_actions(&patched).unwrap();
        assert_eq!(parsed.get("Ability1").unwrap().key, "Q");
        assert_eq!(
            parsed.get("Ability1").unwrap().key2.as_deref(),
            Some("MOUSE5")
        );
        assert_eq!(parsed.get("AbilityUpgrade1").unwrap().modifier, None);
        assert_eq!(parsed.get("DownDash").unwrap().key, "V");
        assert_eq!(parsed.get("AbilityQuickCastMode1").unwrap().key, "3");
        assert_eq!(parsed.get("AltCastMode").unwrap().key, "1");
        assert!(patched.contains("\"PingWheelOption\"\t\t\"1\""));
        assert!(patched.contains("\"AlgorithmicUpdateVersion\"\t\t\"5\""));

        // Revert to Stock restores byte-exact original file.
        apply_deadlock_keybinds_file(
            &data_dir,
            std::slice::from_ref(&steam_root),
            &DeadlockBindsConfig::default(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(&kb_path).unwrap(), SAMPLE_KEYBINDS);
    }

    #[test]
    fn surgical_restore_preserves_newer_in_game_rebinds() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, _game_root, steam_root, kb_path, _, _) = setup_steam_binds(&tmp);

        let mut actions = BTreeMap::new();
        actions.insert(
            "Ability1".to_string(),
            DeadlockActionBind {
                key: "Q".to_string(),
                ..Default::default()
            },
        );
        actions.insert(
            "AbilityMelee".to_string(),
            DeadlockActionBind {
                key: "F".to_string(),
                ..Default::default()
            },
        );
        let cfg = DeadlockBindsConfig {
            actions,
            ..Default::default()
        };

        apply_deadlock_keybinds_file(&data_dir, std::slice::from_ref(&steam_root), &cfg).unwrap();

        // Simulate Deadlock changing Ability1 in-game to "E".
        let live_edited = fs::read_to_string(&kb_path)
            .unwrap()
            .replace("\"Q\"", "\"E\"");
        fs::write(&kb_path, &live_edited).unwrap();

        apply_deadlock_keybinds_file(
            &data_dir,
            std::slice::from_ref(&steam_root),
            &DeadlockBindsConfig::default(),
        )
        .unwrap();

        let after = parse_keybinds_file_actions(&fs::read_to_string(&kb_path).unwrap()).unwrap();
        assert_eq!(
            after.get("Ability1").unwrap().key,
            "E",
            "in-game rebind kept"
        );
        assert_eq!(
            after.get("AbilityMelee").unwrap().key,
            "MOUSE4",
            "untouched execs bind restored"
        );
    }

    #[test]
    fn patches_both_user_keys_files_and_inspects_live_state() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, _, local_uk, remote_uk) = setup_steam_binds(&tmp);

        let mut console_binds = BTreeMap::new();
        console_binds.insert("F8".to_string(), "disconnect".to_string());
        let cfg = DeadlockBindsConfig {
            console_binds,
            ..Default::default()
        };

        let (local_ok, remote_ok) = apply_deadlock_user_keys(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &cfg,
        )
        .unwrap();
        assert!(local_ok && remote_ok);

        let local_after = fs::read_to_string(&local_uk).unwrap();
        let remote_after = fs::read_to_string(&remote_uk).unwrap();
        assert!(local_after.contains("\r\n"), "local CRLF preserved");
        assert!(!remote_after.contains("\r\n"), "remote LF preserved");
        assert!(local_after.contains("\"F8\"\t\t\"disconnect\""));
        assert!(remote_after.contains("\"F8\"\t\t\"disconnect\""));
        assert!(local_after.contains("\"F7\"\t\t\"toggleconsole\""));

        let status = inspect_binds_status(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &cfg,
        );
        assert!(status.keybinds_file_found);
        assert!(status.user_keys_found);
        assert!(status.remote_user_keys_found);
        assert!(status.has_baseline_backup);
        assert_eq!(
            status.live.actions.get("AbilityMelee").unwrap().key,
            "MOUSE4"
        );
        assert_eq!(status.live.ability_quick_cast_1, Some(0));
        assert_eq!(status.live.alt_cast_mode, Some(2));
        assert_eq!(
            status.live.console_binds.get("F8").map(String::as_str),
            Some("disconnect")
        );

        // Revert restores byte-exact originals.
        apply_deadlock_user_keys(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &DeadlockBindsConfig::default(),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(&local_uk).unwrap(),
            SAMPLE_LOCAL_USER_KEYS
        );
        assert_eq!(
            fs::read_to_string(&remote_uk).unwrap(),
            SAMPLE_REMOTE_USER_KEYS
        );
    }
    #[test]
    fn stock_keeps_in_game_rebinds_made_before_a_later_apply() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, _, steam_root, kb_path, _, _) = setup_steam_binds(&tmp);
        let steam_roots = [steam_root];
        let bind_ability1 = |key: &str| DeadlockBindsConfig {
            actions: BTreeMap::from([(
                "Ability1".to_string(),
                DeadlockActionBind {
                    key: key.to_string(),
                    ..Default::default()
                },
            )]),
            ..Default::default()
        };

        apply_deadlock_keybinds_file(&data_dir, &steam_roots, &bind_ability1("Q")).unwrap();
        let edited = fs::read_to_string(&kb_path)
            .unwrap()
            .replace("\"MOUSE4\"", "\"F\"");
        fs::write(&kb_path, edited).unwrap();
        for key in ["E", "R"] {
            apply_deadlock_keybinds_file(&data_dir, &steam_roots, &bind_ability1(key)).unwrap();
        }
        apply_deadlock_keybinds_file(&data_dir, &steam_roots, &DeadlockBindsConfig::default())
            .unwrap();

        let after = parse_keybinds_file_actions(&fs::read_to_string(&kb_path).unwrap()).unwrap();
        assert_eq!(after.get("Ability1").unwrap().key, "1");
        assert_eq!(after.get("AbilityMelee").unwrap().key, "F");
    }

    #[test]
    fn stock_keeps_in_game_console_binds_made_before_a_later_apply() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, _, local_uk, remote_uk) = setup_steam_binds(&tmp);
        let steam_roots = [steam_root];
        let apply = |command: Option<&str>| {
            let cfg = DeadlockBindsConfig {
                console_binds: command
                    .map(|c| ("F8".to_string(), c.to_string()))
                    .into_iter()
                    .collect(),
                ..Default::default()
            };
            apply_deadlock_user_keys(&data_dir, &game_root, &steam_roots, &cfg).unwrap();
        };

        apply(Some("disconnect"));
        for path in [&local_uk, &remote_uk] {
            let edited = fs::read_to_string(path)
                .unwrap()
                .replace("\"toggleconsole\"", "\"retry\"");
            fs::write(path, edited).unwrap();
        }
        apply(Some("quit"));
        apply(Some("status"));
        apply(None);

        for path in [&local_uk, &remote_uk] {
            let restored = fs::read_to_string(path).unwrap();
            assert!(restored.contains("\"F7\"\t\t\"retry\""));
            assert!(!restored.contains("F8"));
        }
    }

    #[test]
    fn stock_restores_the_local_file_after_a_failed_cloud_write() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, _, local, remote) = setup_steam_binds(&tmp);
        let steam_roots = [steam_root];
        let config = DeadlockBindsConfig {
            console_binds: BTreeMap::from([("F8".to_string(), "disconnect".to_string())]),
            ..Default::default()
        };
        let apply = |cfg: &DeadlockBindsConfig| {
            apply_deadlock_user_keys(&data_dir, &game_root, &steam_roots, cfg)
        };

        fs::write(&remote, "\"config\"\n{\n").unwrap();
        apply(&config).unwrap_err();
        assert_ne!(fs::read_to_string(&local).unwrap(), SAMPLE_LOCAL_USER_KEYS);

        fs::write(&remote, SAMPLE_REMOTE_USER_KEYS).unwrap();
        apply(&config).unwrap();
        apply(&DeadlockBindsConfig::default()).unwrap();
        assert_eq!(fs::read_to_string(&local).unwrap(), SAMPLE_LOCAL_USER_KEYS);
        assert_eq!(
            fs::read_to_string(&remote).unwrap(),
            SAMPLE_REMOTE_USER_KEYS
        );
    }

    #[test]
    fn each_account_goes_back_to_its_own_original() {
        let (one, two) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        let (data_dir, game_root, root_one, kb_one, local_one, remote_one) =
            setup_steam_binds(&one);
        let (_, _, root_two, kb_two, local_two, remote_two) = setup_steam_binds(&two);
        let files = [
            (&kb_one, SAMPLE_KEYBINDS.to_string()),
            (&local_one, SAMPLE_LOCAL_USER_KEYS.to_string()),
            (&remote_one, SAMPLE_REMOTE_USER_KEYS.to_string()),
            (&kb_two, SAMPLE_KEYBINDS.replace("MOUSE4", "MOUSE5")),
            (&local_two, SAMPLE_LOCAL_USER_KEYS.replace("F7", "F6")),
            (&remote_two, SAMPLE_REMOTE_USER_KEYS.replace("F7", "F6")),
        ];
        for (path, original) in &files {
            fs::write(path, original).unwrap();
        }
        let apply = |steam_root: &PathBuf, key: Option<&str>| {
            let steam_roots = std::slice::from_ref(steam_root);
            let config = DeadlockBindsConfig {
                actions: key
                    .map(|key| {
                        let bind = DeadlockActionBind {
                            key: key.to_string(),
                            modifier: None,
                            key2: None,
                            modifier2: None,
                        };
                        ("Ability1".to_string(), bind)
                    })
                    .into_iter()
                    .collect(),
                console_binds: key
                    .map(|key| ("F8".to_string(), format!("say {key}")))
                    .into_iter()
                    .collect(),
                ..Default::default()
            };
            apply_deadlock_keybinds_file(&data_dir, steam_roots, &config).unwrap();
            apply_deadlock_user_keys(&data_dir, &game_root, steam_roots, &config).unwrap();
        };

        apply(&root_one, Some("Q"));
        apply(&root_two, Some("E"));
        apply(&root_one, Some("R"));
        apply(&root_one, None);
        apply(&root_two, None);

        for (path, original) in &files {
            assert_eq!(&fs::read_to_string(path).unwrap(), original);
        }
    }
}
