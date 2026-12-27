//! Incremental apply of one owned file to the library and, if active, live TF2.

use std::path::{Path, PathBuf};

#[cfg(test)]
use std::fs;

use serde::{Deserialize, Serialize};

use crate::absorb::{set_cloud_sync_pending, write_config_cfg_dual_to};
use crate::blob::blob_path;
use crate::finder::discover_steam_roots;
use crate::hash::{read_small_file_bounded, MAX_CFG_FILE_BYTES};
use crate::managed_cfg::{ensure_exec as ensure_managed_exec, merge_scope, ManagedCfgScope};
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::profile::{
    exclusive_file_path, is_profile_ownable_rel_path, load_library_from, load_manifest,
    mutate_profile_files_to, normalize_rel_path, profiles_dir, CrosshairRecord, FileSource,
    FileStorage, HudRecord, ProfileError, ProfileFile, ProfileLiveProjection, ViewmodelRecord,
};
use crate::surface::CfgLayer;

pub(crate) const CONFIG_CFG: &str = "tf/cfg/config.cfg";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDetail {
    pub id: String,
    pub name: String,
    pub launch_options: String,
    pub layer: CfgLayer,
    pub files: Vec<ProfileFile>,
    /// Validated HUD roots retained in the library; only selected_hud_root is projected.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hud_roots: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_hud_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hud: Option<HudRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crosshair: Option<CrosshairRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewmodel: Option<ViewmodelRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hitsound: Option<crate::hitsound::HitsoundRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mods: Vec<crate::mods::ModRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFileContent {
    pub path: String,
    pub text: Option<String>,
    pub sha256: String,
    pub binary: bool,
}

#[derive(Debug, Clone, Default)]
pub struct WriteOwnedOptions<'a> {
    pub steam_roots: Option<&'a [PathBuf]>,
}

pub use crate::profile::is_file_safe_rel_path;

pub use crate::cfg_layer::cfg_layer_from_manifest;

pub fn detail_from_manifest(
    profiles_dir: &Path,
    manifest: &crate::profile::ProfileManifest,
) -> Result<ProfileDetail, ProfileError> {
    Ok(ProfileDetail {
        id: manifest.id.clone(),
        name: manifest.name.clone(),
        launch_options: manifest.launch_options.clone(),
        layer: cfg_layer_from_manifest(profiles_dir, manifest)?,
        files: manifest.files.clone(),
        hud_roots: crate::hud::manifest_hud_packs(manifest),
        selected_hud_root: crate::hud::selected_hud_pack(manifest),
        hud: manifest.hud.clone(),
        crosshair: manifest.crosshair.clone(),
        viewmodel: manifest.viewmodel.clone(),
        hitsound: manifest.hitsound.clone(),
        mods: manifest.mods.clone(),
    })
}

pub fn get_active_profile_detail(tf2_root: &Path) -> Result<Option<ProfileDetail>, ProfileError> {
    get_active_profile_detail_from(&profiles_dir(), tf2_root)
}

pub fn get_active_profile_detail_from(
    profiles_dir: &Path,
    tf2_root: &Path,
) -> Result<Option<ProfileDetail>, ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    let Some(id) = library.active_profile_id else {
        return Ok(None);
    };
    Ok(Some(profile_detail_from(profiles_dir, &id)?))
}

pub fn list_profile_files_from(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<Vec<ProfileFile>, ProfileError> {
    let _ = load_library_from(profiles_dir, Some(tf2_root))?;
    Ok(load_manifest(profiles_dir, profile_id)?.files)
}

/// Raw bytes of one file a profile owns, straight from its manifest source
/// (exclusive tree or shared blob). Unlike [`read_profile_file`] this never
/// lossily decodes, so callers that copy a file verbatim get exactly the bytes.
pub fn profile_file_bytes_from(
    profiles_dir: &Path,
    profile_id: &str,
    rel_path: &str,
) -> Result<Vec<u8>, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let file = manifest
        .files
        .iter()
        .find(|file| file.path == rel_path)
        .ok_or(ProfileError::InvalidPath)?;
    let source = manifest_source_path(profiles_dir, &manifest.id, file)?;
    read_small_file_bounded(&source, MAX_CFG_FILE_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

pub fn read_profile_file(
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
) -> Result<ProfileFileContent, ProfileError> {
    read_profile_file_from(&profiles_dir(), tf2_root, profile_id, rel_path)
}

pub fn read_profile_file_from(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
) -> Result<ProfileFileContent, ProfileError> {
    let _ = load_library_from(profiles_dir, Some(tf2_root))?;
    let path = checked_owned_path(rel_path)?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let file = manifest
        .files
        .iter()
        .find(|file| file.path == path)
        .ok_or(ProfileError::InvalidPath)?;
    let source = manifest_source_path(profiles_dir, &manifest.id, file)?;
    let bytes = read_small_file_bounded(&source, MAX_CFG_FILE_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let text = String::from_utf8(bytes.clone()).ok();
    Ok(ProfileFileContent {
        path,
        binary: text.is_none(),
        text,
        sha256: file.sha256.clone(),
    })
}

pub fn write_owned_file(
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
) -> Result<ProfileDetail, ProfileError> {
    write_owned_file_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        rel_path,
        bytes,
        live_process_names(),
        WriteOwnedOptions::default(),
    )
}

pub fn write_owned_file_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    running_names: I,
    options: WriteOwnedOptions<'_>,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    write_owned_file_checked_to(
        profiles_dir,
        tf2_root,
        profile_id,
        rel_path,
        bytes,
        running_names,
        options,
        None,
    )
}

