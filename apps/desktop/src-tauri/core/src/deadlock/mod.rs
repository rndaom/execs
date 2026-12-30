//! Deadlock profile library, `gameinfo.gi` handling, addon VPK metadata,
//! launch options, and user `.cfg` projection.

pub mod binds;
pub mod crosshair;
pub mod gameinfo;
mod gameinfo_edits;
pub mod gameplay;
mod hideout;
pub mod hitsounds;
pub mod hpbars;
pub mod importers;
pub mod kv;
pub mod kv3;
mod live_undo;
mod originals;
pub mod perf;
pub mod perf_mods;
pub mod profiles;
pub mod scene;
pub mod steam_files;
pub mod vpk_meta;
pub mod vsnd;

use std::path::{Path, PathBuf};

use crate::game::GameId;
use crate::profile::ProfileError;
use crate::settings::{execs_data_dir, try_execs_data_dir};

pub use binds::{
    apply_deadlock_keybinds_file, apply_deadlock_user_keys, inspect_binds_status,
    resolve_binds_archive_convars, validate_and_normalize_binds_config, DeadlockActionBind,
    DeadlockBindsConfig, DeadlockBindsStatus,
};
pub use crosshair::{
    apply_crosshair_hero_settings, apply_hero_settings_entries, inspect_crosshair_status,
    read_hero_settings_base_values, resolve_crosshair_archive_convars,
    resolve_crosshair_hero_settings_entries, validate_and_normalize_crosshair_config,
    DeadlockCrosshairConfig, DeadlockCrosshairStatus,
};
pub use gameinfo::{
    has_addons_search_path, has_execs_perf_marker, is_custom_gameinfo, parse_pgi_version,
    patch_addons_search_path, patch_gameinfo_convars, snapshot_stock_gameinfo, GameInfoCheck,
    GameInfoMode,
};
pub use gameinfo_edits::DeadlockGameinfoChange;
pub use gameplay::{
    inspect_gameplay_status, resolve_gameplay_archive_convars,
    resolve_gameplay_hero_settings_entries, resolve_gameplay_user_convars,
    validate_and_normalize_gameplay_config, DeadlockGameplayConfig, DeadlockGameplayStatus,
};
pub use hitsounds::{
    deadlock_mod_clip_wav, DeadlockHitsoundAssetInfo, DeadlockHitsoundConfig, DeadlockHitsoundSlot,
    DeadlockHitsoundSource, DeadlockHitsoundWaveform, EXECS_DEADLOCK_HITSOUNDS_MOD_ID,
};
pub use hpbars::{
    resolve_hp_bars_gameinfo_convars, validate_and_normalize_hp_bars_config, DeadlockCriticalPulse,
    DeadlockDamageTrailSpeed, DeadlockHeroNameMode, DeadlockHpBarConfig, DeadlockHpBarShape,
    DeadlockHpBarTickStyle, DeadlockHpValueMode, EXECS_DEADLOCK_HPBARS_FILE_NAME,
    EXECS_DEADLOCK_HPBARS_MOD_ID, EXECS_DEADLOCK_HPBARS_TITLE, UNIT_STATUS_VCSS_PATH,
};
pub use importers::{
    decode_mp1_share_code_json, detect_deadlock_external_managers,
    detect_deadlock_external_managers_in, inspect_deadlock_setup_path_in,
    inspect_deadlock_share_code, inspect_dmm_directory, inspect_grimoire_directory,
    inspect_mod_interchange_json, inspect_mp1_json, DeadlockExternalManagerKind,
    DeadlockImportCfgEntry, DeadlockImportGameBananaRef, DeadlockImportModEntry,
    DeadlockImportModStatus, DeadlockImportProfileOption, DeadlockImportSourceKind,
    DeadlockSetupImportReview, DeadlockSetupImportSelection, DeadlockSetupImportTarget,
    DeadlockStagedSetupImport, DetectedDeadlockManager, StagedImportModPayload,
};
pub use perf::{
    inspect_deadlock_config_import, resolve_perf_targets, DeadlockConfigImportReview,
    DeadlockImportedSetting, DeadlockParticlePruning, DeadlockPerfConfig, DeadlockPerfModsConfig,
    DeadlockPerfOverrides, DeadlockPerfPreset, DeadlockPerfStatus, HEALTH_BAR_TICKS_OFF,
};
pub use perf_mods::{
    build_perf_mod_vpk, DeadlockPerfModPack, EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID,
    EXECS_PERF_LOW_DETAIL_MAP_MOD_ID, EXECS_PERF_PARTICLES_MOD_ID, EXECS_PERF_SOUND_CAP_MOD_ID,
};
pub use profiles::{
    adopt_deadlock_steam_launch_options, adopt_deadlock_steam_launch_options_in,
    apply_deadlock_config_import, apply_deadlock_config_import_in,
    apply_deadlock_config_import_with_staged_vpks, apply_deadlock_setup_import,
    apply_deadlock_setup_import_in, capture_deadlock_profile, capture_deadlock_profile_in,
    clean_deadlock_video_dead_keys, clean_deadlock_video_dead_keys_in,
    cleanup_stale_deadlock_staging, cleanup_stale_deadlock_staging_in,
    create_deadlock_download_scratch, create_deadlock_download_scratch_in, create_deadlock_profile,
    create_deadlock_profile_in, deadlock_launch_sync_status, deadlock_launch_sync_status_in,
    delete_deadlock_cfg_file, delete_deadlock_cfg_file_in, delete_deadlock_profile,
    delete_deadlock_profile_in, finish_deadlock_change, finish_deadlock_change_in,
    import_deadlock_hitsound_audio, import_deadlock_hitsound_audio_in, import_deadlock_mod_clips,
    inspect_deadlock_config_import_for_profile, inspect_deadlock_config_import_for_profile_in,
    inspect_deadlock_hitsound_source, inspect_deadlock_hitsound_source_in,
    inspect_deadlock_mod_download, inspect_deadlock_mod_download_in, inspect_deadlock_mod_file,
    inspect_deadlock_mod_file_in, inspect_deadlock_mod_payload, inspect_deadlock_pack_archive,
    inspect_deadlock_pack_archive_in, install_deadlock_mod_bytes, install_deadlock_mod_bytes_in,
    install_deadlock_staged_vpks, install_deadlock_staged_vpks_in, is_deadlock_updating,
    load_deadlock_library, load_deadlock_library_in, load_deadlock_profile_detail,
    load_deadlock_profile_detail_in, read_deadlock_cfg_files, read_deadlock_cfg_files_in,
    rebuild_deadlock_perf_mods, rebuild_deadlock_perf_mods_in, refuse_inactive_deadlock_profile,
    refuse_inactive_deadlock_profile_in, remove_deadlock_mod, remove_deadlock_mod_in,
    rename_deadlock_profile, rename_deadlock_profile_in, render_deadlock_hitsound_preview_wav,
    render_deadlock_hitsound_preview_wav_in, repair_deadlock_gameinfo, repair_deadlock_gameinfo_in,
    reset_deadlock_profile_gameinfo_to_stock, reset_deadlock_profile_gameinfo_to_stock_in,
    restore_deadlock_gameinfo, restore_deadlock_gameinfo_in, save_deadlock_cfg_file,
    save_deadlock_cfg_file_in, set_deadlock_binds_config, set_deadlock_binds_config_in,
    set_deadlock_crosshair_config, set_deadlock_crosshair_config_in, set_deadlock_gameplay_config,
    set_deadlock_gameplay_config_in, set_deadlock_hitsounds_config,
    set_deadlock_hitsounds_config_in, set_deadlock_hpbars_config, set_deadlock_hpbars_config_in,
    set_deadlock_launch_options, set_deadlock_launch_options_in, set_deadlock_mods,
    set_deadlock_mods_in, set_deadlock_perf_config, set_deadlock_perf_config_in,
    switch_deadlock_profile, switch_deadlock_profile_in, take_in_deadlock_edits,
    take_in_deadlock_edits_in, DeadlockArchiveVpkEntry, DeadlockCfgFile, DeadlockDownloadScratch,
    DeadlockGameinfo, DeadlockGameinfoState, DeadlockKeptEdits, DeadlockKeptMods,
    DeadlockLaunchSyncStatus, DeadlockLibrary, DeadlockModRecord, DeadlockModSource,
    DeadlockModSwitch, DeadlockModView, DeadlockProfileDetail, DeadlockProfileSummary,
    DeadlockSetLaunchResult, DeadlockSetupImportCommit, DeadlockSetupImportResult,
    DeadlockStagedPackImport, DeadlockStagedSource, DeadlockStagedVpk, DeadlockVideoCleanupResult,
};
pub use vpk_meta::{
    check_mods_stock_layout_compatibility, compute_mod_conflicts, inspect_vpk_bytes,
    inspect_vpk_file, parse_mods_txt_titles, DeadlockLayoutIssue, DeadlockModConflict,
    DeadlockVpkInfo,
};
pub use vsnd::{mod_clips as deadlock_mod_clips, DeadlockHitsoundSlotKind};

/// Base storage folder for Deadlock (`<data dir>/deadlock`).
pub fn deadlock_data_dir(data_dir: &Path) -> PathBuf {
    GameId::Deadlock.data_dir(data_dir)
}

/// Default Deadlock data folder under the active user's execs data dir.
pub fn default_deadlock_data_dir() -> PathBuf {
    execs_data_dir()
}

pub fn try_default_deadlock_data_dir() -> Result<PathBuf, ProfileError> {
    try_execs_data_dir().map_err(ProfileError::Io)
}

pub fn deadlock_profiles_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("profiles")
}

pub fn deadlock_blobs_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("blobs")
}

pub fn deadlock_gameinfo_stock_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("gameinfo-stock")
}

pub fn deadlock_staging_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("staging")
}

pub fn citadel_dir(root: &Path) -> PathBuf {
    root.join("game").join("citadel")
}

pub fn live_gameinfo_path(root: &Path) -> PathBuf {
    citadel_dir(root).join("gameinfo.gi")
}

pub fn live_addons_dir(root: &Path) -> PathBuf {
    citadel_dir(root).join("addons")
}

pub fn live_cfg_dir(root: &Path) -> PathBuf {
    citadel_dir(root).join("cfg")
}
