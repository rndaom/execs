//! Keeps what the player changed in `gameinfo.gi` outside execs.
//!
//! The file has three writers: execs, the player, and Steam, which puts the
//! game's own file there with an update or when it verifies the files. Only what
//! the player changed joins the active profile. Values a setting of execs can
//! hold go to that setting, everything else to the profile's own copy.

use super::live_settings::is_still_replaced;
use super::unfinished::unfinished_change;
use super::*;
use crate::deadlock::gameinfo_edits::{
    carry_over, changed_checked_sections, convar_changes, convar_values, fenced_convars,
    give_back_convars, has_execs_marks, same_settings, same_text, same_value, without_marks,
    DeadlockGameinfoChange,
};
use crate::deadlock::perf::hold_gameinfo_convar;
use crate::deadlock::steam_files::{installed_version, listed_gameinfo, steam_sha1, SteamSha1};

pub(super) const GAMEINFO: &str = "gameinfo.gi";
const MAX_ORIGINALS: usize = 64;
const MAX_RECORD_BYTES: usize = 4 * MAX_GAMEINFO_BYTES;

/// What the profile keeps of the player's edits, besides the settings that took their values.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct ProfileEdits {
    /// The Deadlock version the profile's own `gameinfo.gi` is for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gameinfo_version: Option<String>,
    /// The kept older copy went through Repair; what is left of it did not fit.
    #[serde(skip_serializing_if = "is_false")]
    pub gameinfo_repaired: bool,
    /// The version a file nobody can be named for was found in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_version: Option<String>,
    /// Values the player changed that no setting can hold, by `file:key`. execs
    /// leaves them alone until the setting that wrote them changes.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub own_values: BTreeMap<String, OwnValue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OwnValue {
    /// What execs would write.
    pub instead_of: Option<String>,
    /// `None` when the player took the line out.
    pub value: Option<String>,
}