/// Files supplies its source precondition at the final pre-publication boundary.
#[allow(clippy::too_many_arguments)]
pub(crate) fn write_owned_file_checked_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    running_names: I,
    options: WriteOwnedOptions<'_>,
    precommit: Option<&dyn Fn() -> Result<(), ProfileError>>,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|name| name.as_ref().to_string())
        .collect();
    let path = checked_owned_path(rel_path)?;
    refuse_if_running_among(&running)?;
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    let active = library.active_profile_id.as_deref() == Some(profile_id);
    let config_needs_cloud = active && path == CONFIG_CFG;
    let crosshair_cfg_edit = if path.eq_ignore_ascii_case("tf/cfg/execs_gameplay.cfg")
        || path.eq_ignore_ascii_case("tf/cfg/overrides/execs_gameplay.cfg")
    {
        let manifest = load_manifest(profiles_dir, profile_id)?;
        let old = match manifest.files.iter().find(|file| file.path == path) {
            Some(file) => read_small_file_bounded(
                &manifest_source_path(profiles_dir, profile_id, file)?,
                MAX_CFG_FILE_BYTES,
            )
            .map_err(|error| ProfileError::Io(error.to_string()))?,
            None => Vec::new(),
        };
        gameplay_crosshair_values_changed(&old, bytes)
    } else {
        false
    };
    let before_comfig = if [crate::comfig::SETUP_HOOK, crate::comfig::MODULES_CFG].contains(&&*path)
    {
        let manifest = load_manifest(profiles_dir, profile_id)?;
        crate::comfig_move::before_comfig_now(profiles_dir, tf2_root, &manifest, active)
    } else {
        None
    };
    let puts = [(path, FileSource::Bytes(bytes))];
    let manifest = crate::profile::mutate_profile_files_checked_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &[],
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            if config_needs_cloud {
                manifest.cloud_sync_pending = true;
            }
            if before_comfig.is_some() {
                manifest.before_comfig = before_comfig;
            }
            if crosshair_cfg_edit {
                if let Some(record) = manifest.crosshair.as_mut() {
                    record.source_changed = true;
                }
            }
            Ok(())
        },
        precommit,
    )?;

    if config_needs_cloud {
        sync_config_cloud(
            profiles_dir,
            tf2_root,
            profile_id,
            bytes,
            options.steam_roots,
        );
        return profile_detail_from(profiles_dir, profile_id);
    }
    detail_from_manifest(profiles_dir, &manifest)
}

/// Write the Steam Cloud twin of a `config.cfg` that a profile transaction just
/// committed with `cloud_sync_pending` set.
pub(crate) fn sync_config_cloud(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    bytes: &[u8],
    steam_roots: Option<&[PathBuf]>,
) {
    let roots = match steam_roots {
        Some(roots) => roots.to_vec(),
        None => discover_steam_roots(),
    };
    if write_config_cfg_dual_to(tf2_root, bytes, &roots).is_ok() {
        // Both authoritative local copies are already committed. Failure
        // to clear this retry bit must not turn a successful Save into a
        // misleading rollback error; absorb will retry idempotently.
        let _ = set_cloud_sync_pending(
            profiles_dir,
            tf2_root,
            profile_id,
            false,
            &live_process_names(),
        );
    }
}

