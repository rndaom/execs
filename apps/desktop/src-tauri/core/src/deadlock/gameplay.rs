//! Deadlock Gameplay pane: profile configuration, validation, safe in-place
//! patching for `local/cfg/user_convars_0_slot0.vcfg` and Steam Cloud
//! `remote/user_convars.vcfg`, hero-settings sensitivity / cancel entries,
//! `machine_convars.vcfg` archive entries, live value inspection, and pristine
//! `.orig` baseline backups for clean revert.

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

use super::crosshair::{read_hero_settings_base_values, resolve_deadlock_hero_settings_file};
use super::deadlock_data_dir;
use super::kv::{
    apply_edits, canonical_kv_value, remove_block_keys, resolve_versioned_key, scan_kv,
    set_block_values,
};
use super::originals::{backup_file_name, ChangedFile, SavedOriginal, SavedOriginals};
use super::perf::resolve_deadlock_user_cfg_file;

pub const LOCAL_USER_CONVARS_FILE_NAME: &str = "user_convars_0_slot0.vcfg";
pub const REMOTE_USER_CONVARS_FILE_NAME: &str = "user_convars.vcfg";
const USER_CONVARS_STATE_FILE: &str = "user-convars-state.json";
const MAX_USER_CONVARS_BYTES: usize = 1024 * 1024;

pub const MIN_SENSITIVITY: f32 = 0.05;
pub const MAX_SENSITIVITY: f32 = 20.0;
pub const MIN_SENSITIVITY_RATIO: f32 = 0.1;
pub const MAX_SENSITIVITY_RATIO: f32 = 4.0;
/// The limits of `citadel_camera_hero_fov` in Deadlock, which moves any other value to the nearest.
pub const MIN_CAMERA_FOV: u8 = 75;
pub const MAX_CAMERA_FOV: u8 = 90;
pub const MIN_ALT_CAST_MS: u16 = 50;
pub const MAX_ALT_CAST_MS: u16 = 1000;

/// Per-profile Deadlock gameplay overrides. Every omitted (`None`) field keeps
/// Deadlock's own value untouched.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockGameplayConfig {
    // Mouse & aim
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mouse_sensitivity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mouse_sensitivity_y_scale: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mouse_zoom_sensitivity_ratio: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invert_y: Option<bool>,

    // Camera & comfort
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_fov: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reduce_camera_shake: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_sensitivity_mode: Option<bool>,

    // Controls & movement
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom_is_toggle: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crouch_is_toggle: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_with_ability_key: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_fire: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_mantle_forward: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_mantle_backward: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_mantle_in_air: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_cast_hold_ms: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_cast_double_tap_ms: Option<u16>,

    // Combat, HUD & shop
    /// `0` = per-hit, `1` = running total, `2` = total after combat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage_text_mode: Option<u8>,
    /// `0` = player name, `1` = hero name, `2` = hidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hero_name_mode: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_health_value: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_ally_health_value: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_unit_distance: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speedometer_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quickbuy_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quickbuy_auto_buy: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_queue_build: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shop_focus_search: Option<bool>,

    // Telemetry & interface
    /// `0` = never, `1` = if poor, `2` = always.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry_fps_show: Option<u8>,
    /// `0` = never, `1` = if poor, `2` = always.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry_ping_show: Option<u8>,
    /// `0` = never, `1` = if poor, `2` = always.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry_net_show: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry_net_detailed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clamp_hud_ultrawide: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mute_unfocused: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub console_enabled: Option<bool>,
}

