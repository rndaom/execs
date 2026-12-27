//! Deadlock performance configuration schema, preset resolution, safe in-place
//! patching for `video.txt` and `machine_convars.vcfg`, baseline backups, and
//! community config import inspection.

use std::collections::{BTreeMap, BTreeSet};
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
use super::gameinfo::parse_pgi_version;
use super::kv::{
    apply_edits, canonical_kv_value, quote_kv, remove_block_keys, resolve_versioned_key, scan_kv,
    set_block_values, KvSpan,
};
use super::live_cfg_dir;
use super::originals::{
    backup_file_name, is_same_value, ChangedFile, SavedOriginal, SavedOriginals,
};
use super::profiles::DeadlockArchiveVpkEntry;

pub(super) const VIDEO_FILE_NAME: &str = "video.txt";
pub(super) const ARCHIVE_FILE_NAME: &str = "machine_convars.vcfg";
const MAX_USER_CFG_BYTES: usize = 2 * 1024 * 1024;
const MAX_EXTRA_CONVARS: usize = 128;

/// Sections of `gameinfo.gi` verified by matchmaking (`UnverifiedPGI`).
/// Never modified by `execs`.
pub const PGI_CHECKED_SECTIONS: &[&str] = &[
    "Engine2",
    "MaterialSystem2",
    "NetworkSystem",
    "Particles",
    "RenderSystem",
    "SceneSystem",
    "WorldRenderer",
];

/// ConVars flagged `gameinfo_cannot_override` in Deadlock binaries.
pub const BLOCKED_GAMEINFO_CONVARS: &[&str] = &[
    "citadel_player_glow_disabled",
    "citadel_player_outline_enemies",
    "csm_max_shadow_dist_override",
    "lb_cull_offscreen_bounce_light_shadows",
    "lb_cull_onscreen_bounce_light_shadows",
    "lb_enable_baked_shadows",
    "lb_enable_dynamic_lights",
    "lb_enable_fog_mixed_shadows",
    "lb_enable_lights",
    "lb_enable_stationary_lights",
    "lb_enable_sunlight",
    "lb_max_visible_barn_lights_override",
    "lb_max_visible_envmaps_override",
    "lb_mixed_shadows",
    "lb_shadow_map_cull_empty_mixed",
    "lb_shadow_map_culling",
    "r_citadel_cloak_blur_amount",
    "r_citadel_depthoffield_enable",
    "r_citadel_distancefield_blur",
    "r_citadel_distancefield_down_sample",
    "r_citadel_distancefield_farfield_enable",
    "r_citadel_distancefield_max_distance",
    "r_citadel_distancefield_occlusion_length",
    "r_citadel_distancefield_ray_origin_bias_max",
    "r_citadel_distancefield_ray_origin_bias_min",
    "r_citadel_gpu_culling",
    "r_citadel_gpu_culling_shadows",
    "r_citadel_npr_outlines",
    "r_citadel_npr_outlines_max_dist",
    "r_citadel_selection_outline2_alpha",
    "r_directlighting",
    "r_drawparticles",
    "r_drawskybox",
    "r_enable_cubemap_fog",
    "r_enable_gradient_fog",
    "r_enable_volume_fog",
    "r_environment_map_roughness_range",
    "r_fallback_texture_lod_scale",
    "r_nearz",
    "r_particle_cables_cast_shadows",
    "r_particle_cables_render",
    "r_particle_cables_render_meshlets",
    "r_postprocess_enable",
    "r_rainparticledensity",
    "r_shadows",
    "r_texture_lod_scale",
    "sc_disable_spotlight_shadows",
    "sc_fade_distance_scale_override",
];

/// Verified 18 convar-backed `setting.*` keys applied from `video.txt`.
pub const ACTIVE_VIDEO_CONVAR_KEYS: &[&str] = &[
    "setting.r_citadel_ssao_quality",
    "setting.r_effects_bloom",
    "setting.r_post_bloom",
    "setting.r_citadel_upscaling",
    "setting.r_citadel_antialiasing",
    "setting.r_depth_of_field",
    "setting.r_arealights",
    "setting.mat_viewportscale",
    "setting.r_texture_stream_mip_bias",
    "setting.r_fullscreen_gamma",
    "setting.r_citadel_fog_quality",
    "setting.r_low_latency",
    "setting.r_light_sensitivity_mode",
    "setting.r_citadel_fsr_rcas_sharpness",
    "setting.r_citadel_fsr2_sharpness",
    "setting.r_citadel_dlss_settings_mode",
    "setting.r_dlss_preset",
    "setting.r_citadel_shadow_quality",
];

/// Hardware, display, and reset keys read directly by the engine or launcher.
/// Never overwritten by performance presets or removed as dead keys.
pub const PROTECTED_VIDEO_OTHER_KEYS: &[&str] = &[
    "version",
    "vendorid",
    "deviceid",
    "setting.defaultres",
    "setting.defaultresheight",
    "setting.fullscreen",
    "setting.coop_fullscreen",
    "setting.nowindowborder",
    "setting.fullscreen_min_on_focus_loss",
    "setting.monitor_index",
    "setting.high_dpi",
    "setting.refreshrate_numerator",
    "setting.refreshrate_denominator",
    "setting.mat_vsync",
    "setting.knowndevice",
    "setting.shaderquality",
    "setting.aspectratiomode",
    "setting.useadvanced",
    "setting.recommendedheight",
    "setting.resettodefaults",
    "setting.cpu_level",
    "setting.gpu_level",
    "setting.gpu_mem_level",
];

/// Known dead `setting.*` lines commonly pasted from community `video.txt` configs.
pub const KNOWN_DEAD_VIDEO_KEYS: &[&str] = &[
    "setting.mem_level",
    "setting.fps_max",
    "setting.r_citadel_motion_blur",
    "setting.r_reduce_flash",
    "setting.r_shadows",
    "setting.r_citadel_distancefield_shadows",
    "setting.csm_max_shadow_dist_override",
    "setting.csm_max_num_cascades_override",
    "setting.csm_viewmodel_shadows",
    "setting.lb_enable_shadow_casting",
    "setting.lb_dynamic_shadow_resolution",
    "setting.r_area_lights",
    "setting.r_citadel_ssao",
    "setting.r_citadel_distancefield_ao_quality",
    "setting.volume_fog_width",
    "setting.volume_fog_height",
    "setting.volume_fog_depth",
    "setting.lb_shadow_texture_width_override",
    "setting.lb_shadow_texture_height_override",
    "setting.r_displacement_mapping",
    "setting.r_dashboard_render_quality",
    "setting.r_particle_max_detail_level",
    "setting.r_particle_shadows",
    "setting.r_particle_cables_cast_shadows",
    "setting.r_particle_depth_feathering",
    "setting.r_citadel_half_res_noisy_effects",
    "setting.cl_particle_fallback_base",
    "setting.cl_particle_fallback_multiplier",
    "setting.r_distancefield_enable",
    "setting.r_citadel_outlines",
    "setting.r_citadel_distancefield_reflections",
    "setting.r_screen_space_shadows",
    "setting.r_render_portals",
    "setting.r_env_map_uses_height_map",
    "setting.r_citadel_mboit",
    "setting.lb_csm_override_staticgeo_cascades",
    "setting.lb_csm_override_staticgeo_cascades_value",
];