pub(crate) fn gameplay_crosshair_values_changed(old: &[u8], new: &[u8]) -> bool {
    [
        "cl_crosshair_file",
        "cl_crosshair_scale",
        "cl_crosshair_red",
        "cl_crosshair_green",
        "cl_crosshair_blue",
    ]
    .into_iter()
    .any(|key| crate::managed_cfg::scalar(old, key) != crate::managed_cfg::scalar(new, key))
}

pub fn write_managed_cfg(
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    scope: Option<ManagedCfgScope>,
) -> Result<ProfileDetail, ProfileError> {
    write_scoped_managed_cfg_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        rel_path,
        bytes,
        scope,
        live_process_names(),
    )
}

/// Caller serializes this entire read/merge/commit with profile switches.
pub fn write_managed_cfg_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    write_scoped_managed_cfg_to(
        profiles_dir,
        tf2_root,
        profile_id,
        rel_path,
        bytes,
        None,
        running_names,
    )
}

pub fn write_scoped_managed_cfg_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    scope: Option<ManagedCfgScope>,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|s| s.as_ref().to_owned())
        .collect();
    refuse_if_running_among(&running)?;
    let prepared =
        prepare_managed_cfg_to(profiles_dir, tf2_root, profile_id, rel_path, bytes, scope)?;
    let cfg = prepared.cfg;
    let puts = [
        (rel_path.to_owned(), FileSource::Bytes(&cfg)),
        (prepared.auto_path, FileSource::Bytes(&prepared.auto)),
    ];
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &[],
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            if matches!(scope, Some(ManagedCfgScope::Crosshair)) {
                if let Some(record) = &mut manifest.crosshair {
                    let scale = crate::managed_cfg::scalar(&cfg, "cl_crosshair_scale")
                        .and_then(|v| v.parse().ok());
                    if record.inactive {
                        record.stock = Some(crate::profile::CrosshairStockSettings {
                            file: crate::managed_cfg::scalar(&cfg, "cl_crosshair_file")
                                .unwrap_or_default(),
                            scale: scale.unwrap_or(32),
                        });
                    } else {
                        record.scale = scale;
                        let rgb: Option<Vec<u8>> = [
                            "cl_crosshair_red",
                            "cl_crosshair_green",
                            "cl_crosshair_blue",
                        ]
                        .into_iter()
                        .map(|key| {
                            crate::managed_cfg::scalar(&cfg, key).and_then(|v| v.parse().ok())
                        })
                        .collect();
                        if let Some(rgb) = rgb {
                            record.color = Some([rgb[0], rgb[1], rgb[2]]);
                        }
                    }
                }
            }
            Ok(())
        },
    )?;
    detail_from_manifest(profiles_dir, &manifest)
}

pub(crate) struct PreparedManagedCfg {
    pub cfg: Vec<u8>,
    pub auto_path: String,
    pub auto: Vec<u8>,
}