impl DeadlockGameplayConfig {
    pub fn managed_count(&self) -> usize {
        let mut count = 0usize;
        macro_rules! count_opt {
            ($($field:ident),* $(,)?) => {
                $(if self.$field.is_some() { count += 1; })*
            };
        }
        count_opt!(
            mouse_sensitivity,
            mouse_sensitivity_y_scale,
            mouse_zoom_sensitivity_ratio,
            invert_y,
            camera_fov,
            reduce_camera_shake,
            light_sensitivity_mode,
            zoom_is_toggle,
            crouch_is_toggle,
            cancel_with_ability_key,
            auto_fire,
            auto_mantle_forward,
            auto_mantle_backward,
            auto_mantle_in_air,
            alt_cast_hold_ms,
            alt_cast_double_tap_ms,
            damage_text_mode,
            hero_name_mode,
            show_health_value,
            show_ally_health_value,
            show_unit_distance,
            speedometer_enabled,
            quickbuy_enabled,
            quickbuy_auto_buy,
            auto_queue_build,
            shop_focus_search,
            telemetry_fps_show,
            telemetry_ping_show,
            telemetry_net_show,
            telemetry_net_detailed,
            clamp_hud_ultrawide,
            streaming_mode,
            mute_unfocused,
            console_enabled,
        );
        count
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockGameplayStatus {
    pub user_convars_found: bool,
    pub remote_user_convars_found: bool,
    pub hero_settings_found: bool,
    pub machine_convars_found: bool,
    pub has_baseline_backup: bool,
    pub managed_count: usize,
    pub live: DeadlockGameplayConfig,
}

fn round_4(value: f32) -> f32 {
    (value * 10000.0).round() / 10000.0
}

fn format_float_clean(value: f32) -> String {
    let rounded = round_4(value);
    let s = format!("{rounded:.4}");
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

fn format_ms_seconds(ms: u16) -> String {
    if ms == 0 {
        return "0".to_string();
    }
    let whole = ms / 1000;
    let frac = ms % 1000;
    if frac == 0 {
        return whole.to_string();
    }
    let frac_str = format!("{frac:03}");
    let trimmed = frac_str.trim_end_matches('0');
    format!("{whole}.{trimmed}")
}

fn validate_float_range(
    label: &str,
    value: Option<f32>,
    min: f32,
    max: f32,
) -> Result<Option<f32>, ProfileError> {
    let Some(v) = value else {
        return Ok(None);
    };
    if !v.is_finite() || !(min..=max).contains(&v) {
        return Err(ProfileError::Io(format!(
            "{label} must be between {min} and {max}."
        )));
    }
    Ok(Some(round_4(v)))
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

pub fn validate_and_normalize_gameplay_config(
    config: &DeadlockGameplayConfig,
) -> Result<DeadlockGameplayConfig, ProfileError> {
    let mouse_sensitivity = validate_float_range(
        "Mouse sensitivity",
        config.mouse_sensitivity,
        MIN_SENSITIVITY,
        MAX_SENSITIVITY,
    )?;
    let mouse_sensitivity_y_scale = validate_float_range(
        "Y-axis scaling",
        config.mouse_sensitivity_y_scale,
        MIN_SENSITIVITY_RATIO,
        MAX_SENSITIVITY_RATIO,
    )?;
    let mouse_zoom_sensitivity_ratio = validate_float_range(
        "Zoom sensitivity ratio",
        config.mouse_zoom_sensitivity_ratio,
        MIN_SENSITIVITY_RATIO,
        MAX_SENSITIVITY_RATIO,
    )?;

    if let Some(fov) = config.camera_fov {
        if !(MIN_CAMERA_FOV..=MAX_CAMERA_FOV).contains(&fov) {
            return Err(ProfileError::Io(format!(
                "Camera FOV must be between {MIN_CAMERA_FOV} and {MAX_CAMERA_FOV}."
            )));
        }
    }
    if let Some(ms) = config.alt_cast_hold_ms {
        if !(MIN_ALT_CAST_MS..=MAX_ALT_CAST_MS).contains(&ms) {
            return Err(ProfileError::Io(format!(
                "Alternate cast hold time must be between {MIN_ALT_CAST_MS} and {MAX_ALT_CAST_MS} ms."
            )));
        }
    }
    if let Some(ms) = config.alt_cast_double_tap_ms {
        if !(MIN_ALT_CAST_MS..=MAX_ALT_CAST_MS).contains(&ms) {
            return Err(ProfileError::Io(format!(
                "Alternate cast double-tap window must be between {MIN_ALT_CAST_MS} and {MAX_ALT_CAST_MS} ms."
            )));
        }
    }

    let damage_text_mode = validate_enum_u8("Damage numbers mode", config.damage_text_mode, 2)?;
    let hero_name_mode = validate_enum_u8("Hero name display mode", config.hero_name_mode, 2)?;
    let telemetry_fps_show = validate_enum_u8("FPS telemetry mode", config.telemetry_fps_show, 2)?;
    let telemetry_ping_show =
        validate_enum_u8("Ping telemetry mode", config.telemetry_ping_show, 2)?;
    let telemetry_net_show =
        validate_enum_u8("Network telemetry mode", config.telemetry_net_show, 2)?;

    Ok(DeadlockGameplayConfig {
        mouse_sensitivity,
        mouse_sensitivity_y_scale,
        mouse_zoom_sensitivity_ratio,
        invert_y: config.invert_y,
        camera_fov: config.camera_fov,
        reduce_camera_shake: config.reduce_camera_shake,
        light_sensitivity_mode: config.light_sensitivity_mode,
        zoom_is_toggle: config.zoom_is_toggle,
        crouch_is_toggle: config.crouch_is_toggle,
        cancel_with_ability_key: config.cancel_with_ability_key,
        auto_fire: config.auto_fire,
        auto_mantle_forward: config.auto_mantle_forward,
        auto_mantle_backward: config.auto_mantle_backward,
        auto_mantle_in_air: config.auto_mantle_in_air,
        alt_cast_hold_ms: config.alt_cast_hold_ms,
        alt_cast_double_tap_ms: config.alt_cast_double_tap_ms,
        damage_text_mode,
        hero_name_mode,
        show_health_value: config.show_health_value,
        show_ally_health_value: config.show_ally_health_value,
        show_unit_distance: config.show_unit_distance,
        speedometer_enabled: config.speedometer_enabled,
        quickbuy_enabled: config.quickbuy_enabled,
        quickbuy_auto_buy: config.quickbuy_auto_buy,
        auto_queue_build: config.auto_queue_build,
        shop_focus_search: config.shop_focus_search,
        telemetry_fps_show,
        telemetry_ping_show,
        telemetry_net_show,
        telemetry_net_detailed: config.telemetry_net_detailed,
        clamp_hud_ultrawide: config.clamp_hud_ultrawide,
        streaming_mode: config.streaming_mode,
        mute_unfocused: config.mute_unfocused,
        console_enabled: config.console_enabled,
    })
}

/// Derive `base = { ... }` entries owned by Gameplay for
/// `remote/cfg/citadel_hero_settings.lst`.
pub fn resolve_gameplay_hero_settings_entries(
    config: &DeadlockGameplayConfig,
) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    if let Some(v) = config.cancel_with_ability_key {
        out.push(("cancel_with_ability_key", v.to_string()));
    }
    if let Some(v) = config.mouse_sensitivity {
        out.push(("mouse_sensitivity", format_float_clean(v)));
    }
    if let Some(v) = config.mouse_sensitivity_y_scale {
        out.push(("mouse_sensitivity_y_scale", format_float_clean(v)));
    }
    if let Some(v) = config.mouse_zoom_sensitivity_ratio {
        out.push(("mouse_zoom_sensitivity_ratio", format_float_clean(v)));
    }
    out
}

/// Derive `per_user` convars written identically to `local/cfg/user_convars_0_slot0.vcfg`
/// and Steam Cloud `remote/user_convars.vcfg`.
pub fn resolve_gameplay_user_convars(config: &DeadlockGameplayConfig) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(v) = config.mouse_sensitivity {
        out.insert("sensitivity".to_string(), format_float_clean(v));
    }
    if let Some(v) = config.mouse_sensitivity_y_scale {
        out.insert("sensitivity_y_scale".to_string(), format_float_clean(v));
    }
    if let Some(v) = config.mouse_zoom_sensitivity_ratio {
        out.insert("zoom_sensitivity_ratio".to_string(), format_float_clean(v));
    }
    if let Some(v) = config.invert_y {
        out.insert("citadel_camera_pitch_inverted".to_string(), v.to_string());
    }
    if let Some(v) = config.camera_fov {
        out.insert("citadel_camera_hero_fov".to_string(), v.to_string());
    }
    if let Some(v) = config.reduce_camera_shake {
        out.insert("citadel_reduce_camera_shake".to_string(), v.to_string());
    }
    if let Some(v) = config.light_sensitivity_mode {
        out.insert("r_light_sensitivity_mode".to_string(), v.to_string());
    }
    if let Some(v) = config.zoom_is_toggle {
        out.insert("cl_citadel_zoom_is_toggle".to_string(), v.to_string());
    }
    if let Some(v) = config.crouch_is_toggle {
        out.insert("option_duck_method".to_string(), v.to_string());
    }
    if let Some(v) = config.auto_fire {
        out.insert("cl_citadel_auto_fire".to_string(), v.to_string());
    }
    if let Some(v) = config.auto_mantle_forward {
        out.insert("cl_citadel_auto_mantle_forward".to_string(), v.to_string());
    }
    if let Some(v) = config.auto_mantle_backward {
        out.insert("cl_citadel_auto_mantle_backward".to_string(), v.to_string());
    }
    if let Some(v) = config.auto_mantle_in_air {
        out.insert("cl_citadel_auto_mantle_in_air".to_string(), v.to_string());
    }
    if let Some(ms) = config.alt_cast_hold_ms {
        out.insert(
            "cl_citadel_ability_alt_cast_hold_time".to_string(),
            format_ms_seconds(ms),
        );
    }
    if let Some(ms) = config.alt_cast_double_tap_ms {
        out.insert(
            "cl_citadel_ability_alt_cast_instant_cast_double_tap_timeout".to_string(),
            format_ms_seconds(ms),
        );
    }
    if let Some(v) = config.hero_name_mode {
        out.insert(
            "citadel_unit_status_hero_name_mode".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.show_ally_health_value {
        out.insert(
            "citadel_unit_status_show_ally_health_value".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.speedometer_enabled {
        out.insert("speedometer_ui_enable".to_string(), v.to_string());
    }
    if let Some(v) = config.clamp_hud_ultrawide {
        out.insert("citadel_21x9_clamp_hud".to_string(), v.to_string());
    }
    if let Some(v) = config.streaming_mode {
        out.insert("citadel_streaming_mode_enabled".to_string(), v.to_string());
    }
    if let Some(v) = config.console_enabled {
        out.insert("con_enable".to_string(), v.to_string());
    }
    out
}

/// Derive `machine_convars.vcfg` archive convars owned by Gameplay.
pub fn resolve_gameplay_archive_convars(
    config: &DeadlockGameplayConfig,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(v) = config.damage_text_mode {
        out.insert(
            "citadel_damage_text_cumulative_mode".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.show_health_value {
        out.insert(
            "citadel_unit_status_show_health_value".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.show_unit_distance {
        out.insert(
            "citadel_hud_unit_indicators_v2_show_distance".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.quickbuy_enabled {
        out.insert("citadel_quickbuy_enable".to_string(), v.to_string());
    }
    if let Some(v) = config.quickbuy_auto_buy {
        out.insert(
            "citadel_quickbuy_auto_buy_default".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.auto_queue_build {
        out.insert("citadel_auto_queue_build".to_string(), v.to_string());
    }
    if let Some(v) = config.shop_focus_search {
        out.insert("citadel_shop_open_focus_search".to_string(), v.to_string());
    }
    if let Some(v) = config.telemetry_fps_show {
        out.insert("cl_hud_telemetry_frametime_show".to_string(), v.to_string());
    }
    if let Some(v) = config.telemetry_ping_show {
        out.insert("cl_hud_telemetry_ping_show".to_string(), v.to_string());
    }
    if let Some(v) = config.telemetry_net_show {
        out.insert(
            "cl_hud_telemetry_net_misdelivery_show".to_string(),
            v.to_string(),
        );
    }
    if let Some(v) = config.telemetry_net_detailed {
        out.insert(
            "cl_hud_telemetry_net_detailed".to_string(),
            if v { "1" } else { "0" }.to_string(),
        );
    }
    if let Some(v) = config.mute_unfocused {
        out.insert("snd_mute_losefocus".to_string(), v.to_string());
    }
    out
}

// ---------------------------------------------------------------------------
// Steam userdata `user_convars` location & baseline backup state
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
    read_small_text_bounded(path, MAX_USER_CONVARS_BYTES).ok()
}

pub type ContainedFilePath = (PathBuf, PathBuf);

/// Locate Deadlock's `local/cfg/user_convars_0_slot0.vcfg` and Steam Cloud
/// `remote/user_convars.vcfg` for the active Steam account.
pub fn resolve_deadlock_user_convars_files(
    root: &Path,
    steam_roots: &[PathBuf],
) -> (Option<ContainedFilePath>, Option<ContainedFilePath>) {
    let local = resolve_deadlock_user_cfg_file(root, steam_roots, LOCAL_USER_CONVARS_FILE_NAME);
    let remote = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP).and_then(|account| {
        let candidate = account
            .steam_root
            .join("userdata")
            .join(&account.account_id)
            .join(DEADLOCK_APP)
            .join("remote")
            .join(REMOTE_USER_CONVARS_FILE_NAME);
        read_regular_file_if_safe(&account.steam_root, &candidate)
            .map(|_| (account.steam_root, candidate))
    });
    (local, remote)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedConvarRecord {
    key: String,
    before: Vec<String>,
    last_written: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserConvarsFileBaseline {
    path: String,
    backup_file: String,
    #[serde(default)]
    last_written_sha256: Option<String>,
    #[serde(default)]
    managed_keys: BTreeMap<String, ManagedConvarRecord>,
}

impl SavedOriginal for UserConvarsFileBaseline {
    fn path(&self) -> &str {
        &self.path
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserConvarsBaselinesState {
    #[serde(default)]
    local: SavedOriginals<UserConvarsFileBaseline>,
    #[serde(default)]
    remote: SavedOriginals<UserConvarsFileBaseline>,
}

fn load_user_convars_baselines(dir: &Path) -> Result<UserConvarsBaselinesState, ProfileError> {
    let path = dir.join(USER_CONVARS_STATE_FILE);
    if !path.exists() {
        return Ok(UserConvarsBaselinesState::default());
    }
    validate_file_within(dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_USER_CONVARS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid user_convars baseline ledger: {err}")))
}

fn save_user_convars_baselines(
    dir: &Path,
    state: &UserConvarsBaselinesState,
) -> Result<(), ProfileError> {
    let path = dir.join(USER_CONVARS_STATE_FILE);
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

fn apply_single_user_convars_file(
    baselines_dir: &Path,
    file_name: &str,
    originals: &mut SavedOriginals<UserConvarsFileBaseline>,
    location: Option<&(PathBuf, PathBuf)>,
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
    let current = read_small_text_bounded(path, MAX_USER_CONVARS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let parsed = scan_kv(&current)?;
    let root_key = parsed.single_root_key()?;
    if !root_key.eq_ignore_ascii_case("config") || parsed.path(&["config", "convars"]).is_none() {
        return Err(ProfileError::Io(format!(
            "{} does not have a config/convars block.",
            path.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "user_convars.vcfg".to_string())
        )));
    }
    let block_refs = ["config", "convars"];
    let current_sha = sha256_hex(current.as_bytes());

    // Once the file holds edits from outside execs, only a per-key restore is safe.
    let untouched = slot
        .as_ref()
        .is_none_or(|b| b.last_written_sha256.as_deref() == Some(current_sha.as_str()));

    // Fast byte-exact restore when clearing all managed keys and file is unchanged.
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

    // Snapshot pristine `.orig` before our first write.
    if slot.is_none() && !wanted.is_empty() {
        create_dir_all_within(baselines_dir, baselines_dir)
            .or_else(|_| fs::create_dir_all(baselines_dir))
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let backup_file = backup_file_name(file_name, &path_str);
        let backup_path = baselines_dir.join(&backup_file);
        write_atomic_within(baselines_dir, &backup_path, current.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        slot = Some(UserConvarsFileBaseline {
            path: path_str,
            backup_file,
            last_written_sha256: None,
            managed_keys: BTreeMap::new(),
        });
    }

    let Some(baseline) = slot.as_mut() else {
        return Ok(true);
    };

    let mut resolved_wanted: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in wanted {
        let actual_key = resolve_versioned_key(&current, &block_refs, k)?;
        resolved_wanted.insert(actual_key, v.clone());
    }
    let resolved_lower: BTreeMap<String, (String, String)> = resolved_wanted
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), (k.clone(), v.clone())))
        .collect();

    let mut sets: Vec<(String, String)> = Vec::new();
    let mut removes: Vec<String> = Vec::new();

    // Release previously managed keys no longer requested.
    let prev_keys: Vec<String> = baseline.managed_keys.keys().cloned().collect();
    for lower_k in prev_keys {
        if resolved_lower.contains_key(&lower_k) {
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

    for (lower_k, (key, val)) in &resolved_lower {
        let entry = baseline
            .managed_keys
            .entry(lower_k.clone())
            .or_insert_with(|| ManagedConvarRecord {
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

/// Apply or revert the profile's `per_user` gameplay convars identically to
/// `local/cfg/user_convars_0_slot0.vcfg` and Steam Cloud `remote/user_convars.vcfg`.
pub(super) fn apply_user_convars(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    wanted: &BTreeMap<String, String>,
) -> Result<(bool, bool), ProfileError> {
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let mut state = load_user_convars_baselines(&baselines_dir)?;
    let (local_loc, remote_loc) = resolve_deadlock_user_convars_files(root, steam_roots);

    let local_ok = apply_single_user_convars_file(
        &baselines_dir,
        LOCAL_USER_CONVARS_FILE_NAME,
        &mut state.local,
        local_loc.as_ref(),
        wanted,
    )?;
    // The Cloud copy can still fail; the local file must stay restorable.
    save_user_convars_baselines(&baselines_dir, &state)?;
    let remote_ok = apply_single_user_convars_file(
        &baselines_dir,
        REMOTE_USER_CONVARS_FILE_NAME,
        &mut state.remote,
        remote_loc.as_ref(),
        wanted,
    )?;

    save_user_convars_baselines(&baselines_dir, &state)?;
    Ok((local_ok, remote_ok))
}

/// The user convars with other values than execs wrote. Deadlock keeps the Cloud copy the same as
/// the local one, so that copy only counts alone.
pub(super) fn changed_user_convars(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
) -> Option<ChangedFile> {
    let state = load_user_convars_baselines(&deadlock_user_baselines_dir(data_dir)).ok()?;
    let ((base, path), mut originals) = match resolve_deadlock_user_convars_files(root, steam_roots)
    {
        (Some(local), _) => (local, state.local),
        (None, remote) => (remote?, state.remote),
    };
    let record = originals.take(&path.to_string_lossy())?;
    let text = read_regular_file_if_safe(&base, &path)?;
    let live = scan_kv(&text).ok()?.values_of(&["config", "convars"]);
    let written = record.managed_keys.values();
    Some(ChangedFile::new(
        LOCAL_USER_CONVARS_FILE_NAME,
        &path,
        written.filter_map(|r| Some((r.key.as_str(), r.last_written.as_deref()?))),
        |key| live.get(key)?.first().cloned(),
    ))
}

// ---------------------------------------------------------------------------
// Live inspection (read-only)
// ---------------------------------------------------------------------------

fn read_convars_map(loc: Option<&(PathBuf, PathBuf)>) -> BTreeMap<String, String> {
    let Some((base, path)) = loc else {
        return BTreeMap::new();
    };
    let Some(text) = read_regular_file_if_safe(base, path) else {
        return BTreeMap::new();
    };
    let Ok(span) = scan_kv(&text) else {
        return BTreeMap::new();
    };
    let raw = span.values_of(&["config", "convars"]);
    let mut map = BTreeMap::new();
    for (k, vals) in raw {
        if let Some(first) = vals.first() {
            map.insert(k.clone(), first.clone());
            // Also index the unversioned base name (`foo$3` -> `foo`) so versioned
            // convars are read seamlessly without overriding an exact unversioned key.
            if let Some((base_name, _)) = k.split_once('$') {
                map.entry(base_name.to_string())
                    .or_insert_with(|| first.clone());
            }
        }
    }
    map
}

fn parse_bool(raw: Option<&String>) -> Option<bool> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "true" | "1" => Some(true),
        "false" | "0" => Some(false),
        _ => None,
    }
}

fn parse_f32_clamped(raw: Option<&String>, min: f32, max: f32) -> Option<f32> {
    let val = raw?.trim().parse::<f32>().ok()?;
    if val.is_finite() {
        Some(round_4(val.clamp(min, max)))
    } else {
        None
    }
}

fn parse_u8_clamped(raw: Option<&String>, min: u8, max: u8) -> Option<u8> {
    let val = raw?.trim().parse::<f32>().ok()?;
    if val.is_finite() {
        Some(val.round().clamp(f32::from(min), f32::from(max)) as u8)
    } else {
        None
    }
}

fn parse_seconds_to_ms(raw: Option<&String>, min: u16, max: u16) -> Option<u16> {
    let secs = raw?.trim().parse::<f32>().ok()?;
    if secs.is_finite() {
        let ms = (secs * 1000.0).round();
        Some(ms.clamp(f32::from(min), f32::from(max)) as u16)
    } else {
        None
    }
}

/// Parse a `config { convars { ... } }` VCFG document into a lowercased map.
pub(crate) fn parse_convars_vcfg_text(text: &str) -> BTreeMap<String, String> {
    let Ok(span) = scan_kv(text) else {
        return BTreeMap::new();
    };
    let Some(block) = span.path(&["config", "convars"]) else {
        return BTreeMap::new();
    };
    let mut map = BTreeMap::new();
    for child in block.children.as_deref().unwrap_or(&[]) {
        if !child.is_block() {
            if let Some(val) = &child.value {
                map.insert(child.key.to_ascii_lowercase(), val.clone());
            }
        }
    }
    map
}

/// Extract a `DeadlockGameplayConfig` from lowercased `citadel_hero_settings.lst`
/// base entries, `user_convars*.vcfg` entries, and `machine_convars.vcfg` entries.
pub(crate) fn parse_gameplay_from_maps(
    hero_vals: &BTreeMap<String, String>,
    user_vals: &BTreeMap<String, String>,
    machine_vals: &BTreeMap<String, String>,
) -> DeadlockGameplayConfig {
    DeadlockGameplayConfig {
        mouse_sensitivity: parse_f32_clamped(
            hero_vals
                .get("mouse_sensitivity")
                .or_else(|| user_vals.get("sensitivity")),
            MIN_SENSITIVITY,
            MAX_SENSITIVITY,
        ),
        mouse_sensitivity_y_scale: parse_f32_clamped(
            hero_vals
                .get("mouse_sensitivity_y_scale")
                .or_else(|| user_vals.get("sensitivity_y_scale")),
            MIN_SENSITIVITY_RATIO,
            MAX_SENSITIVITY_RATIO,
        ),
        mouse_zoom_sensitivity_ratio: parse_f32_clamped(
            hero_vals
                .get("mouse_zoom_sensitivity_ratio")
                .or_else(|| user_vals.get("zoom_sensitivity_ratio")),
            MIN_SENSITIVITY_RATIO,
            MAX_SENSITIVITY_RATIO,
        ),
        invert_y: parse_bool(user_vals.get("citadel_camera_pitch_inverted")),
        camera_fov: parse_u8_clamped(
            user_vals.get("citadel_camera_hero_fov"),
            MIN_CAMERA_FOV,
            MAX_CAMERA_FOV,
        ),
        reduce_camera_shake: parse_bool(user_vals.get("citadel_reduce_camera_shake")),
        light_sensitivity_mode: parse_bool(user_vals.get("r_light_sensitivity_mode")),
        zoom_is_toggle: parse_bool(user_vals.get("cl_citadel_zoom_is_toggle")),
        crouch_is_toggle: parse_bool(user_vals.get("option_duck_method")),
        cancel_with_ability_key: parse_bool(hero_vals.get("cancel_with_ability_key")),
        auto_fire: parse_bool(user_vals.get("cl_citadel_auto_fire")),
        auto_mantle_forward: parse_bool(user_vals.get("cl_citadel_auto_mantle_forward")),
        auto_mantle_backward: parse_bool(user_vals.get("cl_citadel_auto_mantle_backward")),
        auto_mantle_in_air: parse_bool(user_vals.get("cl_citadel_auto_mantle_in_air")),
        alt_cast_hold_ms: parse_seconds_to_ms(
            user_vals.get("cl_citadel_ability_alt_cast_hold_time"),
            MIN_ALT_CAST_MS,
            MAX_ALT_CAST_MS,
        ),
        alt_cast_double_tap_ms: parse_seconds_to_ms(
            user_vals.get("cl_citadel_ability_alt_cast_instant_cast_double_tap_timeout"),
            MIN_ALT_CAST_MS,
            MAX_ALT_CAST_MS,
        ),
        damage_text_mode: parse_u8_clamped(
            machine_vals
                .get("citadel_damage_text_cumulative_mode")
                .or_else(|| user_vals.get("citadel_damage_text_cumulative_mode")),
            0,
            2,
        ),
        hero_name_mode: parse_u8_clamped(user_vals.get("citadel_unit_status_hero_name_mode"), 0, 2),
        show_health_value: parse_bool(
            machine_vals
                .get("citadel_unit_status_show_health_value")
                .or_else(|| user_vals.get("citadel_unit_status_show_health_value")),
        ),
        show_ally_health_value: parse_bool(
            user_vals.get("citadel_unit_status_show_ally_health_value"),
        ),
        show_unit_distance: parse_bool(
            machine_vals
                .get("citadel_hud_unit_indicators_v2_show_distance")
                .or_else(|| user_vals.get("citadel_hud_unit_indicators_v2_show_distance")),
        ),
        speedometer_enabled: parse_bool(user_vals.get("speedometer_ui_enable")),
        quickbuy_enabled: parse_bool(
            machine_vals
                .get("citadel_quickbuy_enable")
                .or_else(|| user_vals.get("citadel_quickbuy_enable")),
        ),
        quickbuy_auto_buy: parse_bool(
            machine_vals
                .get("citadel_quickbuy_auto_buy_default")
                .or_else(|| user_vals.get("citadel_quickbuy_auto_buy_default")),
        ),
        auto_queue_build: parse_bool(
            machine_vals
                .get("citadel_auto_queue_build")
                .or_else(|| user_vals.get("citadel_auto_queue_build")),
        ),
        shop_focus_search: parse_bool(
            machine_vals
                .get("citadel_shop_open_focus_search")
                .or_else(|| user_vals.get("citadel_shop_open_focus_search")),
        ),
        telemetry_fps_show: parse_u8_clamped(
            machine_vals
                .get("cl_hud_telemetry_frametime_show")
                .or_else(|| user_vals.get("cl_hud_telemetry_frametime_show")),
            0,
            2,
        ),
        telemetry_ping_show: parse_u8_clamped(
            machine_vals
                .get("cl_hud_telemetry_ping_show")
                .or_else(|| user_vals.get("cl_hud_telemetry_ping_show")),
            0,
            2,
        ),
        telemetry_net_show: parse_u8_clamped(
            machine_vals
                .get("cl_hud_telemetry_net_misdelivery_show")
                .or_else(|| user_vals.get("cl_hud_telemetry_net_misdelivery_show")),
            0,
            2,
        ),
        telemetry_net_detailed: parse_bool(
            machine_vals
                .get("cl_hud_telemetry_net_detailed")
                .or_else(|| user_vals.get("cl_hud_telemetry_net_detailed")),
        ),
        clamp_hud_ultrawide: parse_bool(user_vals.get("citadel_21x9_clamp_hud")),
        streaming_mode: parse_bool(user_vals.get("citadel_streaming_mode_enabled")),
        mute_unfocused: parse_bool(
            machine_vals
                .get("snd_mute_losefocus")
                .or_else(|| user_vals.get("snd_mute_losefocus")),
        ),
        console_enabled: parse_bool(user_vals.get("con_enable")),
    }
}

/// Inspect live Deadlock gameplay files and read current values (read-only).
pub fn inspect_gameplay_status(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockGameplayConfig,
) -> DeadlockGameplayStatus {
    let (local_uc, remote_uc) = resolve_deadlock_user_convars_files(root, steam_roots);
    let machine_loc = resolve_deadlock_user_cfg_file(root, steam_roots, "machine_convars.vcfg");
    let hero_settings_found = resolve_deadlock_hero_settings_file(steam_roots).is_some();

    let hero_vals = read_hero_settings_base_values(steam_roots).unwrap_or_default();
    let user_vals = if local_uc.is_some() {
        read_convars_map(local_uc.as_ref())
    } else {
        read_convars_map(remote_uc.as_ref())
    };
    let machine_vals = read_convars_map(machine_loc.as_ref());

    let live = parse_gameplay_from_maps(&hero_vals, &user_vals, &machine_vals);

    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let uc_state = load_user_convars_baselines(&baselines_dir).unwrap_or_default();
    let has_baseline_backup = !uc_state.local.is_empty() || !uc_state.remote.is_empty();

    DeadlockGameplayStatus {
        user_convars_found: local_uc.is_some(),
        remote_user_convars_found: remote_uc.is_some(),
        hero_settings_found,
        machine_convars_found: machine_loc.is_some(),
        has_baseline_backup,
        managed_count: config.managed_count(),
        live,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    const SAMPLE_LOCAL_USER_CONVARS: &str = "\"config\"\r\n{\r\n\t\"convars\"\r\n\t{\r\n\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\r\n\t\t\"citadel_camera_pitch_inverted\"\t\t\"false\"\r\n\t\t\"citadel_reduce_camera_shake\"\t\t\"false\"\r\n\t\t\"cl_citadel_zoom_is_toggle\"\t\t\"false\"\r\n\t\t\"name\"\t\t\"player\"\r\n\t\t\"sensitivity\"\t\t\"1.25\"\r\n\t\t\"speedometer_ui_enable\"\t\t\"false\"\r\n\t}\r\n}\r\n";

    const SAMPLE_REMOTE_USER_CONVARS: &str = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\n\t\t\"citadel_camera_pitch_inverted\"\t\t\"false\"\n\t\t\"citadel_reduce_camera_shake\"\t\t\"false\"\n\t\t\"cl_citadel_zoom_is_toggle\"\t\t\"false\"\n\t\t\"name\"\t\t\"player\"\n\t\t\"sensitivity\"\t\t\"1.25\"\n\t\t\"speedometer_ui_enable\"\t\t\"false\"\n\t}\n}\n";

    const SAMPLE_MACHINE_CONVARS: &str = "\"config\"\n{\n\t\"convars\"\n\t{\n\t\t\"citadel_auto_queue_build$1\"\t\t\"false\"\n\t\t\"citadel_damage_text_cumulative_mode\"\t\t\"1\"\n\t\t\"citadel_quickbuy_auto_buy_default$3\"\t\t\"true\"\n\t\t\"citadel_quickbuy_enable\"\t\t\"true\"\n\t\t\"cl_hud_telemetry_frametime_show\"\t\t\"2\"\n\t\t\"cl_hud_telemetry_net_detailed\"\t\t\"0\"\n\t\t\"snd_mute_losefocus\"\t\t\"true\"\n\t}\n}\n";

    const SAMPLE_HERO_SETTINGS: &str = "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tcancel_with_ability_key = \"true\"\n\t\tmouse_sensitivity = \"1.6\"\n\t\tmouse_sensitivity_y_scale = \"1\"\n\t\tmouse_zoom_sensitivity_ratio = \"0.85\"\n\t}\n\theroes = \n\t{\n\t}\n}\n";

    fn setup_steam_userdata(tmp: &TempDir) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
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
        fs::write(
            vdf_dir.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();
        fs::create_dir_all(game_root.join("game").join("citadel").join("cfg")).unwrap();

        let local_uc = local_cfg.join(LOCAL_USER_CONVARS_FILE_NAME);
        let remote_uc = remote_dir.join(REMOTE_USER_CONVARS_FILE_NAME);
        let machine_cfg = local_cfg.join("machine_convars.vcfg");
        let hero_cfg = remote_cfg.join("citadel_hero_settings.lst");
        fs::write(&local_uc, SAMPLE_LOCAL_USER_CONVARS).unwrap();
        fs::write(&remote_uc, SAMPLE_REMOTE_USER_CONVARS).unwrap();
        fs::write(&machine_cfg, SAMPLE_MACHINE_CONVARS).unwrap();
        fs::write(&hero_cfg, SAMPLE_HERO_SETTINGS).unwrap();

        (data_dir, game_root, steam_root, local_uc, remote_uc)
    }

    fn apply_gameplay_user_convars(
        data_dir: &Path,
        root: &Path,
        steam_roots: &[PathBuf],
        config: &DeadlockGameplayConfig,
    ) -> Result<(bool, bool), ProfileError> {
        let wanted = resolve_gameplay_user_convars(config);
        apply_user_convars(data_dir, root, steam_roots, &wanted)
    }

    #[test]
    fn validation_rejects_out_of_range_values() {
        let mut cfg = DeadlockGameplayConfig {
            mouse_sensitivity: Some(0.01),
            ..Default::default()
        };
        assert!(validate_and_normalize_gameplay_config(&cfg).is_err());

        cfg = DeadlockGameplayConfig {
            camera_fov: Some(91),
            ..Default::default()
        };
        assert!(validate_and_normalize_gameplay_config(&cfg).is_err());

        cfg = DeadlockGameplayConfig {
            alt_cast_hold_ms: Some(25),
            ..Default::default()
        };
        assert!(validate_and_normalize_gameplay_config(&cfg).is_err());

        cfg = DeadlockGameplayConfig {
            damage_text_mode: Some(3),
            ..Default::default()
        };
        assert!(validate_and_normalize_gameplay_config(&cfg).is_err());
    }

    #[test]
    fn validation_rounds_and_formats_targets_cleanly() {
        let cfg = validate_and_normalize_gameplay_config(&DeadlockGameplayConfig {
            mouse_sensitivity: Some(1.37504),
            mouse_zoom_sensitivity_ratio: Some(0.8),
            camera_fov: Some(78),
            alt_cast_hold_ms: Some(150),
            alt_cast_double_tap_ms: Some(250),
            telemetry_net_detailed: Some(true),
            cancel_with_ability_key: Some(true),
            ..Default::default()
        })
        .unwrap();

        assert_eq!(cfg.mouse_sensitivity, Some(1.375));
        assert_eq!(cfg.managed_count(), 7);

        let hero = resolve_gameplay_hero_settings_entries(&cfg);
        assert!(hero.contains(&("mouse_sensitivity", "1.375".to_string())));
        assert!(hero.contains(&("mouse_zoom_sensitivity_ratio", "0.8".to_string())));
        assert!(hero.contains(&("cancel_with_ability_key", "true".to_string())));

        let uc = resolve_gameplay_user_convars(&cfg);
        assert_eq!(uc.get("sensitivity").map(String::as_str), Some("1.375"));
        assert_eq!(
            uc.get("citadel_camera_hero_fov").map(String::as_str),
            Some("78")
        );
        assert_eq!(
            uc.get("cl_citadel_ability_alt_cast_hold_time")
                .map(String::as_str),
            Some("0.15")
        );
        assert_eq!(
            uc.get("cl_citadel_ability_alt_cast_instant_cast_double_tap_timeout")
                .map(String::as_str),
            Some("0.25")
        );

        let arch = resolve_gameplay_archive_convars(&cfg);
        assert_eq!(
            arch.get("cl_hud_telemetry_net_detailed")
                .map(String::as_str),
            Some("1")
        );
    }

    #[test]
    fn patches_both_local_and_remote_user_convars_and_reverts_byte_exact() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, local_uc, remote_uc) = setup_steam_userdata(&tmp);

        let cfg = DeadlockGameplayConfig {
            camera_fov: Some(80),
            reduce_camera_shake: Some(true),
            speedometer_enabled: Some(true),
            console_enabled: Some(true),
            ..Default::default()
        };

        let (local_ok, remote_ok) = apply_gameplay_user_convars(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &cfg,
        )
        .unwrap();
        assert!(local_ok);
        assert!(remote_ok);

        let local_after = fs::read_to_string(&local_uc).unwrap();
        let remote_after = fs::read_to_string(&remote_uc).unwrap();
        assert!(local_after.contains("\r\n"), "local CRLF preserved");
        assert!(!remote_after.contains("\r\n"), "remote LF preserved");
        for text in [&local_after, &remote_after] {
            assert!(text.contains("\"citadel_camera_hero_fov\"\t\t\"80\""));
            assert!(text.contains("\"citadel_reduce_camera_shake\"\t\t\"true\""));
            assert!(text.contains("\"speedometer_ui_enable\"\t\t\"true\""));
            assert!(text.contains("\"con_enable\"\t\t\"true\""));
            assert!(text.contains("\"name\"\t\t\"player\""));
        }

        // Revert to Stock (empty config) restores byte-exact originals.
        apply_gameplay_user_convars(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &DeadlockGameplayConfig::default(),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(&local_uc).unwrap(),
            SAMPLE_LOCAL_USER_CONVARS
        );
        assert_eq!(
            fs::read_to_string(&remote_uc).unwrap(),
            SAMPLE_REMOTE_USER_CONVARS
        );
    }

    #[test]
    fn surgical_restore_preserves_newer_in_game_edits() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, local_uc, remote_uc) = setup_steam_userdata(&tmp);

        let cfg = DeadlockGameplayConfig {
            camera_fov: Some(82),
            speedometer_enabled: Some(true),
            ..Default::default()
        };
        apply_gameplay_user_convars(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &cfg,
        )
        .unwrap();

        // Simulate Deadlock editing `citadel_camera_hero_fov` and `name` in-game.
        let edited = fs::read_to_string(&local_uc)
            .unwrap()
            .replace("\"82\"", "\"76\"")
            .replace("\"player\"", "\"newname\"");
        fs::write(&local_uc, &edited).unwrap();
        let edited_remote = fs::read_to_string(&remote_uc)
            .unwrap()
            .replace("\"82\"", "\"76\"")
            .replace("\"player\"", "\"newname\"");
        fs::write(&remote_uc, &edited_remote).unwrap();

        apply_gameplay_user_convars(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &DeadlockGameplayConfig::default(),
        )
        .unwrap();

        let restored = fs::read_to_string(&local_uc).unwrap();
        assert!(
            restored.contains("\"citadel_camera_hero_fov\"\t\t\"76\""),
            "newer in-game FOV edit preserved"
        );
        assert!(
            restored.contains("\"name\"\t\t\"newname\""),
            "newer in-game name preserved"
        );
        assert!(
            restored.contains("\"speedometer_ui_enable\"\t\t\"false\""),
            "untouched execs-managed key restored"
        );
    }

    #[test]
    fn inspect_reads_live_values_across_all_three_files_including_versioned_keys() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, _, _) = setup_steam_userdata(&tmp);

        let status = inspect_gameplay_status(
            &data_dir,
            &game_root,
            std::slice::from_ref(&steam_root),
            &DeadlockGameplayConfig::default(),
        );
        assert!(status.user_convars_found);
        assert!(status.remote_user_convars_found);
        assert!(status.hero_settings_found);
        assert!(status.machine_convars_found);
        assert_eq!(status.live.mouse_sensitivity, Some(1.6));
        assert_eq!(status.live.mouse_zoom_sensitivity_ratio, Some(0.85));
        assert_eq!(status.live.cancel_with_ability_key, Some(true));
        assert_eq!(status.live.camera_fov, Some(90));
        assert_eq!(status.live.damage_text_mode, Some(1));
        assert_eq!(status.live.quickbuy_auto_buy, Some(true));
        assert_eq!(status.live.auto_queue_build, Some(false));
        assert_eq!(status.live.telemetry_fps_show, Some(2));
        assert_eq!(status.live.telemetry_net_detailed, Some(false));
    }
    #[test]
    fn stock_keeps_in_game_changes_made_before_a_later_apply() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, local_uc, remote_uc) = setup_steam_userdata(&tmp);
        let steam_roots = [steam_root];
        let apply = |camera_fov| {
            let cfg = DeadlockGameplayConfig {
                camera_fov,
                ..Default::default()
            };
            apply_gameplay_user_convars(&data_dir, &game_root, &steam_roots, &cfg).unwrap();
        };

        apply(Some(82));
        for path in [&local_uc, &remote_uc] {
            let edited = fs::read_to_string(path)
                .unwrap()
                .replace("\"1.25\"", "\"2.1\"");
            fs::write(path, edited).unwrap();
        }
        apply(Some(80));
        apply(Some(78));
        apply(None);

        for (path, original) in [
            (&local_uc, SAMPLE_LOCAL_USER_CONVARS),
            (&remote_uc, SAMPLE_REMOTE_USER_CONVARS),
        ] {
            assert_eq!(
                fs::read_to_string(path).unwrap(),
                original.replace("\"1.25\"", "\"2.1\"")
            );
        }
    }

    #[test]
    fn stock_restores_the_local_file_after_a_failed_cloud_write() {
        let tmp = TempDir::new().unwrap();
        let (data_dir, game_root, steam_root, local, remote) = setup_steam_userdata(&tmp);
        let steam_roots = [steam_root];
        let config = DeadlockGameplayConfig {
            camera_fov: Some(82),
            ..Default::default()
        };
        let apply = |cfg: &DeadlockGameplayConfig| {
            apply_gameplay_user_convars(&data_dir, &game_root, &steam_roots, cfg)
        };

        fs::write(&remote, "\"config\"\n{\n").unwrap();
        apply(&config).unwrap_err();
        assert_ne!(
            fs::read_to_string(&local).unwrap(),
            SAMPLE_LOCAL_USER_CONVARS
        );

        fs::write(&remote, SAMPLE_REMOTE_USER_CONVARS).unwrap();
        apply(&config).unwrap();
        apply(&DeadlockGameplayConfig::default()).unwrap();
        assert_eq!(
            fs::read_to_string(&local).unwrap(),
            SAMPLE_LOCAL_USER_CONVARS
        );
        assert_eq!(
            fs::read_to_string(&remote).unwrap(),
            SAMPLE_REMOTE_USER_CONVARS
        );
    }

    #[test]
    fn each_account_goes_back_to_its_own_original() {
        let (one, two) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        let (data_dir, game_root, root_one, local_one, remote_one) = setup_steam_userdata(&one);
        let (_, _, root_two, local_two, remote_two) = setup_steam_userdata(&two);
        let files = [
            (&local_one, SAMPLE_LOCAL_USER_CONVARS.to_string()),
            (&remote_one, SAMPLE_REMOTE_USER_CONVARS.to_string()),
            (
                &local_two,
                SAMPLE_LOCAL_USER_CONVARS.replace("\"1.25\"", "\"2.1\""),
            ),
            (
                &remote_two,
                SAMPLE_REMOTE_USER_CONVARS.replace("\"1.25\"", "\"2.1\""),
            ),
        ];
        for (path, original) in &files {
            fs::write(path, original).unwrap();
        }
        let apply = |steam_root: &PathBuf, camera_fov| {
            let config = DeadlockGameplayConfig {
                camera_fov,
                ..Default::default()
            };
            let steam_roots = std::slice::from_ref(steam_root);
            apply_gameplay_user_convars(&data_dir, &game_root, steam_roots, &config).unwrap();
        };

        apply(&root_one, Some(104));
        apply(&root_two, Some(102));
        apply(&root_one, Some(100));
        apply(&root_one, None);
        apply(&root_two, None);

        for (path, original) in &files {
            assert_eq!(&fs::read_to_string(path).unwrap(), original);
        }
    }
}