pub const HEALTH_BAR_TICKS_OFF: u32 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockPerfPreset {
    #[default]
    Stock,
    Competitive,
    CompetitivePlus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockParticlePruning {
    #[default]
    Off,
    Standard,
    ReducedTracers,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockPerfModsConfig {
    #[serde(default)]
    pub sound_update_cap: bool,
    #[serde(default)]
    pub particle_pruning: DeadlockParticlePruning,
    #[serde(default)]
    pub brighter_lighting: bool,
    #[serde(default)]
    pub low_detail_map: bool,
}

impl DeadlockPerfModsConfig {
    pub fn is_all_off(&self) -> bool {
        !self.sound_update_cap
            && self.particle_pruning == DeadlockParticlePruning::Off
            && !self.brighter_lighting
            && !self.low_detail_map
    }

    pub fn enabled_count(&self) -> usize {
        usize::from(self.sound_update_cap)
            + usize::from(self.particle_pruning != DeadlockParticlePruning::Off)
            + usize::from(self.brighter_lighting)
            + usize::from(self.low_detail_map)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockPerfOverrides {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_unchanged_entity_callbacks: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloth_simulation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_hud_layers: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_correction: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ragdoll_duration: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health_bar_tick_amount: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow_quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upscaling: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dlss_settings_mode: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dlss_preset: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fsr_rcas_sharpness: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fsr2_sharpness: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub antialiasing: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub render_scale: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub texture_mip_bias: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssao_quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fog_quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_bloom: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effects_bloom: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area_lights: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_of_field: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_sensitivity_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fullscreen_gamma: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_max: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low_latency: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vsync: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_rate: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockPerfConfig {
    #[serde(default)]
    pub preset: DeadlockPerfPreset,
    #[serde(default)]
    pub overrides: DeadlockPerfOverrides,
    #[serde(default, skip_serializing_if = "DeadlockPerfModsConfig::is_all_off")]
    pub mods: DeadlockPerfModsConfig,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra_convars: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockPerfStatus {
    pub video_file_found: bool,
    pub machine_convars_found: bool,
    pub dead_video_keys: Vec<String>,
    pub gameinfo_convar_count: usize,
    pub video_key_count: usize,
    pub archive_convar_count: usize,
    pub has_baseline_backup: bool,
    /// What `video.txt` and `machine_convars.vcfg` hold now, for settings the
    /// profile leaves to the game.
    #[serde(default)]
    pub live: DeadlockPerfOverrides,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockImportedSetting {
    pub setting_id: String,
    pub label: String,
    pub target_file: String,
    pub current_value: String,
    pub imported_value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockConfigImportReview {
    pub file_name: String,
    pub file_kind: String,
    pub matched_settings: Vec<DeadlockImportedSetting>,
    pub overrides_patch: DeadlockPerfOverrides,
    pub extra_convars: BTreeMap<String, String>,
    pub pgi_section_warnings: Vec<String>,
    pub blocked_convars: Vec<String>,
    pub ignored_keys: Vec<String>,
    pub skipped_hardware_keys: Vec<String>,
    pub skipped_line_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack_staging_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pack_vpks: Vec<DeadlockArchiveVpkEntry>,
}

#[derive(Debug, Clone, Default)]
pub struct ResolvedPerfTargets {
    pub video: BTreeMap<String, String>,
    pub archive: BTreeMap<String, String>,
    pub gameinfo_convars: Vec<(String, String)>,
}

pub fn deadlock_user_baselines_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("user-baselines")
}

pub fn is_pgi_checked_section(name: &str) -> bool {
    PGI_CHECKED_SECTIONS
        .iter()
        .any(|s| s.eq_ignore_ascii_case(name))
}

pub fn is_blocked_gameinfo_convar(name: &str) -> bool {
    BLOCKED_GAMEINFO_CONVARS
        .iter()
        .any(|c| c.eq_ignore_ascii_case(name))
}

pub fn is_dead_video_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    if KNOWN_DEAD_VIDEO_KEYS.contains(&lower.as_str()) {
        return true;
    }
    lower.starts_with("setting.")
        && !ACTIVE_VIDEO_CONVAR_KEYS.contains(&lower.as_str())
        && !PROTECTED_VIDEO_OTHER_KEYS.contains(&lower.as_str())
}

pub fn is_valid_convar_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub fn validate_gameinfo_convar_entry(name: &str, value: &str) -> Result<(), ProfileError> {
    if !is_valid_convar_name(name) {
        return Err(ProfileError::Io(format!("Invalid ConVar name '{name}'.")));
    }
    if is_blocked_gameinfo_convar(name) {
        return Err(ProfileError::Io(format!(
            "ConVar '{name}' is blocked by Deadlock (gameinfo_cannot_override) and cannot be set in gameinfo.gi."
        )));
    }
    let _ = quote_kv(value)?;
    Ok(())
}

fn format_aspect_ratio(value: f32) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    let s = format!("{rounded:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn format_percent_unit(pct: u8) -> String {
    if pct == 100 {
        return "1".to_string();
    }
    if pct == 0 {
        return "0".to_string();
    }
    let scale = f64::from(pct) / 100.0;
    let s = format!("{scale:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn format_render_scale(pct: u8) -> String {
    format_percent_unit(pct)
}

fn format_gamma(value: f32) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    format!("{rounded:.6}")
}

fn bool_str(value: bool) -> String {
    if value {
        "true".to_string()
    } else {
        "false".to_string()
    }
}

fn bool_num_str(value: bool) -> String {
    if value {
        "1".to_string()
    } else {
        "0".to_string()
    }
}

pub fn validate_perf_config(config: &DeadlockPerfConfig) -> Result<(), ProfileError> {
    let o = &config.overrides;
    if let Some(ratio) = o.aspect_ratio {
        if !ratio.is_finite() || (ratio != 0.0 && !(1.77..=2.65).contains(&ratio)) {
            return Err(ProfileError::Io(
                "Aspect ratio must be 0 (stock) or between 1.78 and 2.60.".into(),
            ));
        }
    }
    if let Some(d) = o.ragdoll_duration {
        if d > 10 {
            return Err(ProfileError::Io(
                "Hero ragdoll duration must be between 0 and 10 seconds.".into(),
            ));
        }
    }
    if let Some(amt) = o.health_bar_tick_amount {
        if amt != HEALTH_BAR_TICKS_OFF && !(50..=2000).contains(&amt) {
            return Err(ProfileError::Io(
                "Health bar tick spacing must be 50–2000 HP or Off (1000000).".into(),
            ));
        }
    }
    if let Some(v) = o.shadow_quality {
        if v > 3 {
            return Err(ProfileError::Io("Shadow quality must be 0–3.".into()));
        }
    }
    if let Some(v) = o.upscaling {
        if v > 5 {
            return Err(ProfileError::Io("Upscaling mode must be 0–5.".into()));
        }
    }
    if let Some(v) = o.dlss_settings_mode {
        if v > 4 {
            return Err(ProfileError::Io("DLSS quality mode must be 0–4.".into()));
        }
    }
    if let Some(v) = o.dlss_preset {
        if v > 15 {
            return Err(ProfileError::Io("DLSS preset must be 0–15.".into()));
        }
    }
    if let Some(v) = o.fsr_rcas_sharpness {
        if v > 100 {
            return Err(ProfileError::Io(
                "FSR sharpness must be between 0% and 100%.".into(),
            ));
        }
    }
    if let Some(v) = o.fsr2_sharpness {
        if v > 100 {
            return Err(ProfileError::Io(
                "FSR 2 sharpness must be between 0% and 100%.".into(),
            ));
        }
    }
    if let Some(gamma) = o.fullscreen_gamma {
        if !gamma.is_finite() || !(1.59..=2.61).contains(&gamma) {
            return Err(ProfileError::Io(
                "Fullscreen gamma must be between 1.6 and 2.6.".into(),
            ));
        }
    }
    if let Some(v) = o.antialiasing {
        if v > 1 {
            return Err(ProfileError::Io("Anti-aliasing mode must be 0–1.".into()));
        }
    }
    if let Some(v) = o.render_scale {
        if !(50..=100).contains(&v) {
            return Err(ProfileError::Io(
                "Render scale must be between 50% and 100%.".into(),
            ));
        }
    }
    if let Some(v) = o.texture_mip_bias {
        if v > 4 {
            return Err(ProfileError::Io(
                "Texture mip bias must be between 0 and 4.".into(),
            ));
        }
    }
    if let Some(v) = o.ssao_quality {
        if v > 4 {
            return Err(ProfileError::Io("SSAO quality must be 0–4.".into()));
        }
    }
    if let Some(v) = o.fog_quality {
        if v > 1 {
            return Err(ProfileError::Io("Fog quality must be 0–1.".into()));
        }
    }
    if let Some(v) = o.fps_max {
        if v != 0 && !(60..=1000).contains(&v) {
            return Err(ProfileError::Io(
                "FPS cap must be 0 (uncapped) or between 60 and 1000.".into(),
            ));
        }
    }
    if let Some(v) = o.low_latency {
        if v > 2 {
            return Err(ProfileError::Io("Low latency mode must be 0–2.".into()));
        }
    }
    if let Some(v) = o.network_rate {
        if !(98304..=1_000_000).contains(&v) {
            return Err(ProfileError::Io(
                "Network rate must be between 98304 and 1000000 bytes/s.".into(),
            ));
        }
    }
    if config.extra_convars.len() > MAX_EXTRA_CONVARS {
        return Err(ProfileError::Io(format!(
            "A profile supports at most {MAX_EXTRA_CONVARS} extra gameinfo ConVars."
        )));
    }
    let mut seen_extra = BTreeSet::new();
    for (k, v) in &config.extra_convars {
        validate_gameinfo_convar_entry(k, v)?;
        let lower = k.to_ascii_lowercase();
        if !seen_extra.insert(lower) {
            return Err(ProfileError::Io(format!(
                "Duplicate extra gameinfo ConVar '{k}' (names are case-insensitive)."
            )));
        }
    }
    Ok(())
}

/// Resolve the concrete file-level targets (`video.txt`, `machine_convars.vcfg`,
/// and `gameinfo.gi` `ConVars`) for a `DeadlockPerfConfig`.
pub fn resolve_perf_targets(
    config: &DeadlockPerfConfig,
) -> Result<ResolvedPerfTargets, ProfileError> {
    validate_perf_config(config)?;
    let mut video = BTreeMap::new();
    let mut archive = BTreeMap::new();
    let mut gi: BTreeMap<String, String> = BTreeMap::new();

    if matches!(
        config.preset,
        DeadlockPerfPreset::Competitive | DeadlockPerfPreset::CompetitivePlus
    ) {
        for (k, v) in [
            ("setting.r_citadel_shadow_quality", "1"),
            ("setting.r_citadel_upscaling", "0"),
            ("setting.r_citadel_antialiasing", "0"),
            ("setting.mat_viewportscale", "1"),
            ("setting.r_texture_stream_mip_bias", "0"),
            ("setting.r_citadel_ssao_quality", "0"),
            ("setting.r_citadel_fog_quality", "0"),
            ("setting.r_post_bloom", "false"),
            ("setting.r_effects_bloom", "false"),
            ("setting.r_arealights", "false"),
            ("setting.r_depth_of_field", "false"),
            ("setting.r_low_latency", "1"),
            ("setting.mat_vsync", "0"),
        ] {
            video.insert(k.to_string(), v.to_string());
        }
        archive.insert("fps_max".to_string(), "1000".to_string());
        archive.insert("rate".to_string(), "786432".to_string());
    }

    if config.preset == DeadlockPerfPreset::CompetitivePlus {
        gi.insert(
            "cl_generate_postdataupdatepreserved".to_string(),
            "false".to_string(),
        );
        gi.insert("cloth_update".to_string(), "false".to_string());
        gi.insert(
            "panorama_min_comp_layer_cache_cost".to_string(),
            "0".to_string(),
        );
    }

    // Apply validated extra imported convars before named overrides so explicit
    // UI controls always stay authoritative, normalizing names to lowercase so
    // named controls and KeyValues edits match case-insensitively.
    for (k, v) in &config.extra_convars {
        gi.insert(k.to_ascii_lowercase(), v.clone());
    }

    let o = &config.overrides;
    if let Some(ratio) = o.aspect_ratio {
        if ratio <= 0.0 || (ratio - (16.0 / 9.0)).abs() < 0.005 {
            gi.remove("r_aspectratio");
        } else {
            gi.insert("r_aspectratio".to_string(), format_aspect_ratio(ratio));
        }
    }
    if let Some(skip) = o.skip_unchanged_entity_callbacks {
        if skip {
            gi.insert(
                "cl_generate_postdataupdatepreserved".to_string(),
                "false".to_string(),
            );
        } else {
            gi.remove("cl_generate_postdataupdatepreserved");
        }
    }
    if let Some(cloth) = o.cloth_simulation {
        if !cloth {
            gi.insert("cloth_update".to_string(), "false".to_string());
        } else {
            gi.remove("cloth_update");
        }
    }
    if let Some(cache) = o.cache_hud_layers {
        if cache {
            gi.insert(
                "panorama_min_comp_layer_cache_cost".to_string(),
                "0".to_string(),
            );
        } else {
            gi.remove("panorama_min_comp_layer_cache_cost");
        }
    }
    if let Some(cc) = o.color_correction {
        if !cc {
            gi.insert("mat_colorcorrection".to_string(), "false".to_string());
        } else {
            gi.remove("mat_colorcorrection");
        }
    }
    if let Some(duration) = o.ragdoll_duration {
        if duration == 5 {
            gi.remove("citadel_death_ragdoll_duration");
        } else {
            gi.insert(
                "citadel_death_ragdoll_duration".to_string(),
                duration.to_string(),
            );
        }
    }
    if let Some(tick) = o.health_bar_tick_amount {
        if tick == 250 {
            gi.remove("citadel_unit_status_breakpoint_line_small_amt");
        } else {
            gi.insert(
                "citadel_unit_status_breakpoint_line_small_amt".to_string(),
                tick.to_string(),
            );
        }
    }

    if let Some(v) = o.shadow_quality {
        video.insert("setting.r_citadel_shadow_quality".into(), v.to_string());
    }
    if let Some(v) = o.upscaling {
        video.insert("setting.r_citadel_upscaling".into(), v.to_string());
    }
    if let Some(v) = o.dlss_settings_mode {
        video.insert("setting.r_citadel_dlss_settings_mode".into(), v.to_string());
    }
    if let Some(v) = o.dlss_preset {
        video.insert("setting.r_dlss_preset".into(), v.to_string());
    }
    if let Some(v) = o.fsr_rcas_sharpness {
        video.insert(
            "setting.r_citadel_fsr_rcas_sharpness".into(),
            format_percent_unit(v),
        );
    }
    if let Some(v) = o.fsr2_sharpness {
        video.insert(
            "setting.r_citadel_fsr2_sharpness".into(),
            format_percent_unit(v),
        );
    }
    if let Some(v) = o.antialiasing {
        video.insert("setting.r_citadel_antialiasing".into(), v.to_string());
    }
    if let Some(v) = o.render_scale {
        video.insert("setting.mat_viewportscale".into(), format_render_scale(v));
    }
    if let Some(v) = o.texture_mip_bias {
        video.insert("setting.r_texture_stream_mip_bias".into(), v.to_string());
    }
    if let Some(v) = o.ssao_quality {
        video.insert("setting.r_citadel_ssao_quality".into(), v.to_string());
    }
    if let Some(v) = o.fog_quality {
        video.insert("setting.r_citadel_fog_quality".into(), v.to_string());
    }
    if let Some(v) = o.post_bloom {
        video.insert("setting.r_post_bloom".into(), bool_str(v));
    }
    if let Some(v) = o.effects_bloom {
        video.insert("setting.r_effects_bloom".into(), bool_str(v));
    }
    if let Some(v) = o.area_lights {
        video.insert("setting.r_arealights".into(), bool_str(v));
    }
    if let Some(v) = o.depth_of_field {
        video.insert("setting.r_depth_of_field".into(), bool_str(v));
    }
    if let Some(v) = o.light_sensitivity_mode {
        video.insert("setting.r_light_sensitivity_mode".into(), bool_str(v));
    }
    if let Some(v) = o.fullscreen_gamma {
        video.insert("setting.r_fullscreen_gamma".into(), format_gamma(v));
    }
    if let Some(v) = o.low_latency {
        video.insert("setting.r_low_latency".into(), v.to_string());
    }
    if let Some(v) = o.vsync {
        video.insert("setting.mat_vsync".into(), bool_num_str(v));
    }
    if let Some(v) = o.fps_max {
        archive.insert("fps_max".into(), v.to_string());
    }
    if let Some(v) = o.network_rate {
        archive.insert("rate".into(), v.to_string());
    }

    Ok(ResolvedPerfTargets {
        video,
        archive,
        gameinfo_convars: gi.into_iter().collect(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedKeyRecord {
    key: String,
    before: Vec<String>,
    last_written: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserFileBaseline {
    path: String,
    backup_file: String,
    #[serde(default)]
    last_written_sha256: Option<String>,
    #[serde(default)]
    managed_keys: BTreeMap<String, ManagedKeyRecord>,
    /// The graphics card `video.txt` was for when execs last wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    made_for: Option<String>,
}

impl SavedOriginal for UserFileBaseline {
    fn path(&self) -> &str {
        &self.path
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserBaselinesState {
    #[serde(default)]
    video: SavedOriginals<UserFileBaseline>,
    #[serde(default)]
    archive: SavedOriginals<UserFileBaseline>,
}

fn load_baselines_state(dir: &Path) -> Result<UserBaselinesState, ProfileError> {
    let path = dir.join("state.json");
    if !path.exists() {
        return Ok(UserBaselinesState::default());
    }
    validate_file_within(dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = read_small_text_bounded(&path, MAX_USER_CFG_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Invalid Deadlock baseline ledger: {err}")))
}

fn save_baselines_state(dir: &Path, state: &UserBaselinesState) -> Result<(), ProfileError> {
    fs::create_dir_all(dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes =
        serde_json::to_vec_pretty(state).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(dir, &dir.join("state.json"), &bytes)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

fn read_regular_file_if_safe(base: &Path, path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if metadata_is_link(&meta) || !meta.is_file() {
        return None;
    }
    validate_file_within(base, path).ok()?;
    read_small_text_bounded(path, MAX_USER_CFG_BYTES).ok()
}

/// Locate a Deadlock user config (`video.txt` or `machine_convars.vcfg`) in
/// Steam userdata first, falling back to `game/citadel/cfg/`. Returns
/// `(containment_base, file_path)`.
pub fn resolve_deadlock_user_cfg_file(
    root: &Path,
    steam_roots: &[PathBuf],
    filename: &str,
) -> Option<(PathBuf, PathBuf)> {
    if let Some(account) = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP) {
        let candidate = account
            .steam_root
            .join("userdata")
            .join(&account.account_id)
            .join(DEADLOCK_APP)
            .join("local")
            .join("cfg")
            .join(filename);
        if read_regular_file_if_safe(&account.steam_root, &candidate).is_some() {
            return Some((account.steam_root, candidate));
        }
    }
    let live = live_cfg_dir(root).join(filename);
    if read_regular_file_if_safe(root, &live).is_some() {
        return Some((root.to_path_buf(), live));
    }
    None
}

#[derive(Clone, Copy)]
enum UserCfgKind {
    Video,
    Archive,
}

impl UserCfgKind {
    fn file_name(self) -> &'static str {
        match self {
            UserCfgKind::Video => VIDEO_FILE_NAME,
            UserCfgKind::Archive => ARCHIVE_FILE_NAME,
        }
    }
}

fn validate_user_cfg_block(kind: UserCfgKind, text: &str) -> Result<Vec<String>, ProfileError> {
    let root = scan_kv(text)?;
    let root_key = root.single_root_key()?;
    match kind {
        UserCfgKind::Video => Ok(vec![root_key.to_string()]),
        UserCfgKind::Archive => {
            if !root_key.eq_ignore_ascii_case("config")
                || root.path(&["config", "convars"]).is_none()
            {
                return Err(ProfileError::Io(
                    "machine_convars.vcfg does not have a config/convars block.".into(),
                ));
            }
            Ok(vec!["config".to_string(), "convars".to_string()])
        }
    }
}

fn apply_user_file_targets(
    baselines_dir: &Path,
    kind: UserCfgKind,
    location: Option<&(PathBuf, PathBuf)>,
    wanted: &BTreeMap<String, String>,
) -> Result<bool, ProfileError> {
    let mut state = load_baselines_state(baselines_dir)?;
    let originals = match kind {
        UserCfgKind::Video => &mut state.video,
        UserCfgKind::Archive => &mut state.archive,
    };

    let Some((base, path)) = location else {
        return Ok(false);
    };
    let path_str = path.to_string_lossy().to_string();
    let mut slot = originals.take(&path_str);
    if wanted.is_empty() && slot.is_none() {
        return Ok(true);
    }
    validate_file_within(base, path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let current = read_small_text_bounded(path, MAX_USER_CFG_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let block_path_owned = validate_user_cfg_block(kind, &current)?;
    let block_refs: Vec<&str> = block_path_owned.iter().map(String::as_str).collect();
    let current_sha = sha256_hex(current.as_bytes());

    // Once the file holds edits from outside execs, only a per-key restore is safe.
    let untouched = slot
        .as_ref()
        .is_none_or(|b| b.last_written_sha256.as_deref() == Some(current_sha.as_str()));

    // Fast byte-exact restore when reverting to Stock (no wanted keys) and file
    // has not been rewritten by Deadlock since our last write.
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
                    save_baselines_state(baselines_dir, &state)?;
                    return Ok(true);
                }
            }
        } else {
            return Ok(true);
        }
    }

    let existing_vals = scan_kv(&current)?.values_of(&block_refs);

    // Ensure a pristine backup exists before our first write to this file.
    if slot.is_none() && !wanted.is_empty() {
        create_dir_all_within(baselines_dir, baselines_dir)
            .or_else(|_| fs::create_dir_all(baselines_dir))
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let backup_file = backup_file_name(kind.file_name(), &path_str);
        let backup_path = baselines_dir.join(&backup_file);
        write_atomic_within(baselines_dir, &backup_path, current.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        slot = Some(UserFileBaseline {
            path: path_str,
            backup_file,
            last_written_sha256: None,
            managed_keys: BTreeMap::new(),
            made_for: None,
        });
    }

    let Some(baseline) = slot.as_mut() else {
        return Ok(true);
    };

    // Resolve versioned keys in machine_convars.vcfg (`name$N`).
    let mut resolved_wanted: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in wanted {
        let actual_key = match kind {
            UserCfgKind::Video => k.clone(),
            UserCfgKind::Archive => resolve_versioned_key(&current, &block_refs, k)?,
        };
        resolved_wanted.insert(actual_key, v.clone());
    }
    let resolved_lower: BTreeMap<String, (String, String)> = resolved_wanted
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), (k.clone(), v.clone())))
        .collect();

    let mut sets: Vec<(String, String)> = Vec::new();
    let mut removes: Vec<String> = Vec::new();

    // Restore or release previously managed keys that are no longer in `wanted`.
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

    // Record `before` for newly managed keys and plan sets.
    for (lower_k, (key, val)) in &resolved_lower {
        let entry = baseline
            .managed_keys
            .entry(lower_k.clone())
            .or_insert_with(|| ManagedKeyRecord {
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
        baseline.made_for = match kind {
            UserCfgKind::Video => graphics_card_of(&next_text),
            UserCfgKind::Archive => None,
        };
        originals.put(slot);
    }

    save_baselines_state(baselines_dir, &state)?;
    Ok(true)
}

/// Deadlock makes a new `video.txt` when one of these is different.
fn graphics_card_of(video: &str) -> Option<String> {
    let root = scan_kv(video).ok()?;
    let values = root.values_of(&[root.single_root_key().ok()?]);
    let id = ["version", "vendorid", "deviceid"].map(|key| {
        let value = values.get(key).and_then(|found| found.first());
        value.map(String::as_str).unwrap_or_default()
    });
    Some(id.join(" "))
}

/// The files with other values than execs wrote. A `video.txt` Deadlock made anew isn't one.
pub(super) fn changed_perf_files(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
) -> Vec<ChangedFile> {
    let state = load_baselines_state(&deadlock_user_baselines_dir(data_dir)).unwrap_or_default();
    let changed = |kind: UserCfgKind, mut originals: SavedOriginals<UserFileBaseline>| {
        let (base, path) = resolve_deadlock_user_cfg_file(root, steam_roots, kind.file_name())?;
        let record = originals.take(&path.to_string_lossy())?;
        let text = read_regular_file_if_safe(&base, &path)?;
        let block = validate_user_cfg_block(kind, &text).ok()?;
        let block: Vec<&str> = block.iter().map(String::as_str).collect();
        let live = scan_kv(&text).ok()?.values_of(&block);
        let now = |key: &str| live.get(key)?.first().cloned();
        let written: Vec<(&str, &str)> = record
            .managed_keys
            .values()
            .filter_map(|r| Some((r.key.as_str(), r.last_written.as_deref()?)))
            .collect();
        if matches!(kind, UserCfgKind::Video) {
            let same_file = match &record.made_for {
                Some(card) => graphics_card_of(&text).as_ref() == Some(card),
                // Older records don't have the card. In a new file most values are different.
                None => {
                    let kept = written.iter().filter(|(key, value)| {
                        now(&key.to_ascii_lowercase()).is_some_and(|now| is_same_value(&now, value))
                    });
                    kept.count() * 2 > written.len()
                }
            };
            if !same_file {
                return None;
            }
        }
        Some(ChangedFile::new(
            kind.file_name(),
            &path,
            written.into_iter(),
            now,
        ))
    };
    [
        changed(UserCfgKind::Video, state.video),
        changed(UserCfgKind::Archive, state.archive),
    ]
    .into_iter()
    .flatten()
    .collect()
}

pub fn apply_perf_user_files(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    targets: &ResolvedPerfTargets,
) -> Result<(bool, bool), ProfileError> {
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let video_loc = resolve_deadlock_user_cfg_file(root, steam_roots, "video.txt");
    let archive_loc = resolve_deadlock_user_cfg_file(root, steam_roots, "machine_convars.vcfg");

    let video_ok = apply_user_file_targets(
        &baselines_dir,
        UserCfgKind::Video,
        video_loc.as_ref(),
        &targets.video,
    )?;
    let archive_ok = apply_user_file_targets(
        &baselines_dir,
        UserCfgKind::Archive,
        archive_loc.as_ref(),
        &targets.archive,
    )?;

    Ok((video_ok, archive_ok))
}

pub fn clean_video_dead_keys_in(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
) -> Result<Vec<String>, ProfileError> {
    let Some((base, path)) = resolve_deadlock_user_cfg_file(root, steam_roots, "video.txt") else {
        return Ok(Vec::new());
    };
    validate_file_within(&base, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let current = read_small_text_bounded(&path, MAX_USER_CFG_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let root_span = scan_kv(&current)?;
    let root_key = root_span.single_root_key()?.to_string();
    let block = root_span
        .path(&[root_key.as_str()])
        .ok_or_else(|| ProfileError::Io("video.txt root block missing.".into()))?;

    let mut dead_keys = Vec::new();
    let mut seen_lower = BTreeSet::new();
    for child in block.children.as_deref().unwrap_or(&[]) {
        if child.is_block() {
            continue;
        }
        if is_dead_video_key(&child.key) && seen_lower.insert(child.key.to_ascii_lowercase()) {
            dead_keys.push(child.key.clone());
        }
    }
    if dead_keys.is_empty() {
        return Ok(Vec::new());
    }

    let current_sha = sha256_hex(current.as_bytes());
    let key_refs: Vec<&str> = dead_keys.iter().map(String::as_str).collect();
    let edits = remove_block_keys(&current, &[root_key.as_str()], &key_refs)?;
    let next = apply_edits(&current, edits)?;
    scan_kv(&next)?;
    write_atomic_within(&base, &path, next.as_bytes())
        .map_err(|err| ProfileError::Io(err.to_string()))?;

    // Also strip the cleaned dead keys from any saved video.txt.orig baseline
    // so a future Stock revert does not resurrect deleted dead lines.
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let mut state = load_baselines_state(&baselines_dir)?;
    if let Some(mut video_base) = state.video.take(&path.to_string_lossy()) {
        let was_exact_execs_write =
            video_base.last_written_sha256.as_deref() == Some(current_sha.as_str());
        let backup_path = baselines_dir.join(&video_base.backup_file);
        if backup_path.exists() && validate_file_within(&baselines_dir, &backup_path).is_ok() {
            if let Ok(orig_text) = read_small_text_bounded(&backup_path, MAX_USER_CFG_BYTES) {
                if let Ok(orig_root) =
                    scan_kv(&orig_text).and_then(|s| s.single_root_key().map(str::to_string))
                {
                    if let Ok(orig_edits) =
                        remove_block_keys(&orig_text, &[orig_root.as_str()], &key_refs)
                    {
                        if let Ok(cleaned_orig) = apply_edits(&orig_text, orig_edits) {
                            let _ = write_atomic_within(
                                &baselines_dir,
                                &backup_path,
                                cleaned_orig.as_bytes(),
                            );
                        }
                    }
                }
            }
        }
        video_base.last_written_sha256 = if was_exact_execs_write {
            Some(sha256_hex(next.as_bytes()))
        } else {
            None
        };
        state.video.put(Some(video_base));
        save_baselines_state(&baselines_dir, &state)?;
    }

    Ok(dead_keys)
}

pub fn inspect_perf_status(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockPerfConfig,
) -> DeadlockPerfStatus {
    let resolved = resolve_perf_targets(config).unwrap_or_default();
    let video_loc = resolve_deadlock_user_cfg_file(root, steam_roots, "video.txt");
    let archive_loc = resolve_deadlock_user_cfg_file(root, steam_roots, "machine_convars.vcfg");
    let mut dead_video_keys = Vec::new();

    let live_values = |name: &str, text: &str| {
        inspect_deadlock_config_import(name, text, None, config)
            .map(|review| review.overrides_patch)
            .unwrap_or_default()
    };
    let mut live = DeadlockPerfOverrides::default();

    if let Some((base, path)) = &video_loc {
        if let Some(text) = read_regular_file_if_safe(base, path) {
            live = live_values("video.txt", &text);
            if let Ok(span) = scan_kv(&text) {
                if let Ok(root_key) = span.single_root_key() {
                    if let Some(block) = span.path(&[root_key]) {
                        let mut seen = BTreeSet::new();
                        for child in block.children.as_deref().unwrap_or(&[]) {
                            if !child.is_block()
                                && is_dead_video_key(&child.key)
                                && seen.insert(child.key.to_ascii_lowercase())
                            {
                                dead_video_keys.push(child.key.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some((base, path)) = &archive_loc {
        if let Some(text) = read_regular_file_if_safe(base, path) {
            let archive = live_values("machine_convars.vcfg", &text);
            live.fps_max = archive.fps_max;
            live.network_rate = archive.network_rate;
        }
    }

    let baselines =
        load_baselines_state(&deadlock_user_baselines_dir(data_dir)).unwrap_or_default();
    let has_baseline_backup = !baselines.video.is_empty() || !baselines.archive.is_empty();

    let video_found = video_loc.is_some();
    let archive_found = archive_loc.is_some();
    let note = match (video_found, archive_found) {
        (false, false) => Some(
            "Launch Deadlock once so Steam creates video.txt and machine_convars.vcfg before graphics and frame-cap settings can write there."
                .into(),
        ),
        (false, true) => Some(
            "video.txt was not found yet; launch Deadlock once to generate it before graphics settings can write there."
                .into(),
        ),
        (true, false) => Some(
            "machine_convars.vcfg was not found yet; launch Deadlock once to generate it before FPS cap and network rate can write there."
                .into(),
        ),
        (true, true) => None,
    };

    DeadlockPerfStatus {
        video_file_found: video_found,
        machine_convars_found: archive_found,
        dead_video_keys,
        gameinfo_convar_count: resolved.gameinfo_convars.len(),
        video_key_count: resolved.video.len(),
        archive_convar_count: resolved.archive.len(),
        has_baseline_backup,
        live,
        note,
    }
}

fn parse_kv_bool(raw: &str) -> Option<bool> {
    match canonical_kv_value(raw).as_str() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    }
}

fn parse_kv_u8_clamped(raw: &str, min: u8, max: u8) -> Option<u8> {
    let val = raw.trim().parse::<f64>().ok()?;
    if !val.is_finite() {
        return None;
    }
    let rounded = val.round();
    if rounded < f64::from(min) || rounded > f64::from(max) {
        return None;
    }
    Some(rounded as u8)
}

fn parse_kv_u16_clamped(raw: &str, min: u16, max: u16) -> Option<u16> {
    let val = raw.trim().parse::<f64>().ok()?;
    if !val.is_finite() {
        return None;
    }
    let rounded = val.round();
    if rounded < f64::from(min) || rounded > f64::from(max) {
        return None;
    }
    Some(rounded as u16)
}

fn current_effective_map(config: &DeadlockPerfConfig) -> BTreeMap<String, String> {
    let targets = resolve_perf_targets(config).unwrap_or_default();
    let mut map = BTreeMap::new();
    for (k, v) in targets.video {
        map.insert(k, v);
    }
    for (k, v) in targets.archive {
        map.insert(k, v);
    }
    for (k, v) in targets.gameinfo_convars {
        map.insert(k, v);
    }
    map
}

fn section_leaf_map(root: &KvSpan, section: &str) -> BTreeMap<String, Vec<String>> {
    let Some(sec) = root.path(&["GameInfo", section]) else {
        return BTreeMap::new();
    };
    let mut map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (path, val) in sec.flatten_block("") {
        map.entry(path.to_ascii_lowercase()).or_default().push(val);
    }
    map
}

fn extract_convar_entries(gi_root: &KvSpan) -> Vec<(String, String)> {
    let Some(block) = gi_root.path(&["GameInfo", "ConVars"]) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for child in block.children.as_deref().unwrap_or(&[]) {
        if child.is_block() {
            if let Some(def) = child.find("default").first().and_then(|c| c.value.as_ref()) {
                out.push((child.key.clone(), def.clone()));
            }
        } else if let Some(val) = &child.value {
            out.push((child.key.clone(), val.clone()));
        }
    }
    out
}

/// The settings with a `gameinfo.gi` ConVar at a value the player gave it there, or without it.
/// `None` when no setting is about it.
pub(super) fn hold_gameinfo_convar(
    config: &DeadlockPerfConfig,
    key: &str,
    value: Option<&str>,
) -> Option<DeadlockPerfConfig> {
    let mut next = config.clone();
    if next.extra_convars.contains_key(key) {
        match value {
            Some(value) => next
                .extra_convars
                .insert(key.to_string(), value.to_string()),
            None => next.extra_convars.remove(key),
        };
        validate_perf_config(&next).ok()?;
        return Some(next);
    }
    let value = value.unwrap_or(match key {
        "r_aspectratio" => "0",
        "panorama_min_comp_layer_cache_cost" => "4096",
        "citadel_death_ragdoll_duration" => "5",
        "citadel_unit_status_breakpoint_line_small_amt" => "250",
        _ => "true",
    });
    hold_perf_value(config, false, key, value)
}

/// The settings with a value found in `video.txt` or as a convar. `None` when no setting is about
/// it or can take it.
pub(super) fn hold_perf_value(
    config: &DeadlockPerfConfig,
    is_video: bool,
    key: &str,
    value: &str,
) -> Option<DeadlockPerfConfig> {
    let mut patch = DeadlockPerfOverrides::default();
    let import = if is_video {
        apply_known_video_import
    } else {
        apply_known_convar_import
    };
    if !import(key, value, &BTreeMap::new(), &mut patch, &mut Vec::new()) {
        return None;
    }
    let next = merge_perf_import(config, &patch, &BTreeMap::new()).ok()?;
    validate_perf_config(&next).ok()?;
    Some(next)
}

fn apply_known_convar_import(
    raw_key: &str,
    raw_val: &str,
    current_map: &BTreeMap<String, String>,
    patch: &mut DeadlockPerfOverrides,
    matched: &mut Vec<DeadlockImportedSetting>,
) -> bool {
    let key = raw_key.trim().to_ascii_lowercase();
    let base_key = key.split_once('$').map(|(b, _)| b).unwrap_or(&key);
    let val = raw_val.trim();

    let push_match = |matched: &mut Vec<DeadlockImportedSetting>,
                      id: &str,
                      label: &str,
                      target_file: &str,
                      default: &str,
                      imported: String| {
        let curr = current_map
            .get(id)
            .or_else(|| current_map.get(base_key))
            .cloned()
            .unwrap_or_else(|| default.to_string());
        matched.retain(|m| !(m.target_file == target_file && m.setting_id == id));
        matched.push(DeadlockImportedSetting {
            setting_id: id.to_string(),
            label: label.to_string(),
            target_file: target_file.to_string(),
            current_value: curr,
            imported_value: imported,
        });
    };

    match base_key {
        "r_aspectratio" => {
            if let Ok(num) = val.parse::<f32>() {
                if num == 0.0 || (1.77..=2.65).contains(&num) {
                    patch.aspect_ratio = Some(if num == 0.0 {
                        0.0
                    } else {
                        (num * 100.0).round() / 100.0
                    });
                    let disp = if num == 0.0 {
                        "0 (Stock)".into()
                    } else {
                        format_aspect_ratio(num)
                    };
                    push_match(
                        matched,
                        "aspectRatio",
                        "Field of View (aspect ratio)",
                        "gameinfo.gi",
                        "0 (Stock)",
                        disp,
                    );
                    return true;
                }
            }
        }
        "cl_generate_postdataupdatepreserved" => {
            if let Some(b) = parse_kv_bool(val) {
                let skip = !b;
                patch.skip_unchanged_entity_callbacks = Some(skip);
                push_match(
                    matched,
                    "skipUnchangedEntityCallbacks",
                    "Skip no-change entity callbacks",
                    "gameinfo.gi",
                    "true",
                    bool_str(b),
                );
                return true;
            }
        }
        "cloth_update" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.cloth_simulation = Some(b);
                push_match(
                    matched,
                    "clothSimulation",
                    "Cloth simulation",
                    "gameinfo.gi",
                    "true",
                    bool_str(b),
                );
                return true;
            }
        }
        "panorama_min_comp_layer_cache_cost" => {
            if let Ok(num) = val.parse::<f64>() {
                let cache = num <= 0.0;
                patch.cache_hud_layers = Some(cache);
                push_match(
                    matched,
                    "cacheHudLayers",
                    "Cache every HUD layer",
                    "gameinfo.gi",
                    "4096",
                    if cache { "0".into() } else { val.to_string() },
                );
                return true;
            }
        }
        "mat_colorcorrection" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.color_correction = Some(b);
                push_match(
                    matched,
                    "colorCorrection",
                    "Color correction",
                    "gameinfo.gi",
                    "true",
                    bool_str(b),
                );
                return true;
            }
        }
        "citadel_death_ragdoll_duration" => {
            if let Some(d) = parse_kv_u8_clamped(val, 0, 10) {
                patch.ragdoll_duration = Some(d);
                push_match(
                    matched,
                    "ragdollDuration",
                    "Hero ragdoll duration",
                    "gameinfo.gi",
                    "5",
                    format!("{d}s"),
                );
                return true;
            }
        }
        "citadel_unit_status_breakpoint_line_small_amt" => {
            if let Ok(raw_num) = val.parse::<f64>() {
                if raw_num.is_finite() {
                    let rounded = raw_num.round();
                    if rounded >= 100_000.0 {
                        patch.health_bar_tick_amount = Some(HEALTH_BAR_TICKS_OFF);
                        push_match(
                            matched,
                            "healthBarTickAmount",
                            "Health bar tick spacing",
                            "gameinfo.gi",
                            "250",
                            "Off".into(),
                        );
                        return true;
                    } else if (50.0..=2000.0).contains(&rounded) {
                        let amt = rounded as u32;
                        patch.health_bar_tick_amount = Some(amt);
                        push_match(
                            matched,
                            "healthBarTickAmount",
                            "Health bar tick spacing",
                            "gameinfo.gi",
                            "250",
                            format!("{amt} HP"),
                        );
                        return true;
                    }
                }
            }
        }
        "fps_max" => {
            if let Some(fps) = parse_kv_u16_clamped(val, 0, 1000) {
                if fps == 0 || fps >= 60 {
                    patch.fps_max = Some(fps);
                    push_match(
                        matched,
                        "fpsMax",
                        "Frame rate cap",
                        "machine_convars.vcfg",
                        "400",
                        fps.to_string(),
                    );
                    return true;
                }
            }
        }
        "rate" => {
            if let Ok(r) = val.parse::<f64>() {
                if r.is_finite() && (98304.0..=1_000_000.0).contains(&r) {
                    let rate_val = r.round() as u32;
                    patch.network_rate = Some(rate_val);
                    push_match(
                        matched,
                        "networkRate",
                        "Network rate",
                        "machine_convars.vcfg",
                        "786432",
                        rate_val.to_string(),
                    );
                    return true;
                }
            }
        }
        _ => {}
    }

    false
}

fn apply_known_video_import(
    raw_key: &str,
    raw_val: &str,
    current_map: &BTreeMap<String, String>,
    patch: &mut DeadlockPerfOverrides,
    matched: &mut Vec<DeadlockImportedSetting>,
) -> bool {
    let key = raw_key.trim().to_ascii_lowercase();
    let val = raw_val.trim();

    let push_match = |matched: &mut Vec<DeadlockImportedSetting>,
                      id: &str,
                      label: &str,
                      default: &str,
                      imported: String| {
        let curr = current_map
            .get(&key)
            .cloned()
            .unwrap_or_else(|| default.to_string());
        matched.retain(|m| !(m.target_file == "video.txt" && m.setting_id == id));
        matched.push(DeadlockImportedSetting {
            setting_id: id.to_string(),
            label: label.to_string(),
            target_file: "video.txt".to_string(),
            current_value: curr,
            imported_value: imported,
        });
    };

    match key.as_str() {
        "setting.r_citadel_shadow_quality" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 3) {
                patch.shadow_quality = Some(v);
                push_match(
                    matched,
                    "shadowQuality",
                    "Shadow quality",
                    "1",
                    v.to_string(),
                );
                return true;
            }
        }
        "setting.r_citadel_upscaling" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 5) {
                patch.upscaling = Some(v);
                push_match(matched, "upscaling", "Upscaling", "0", v.to_string());
                return true;
            }
        }
        "setting.r_citadel_dlss_settings_mode" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 4) {
                patch.dlss_settings_mode = Some(v);
                push_match(
                    matched,
                    "dlssSettingsMode",
                    "DLSS quality",
                    "0",
                    v.to_string(),
                );
                return true;
            }
        }
        "setting.r_dlss_preset" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 15) {
                patch.dlss_preset = Some(v);
                push_match(matched, "dlssPreset", "DLSS model", "6", v.to_string());
                return true;
            }
        }
        "setting.r_citadel_fsr_rcas_sharpness" => {
            if let Ok(num) = val.parse::<f64>() {
                if num.is_finite() && (0.0..=1.0).contains(&num) {
                    let pct = (num * 100.0).round() as u8;
                    patch.fsr_rcas_sharpness = Some(pct);
                    push_match(
                        matched,
                        "fsrRcasSharpness",
                        "FSR sharpness",
                        "25%",
                        format!("{pct}%"),
                    );
                    return true;
                }
            }
        }
        "setting.r_citadel_fsr2_sharpness" => {
            if let Ok(num) = val.parse::<f64>() {
                if num.is_finite() && (0.0..=1.0).contains(&num) {
                    let pct = (num * 100.0).round() as u8;
                    patch.fsr2_sharpness = Some(pct);
                    push_match(
                        matched,
                        "fsr2Sharpness",
                        "FSR 2 sharpness",
                        "50%",
                        format!("{pct}%"),
                    );
                    return true;
                }
            }
        }
        "setting.r_citadel_antialiasing" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 1) {
                patch.antialiasing = Some(v);
                push_match(matched, "antialiasing", "Anti-aliasing", "0", v.to_string());
                return true;
            }
        }
        "setting.mat_viewportscale" => {
            if let Ok(scale) = val.parse::<f64>() {
                if scale.is_finite() && (0.5..=1.0).contains(&scale) {
                    let pct = (scale * 100.0).round() as u8;
                    patch.render_scale = Some(pct);
                    push_match(
                        matched,
                        "renderScale",
                        "Render scale",
                        "100%",
                        format!("{pct}%"),
                    );
                    return true;
                }
            }
        }
        "setting.r_texture_stream_mip_bias" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 4) {
                patch.texture_mip_bias = Some(v);
                push_match(
                    matched,
                    "textureMipBias",
                    "Texture mip bias",
                    "0",
                    v.to_string(),
                );
                return true;
            }
        }
        "setting.r_citadel_ssao_quality" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 4) {
                patch.ssao_quality = Some(v);
                push_match(
                    matched,
                    "ssaoQuality",
                    "Ambient occlusion (SSAO)",
                    "0",
                    v.to_string(),
                );
                return true;
            }
        }
        "setting.r_citadel_fog_quality" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 1) {
                patch.fog_quality = Some(v);
                push_match(matched, "fogQuality", "Fog quality", "0", v.to_string());
                return true;
            }
        }
        "setting.r_post_bloom" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.post_bloom = Some(b);
                push_match(matched, "postBloom", "Bloom", "false", bool_str(b));
                return true;
            }
        }
        "setting.r_effects_bloom" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.effects_bloom = Some(b);
                push_match(
                    matched,
                    "effectsBloom",
                    "Effects bloom",
                    "false",
                    bool_str(b),
                );
                return true;
            }
        }
        "setting.r_arealights" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.area_lights = Some(b);
                push_match(matched, "areaLights", "Area lights", "false", bool_str(b));
                return true;
            }
        }
        "setting.r_depth_of_field" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.depth_of_field = Some(b);
                push_match(
                    matched,
                    "depthOfField",
                    "Depth of field",
                    "false",
                    bool_str(b),
                );
                return true;
            }
        }
        "setting.r_light_sensitivity_mode" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.light_sensitivity_mode = Some(b);
                push_match(
                    matched,
                    "lightSensitivityMode",
                    "Reduce flashing effects",
                    "false",
                    bool_str(b),
                );
                return true;
            }
        }
        "setting.r_fullscreen_gamma" => {
            if let Ok(g) = val.parse::<f32>() {
                if g.is_finite() && (1.59..=2.61).contains(&g) {
                    let rounded = (g * 100.0).round() / 100.0;
                    patch.fullscreen_gamma = Some(rounded);
                    push_match(
                        matched,
                        "fullscreenGamma",
                        "Fullscreen brightness (gamma)",
                        "2.20",
                        format!("{rounded:.2}"),
                    );
                    return true;
                }
            }
        }
        "setting.r_low_latency" => {
            if let Some(v) = parse_kv_u8_clamped(val, 0, 2) {
                patch.low_latency = Some(v);
                push_match(
                    matched,
                    "lowLatency",
                    "Reflex / Anti-Lag 2",
                    "1",
                    v.to_string(),
                );
                return true;
            }
        }
        "setting.mat_vsync" => {
            if let Some(b) = parse_kv_bool(val) {
                patch.vsync = Some(b);
                push_match(matched, "vsync", "Vertical sync", "0", bool_num_str(b));
                return true;
            }
        }
        _ => {}
    }

    false
}

