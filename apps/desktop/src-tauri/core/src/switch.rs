//! Exact-replace profile switch with real progress steps.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::absorb::{
    absorb_added_packs_for_switch_to, absorb_owned_to, pack_key, write_config_cfg_dual_to,
    AbsorbOptions,
};
use crate::blob::blob_path;
use crate::content_index::normalize_virtual_path;
use crate::hash::{
    at_once, part_path, read_small_file_bounded, remove_dir_unflushed_within, remove_dir_within,
    remove_file_force_within, sha256_file, validate_dir_within, validate_file_within, Unflushed,
    MAX_CFG_FILE_BYTES,
};
use crate::hud::{inactive_hud_packs, preserve_live_huds_for_switch};
use crate::launch::LaunchWriteReason;
use crate::process_lock::refuse_if_running_among;
use crate::profile::profile_live_process_names as live_process_names;
use crate::profile::{
    begin_switch_to, exclusive_file_path, is_profile_ownable_rel_path, is_shared_rel_path,
    load_library_from, load_manifest, mark_launch_sync_pending, pending_live_handoff_to,
    pending_switch_to, portable_path_key, profiles_dir, recover_profile_mutation_to,
    set_active_profile_to, FileStorage, ProfileError, ProfileFile, ProfileLibrary, ProfileManifest,
    SwitchCleanupFile,
};
use crate::surface::is_stock_custom_entry;
use crate::vpk::list_vpk_member_paths_filtered;

const CONFIG_CFG: &str = "tf/cfg/config.cfg";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwitchStep {
    Closed,
    Pack,
    Remove,
    Write,
    Cloud,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProgress {
    pub step: SwitchStep,
    pub detail: Option<String>,
}

impl SwitchProgress {
    fn new(step: SwitchStep) -> Self {
        Self { step, detail: None }
    }

    fn with_detail(step: SwitchStep, detail: impl Into<String>) -> Self {
        Self {
            step,
            detail: Some(detail.into()),
        }
    }
}

/// A switch's full result. `steam_write` says whether the profile's launch
/// options actually reached `localconfig.vdf`, or were skipped because Steam
/// was open / no account was found — the same first-class reason every other
/// launch-options path reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchOutcome {
    pub library: ProfileLibrary,
    /// `None` when the write failed outright; `steam_write_error` says why.
    /// A failed launch-options write never fails the switch itself — the live
    /// tree is already correct by this point.
    pub steam_write: Option<LaunchWriteReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steam_write_error: Option<String>,
}

pub fn switch_profile(tf2_root: &Path, profile_id: &str) -> Result<ProfileLibrary, ProfileError> {
    switch_profile_with_progress(tf2_root, profile_id, |_| {})
}

pub fn switch_profile_with_progress<F>(
    tf2_root: &Path,
    profile_id: &str,
    progress: F,
) -> Result<ProfileLibrary, ProfileError>
where
    F: FnMut(SwitchProgress),
{
    Ok(switch_profile_outcome(tf2_root, profile_id, progress)?.library)
}

/// Same as [`switch_profile_with_progress`], but keeps the `localconfig.vdf`
/// write reason instead of discarding it.
pub fn switch_profile_outcome<F>(
    tf2_root: &Path,
    profile_id: &str,
    progress: F,
) -> Result<SwitchOutcome, ProfileError>
where
    F: FnMut(SwitchProgress),
{
    // The Cloud copy is the only place a `config.cfg` may live, so the pack
    // step has to see it here exactly as `absorb_owned` does.
    let cloud = crate::launch::find_cloud_config();
    switch_profile_to_outcome(
        &profiles_dir(),
        tf2_root,
        profile_id,
        live_process_names(),
        AbsorbOptions {
            cloud_config: cloud.as_deref(),
            ..AbsorbOptions::default()
        },
        progress,
    )
}

pub fn switch_profile_to<I, S, F>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    running_names: I,
    options: AbsorbOptions<'_>,
    progress: F,
) -> Result<ProfileLibrary, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
    F: FnMut(SwitchProgress),
{
    Ok(switch_profile_to_outcome(
        profiles_dir,
        tf2_root,
        profile_id,
        running_names,
        options,
        progress,
    )?
    .library)
}

pub fn switch_profile_to_outcome<I, S, F>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    running_names: I,
    options: AbsorbOptions<'_>,
    progress: F,
) -> Result<SwitchOutcome, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
    F: FnMut(SwitchProgress),
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|name| name.as_ref().to_string())
        .collect();
    // The preloader preflight and its later apply both map tf2_misc_dir.vpk;
    // one switch reuses a byte-identical walk instead of repeating it.
    crate::vpk::with_directory_memo(|| {
        switch_in_directory_memo(
            profiles_dir,
            tf2_root,
            profile_id,
            running,
            options,
            progress,
        )
    })
}

fn switch_in_directory_memo<F>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    running: Vec<String>,
    options: AbsorbOptions<'_>,
    mut progress: F,
) -> Result<SwitchOutcome, ProfileError>
where
    F: FnMut(SwitchProgress),
{
    progress(SwitchProgress::new(SwitchStep::Closed));
    refuse_if_running_among(&running)?;

    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    if !library.usable {
        return Err(ProfileError::NotInitialized);
    }
    if !library
        .profiles
        .iter()
        .any(|profile| profile.id == profile_id)
    {
        return Err(ProfileError::UnknownProfile);
    }
    if pending_live_handoff_to(profiles_dir, tf2_root)? {
        return Err(ProfileError::PendingLiveHandoff);
    }
    let pending = pending_switch_to(profiles_dir, tf2_root)?;
    recover_profile_mutation_to(profiles_dir, tf2_root, profile_id)?;
    if pending.is_none() {
        crate::preloader::capture_installed_selections(profiles_dir, tf2_root, &running)?;
    }
    if pending.is_none() && library.active_profile_id.as_deref() != Some(profile_id) {
        // A profile saved by an older execs can hold managed files TF2 now
        // rejects or that clear the console (the old preload hook). Bring the
        // inactive target's saved copies up to date before installing them.
        // Best effort: a failure installs the saved bytes as before.
        let _ = crate::managed_upgrade::upgrade_profile_managed_files_to(
            profiles_dir,
            tf2_root,
            profile_id,
            &running,
        );
    }
    let target = load_manifest(profiles_dir, profile_id)?;
    crate::hud::require_resolved_hud(&target)?;
    crate::hud::refuse_profile_hud_vpks(profiles_dir, &target)?;
    crate::custom_folders::validate_custom_mounts(&target.files)?;
    preflight_target(profiles_dir, profile_id, &target)?;
    let preloader =
        crate::preloader::prepare_profile_preloader(profiles_dir, tf2_root, profile_id)?;
    if pending.is_none() && library.active_profile_id.as_deref() == Some(profile_id) {
        // Reconcile only the shared projection on a same-profile retry; live
        // cfg drift must not be overwritten from a pre-absorb manifest.
        if let Some(preloader) = &preloader {
            progress(SwitchProgress::new(SwitchStep::Write));
            preloader.apply(tf2_root, &running)?;
        }
        // Switching files never authorizes replacing Steam's independently edited options.
        let (steam_write, steam_write_error) = (Some(LaunchWriteReason::NotRequested), None);
        let library = load_library_from(profiles_dir, Some(tf2_root))?;
        progress(SwitchProgress::new(SwitchStep::Done));
        return Ok(SwitchOutcome {
            library,
            steam_write,
            steam_write_error,
        });
    }

    let live_hud_folders: Vec<String> = crate::hud::live_hud_names_checked(tf2_root)?
        .into_iter()
        .map(|hud| hud.name)
        .collect();
    let previous = library.active_profile_id.clone();
    progress(SwitchProgress::new(SwitchStep::Pack));
    if previous.is_some() {
        absorb_owned_to(profiles_dir, tf2_root, &running, clone_options(&options))?;
        absorb_added_packs_for_switch_to(
            profiles_dir,
            tf2_root,
            &running,
            clone_options(&options),
        )?;
        refuse_kept_live_packs(
            profiles_dir,
            tf2_root,
            previous.as_deref().unwrap(),
            &live_hud_folders,
        )?;
    }

    // The lock was sampled when the switch began. A multi-gigabyte mods
    // profile takes a while to absorb, and the game may have been launched
    // in the meantime: re-read the process table before the first live
    // removal and again before the first live write.
    refuse_if_running_among(live_process_names())?;

    progress(SwitchProgress::new(SwitchStep::Remove));
    // From here on the live tree is mid-rebuild: the index must not be left
    // pointing at a profile whose files are gone, or the next auto-absorb
    // swallows the half-replaced tree into it and destroys it.
    //
    // With no active profile there is still a Remove step to run when a
    // previous switch was cut off: `interrupted_profile_id` names the profile
    // whose files were being removed, and finishing that removal is what
    // makes the retry an exact replace instead of a merge.
    let mut cleanup_profile_ids = pending
        .map(|journal| journal.cleanup_profile_ids)
        .unwrap_or_default();
    if let Some(previous) = previous.clone() {
        cleanup_profile_ids.push(previous);
    }
    if let Some(interrupted) = library.interrupted_profile_id.clone() {
        cleanup_profile_ids.push(interrupted);
    }
    cleanup_profile_ids.push(profile_id.to_string());
    cleanup_profile_ids.sort();
    cleanup_profile_ids.dedup();

    // A switch that runs out of space after its Remove step leaves TF2 half
    // set up. Refuse before removing anything when the drive cannot hold the
    // difference between the target and the files the switch removes.
    crate::disk_space::ensure_space(
        tf2_root,
        switch_bytes_needed(profiles_dir, &target, previous.as_deref())?,
    )?;

    // This is the transaction boundary: after it succeeds, boot-time absorb
    // sees no active profile and every possible partial source/target remains
    // recorded for a deterministic retry.
    let journal = begin_switch_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &cleanup_profile_ids,
        live_process_names(),
    )?;

    let mut result = remove_unmodified_live(tf2_root, &journal.cleanup_files, &target.files);
    if result.is_ok() {
        result = preserve_live_huds_for_switch(tf2_root, &live_hud_folders);
    }
    if result.is_ok() {
        result = refuse_if_running_among(live_process_names()).map_err(ProfileError::from);
    }
    if result.is_ok() {
        progress(SwitchProgress::new(SwitchStep::Write));
        result = write_target_live(profiles_dir, tf2_root, &target);
    }
    if result.is_ok() {
        if let Some(preloader) = &preloader {
            result = preloader.apply(tf2_root, &running);
        }
    }
    if result.is_ok() {
        progress(SwitchProgress::new(SwitchStep::Cloud));
        result = dual_write_target_config(tf2_root, profiles_dir, &target, &options);
    }
    if let Err(err) = result {
        return Err(mid_switch_error(&err));
    }

    // The target manifest is authoritative. Publish its retry marker before
    // committing the active id; a crash or Steam/localconfig failure can then
    // be repaired by an idempotent same-profile switch.
    mark_launch_sync_pending(profiles_dir, tf2_root, profile_id, &running)
        .map_err(|err| mid_switch_error(&err))?;
    refuse_if_running_among(live_process_names())?;
    set_active_profile_to(profiles_dir, tf2_root, profile_id, &running)
        .map_err(|err| mid_switch_error(&err))?;
    let steam_write = Some(LaunchWriteReason::NotRequested);
    let steam_write_error: Option<String> = None;
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    progress(SwitchProgress::with_detail(
        SwitchStep::Done,
        launch_write_detail(steam_write, steam_write_error.as_deref()),
    ));
    Ok(SwitchOutcome {
        library,
        steam_write,
        steam_write_error,
    })
}

