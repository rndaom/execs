//! A note on disk while a change writes to the game, so that one cut off by a
//! crash or a power cut can be finished.
//!
//! While the note is there, the game folder can hold parts of two profiles, and
//! nothing in it is taken for a choice of the player.

use super::*;
use crate::deadlock::perf::deadlock_user_baselines_dir;

/// The profile a change is on its way to, by Deadlock folder.
type Notes = BTreeMap<String, String>;

const MAX_NOTE_BYTES: usize = 1024 * 1024;

pub(super) fn note_path(data_dir: &Path) -> PathBuf {
    deadlock_profiles_dir(data_dir).join("unfinished.json")
}

/// Earlier versions put a mark there while they wrote the settings files.
fn older_mark(data_dir: &Path) -> PathBuf {
    deadlock_user_baselines_dir(data_dir).join("unfinished")
}

/// `None` when there is a note that can't be read.
fn read_notes(data_dir: &Path) -> Option<Notes> {
    match read_small_text_bounded(&note_path(data_dir), MAX_NOTE_BYTES) {
        Ok(text) => serde_json::from_str(&text).ok(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            (!older_mark(data_dir).exists()).then(Notes::new)
        }
        Err(_) => None,
    }
}

fn save_notes(data_dir: &Path, notes: &Notes) -> Result<(), ProfileError> {
    let io = |err: std::io::Error| ProfileError::Io(err.to_string());
    let (dir, path) = (deadlock_profiles_dir(data_dir), note_path(data_dir));
    if !notes.is_empty() {
        let bytes = serde_json::to_vec(notes).map_err(|err| ProfileError::Io(err.to_string()))?;
        write_atomic_within(&dir, &path, &bytes).map_err(io)?;
    } else if path.exists() {
        remove_file_force_within(&dir, &path).map_err(io)?;
    }
    let mark = older_mark(data_dir);
    if mark.exists() {
        remove_file_force_within(&deadlock_user_baselines_dir(data_dir), &mark).map_err(io)?;
    }
    Ok(())
}

/// The profile that a change to this Deadlock folder was cut off on the way to.
pub(super) fn unfinished_change(data_dir: &Path, root: &Path) -> Option<String> {
    let to = match read_notes(data_dir) {
        Some(notes) => Some(notes.get(&*root.to_string_lossy())?.clone()),
        None => None,
    };
    // Without a name to go by, or when that profile is gone, the one in use counts.
    let index = load_index(data_dir).ok()?;
    to.filter(|to| index.profiles.iter().any(|p| p.id == *to))
        .or(index.active_profile_id)
}

/// To call before the first write of a change to profile `to`. `undo` gets the
/// note that is there now, because undoing the change leaves that one unfinished.
pub(super) fn start_change(
    data_dir: &Path,
    root: &Path,
    to: &str,
    undo: &mut LiveUndo,
) -> Result<(), ProfileError> {
    if read_notes(data_dir).is_none() {
        match unfinished_change(data_dir, root) {
            Some(before) => note_change(data_dir, root, &before)?,
            None => save_notes(data_dir, &Notes::new())?,
        }
    }
    undo.keep_note(&deadlock_profiles_dir(data_dir), note_path(data_dir))
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    note_change(data_dir, root, to)
}

/// Notes that the game is about to be changed to profile `to`.
pub(super) fn note_change(data_dir: &Path, root: &Path, to: &str) -> Result<(), ProfileError> {
    let mut notes = read_notes(data_dir).unwrap_or_default();
    notes.retain(|root, _| Path::new(root).is_dir());
    notes.insert(root.to_string_lossy().into_owned(), to.to_string());
    save_notes(data_dir, &notes)
}

/// The change is in the game, and the profile and the index are saved.
pub(super) fn change_is_done(data_dir: &Path, root: &Path) -> Result<(), ProfileError> {
    let mut notes = read_notes(data_dir).unwrap_or_default();
    notes.remove(&*root.to_string_lossy());
    save_notes(data_dir, &notes)
}

/// Finishes a change that was cut off. Returns whether there was one.
pub fn finish_deadlock_change(root: &Path) -> Result<bool, ProfileError> {
    let data_dir = try_default_deadlock_data_dir()?;
    finish_deadlock_change_in(&data_dir, root, &discover_steam_roots(), LiveProcessNames)
}

pub fn finish_deadlock_change_in<I, S>(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
    process_names: I,
) -> Result<bool, ProfileError>
where
    I: IntoIterator<Item = S> + Clone,
    S: AsRef<str>,
{
    let root = normalize_root(root)?;
    let Some(to) = unfinished_change(data_dir, &root) else {
        return Ok(false);
    };
    refuse_if_busy(&root, process_names.clone())?;
    let switch = |id: &str| {
        let names = process_names.clone();
        switch_deadlock_profile_with_steam_in(data_dir, &root, id, steam_roots, names).map(drop)
    };
    let Err(err) = switch(&to) else {
        return Ok(true);
    };
    let before = load_index(data_dir)?.active_profile_id;
    match before.filter(|id| *id != to) {
        Some(before) => switch(&before).map(|()| true).map_err(|_| err),
        None => Err(err),
    }
}

#[cfg(test)]
mod tests;