/// Inspect a community `gameinfo.gi`, `video.txt`, `.vcfg`, or `.cfg` file
/// without writing anything. Extracts safe overrides, flags blocked convars,
/// skips hardware keys, and warns if matchmaking-checked `gameinfo.gi` sections
/// are modified.
pub fn inspect_deadlock_config_import(
    file_name: &str,
    text: &str,
    stock_gameinfo: Option<&str>,
    current_perf: &DeadlockPerfConfig,
) -> Result<DeadlockConfigImportReview, ProfileError> {
    let current_map = current_effective_map(current_perf);
    let mut patch = DeadlockPerfOverrides::default();
    let mut matched = Vec::new();
    let mut extra_convars = BTreeMap::new();
    let mut pgi_section_warnings = Vec::new();
    let mut blocked_convars = Vec::new();
    let mut ignored_keys = Vec::new();
    let mut skipped_hardware_keys = Vec::new();
    let mut skipped_line_count = 0usize;

    let lower_name = file_name.trim().to_ascii_lowercase();
    let parsed_kv = scan_kv(text).ok();
    let root_key = parsed_kv
        .as_ref()
        .and_then(|s| s.single_root_key().ok())
        .map(|k| k.to_ascii_lowercase());

    let file_kind = if root_key.as_deref() == Some("gameinfo") || lower_name.ends_with(".gi") {
        "gameinfo"
    } else if root_key.as_deref() == Some("video.cfg")
        || lower_name == "video.txt"
        || lower_name.ends_with("/video.txt")
    {
        "video"
    } else {
        "cfg"
    };

    match file_kind {
        "gameinfo" => {
            let root = parsed_kv.ok_or_else(|| {
                ProfileError::Io("Imported gameinfo.gi could not be parsed as KeyValues.".into())
            })?;
            let stock_root = stock_gameinfo.and_then(|s| scan_kv(s).ok());
            let stock_pgi = stock_gameinfo.and_then(parse_pgi_version);
            let import_pgi = parse_pgi_version(text);
            if let (Some(stock), Some(imported)) = (stock_pgi.as_deref(), import_pgi.as_deref()) {
                if stock != imported {
                    pgi_section_warnings.push(format!(
                        "Imported gameinfo.gi targets PGIVersion {imported} (installed stock is {stock}); execs keeps your live gameinfo.gi baseline and only imports safe ConVars."
                    ));
                }
            }

            // Warn on matchmaking-checked PGI sections.
            for section in PGI_CHECKED_SECTIONS {
                let imported_sec = section_leaf_map(&root, section);
                if let Some(stock_r) = stock_root.as_ref() {
                    let stock_sec = section_leaf_map(stock_r, section);
                    if imported_sec != stock_sec {
                        pgi_section_warnings.push(format!(
                            "Skipped {section} section edits — Deadlock matchmaking checks {section} (UnverifiedPGI)."
                        ));
                    }
                } else if !imported_sec.is_empty() {
                    pgi_section_warnings.push(format!(
                        "Skipped {section} section — matchmaking checks this block; only safe ConVars are imported."
                    ));
                }
            }

            // Build stock convar defaults to avoid importing untouched stock lines.
            let mut stock_convars: BTreeMap<String, String> = BTreeMap::new();
            if let Some(stock_r) = stock_root.as_ref() {
                for (k, v) in extract_convar_entries(stock_r) {
                    stock_convars.insert(k.to_ascii_lowercase(), canonical_kv_value(&v));
                }
            }

            for (k, v) in extract_convar_entries(&root) {
                let lk = k.to_ascii_lowercase();
                if is_blocked_gameinfo_convar(&k) {
                    if !blocked_convars.contains(&k) {
                        blocked_convars.push(k);
                    }
                    continue;
                }
                if !is_valid_convar_name(&k) || quote_kv(&v).is_err() {
                    skipped_line_count += 1;
                    continue;
                }
                if let Some(stock_v) = stock_convars.get(&lk) {
                    if *stock_v == canonical_kv_value(&v) {
                        continue;
                    }
                }
                if apply_known_convar_import(&k, &v, &current_map, &mut patch, &mut matched) {
                    continue;
                }
                if extra_convars.len() < MAX_EXTRA_CONVARS || extra_convars.contains_key(&lk) {
                    extra_convars.insert(lk, v);
                } else {
                    skipped_line_count += 1;
                }
            }
        }
        "video" => {
            let root = parsed_kv.ok_or_else(|| {
                ProfileError::Io("Imported video.txt could not be parsed as KeyValues.".into())
            })?;
            let block_key = root.single_root_key()?.to_string();
            let block = root
                .path(&[block_key.as_str()])
                .ok_or_else(|| ProfileError::Io("video.txt has no root block.".into()))?;
            for child in block.children.as_deref().unwrap_or(&[]) {
                if child.is_block() {
                    continue;
                }
                let Some(val) = child.value.as_deref() else {
                    continue;
                };
                if apply_known_video_import(&child.key, val, &current_map, &mut patch, &mut matched)
                {
                    continue;
                }
                let lower = child.key.to_ascii_lowercase();
                if PROTECTED_VIDEO_OTHER_KEYS.contains(&lower.as_str()) {
                    skipped_hardware_keys.push(child.key.clone());
                } else if is_dead_video_key(&child.key) {
                    ignored_keys.push(child.key.clone());
                } else {
                    skipped_line_count += 1;
                }
            }
        }
        _ => {
            if let Some(root) = parsed_kv
                .as_ref()
                .filter(|_| root_key.as_deref() == Some("config"))
            {
                if let Some(convars) = root.path(&["config", "convars"]) {
                    for child in convars.children.as_deref().unwrap_or(&[]) {
                        if child.is_block() {
                            continue;
                        }
                        if let Some(val) = child.value.as_deref() {
                            if !apply_known_convar_import(
                                &child.key,
                                val,
                                &current_map,
                                &mut patch,
                                &mut matched,
                            ) {
                                skipped_line_count += 1;
                            }
                        }
                    }
                }
            } else {
                for raw_line in text.lines() {
                    let line = raw_line.split("//").next().unwrap_or("").trim();
                    if line.is_empty() {
                        continue;
                    }
                    let tokens: Vec<&str> = line.split_whitespace().collect();
                    if tokens.len() < 2 {
                        skipped_line_count += 1;
                        continue;
                    }
                    let cmd = tokens[0].trim_matches('"');
                    let val = tokens[1].trim_matches('"');
                    if !apply_known_convar_import(cmd, val, &current_map, &mut patch, &mut matched)
                    {
                        skipped_line_count += 1;
                    }
                }
            }
        }
    }

    Ok(DeadlockConfigImportReview {
        file_name: file_name.to_string(),
        file_kind: file_kind.to_string(),
        matched_settings: matched,
        overrides_patch: patch,
        extra_convars,
        pgi_section_warnings,
        blocked_convars,
        ignored_keys,
        skipped_hardware_keys,
        skipped_line_count,
        pack_staging_id: None,
        pack_vpks: Vec::new(),
    })
}

