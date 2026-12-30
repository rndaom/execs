pub mod absorb;
pub mod activity_log;
pub mod apply;
pub mod archive;
pub mod audio_decode;
pub mod blob;
mod cfg_layer;
pub mod cfg_script;
pub mod class_icons;
pub mod comfig;
pub mod comfig_move;
pub mod content_index;
pub mod crosshair;
pub mod custom_folders;
pub mod deadlock;
pub mod disk_space;
pub mod files_workspace;
pub mod finder;
pub mod first_run;
pub mod game;
pub mod game_resolution;
pub mod hash;
pub mod health;
pub mod hitsound;
pub mod hud;
pub mod hud_apply;
pub mod hud_backups;
mod hud_originals;
pub mod hud_previews;
pub mod hud_replaced;
pub mod hud_schema_compat;
pub mod hud_schema_index;
mod hud_text_edit;
pub mod ice;
pub mod inventory;
pub mod inventory_journal;
pub mod launch;
mod managed_cfg;
pub mod managed_upgrade;
pub use managed_cfg::ManagedCfgScope;
pub mod mdl;
pub mod mod_audit;
pub mod mod_import;
pub mod mods;
pub mod pack_pictures;
pub mod pcf;
pub mod preloader;
pub mod process_lock;
mod process_names;
pub mod profile;
pub mod profile_compare;
pub mod restore_points;
pub mod scene;
pub mod settings;
pub mod settings_copy;
pub mod steam_inf;
pub mod storage;
pub mod surface;
pub mod switch;
pub mod tidy_up;
pub mod uninstall;
pub mod vdf;
pub mod viewmodel;
pub mod viewmodel_activity;
pub mod viewmodel_full_mdl;
pub mod viewmodel_graph;
pub mod viewmodel_group_selection;
pub mod viewmodel_groups;
pub mod viewmodel_inspect;
pub mod viewmodel_items;
pub mod viewmodel_pose;
pub mod viewmodel_pose_values;
pub mod viewmodel_record_span;
pub mod viewmodel_rotation_values;
pub mod viewmodel_scripts;
pub mod viewmodel_selected_pack;
pub mod viewmodel_source;
pub mod viewmodel_transform_preflight;
pub mod viewmodel_vpk_candidate;
pub mod viewmodel_weapon_mdl;
pub mod viewmodel_weights;
pub mod vpk;
pub mod vtf_read;
pub mod wizard;
pub mod zip;

