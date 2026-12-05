//! Deadlock profile library, `gameinfo.gi` handling, addon VPK metadata,
//! launch options, and user `.cfg` projection.

pub mod gameinfo;
pub mod profiles;
pub mod vpk_meta;

use std::path::{Path, PathBuf};

use crate::game::GameId;
use crate::profile::ProfileError;
use crate::settings::{execs_data_dir, try_execs_data_dir};

pub use gameinfo::{
    has_addons_search_path, is_custom_gameinfo, parse_pgi_version, patch_addons_search_path,
    snapshot_stock_gameinfo, verify_custom_gameinfo_pgi, GameInfoCheck, GameInfoMode,
};
pub use profiles::{
    adopt_deadlock_live_gameinfo, adopt_deadlock_live_gameinfo_in,
    adopt_deadlock_steam_launch_options, adopt_deadlock_steam_launch_options_in,
    capture_deadlock_profile, capture_deadlock_profile_in, create_deadlock_profile,
    create_deadlock_profile_in, deadlock_launch_sync_status, deadlock_launch_sync_status_in,
    delete_deadlock_cfg_file, delete_deadlock_cfg_file_in, delete_deadlock_profile,
    delete_deadlock_profile_in, inspect_deadlock_mod_payload, install_deadlock_mod_bytes,
    install_deadlock_mod_bytes_in, install_deadlock_staged_vpks, install_deadlock_staged_vpks_in,
    load_deadlock_library, load_deadlock_library_in, load_deadlock_profile_detail,
    load_deadlock_profile_detail_in, read_deadlock_cfg_files, read_deadlock_cfg_files_in,
    remove_deadlock_mod, remove_deadlock_mod_in, rename_deadlock_profile,
    rename_deadlock_profile_in, reorder_deadlock_mods, reorder_deadlock_mods_in,
    reset_deadlock_profile_gameinfo_to_stock, reset_deadlock_profile_gameinfo_to_stock_in,
    save_deadlock_cfg_file, save_deadlock_cfg_file_in, set_deadlock_launch_options,
    set_deadlock_launch_options_in, set_deadlock_mod_enabled, set_deadlock_mod_enabled_in,
    switch_deadlock_profile, switch_deadlock_profile_in, DeadlockArchiveVpkEntry, DeadlockCfgFile,
    DeadlockLaunchSyncStatus, DeadlockLibrary, DeadlockModRecord, DeadlockModSource,
    DeadlockModView, DeadlockProfileDetail, DeadlockProfileSummary, DeadlockSetLaunchResult,
    DeadlockStagedVpk,
};
pub use vpk_meta::{
    compute_mod_conflicts, inspect_vpk_bytes, parse_mods_txt_titles, DeadlockModConflict,
    DeadlockVpkInfo,
};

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