/// Merge a secondary config import review into a combined pack review.
pub fn merge_import_review_into(
    target: &mut DeadlockConfigImportReview,
    part: DeadlockConfigImportReview,
) {
    for item in part.matched_settings {
        target
            .matched_settings
            .retain(|m| !(m.target_file == item.target_file && m.setting_id == item.setting_id));
        target.matched_settings.push(item);
    }
    macro_rules! merge_opt {
        ($field:ident) => {
            if part.overrides_patch.$field.is_some() {
                target.overrides_patch.$field = part.overrides_patch.$field;
            }
        };
    }
    merge_opt!(aspect_ratio);
    merge_opt!(skip_unchanged_entity_callbacks);
    merge_opt!(cloth_simulation);
    merge_opt!(cache_hud_layers);
    merge_opt!(color_correction);
    merge_opt!(ragdoll_duration);
    merge_opt!(health_bar_tick_amount);
    merge_opt!(shadow_quality);
    merge_opt!(upscaling);
    merge_opt!(dlss_settings_mode);
    merge_opt!(dlss_preset);
    merge_opt!(fsr_rcas_sharpness);
    merge_opt!(fsr2_sharpness);
    merge_opt!(antialiasing);
    merge_opt!(render_scale);
    merge_opt!(texture_mip_bias);
    merge_opt!(ssao_quality);
    merge_opt!(fog_quality);
    merge_opt!(post_bloom);
    merge_opt!(effects_bloom);
    merge_opt!(area_lights);
    merge_opt!(depth_of_field);
    merge_opt!(light_sensitivity_mode);
    merge_opt!(fullscreen_gamma);
    merge_opt!(fps_max);
    merge_opt!(low_latency);
    merge_opt!(vsync);
    merge_opt!(network_rate);

    for (k, v) in part.extra_convars {
        let lk = k.to_ascii_lowercase();
        if target.extra_convars.len() < MAX_EXTRA_CONVARS || target.extra_convars.contains_key(&lk)
        {
            target.extra_convars.insert(lk, v);
        }
    }
    for w in part.pgi_section_warnings {
        if !target.pgi_section_warnings.contains(&w) {
            target.pgi_section_warnings.push(w);
        }
    }
    for b in part.blocked_convars {
        if !target.blocked_convars.contains(&b) {
            target.blocked_convars.push(b);
        }
    }
    for i in part.ignored_keys {
        if !target.ignored_keys.contains(&i) {
            target.ignored_keys.push(i);
        }
    }
    for h in part.skipped_hardware_keys {
        if !target.skipped_hardware_keys.contains(&h) {
            target.skipped_hardware_keys.push(h);
        }
    }
    target.skipped_line_count = target
        .skipped_line_count
        .saturating_add(part.skipped_line_count);
}

