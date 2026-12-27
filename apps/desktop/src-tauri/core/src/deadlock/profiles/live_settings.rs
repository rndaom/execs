//! Takes over what the player changed in the game's settings files since execs
//! wrote them, mostly in Deadlock's own menu.
//!
//! Deadlock writes every option it stores back when it closes, so a value that
//! is no longer the one execs wrote is a choice of the player. A line that is
//! missing is not: it only says that Deadlock doesn't keep that option there.

use super::live_gameinfo::{own_value_name, OwnValue};
use super::*;
use crate::deadlock::binds::{changed_binds, hold_quick_cast_convar, take_changed_binds};
use crate::deadlock::crosshair::{
    changed_hero_settings, parse_crosshair_from_map, HERO_SETTINGS_FILE_NAME,
};
use crate::deadlock::gameplay::{
    apply_user_convars, changed_user_convars, parse_gameplay_from_maps,
    resolve_gameplay_user_convars, LOCAL_USER_CONVARS_FILE_NAME,
};
use crate::deadlock::kv::canonical_kv_value;
use crate::deadlock::originals::ChangedFile;
use crate::deadlock::perf::{
    changed_perf_files, deadlock_user_baselines_dir, hold_perf_value, ResolvedPerfTargets,
    ARCHIVE_FILE_NAME, VIDEO_FILE_NAME,
};

/// The lines a profile puts in a settings file, as its settings have them.
fn lines_for(
    manifest: &DeadlockManifest,
    file: &str,
) -> Result<BTreeMap<String, String>, ProfileError> {
    let gameplay = resolve_live_gameplay(manifest);
    Ok(match file {
        VIDEO_FILE_NAME => resolve_perf_targets(&manifest.performance)?.video,
        ARCHIVE_FILE_NAME => {
            let mut lines = resolve_perf_targets(&manifest.performance)?.archive;
            lines.extend(resolve_crosshair_archive_convars(&manifest.crosshair));
            lines.extend(resolve_gameplay_archive_convars(&gameplay));
            lines.extend(resolve_binds_archive_convars(&manifest.binds));
            lines
        }
        HERO_SETTINGS_FILE_NAME => {
            let crosshair = resolve_crosshair_hero_settings_entries(&manifest.crosshair);
            let gameplay = resolve_gameplay_hero_settings_entries(&manifest.gameplay);
            let entries = crosshair.into_iter().chain(gameplay);
            entries.map(|(key, v)| (key.to_string(), v)).collect()
        }
        _ => resolve_gameplay_user_convars(&gameplay),
    })
}

/// Same as `lines_for`, with the values the player set that no setting can hold.
fn lines_to_write(
    manifest: &DeadlockManifest,
    file: &str,
) -> Result<BTreeMap<String, String>, ProfileError> {
    let mut lines = lines_for(manifest, file)?;
    for (key, value) in &mut lines {
        let own = manifest.edits.own_values.get(&own_value_name(file, key));
        if let Some(own) = own.filter(|own| own.instead_of.as_ref() == Some(value)) {
            *value = own.value.clone().unwrap_or_default();
        }
    }
    Ok(lines)
}

/// Whether the player's own value still stands in for what a setting writes.
pub(super) fn is_still_replaced(
    manifest: &DeadlockManifest,
    file: &str,
    key: &str,
    own: &OwnValue,
) -> bool {
    let lines = lines_for(manifest, file).unwrap_or_default();
    own.instead_of.is_some() && lines.get(key) == own.instead_of.as_ref()
}

/// While this file is there, a change stopped partway and the settings files may hold values of
/// another profile.
fn unfinished_mark(data_dir: &Path) -> PathBuf {
    deadlock_user_baselines_dir(data_dir).join("unfinished")
}

pub(super) fn write_live_settings(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    target: &DeadlockManifest,
) -> Result<(), ProfileError> {
    let io = |err: std::io::Error| ProfileError::Io(err.to_string());
    let mark = unfinished_mark(data_dir);
    let dir = deadlock_user_baselines_dir(data_dir);
    fs::create_dir_all(&dir).map_err(io)?;
    write_atomic_within(&dir, &mark, b"").map_err(io)?;

    let lines = |file| lines_to_write(target, file);
    let perf_targets = ResolvedPerfTargets {
        video: lines(VIDEO_FILE_NAME)?,
        archive: lines(ARCHIVE_FILE_NAME)?,
        gameinfo_convars: Vec::new(),
    };
    apply_perf_user_files(data_dir, root, steam_roots, &perf_targets)?;
    let hero_lines = lines(HERO_SETTINGS_FILE_NAME)?;
    let hero_entries: Vec<(&str, String)> = hero_lines
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    apply_hero_settings_entries(data_dir, steam_roots, &hero_entries)?;
    let user_convars = lines(LOCAL_USER_CONVARS_FILE_NAME)?;
    apply_user_convars(data_dir, root, steam_roots, &user_convars)?;
    apply_deadlock_keybinds_file(data_dir, steam_roots, &target.binds)?;
    apply_deadlock_user_keys(data_dir, root, steam_roots, &target.binds)?;

    remove_file_force_within(&dir, &mark).map_err(io)
}