/// Extra bytes the live drive needs to switch: the target's files minus the
/// previous profile's (removed first), plus the largest target file, which
/// briefly exists twice while its part file is renamed into place.
fn switch_bytes_needed(
    profiles_dir: &Path,
    target: &ProfileManifest,
    previous: Option<&str>,
) -> Result<u64, ProfileError> {
    let sizes = |manifest: &ProfileManifest| -> Vec<u64> {
        manifest
            .files
            .iter()
            .map(|file| {
                crate::apply::manifest_source_path(profiles_dir, &manifest.id, file)
                    .ok()
                    .and_then(|path| std::fs::metadata(path).ok())
                    .map_or(0, |meta| meta.len())
            })
            .collect()
    };
    let target_sizes = sizes(target);
    let incoming: u64 = target_sizes.iter().sum();
    let largest = target_sizes.iter().copied().max().unwrap_or(0);
    let outgoing: u64 = match previous {
        Some(id) if id != target.id => sizes(&load_manifest(profiles_dir, id)?).iter().sum(),
        _ => 0,
    };
    Ok(incoming.saturating_sub(outgoing).saturating_add(largest))
}

/// A Keep answer applies while the current profile remains installed. Once
/// switching away, that pack has no owner in the target and must either be
/// captured with Update or removed explicitly. Valid HUD folders have their
/// separate reviewed backup handoff in `preserve_live_huds_for_switch`.
fn refuse_kept_live_packs(
    profiles_dir: &Path,
    tf2_root: &Path,
    previous_id: &str,
    live_hud_folders: &[String],
) -> Result<(), ProfileError> {
    let manifest = load_manifest(profiles_dir, previous_id)?;
    if manifest.ignored_packs.is_empty() {
        return Ok(());
    }
    let owned: BTreeSet<String> = manifest
        .files
        .iter()
        .filter_map(|file| pack_key(&file.path))
        .collect();
    let inventory = crate::surface::inventory_live_surface_for_absorb(tf2_root, None)?;
    let live_packs: BTreeSet<String> = inventory
        .entries
        .iter()
        .filter_map(|entry| pack_key(&entry.dest_rel))
        .collect();
    let huds: BTreeSet<String> = live_hud_folders
        .iter()
        .filter_map(|name| pack_key(&format!("tf/custom/{name}")))
        .collect();
    let mut kept: Vec<String> = manifest
        .ignored_packs
        .iter()
        .filter_map(|pack| {
            let key = pack_key(&format!("tf/custom/{pack}"))?;
            (live_packs.contains(&key) && !owned.contains(&key) && !huds.contains(&key))
                .then_some(pack.clone())
        })
        .collect();
    kept.sort();
    kept.dedup();
    if kept.is_empty() {
        Ok(())
    } else {
        Err(ProfileError::KeptPackHandoff(kept))
    }
}

fn launch_write_detail(reason: Option<LaunchWriteReason>, error: Option<&str>) -> String {
    if let Some(error) = error {
        return error.to_string();
    }
    match reason {
        Some(LaunchWriteReason::Written) => "Launch options written to Steam.".into(),
        Some(LaunchWriteReason::SteamOpen) => {
            "Steam is open, so the launch options were not written — copy them from the Launch pane."
                .into()
        }
        Some(LaunchWriteReason::NoAccount) => {
            "No Steam account config was found, so the launch options were not written.".into()
        }
        Some(LaunchWriteReason::NotRequested) => "Launch options not written to Steam; review them in Launch before updating Steam.".into(),
        Some(LaunchWriteReason::WriteFailed) => {
            "Launch options are saved to the profile, but Steam sync is still pending.".into()
        }
        None => "Launch options are saved to the profile, but Steam sync is still pending.".into(),
    }
}

/// The recovery step every error after a switch's Remove step ends with.
pub const MID_SWITCH_GUIDANCE: &str =
    "The live folder is mid-switch and no profile is active — re-apply a profile to finish.";

fn mid_switch_error(err: &ProfileError) -> ProfileError {
    ProfileError::Io(format!("{} {MID_SWITCH_GUIDANCE}", err.message()))
}

/// Read-only preflight for commands that must prepare other install-global
/// state before switching. A bad profile or damaged source must fail before
/// that preparation mutates anything. The switch repeats its own preflight
/// under the same write gate before touching the live profile surface.
pub fn validate_profile_switch_target(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<(), ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    if !library.usable {
        return Err(ProfileError::NotInitialized);
    }
    if !library
        .profiles
        .iter()
        .any(|profile| profile.id == profile_id)
    {
        return Err(ProfileError::UnknownProfile);
    }
    let target = load_manifest(profiles_dir, profile_id)?;
    crate::hud::require_resolved_hud(&target)?;
    preflight_target(profiles_dir, profile_id, &target)?;
    crate::hud::refuse_profile_hud_vpks(profiles_dir, &target)
}