/// Merge accepted import overrides and optional extra ConVars onto `current`.
pub fn merge_perf_import(
    current: &DeadlockPerfConfig,
    overrides_patch: &DeadlockPerfOverrides,
    extra_convars: &BTreeMap<String, String>,
) -> Result<DeadlockPerfConfig, ProfileError> {
    let mut next = current.clone();
    let dst = &mut next.overrides;
    macro_rules! merge_opt {
        ($field:ident) => {
            if overrides_patch.$field.is_some() {
                dst.$field = overrides_patch.$field;
            }
        };
    }
    merge_opt!(aspect_ratio);
    merge_opt!(skip_unchanged_entity_callbacks);
    merge_opt!(cloth_simulation);
    merge_opt!(cache_hud_layers);
    merge_opt!(color_correction);
    merge_opt!(ragdoll_duration);
    merge_opt!(health_bar_tick_amount);
    merge_opt!(shadow_quality);
    merge_opt!(upscaling);
    merge_opt!(dlss_settings_mode);
    merge_opt!(dlss_preset);
    merge_opt!(fsr_rcas_sharpness);
    merge_opt!(fsr2_sharpness);
    merge_opt!(antialiasing);
    merge_opt!(render_scale);
    merge_opt!(texture_mip_bias);
    merge_opt!(ssao_quality);
    merge_opt!(fog_quality);
    merge_opt!(post_bloom);
    merge_opt!(effects_bloom);
    merge_opt!(area_lights);
    merge_opt!(depth_of_field);
    merge_opt!(light_sensitivity_mode);
    merge_opt!(fullscreen_gamma);
    merge_opt!(fps_max);
    merge_opt!(low_latency);
    merge_opt!(vsync);
    merge_opt!(network_rate);

    let mut normalized_existing = BTreeMap::new();
    for (k, v) in std::mem::take(&mut next.extra_convars) {
        normalized_existing.insert(k.to_ascii_lowercase(), v);
    }
    next.extra_convars = normalized_existing;

    for (k, v) in extra_convars {
        validate_gameinfo_convar_entry(k, v)?;
        let lk = k.to_ascii_lowercase();
        if next.extra_convars.len() >= MAX_EXTRA_CONVARS && !next.extra_convars.contains_key(&lk) {
            return Err(ProfileError::Io(format!(
                "A profile supports at most {MAX_EXTRA_CONVARS} extra gameinfo ConVars."
            )));
        }
        next.extra_convars.insert(lk, v.clone());
    }

    validate_perf_config(&next)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_video(nl: &str) -> String {
        [
            "\"video.cfg\"",
            "{",
            "\t\"Version\"\t\t\"20\"",
            "\t\"VendorID\"\t\t\"4098\"",
            "\t\"DeviceID\"\t\t\"29822\"",
            "\t\"setting.defaultres\"\t\t\"1920\"",
            "\t\"setting.defaultresheight\"\t\t\"1080\"",
            "\t\"setting.r_citadel_shadow_quality\"\t\t\"2\"",
            "\t\"setting.r_citadel_upscaling\"\t\t\"4\"",
            "\t\"setting.mat_viewportscale\"\t\t\"1.000000\"",
            "\t\"setting.r_citadel_motion_blur\"\t\t\"0\"",
            "\t\"setting.mem_level\"\t\t\"1\"",
            "}",
            "",
        ]
        .join(nl)
    }

    fn sample_machine(nl: &str) -> String {
        [
            "\"config\"",
            "{",
            "\t\"convars\"",
            "\t{",
            "\t\t\"fps_max\"\t\t\"400\"",
            "\t\t\"rate$2\"\t\t\"196608\"",
            "\t}",
            "}",
            "",
        ]
        .join(nl)
    }

    fn setup_userdata_fixture(dir: &Path) -> (PathBuf, Vec<PathBuf>, PathBuf, PathBuf) {
        let root = dir.join("Deadlock");
        fs::create_dir_all(root.join("game/citadel/cfg")).unwrap();
        let steam = dir.join("Steam");
        let cfg = steam.join("userdata/12345/1422450/local/cfg");
        fs::create_dir_all(steam.join("userdata/12345/config")).unwrap();
        fs::create_dir_all(&cfg).unwrap();
        fs::write(
            steam.join("userdata/12345/config/localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" {} } } } } }\n",
        )
        .unwrap();
        let video_path = cfg.join("video.txt");
        let machine_path = cfg.join("machine_convars.vcfg");
        fs::write(&video_path, sample_video("\r\n")).unwrap();
        fs::write(&machine_path, sample_machine("\n")).unwrap();
        (root, vec![steam], video_path, machine_path)
    }

    #[test]
    fn resolves_stock_competitive_and_competitive_plus_presets() {
        let stock = resolve_perf_targets(&DeadlockPerfConfig::default()).unwrap();
        assert!(stock.video.is_empty());
        assert!(stock.archive.is_empty());
        assert!(stock.gameinfo_convars.is_empty());

        let comp = resolve_perf_targets(&DeadlockPerfConfig {
            preset: DeadlockPerfPreset::Competitive,
            ..Default::default()
        })
        .unwrap();
        assert!(comp.gameinfo_convars.is_empty());
        assert_eq!(
            comp.video
                .get("setting.r_citadel_shadow_quality")
                .map(String::as_str),
            Some("1")
        );
        assert_eq!(comp.archive.get("rate").map(String::as_str), Some("786432"));

        let plus = resolve_perf_targets(&DeadlockPerfConfig {
            preset: DeadlockPerfPreset::CompetitivePlus,
            overrides: DeadlockPerfOverrides {
                aspect_ratio: Some(2.15),
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
        assert_eq!(plus.gameinfo_convars.len(), 4);
        assert!(plus
            .gameinfo_convars
            .contains(&("cloth_update".into(), "false".into())));
        assert!(plus
            .gameinfo_convars
            .contains(&("r_aspectratio".into(), "2.15".into())));
    }

    #[test]
    fn applies_user_files_preserves_hardware_keys_and_restores_byte_exact_or_surgically() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let (root, steam_roots, video_path, machine_path) = setup_userdata_fixture(&dir);

        let orig_video = fs::read_to_string(&video_path).unwrap();
        let orig_machine = fs::read_to_string(&machine_path).unwrap();

        let comp_targets = resolve_perf_targets(&DeadlockPerfConfig {
            preset: DeadlockPerfPreset::Competitive,
            ..Default::default()
        })
        .unwrap();
        let (v_found, a_found) =
            apply_perf_user_files(&data_dir, &root, &steam_roots, &comp_targets).unwrap();
        assert!(v_found && a_found);

        let patched_video = fs::read_to_string(&video_path).unwrap();
        assert!(patched_video.contains("\"VendorID\"\t\t\"4098\""));
        assert!(patched_video.contains("\"setting.defaultres\"\t\t\"1920\""));
        assert!(patched_video.contains("\"setting.r_citadel_upscaling\"\t\t\"0\""));
        assert!(patched_video.contains("\"setting.r_post_bloom\"\t\t\"false\""));

        let patched_machine = fs::read_to_string(&machine_path).unwrap();
        assert!(patched_machine.contains("\"fps_max\"\t\t\"1000\""));
        assert!(patched_machine.contains("\"rate$2\"\t\t\"786432\""));

        // Unmodified files revert byte-for-byte on Stock.
        let stock_targets = resolve_perf_targets(&DeadlockPerfConfig::default()).unwrap();
        apply_perf_user_files(&data_dir, &root, &steam_roots, &stock_targets).unwrap();
        assert_eq!(fs::read_to_string(&video_path).unwrap(), orig_video);
        assert_eq!(fs::read_to_string(&machine_path).unwrap(), orig_machine);

        // Apply again, simulate an in-game menu rewrite of shadow quality to 3, then revert surgically.
        apply_perf_user_files(&data_dir, &root, &steam_roots, &comp_targets).unwrap();
        let in_game_edited = fs::read_to_string(&video_path).unwrap().replace(
            "\"setting.r_citadel_shadow_quality\"\t\t\"1\"",
            "\"setting.r_citadel_shadow_quality\"\t\t\"3\"",
        );
        fs::write(&video_path, in_game_edited).unwrap();
        apply_perf_user_files(&data_dir, &root, &steam_roots, &stock_targets).unwrap();
        let after_surgical = scan_kv(&fs::read_to_string(&video_path).unwrap())
            .unwrap()
            .values_of(&["video.cfg"]);
        // User's in-game shadow quality (3) survives; untouched upscaling returned to 4.
        assert_eq!(
            after_surgical.get("setting.r_citadel_shadow_quality"),
            Some(&vec!["3".to_string()])
        );
        assert_eq!(
            after_surgical.get("setting.r_citadel_upscaling"),
            Some(&vec!["4".to_string()])
        );
        assert!(!after_surgical.contains_key("setting.r_post_bloom"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cleans_dead_video_keys_without_touching_hardware_or_active_keys() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let (root, steam_roots, video_path, _) = setup_userdata_fixture(&dir);

        let removed = clean_video_dead_keys_in(&data_dir, &root, &steam_roots).unwrap();
        assert_eq!(
            removed,
            vec!["setting.r_citadel_motion_blur", "setting.mem_level"]
        );
        let after = fs::read_to_string(&video_path).unwrap();
        assert!(!after.contains("setting.mem_level"));
        assert!(!after.contains("setting.r_citadel_motion_blur"));
        assert!(after.contains("\"VendorID\"\t\t\"4098\""));
        assert!(after.contains("\"setting.r_citadel_shadow_quality\"\t\t\"2\""));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn status_reports_the_values_the_game_holds() {
        let dir = crate::test_temp_dir();
        let (root, steam_roots, _, _) = setup_userdata_fixture(&dir);

        let status = inspect_perf_status(
            &dir.join("data"),
            &root,
            &steam_roots,
            &DeadlockPerfConfig::default(),
        );
        assert_eq!(status.live.shadow_quality, Some(2));
        assert_eq!(status.live.upscaling, Some(4));
        assert_eq!(status.live.render_scale, Some(100));
        assert_eq!(status.live.fps_max, Some(400));
        assert_eq!(status.live.network_rate, Some(196_608));
        assert_eq!(status.live.ssao_quality, None);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn inspects_community_gameinfo_warns_on_pgi_sections_and_filters_blocked_convars() {
        let stock = concat!(
            "\"GameInfo\"\n{\n",
            "\tPGIVersion \"HASH1\"\n",
            "\tSceneSystem { CSMCascadeResolution 2048 }\n",
            "\tConVars {\n\t\t\"fps_max\" \"400\"\n\t}\n",
            "}\n",
        );
        let community = concat!(
            "\"GameInfo\"\n{\n",
            "\tPGIVersion \"OLD\"\n",
            "\tSceneSystem { CSMCascadeResolution 512 }\n",
            "\tConVars {\n",
            "\t\t\"r_shadows\" \"0\"\n",
            "\t\t\"r_aspectratio\" \"2.25\"\n",
            "\t\t\"cloth_update\" \"false\"\n",
            "\t\t\"r_custom_safe_cvar\" \"1\"\n",
            "\t}\n",
            "}\n",
        );

        let review = inspect_deadlock_config_import(
            "community_gameinfo.gi",
            community,
            Some(stock),
            &DeadlockPerfConfig::default(),
        )
        .unwrap();

        assert_eq!(review.file_kind, "gameinfo");
        assert!(review
            .pgi_section_warnings
            .iter()
            .any(|w| w.contains("SceneSystem")));
        assert_eq!(review.blocked_convars, vec!["r_shadows"]);
        assert_eq!(review.overrides_patch.aspect_ratio, Some(2.25));
        assert_eq!(review.overrides_patch.cloth_simulation, Some(false));
        assert_eq!(
            review
                .extra_convars
                .get("r_custom_safe_cvar")
                .map(String::as_str),
            Some("1")
        );
    }

    #[test]
    fn resolves_and_imports_extended_visual_and_health_tick_overrides() {
        let cfg = DeadlockPerfConfig {
            preset: DeadlockPerfPreset::Stock,
            overrides: DeadlockPerfOverrides {
                health_bar_tick_amount: Some(HEALTH_BAR_TICKS_OFF),
                color_correction: Some(false),
                light_sensitivity_mode: Some(true),
                fullscreen_gamma: Some(1.9),
                upscaling: Some(4),
                dlss_settings_mode: Some(3),
                dlss_preset: Some(10),
                fsr_rcas_sharpness: Some(40),
                fsr2_sharpness: Some(65),
                ..Default::default()
            },
            ..Default::default()
        };
        let resolved = resolve_perf_targets(&cfg).unwrap();
        assert!(resolved.gameinfo_convars.contains(&(
            "citadel_unit_status_breakpoint_line_small_amt".into(),
            "1000000".into()
        )));
        assert!(resolved
            .gameinfo_convars
            .contains(&("mat_colorcorrection".into(), "false".into())));
        assert_eq!(
            resolved
                .video
                .get("setting.r_light_sensitivity_mode")
                .map(String::as_str),
            Some("true")
        );
        assert_eq!(
            resolved
                .video
                .get("setting.r_fullscreen_gamma")
                .map(String::as_str),
            Some("1.900000")
        );
        assert_eq!(
            resolved
                .video
                .get("setting.r_citadel_dlss_settings_mode")
                .map(String::as_str),
            Some("3")
        );
        assert_eq!(
            resolved
                .video
                .get("setting.r_dlss_preset")
                .map(String::as_str),
            Some("10")
        );
        assert_eq!(
            resolved
                .video
                .get("setting.r_citadel_fsr_rcas_sharpness")
                .map(String::as_str),
            Some("0.4")
        );
        assert_eq!(
            resolved
                .video
                .get("setting.r_citadel_fsr2_sharpness")
                .map(String::as_str),
            Some("0.65")
        );

        let gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tConVars {\n",
            "\t\t\"citadel_unit_status_breakpoint_line_small_amt\" \"1000000\"\n",
            "\t\t\"mat_colorcorrection\" \"false\"\n",
            "\t}\n}\n",
        );
        let review_gi =
            inspect_deadlock_config_import("gameinfo.gi", gi, None, &DeadlockPerfConfig::default())
                .unwrap();
        assert_eq!(
            review_gi.overrides_patch.health_bar_tick_amount,
            Some(HEALTH_BAR_TICKS_OFF)
        );
        assert_eq!(review_gi.overrides_patch.color_correction, Some(false));

        let video = concat!(
            "\"video.cfg\"\n{\n",
            "\t\"setting.r_light_sensitivity_mode\" \"true\"\n",
            "\t\"setting.r_fullscreen_gamma\" \"1.850000\"\n",
            "\t\"setting.r_citadel_dlss_settings_mode\" \"2\"\n",
            "\t\"setting.r_dlss_preset\" \"10\"\n",
            "\t\"setting.r_citadel_fsr_rcas_sharpness\" \"0.35\"\n",
            "\t\"setting.r_citadel_fsr2_sharpness\" \"0.75\"\n",
            "}\n",
        );
        let review_video = inspect_deadlock_config_import(
            "video.txt",
            video,
            None,
            &DeadlockPerfConfig::default(),
        )
        .unwrap();
        assert_eq!(
            review_video.overrides_patch.light_sensitivity_mode,
            Some(true)
        );
        assert_eq!(review_video.overrides_patch.fullscreen_gamma, Some(1.85));
        assert_eq!(review_video.overrides_patch.dlss_settings_mode, Some(2));
        assert_eq!(review_video.overrides_patch.dlss_preset, Some(10));
        assert_eq!(review_video.overrides_patch.fsr_rcas_sharpness, Some(35));
        assert_eq!(review_video.overrides_patch.fsr2_sharpness, Some(75));
    }

    #[test]
    fn normalizes_mixed_case_extra_convars_and_rejects_case_duplicates() {
        // Mixed-case extra ConVars normalize to lowercase on import and merge,
        // and named UI overrides win regardless of original casing.
        let gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tConVars {\n",
            "\t\t\"Custom_Foo\" \"1\"\n",
            "\t\t\"custom_foo\" \"2\"\n",
            "\t}\n}\n",
        );
        let review =
            inspect_deadlock_config_import("gameinfo.gi", gi, None, &DeadlockPerfConfig::default())
                .unwrap();
        assert_eq!(review.extra_convars.len(), 1);
        assert_eq!(
            review.extra_convars.get("custom_foo").map(String::as_str),
            Some("2")
        );

        let mut legacy = DeadlockPerfConfig::default();
        legacy
            .extra_convars
            .insert("Cloth_Update".into(), "false".into());
        legacy.overrides.cloth_simulation = Some(true);
        let resolved = resolve_perf_targets(&legacy).unwrap();
        assert!(
            !resolved
                .gameinfo_convars
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("cloth_update")),
            "named cloth_simulation=true must clear mixed-case Cloth_Update"
        );

        let merged = merge_perf_import(
            &legacy,
            &DeadlockPerfOverrides::default(),
            &BTreeMap::from([("Custom_Bar".into(), "7".into())]),
        )
        .unwrap();
        assert!(merged.extra_convars.contains_key("cloth_update"));
        assert!(!merged.extra_convars.contains_key("Cloth_Update"));
        assert_eq!(
            merged.extra_convars.get("custom_bar").map(String::as_str),
            Some("7")
        );

        // Explicit case-colliding duplicates in a config are rejected by validation.
        let mut dup = DeadlockPerfConfig::default();
        dup.extra_convars.insert("Foo".into(), "1".into());
        dup.extra_convars.insert("foo".into(), "2".into());
        let err = validate_perf_config(&dup).unwrap_err();
        assert!(err.message().contains("Duplicate extra gameinfo ConVar"));
    }

    #[test]
    fn config_import_labels_cross_file_convars_with_their_destination_file() {
        let gi = concat!(
            "\"GameInfo\"\n{\n",
            "\tConVars {\n",
            "\t\t\"fps_max\" \"240\"\n",
            "\t\t\"rate\" \"786432\"\n",
            "\t\t\"cloth_update\" \"false\"\n",
            "\t}\n}\n",
        );
        let gi_review =
            inspect_deadlock_config_import("gameinfo.gi", gi, None, &DeadlockPerfConfig::default())
                .unwrap();
        fn target_for<'a>(review: &'a DeadlockConfigImportReview, id: &str) -> Option<&'a str> {
            review
                .matched_settings
                .iter()
                .find(|m| m.setting_id == id)
                .map(|m| m.target_file.as_str())
        }
        assert_eq!(
            target_for(&gi_review, "fpsMax"),
            Some("machine_convars.vcfg")
        );
        assert_eq!(
            target_for(&gi_review, "networkRate"),
            Some("machine_convars.vcfg")
        );
        assert_eq!(
            target_for(&gi_review, "clothSimulation"),
            Some("gameinfo.gi")
        );

        let cfg = "r_aspectratio 2.35\nfps_max 300\nrate 524288\n";
        let cfg_review = inspect_deadlock_config_import(
            "autoexec.cfg",
            cfg,
            None,
            &DeadlockPerfConfig::default(),
        )
        .unwrap();
        assert_eq!(target_for(&cfg_review, "aspectRatio"), Some("gameinfo.gi"));
        assert_eq!(
            target_for(&cfg_review, "fpsMax"),
            Some("machine_convars.vcfg")
        );
        assert_eq!(
            target_for(&cfg_review, "networkRate"),
            Some("machine_convars.vcfg")
        );

        // Merging a multi-file pack deduplicates fpsMax onto its single destination file.
        let mut combined = gi_review;
        merge_import_review_into(&mut combined, cfg_review);
        let fps_entries: Vec<_> = combined
            .matched_settings
            .iter()
            .filter(|m| m.setting_id == "fpsMax")
            .collect();
        assert_eq!(fps_entries.len(), 1);
        assert_eq!(fps_entries[0].target_file, "machine_convars.vcfg");
        assert_eq!(fps_entries[0].imported_value, "300");
    }
    #[test]
    fn stock_keeps_in_game_changes_made_before_a_later_apply() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let (root, steam_roots, video_path, machine_path) = setup_userdata_fixture(&dir);
        let apply = |preset| {
            let targets = resolve_perf_targets(&DeadlockPerfConfig {
                preset,
                ..Default::default()
            })
            .unwrap();
            apply_perf_user_files(&data_dir, &root, &steam_roots, &targets).unwrap();
        };

        apply(DeadlockPerfPreset::Competitive);
        let edits = [
            (&video_path, "\"1920\"", "\"2560\""),
            (
                &machine_path,
                "\t\"convars\"\n\t{\n",
                "\t\"convars\"\n\t{\n\t\t\"volume\"\t\t\"0.4\"\n",
            ),
        ];
        let originals = [sample_video("\r\n"), sample_machine("\n")];
        for (path, from, to) in edits {
            let edited = fs::read_to_string(path).unwrap().replace(from, to);
            fs::write(path, edited).unwrap();
        }
        apply(DeadlockPerfPreset::CompetitivePlus);
        apply(DeadlockPerfPreset::Competitive);
        apply(DeadlockPerfPreset::Stock);

        for ((path, from, to), original) in edits.into_iter().zip(originals) {
            assert_eq!(
                fs::read_to_string(path).unwrap(),
                original.replace(from, to)
            );
        }

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_account_goes_back_to_its_own_original() {
        let dir = crate::test_temp_dir();
        let data_dir = dir.join("data");
        let (root, steam_one, video_one, machine_one) = setup_userdata_fixture(&dir.join("one"));
        let (_, steam_two, video_two, machine_two) = setup_userdata_fixture(&dir.join("two"));
        let files = [
            (&video_one, sample_video("\r\n")),
            (&machine_one, sample_machine("\n")),
            (
                &video_two,
                sample_video("\r\n").replace("\"1920\"", "\"2560\""),
            ),
            (
                &machine_two,
                sample_machine("\n").replace("\"400\"", "\"240\""),
            ),
        ];
        for (path, original) in &files {
            fs::write(path, original).unwrap();
        }
        let apply = |steam_roots: &[PathBuf], preset| {
            let targets = resolve_perf_targets(&DeadlockPerfConfig {
                preset,
                ..Default::default()
            })
            .unwrap();
            apply_perf_user_files(&data_dir, &root, steam_roots, &targets).unwrap();
        };

        apply(&steam_one, DeadlockPerfPreset::Competitive);
        apply(&steam_two, DeadlockPerfPreset::Competitive);
        apply(&steam_one, DeadlockPerfPreset::CompetitivePlus);
        apply(&steam_one, DeadlockPerfPreset::Stock);
        apply(&steam_two, DeadlockPerfPreset::Stock);

        for (path, original) in &files {
            assert_eq!(&fs::read_to_string(path).unwrap(), original);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