pub use absorb::{
    absorb_owned, absorb_packs, reopen_pack_change, resolve_pack_changes, write_config_cfg_dual,
    AbsorbDelta, AbsorbOwnedResult, PackChangesLeft, PackChoice, PackReviewRequest,
};
pub use apply::{
    get_active_profile_detail, profile_file_bytes_from, read_profile_file, write_managed_cfg,
    write_owned_file, ProfileDetail, ProfileFileContent,
};
pub use comfig::{
    apply_official_vpk_bytes, apply_official_vpk_bytes_to, import_comfig_custom,
    import_comfig_custom_to, official_download_urls, official_package_rel_paths, parse_modules_cfg,
    parse_setup_hook, read_active_comfig_state_from, read_comfig_state, read_comfig_state_from,
    serialize_modules_cfg, serialize_setup_hook, set_comfig_addons, set_comfig_addons_to,
    write_comfig_modules, write_comfig_modules_to, write_comfig_preset, write_comfig_preset_to,
    ComfigState,
};
pub use crosshair::{
    apply_crosshairs, extract_stock_crosshair_sprites, remove_crosshairs, stored_pack_crosshair,
    CrosshairAsset, CrosshairAssetFormat, StockCrosshairSprite,
};
pub use deadlock::{
    adopt_deadlock_steam_launch_options, apply_deadlock_config_import,
    apply_deadlock_config_import_with_staged_vpks, apply_deadlock_setup_import,
    capture_deadlock_profile, clean_deadlock_video_dead_keys, cleanup_stale_deadlock_staging,
    create_deadlock_download_scratch, create_deadlock_profile, deadlock_launch_sync_status,
    deadlock_mod_clip_wav, deadlock_mod_clips, delete_deadlock_cfg_file, delete_deadlock_profile,
    detect_deadlock_external_managers, finish_deadlock_change, import_deadlock_hitsound_audio,
    import_deadlock_mod_clips, inspect_deadlock_config_import_for_profile,
    inspect_deadlock_hitsound_source, inspect_deadlock_mod_download, inspect_deadlock_mod_file,
    inspect_deadlock_mod_payload, inspect_deadlock_pack_archive, inspect_deadlock_setup_path_in,
    inspect_deadlock_share_code, inspect_dmm_directory, inspect_grimoire_directory,
    install_deadlock_mod_bytes, install_deadlock_staged_vpks, is_deadlock_updating,
    load_deadlock_library, load_deadlock_profile_detail, read_deadlock_cfg_files,
    rebuild_deadlock_perf_mods, refuse_inactive_deadlock_profile, remove_deadlock_mod,
    rename_deadlock_profile, render_deadlock_hitsound_preview_wav, repair_deadlock_gameinfo,
    reset_deadlock_profile_gameinfo_to_stock, restore_deadlock_gameinfo, save_deadlock_cfg_file,
    set_deadlock_binds_config, set_deadlock_crosshair_config, set_deadlock_gameplay_config,
    set_deadlock_hitsounds_config, set_deadlock_hpbars_config, set_deadlock_launch_options,
    set_deadlock_mods, set_deadlock_perf_config, switch_deadlock_profile, take_in_deadlock_edits,
    DeadlockActionBind, DeadlockArchiveVpkEntry, DeadlockBindsConfig, DeadlockBindsStatus,
    DeadlockCfgFile, DeadlockConfigImportReview, DeadlockCriticalPulse, DeadlockCrosshairConfig,
    DeadlockCrosshairStatus, DeadlockDamageTrailSpeed, DeadlockDownloadScratch,
    DeadlockExternalManagerKind, DeadlockGameplayConfig, DeadlockGameplayStatus,
    DeadlockHeroNameMode, DeadlockHitsoundAssetInfo, DeadlockHitsoundConfig, DeadlockHitsoundSlot,
    DeadlockHitsoundSlotKind, DeadlockHitsoundSource, DeadlockHitsoundWaveform,
    DeadlockHpBarConfig, DeadlockHpBarShape, DeadlockHpBarTickStyle, DeadlockHpValueMode,
    DeadlockImportCfgEntry, DeadlockImportGameBananaRef, DeadlockImportModEntry,
    DeadlockImportModStatus, DeadlockImportProfileOption, DeadlockImportSourceKind,
    DeadlockImportedSetting, DeadlockKeptEdits, DeadlockLaunchSyncStatus, DeadlockLibrary,
    DeadlockModConflict, DeadlockModRecord, DeadlockModSource, DeadlockModSwitch, DeadlockModView,
    DeadlockParticlePruning, DeadlockPerfConfig, DeadlockPerfModsConfig, DeadlockPerfOverrides,
    DeadlockPerfPreset, DeadlockPerfStatus, DeadlockProfileDetail, DeadlockProfileSummary,
    DeadlockSetLaunchResult, DeadlockSetupImportCommit, DeadlockSetupImportResult,
    DeadlockSetupImportReview, DeadlockSetupImportSelection, DeadlockSetupImportTarget,
    DeadlockStagedPackImport, DeadlockStagedSetupImport, DeadlockStagedSource, DeadlockStagedVpk,
    DeadlockVideoCleanupResult, DetectedDeadlockManager, GameInfoCheck, GameInfoMode,
    StagedImportModPayload, EXECS_DEADLOCK_HITSOUNDS_MOD_ID, EXECS_DEADLOCK_HPBARS_MOD_ID,
    EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID, EXECS_PERF_LOW_DETAIL_MAP_MOD_ID,
    EXECS_PERF_PARTICLES_MOD_ID, EXECS_PERF_SOUND_CAP_MOD_ID, HEALTH_BAR_TICKS_OFF,
};
pub use finder::{
    discover_steam_roots, normalize_deadlock_root, normalize_tf2_root,
    read_deadlock_client_version, scan_deadlock_installs, scan_deadlock_installs_in,
    scan_tf2_installs, scan_tf2_installs_in, DeadlockInstall, DeadlockRootError, Tf2Install,
    Tf2RootError,
};
pub use first_run::{classify_first_run, FirstRunClass, FirstRunKind};
pub use game::GameId;
pub use hitsound::{
    apply_hitsounds, clamp_boost_db, extract_stock_hitsounds, inspect_hitsound_waveform,
    inspect_wav, prepare_hitsound_wav, prepare_hitsound_wav_boosted, prepare_hitsound_wav_shaped,
    preview_wav, remove_hitsounds, stored_hitsound, HitsoundChange, HitsoundEntry, HitsoundKind,
    HitsoundRecord, HitsoundSource, Tf2HitsoundWaveform, WavInfo, EXECS_HITSOUNDS_PACK,
    STOCK_HITSOUND_EFFECTS,
};
pub use hud::{
    apply_schema_options, apply_schema_options_to, catalog_cache_dir, catalog_entry_from_json,
    extract_hud_archive, extract_hud_zip, hud_id_from_name, hud_installed_with_options,
    hud_schema_view, hud_schema_view_to, hud_tree_from_dir, hud_ui_state, hud_zip_url,
    install_hud_pack, install_hud_pack_with_cfgs, load_catalog_cache_from,
    load_hud_tree_from_profile, match_hud_catalog, resolve_hud, save_catalog_cache_to,
    schema_index_entry_for, sync_hud_exec_lines, sync_hud_exec_lines_to, HudCatalogCache,
    HudCatalogEntry, HudInstallKind, HudStatus, HudTree, HudUiState,
};
pub use hud_apply::{
    apply_fitting_hud_options, apply_hud_options, apply_hud_options_for_layer, hud_cfg_path,
    hud_cfg_stem, parse_hud_schema, schema_view, schema_view_for_hud, unavailable_controls,
    HudSchema, HudSchemaView, HUD_CFG_PREFIX,
};
pub use hud_schema_index::{HudSchemaIndex, HudSchemaIndexEntry};
pub use launch::{
    get_profile_launch_options, launch_sync_status, recommended_launch_options,
    set_profile_launch_options, LaunchSyncStatus, LaunchWriteReason, SetLaunchResult,
};
pub use mods::{
    install_mod, mod_id_from_name, profile_particle_sources, remove_mod, ModBatchBudget,
    ModContent, ModRecord, ModSource, ParticleSource,
};
pub use process_lock::{
    is_deadlock_running, is_game_running, is_tf2_running, os_description,
    refuse_if_deadlock_running, refuse_if_game_running, refuse_if_running, refuse_if_running_among,
    write_lock_status, write_lock_status_for, WriteLock, WriteLockError,
};
pub use profile::{
    init_library, load_library, load_manifest, profile_mutation_status_to, profiles_dir,
    recover_all_profile_mutations_to, save_current_as, CrosshairRecord, HudRecord, HudSource,
    ProfileError, ProfileFile, ProfileLibrary, ProfileMutationRecoveryState, ProfileSummary,
    ViewmodelBuildCatalog, ViewmodelBuildChoice, ViewmodelBuildRecipe, ViewmodelHideMode,
    ViewmodelRecord, ViewmodelSource, ViewmodelSourceFingerprint, VIEWMODEL_BUILD_RECIPE_SCHEMA,
};
pub use settings::{
    active_game_from, execs_data_dir, remember_deadlock_root, remember_deadlock_root_to,
    remember_tf2_root, remember_tf2_root_to, remembered_deadlock_root,
    remembered_deadlock_root_from, remembered_tf2_root, remembered_tf2_root_from,
    set_active_game_to, settings_file, try_execs_data_dir, unavailable_deadlock_root,
    unavailable_deadlock_root_from, unavailable_tf2_root, unavailable_tf2_root_from, Settings,
};
pub use surface::{inventory_live_surface, CfgLayer, LiveInventory};
pub use switch::{switch_profile, switch_profile_with_progress, SwitchProgress, SwitchStep};
pub use viewmodel::{
    ensure_profile_preload, import_viewmodel_vpk, profile_has_preload,
    remove_profile_preload_if_unused, remove_viewmodels, set_profile_preload,
    set_viewmodel_preload,
};
pub use wizard::{
    download_urls_for_spec, materialize_wizard_profile, required_wizard_assets, ComfigPreset,
    GitHubAsset, GitHubRelease, OfficialAddon, StartFrom, WizardAsset, WizardResult, WizardSpec,
};
pub use zip::{
    export_profile, export_profile_reviewed, export_profile_to, import_profile,
    import_profile_from, import_reviewed_profile, inspect_profile_export, inspect_profile_import,
    safe_zip_file_name, ProfileExportReview, ProfileImportReview,
};

