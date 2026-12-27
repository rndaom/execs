//! What a HUD's files were before its options changed them. Kept while the
//! app runs, which is as long as a change of an option can be undone, so that
//! taking an option back gives the same files again.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::hash::sha256_hex;
use crate::hud::HudTree;

/// For each profile: the HUD in use and a few that Undo can bring back.
const KEPT: usize = 4;

type Options = BTreeMap<String, String>;

struct File {
    /// Hash of what the options made of it; none when they took it away.
    now: Option<String>,
    was: Option<Vec<u8>>,
}

struct Originals {
    profile: PathBuf,
    hud: String,
    /// The options that the originals hold already, and those saved since.
    held: Options,
    saved: Options,
    files: BTreeMap<String, File>,
}

impl Originals {
    /// The options changed these files last, and nobody else since.
    fn fits(&self, profile: &Path, hud: &str, (tree, saved): (&HudTree, &Options)) -> bool {
        self.profile == profile
            && self.hud.eq_ignore_ascii_case(hud)
            && self.saved == *saved
            && self
                .files
                .iter()
                .all(|(path, file)| tree.files.get(path).map(|bytes| sha256_hex(bytes)) == file.now)
    }
}

static KNOWN: Mutex<Vec<Originals>> = Mutex::new(Vec::new());

fn known() -> MutexGuard<'static, Vec<Originals>> {
    KNOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A HUD's files with the options that are saved for them, as they were before
/// those changed anything.
pub(crate) fn before_options(
    profile: &Path,
    hud: &str,
    now: (&HudTree, &Options),
) -> Option<(HudTree, Options)> {
    let known = known();
    let mut newest_first = known.iter().rev();
    let found = newest_first.find(|known| known.fits(profile, hud, now))?;
    let mut before = now.0.clone();
    for (path, file) in &found.files {
        match &file.was {
            Some(bytes) => before.files.insert(path.clone(), bytes.clone()),
            None => before.files.remove(path),
        };
    }
    Some((before, found.held.clone()))
}

/// A save made `now` of `before` and put it in the place of `replaced`.
pub(crate) fn options_saved(
    profile: &Path,
    hud: &str,
    replaced: (&HudTree, &Options),
    before: (&HudTree, &Options),
    now: (&HudTree, &Options),
) {
    let (old, new) = (&before.0.files, &now.0.files);
    let files: BTreeMap<_, _> = old
        .keys()
        .chain(new.keys())
        .filter(|path| old.get(*path) != new.get(*path))
        .map(|path| {
            let file = File {
                now: new.get(path).map(|bytes| sha256_hex(bytes)),
                was: old.get(path).cloned(),
            };
            (path.clone(), file)
        })
        .collect();
    let mut known = known();
    known.retain(|known| !known.fits(profile, hud, replaced));
    // Without a changed file there is only something to know when an option came
    // to say what the HUD had already.
    let is_new = |name: &String| !before.1.contains_key(name);
    if !files.is_empty() || now.1.keys().any(is_new) {
        known.push(Originals {
            profile: profile.to_path_buf(),
            hud: hud.to_string(),
            held: before.1.clone(),
            saved: now.1.clone(),
            files,
        });
    }
    let of_profile = |known: &Originals| known.profile == profile;
    let mut extra = known.iter().filter(|known| of_profile(known)).count();
    known.retain(|known| {
        let goes = of_profile(known) && extra > KEPT;
        extra -= usize::from(goes);
        !goes
    });
}