/// Validate and merge a scoped settings write without publishing it. Related
/// files (such as the Sounds pane's WAVs) can join the same profile journal.
pub(crate) fn prepare_managed_cfg_to(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
    scope: Option<ManagedCfgScope>,
) -> Result<PreparedManagedCfg, ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    if library.active_profile_id.as_deref() != Some(profile_id) {
        return Err(ProfileError::UnknownProfile);
    }
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let layer = cfg_layer_from_manifest(profiles_dir, &manifest)?;
    if crate::surface::inventory_live_surface_for_absorb(tf2_root, None)?.layer != layer {
        return Err(ProfileError::Io(
            "TF2's cfg loader changed. Update the profile from disk before saving settings.".into(),
        ));
    }
    let prefix = match layer {
        CfgLayer::Comfig => "overrides/",
        CfgLayer::Vanilla => "",
    };
    let stems = ["execs_binds", "execs_gameplay"];
    if !stems
        .iter()
        .any(|stem| rel_path == format!("tf/cfg/{prefix}{stem}.cfg"))
    {
        return Err(ProfileError::ForbiddenPath(rel_path.to_owned()));
    }
    let auto_path = format!("tf/cfg/{prefix}autoexec.cfg");
    if scope.is_some() && rel_path != format!("tf/cfg/{prefix}execs_gameplay.cfg") {
        return Err(ProfileError::InvalidPath);
    }
    let cfg = if let Some(scope) = scope {
        let existing = current_managed_bytes(profiles_dir, tf2_root, &manifest, rel_path)?;
        merge_scope(&existing, bytes, scope)?
    } else {
        bytes.to_vec()
    };
    if matches!(scope, Some(ManagedCfgScope::Crosshair)) {
        if manifest
            .crosshair
            .as_ref()
            .is_some_and(|record| !record.inactive)
            && crate::managed_cfg::scalar(&cfg, "cl_crosshair_file")
                .is_some_and(|file| !file.is_empty())
        {
            return Err(ProfileError::Io(
                "Switch to In-game before selecting an in-game crosshair.".into(),
            ));
        }
        // Without a line, TF2 keeps the size in config.cfg.
        let scale = crate::managed_cfg::scalar(&cfg, "cl_crosshair_scale");
        let fits = |value: String| value.parse().is_ok_and(|v: u32| (16..=64).contains(&v));
        if scale.is_some_and(|value| !fits(value)) {
            return Err(ProfileError::Io("Crosshair size must be 16–64.".into()));
        }
    }
    let mut merged = current_managed_bytes(profiles_dir, tf2_root, &manifest, &auto_path)?;
    crate::managed_cfg::validate_quotes(&merged)?;
    for stem in stems {
        let path = format!("tf/cfg/{prefix}{stem}.cfg");
        if path == rel_path || manifest.files.iter().any(|file| file.path == path) {
            merged = ensure_managed_exec(&merged, prefix, stem);
        }
    }
    if merged.len() > MAX_CFG_FILE_BYTES || cfg.len() > MAX_CFG_FILE_BYTES {
        return Err(ProfileError::Io(
            "Managed cfg exceeds the cfg size limit.".into(),
        ));
    }
    Ok(PreparedManagedCfg {
        cfg,
        auto_path,
        auto: merged,
    })
}

pub(crate) fn current_managed_bytes(
    profiles_dir: &Path,
    tf2_root: &Path,
    manifest: &crate::profile::ProfileManifest,
    auto_path: &str,
) -> Result<Vec<u8>, ProfileError> {
    let live = tf2_root.join(auto_path);
    // Preserve edits made outside the app since absorb last ran, including
    // non-UTF8 comments. A missing live file falls back to the owned copy.
    let existing = match std::fs::symlink_metadata(&live) {
        Ok(_) => {
            crate::hash::validate_file_within(tf2_root, &live)
                .map_err(|e| ProfileError::Io(e.to_string()))?;
            read_small_file_bounded(&live, MAX_CFG_FILE_BYTES)
                .map_err(|e| ProfileError::Io(e.to_string()))?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if manifest.files.iter().any(|file| file.path == auto_path) {
                profile_file_bytes_from(profiles_dir, &manifest.id, auto_path)?
            } else {
                Vec::new()
            }
        }
        Err(e) => return Err(ProfileError::Io(e.to_string())),
    };
    Ok(existing)
}

fn profile_detail_from(
    profiles_dir: &Path,
    profile_id: &str,
) -> Result<ProfileDetail, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    detail_from_manifest(profiles_dir, &manifest)
}

/// Where the library keeps one manifest file: the profile's exclusive tree or
/// the shared blob store. `Err` means the library copy is gone.
pub(crate) fn manifest_source_path(
    profiles_dir: &Path,
    profile_id: &str,
    file: &ProfileFile,
) -> Result<PathBuf, ProfileError> {
    if !is_profile_ownable_rel_path(&file.path) {
        return Err(ProfileError::ForbiddenPath(file.path.clone()));
    }
    let path = match file.storage {
        FileStorage::Shared => blob_path(profiles_dir, &file.sha256),
        FileStorage::Exclusive => exclusive_file_path(profiles_dir, profile_id, &file.path),
    };
    if crate::hash::validate_file_within(profiles_dir, &path).is_err() {
        return Err(ProfileError::Io(format!(
            "Profile file missing: {}",
            file.path
        )));
    }
    Ok(path)
}