#[cfg(test)]
pub(crate) fn test_temp_dir() -> std::path::PathBuf {
    use std::sync::atomic::AtomicU64;
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let prefix = format!("execs-core-{}", std::process::id());
    create_test_temp_dir_in(&std::env::temp_dir(), &prefix, &NEXT)
}

#[cfg(test)]
fn create_test_temp_dir_in(
    parent: &std::path::Path,
    prefix: &str,
    next: &std::sync::atomic::AtomicU64,
) -> std::path::PathBuf {
    use std::sync::atomic::Ordering;

    loop {
        let dir = parent.join(format!("{prefix}-{}", next.fetch_add(1, Ordering::Relaxed)));
        match std::fs::create_dir(&dir) {
            Ok(()) => return dir,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("Could not create test directory {}: {err}", dir.display()),
        }
    }
}

#[cfg(test)]
#[test]
fn test_temp_dir_never_reuses_an_existing_counter_path() {
    use std::sync::atomic::AtomicU64;

    let parent = test_temp_dir();
    let stale = parent.join("fixture-0");
    std::fs::create_dir(&stale).unwrap();
    std::fs::write(stale.join("sentinel"), b"older test run").unwrap();

    let next = AtomicU64::new(0);
    let fresh = create_test_temp_dir_in(&parent, "fixture", &next);
    assert_eq!(fresh, parent.join("fixture-1"));
    assert!(fresh.read_dir().unwrap().next().is_none());
    assert_eq!(
        std::fs::read(stale.join("sentinel")).unwrap(),
        b"older test run"
    );
}

#[cfg(test)]
mod contracts;
#[cfg(test)]
mod power_cut;