/// Gives the settings of `manifest`, whose values are in the game, what the player changed there.
/// Returns the files with a line no setting can hold: execs leaves that line alone.
pub(super) fn take_changed_settings(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    manifest: &mut DeadlockManifest,
) -> Vec<String> {
    if unfinished_mark(data_dir).exists() {
        return Vec::new();
    }
    let mut changed = changed_perf_files(data_dir, root, steam_roots);
    changed.extend(changed_hero_settings(data_dir, steam_roots));
    changed.extend(changed_user_convars(data_dir, root, steam_roots));
    // Some options are in two files. The newest one counts.
    changed.sort_by_key(|file| file.modified);
    let mut left_alone = BTreeSet::new();
    for file in &changed {
        for (key, value) in &file.values {
            if !take_value(manifest, file, key, value) {
                left_alone.insert(file.name.to_string());
            }
        }
    }
    let binds = changed_binds(data_dir, root, steam_roots);
    take_changed_binds(&mut manifest.binds, binds);
    left_alone.into_iter().collect()
}

/// Returns whether a setting holds the value now.
fn take_value(manifest: &mut DeadlockManifest, file: &ChangedFile, key: &str, value: &str) -> bool {
    let line = |manifest: &DeadlockManifest| -> Option<String> {
        lines_for(manifest, file.name).ok()?.remove(key)
    };
    let Some(instead_of) = line(manifest) else {
        return true;
    };
    for next in with_value(manifest, file.name, key, value) {
        // Without a line the setting leaves the value to Deadlock.
        if line(&next).is_none_or(|now| is_close(&now, value)) {
            *manifest = next;
            manifest
                .edits
                .own_values
                .remove(&own_value_name(file.name, key));
            return true;
        }
    }
    let own = OwnValue {
        instead_of: Some(instead_of),
        value: Some(value.to_string()),
    };
    let name = own_value_name(file.name, key);
    manifest.edits.own_values.insert(name, own);
    false
}

/// The profile with the value in each setting that may be about it.
fn with_value(
    manifest: &DeadlockManifest,
    file: &str,
    key: &str,
    value: &str,
) -> Vec<DeadlockManifest> {
    let mut found = Vec::new();
    let one = BTreeMap::from([(key.to_string(), value.to_string())]);
    let none = BTreeMap::new();

    let is_video = file == VIDEO_FILE_NAME;
    if is_video || file == ARCHIVE_FILE_NAME {
        if let Some(performance) = hold_perf_value(&manifest.performance, is_video, key, value) {
            let mut next = manifest.clone();
            next.performance = performance;
            found.push(next);
        }
    }
    let gameplay = match file {
        HERO_SETTINGS_FILE_NAME => parse_gameplay_from_maps(&one, &none, &none),
        LOCAL_USER_CONVARS_FILE_NAME => parse_gameplay_from_maps(&none, &one, &none),
        ARCHIVE_FILE_NAME => parse_gameplay_from_maps(&none, &none, &one),
        _ => DeadlockGameplayConfig::default(),
    };
    if gameplay != DeadlockGameplayConfig::default() {
        let mut next = manifest.clone();
        next.gameplay = merge_gameplay_configs(&manifest.gameplay, &gameplay);
        found.push(next);
    }
    if key.contains("crosshair_") && manifest.crosshair.enabled {
        let entries = resolve_crosshair_hero_settings_entries(&manifest.crosshair).into_iter();
        let mut values: BTreeMap<String, String> =
            entries.map(|(key, v)| (key.to_string(), v)).collect();
        values.extend(resolve_crosshair_archive_convars(&manifest.crosshair));
        values.extend(one);
        if let Some(crosshair) = parse_crosshair_from_map(&values) {
            let mut next = manifest.clone();
            next.crosshair = crosshair;
            found.push(next);
        }
    }
    if file == ARCHIVE_FILE_NAME {
        if let Some(binds) = hold_quick_cast_convar(&manifest.binds, key, value) {
            let mut next = manifest.clone();
            next.binds = binds;
            found.push(next);
        }
    }
    found
}

/// Sliders in Deadlock's menu give values like 2.171932, which a setting rounds.
fn is_close(a: &str, b: &str) -> bool {
    let (a, b) = (canonical_kv_value(a), canonical_kv_value(b));
    a == b || {
        let numbers = a.parse::<f64>().ok().zip(b.parse::<f64>().ok());
        let whole = !a.contains('.') && !b.contains('.');
        numbers.is_some_and(|(a, b)| !whole && (a - b).abs() <= 0.006)
    }
}

#[cfg(test)]
mod tests;