fn checked_owned_path(path: &str) -> Result<String, ProfileError> {
    let path = normalize_rel_path(path)?;
    if !is_profile_ownable_rel_path(&path) {
        return Err(ProfileError::ForbiddenPath(path));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{create_profile_record_to, set_active_profile_to};
    use crate::test_temp_dir;

    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    fn unlocked() -> impl Iterator<Item = &'static str> {
        None::<&str>.into_iter()
    }

    fn tf2_name() -> &'static str {
        if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        }
    }

    fn tf2_root(dir: &Path) -> PathBuf {
        let root = dir.join("Team Fortress 2");
        fs::create_dir_all(root.join("tf").join("cfg")).unwrap();
        fs::create_dir_all(root.join("tf").join("custom")).unwrap();
        fs::write(root.join("tf/steam.inf"), "appID=440\n").unwrap();
        root
    }

    #[test]
    fn files_gameplay_edit_marks_crosshair_source_only_when_crosshair_values_change() {
        let dir = test_temp_dir();
        let profiles = dir.join("profiles");
        let root = tf2_root(&dir);
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = &library.profiles[0].id;
        set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
        let path = "tf/cfg/execs_gameplay.cfg";
        write_owned_file_to(
            &profiles,
            &root,
            id,
            path,
            b"fov_desired 90\ncl_crosshair_scale 32\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        crate::profile::mutate_profile_files_to(
            &profiles,
            &root,
            id,
            &[],
            &[],
            ProfileLiveProjection::LibraryOnly,
            unlocked(),
            |manifest| {
                manifest.crosshair = Some(
                    serde_json::from_str(
                        r#"{"id":"execs-crosshairs","shape":"cross","assignments":{}}"#,
                    )
                    .unwrap(),
                );
                Ok(())
            },
        )
        .unwrap();
        let unchanged = write_owned_file_to(
            &profiles,
            &root,
            id,
            path,
            b"fov_desired 100\ncl_crosshair_scale 32\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert!(!unchanged.crosshair.unwrap().source_changed);
        let changed = write_owned_file_to(
            &profiles,
            &root,
            id,
            path,
            b"fov_desired 100\ncl_crosshair_scale 40\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert!(changed.crosshair.unwrap().source_changed);
        cleanup(&dir);
    }

    #[test]
    fn managed_cfg_merges_both_orders_and_preserves_latest_live_autoexec() {
        for comfig in [false, true] {
            for order in [
                ["execs_binds", "execs_gameplay"],
                ["execs_gameplay", "execs_binds"],
            ] {
                let dir = test_temp_dir();
                let profiles = dir.join("profiles");
                let root = tf2_root(&dir);
                let library =
                    create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
                let id = &library.profiles[0].id;
                set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
                if comfig {
                    crate::cfg_layer::install_test_base(&profiles, &root, id);
                }
                let prefix = if comfig { "overrides/" } else { "" };
                let auto = format!("tf/cfg/{prefix}autoexec.cfg");
                write_owned_file_to(
                    &profiles,
                    &root,
                    id,
                    &auto,
                    b"echo old\n",
                    unlocked(),
                    WriteOwnedOptions::default(),
                )
                .unwrap();
                let custom = b"exec hud/settings\r\n// custom \xff\r\necho newest\r\n\r\n";
                fs::write(root.join(&auto), custom).unwrap();
                for stem in order {
                    write_managed_cfg_to(
                        &profiles,
                        &root,
                        id,
                        &format!("tf/cfg/{prefix}{stem}.cfg"),
                        b"echo saved\n",
                        unlocked(),
                    )
                    .unwrap();
                }
                let result = fs::read(root.join(&auto)).unwrap();
                assert!(result.starts_with(custom));
                for stem in order {
                    let line = format!("exec {prefix}{stem} // execs:managed\n");
                    assert!(result.windows(line.len()).any(|w| w == line.as_bytes()));
                }
                assert_eq!(
                    profile_file_bytes_from(&profiles, id, &auto).unwrap(),
                    result
                );
                cleanup(&dir);
            }
        }
    }

    #[test]
    fn managed_cfg_refuses_stale_profile_layer_and_partial_write() {
        let dir = test_temp_dir();
        let profiles = dir.join("profiles");
        let root = tf2_root(&dir);
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = &library.profiles[0].id;
        let path = "tf/cfg/execs_binds.cfg";
        assert!(write_managed_cfg_to(&profiles, &root, id, path, b"new", unlocked()).is_err());
        set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
        assert!(write_managed_cfg_to(
            &profiles,
            &root,
            id,
            "tf/cfg/overrides/execs_binds.cfg",
            b"new",
            unlocked()
        )
        .is_err());
        assert!(write_managed_cfg_to(&profiles, &root, id, path, b"new", [tf2_name()]).is_err());
        fs::create_dir(root.join("tf/cfg/autoexec.cfg")).unwrap();
        assert!(write_managed_cfg_to(&profiles, &root, id, path, b"new", unlocked()).is_err());
        assert!(!root.join(path).exists());
        assert!(load_manifest(&profiles, id).unwrap().files.is_empty());
        cleanup(&dir);
    }

    #[test]
    fn scoped_managed_writes_merge_latest_sibling_settings_in_both_orders() {
        for scopes in [
            [
                ManagedCfgScope::Gameplay,
                ManagedCfgScope::Crosshair,
                ManagedCfgScope::Sounds,
                ManagedCfgScope::Viewmodels,
            ],
            [
                ManagedCfgScope::Viewmodels,
                ManagedCfgScope::Sounds,
                ManagedCfgScope::Crosshair,
                ManagedCfgScope::Gameplay,
            ],
        ] {
            let dir = test_temp_dir();
            let profiles = dir.join("profiles");
            let root = tf2_root(&dir);
            let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
            let id = &library.profiles[0].id;
            set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
            let path = "tf/cfg/execs_gameplay.cfg";
            for scope in scopes {
                let submitted = match scope {
                    ManagedCfgScope::Gameplay => {
                        b"fov_desired 90; cl_crosshair_scale 1; tf_dingaling_volume 1; viewmodel_fov 1".as_slice()
                    }
                    ManagedCfgScope::Crosshair => {
                        b"fov_desired 10; cl_crosshair_scale 50; tf_dingaling_volume 1; viewmodel_fov 1".as_slice()
                    }
                    ManagedCfgScope::Sounds => {
                        b"fov_desired 10; cl_crosshair_scale 1; tf_dingaling_volume 0.5; viewmodel_fov 1".as_slice()
                    }
                    ManagedCfgScope::Viewmodels => {
                        b"fov_desired 10; cl_crosshair_scale 1; tf_dingaling_volume 1; viewmodel_fov 70".as_slice()
                    }
                };
                write_scoped_managed_cfg_to(
                    &profiles,
                    &root,
                    id,
                    path,
                    submitted,
                    Some(scope),
                    unlocked(),
                )
                .unwrap();
            }
            let result = fs::read_to_string(root.join(path)).unwrap();
            assert_eq!(result.lines().count(), 4);
            assert!(result.contains("viewmodel_fov 70\n"));
            assert!(result.contains("fov_desired 90\n"));
            assert!(result.contains("cl_crosshair_scale 50\n"));
            assert!(result.contains("tf_dingaling_volume 0.5\n"));
            assert_eq!(
                profile_file_bytes_from(&profiles, id, path).unwrap(),
                result.as_bytes()
            );
            cleanup(&dir);
        }
    }

    #[test]
    fn managed_exec_migrates_only_its_line_and_preserves_user_bytes() {
        let old =
            b"exec execs_binds // execs:managed\r\nexec hud\r\necho \"exec execs_binds\"\r\n  \r\n";
        assert_eq!(ensure_managed_exec(old, "overrides/", "execs_binds"), b"exec overrides/execs_binds // execs:managed\r\nexec hud\r\necho \"exec execs_binds\"\r\n  \r\n");
        let user = b"exec \"overrides/execs_binds.cfg\"; exec hud // user\n\n";
        assert_eq!(ensure_managed_exec(user, "overrides/", "execs_binds"), user);
    }

    #[test]
    fn managed_cfg_rolls_back_both_files_after_partial_live_projection() {
        let dir = test_temp_dir();
        let profiles = dir.join("profiles");
        let root = tf2_root(&dir);
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = &library.profiles[0].id;
        set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
        let path = "tf/cfg/execs_binds.cfg";
        let auto = "tf/cfg/autoexec.cfg";
        write_owned_file_to(
            &profiles,
            &root,
            id,
            path,
            b"old",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        write_owned_file_to(
            &profiles,
            &root,
            id,
            auto,
            b"exec hud\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        let before = load_manifest(&profiles, id).unwrap();
        let live_cfg = root.join(path);
        let fired = std::rc::Rc::new(std::cell::Cell::new(false));
        let sampled = fired.clone();
        let result = crate::profile::with_profile_process_sampler(
            move || {
                if fs::read(&live_cfg).ok().as_deref() == Some(b"new") && !sampled.replace(true) {
                    vec![tf2_name().to_owned()]
                } else {
                    Vec::new()
                }
            },
            || write_managed_cfg_to(&profiles, &root, id, path, b"new", unlocked()),
        );
        assert!(result.is_err());
        assert!(fired.get());
        assert_eq!(fs::read(root.join(path)).unwrap(), b"old");
        assert_eq!(fs::read(root.join(auto)).unwrap(), b"exec hud\n");
        assert_eq!(
            profile_file_bytes_from(&profiles, id, path).unwrap(),
            b"old"
        );
        assert_eq!(
            profile_file_bytes_from(&profiles, id, auto).unwrap(),
            b"exec hud\n"
        );
        assert_eq!(load_manifest(&profiles, id).unwrap(), before);
        cleanup(&dir);
    }

    #[test]
    fn file_safe_paths_reject_user_and_official() {
        assert!(is_file_safe_rel_path("tf/cfg/overrides/autoexec.cfg"));
        assert!(is_file_safe_rel_path("tf/cfg/config.cfg"));
        assert!(is_file_safe_rel_path("tf/custom/hud/info.vdf"));
        assert!(!is_file_safe_rel_path("tf/cfg/user/autoexec.cfg"));
        assert!(!is_file_safe_rel_path("tf/steam.inf"));
        assert!(!is_file_safe_rel_path("tf/cfg/gameinfo.txt"));
        assert!(!is_file_safe_rel_path("tf/tf2_misc_dir.vpk"));
        assert!(!is_file_safe_rel_path("../tf/cfg/autoexec.cfg"));
    }

    #[test]
    fn writes_library_and_live_when_active() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();

        let detail = write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/overrides/autoexec.cfg",
            b"fov_desired 90\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert_eq!(detail.layer, CfgLayer::Vanilla);
        assert_eq!(detail.files[0].path, "tf/cfg/overrides/autoexec.cfg");
        assert_eq!(
            fs::read_to_string(root.join("tf/cfg/overrides/autoexec.cfg")).unwrap(),
            "fov_desired 90\n"
        );
        let read =
            read_profile_file_from(&profiles, &root, &id, "tf/cfg/overrides/autoexec.cfg").unwrap();
        assert_eq!(read.text.as_deref(), Some("fov_desired 90\n"));
        assert!(!read.binary);
        cleanup(&dir);
    }

    #[test]
    fn profile_file_read_refuses_oversized_sparse_payload() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = library.profiles[0].id.clone();
        let rel = "tf/cfg/oversized.cfg";
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            rel,
            b"small",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        let payload = exclusive_file_path(&profiles, &id, rel);
        fs::OpenOptions::new()
            .write(true)
            .open(&payload)
            .unwrap()
            .set_len(MAX_CFG_FILE_BYTES as u64 + 1)
            .unwrap();

        assert!(matches!(
            read_profile_file_from(&profiles, &root, &id, rel),
            Err(ProfileError::Io(_))
        ));
        assert!(matches!(
            profile_file_bytes_from(&profiles, &id, rel),
            Err(ProfileError::Io(_))
        ));
        cleanup(&dir);
    }

    #[test]
    fn inactive_profile_does_not_write_live() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();

        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/autoexec.cfg",
            b"bind w +forward\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert!(!root.join("tf/cfg/autoexec.cfg").is_file());
        assert_eq!(
            read_profile_file_from(&profiles, &root, &id, "tf/cfg/autoexec.cfg")
                .unwrap()
                .text
                .as_deref(),
            Some("bind w +forward\n")
        );
        cleanup(&dir);
    }

    #[test]
    fn refuses_forbidden_and_game_running() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();

        let forbidden = write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/steam.inf",
            b"appID=440\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap_err();
        assert!(matches!(forbidden, ProfileError::ForbiddenPath(_)));

        let locked = write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/autoexec.cfg",
            b"echo hi\n",
            [tf2_name()],
            WriteOwnedOptions::default(),
        )
        .unwrap_err();
        assert!(matches!(locked, ProfileError::GameRunning));
        cleanup(&dir);
    }

    #[test]
    fn dual_writes_config_cfg_when_active() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        let steam = dir.join("Steam");
        fs::create_dir_all(steam.join("userdata/111/440/remote/cfg")).unwrap();
        fs::create_dir_all(steam.join("userdata/111/config")).unwrap();
        fs::write(
            steam.join("userdata/111/config/localconfig.vdf"),
            "\"UserLocalConfigStore\"\n{\n}\n",
        )
        .unwrap();

        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();

        let roots = [steam.clone()];
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            CONFIG_CFG,
            b"bind w +forward\n",
            unlocked(),
            WriteOwnedOptions {
                steam_roots: Some(&roots),
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("tf/cfg/config.cfg")).unwrap(),
            "bind w +forward\n"
        );
        assert_eq!(
            fs::read_to_string(steam.join("userdata/111/440/remote/cfg/config.cfg")).unwrap(),
            "bind w +forward\n"
        );
        cleanup(&dir);
    }

    #[test]
    fn failed_cloud_write_is_retried_after_live_already_matches() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        let steam = dir.join("Steam");
        let cloud = steam.join("userdata/111/440/remote/cfg/config.cfg");
        fs::create_dir_all(cloud.parent().unwrap()).unwrap();
        fs::create_dir_all(steam.join("userdata/111/config")).unwrap();
        fs::write(
            steam.join("userdata/111/config/localconfig.vdf"),
            "\"UserLocalConfigStore\"\n{\n}\n",
        )
        .unwrap();
        // A directory at the final destination fails after both live and the
        // profile manifest have committed.
        fs::create_dir(&cloud).unwrap();

        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let roots = [steam.clone()];
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            CONFIG_CFG,
            b"bind w +forward\n",
            unlocked(),
            WriteOwnedOptions {
                steam_roots: Some(&roots),
            },
        )
        .unwrap();
        assert!(load_manifest(&profiles, &id).unwrap().cloud_sync_pending);
        assert_eq!(
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            b"bind w +forward\n"
        );

        fs::remove_dir(&cloud).unwrap();
        crate::absorb::absorb_owned_to(
            &profiles,
            &root,
            unlocked(),
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&roots),
            },
        )
        .unwrap();
        assert_eq!(fs::read(&cloud).unwrap(), b"bind w +forward\n");
        assert!(!load_manifest(&profiles, &id).unwrap().cloud_sync_pending);
        cleanup(&dir);
    }

    #[test]
    fn cloud_marker_clear_failure_is_a_retryable_saved_outcome() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        let steam = dir.join("Steam");
        let cloud = steam.join("userdata/111/440/remote/cfg/config.cfg");
        fs::create_dir_all(cloud.parent().unwrap()).unwrap();
        fs::create_dir_all(steam.join("userdata/111/config")).unwrap();
        fs::write(
            steam.join("userdata/111/config/localconfig.vdf"),
            "\"UserLocalConfigStore\"\n{\n}\n",
        )
        .unwrap();
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = library.profiles[0].id.clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let manifest_path = crate::profile::manifest_file(&profiles, &id);
        let fired = std::rc::Rc::new(std::cell::Cell::new(false));
        let sampler_fired = fired.clone();
        let sampled_cloud = cloud.clone();
        let sampled_manifest = manifest_path.clone();
        let roots = [steam.clone()];

        crate::profile::with_profile_process_sampler(
            move || {
                let ready = sampled_cloud.is_file()
                    && fs::read_to_string(&sampled_manifest)
                        .ok()
                        .is_some_and(|json| json.contains("\"cloudSyncPending\": true"));
                if ready && !sampler_fired.replace(true) {
                    vec![tf2_name().to_string()]
                } else {
                    Vec::new()
                }
            },
            || {
                write_owned_file_to(
                    &profiles,
                    &root,
                    &id,
                    CONFIG_CFG,
                    b"bind w +forward\n",
                    unlocked(),
                    WriteOwnedOptions {
                        steam_roots: Some(&roots),
                    },
                )
            },
        )
        .unwrap();

        assert!(fired.get());
        assert_eq!(fs::read(&cloud).unwrap(), b"bind w +forward\n");
        assert!(load_manifest(&profiles, &id).unwrap().cloud_sync_pending);
        crate::absorb::absorb_owned_to(
            &profiles,
            &root,
            unlocked(),
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&roots),
            },
        )
        .unwrap();
        assert!(!load_manifest(&profiles, &id).unwrap().cloud_sync_pending);
        cleanup(&dir);
    }

    #[test]
    fn layer_from_comfig_vpk() {
        let dir = test_temp_dir();
        let profiles = dir.join("profiles");
        let root = tf2_root(&dir);
        crate::cfg_layer::write_test_base(&root);
        let library = crate::profile::save_current_as_to(
            &profiles,
            &root,
            "Main",
            unlocked(),
            crate::profile::SaveCurrentOptions {
                launch_options: Some(""),
                cloud_config: None,
            },
        )
        .unwrap();
        let manifest = load_manifest(&profiles, &library.profiles[0].id).unwrap();
        assert_eq!(
            cfg_layer_from_manifest(&profiles, &manifest).unwrap(),
            CfgLayer::Comfig
        );
        cleanup(&dir);
    }
}