pub(super) fn own_value_name(file: &str, key: &str) -> String {
    format!("{file}:{}", key.to_ascii_lowercase())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlockGameinfoState {
    /// Deadlock's own file.
    Game,
    /// The profile has its own.
    Yours,
    /// Deadlock updated the file, and the profile's own copy waits for Repair.
    Updated,
    /// Whether the player or an update put the file there can't be told.
    Unsure,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockGameinfo {
    pub state: DeadlockGameinfoState,
    /// What the kept older copy has and the file in use doesn't.
    pub changes: Vec<DeadlockGameinfoChange>,
    /// False when Deadlock's file that copy was made from isn't known, so older
    /// values of Deadlock are among the changes.
    pub sure: bool,
    /// Sections matchmaking checks that differ from Deadlock's own.
    pub checked: Vec<String>,
    /// Mods are enabled, and the file in the game folder doesn't load them.
    pub mods_off: bool,
    /// An update or Steam's check of the files took out what execs had put in.
    pub replaced: bool,
    /// Steam is changing the game's files.
    pub updating: bool,
    /// The name of the profile a change was cut off on the way to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unfinished: Option<String>,
}

/// The copies of `gameinfo.gi` in a profile's folder.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Copies {
    /// The profile's own file, and the game's it was made from.
    own: Option<String>,
    original: Option<String>,
    /// The same of an older Deadlock.
    old: Option<String>,
    old_original: Option<String>,
    /// A file nobody can be named for.
    found: Option<String>,
}

impl Copies {
    fn files(&self) -> [(&'static str, &Option<String>); 5] {
        [
            (GAMEINFO, &self.own),
            ("gameinfo-original.gi", &self.original),
            ("gameinfo-old.gi", &self.old),
            ("gameinfo-old-original.gi", &self.old_original),
            ("gameinfo-found.gi", &self.found),
        ]
    }

    fn read(data_dir: &Path, profile_id: &str) -> Result<Self, ProfileError> {
        let dir = profile_dir(data_dir, profile_id)?;
        let [own, original, old, old_original, found] = Self::default().files().map(|(name, _)| {
            let path = dir.join(name);
            if !path.exists() {
                return Ok(None);
            }
            validate_file_within(&dir, &path)
                .and_then(|_| read_small_text_bounded(&path, MAX_GAMEINFO_BYTES))
                .map(Some)
                .map_err(|err| ProfileError::Io(err.to_string()))
        });
        Ok(Self {
            own: own?,
            original: original?,
            old: old?,
            old_original: old_original?,
            found: found?,
        })
    }
}

/// A profile and its copies of `gameinfo.gi`, changed together.
#[derive(Debug, Clone)]
pub(super) struct Side {
    pub manifest: DeadlockManifest,
    copies: Copies,
}

impl Side {
    pub(super) fn new(manifest: DeadlockManifest) -> Self {
        Self {
            manifest,
            copies: Copies::default(),
        }
    }

    pub(super) fn read(data_dir: &Path, profile_id: &str) -> Result<Self, ProfileError> {
        Self::of(data_dir, load_manifest(data_dir, profile_id)?)
    }

    pub(super) fn of(data_dir: &Path, manifest: DeadlockManifest) -> Result<Self, ProfileError> {
        let copies = Copies::read(data_dir, &manifest.id)?;
        Ok(Self { manifest, copies })
    }

    /// Saves it when it isn't as it was `before`.
    pub(super) fn save_if_changed(
        &self,
        data_dir: &Path,
        before: &Self,
    ) -> Result<bool, ProfileError> {
        let json = |side: &Self| serde_json::to_value(&side.manifest).ok();
        let changed = self.copies != before.copies || json(self) != json(before);
        if changed {
            self.save(data_dir)?;
        }
        Ok(changed)
    }

    /// The manifest is written between new and dropped copies, so a crash leaves
    /// one that finds all its files.
    pub(super) fn save(&self, data_dir: &Path) -> Result<(), ProfileError> {
        let io = |err: std::io::Error| ProfileError::Io(err.to_string());
        let dir = profile_dir(data_dir, &self.manifest.id)?;
        create_dir_all_within(&deadlock_profiles_dir(data_dir), &dir).map_err(io)?;
        for (name, text) in self.copies.files() {
            if let Some(text) = text {
                let path = dir.join(name);
                if !fs::read(&path).is_ok_and(|now| now == text.as_bytes()) {
                    write_atomic_within(&dir, &path, text.as_bytes()).map_err(io)?;
                }
            }
        }
        save_manifest(data_dir, &self.manifest)?;
        for (name, text) in self.copies.files() {
            let path = dir.join(name);
            if text.is_none() && path.exists() {
                remove_file_force_within(&dir, &path).map_err(io)?;
            }
        }
        Ok(())
    }

    fn set_own(&mut self, text: String, game: &Game) {
        self.manifest.gameinfo_mode = GameInfoMode::Custom;
        self.manifest.has_custom_gameinfo = true;
        self.manifest.gameinfo_pgi = parse_pgi_version(&text);
        self.manifest.edits.gameinfo_version = game.version.clone();
        self.copies.own = Some(text);
        self.copies.original = game.original.clone();
    }

    fn drop_own(&mut self, game: &Game) -> Option<(String, Option<String>)> {
        self.manifest.gameinfo_mode = GameInfoMode::StockManaged;
        self.manifest.has_custom_gameinfo = false;
        self.manifest.gameinfo_pgi = parse_pgi_version(&game.live);
        self.manifest.edits.gameinfo_version = None;
        let original = self.copies.original.take();
        self.copies.own.take().map(|own| (own, original))
    }

    fn set_old(&mut self, old: Option<(String, Option<String>)>, repaired: bool) {
        self.manifest.edits.gameinfo_repaired = repaired && old.is_some();
        (self.copies.old, self.copies.old_original) = match old {
            Some((old, original)) => (Some(old), original),
            None => (None, None),
        };
    }

    fn drop_found(&mut self) -> Option<String> {
        self.manifest.edits.found_version = None;
        self.copies.found.take()
    }
}

/// What execs last wrote to the game's `gameinfo.gi`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppliedGameinfo {
    deadlock_root: String,
    version: Option<String>,
    /// Both the old and the new text while one is being replaced by the other.
    hashes: BTreeSet<String>,
    /// The text the ConVars were set in.
    base: String,
    /// Whether that text is a profile's own and not Deadlock's.
    #[serde(default)]
    own: bool,
    original: Option<String>,
    convars: Vec<(String, String)>,
    /// The file is one of the player's in which execs marked nothing.
    #[serde(default)]
    unmarked: bool,
}

pub(super) fn applied_gameinfo_path(data_dir: &Path) -> PathBuf {
    deadlock_profiles_dir(data_dir).join("applied-gameinfo.json")
}

impl AppliedGameinfo {
    fn read(data_dir: &Path, root: &Path) -> Option<Self> {
        let path = applied_gameinfo_path(data_dir);
        let text = read_small_text_bounded(&path, MAX_RECORD_BYTES).ok()?;
        let applied: Self = serde_json::from_str(&text).ok()?;
        (applied.deadlock_root == root.to_string_lossy()).then_some(applied)
    }

    fn save(&self, data_dir: &Path) -> Result<(), ProfileError> {
        let bytes = serde_json::to_vec(self).map_err(|err| ProfileError::Io(err.to_string()))?;
        write_atomic_within(
            &deadlock_profiles_dir(data_dir),
            &applied_gameinfo_path(data_dir),
            &bytes,
        )
        .map_err(|err| ProfileError::Io(err.to_string()))
    }
}

/// The profile has the player's edits of the live file now, so only what is
/// changed after this counts as one.
pub(super) fn record_taken_in(
    data_dir: &Path,
    root: &Path,
    side: &Side,
    game: &Game,
) -> Result<(), ProfileError> {
    if game.author(&side.manifest) != Author::Player {
        return Ok(());
    }
    let (_, mut applied) = side.target(game)?;
    let now = convar_values(&game.live)?;
    applied.convars.retain(|(key, value)| {
        let now = now.get(&key.to_ascii_lowercase());
        now.is_some_and(|now| same_value(now, value))
    });
    applied.unmarked = !has_execs_marks(&game.live);
    applied.deadlock_root = root.to_string_lossy().to_string();
    applied.hashes = BTreeSet::from([sha256_hex(game.live.as_bytes())]);
    applied.save(data_dir)
}

/// The profile the file was written for is gone, so the file is nobody's now and
/// the next change saves it.
pub(super) fn disown_live_gameinfo(data_dir: &Path, root: &Path) -> Result<(), ProfileError> {
    match AppliedGameinfo::read(data_dir, root) {
        Some(mut applied) => {
            applied.hashes.clear();
            applied.save(data_dir)
        }
        None => Ok(()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Author {
    Execs,
    Game,
    Player,
    Unknown,
}

/// The `gameinfo.gi` in the game folder and what is known about it.
pub(super) struct Game {
    data_dir: PathBuf,
    pub live: String,
    version: Option<String>,
    listed: Option<SteamSha1>,
    /// Deadlock's own file for the installed version.
    original: Option<String>,
    applied: Option<AppliedGameinfo>,
    /// The file is still the one execs wrote.
    untouched: bool,
    /// The player or an update put the file in place of the one of an execs that kept no record.
    unclear: bool,
    /// A change was cut off, so the file can be the one of another profile.
    pub unfinished: bool,
}

impl Game {
    pub(super) fn read(
        data_dir: &Path,
        root: &Path,
        steam_roots: &[PathBuf],
    ) -> Result<Self, ProfileError> {
        let live = read_live_gameinfo(root)?;
        let version = installed_version(root);
        let listed = listed_gameinfo(root, steam_roots);
        let applied = AppliedGameinfo::read(data_dir, root);
        let hash = sha256_hex(live.as_bytes());
        let untouched = applied.as_ref().is_some_and(|a| a.hashes.contains(&hash));
        let same_version = applied.as_ref().is_some_and(|a| a.version == version);
        let stock_dir = deadlock_gameinfo_stock_dir(data_dir);
        let recorded = || applied.as_ref().and_then(|a| a.original.clone());
        let saved = || load_stock_snapshot(&stock_dir, &parse_pgi_version(&live)?);
        let unclear = listed.is_none()
            && applied.is_none()
            && !has_execs_marks(&live)
            && saved().is_some_and(|text| !same_settings(&text, &live))
            && !active_own_file(data_dir).is_some_and(|own| same_settings(&own, &live));
        let original = match listed {
            Some(listed) => std::iter::once(live.clone())
                .chain(patch_addons_search_path(&live, false).ok())
                .chain(patch_addons_search_path(&strip_execs_perf_markers(&live), false).ok())
                .chain(recorded())
                .chain(saved_originals(&stock_dir))
                .find(|text| steam_sha1(text.as_bytes()) == listed),
            None if applied.is_none() => saved().filter(|_| !unclear),
            None if untouched || same_version || has_execs_marks(&live) => {
                // An update can leave `PGIVersion` as it was, so what is saved may be older.
                let base = applied.as_ref().map(|a| a.base.as_str());
                let is_base = |text: &String| base.is_some_and(|base| same_settings(text, base));
                recorded().or_else(|| saved().filter(is_base))
            }
            // Replaced after an update: what is saved may be the file of the version before.
            None => saved().filter(|text| same_settings(text, &live)),
        };
        Ok(Self {
            data_dir: data_dir.to_path_buf(),
            live,
            version,
            listed,
            original,
            applied,
            untouched,
            unclear,
            unfinished: unfinished_change(data_dir, root).is_some(),
        })
    }

    fn author(&self, manifest: &DeadlockManifest) -> Author {
        if self.untouched {
            return Author::Execs;
        }
        // Versions of execs that kept no record left other comments and white space.
        let is = |text: &String| {
            same_text(text, &self.live) || self.applied.is_none() && same_settings(text, &self.live)
        };
        if self.listed == Some(steam_sha1(self.live.as_bytes()))
            || self.original.as_ref().is_some_and(is)
        {
            return Author::Game;
        }
        if self.unclear {
            return Author::Unknown;
        }
        let marks = has_execs_marks(&self.live);
        let Some(applied) = &self.applied else {
            // Written by a version of execs that kept no record of it.
            let unknown_stock =
                self.original.is_none() && manifest.gameinfo_mode == GameInfoMode::StockManaged;
            return if marks && unknown_stock && self.has_only_convars_of(manifest) {
                Author::Execs
            } else if marks
                || self.listed.is_some()
                || is_custom_gameinfo_against(&self.live, self.original.as_deref())
            {
                Author::Player
            } else {
                Author::Game
            };
        };
        let same_version = applied.version == self.version && self.original.is_some();
        if self.listed.is_some() || marks || same_version {
            Author::Player
        } else {
            Author::Unknown
        }
    }

    /// Whether everything between the marks of execs is what the settings write.
    fn has_only_convars_of(&self, manifest: &DeadlockManifest) -> bool {
        let written = resolve_manifest_gameinfo_convars(manifest).unwrap_or_default();
        let now = convar_values(&self.live).unwrap_or_default();
        fenced_convars(&self.live).iter().all(|name| {
            let written = written.iter().find(|(k, _)| k.eq_ignore_ascii_case(name));
            let both = written.zip(now.get(name));
            both.is_some_and(|((_, written), now)| same_value(written, now))
        })
    }

    fn is_own_file(&self, text: &str) -> Option<bool> {
        let listed = self.listed?;
        let bare = patch_addons_search_path(text, false).ok();
        Some(
            steam_sha1(text.as_bytes()) == listed
                || bare.is_some_and(|bare| steam_sha1(bare.as_bytes()) == listed)
                || self
                    .original
                    .as_ref()
                    .is_some_and(|own| same_text(own, text)),
        )
    }

    /// Saves Deadlock's own file, to go back to and to compare with after an update.
    pub(super) fn remember_original(
        &self,
        data_dir: &Path,
        manifest: &DeadlockManifest,
    ) -> Result<(), ProfileError> {
        let stock_dir = deadlock_gameinfo_stock_dir(data_dir);
        if self.listed.is_some() {
            let Some(original) = &self.original else {
                return Ok(());
            };
            let Some(pgi) = parse_pgi_version(original).filter(|pgi| is_valid_token(pgi)) else {
                return Ok(());
            };
            if load_stock_snapshot(&stock_dir, &pgi).as_ref() == Some(original) {
                return Ok(());
            }
            return write_atomic_within(
                &stock_dir,
                &stock_dir.join(format!("{pgi}.gi")),
                original.as_bytes(),
            )
            .map_err(|err| ProfileError::Io(err.to_string()));
        }
        if self.author(manifest) == Author::Game {
            snapshot_stock_gameinfo(&stock_dir, &self.live)?;
        }
        Ok(())
    }
}

fn active_own_file(data_dir: &Path) -> Option<String> {
    let active = load_index(data_dir).ok()?.active_profile_id?;
    Copies::read(data_dir, &active).ok()?.own
}

fn saved_originals(stock_dir: &Path) -> impl Iterator<Item = String> + '_ {
    let entries = fs::read_dir(stock_dir).into_iter().flatten().flatten();
    entries.take(MAX_ORIGINALS).filter_map(|entry| {
        let path = entry.path();
        validate_file_within(stock_dir, &path).ok()?;
        read_small_text_bounded(&path, MAX_GAMEINFO_BYTES).ok()
    })
}

/// What the ConVars of a text are compared with.
struct Written {
    convars: Vec<(String, String)>,
    /// The text they were set in.
    base: Option<String>,
    /// Whether the text began as the one execs wrote.
    began_as_ours: bool,
}

impl Side {
    /// Follows the installed version: decides about a file nobody could be named
    /// for, and sets aside a copy made for another version.
    pub(super) fn settle(&mut self, game: &Game) -> Result<bool, ProfileError> {
        let mut changed = false;
        if let Some(found) = self.copies.found.clone() {
            let same_version = self.manifest.edits.found_version == game.version;
            match game.is_own_file(&found).filter(|_| same_version) {
                Some(own_file) => {
                    self.drop_found();
                    if !own_file && self.copies.own.is_none() {
                        let written = Written {
                            convars: Vec::new(),
                            base: game.original.clone(),
                            began_as_ours: false,
                        };
                        self.take_edit(&found, &written, game)?;
                    }
                    changed = true;
                }
                None if same_version => {}
                None => {
                    self.drop_found();
                    if self.copies.old.is_none() && self.copies.own.is_none() {
                        let found = patch_addons_search_path(&without_marks(&found), false)?;
                        self.set_old(Some((found, None)), false);
                    }
                    changed = true;
                }
            }
        }
        if self.manifest.gameinfo_mode != GameInfoMode::Custom {
            return Ok(changed);
        }
        let Some(own) = &self.copies.own else {
            return Ok(changed);
        };
        let version = &self.manifest.edits.gameinfo_version;
        // Only the player's own file may have another `PGIVersion` than the installed game.
        let from_player = game.original.is_none() && game.author(&self.manifest) == Author::Player;
        // Steam may have been closed between the new version and the new file.
        let new_file = matches!((&self.copies.original, &game.original),
            (Some(before), Some(now)) if !same_settings(before, now));
        if version.is_some()
            && *version == game.version
            && !new_file
            && (self.fits(own, game) || from_player)
        {
            return Ok(changed);
        }
        let same_original = match (&self.copies.original, &game.original) {
            (Some(before), Some(now)) => same_settings(before, now),
            // Kept by an execs that didn't note the version.
            _ if version.is_none() => {
                self.fits(own, game)
                    && game.original.as_ref().is_none_or(|now| {
                        carry_over(None, own, now).is_ok_and(|c| same_settings(&c.text, own))
                    })
            }
            // Steam only replaces a file that is different in the new version.
            _ => {
                let applied = game.applied.as_ref();
                (game.untouched || has_execs_marks(&game.live))
                    && applied.is_some_and(|a| a.version == *version)
            }
        };
        if same_original {
            self.manifest.edits.gameinfo_version = game.version.clone();
            if game.original.is_some() {
                self.copies.original = game.original.clone();
            }
        } else {
            let same = game
                .original
                .as_ref()
                .is_some_and(|o| same_settings(o, own));
            let old = self.drop_own(game);
            if !same {
                self.set_old(old, false);
            }
        }
        Ok(true)
    }

    /// Whether Deadlock takes this file: it refuses one with another `PGIVersion`.
    fn fits(&self, text: &str, game: &Game) -> bool {
        let installed = game.original.as_ref().unwrap_or(&game.live);
        parse_pgi_version(text) == parse_pgi_version(installed)
    }

    /// Takes in what the player changed in the live file. Returns whether there was anything.
    pub(super) fn take_in(&mut self, game: &Game) -> Result<bool, ProfileError> {
        self.settle(game)?;
        if game.unfinished {
            return Ok(false);
        }
        match game.author(&self.manifest) {
            Author::Execs | Author::Game => Ok(false),
            Author::Player => {
                let written = self.written_in(&game.live, game);
                self.take_edit(&game.live, &written, game).map_err(|err| {
                    let reason = match err {
                        ProfileError::Io(reason) => reason,
                        err => err.message(),
                    };
                    let reason = reason.trim_end_matches('.');
                    ProfileError::Io(format!(
                        "gameinfo.gi in Deadlock's folder has a mistake: {reason}. Nothing was changed. Correct the file or use Deadlock's own."
                    ))
                })
            }
            Author::Unknown => {
                if let Some(own) = self.drop_own(game) {
                    self.set_old(Some(own), false);
                }
                self.copies.found = Some(game.live.clone());
                self.manifest.edits.found_version = game.version.clone();
                Ok(false)
            }
        }
    }

    /// Keeps what the player wrote into the file after a change was cut off, for Repair to put
    /// back.
    pub(super) fn keep_late_edit(&mut self, game: &Game) -> Result<(), ProfileError> {
        let Some(applied) = &game.applied else {
            return Ok(());
        };
        if self.copies.old.is_some() || game.author(&self.manifest) != Author::Player {
            return Ok(());
        }
        let names = applied
            .convars
            .iter()
            .map(|(name, _)| name.to_ascii_lowercase());
        let ours: BTreeSet<String> = names.chain(fenced_convars(&game.live)).collect();
        let text = give_back_convars(&game.live, Some(&applied.base), ours.iter())?;
        let text = patch_addons_search_path(&text, false)?;
        if !same_settings(&text, &applied.base) {
            self.set_old(Some((text, Some(applied.base.clone()))), false);
        }
        Ok(())
    }

    fn take_edit(
        &mut self,
        text: &str,
        written: &Written,
        game: &Game,
    ) -> Result<bool, ProfileError> {
        let before = self.clone();
        let base = written.base.as_deref();
        let changes = convar_changes(text, base, &written.convars, written.began_as_ours)?;
        let mut ours = changes.ours;
        ours.extend(self.take_new_values(text, written)?);
        for (key, value) in changes.theirs {
            let held = hold_gameinfo_convar(&self.manifest.performance, &key, value.as_deref());
            let wanted = |manifest: &DeadlockManifest| {
                let all = resolve_manifest_gameinfo_convars(manifest).ok()?;
                Some(all.into_iter().find(|(k, _)| *k == key).map(|(_, v)| v))
            };
            let mut next = self.manifest.clone();
            next.performance = held.unwrap_or(next.performance);
            match (wanted(&next), &value) {
                (Some(Some(now)), Some(value)) if same_value(&now, value) => {
                    self.manifest = next;
                    ours.push(key);
                }
                (Some(None), None) => {
                    self.manifest = next;
                    ours.push(key);
                }
                // The setting now leaves the value to Deadlock, and the line stays.
                (Some(None), Some(_)) => self.manifest = next,
                _ => {
                    let own = OwnValue {
                        instead_of: wanted(&self.manifest).flatten(),
                        value,
                    };
                    let name = own_value_name(GAMEINFO, &key);
                    self.manifest.edits.own_values.insert(name, own);
                }
            }
        }
        let mut theirs = give_back_convars(text, base, ours.iter())?;
        if let Some(original) = &game.original {
            let back = self.drop_undone_values(&convar_values(text)?);
            theirs = give_back_convars(&theirs, Some(original), back.iter())?;
        }
        let theirs = patch_addons_search_path(&theirs, false)?;

        let repaired = self.manifest.edits.gameinfo_repaired;
        self.drop_found();
        if !self.fits(&theirs, game) {
            let stock_dir = deadlock_gameinfo_stock_dir(&game.data_dir);
            let original =
                parse_pgi_version(&theirs).and_then(|pgi| load_stock_snapshot(&stock_dir, &pgi));
            self.drop_own(game);
            self.set_old(Some((theirs, original)), false);
            return Ok(true);
        }
        if repaired {
            self.set_old(None, false);
        }
        let same =
            |a: &str, b: &str| same_text(a, b) || game.applied.is_none() && same_settings(a, b);
        let unchanged = match (&game.original, &before.copies.own) {
            (Some(original), _) => same(&theirs, original),
            (None, None) => {
                !game.applied.as_ref().is_some_and(|a| a.own)
                    && base.is_some_and(|base| same(&theirs, base))
            }
            (None, Some(_)) => false,
        };
        if unchanged {
            self.drop_own(game);
        } else {
            self.set_own(theirs, game);
        }
        Ok(self.copies != before.copies
            || self.manifest.performance != before.manifest.performance
            || self.manifest.edits.own_values != before.manifest.edits.own_values)
    }

    /// Gives values in lines of the player's own to the settings that can hold them.
    fn take_new_values(
        &mut self,
        text: &str,
        written: &Written,
    ) -> Result<Vec<String>, ProfileError> {
        let base = written.base.as_deref().map(convar_values).transpose()?;
        let base = base.unwrap_or_default();
        let mut taken = Vec::new();
        for (key, value) in convar_values(text)? {
            let is_known = |(k, _): &(String, String)| k.eq_ignore_ascii_case(&key);
            if written.convars.iter().any(is_known)
                || base.get(&key).is_some_and(|base| same_value(base, &value))
            {
                continue;
            }
            let held = hold_gameinfo_convar(&self.manifest.performance, &key, Some(&value));
            let Some(performance) = held else {
                continue;
            };
            let mut next = self.manifest.clone();
            next.performance = performance;
            let mut before = resolve_manifest_gameinfo_convars(&self.manifest)?;
            let mut after = resolve_manifest_gameinfo_convars(&next)?;
            before.retain(|entry| !is_known(entry));
            let writes = after.iter().find(|entry| is_known(entry)).cloned();
            after.retain(|entry| !is_known(entry));
            // A setting that writes other lines as well says more than the player did.
            if before == after && writes.is_some_and(|(_, now)| same_value(&now, &value)) {
                self.manifest = next;
                taken.push(key);
            }
        }
        Ok(taken)
    }

    /// Drops the player's own values that are back to what their setting writes.
    fn drop_undone_values(&mut self, now: &BTreeMap<String, String>) -> Vec<String> {
        let file = own_value_name(GAMEINFO, "");
        let mut back = Vec::new();
        self.manifest.edits.own_values.retain(|name, own| {
            let Some(key) = name.strip_prefix(&file) else {
                return true;
            };
            let undone = now.get(key).zip(own.instead_of.as_ref());
            let undone = undone.is_some_and(|(now, before)| same_value(now, before));
            if undone {
                back.push(key.to_string());
            }
            !undone
        });
        back
    }

    /// What execs wrote into a text that may have been changed since.
    fn written_in(&self, text: &str, game: &Game) -> Written {
        let marks = has_execs_marks(text);
        let base = match &game.applied {
            Some(applied) if marks => Some(applied.base.clone()),
            Some(applied) => game.original.clone().or(Some(applied.base.clone())),
            None => self.copies.own.clone().or(game.original.clone()),
        };
        let convars = match &game.applied {
            Some(applied) => applied.convars.clone(),
            None if !marks => Vec::new(),
            // Without a record, only what the settings write counts as execs'.
            None => {
                let now = convar_values(text).unwrap_or_default();
                let mut written =
                    resolve_manifest_gameinfo_convars(&self.manifest).unwrap_or_default();
                written.retain(|(key, _)| now.contains_key(&key.to_ascii_lowercase()));
                written
            }
        };
        Written {
            convars,
            base,
            began_as_ours: marks || game.applied.as_ref().is_some_and(|a| a.unmarked),
        }
    }

    /// The file execs builds on: the profile's own, or Deadlock's.
    fn base(&self, game: &Game) -> Result<String, ProfileError> {
        if self.manifest.gameinfo_mode == GameInfoMode::Custom {
            return self.copies.own.clone().ok_or_else(|| {
                ProfileError::Io(
                    "This profile's own gameinfo.gi is missing. Use Deadlock's own instead.".into(),
                )
            });
        }
        if let Some(original) = &game.original {
            return Ok(original.clone());
        }
        let applied = game.applied.as_ref();
        match game.author(&self.manifest) {
            Author::Execs | Author::Player if applied.is_some() => {
                Ok(applied.map(|a| a.base.clone()).unwrap_or_default())
            }
            _ => patch_addons_search_path(&strip_execs_perf_markers(&game.live), false),
        }
    }

    fn target(&self, game: &Game) -> Result<(String, AppliedGameinfo), ProfileError> {
        let base = self.base(game)?;
        let convars = gameinfo_convars(&self.manifest)?;
        let base_text = patch_addons_search_path(&base, self.has_enabled_mods())?;
        let text = patch_gameinfo_convars(&base_text, &convars)?;
        let applied = AppliedGameinfo {
            version: game.version.clone(),
            hashes: BTreeSet::from([sha256_hex(text.as_bytes())]),
            base,
            own: self.manifest.gameinfo_mode == GameInfoMode::Custom,
            original: game.original.clone(),
            convars,
            ..AppliedGameinfo::default()
        };
        Ok((text, applied))
    }

    /// Fails when the file for this profile can't be made.
    pub(super) fn check_target(&self, game: &Game) -> Result<(), ProfileError> {
        self.target(game).map(drop)
    }

    fn older_changes(&self, game: &Game) -> Vec<DeadlockGameinfoChange> {
        let carried = self.copies.old.as_ref().and_then(|old| {
            let now = self.base(game).ok()?;
            carry_over(self.copies.old_original.as_deref(), old, &now).ok()
        });
        carried.map(|carried| carried.changes).unwrap_or_default()
    }

    /// Whether the file in use lacks something this profile puts in it, and
    /// whether that is because Deadlock's own file took its place.
    fn missing_from(&self, game: &Game) -> (bool, bool) {
        let mods_off = self.has_enabled_mods() && !has_addons_search_path(&game.live);
        let own_lines = self.copies.own.is_some()
            || !self.older_changes(game).is_empty()
            || gameinfo_convars(&self.manifest).is_ok_and(|convars| !convars.is_empty());
        match game.author(&self.manifest) {
            Author::Game => (mods_off || own_lines, mods_off || own_lines),
            Author::Unknown => (mods_off || own_lines, false),
            Author::Execs | Author::Player => (mods_off, false),
        }
    }

    fn has_enabled_mods(&self) -> bool {
        self.manifest.mods.iter().any(|m| m.enabled)
    }

    /// Puts back what the file in use lacks. Returns whether there was anything.
    pub(super) fn restore(&mut self, game: &Game) -> Result<bool, ProfileError> {
        if let Err(err) = self.take_in(game) {
            // Deadlock may read a file that execs can't, and the mods are in it.
            let loads = !self.has_enabled_mods() || has_addons_search_path(&game.live);
            return if loads { Ok(false) } else { Err(err) };
        }
        let waiting = !self.manifest.edits.gameinfo_repaired
            && self.older_changes(game).iter().any(|change| change.fits);
        if !waiting && !self.missing_from(game).0 {
            return Ok(false);
        }
        self.repair(game)?;
        Ok(self.target(game)?.0 != game.live)
    }

    pub(super) fn describe(&self, game: &Game, active: bool) -> DeadlockGameinfo {
        let changes = self.older_changes(game);
        let edits = &self.manifest.edits;
        let own = self.copies.own.as_ref();
        let own = own.filter(|_| self.manifest.gameinfo_mode == GameInfoMode::Custom);
        let state = if self.copies.found.is_some() {
            DeadlockGameinfoState::Unsure
        } else if own.is_some() {
            DeadlockGameinfoState::Yours
        } else if !changes.is_empty() && !edits.gameinfo_repaired {
            DeadlockGameinfoState::Updated
        } else {
            DeadlockGameinfoState::Game
        };
        DeadlockGameinfo {
            state,
            sure: changes.is_empty() || self.copies.old_original.is_some(),
            changes,
            mods_off: active && self.has_enabled_mods() && !has_addons_search_path(&game.live),
            replaced: active && self.missing_from(game).1,
            updating: false,
            unfinished: None,
            checked: match (own, &game.original) {
                (Some(own), Some(original)) => changed_checked_sections(own, original),
                _ => Vec::new(),
            },
        }
    }

    /// The text the Files page shows: what is or will be in the game folder.
    pub(super) fn shown_text(&self, game: &Game, active: bool) -> Option<String> {
        if active {
            return Some(without_marks(&game.live));
        }
        self.target(game).ok().map(|(text, _)| without_marks(&text))
    }
}

/// The ConVars execs writes, without those the player set to a value of their own.
pub(super) fn gameinfo_convars(
    manifest: &DeadlockManifest,
) -> Result<Vec<(String, String)>, ProfileError> {
    let mut convars = resolve_manifest_gameinfo_convars(manifest)?;
    let has_own_file = manifest.gameinfo_mode == GameInfoMode::Custom;
    convars.retain(|(key, value)| {
        let own = manifest
            .edits
            .own_values
            .get(&own_value_name(GAMEINFO, key));
        !own.is_some_and(|own| {
            own.instead_of.as_ref() == Some(value) && (own.value.is_none() || has_own_file)
        })
    });
    Ok(convars)
}

/// A value of the player's own ends when the setting that wrote the old one changes.
pub(super) fn forget_replaced_values(manifest: &mut DeadlockManifest) {
    if manifest.edits.own_values.is_empty() {
        return;
    }
    let Ok(convars) = resolve_manifest_gameinfo_convars(manifest) else {
        return;
    };
    let mut own_values = std::mem::take(&mut manifest.edits.own_values);
    own_values.retain(|name, own| {
        let (file, key) = name.split_once(':').unwrap_or_default();
        if file != GAMEINFO {
            return is_still_replaced(manifest, file, key, own);
        }
        let now = convars.iter().find(|(k, _)| k.eq_ignore_ascii_case(key));
        now.map(|(_, value)| value) == own.instead_of.as_ref()
    });
    manifest.edits.own_values = own_values;
}

/// Writes the file for `side`, and records it.
pub(super) fn write_live_gameinfo(
    data_dir: &Path,
    root: &Path,
    side: &Side,
    game: &Game,
) -> Result<(), ProfileError> {
    if read_live_gameinfo(root)? != game.live {
        return Err(ProfileError::Io(
            "gameinfo.gi was changed in the meantime. Try again.".into(),
        ));
    }
    let (text, mut applied) = side.target(game)?;
    game.remember_original(data_dir, &side.manifest)?;
    applied.deadlock_root = root.to_string_lossy().to_string();
    let after = applied.clone();
    let live_hash = sha256_hex(game.live.as_bytes());
    if game.untouched {
        applied.hashes.insert(live_hash);
    }
    applied.save(data_dir)?;
    if text != game.live {
        write_atomic_within(root, &live_gameinfo_path(root), text.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    after.save(data_dir)
}

impl Side {
    /// Uses `text`, typed in execs, as the file.
    pub(super) fn use_text(&mut self, text: &str, game: &Game) -> Result<(), ProfileError> {
        if text.len() > MAX_GAMEINFO_BYTES {
            return Err(ProfileError::Io("gameinfo.gi is too large.".into()));
        }
        patch_addons_search_path(text, true)?;
        let written = Written {
            convars: gameinfo_convars(&self.manifest)?,
            base: Some(self.base(game)?),
            began_as_ours: true,
        };
        self.take_edit(text, &written, game).map(drop)
    }

    /// Puts what fits of the kept older copy into the file in use.
    pub(super) fn repair(&mut self, game: &Game) -> Result<(), ProfileError> {
        let Some(old) = self.copies.old.clone() else {
            return Ok(());
        };
        let now = self.base(game)?;
        let old_original = self.copies.old_original.clone();
        let carried = carry_over(old_original.as_deref(), &old, &now)?;
        let left = carried.changes.iter().any(|change| !change.fits);
        if carried.changes.iter().any(|change| change.fits) {
            self.set_own(carried.text, game);
        }
        self.set_old(left.then_some((old, old_original)), true);
        Ok(())
    }

    /// Goes back to Deadlock's own file.
    pub(super) fn use_game_file(&mut self, game: &Game) -> Result<(), ProfileError> {
        let is_original = match game.author(&self.manifest) {
            Author::Game => true,
            Author::Execs => self.copies.own.is_none() && game.listed.is_none(),
            Author::Player | Author::Unknown => false,
        };
        if game.original.is_none() && !is_original {
            return Err(ProfileError::Io(
                "Deadlock's own gameinfo.gi isn't known, because the file was changed. Have Steam verify Deadlock's files, then try again."
                    .into(),
            ));
        }
        self.drop_own(game);
        self.drop_found();
        self.set_old(None, false);
        let file = own_value_name(GAMEINFO, "");
        let own_values = &mut self.manifest.edits.own_values;
        own_values.retain(|name, _| !name.starts_with(&file));
        Ok(())
    }
}

#[cfg(test)]
mod tests;