/// Validate the entire target manifest before the live tree is touched: every
/// path inside the file-safe surface, every source file present.
fn preflight_target(
    profiles_dir: &Path,
    profile_id: &str,
    target: &ProfileManifest,
) -> Result<(), ProfileError> {
    crate::custom_folders::validate_custom_mounts(&target.files)?;
    if target.id != profile_id {
        return Err(ProfileError::Io(
            "profile manifest id does not match its library record".into(),
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for file in &target.files {
        if !is_profile_ownable_rel_path(&file.path) {
            return Err(ProfileError::ForbiddenPath(file.path.clone()));
        }
        let key = portable_path_key(&file.path)?;
        if !seen.insert(key) {
            return Err(ProfileError::Io(format!(
                "Profile contains colliding paths: {}",
                file.path
            )));
        }
        if is_shared_rel_path(&file.path) != (file.storage == FileStorage::Shared) {
            return Err(ProfileError::Io(format!(
                "Profile file has invalid storage: {}",
                file.path
            )));
        }
        if file.sha256.len() != 64 || !file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(ProfileError::Io(format!(
                "Profile file has invalid sha256: {}",
                file.path
            )));
        }
        let source = target_source(profiles_dir, target, file)?;
        let actual = sha256_file(&source).map_err(|e| ProfileError::Io(e.to_string()))?;
        if !actual.eq_ignore_ascii_case(&file.sha256) {
            return Err(ProfileError::Io(format!(
                "Profile file failed integrity verification: {}",
                file.path
            )));
        }
    }
    refuse_target_crosshair_script_collisions(profiles_dir, target)?;
    Ok(())
}

/// A target profile can contain script collisions even when Build and Mod
/// import are guarded: older profiles and external pack absorption can add
/// another supplier while the profile is inactive. Check the bytes that would
/// actually be mounted, before the switch removes anything live.
fn refuse_target_crosshair_script_collisions(
    profiles_dir: &Path,
    target: &ProfileManifest,
) -> Result<(), ProfileError> {
    if target
        .crosshair
        .as_ref()
        .is_none_or(|record| record.inactive)
    {
        return Ok(());
    }
    let scripts: BTreeSet<String> = target
        .files
        .iter()
        .filter_map(|file| {
            normalize_virtual_path(&file.path)
                .strip_prefix("tf/custom/execs-crosshairs/")
                .filter(|member| {
                    member.starts_with("scripts/tf_weapon_") && member.ends_with(".txt")
                })
                .map(str::to_string)
        })
        .collect();
    if scripts.is_empty() {
        return Ok(());
    }
    let inactive_huds: BTreeSet<String> = inactive_hud_packs(target)
        .into_iter()
        .map(|pack| pack.to_lowercase())
        .collect();
    let mut vpks = 0usize;
    for file in &target.files {
        let path = normalize_virtual_path(&file.path);
        let Some(rest) = path.strip_prefix("tf/custom/") else {
            continue;
        };
        let pack = rest.split('/').next().unwrap_or_default();
        if pack == "execs-crosshairs" || inactive_huds.contains(pack) {
            continue;
        }
        if let Some((_, member)) = rest.split_once('/') {
            if scripts.contains(member) {
                return Err(ProfileError::Io(format!(
                    "Profile {} contains {member} in both execs-crosshairs and {pack}. Remove or deactivate the conflicting pack before switching.",
                    target.name
                )));
            }
            continue;
        }
        if !pack.ends_with(".vpk") {
            continue;
        }
        vpks += 1;
        if vpks > 256 {
            return Err(ProfileError::Io(
                "Too many target custom VPKs to check crosshair script conflicts.".into(),
            ));
        }
        let source = target_source(profiles_dir, target, file)?;
        let members = list_vpk_member_paths_filtered(
            &source,
            &|member| scripts.contains(&normalize_virtual_path(member)),
            1024,
        )
        .map_err(|err| {
            ProfileError::Io(format!(
                "Could not inspect {pack} for crosshair script conflicts: {}",
                err.message()
            ))
        })?;
        if let Some(member) = members.first() {
            return Err(ProfileError::Io(format!(
                "Profile {} contains {} in both execs-crosshairs and {pack}. Remove or deactivate the conflicting pack before switching.",
                target.name, member
            )));
        }
    }
    Ok(())
}

fn target_source(
    profiles_dir: &Path,
    target: &ProfileManifest,
    file: &ProfileFile,
) -> Result<PathBuf, ProfileError> {
    let source = match file.storage {
        FileStorage::Shared => blob_path(profiles_dir, &file.sha256),
        FileStorage::Exclusive => exclusive_file_path(profiles_dir, &target.id, &file.path),
    };
    validate_file_within(profiles_dir, &source).map_err(|err| {
        ProfileError::Io(format!(
            "Profile file is missing or unsafe ({}): {err}",
            file.path
        ))
    })?;
    Ok(source)
}

fn clone_options<'a>(options: &'a AbsorbOptions<'a>) -> AbsorbOptions<'a> {
    AbsorbOptions {
        cloud_config: options.cloud_config,
        steam_roots: options.steam_roots,
    }
}

fn remove_unmodified_live(
    tf2_root: &Path,
    files: &[SwitchCleanupFile],
    target_files: &[ProfileFile],
) -> Result<(), ProfileError> {
    let retained: BTreeSet<_> = target_files
        .iter()
        .map(|file| portable_path_key(&file.path))
        .collect::<Result<_, _>>()?;
    // Profiles can have the same place with other files in it, or spell it in
    // another case. One writer goes through all that is said about a place.
    let mut places: BTreeMap<String, Vec<(PathBuf, &str)>> = BTreeMap::new();
    for file in files {
        if !is_profile_ownable_rel_path(&file.path) {
            return Err(ProfileError::ForbiddenPath(file.path.clone()));
        }
        let place = places.entry(portable_path_key(&file.path)?).or_default();
        for candidate in live_candidates(tf2_root, &file.path) {
            place.push((candidate, file.sha256.as_str()));
        }
    }
    let places: Vec<_> = places.into_iter().collect();
    let gone = Unflushed::default();
    at_once(&places, |(_, candidates)| {
        for (candidate, sha256) in candidates {
            // Left by a switch that was cut off.
            let part = part_path(candidate);
            if part.is_file() {
                refuse_if_running_among(live_process_names())?;
                gone.remove(tf2_root, &part).map_err(io_error)?;
            }
            if !candidate.is_file() {
                continue;
            }
            validate_file_within(tf2_root, candidate).map_err(io_error)?;
            if sha256_file(candidate).map_err(io_error)? == *sha256 {
                // Files extracted from some HUD and mod archives carry the
                // read-only attribute; Windows refuses a plain remove on
                // those, which used to fail the switch after preflight.
                refuse_if_running_among(live_process_names())?;
                gone.remove(tf2_root, candidate).map_err(io_error)?;
            }
        }
        Ok::<_, ProfileError>(())
    })?;
    // Also for files that an interrupted switch removed.
    let mut parents = BTreeSet::new();
    for (place, candidates) in &places {
        for (candidate, _) in candidates {
            if !retained.contains(place) {
                prune_removed_vpk_cache(candidate, tf2_root);
            }
            // The switch may not have made all of the folders.
            let deepest = candidate
                .ancestors()
                .find(|path| path.parent().is_some_and(Path::is_dir));
            if let Some(path) = deepest.filter(|path| parents.insert(path.parent())) {
                prune_empty_parents(path, tf2_root);
            }
        }
    }
    gone.flush().map_err(io_error)
}

fn io_error(err: std::io::Error) -> ProfileError {
    ProfileError::Io(err.to_string())
}

/// Copy every file beside its place, wait for the drive once, and only then
/// move them in: TF2 never gets a half-written file.
fn write_target_live(
    profiles_dir: &Path,
    tf2_root: &Path,
    target: &ProfileManifest,
) -> Result<(), ProfileError> {
    let extra_huds = inactive_hud_packs(target);
    let mut writes = Vec::new();
    for file in &target.files {
        if !is_profile_ownable_rel_path(&file.path) {
            return Err(ProfileError::ForbiddenPath(file.path.clone()));
        }
        // Valve's own `tf/custom` entries and `.execs-part` leftovers are not
        // profile content. A manifest written before they stopped counting as
        // packs still lists them; writing them would spread junk to every
        // profile the user switches to. Absorb drops them from the manifest.
        if is_stock_custom_entry(&file.path) {
            continue;
        }
        if pack_key(&file.path)
            .is_some_and(|pack| extra_huds.iter().any(|hud| hud.eq_ignore_ascii_case(&pack)))
        {
            continue;
        }
        let dest = live_path(tf2_root, &file.path);
        writes.push(LiveWrite {
            source: target_source(profiles_dir, target, file)?,
            part: part_path(&dest),
            dest,
            sha256: &file.sha256,
        });
    }
    let result = write_together(tf2_root, &writes);
    if result.is_err() {
        for write in writes.iter().filter(|write| write.part.is_file()) {
            // The next switch removes what has to stay for now.
            if refuse_if_running_among(live_process_names()).is_err() {
                break;
            }
            let _ = remove_file_force_within(tf2_root, &write.part);
        }
    }
    result
}

struct LiveWrite<'a> {
    source: PathBuf,
    part: PathBuf,
    dest: PathBuf,
    sha256: &'a str,
}

fn write_together(tf2_root: &Path, writes: &[LiveWrite<'_>]) -> Result<(), ProfileError> {
    let written = Unflushed::default();
    at_once(writes, |write| {
        refuse_if_running_among(live_process_names())?;
        let actual = written
            .copy(tf2_root, &write.source, &write.part, None)
            .map_err(io_error)?;
        if !actual.eq_ignore_ascii_case(write.sha256) {
            return Err(ProfileError::Io(format!(
                "sha256 mismatch: expected {}, got {actual}",
                write.sha256
            )));
        }
        Ok(())
    })?;
    written.flush_files().map_err(io_error)?;
    at_once(writes, |write| {
        refuse_if_running_among(live_process_names())?;
        written
            .rename(tf2_root, &write.part, &write.dest)
            .map_err(io_error)
    })?;
    written.flush().map_err(io_error)
}

fn dual_write_target_config(
    tf2_root: &Path,
    profiles_dir: &Path,
    target: &ProfileManifest,
    options: &AbsorbOptions<'_>,
) -> Result<(), ProfileError> {
    let Some(file) = target.files.iter().find(|file| file.path == CONFIG_CFG) else {
        return Ok(());
    };
    let source = target_source(profiles_dir, target, file)?;
    let bytes = read_small_file_bounded(&source, MAX_CFG_FILE_BYTES)
        .map_err(|e| ProfileError::Io(e.to_string()))?;
    let actual = crate::hash::sha256_hex(&bytes);
    if !actual.eq_ignore_ascii_case(&file.sha256) {
        return Err(ProfileError::Io(
            "Profile config.cfg failed integrity verification".into(),
        ));
    }
    let roots = match options.steam_roots {
        Some(roots) => roots.to_vec(),
        None => crate::finder::discover_steam_roots(),
    };
    write_config_cfg_dual_to(tf2_root, &bytes, &roots)
}

/// A manifest owns only its literal path. Legacy HUD backup recovery has its
/// own explicit policy; generic removal must never claim a dashed peer.
pub(crate) fn live_candidates(tf2_root: &Path, rel: &str) -> Vec<PathBuf> {
    vec![live_path(tf2_root, rel)]
}

pub(crate) fn live_path(tf2_root: &Path, rel: &str) -> PathBuf {
    let mut path = tf2_root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
    }
    path
}

/// A removed top-level VPK leaves one regenerable sibling cache. Only callers
/// that removed this pack may prune it; this is not an orphan-cache sweep.
/// Like directory pruning, optional cleanup never changes a committed result.
pub(crate) fn prune_removed_vpk_cache(pack: &Path, tf2_root: &Path) {
    if pack.parent() != Some(tf2_root.join("tf/custom").as_path())
        || !pack
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("vpk"))
        || !matches!(fs::symlink_metadata(pack), Err(err) if err.kind() == std::io::ErrorKind::NotFound)
    {
        return;
    }
    let mut cache_name = pack.as_os_str().to_os_string();
    cache_name.push(".sound.cache");
    let cache = PathBuf::from(cache_name);
    if validate_file_within(tf2_root, &cache).is_err()
        || refuse_if_running_among(live_process_names()).is_err()
    {
        return;
    }
    let _ = remove_file_force_within(tf2_root, &cache);
}

/// Delete TF2's regenerable `<pack>/sound/sound.cache` from an app-owned pack
/// before changing it. TF2 writes one into every custom folder it scans, so it
/// is not an untracked user file and must not block saves.
pub(crate) fn remove_pack_sound_cache(
    tf2_root: &Path,
    path: &Path,
) -> Result<(), crate::profile::ProfileError> {
    refuse_if_running_among(crate::process_lock::live_process_names())
        .map_err(crate::profile::ProfileError::from)?;
    remove_file_force_within(tf2_root, path)
        .map_err(|err| crate::profile::ProfileError::Io(err.to_string()))
}

/// TF2 writes a `sound.cache` into every `tf/custom` folder it scans. It is the
/// game's own regenerable file, so a pack whose files we removed is left as a
/// husk that still reads as installed — that is how a swapped-away HUD keeps
/// showing up next to the new one.
pub(crate) fn only_game_caches(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut saw_one = false;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return false;
        };
        if crate::hash::metadata_is_link(&meta) {
            return false;
        }
        if meta.is_dir() {
            // A husk nests: oldhud/sound/sound.cache.
            if !only_game_caches(&path) {
                return false;
            }
            saw_one = true;
            continue;
        }
        let name = entry.file_name();
        let disposable = meta.is_file()
            && name
                .to_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("sound.cache"));
        if !disposable {
            return false;
        }
        saw_one = true;
    }
    saw_one
}

fn remove_game_cache_tree(dir: &Path, tf2_root: &Path) -> std::io::Result<()> {
    validate_dir_within(tf2_root, dir)?;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if crate::hash::metadata_is_link(&meta) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "refusing to traverse a linked cache path",
            ));
        }
        if meta.is_dir() {
            remove_game_cache_tree(&path, tf2_root)?;
        } else if meta.is_file()
            && entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("sound.cache"))
        {
            refuse_if_running_among(live_process_names()).map_err(|_| {
                std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "TF2 started while pruning profile files",
                )
            })?;
            remove_file_force_within(tf2_root, &path)?;
        } else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "cache tree contains a non-cache entry",
            ));
        }
    }
    refuse_if_running_among(live_process_names()).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "TF2 started while pruning profile files",
        )
    })?;
    remove_dir_within(tf2_root, dir)
}

pub(crate) fn prune_empty_parents(start: &Path, tf2_root: &Path) {
    let stop = [
        tf2_root.to_path_buf(),
        tf2_root.join("tf"),
        tf2_root.join("tf").join("cfg"),
        // Deleting overrides/ flips detect_layer to Vanilla for any inventory
        // taken before write_target_live recreates it.
        tf2_root.join("tf").join("cfg").join("overrides"),
        tf2_root.join("tf").join("custom"),
    ];
    let mut current = start.parent().map(Path::to_path_buf);
    while let Some(dir) = current {
        if stop.iter().any(|root| root == &dir) {
            break;
        }
        if validate_dir_within(tf2_root, &dir).is_err() {
            break;
        }
        let empty = fs::read_dir(&dir)
            .ok()
            .is_some_and(|mut entries| entries.next().is_none());
        if !empty {
            // Only the game's own caches stand between us and an empty husk.
            if !dir.starts_with(tf2_root.join("tf").join("custom")) || !only_game_caches(&dir) {
                break;
            }
            let parent = dir.parent().map(Path::to_path_buf);
            if remove_game_cache_tree(&dir, tf2_root).is_err() {
                break;
            }
            current = parent;
            continue;
        }
        let parent = dir.parent().map(Path::to_path_buf);
        if refuse_if_running_among(live_process_names()).is_err()
            // One that comes back after a power cut is still empty.
            || remove_dir_unflushed_within(tf2_root, &dir).is_err()
        {
            break;
        }
        current = parent;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{
        create_profile_record_to, delete_profile_to, put_exclusive_file_to, save_current_as_to,
        SaveCurrentOptions,
    };
    use std::io::Write;

    #[test]
    fn removed_vpk_cache_cleanup_is_exact_and_preserves_retained_or_changed_packs() {
        let dir = crate::test_temp_dir();
        let tf2 = dir.join("tf2");
        let custom = tf2.join("tf/custom");
        fs::create_dir_all(&custom).unwrap();
        let mut files = Vec::new();
        for name in ["gone.VPK", "retained.vpk", "changed.vpk"] {
            fs::write(custom.join(name), b"owned").unwrap();
            fs::write(custom.join(format!("{name}.sound.cache")), b"cache").unwrap();
            files.push(SwitchCleanupFile {
                path: format!("tf/custom/{name}"),
                sha256: crate::hash::sha256_hex(b"owned"),
            });
        }
        fs::write(custom.join("changed.vpk"), b"external edit").unwrap();
        fs::write(custom.join("gone.sound.cache"), b"unrelated").unwrap();
        fs::write(custom.join("orphan.vpk.sound.cache"), b"unrelated").unwrap();
        let target = ProfileFile {
            path: "tf/custom/retained.vpk".into(),
            sha256: crate::hash::sha256_hex(b"owned"),
            storage: FileStorage::Exclusive,
        };
        remove_unmodified_live(&tf2, &files, &[target]).unwrap();
        assert!(!custom.join("gone.VPK").exists());
        assert!(!custom.join("gone.VPK.sound.cache").exists());
        for name in [
            "retained.vpk.sound.cache",
            "changed.vpk",
            "changed.vpk.sound.cache",
            "gone.sound.cache",
            "orphan.vpk.sound.cache",
        ] {
            assert!(custom.join(name).is_file(), "must preserve {name}");
        }
    }

    #[test]
    fn vpk_cache_cleanup_preserves_survivors_nonfiles_and_the_game_lock() {
        let dir = crate::test_temp_dir();
        let tf2 = dir.join("tf2");
        let custom = tf2.join("tf/custom");
        fs::create_dir_all(&custom).unwrap();
        let pack = custom.join("keep.vpk");
        let cache = custom.join("keep.vpk.sound.cache");
        fs::write(&pack, b"survives").unwrap();
        fs::write(&cache, b"cache").unwrap();
        prune_removed_vpk_cache(&pack, &tf2);
        assert!(cache.is_file());
        fs::remove_file(&pack).unwrap();
        crate::profile::with_profile_process_sampler(
            || vec![tf2_name().into()],
            || prune_removed_vpk_cache(&pack, &tf2),
        );
        assert!(cache.is_file());
        fs::remove_file(&cache).unwrap();
        fs::create_dir(&cache).unwrap();
        prune_removed_vpk_cache(&pack, &tf2);
        assert!(cache.is_dir());
    }

    #[test]
    fn vpk_cache_cleanup_never_follows_links() {
        let dir = crate::test_temp_dir();
        let tf2 = dir.join("tf2");
        let custom = tf2.join("tf/custom");
        fs::create_dir_all(&custom).unwrap();
        let outside = dir.join("outside.cache");
        fs::write(&outside, b"keep").unwrap();
        let cache = custom.join("gone.vpk.sound.cache");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &cache).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&outside, &cache).is_err() {
            return; // Creating symlinks needs Windows Developer Mode or elevation.
        }
        prune_removed_vpk_cache(&custom.join("gone.vpk"), &tf2);
        assert!(fs::symlink_metadata(&cache)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&outside).unwrap(), b"keep");
        fs::remove_file(&cache).unwrap();

        let linked_root = dir.join("linked-tf2");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&tf2, &linked_root).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_dir(&tf2, &linked_root).unwrap();
        fs::write(&cache, b"cache").unwrap();
        prune_removed_vpk_cache(&linked_root.join("tf/custom/gone.vpk"), &linked_root);
        assert_eq!(fs::read(&cache).unwrap(), b"cache");
    }

    #[test]
    fn pruning_clears_a_husk_left_by_the_game_sound_cache() {
        let dir = crate::test_temp_dir();
        let tf2 = dir.join("tf2");
        let pack = tf2.join("tf/custom/oldhud");
        std::fs::create_dir_all(pack.join("resource/ui")).unwrap();
        std::fs::create_dir_all(pack.join("sound")).unwrap();
        // TF2 writes this itself; execs never owns it.
        std::fs::write(pack.join("sound/sound.cache"), b"cache").unwrap();
        let removed = pack.join("resource/ui/hudlayout.res");
        std::fs::write(&removed, b"{}").unwrap();
        std::fs::remove_file(&removed).unwrap();

        prune_empty_parents(&removed, &tf2);

        assert!(
            !pack.exists(),
            "the husk must not survive as a fake install"
        );
        assert!(tf2.join("tf/custom").is_dir(), "tf/custom itself stays");
    }

    #[test]
    fn pruning_leaves_a_folder_that_still_has_real_files() {
        let dir = crate::test_temp_dir();
        let tf2 = dir.join("tf2");
        let pack = tf2.join("tf/custom/keepme");
        std::fs::create_dir_all(pack.join("sound")).unwrap();
        std::fs::write(pack.join("sound/sound.cache"), b"cache").unwrap();
        std::fs::write(pack.join("sound/hitsound.wav"), b"wav").unwrap();
        let removed = pack.join("sound/gone.wav");

        prune_empty_parents(&removed, &tf2);

        assert!(pack.join("sound/hitsound.wav").is_file());
        assert!(pack.join("sound/sound.cache").is_file());
    }

    /// Name the Steam roots explicitly. `AbsorbOptions::default()` means
    /// "discover the real Steam install", which `discover_steam_roots`
    /// refuses under test so a fixture can never reach the developer's Steam
    /// Cloud `config.cfg` or `localconfig.vdf`. An empty slice means no Steam.
    fn no_steam() -> AbsorbOptions<'static> {
        static NO_STEAM: [PathBuf; 0] = [];
        AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(&NO_STEAM),
        }
    }

    fn unlocked() -> [&'static str; 1] {
        ["bash"]
    }

    fn tf2_name() -> &'static str {
        if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        }
    }

    fn write_live(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn write_file(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut file = fs::File::create(path).unwrap();
        file.write_all(contents.as_bytes()).unwrap();
    }

    fn localconfig(options: &str) -> String {
        format!(
            r#""UserLocalConfigStore"
{{
	"Software"
	{{
		"Valve"
		{{
			"Steam"
			{{
				"apps"
				{{
					"440"
					{{
						"LaunchOptions"		"{options}"
					}}
				}}
			}}
		}}
	}}
}}
"#
        )
    }

    fn walk(dir: &Path, found: &mut Vec<String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            found.push(path.to_string_lossy().replace('\\', "/"));
            if path.is_dir() {
                walk(&path, found);
            }
        }
    }

    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    fn save(profiles: &Path, root: &Path, name: &str) -> String {
        save_current_as_to(
            profiles,
            root,
            name,
            unlocked(),
            SaveCurrentOptions {
                launch_options: Some(""),
                cloud_config: None,
            },
        )
        .unwrap()
        .profiles
        .last()
        .unwrap()
        .id
        .clone()
    }

    fn library_profile(
        profiles: &Path,
        root: &Path,
        name: &str,
        files: &[(&str, &[u8])],
    ) -> String {
        let library = create_profile_record_to(profiles, root, name, unlocked()).unwrap();
        let id = library.profiles.last().unwrap().id.clone();
        for (path, bytes) in files {
            put_exclusive_file_to(profiles, root, &id, path, bytes, unlocked()).unwrap();
        }
        id
    }

    fn steps_of(progress: &[SwitchProgress]) -> Vec<SwitchStep> {
        progress.iter().map(|item| item.step).collect()
    }

    /// The `localconfig.vdf` write result rides on the outcome and on the final
    /// progress step: dropped with `let _`, a switch never tells the user their
    /// launch options were skipped because Steam was open.
    #[test]
    fn switch_surfaces_the_launch_options_write_reason() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        let steam = dir.join("Steam");
        write_live(&root.join("tf/steam.inf"), "appID=440\n");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );

        let mut steps = Vec::new();
        let outcome = switch_profile_to_outcome(
            &profiles,
            &root,
            &b,
            unlocked(),
            AbsorbOptions {
                steam_roots: Some(std::slice::from_ref(&steam)),
                ..no_steam()
            },
            |step| steps.push(step),
        )
        .unwrap();

        // No Steam account exists under this root, so the write is skipped —
        // reported, not swallowed.
        assert_eq!(outcome.steam_write, Some(LaunchWriteReason::NotRequested));
        assert_eq!(outcome.steam_write_error, None);
        let done = steps.last().unwrap();
        assert_eq!(done.step, SwitchStep::Done);
        assert!(done
            .detail
            .as_deref()
            .is_some_and(|text| text.contains("not written")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_active_switch_preserves_external_steam_options_pending_review() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        let steam = dir.join("Steam");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let a = save(&profiles, &root, "A");
        crate::profile::set_manifest_launch_options(
            &profiles,
            &root,
            &a,
            "-novid -console".into(),
            &unlocked().map(str::to_string),
        )
        .unwrap();
        write_file(
            &steam
                .join("userdata")
                .join("111")
                .join("config")
                .join("localconfig.vdf"),
            &localconfig("-old"),
        );

        let mut steps = Vec::new();
        let outcome = switch_profile_to_outcome(
            &profiles,
            &root,
            &a,
            unlocked(),
            AbsorbOptions {
                steam_roots: Some(std::slice::from_ref(&steam)),
                ..no_steam()
            },
            |step| steps.push(step),
        )
        .unwrap();

        assert_eq!(outcome.steam_write, Some(LaunchWriteReason::NotRequested));
        assert_eq!(steps_of(&steps), vec![SwitchStep::Closed, SwitchStep::Done]);
        assert_eq!(
            crate::launch::read_launch_options_from(std::slice::from_ref(&steam)),
            "-old"
        );
        assert!(load_manifest(&profiles, &a).unwrap().launch_sync_pending);
        cleanup(&dir);
    }

    #[test]
    fn full_switch_and_retry_keep_launch_sync_pending_until_review() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        let missing_steam = dir.join("missing-steam");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );
        crate::profile::set_manifest_launch_options(
            &profiles,
            &root,
            &b,
            "-console".into(),
            &unlocked().map(str::to_string),
        )
        .unwrap();

        let switched = switch_profile_to_outcome(
            &profiles,
            &root,
            &b,
            unlocked(),
            AbsorbOptions {
                steam_roots: Some(std::slice::from_ref(&missing_steam)),
                ..no_steam()
            },
            |_| {},
        )
        .unwrap();
        assert_eq!(switched.steam_write, Some(LaunchWriteReason::NotRequested));
        assert_eq!(
            switched.library.active_profile_id.as_deref(),
            Some(b.as_str())
        );
        assert!(load_manifest(&profiles, &b).unwrap().launch_sync_pending);

        let steam = dir.join("Steam");
        write_file(
            &steam
                .join("userdata")
                .join("111")
                .join("config")
                .join("localconfig.vdf"),
            &localconfig("-old"),
        );
        let retried = switch_profile_to_outcome(
            &profiles,
            &root,
            &b,
            unlocked(),
            AbsorbOptions {
                steam_roots: Some(std::slice::from_ref(&steam)),
                ..no_steam()
            },
            |_| {},
        )
        .unwrap();
        assert_eq!(retried.steam_write, Some(LaunchWriteReason::NotRequested));
        assert_eq!(
            crate::launch::read_launch_options_from(std::slice::from_ref(&steam)),
            "-old"
        );
        assert!(load_manifest(&profiles, &b).unwrap().launch_sync_pending);
        cleanup(&dir);
    }

    #[test]
    fn switch_replaces_surface_and_keeps_official_files() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/steam.inf"), "appID=440\n");
        write_live(&root.join("tf/tf2_misc_dir.vpk"), "official\n");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(
            &root.join("tf/cfg/overrides/autoexec.cfg"),
            "fov_desired 90\n",
        );
        write_live(
            &root.join("tf/custom/hud/resource/ui/hudlayout.res"),
            "hud-a\n",
        );
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[
                ("tf/cfg/config.cfg", b"binds-b\n"),
                ("tf/cfg/overrides/autoexec.cfg", b"fov_desired 110\n"),
                ("tf/custom/alt/note.txt", b"alt\n"),
            ],
        );

        let mut steps = Vec::new();
        let library = switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |step| {
            steps.push(step)
        })
        .unwrap();
        assert_eq!(library.active_profile_id.as_deref(), Some(b.as_str()));
        assert_eq!(
            steps_of(&steps),
            vec![
                SwitchStep::Closed,
                SwitchStep::Pack,
                SwitchStep::Remove,
                SwitchStep::Write,
                SwitchStep::Cloud,
                SwitchStep::Done,
            ]
        );
        assert_eq!(
            fs::read(root.join("tf/cfg/overrides/autoexec.cfg")).unwrap(),
            b"fov_desired 110\n"
        );
        assert_eq!(
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            b"binds-b\n"
        );
        assert_eq!(
            fs::read(root.join("tf/custom/alt/note.txt")).unwrap(),
            b"alt\n"
        );
        assert!(!root
            .join("tf/custom/hud/resource/ui/hudlayout.res")
            .exists());
        assert_eq!(fs::read(root.join("tf/steam.inf")).unwrap(), b"appID=440\n");
        assert_eq!(
            fs::read(root.join("tf/tf2_misc_dir.vpk")).unwrap(),
            b"official\n"
        );
        assert!(root.join("tf/cfg").is_dir());
        cleanup(&dir);
    }

    /// Closed at any point and tried again, a switch leaves no file under the
    /// other profile's spelling.
    #[test]
    fn profiles_whose_names_differ_in_case_switch_both_ways() {
        let files = [
            ("tf/cfg/config.cfg", "binds\n"),
            ("tf/custom/pack/a0.txt", "same\n"),
            ("tf/custom/pack/a1.txt", "a\n"),
            ("tf/custom/pack/dir/b.txt", "same\n"),
        ];
        let others = [
            ("tf/cfg/config.cfg", "binds\n"),
            ("tf/custom/pack/A0.txt", "same\n"),
            ("tf/custom/pack/A1.txt", "b\n"),
            ("tf/custom/pack/Dir/b.txt", "same\n"),
        ];
        for at in 1.. {
            let dir = crate::test_temp_dir();
            let profiles = dir.join("execs").join("profiles");
            let root = dir.join("Team Fortress 2");
            write_live(&root.join("tf/steam.inf"), "appID=440\n");
            for (path, text) in files {
                write_live(&root.join(path), text);
            }
            let a = save(&profiles, &root, "A");
            let other_files = others.map(|(path, text)| (path, text.as_bytes()));
            let b = library_profile(&profiles, &root, "B", &other_files);
            let switch = |id: &str| {
                switch_profile_to(&profiles, &root, id, unlocked(), no_steam(), |_| {}).unwrap();
            };
            let folds = crate::hash::folds_case(&root);
            let spelled = |name: String| if folds { name.to_lowercase() } else { name };
            let live = || {
                let entries = crate::surface::inventory_live_surface_for_absorb(&root, None);
                let mut names: Vec<_> = entries
                    .unwrap()
                    .entries
                    .into_iter()
                    .map(|entry| {
                        (
                            spelled(entry.dest_rel),
                            fs::read_to_string(entry.source).unwrap(),
                        )
                    })
                    .collect();
                names.sort();
                names
            };
            let expected = |files: &[(&str, &str)]| {
                let mut files: Vec<_> = files
                    .iter()
                    .map(|(path, text)| (spelled(path.to_string()), text.to_string()))
                    .collect();
                files.sort();
                files
            };
            let looks = std::cell::Cell::new(0);
            let look = move || {
                looks.set(looks.get() + 1);
                assert!(looks.get() != at, "the app closed");
                Vec::new()
            };
            let first = std::panic::AssertUnwindSafe(|| {
                crate::profile::with_profile_process_sampler(look, || switch(&b))
            });
            let closed = std::panic::catch_unwind(first).is_err();
            switch(&b);
            assert_eq!(live(), expected(&others), "closed at {at}");
            switch(&a);
            assert_eq!(live(), expected(&files), "closed at {at}");
            cleanup(&dir);
            if !closed {
                break;
            }
        }
    }

    #[test]
    fn remove_keeps_modified_and_unknown_files() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/cfg/overrides/keep.cfg"), "original\n");
        write_live(&root.join("tf/custom/pack/a.txt"), "a\n");
        let a = save(&profiles, &root, "A");
        write_live(&root.join("tf/custom/pack/a.txt"), "user-changed\n");
        write_live(&root.join("tf/custom/stray/extra.txt"), "stray\n");

        let files: Vec<SwitchCleanupFile> = load_manifest(&profiles, &a)
            .unwrap()
            .files
            .into_iter()
            .map(|file| SwitchCleanupFile {
                path: file.path,
                sha256: file.sha256,
            })
            .collect();
        remove_unmodified_live(&root, &files, &[]).unwrap();
        assert_eq!(
            fs::read(root.join("tf/custom/pack/a.txt")).unwrap(),
            b"user-changed\n"
        );
        assert_eq!(
            fs::read(root.join("tf/custom/stray/extra.txt")).unwrap(),
            b"stray\n"
        );
        assert!(!root.join("tf/cfg/overrides/keep.cfg").exists());
        assert!(!root.join("tf/cfg/config.cfg").exists());
        cleanup(&dir);
    }

    #[test]
    fn extra_hud_stays_in_the_library_without_an_absorb_deletion() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "unbindall\n");
        let plain = save(&profiles, &root, "Plain");
        let info = b"\"HUD\" { \"ui_version\" \"3\" }\n";
        let both = library_profile(
            &profiles,
            &root,
            "Both",
            &[
                ("tf/cfg/config.cfg", b"unbindall\n"),
                ("tf/custom/ahud/info.vdf", info),
                ("tf/custom/zhud/info.vdf", info),
            ],
        );
        let mut manifest = load_manifest(&profiles, &both).unwrap();
        manifest.hud_selected_root = Some("ahud".into());
        crate::profile::save_manifest(&profiles, &root, &manifest, unlocked()).unwrap();
        switch_profile_to(&profiles, &root, &plain, unlocked(), no_steam(), |_| {}).unwrap();
        switch_profile_to(&profiles, &root, &both, unlocked(), no_steam(), |_| {}).unwrap();

        assert!(root.join("tf/custom/ahud/info.vdf").is_file());
        assert!(!root.join("tf/custom/-zhud/info.vdf").exists());
        assert!(!root.join("tf/custom/zhud/info.vdf").exists());
        assert_eq!(crate::hud::live_hud_names(&root).len(), 1);
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &both,
                "tf/custom/zhud/info.vdf"
            ))
            .unwrap(),
            info
        );
        let result = absorb_owned_to(&profiles, &root, unlocked(), no_steam()).unwrap();
        assert!(!result.delta.has_pack_changes(), "{:?}", result.delta);
        assert!(load_manifest(&profiles, &both)
            .unwrap()
            .files
            .iter()
            .any(|file| file.path == "tf/custom/zhud/info.vdf"));
        switch_profile_to(&profiles, &root, &plain, unlocked(), no_steam(), |_| {}).unwrap();
        assert!(crate::hud::live_hud_names(&root).is_empty());
        switch_profile_to(&profiles, &root, &both, unlocked(), no_steam(), |_| {}).unwrap();
        assert_eq!(crate::hud::live_hud_names(&root).len(), 1);
        assert!(
            !crate::absorb::scan_absorb_delta_to(&profiles, &root, no_steam())
                .unwrap()
                .has_pack_changes()
        );
        cleanup(&dir);
    }

    #[test]
    fn legacy_target_requires_explicit_choice_independent_of_another_profiles_live_hud() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "unbindall\n");
        let _plain = save(&profiles, &root, "Plain");
        let info = b"\"HUD\" { \"ui_version\" \"3\" }\n";
        let both = library_profile(
            &profiles,
            &root,
            "Both",
            &[
                ("tf/cfg/config.cfg", b"unbindall\n"),
                ("tf/custom/ahud/info.vdf", info),
                ("tf/custom/zhud/info.vdf", info),
            ],
        );
        write_live(
            &root.join("tf/custom/zhud/info.vdf"),
            std::str::from_utf8(info).unwrap(),
        );
        assert_eq!(
            switch_profile_to(&profiles, &root, &both, unlocked(), no_steam(), |_| {}).unwrap_err(),
            ProfileError::HudReviewRequired
        );
        assert!(root.join("tf/custom/zhud/info.vdf").is_file());
        let review = crate::hud::get_hud_ownership_to(&profiles, &root, &both).unwrap();
        assert!(review.selected_hud.is_none());
        crate::hud::select_profile_hud_to(
            &profiles,
            &root,
            &both,
            "ahud",
            &review.fingerprint,
            unlocked(),
        )
        .unwrap();
        assert!(
            root.join("tf/custom/zhud/info.vdf").is_file(),
            "Choosing an inactive profile's HUD must not touch the live profile"
        );
        switch_profile_to(&profiles, &root, &both, unlocked(), no_steam(), |_| {}).unwrap();

        let mounted = crate::hud::live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        assert_eq!(mounted[0].name, "ahud");
        assert!(!root.join("tf/custom/-ahud").exists());
        assert!(!root.join("tf/custom/zhud").exists());
        assert!(
            !crate::absorb::scan_absorb_delta_to(&profiles, &root, no_steam())
                .unwrap()
                .has_pack_changes()
        );
        cleanup(&dir);
    }

    #[test]
    fn dual_write_on_switch() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        let steam = dir.join("Steam");
        write_file(
            &steam
                .join("userdata")
                .join("111")
                .join("config")
                .join("localconfig.vdf"),
            &localconfig("-novid"),
        );
        fs::create_dir_all(steam.join("userdata").join("111").join("440")).unwrap();
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );

        switch_profile_to(
            &profiles,
            &root,
            &b,
            unlocked(),
            AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(std::slice::from_ref(&steam)),
            },
            |_| {},
        )
        .unwrap();
        assert_eq!(
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            b"binds-b\n"
        );
        assert_eq!(
            fs::read(
                steam
                    .join("userdata")
                    .join("111")
                    .join("440")
                    .join("remote")
                    .join("cfg")
                    .join("config.cfg")
            )
            .unwrap(),
            b"binds-b\n"
        );
        cleanup(&dir);
    }

    #[test]
    fn refuse_while_running_and_unknown_profile() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "x\n");
        let a = save(&profiles, &root, "A");
        let err =
            switch_profile_to(&profiles, &root, &a, [tf2_name()], no_steam(), |_| {}).unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);
        let err = switch_profile_to(&profiles, &root, "missing", unlocked(), no_steam(), |_| {})
            .unwrap_err();
        assert_eq!(err, ProfileError::UnknownProfile);
        cleanup(&dir);
    }

    #[test]
    fn switching_to_active_is_noop() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "x\n");
        let a = save(&profiles, &root, "A");
        let mut steps = Vec::new();
        let library = switch_profile_to(&profiles, &root, &a, unlocked(), no_steam(), |step| {
            steps.push(step)
        })
        .unwrap();
        assert_eq!(library.active_profile_id.as_deref(), Some(a.as_str()));
        assert_eq!(steps_of(&steps), vec![SwitchStep::Closed, SwitchStep::Done]);
        cleanup(&dir);
    }

    #[test]
    fn a_missing_source_file_fails_before_any_live_file_is_removed() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/cfg/overrides/autoexec.cfg"), "fov 90\n");
        write_live(&root.join("tf/custom/hud/info.vdf"), "hud-a\n");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[
                ("tf/cfg/config.cfg", b"binds-b\n"),
                ("tf/custom/alt/note.txt", b"alt\n"),
            ],
        );
        // The library lost one of B's files (deleted app data, failed import).
        fs::remove_file(exclusive_file_path(&profiles, &b, "tf/custom/alt/note.txt")).unwrap();
        let before = (
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            fs::read(root.join("tf/cfg/overrides/autoexec.cfg")).unwrap(),
            fs::read(root.join("tf/custom/hud/info.vdf")).unwrap(),
        );

        let mut steps = Vec::new();
        let err = switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |step| {
            steps.push(step)
        })
        .unwrap_err();

        assert!(err.message().contains("tf/custom/alt/note.txt"), "{err:?}");
        // Pre-flight, so nothing was removed and the pointer is intact.
        assert!(!steps.contains(&SwitchProgress::new(SwitchStep::Remove)));
        assert_eq!(
            (
                fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
                fs::read(root.join("tf/cfg/overrides/autoexec.cfg")).unwrap(),
                fs::read(root.join("tf/custom/hud/info.vdf")).unwrap(),
            ),
            before
        );
        assert_eq!(
            load_library_from(&profiles, Some(&root))
                .unwrap()
                .active_profile_id
                .as_deref(),
            Some(a.as_str())
        );
        cleanup(&dir);
    }

    #[test]
    fn a_corrupt_target_source_fails_before_remove() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/custom/ahud/info.vdf"), "hud-a\n");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );
        assert!(validate_profile_switch_target(&profiles, &root, &b).is_ok());
        fs::write(
            exclusive_file_path(&profiles, &b, "tf/cfg/config.cfg"),
            b"tampered",
        )
        .unwrap();

        let index_before = fs::read(profiles.join("index.json")).unwrap();
        let preflight = validate_profile_switch_target(&profiles, &root, &b).unwrap_err();
        assert!(preflight.message().contains("integrity verification"));
        assert_eq!(fs::read(profiles.join("index.json")).unwrap(), index_before);
        assert_eq!(
            validate_profile_switch_target(&profiles, &root, "unknown").unwrap_err(),
            ProfileError::UnknownProfile
        );
        assert!(validate_profile_switch_target(&profiles, &dir.join("other TF2"), &b).is_err());

        let mut steps = Vec::new();
        let err = switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |step| {
            steps.push(step)
        })
        .unwrap_err();
        assert!(err.message().contains("integrity verification"), "{err:?}");
        assert!(!steps.iter().any(|step| step.step == SwitchStep::Remove));
        assert_eq!(
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            b"binds-a\n"
        );
        assert_eq!(
            fs::read(root.join("tf/custom/ahud/info.vdf")).unwrap(),
            b"hud-a\n"
        );
        assert_eq!(
            load_library_from(&profiles, Some(&root))
                .unwrap()
                .active_profile_id
                .as_deref(),
            Some(a.as_str())
        );
        cleanup(&dir);
    }

    #[test]
    fn a_failure_after_the_remove_step_clears_the_active_profile() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/cfg/overrides/autoexec.cfg"), "fov 90\n");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[
                ("tf/cfg/config.cfg", b"binds-b\n"),
                ("tf/custom/alt/note.txt", b"alt\n"),
            ],
        );
        assert_eq!(
            load_library_from(&profiles, Some(&root))
                .unwrap()
                .active_profile_id
                .as_deref(),
            Some(a.as_str())
        );
        // A directory sitting where one of B's files must land: the write fails
        // after the remove step, exactly like an AV lock or a full disk.
        fs::create_dir_all(root.join("tf/custom/alt/note.txt/blocker")).unwrap();

        let err =
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap_err();

        assert!(err.message().contains("mid-switch"), "{err:?}");
        let mut left = Vec::new();
        walk(&root, &mut left);
        assert!(
            !left
                .iter()
                .any(|name| name.ends_with(crate::hash::PART_SUFFIX)),
            "{left:?}"
        );
        // A's files are gone from the live tree. If the index still named A,
        // the next auto-absorb would absorb their absence into A and destroy it.
        assert!(!root.join("tf/cfg/overrides/autoexec.cfg").exists());
        let library = load_library_from(&profiles, Some(&root)).unwrap();
        assert_eq!(
            library.active_profile_id, None,
            "a half-replaced live tree must not stay pointed at the old profile"
        );
        cleanup(&dir);
    }

    #[test]
    fn active_commit_failure_keeps_a_durable_snapshot_and_never_emits_done() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );
        let index_part = crate::hash::part_path(&crate::profile::index_file(&profiles));
        let mut steps = Vec::new();
        let err = switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |step| {
            if step.step == SwitchStep::Cloud {
                fs::create_dir_all(&index_part).unwrap();
            }
            steps.push(step);
        })
        .unwrap_err();

        assert!(err.message().contains("mid-switch"), "{err:?}");
        assert!(!steps.iter().any(|step| step.step == SwitchStep::Done));
        let library = load_library_from(&profiles, Some(&root)).unwrap();
        assert_eq!(library.active_profile_id, None);
        assert_eq!(
            library.pending_switch_profile_id.as_deref(),
            Some(b.as_str())
        );
        let pending = pending_switch_to(&profiles, &root).unwrap().unwrap();
        assert!(pending.cleanup_files.iter().any(|file| {
            file.path == "tf/cfg/config.cfg" && file.sha256 == crate::hash::sha256_hex(b"binds-b\n")
        }));

        // Even if B changes while recovery is pending, the immutable journal
        // still knows how to remove bytes written by the failed attempt.
        fs::remove_dir_all(&index_part).unwrap();
        put_exclusive_file_to(
            &profiles,
            &root,
            &b,
            "tf/cfg/config.cfg",
            b"binds-b-new\n",
            unlocked(),
        )
        .unwrap();
        let mut active_at_done = false;
        switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |step| {
            if step.step == SwitchStep::Done {
                active_at_done = load_library_from(&profiles, Some(&root))
                    .unwrap()
                    .active_profile_id
                    .as_deref()
                    == Some(b.as_str());
            }
        })
        .unwrap();
        assert!(
            active_at_done,
            "Done must follow the durable active-id commit"
        );
        assert_eq!(
            fs::read(root.join("tf/cfg/config.cfg")).unwrap(),
            b"binds-b-new\n"
        );
        assert_eq!(
            load_library_from(&profiles, Some(&root))
                .unwrap()
                .pending_switch_profile_id,
            None
        );
        cleanup(&dir);
    }

    #[test]
    fn kept_external_pack_requires_handoff_before_switching_unique_or_conflicting_paths() {
        for conflict in [false, true] {
            let dir = crate::test_temp_dir();
            let profiles = dir.join("execs/profiles");
            let root = dir.join("Team Fortress 2");
            write_live(&root.join("tf/cfg/config.cfg"), "a\n");
            let a = save(&profiles, &root, "A");
            let mut target: Vec<(&str, &[u8])> = vec![("tf/cfg/config.cfg", b"b\n")];
            if conflict {
                target.push(("tf/custom/shared.vpk", b"target pack"));
            }
            let b = library_profile(&profiles, &root, "B", &target);
            write_live(&root.join("tf/custom/shared.vpk"), "external pack");
            crate::absorb::absorb_packs_to(
                &profiles,
                &root,
                crate::absorb::PackChoice::Keep,
                unlocked(),
                no_steam(),
            )
            .unwrap();
            let before_index = fs::read(crate::profile::index_file(&profiles)).unwrap();

            assert_eq!(
                switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {})
                    .unwrap_err(),
                ProfileError::KeptPackHandoff(vec!["shared.vpk".into()])
            );
            assert_eq!(
                fs::read(root.join("tf/custom/shared.vpk")).unwrap(),
                b"external pack"
            );
            assert_eq!(fs::read(root.join("tf/cfg/config.cfg")).unwrap(), b"a\n");
            assert_eq!(
                fs::read(crate::profile::index_file(&profiles)).unwrap(),
                before_index
            );

            // CaptureKept is the explicit capture decision. The original bytes now
            // survive in A even when B has a same-path replacement.
            crate::absorb::absorb_packs_to(
                &profiles,
                &root,
                crate::absorb::PackChoice::CaptureKept,
                unlocked(),
                no_steam(),
            )
            .unwrap();
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap();
            assert_eq!(
                fs::read(exclusive_file_path(&profiles, &a, "tf/custom/shared.vpk")).unwrap(),
                b"external pack"
            );
            if conflict {
                assert_eq!(
                    fs::read(root.join("tf/custom/shared.vpk")).unwrap(),
                    b"target pack"
                );
            } else {
                assert!(!root.join("tf/custom/shared.vpk").exists());
            }
            cleanup(&dir);
        }
    }

    #[test]
    fn target_crosshair_script_collision_refuses_switch_before_remove() {
        for vpk in [false, true] {
            let dir = crate::test_temp_dir();
            let profiles = dir.join("execs/profiles");
            let root = dir.join("Team Fortress 2");
            write_live(&root.join("tf/cfg/config.cfg"), "a\n");
            let a = save(&profiles, &root, "A");
            let b = library_profile(
                &profiles,
                &root,
                "B",
                &[
                    ("tf/cfg/config.cfg", b"b\n"),
                    (
                        "tf/custom/execs-crosshairs/scripts/tf_weapon_bat.txt",
                        b"crosshair script",
                    ),
                ],
            );
            crate::profile::mutate_profile_files_to(
                &profiles,
                &root,
                &b,
                &[],
                &[],
                crate::profile::ProfileLiveProjection::LibraryOnly,
                unlocked(),
                |manifest| {
                    manifest.crosshair = Some(
                        serde_json::from_value(serde_json::json!({"id":"execs-crosshairs"}))
                            .unwrap(),
                    );
                    Ok(())
                },
            )
            .unwrap();
            if vpk {
                let bytes = crate::vpk::write_vpk_v1(&std::collections::BTreeMap::from([(
                    "Scripts/TF_WEAPON_BAT.TXT".into(),
                    b"mod script".to_vec(),
                )]));
                put_exclusive_file_to(
                    &profiles,
                    &root,
                    &b,
                    "tf/custom/other.vpk",
                    &bytes,
                    unlocked(),
                )
                .unwrap();
            } else {
                put_exclusive_file_to(
                    &profiles,
                    &root,
                    &b,
                    "tf/custom/other/Scripts/TF_WEAPON_BAT.TXT",
                    b"mod script",
                    unlocked(),
                )
                .unwrap();
            }
            let before = fs::read(crate::profile::index_file(&profiles)).unwrap();
            let err = switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {})
                .unwrap_err();
            assert!(err.message().contains("tf_weapon_bat"), "{err:?}");
            assert!(err.message().contains("other"), "{err:?}");
            assert_eq!(
                fs::read(crate::profile::index_file(&profiles)).unwrap(),
                before
            );
            assert_eq!(fs::read(root.join("tf/cfg/config.cfg")).unwrap(), b"a\n");
            assert_eq!(
                load_library_from(&profiles, Some(&root))
                    .unwrap()
                    .active_profile_id
                    .as_deref(),
                Some(a.as_str())
            );
            assert!(!root.join("tf/custom/execs-crosshairs").exists());
            let conflict_path = if vpk {
                "tf/custom/other.vpk"
            } else {
                "tf/custom/other/Scripts/TF_WEAPON_BAT.TXT"
            };
            crate::profile::mutate_profile_files_to(
                &profiles,
                &root,
                &b,
                &[],
                &[conflict_path.to_string()],
                crate::profile::ProfileLiveProjection::LibraryOnly,
                unlocked(),
                |_| Ok(()),
            )
            .unwrap();
            let unrelated = crate::vpk::write_vpk_v1(&std::collections::BTreeMap::from([(
                "scripts/tf_weapon_shotgun.txt".into(),
                b"unrelated script".to_vec(),
            )]));
            put_exclusive_file_to(
                &profiles,
                &root,
                &b,
                "tf/custom/other.vpk",
                &unrelated,
                unlocked(),
            )
            .unwrap();
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap();
            assert!(root
                .join("tf/custom/execs-crosshairs/scripts/tf_weapon_bat.txt")
                .exists());
            cleanup(&dir);
        }
    }

    #[test]
    fn deleted_active_profile_blocks_switch_until_live_setup_is_captured() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs/profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "a\n");
        write_live(&root.join("tf/custom/old.vpk"), "old pack");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[
                ("tf/cfg/config.cfg", b"b\n"),
                ("tf/custom/new.vpk", b"new pack"),
            ],
        );
        delete_profile_to(&profiles, &root, &a, true, unlocked()).unwrap();
        assert!(pending_live_handoff_to(&profiles, &root).unwrap());
        let before_index = fs::read(crate::profile::index_file(&profiles)).unwrap();
        assert_eq!(
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap_err(),
            ProfileError::PendingLiveHandoff
        );
        assert_eq!(
            fs::read(crate::profile::index_file(&profiles)).unwrap(),
            before_index
        );
        assert_eq!(
            fs::read(root.join("tf/custom/old.vpk")).unwrap(),
            b"old pack"
        );
        assert!(!root.join("tf/custom/new.vpk").exists());

        let snapshot = save(&profiles, &root, "Retained setup");
        assert!(!pending_live_handoff_to(&profiles, &root).unwrap());
        switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap();
        assert!(!root.join("tf/custom/old.vpk").exists());
        assert_eq!(
            fs::read(root.join("tf/custom/new.vpk")).unwrap(),
            b"new pack"
        );
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &snapshot,
                "tf/custom/old.vpk"
            ))
            .unwrap(),
            b"old pack"
        );
        cleanup(&dir);
    }

    /// A switch used to answer Update to a prompt the user never saw: a pack
    /// missing from the live tree was deleted from the old profile's library
    /// and its Keep list was wiped. The pack step now takes only what was
    /// added; a removed pack comes back when the user switches back.
    #[test]
    fn switching_away_keeps_a_removed_packs_library_copy_and_the_keep_list() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/custom/old/pack.txt"), "old\n");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );
        // The user kept `extra` out of the profile, then deleted `old`, and
        // switched without answering the prompt about it.
        write_live(&root.join("tf/custom/extra/note.txt"), "extra\n");
        crate::absorb::absorb_packs_to(
            &profiles,
            &root,
            crate::absorb::PackChoice::Keep,
            unlocked(),
            no_steam(),
        )
        .unwrap();
        fs::remove_dir_all(root.join("tf/custom/old")).unwrap();
        write_live(&root.join("tf/custom/new/pack.txt"), "new\n");

        assert_eq!(
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap_err(),
            ProfileError::KeptPackHandoff(vec!["extra".into()])
        );
        assert!(root.join("tf/custom/extra/note.txt").is_file());
        // Explicitly taking the kept pack out of the live tree resolves the
        // handoff without silently changing the old profile's Keep answer.
        fs::remove_dir_all(root.join("tf/custom/extra")).unwrap();
        switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap();

        let manifest = load_manifest(&profiles, &a).unwrap();
        assert!(
            manifest
                .files
                .iter()
                .any(|f| f.path == "tf/custom/old/pack.txt"),
            "the removed pack must keep its library copy"
        );
        assert!(
            exclusive_file_path(&profiles, &a, "tf/custom/old/pack.txt").is_file(),
            "the removed pack's bytes must survive the switch"
        );
        assert!(
            manifest
                .files
                .iter()
                .any(|f| f.path == "tf/custom/new/pack.txt"),
            "an added pack is absorbed so it does not leak into B"
        );
        assert!(
            !root.join("tf/custom/new").exists(),
            "and then removed from the live tree"
        );
        assert_eq!(manifest.ignored_packs, vec!["extra".to_string()]);
        assert!(!root.join("tf/custom/extra").exists());

        // Switching back writes the removed pack out again: exact replace.
        switch_profile_to(&profiles, &root, &a, unlocked(), no_steam(), |_| {}).unwrap();
        assert_eq!(
            fs::read(root.join("tf/custom/old/pack.txt")).unwrap(),
            b"old\n"
        );
        cleanup(&dir);
    }

    /// With no active profile a switch had nothing to remove, so the retry
    /// after a failed switch merged the two profiles' packs. The index now
    /// remembers whose Remove step was cut off.
    #[test]
    fn a_retry_after_a_failed_switch_finishes_the_remove_step() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        write_live(&root.join("tf/custom/ahud/info.vdf"), "a\n");
        write_live(&root.join("tf/custom/ahud/resource/ui/z.res"), "z\n");
        let a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[
                ("tf/cfg/config.cfg", b"binds-b\n"),
                ("tf/custom/alt/note.txt", b"alt\n"),
            ],
        );
        // Fail the write step after the removal of `ahud` began but before
        // every file went: block B's write.
        fs::create_dir_all(root.join("tf/custom/alt/note.txt/blocker")).unwrap();
        // ... and make one of A's files un-removable by hashing differently.
        write_live(
            &root.join("tf/custom/ahud/resource/ui/z.res"),
            "edited-after\n",
        );
        let err =
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap_err();
        assert!(err.message().contains("mid-switch"), "{err:?}");
        let library = load_library_from(&profiles, Some(&root)).unwrap();
        assert_eq!(library.active_profile_id, None);
        assert_eq!(library.interrupted_profile_id.as_deref(), Some(a.as_str()));

        // The pack step absorbed the edit into A before the failure, so the
        // live file now hashes as A's again. Unblock and retry.
        fs::remove_dir_all(root.join("tf/custom/alt/note.txt")).unwrap();
        switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap();

        assert!(
            !root.join("tf/custom/ahud").exists(),
            "the retry must finish removing A's files instead of merging"
        );
        assert_eq!(
            fs::read(root.join("tf/custom/alt/note.txt")).unwrap(),
            b"alt\n"
        );
        let library = load_library_from(&profiles, Some(&root)).unwrap();
        assert_eq!(library.active_profile_id.as_deref(), Some(b.as_str()));
        assert_eq!(library.interrupted_profile_id, None);
        cleanup(&dir);
    }

    #[test]
    fn a_manifest_path_outside_the_file_safe_surface_is_refused() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "binds-a\n");
        let _a = save(&profiles, &root, "A");
        let b = library_profile(
            &profiles,
            &root,
            "B",
            &[("tf/cfg/config.cfg", b"binds-b\n")],
        );

        // Hand-edited / legacy manifest naming a game binary.
        let mut manifest = load_manifest(&profiles, &b).unwrap();
        manifest.files.push(ProfileFile {
            path: "bin/x64/client.dll".into(),
            sha256: crate::hash::sha256_hex(b"x"),
            storage: FileStorage::Exclusive,
        });
        let json = serde_json::to_string_pretty(&manifest).unwrap();
        fs::write(
            crate::profile::manifest_file(&profiles, &b),
            format!("{json}\n"),
        )
        .unwrap();

        let err =
            switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {}).unwrap_err();
        assert_eq!(
            err,
            ProfileError::ForbiddenPath("bin/x64/client.dll".into())
        );
        assert!(!root.join("bin/x64/client.dll").exists());
        cleanup(&dir);
    }

    #[test]
    fn switching_to_colly_preserves_ignored_legacy_oxide_and_only_mounts_colly() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs/profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/cfg/config.cfg"), "unbindall\n");
        write_live(
            &root.join("tf/custom/rayshud/info.vdf"),
            "\"HUD\" { \"ui_version\" \"3\" } // current HUD\n",
        );
        let oxide = save(&profiles, &root, "Oxide");
        let colly = library_profile(
            &profiles,
            &root,
            "Colly",
            &[
                ("tf/cfg/config.cfg", b"unbindall\n"),
                (
                    "tf/custom/Colly-HUD/info.vdf",
                    b"\"HUD\" { \"ui_version\" \"3\" } // colly\n",
                ),
                (
                    "tf/custom/grape-oxide/info.vdf",
                    b"\"HUD\" { \"ui_version\" \"3\" } // old profile copy\n",
                ),
            ],
        );
        let mut manifest = load_manifest(&profiles, &colly).unwrap();
        manifest.hud = Some(crate::profile::HudRecord {
            id: "colly-hud".into(),
            hash: None,
            source: crate::profile::HudSource::Local,
            options: Default::default(),
            files_sha256: None,
        });
        crate::profile::save_manifest(&profiles, &root, &manifest, unlocked()).unwrap();
        write_live(
            &root.join("tf/custom/-grape-oxide/info.vdf"),
            "\"HUD\" { \"ui_version\" \"3\" } // manually edited oxide\n",
        );
        let mut before = load_manifest(&profiles, &oxide).unwrap();
        before.ignored_packs.push("-grape-oxide".into());
        crate::profile::save_manifest(&profiles, &root, &before, unlocked()).unwrap();
        assert_eq!(
            switch_profile_to(&profiles, &root, &colly, unlocked(), no_steam(), |_| {})
                .unwrap_err(),
            ProfileError::HudLiveReviewRequired
        );
        let review = crate::hud::get_hud_ownership_to(&profiles, &root, &oxide).unwrap();
        crate::hud::select_profile_hud_to(
            &profiles,
            &root,
            &oxide,
            "rayshud",
            &review.fingerprint,
            unlocked(),
        )
        .unwrap();
        switch_profile_to(&profiles, &root, &colly, unlocked(), no_steam(), |_| {}).unwrap();
        let mounted = crate::hud::live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        assert_eq!(mounted[0].name, "Colly-HUD");
        let backups: Vec<PathBuf> = fs::read_dir(
            root.join("tf/custom")
                .join(crate::surface::HUD_BACKUP_CONTAINER),
        )
        .unwrap()
        .map(|entry| entry.unwrap().path().join("-grape-oxide/info.vdf"))
        .filter(|path| path.is_file())
        .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            fs::read(&backups[0]).unwrap(),
            b"\"HUD\" { \"ui_version\" \"3\" } // manually edited oxide\n"
        );
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &colly,
                "tf/custom/grape-oxide/info.vdf"
            ))
            .unwrap(),
            b"\"HUD\" { \"ui_version\" \"3\" } // old profile copy\n"
        );
        let result = absorb_owned_to(&profiles, &root, unlocked(), no_steam()).unwrap();
        assert!(!result.delta.has_pack_changes(), "{:?}", result.delta);
        cleanup(&dir);
    }

    /// Both profiles have every file, each with its own bytes, so the list of
    /// files to remove names each place twice.
    #[test]
    fn several_writers_switch_between_the_same_places() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = dir.join("Team Fortress 2");
        write_live(&root.join("tf/steam.inf"), "appID=440\n");
        let paths: Vec<String> = (0..40)
            .map(|at| format!("tf/custom/pack/part{}/f{at}.txt", at % 7))
            .collect();
        let make = |name: &str| {
            let files: Vec<_> = paths
                .iter()
                .map(|path| (path.as_str(), name.as_bytes()))
                .collect();
            library_profile(&profiles, &root, name, &files)
        };
        let made = [("A", make("A")), ("B", make("B"))];
        let look: crate::profile::SharedLook = std::sync::Arc::new(Vec::new);
        crate::profile::with_shared_look(&look, || {
            for (name, id) in made.iter().cycle().take(10) {
                switch_profile_to(&profiles, &root, id, unlocked(), no_steam(), |_| {}).unwrap();
                for path in &paths {
                    assert_eq!(fs::read(live_path(&root, path)).unwrap(), name.as_bytes());
                }
            }
        });
        cleanup(&dir);
    }

    #[test]
    fn a_game_that_starts_at_any_moment_stops_the_switch_and_the_next_one_finishes_it() {
        let dir = crate::test_temp_dir();
        let mut stopped = 0;
        for at in 0.. {
            let profiles = dir.join(format!("{at}/execs/profiles"));
            let root = dir.join(format!("{at}/Team Fortress 2"));
            write_live(&root.join("tf/custom/ahud/info.vdf"), "a\n");
            write_live(&root.join("tf/custom/ahud/resource/ui/z.res"), "z\n");
            save(&profiles, &root, "A");
            let b = library_profile(
                &profiles,
                &root,
                "B",
                &[
                    ("tf/custom/ahud/info.vdf", b"b\n"),
                    ("tf/custom/alt/one.txt", b"one\n"),
                    ("tf/custom/alt/two/two.txt", b"two\n"),
                ],
            );
            let switch = |looks: usize| {
                let mut left = looks;
                let started = std::rc::Rc::new(std::cell::RefCell::new(None));
                let (seen, live) = (started.clone(), root.clone());
                let names = move || {
                    if left > 0 {
                        left -= 1;
                        return Vec::new();
                    }
                    if seen.borrow().is_none() {
                        *seen.borrow_mut() = Some(contents(&live));
                    }
                    vec![tf2_name().to_string()]
                };
                let result = crate::profile::with_profile_process_sampler(names, || {
                    switch_profile_to(&profiles, &root, &b, unlocked(), no_steam(), |_| {})
                });
                let started = started.borrow().clone();
                (result.is_ok(), started)
            };
            let (finished, started) = switch(at);
            if finished {
                stopped = at;
                break;
            }
            // Not one file changed after the game was there.
            assert_eq!(contents(&root), started.unwrap(), "look {at}");
            assert!(switch(usize::MAX).0, "look {at}");
            let of_b = [
                ("tf/custom/ahud/info.vdf", "b\n"),
                ("tf/custom/alt/one.txt", "one\n"),
                ("tf/custom/alt/two/two.txt", "two\n"),
            ];
            let of_b = of_b.map(|(path, text)| (path.to_string(), text.as_bytes().to_vec()));
            assert_eq!(contents(&root), BTreeMap::from(of_b), "look {at}");
            assert!(!root.join("tf/custom/ahud/resource").exists(), "look {at}");
        }
        assert!(stopped > 8, "{stopped}");
        cleanup(&dir);
    }

    fn contents(root: &Path) -> BTreeMap<String, Vec<u8>> {
        let mut found = Vec::new();
        walk(root, &mut found);
        let prefix = format!("{}/", root.to_string_lossy().replace('\\', "/"));
        found
            .into_iter()
            .filter(|path| Path::new(path).is_file())
            .map(|path| (path.replace(&prefix, ""), fs::read(&path).unwrap()))
            .collect()
    }
}
