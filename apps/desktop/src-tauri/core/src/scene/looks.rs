//! Which files a picture is drawn from: the game as it will next start, the
//! game untouched, or the untouched game with one mod.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::categories;
use super::files::{normalize, GameFiles};
use super::loadout::{self, Ammo, Crosshair, Index, Part, Touch, CLASSES};
use super::weapon::Weapon;
use crate::absorb::pack_key;
use crate::hud_backups::backup_hud_folder;
use crate::hud_previews::HudPreviews;
use crate::mods::{
    can_switch_mod, display_name, external_mod_id, is_reserved_pack, mod_payload_root, ModRecord,
    ModSource,
};
use crate::profile::{exclusive_file_path, ProfileManifest};

const MAX_PACK_FILES: usize = 60_000;
const MAX_PACKS_KEPT: usize = 256;
const MAX_LOOKS_KEPT: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Look {
    /// What the game loads the next time it starts.
    Profile,
    /// The game as Valve ships it.
    Stock,
    /// The game with one installed mod, turned on or not.
    Mod { id: String },
    /// What the game would load with these mods turned on and off.
    With { on: Vec<String>, off: Vec<String> },
    /// The profile with a HUD downloaded for a look in place of its own.
    Hud { id: String },
    /// The profile with a kept copy of a HUD in place of its own.
    HudCopy { id: String },
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn nanos(time: Option<SystemTime>) -> u128 {
    time.and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_nanos())
}

fn stamp(path: &Path) -> Option<(u64, u128)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), nanos(meta.modified().ok())))
}

type Known = (Weak<Index>, Arc<Vec<Touch>>);

/// One pack's file list and what it amounts to, kept until the pack changes.
struct Pack {
    stamp: u64,
    files: Vec<String>,
    /// Worked out once for each index.
    touches: Mutex<Option<Known>>,
}

/// A file's path in the pack, its size and when it was written.
type Listing = Vec<(String, u64, u128)>;

fn list_folder(root: &Path) -> Listing {
    let mut out = Listing::new();
    let mut queue = vec![root.to_path_buf()];
    while let Some(dir) = queue.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                queue.push(path);
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            if out.len() >= MAX_PACK_FILES {
                return out;
            }
            let rel = path.strip_prefix(root).ok().and_then(Path::to_str);
            if let (Some(rel), Ok(meta)) = (rel.and_then(normalize), entry.metadata()) {
                out.push((rel, meta.len(), nanos(meta.modified().ok())));
            }
        }
    }
    out.sort_unstable();
    out
}

fn hash_of(value: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

fn is_vpk(path: &Path) -> bool {
    path.extension()
        .is_some_and(|end| end.eq_ignore_ascii_case("vpk"))
}

fn in_order(mut packs: Vec<PathBuf>) -> Vec<PathBuf> {
    packs.sort_by_key(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()));
    packs
}

fn is_named(path: &Path, pack: &str) -> bool {
    path.file_name()
        .is_some_and(|name| name.to_string_lossy().to_lowercase() == pack.to_lowercase())
}

impl Pack {
    fn open(path: &Path) -> Option<Arc<Self>> {
        type Kept = HashMap<PathBuf, Arc<Pack>>;
        static CACHE: Mutex<Option<Kept>> = Mutex::new(None);
        let known = lock(&CACHE)
            .as_ref()
            .and_then(|kept| kept.get(path).cloned());
        let folder = path.is_dir();
        if !folder && !is_vpk(path) {
            return None;
        }
        let listing = if folder {
            list_folder(path)
        } else {
            let (len, time) = stamp(path)?;
            vec![(String::new(), len, time)]
        };
        let stamp = hash_of(&listing);
        if let Some(known) = known.filter(|known| known.stamp == stamp) {
            return Some(known);
        }
        let listing: Listing = if folder {
            listing
        } else {
            // An archive changes as a whole.
            let mut only = GameFiles::default();
            if !only.put_first(path) {
                return None;
            }
            let files = only.from_packs().into_keys().take(MAX_PACK_FILES);
            files.map(|file| (file, stamp, 0)).collect()
        };
        let pack = Arc::new(Self {
            stamp,
            files: listing.into_iter().map(|file| file.0).collect(),
            touches: Mutex::new(None),
        });
        let mut cache = lock(&CACHE);
        let kept = cache.get_or_insert_default();
        if kept.len() >= MAX_PACKS_KEPT {
            kept.clear();
        }
        kept.insert(path.to_path_buf(), pack.clone());
        Some(pack)
    }

    fn touches(&self, index: &Arc<Index>) -> Arc<Vec<Touch>> {
        let mut known = lock(&self.touches);
        if let Some((of, touches)) = known.as_ref() {
            if std::ptr::eq(of.as_ptr(), Arc::as_ptr(index)) {
                return touches.clone();
            }
        }
        let touches = Arc::new(index.touches(&self.files));
        *known = Some((Arc::downgrade(index), touches.clone()));
        touches
    }
}

/// A custom pack the profile has no mod record for, such as one that was in
/// the game before the profile was made.
struct Loose {
    id: String,
    name: String,
    path: PathBuf,
    pack: Arc<Pack>,
}

/// What a look is refused with when it names a mod the profile does not have.
pub const NOT_INSTALLED: &str = "This mod is not installed.";

fn find_record<'a>(records: &'a [ModRecord], id: &str) -> Result<&'a ModRecord, String> {
    let found = records.iter().find(|record| record.id == id);
    found.ok_or_else(|| NOT_INSTALLED.to_string())
}

fn packs_of(
    look: &Look,
    records: &[ModRecord],
    live: impl Fn() -> Vec<PathBuf>,
    loose: impl Fn() -> Vec<(String, PathBuf)>,
    payload: impl Fn(&ModRecord) -> Option<PathBuf>,
) -> Result<Vec<PathBuf>, String> {
    match look {
        Look::Stock => Ok(Vec::new()),
        Look::Profile | Look::Hud { .. } | Look::HudCopy { .. } => Ok(live()),
        Look::With { on, off } => {
            let mut packs = live();
            let loose = loose();
            let is_loose = |id: &String| loose.iter().any(|(own, _)| own == id);
            for id in off {
                if on.contains(id) {
                    return Err("A mod cannot be on and off at once.".to_string());
                }
                if is_loose(id) {
                    return Err("This mod cannot be turned off.".to_string());
                }
                // One that was removed since is off as well.
                let Some(record) = records.iter().find(|record| record.id == *id) else {
                    continue;
                };
                if record.inactive_pack.is_none() {
                    packs.retain(|path| !is_named(path, &record.pack));
                }
            }
            for id in on {
                // Such a pack is always on.
                if is_loose(id) {
                    continue;
                }
                let record = find_record(records, id)?;
                if let Some(name) = &record.inactive_pack {
                    let missing = || "This mod's files are missing.".to_string();
                    let own = payload(record).ok_or_else(missing)?;
                    packs.retain(|path| !is_named(path, name));
                    packs.push(own);
                }
            }
            Ok(in_order(packs))
        }
        Look::Mod { id } => {
            if let Some((_, path)) = loose().into_iter().find(|(own, _)| own == id) {
                return Ok(vec![path]);
            }
            let missing = || NOT_INSTALLED.to_string();
            let record = find_record(records, id)?;
            let mut packs = vec![payload(record).ok_or_else(missing)?];
            // One upload can come in parts, such as a model and its textures.
            if let ModSource::Gamebanana { id: page, .. } = &record.source {
                let parts = records.iter().filter(|other| {
                    let same = matches!(&other.source,
                            ModSource::Gamebanana { id, .. } if id == page);
                    same && other.id != record.id && other.inactive_pack.is_none()
                });
                packs.extend(parts.filter_map(&payload));
            }
            Ok(packs)
        }
    }
}

/// The packs with one HUD in place of those named, mounted where an install
/// would put it.
fn with_hud(mut packs: Vec<PathBuf>, huds: &[String], hud: PathBuf) -> Vec<PathBuf> {
    let own = hud.file_name().map(|name| name.to_string_lossy());
    packs.retain(|path| {
        let mut replaced = huds.iter().map(String::as_str).chain(own.as_deref());
        !replaced.any(|name| is_named(path, name))
    });
    packs.push(hud);
    in_order(packs)
}

/// The installed game and the active profile's stored files.
#[derive(Debug, Clone, Copy)]
pub struct Setup<'a> {
    pub tf2_root: &'a Path,
    pub profiles_dir: &'a Path,
    pub manifest: Option<&'a ProfileManifest>,
}

impl Setup<'_> {
    fn records(&self) -> &[ModRecord] {
        self.manifest.map_or(&[], |manifest| &manifest.mods)
    }

    /// Where a mod's own files are, whether it is on or off. The game folder
    /// is asked first: it is what the game reads.
    fn payload(&self, record: &ModRecord) -> Option<PathBuf> {
        let rel = mod_payload_root(record).ok()?;
        let live = self.tf2_root.join(&rel);
        if live.exists() {
            return Some(live);
        }
        let stored = exclusive_file_path(self.profiles_dir, &self.manifest?.id, &rel);
        stored.exists().then_some(stored)
    }

    /// Every custom pack that is not a recorded mod, a HUD or this app's own.
    fn loose(&self) -> Vec<Loose> {
        let same = |a: &str, b: &str| a.to_lowercase() == b.to_lowercase();
        let mut names: Vec<String> = Vec::new();
        for file in self.manifest.iter().flat_map(|manifest| &manifest.files) {
            let name = file.path.split('/').nth(2).unwrap_or_default();
            if !names.iter().any(|known| known == name) && pack_key(&file.path).is_some() {
                names.push(name.to_string());
            }
        }
        // Packs kept out of the profile are drawn too, so they are listed too.
        let saved = names.len();
        for path in self.live() {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            if !names.iter().any(|known| same(known, &name)) {
                names.push(name.into_owned());
            }
        }
        let huds = self
            .manifest
            .map(crate::hud::manifest_hud_packs)
            .unwrap_or_default();
        let mut out = Vec::new();
        for (at, name) in names.iter().enumerate() {
            let rel = format!("tf/custom/{name}");
            let recorded = self.records().iter().any(|own| same(&own.pack, name));
            let hud = huds.iter().any(|hud| same(hud, name));
            let Some(key) = pack_key(&rel).filter(|_| !recorded && !hud) else {
                continue;
            };
            if is_reserved_pack(name) {
                continue;
            }
            let mut path = self.tf2_root.join(&rel);
            if let Some(manifest) = self.manifest.filter(|_| !path.exists()) {
                path = exclusive_file_path(self.profiles_dir, &manifest.id, &rel);
            }
            let Some(pack) = Pack::open(&path) else {
                continue;
            };
            if at >= saved && pack.files.iter().any(|file| file == "info.vdf") {
                continue;
            }
            if let Some(id) = external_mod_id(&key, self.records()) {
                let name = display_name(name);
                out.push(Loose {
                    id,
                    name,
                    path,
                    pack,
                });
            }
        }
        out.sort_by_key(|pack| pack.name.to_lowercase());
        out
    }

    /// The packs in the game's own folder, in the order it mounts them.
    fn live(&self) -> Vec<PathBuf> {
        let entries = std::fs::read_dir(self.tf2_root.join("tf/custom"));
        let packs = entries.into_iter().flatten().flatten();
        let packs = packs.map(|entry| entry.path());
        in_order(packs.filter(|path| is_vpk(path) || path.is_dir()).collect())
    }

    /// The HUD folders an install would replace.
    fn huds(&self) -> Vec<String> {
        let own = self.manifest.map(crate::hud::manifest_hud_packs);
        let live = crate::hud::live_hud_names(self.tf2_root).into_iter();
        let live = live.map(|hud| hud.name);
        own.into_iter().flatten().chain(live).collect()
    }

    /// The folder of a look's own HUD, when it brings one.
    fn hud(&self, look: &Look) -> Result<Option<PathBuf>, String> {
        match look {
            Look::Hud { id } => {
                let data_dir = self.profiles_dir.parent().unwrap_or(self.profiles_dir);
                let hud = HudPreviews::new(data_dir).folder(id);
                let missing = || "This HUD is not downloaded yet.".to_string();
                hud.ok_or_else(missing).map(Some)
            }
            Look::HudCopy { id } => backup_hud_folder(self.profiles_dir, self.tf2_root, id)
                .map(Some)
                .map_err(|err| err.message()),
            _ => Ok(None),
        }
    }

    /// The packs of a look, first one wins.
    fn packs(&self, look: &Look) -> Result<Vec<PathBuf>, String> {
        let loose = || {
            let loose = self.loose().into_iter();
            loose.map(|pack| (pack.id, pack.path)).collect()
        };
        let packs = packs_of(
            look,
            self.records(),
            || self.live(),
            loose,
            |record| self.payload(record),
        )?;
        Ok(match self.hud(look)? {
            Some(hud) => with_hud(packs, &self.huds(), hud),
            None => packs,
        })
    }

    /// What the game's own archives and item list are now. A finished pack is
    /// only good for the installed version of the game.
    pub fn game(&self) -> u64 {
        let stock: Vec<_> = [
            "tf/tf2_textures_dir.vpk",
            "tf/tf2_misc_dir.vpk",
            "hl2/hl2_textures_dir.vpk",
            "hl2/hl2_misc_dir.vpk",
            "tf/scripts/items/items_game.txt",
        ]
        .iter()
        .map(|rel| stamp(&self.tf2_root.join(rel)))
        .collect();
        hash_of((self.tf2_root, stock))
    }

    /// The packs of a look, and a stamp that changes with any of their files.
    fn stamped(&self, look: &Look) -> Result<(u64, Vec<PathBuf>), String> {
        let packs = self.packs(look)?.into_iter();
        let packs: Vec<_> = packs
            .filter_map(|path| Pack::open(&path).map(|pack| (path, pack.stamp)))
            .collect();
        let whole = hash_of((self.game(), &packs));
        Ok((whole, packs.into_iter().map(|(path, _)| path).collect()))
    }

    pub(super) fn stamp(&self, look: &Look) -> Result<u64, String> {
        Ok(self.stamped(look)?.0)
    }

    pub fn files(&self, look: &Look) -> Result<GameFiles, String> {
        let (whole, packs) = self.stamped(look)?;
        static KEPT: Mutex<Vec<(u64, GameFiles)>> = Mutex::new(Vec::new());
        let known = lock(&KEPT)
            .iter()
            .find(|(own, _)| *own == whole)
            .map(|(_, files)| files.clone());
        if let Some(files) = known {
            return Ok(files);
        }
        let mut files = GameFiles::stock(self.tf2_root);
        for path in packs.iter().rev() {
            files.put_first(path);
        }
        // Mounting listed them again, which may already be a later state.
        if self.stamp(look) != Ok(whole) {
            return Ok(files);
        }
        let mut kept = lock(&KEPT);
        if kept.len() >= MAX_LOOKS_KEPT {
            kept.remove(0);
        }
        kept.push((whole, files.clone()));
        Ok(files)
    }

    /// The packs any look could use, as they are now.
    pub(super) fn rested(&self) -> Rested {
        let live = self.live();
        let loose = self.loose().into_iter();
        let loose: Vec<_> = loose.map(|pack| (pack.id, pack.path)).collect();
        let records = self.records().iter();
        let payloads: HashMap<_, _> = records
            .filter_map(|record| Some((record.id.clone(), self.payload(record)?)))
            .collect();
        let mut packs = HashMap::new();
        let known = live.iter().chain(payloads.values());
        for path in known.chain(loose.iter().map(|(_, path)| path)) {
            packs.entry(path.clone()).or_insert_with(|| {
                let mut pack = GameFiles::default();
                pack.put_first(path);
                pack
            });
        }
        Rested {
            manifest: self.manifest.cloned(),
            live,
            huds: self.huds(),
            loose,
            payloads,
            packs,
        }
    }
}

/// The profile's packs at one moment, to tell what a look was drawn from
/// after a save has begun to move them.
pub(super) struct Rested {
    manifest: Option<ProfileManifest>,
    live: Vec<PathBuf>,
    huds: Vec<String>,
    loose: Vec<(String, PathBuf)>,
    payloads: HashMap<String, PathBuf>,
    packs: HashMap<PathBuf, GameFiles>,
}

impl Rested {
    pub(super) fn is_of(&self, now: &Setup<'_>) -> bool {
        self.manifest.as_ref() == now.manifest
    }

    /// The files of a look of the profile as it is `now`, when these packs
    /// can still say: mods may only have been turned on and off since.
    pub(super) fn files(&self, now: &Setup<'_>, look: &Look) -> Option<GameFiles> {
        let id = |manifest: Option<&ProfileManifest>| manifest.map(|m| m.id.clone());
        let same = id(self.manifest.as_ref()) == id(now.manifest)
            && other_files(self.manifest.as_ref()) == other_files(now.manifest);
        if !same {
            return None;
        }
        let records = self.manifest.as_ref().map_or(&[][..], |m| &m.mods);
        let is_on = |record: &ModRecord| record.inactive_pack.is_none();
        let known = |record: &ModRecord| {
            let own = find_record(records, &record.id).ok();
            own.filter(|own| as_installed(own) == as_installed(record))
        };
        // No save touches these, so they are listed as they are now.
        let hud = now.hud(look).ok()?;
        let look = match look {
            Look::Stock => Look::Stock,
            Look::Mod { .. } => {
                // Which parts belong to it depends on what is on.
                let same = |record: &ModRecord| Some(is_on(record)) == known(record).map(is_on);
                if records.len() != now.records().len() || !now.records().iter().all(same) {
                    return None;
                }
                look.clone()
            }
            Look::Profile | Look::With { .. } | Look::Hud { .. } | Look::HudCopy { .. } => {
                let (on, off) = match look {
                    Look::With { on, off } => (on.as_slice(), off.as_slice()),
                    _ => (&[][..], &[][..]),
                };
                let wanted =
                    |r: &&ModRecord| on.contains(&r.id) || is_on(r) && !off.contains(&r.id);
                let wanted: Vec<_> = now.records().iter().filter(wanted).collect();
                if !wanted.iter().all(|record| known(record).is_some()) {
                    return None;
                }
                let is_wanted = |id: &String| wanted.iter().any(|record| record.id == *id);
                let rest = records.iter().map(|record| record.id.clone());
                let rest = rest.filter(|id| !is_wanted(id)).collect();
                // Keeps the ids that are not mods of the profile.
                let on = on.iter().filter(|id| !is_wanted(id)).cloned();
                let wanted = wanted.iter().map(|record| record.id.clone());
                Look::With {
                    on: wanted.chain(on).collect(),
                    off: rest,
                }
            }
        };
        let packs = packs_of(
            &look,
            records,
            || self.live.clone(),
            || self.loose.clone(),
            |record| self.payloads.get(&record.id).cloned(),
        );
        let mut packs = packs.ok()?;
        if let Some(hud) = &hud {
            packs = with_hud(packs, &self.huds, hud.clone());
        }
        let mut files = GameFiles::stock(now.tf2_root);
        for path in packs.iter().rev() {
            if hud.as_ref() == Some(path) {
                files.put_first(path);
            } else {
                files.put_first_from(self.packs.get(path)?);
            }
        }
        Some(files)
    }
}

/// A mod's record without whether it is on.
fn as_installed(record: &ModRecord) -> ModRecord {
    let mut record = record.clone();
    if let Some(pack) = record.inactive_pack.take() {
        record.pack = pack;
    }
    record
}

/// The profile's custom files that belong to no mod.
fn other_files(manifest: Option<&ProfileManifest>) -> BTreeSet<(&str, &str)> {
    let Some(manifest) = manifest else {
        return BTreeSet::new();
    };
    let mods: BTreeSet<&str> = manifest.mods.iter().map(|m| m.pack.as_str()).collect();
    let custom = manifest.files.iter().filter(|file| {
        let rest = file.path.strip_prefix("tf/custom/");
        let pack = rest.and_then(|rest| rest.split('/').next());
        pack.is_some_and(|pack| !mods.contains(pack))
    });
    custom
        .map(|file| (file.path.as_str(), file.sha256.as_str()))
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Note {
    /// Only sounds, so there is nothing to see.
    Sound,
    /// Nothing but effects, which these pictures do not draw.
    Effect,
    /// Valve's servers refuse it until Casual setup loads it first.
    NeedsPreload,
    /// The game no longer loads these files.
    Ignored,
}

/// What this app can do with an installed mod.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Manage {
    /// Turn it on and off, and remove it.
    Switch,
    Remove,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModState {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// Absent when the pack can only be shown.
    pub manage: Option<Manage>,
    pub note: Option<Note>,
    pub touches: Vec<Touch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponState {
    #[serde(flatten)]
    pub weapon: Weapon,
    /// Its backpack picture, as the inventory names it.
    pub icon: String,
    /// The GameBanana category for it.
    pub category: Option<u64>,
    pub mods: Vec<String>,
    /// The script it takes from the game, such as `tf_weapon_bat`.
    pub script: Option<String>,
    pub crosshair: Option<Crosshair>,
    pub ammo: Option<Ammo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassState {
    pub id: String,
    pub category: Option<u64>,
    pub weapons: Vec<WeaponState>,
    /// Mods for the class itself: its body and hands.
    pub mods: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub available: bool,
    pub classes: Vec<ClassState>,
    pub mods: Vec<ModState>,
}

/// The reason that matters most, when there are several.
fn note(files: &[String], touches: &[Touch], casual_ready: bool) -> Option<Note> {
    let refused = |file: &String| file.starts_with("models/") || file.starts_with("materials/");
    let unseen = |t: &Touch| matches!(t.kind, Part::Sound | Part::Effect);
    if touches.first().is_some_and(|main| main.ignored) {
        Some(Note::Ignored)
    } else if !casual_ready && files.iter().any(refused) {
        Some(Note::NeedsPreload)
    } else if touches.is_empty() || !touches.iter().all(unseen) {
        None
    } else if touches.iter().any(|t| t.kind == Part::Effect) {
        Some(Note::Effect)
    } else {
        Some(Note::Sound)
    }
}

/// Every class with its weapons, every installed mod with what it changes.
/// `casual_ready` is whether Casual setup already loads models and textures.
pub fn state(setup: &Setup<'_>, casual_ready: bool) -> Result<State, String> {
    let index = loadout::index(setup.tf2_root)?;
    Ok(state_from(setup, &index, casual_ready))
}

fn state_from(setup: &Setup<'_>, index: &Arc<Index>, casual_ready: bool) -> State {
    // Neither works on a mod whose particles Casual setup is using.
    let in_use = setup.manifest.and_then(|manifest| {
        crate::preloader::selected_profile_particle_mod_ids(setup.profiles_dir, &manifest.id).ok()
    });
    let manage = |record: &ModRecord| {
        let manifest = setup.manifest?;
        if in_use.as_ref()?.contains(&record.id) {
            return None;
        }
        let switch = can_switch_mod(manifest, record);
        Some(if switch {
            Manage::Switch
        } else {
            Manage::Remove
        })
    };
    let mut mods: Vec<ModState> = setup
        .records()
        .iter()
        .map(|record| {
            let pack = setup.payload(record).and_then(|path| Pack::open(&path));
            let touches = pack.as_ref().map(|p| p.touches(index)).unwrap_or_default();
            ModState {
                id: record.id.clone(),
                name: record.name.clone(),
                enabled: record.inactive_pack.is_none(),
                manage: manage(record),
                note: pack.and_then(|p| note(&p.files, &touches, casual_ready)),
                touches: touches.to_vec(),
            }
        })
        .collect();
    mods.extend(setup.loose().into_iter().map(|loose| {
        let touches = loose.pack.touches(index);
        ModState {
            id: loose.id,
            name: loose.name,
            enabled: true,
            manage: None,
            note: note(&loose.pack.files, &touches, casual_ready),
            touches: touches.to_vec(),
        }
    }));
    let using = |wanted: &dyn Fn(&[Touch]) -> bool| -> Vec<String> {
        let own = mods.iter().filter(|m| wanted(&m.touches));
        own.map(|m| m.id.clone()).collect()
    };
    let class_state = |class: &str| {
        let weapons = index.weapons.get(class).into_iter().flatten();
        let hud = |item| index.huds.get(&(class.to_string(), item));
        let weapons = weapons.map(|weapon| WeaponState {
            weapon: weapon.clone(),
            icon: index
                .icons
                .get(&weapon.item)
                .map(|icon| format!("materials/{icon}.vtf"))
                .unwrap_or_default(),
            category: categories::of_weapon(class, weapon.item),
            mods: using(&|touches| loadout::changes(touches, class, weapon)),
            script: hud(weapon.item).map(|hud| hud.script.clone()),
            crosshair: hud(weapon.item).and_then(|hud| hud.crosshair),
            ammo: hud(weapon.item).and_then(|hud| hud.ammo),
        });
        ClassState {
            id: class.to_string(),
            category: categories::of_class(class),
            weapons: weapons.collect(),
            mods: using(&|touches| {
                touches.iter().any(|t| {
                    let own = matches!(t.kind, Part::Body | Part::Hands);
                    own && t.class.as_deref() == Some(class)
                })
            }),
        }
    };
    State {
        available: true,
        classes: CLASSES.iter().map(|class| class_state(class)).collect(),
        mods,
    }
}

#[cfg(test)]
mod tests {
    use super::super::loadout::tests::index;
    use super::*;

    const GUN: &str = "models/weapons/c_models/c_scattergun.mdl";

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn manifest(mods: serde_json::Value) -> ProfileManifest {
        serde_json::from_value(serde_json::json!({
            "schema": 1, "id": "p", "name": "p", "tf2Root": "", "launchOptions": "",
            "files": [], "mods": mods,
        }))
        .unwrap()
    }

    fn record(id: &str, page: Option<u64>, off: bool) -> serde_json::Value {
        let source = match page {
            Some(page) => serde_json::json!({ "kind": "gamebanana", "id": page, "url": "" }),
            None => serde_json::json!({ "kind": "local" }),
        };
        let mut record = serde_json::json!({
            "id": id, "name": id, "source": source, "pack": id,
            "files": 1, "bytes": 1, "installedAt": "",
        });
        if off {
            record["pack"] = format!("execs-inactive-{id}").into();
            record["inactivePack"] = id.into();
        }
        record
    }

    #[test]
    fn looks_are_read_from_json() {
        let look = |text: &str| serde_json::from_str::<Look>(text).unwrap();
        assert_eq!(look(r#"{"kind":"profile"}"#), Look::Profile);
        let id = "a".to_string();
        assert_eq!(look(r#"{"kind":"mod","id":"a"}"#), Look::Mod { id });
        let (on, off) = (vec!["a".to_string()], Vec::new());
        let with = look(r#"{"kind":"with","on":["a"],"off":[]}"#);
        assert_eq!(with, Look::With { on, off });
    }

    #[test]
    fn each_look_reads_its_own_packs() {
        let dir = tempfile::tempdir().unwrap();
        let (game, profiles) = (dir.path().join("game"), dir.path().join("profiles"));
        write(&game, "tf/a.txt", "game");
        write(&game, "tf/custom/one/a.txt", "one");
        write(&game, "tf/custom/zed/a.txt", "zed");
        write(
            &game,
            "tf/custom/execs-inactive-off/content/off/a.txt",
            "off",
        );
        write(&game, "tf/custom/part/b.txt", "part");
        write(&profiles, "p/files/tf/custom/stored/a.txt", "stored");
        let manifest = manifest(serde_json::json!([
            record("zed", Some(7), false),
            record("part", Some(7), false),
            record("off", None, true),
            record("stored", None, false),
            record("lost", None, false),
        ]));
        let setup = Setup {
            tf2_root: &game,
            profiles_dir: &profiles,
            manifest: Some(&manifest),
        };
        let read = |look: &Look, path: &str| {
            let files = setup.files(look).ok()?;
            String::from_utf8(files.read(path)?).ok()
        };
        let one = |id: &str| Look::Mod { id: id.to_string() };
        assert_eq!(read(&Look::Stock, "a.txt").as_deref(), Some("game"));
        assert_eq!(read(&Look::Profile, "a.txt").as_deref(), Some("one"));
        assert_eq!(read(&one("zed"), "a.txt").as_deref(), Some("zed"));
        assert_eq!(read(&one("zed"), "b.txt").as_deref(), Some("part"));
        assert_eq!(read(&one("off"), "a.txt").as_deref(), Some("off"));
        assert_eq!(read(&one("off"), "b.txt"), None);
        assert_eq!(read(&one("stored"), "a.txt").as_deref(), Some("stored"));
        assert!(setup.files(&one("lost")).is_err());
        assert!(setup.files(&one("nobody")).is_err());
    }

    #[test]
    fn trying_a_switch_shows_what_making_it_gives() {
        use crate::mods::{install_mod_to, set_mod_enabled_to, ModContent};
        use crate::profile::{create_profile_record_to, load_manifest, set_active_profile_to};

        let dir = tempfile::tempdir().unwrap();
        let (game, profiles) = (dir.path().join("game"), dir.path().join("profiles"));
        write(&game, "tf/steam.inf", "appID=440\n");
        write(&game, "tf/custom/m_own/a.txt", "own");
        write(&game, "tf/custom/m_own/b.txt", "own");
        let idle: [&str; 0] = [];
        let library = create_profile_record_to(&profiles, &game, "Main", idle).unwrap();
        let profile = library.profiles[0].id.clone();
        set_active_profile_to(&profiles, &game, &profile, idle).unwrap();
        for name in ["Alpha", "Mid", "Zed"] {
            let file = |file: &str| (format!("{file}.txt"), name.as_bytes().to_vec());
            let files = vec![file("materials/a"), file("materials/c"), file(name)];
            let content = if name == "Mid" {
                ModContent::Vpk(crate::vpk::write_vpk_v1(&files.into_iter().collect()))
            } else {
                ModContent::Tree(files)
            };
            let source = ModSource::Local;
            install_mod_to(&profiles, &game, &profile, name, content, source, idle).unwrap();
        }
        let manifest = || load_manifest(&profiles, &profile).unwrap();
        let read = |look: &Look| -> Vec<Option<Vec<u8>>> {
            let manifest = manifest();
            let setup = Setup {
                tf2_root: &game,
                profiles_dir: &profiles,
                manifest: Some(&manifest),
            };
            let files = setup.files(look).unwrap();
            let paths = [
                "a",
                "b",
                "materials/a",
                "materials/c",
                "alpha",
                "mid",
                "zed",
            ];
            let paths = paths.iter().map(|path| files.read(&format!("{path}.txt")));
            paths.collect()
        };
        let ids: Vec<String> = manifest().mods.iter().map(|m| m.id.clone()).collect();
        // Every step from one set of mods to another, the first being all on.
        let mut now = 0b111_usize;
        for next in [0b101, 0b010, 0b110] {
            let chosen = |bits: usize| -> Vec<String> {
                let own = ids.iter().enumerate().filter(|(i, _)| bits >> i & 1 == 1);
                own.map(|(_, id)| id.clone()).collect()
            };
            let (on, off) = (chosen(next & !now), chosen(now & !next));
            let backwards = |ids: &[String]| ids.iter().rev().chain(ids).cloned().collect();
            let again = Look::With {
                on: backwards(&on),
                off: backwards(&off),
            };
            let tried = read(&Look::With {
                on: on.clone(),
                off: off.clone(),
            });
            assert_eq!(read(&again), tried);
            for (ids, enabled) in [(&off, false), (&on, true)] {
                for id in ids {
                    set_mod_enabled_to(&profiles, &game, &profile, id, enabled, idle).unwrap();
                }
            }
            assert_eq!(read(&Look::Profile), tried, "{now:03b} to {next:03b}");
            now = next;
        }
    }

    #[test]
    fn a_hud_that_is_looked_at_takes_the_place_of_the_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let (game, data) = (dir.path().join("game"), dir.path().join("data"));
        let profiles = data.join("profiles");
        let info = "\"HUD\" { \"ui_version\" \"3\" }";
        for (rel, text) in [
            ("m0rehud/info.vdf", info),
            ("m0rehud/own.res", "m0rehud"),
            ("m0rehud/shared.res", "m0rehud"),
            ("stray/info.vdf", info),
            ("stray/stray.res", "stray"),
            ("aaa/shared.res", "first mod"),
            ("zzz/shared.res", "last mod"),
            ("zzz/zzz.res", "last mod"),
        ] {
            write(&game, &format!("tf/custom/{rel}"), text);
        }
        let mut manifest = manifest(serde_json::json!([]));
        manifest.hud_roots = Some(vec!["m0rehud".into()]);
        let setup = Setup {
            tf2_root: &game,
            profiles_dir: &profiles,
            manifest: Some(&manifest),
        };
        let look = Look::Hud {
            id: "budhud".into(),
        };
        assert!(setup.files(&look).is_err());

        let repo = "https://github.com/rbjaxter/budhud";
        let json = format!(r#"{{"name":"b","author":"a","repo":"{repo}","hash":"1"}}"#);
        let entry = crate::catalog_entry_from_json("budhud", &json, &"a".repeat(40)).unwrap();
        let mut tree = crate::HudTree::default();
        tree.insert("info.vdf", info.into());
        tree.insert("shared.res", b"budhud".to_vec());
        let version = crate::hud_previews::HudVersion::of(&entry);
        std::fs::create_dir_all(&data).unwrap();
        let previews = HudPreviews::new(&data);
        previews.store("budhud", &version, &tree).unwrap();

        let rested = setup.rested();
        let token = "b".repeat(32);
        let copy = format!("hud-backups/{token}/flawhud");
        write(&data, &format!("{copy}/info.vdf"), info);
        write(&data, &format!("{copy}/shared.res"), "flawhud");
        let copy = Look::HudCopy {
            id: format!("data/{token}/flawhud"),
        };
        for (look, name) in [(look, "budhud"), (copy, "flawhud")] {
            for files in [
                setup.files(&look).unwrap(),
                rested.files(&setup, &look).unwrap(),
            ] {
                // The other mods stay, on the same side of the HUD as in game.
                assert!(files.exists("zzz.res"), "{name}");
                assert_eq!(files.read("shared.res").unwrap(), b"first mod");
                assert!(!files.exists("own.res") && !files.exists("stray.res"));
            }
            std::fs::rename(game.join("tf/custom/aaa"), game.join("aaa")).unwrap();
            let files = setup.files(&look).unwrap();
            assert_eq!(files.read("shared.res").unwrap(), name.as_bytes());
            std::fs::rename(game.join("aaa"), game.join("tf/custom/aaa")).unwrap();
        }
        assert!(setup.files(&Look::Profile).unwrap().exists("own.res"));
        let gone = Look::HudCopy {
            id: "data/../flawhud".into(),
        };
        assert!(setup.files(&gone).is_err());
    }

    #[test]
    fn a_switch_that_cannot_be_made_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path();
        write(game, "tf/custom/one/a.txt", "one");
        let manifest = manifest(serde_json::json!([
            record("one", None, false),
            record("lost", None, true),
        ]));
        let setup = Setup {
            tf2_root: game,
            profiles_dir: game,
            manifest: Some(&manifest),
        };
        let list = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect();
        let with = |on: &[&str], off: &[&str]| {
            let (on, off) = (list(on), list(off));
            setup.files(&Look::With { on, off })
        };
        assert!(with(&[], &[]).unwrap().exists("a.txt"));
        assert!(!with(&[], &["one"]).unwrap().exists("a.txt"));
        // Already so.
        assert!(with(&["one"], &["lost", "nobody"]).unwrap().exists("a.txt"));
        for (on, off) in [(["lost"], []), (["nobody"], [])] {
            assert!(with(&on, &off).is_err());
        }
        assert!(with(&["one"], &["one"]).is_err());
    }

    #[test]
    fn packs_from_before_the_profile_are_listed() {
        use crate::mods::{install_mod_to, remove_mod_to, set_mod_enabled_to, ModContent};
        use crate::profile::{load_manifest, save_current_as_to, SaveCurrentOptions};

        let dir = tempfile::tempdir().unwrap();
        let (game, profiles) = (dir.path().join("game"), dir.path().join("profiles"));
        write(&game, "tf/steam.inf", "appID=440\n");
        let custom = |rel: &str| format!("tf/custom/{rel}");
        let gun = GUN.replace("models/weapons", "Models/Weapons");
        write(&game, &custom(&format!("My Gun/{gun}")), "own");
        write(&game, &custom("My Gun/Materials/Skin.vmt"), "own");
        let body = ("models/player/scout.mdl".to_string(), b"body".to_vec());
        let bytes = crate::vpk::write_vpk_v1(&[body].into_iter().collect());
        std::fs::write(game.join(custom("Big Scout.vpk")), bytes).unwrap();
        std::fs::write(game.join(custom("broken.vpk")), b"no").unwrap();
        write(&game, &custom("readme.txt"), "x");
        let info = "\"hud\" { \"ui_version\" \"3\" }";
        write(&game, &custom("hud/info.vdf"), info);
        write(&game, &custom("hud/resource/clientscheme.res"), "x");
        write(&game, &custom("execs-crosshairs/materials/x.vmt"), "x");
        write(&game, &custom("mastercomfig-low/cfg/x.cfg"), "x");
        let idle: [&str; 0] = [];
        let options = SaveCurrentOptions {
            launch_options: Some(""),
            cloud_config: None,
        };
        let library = save_current_as_to(&profiles, &game, "Main", idle, options).unwrap();
        let profile = library.profiles[0].id.clone();
        let files = vec![(GUN.to_string(), b"added".to_vec())];
        let content = ModContent::Tree(files);
        let source = ModSource::Local;
        install_mod_to(&profiles, &game, &profile, "Added", content, source, idle).unwrap();
        // A profile saved by an older version has the files without a record.
        let mut older = load_manifest(&profiles, &profile).unwrap();
        older.mods.retain(|record| record.name == "Added");
        crate::profile::save_manifest(&profiles, &game, &older, idle).unwrap();
        // Kept out of the profile, but the game loads them.
        write(&game, &custom(&format!("later/{GUN}")), "later");
        write(&game, &custom("later hud/info.vdf"), info);

        let manifest = load_manifest(&profiles, &profile).unwrap();
        let setup = Setup {
            tf2_root: &game,
            profiles_dir: &profiles,
            manifest: Some(&manifest),
        };
        let index = Arc::new(index());
        let state = state_from(&setup, &index, true);
        let listed: Vec<_> = state
            .mods
            .iter()
            .map(|m| (m.name.as_str(), m.manage, m.enabled))
            .collect();
        assert_eq!(
            listed,
            [
                ("Added", Some(Manage::Switch), true),
                ("Big Scout", None, true),
                ("later", None, true),
                ("My Gun", None, true),
            ]
        );
        let ids: Vec<&String> = state.mods.iter().map(|m| &m.id).collect();
        let scout = &state.classes[0];
        assert_eq!(scout.mods, [ids[1].clone()]);
        assert_eq!(scout.weapons[0].mods, [0, 2, 3].map(|i| ids[i].clone()));
        let again = state_from(&setup, &index, true);
        assert!(again.mods.iter().map(|m| &m.id).eq(ids.iter().copied()));

        let read = |look: &Look| setup.files(look).map(|files| files.read(GUN));
        let own = Look::Mod { id: ids[3].clone() };
        assert_eq!(read(&own).unwrap().as_deref(), Some(&b"own"[..]));
        let with = |on: &[&String], off: &[&String]| Look::With {
            on: on.iter().map(|id| id.to_string()).collect(),
            off: off.iter().map(|id| id.to_string()).collect(),
        };
        let first = read(&with(&[ids[3]], &[ids[0]])).unwrap();
        assert_eq!(first.as_deref(), Some(&b"later"[..]));
        assert!(read(&with(&[], &[ids[3]])).is_err());

        // What the list says about each pack is what the app accepts.
        for (id, listed) in ids.iter().zip(&state.mods) {
            let switched = [false, true]
                .map(|on| set_mod_enabled_to(&profiles, &game, &profile, id, on, idle).is_ok());
            assert_eq!(switched, [listed.manage == Some(Manage::Switch); 2]);
            let removed = remove_mod_to(&profiles, &game, &profile, id, idle).is_ok();
            assert_eq!(removed, listed.manage.is_some());
        }
    }

    #[test]
    fn a_hud_or_oversized_mod_can_only_be_removed() {
        let file =
            |path: &str| serde_json::json!({ "path": path, "sha256": "", "storage": "exclusive" });
        let mut manifest = manifest(serde_json::json!([
            record("hud", None, false),
            record("big", None, false),
            record("fine", None, false),
        ]));
        let files = ["hud/info.vdf", "big/a.txt", "fine/a.txt"];
        let files = files.map(|path| file(&format!("tf/custom/{path}")));
        manifest.files = serde_json::from_value(files.to_vec().into()).unwrap();
        manifest.mods[1].bytes = crate::mods::MAX_MOD_BYTES + 1;
        let switch = manifest.mods.iter().map(|m| can_switch_mod(&manifest, m));
        assert_eq!(switch.collect::<Vec<_>>(), [false, false, true]);
    }

    #[test]
    fn state_links_mods_to_weapons_and_classes() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path();
        write(game, &format!("tf/custom/gun/{GUN}"), "x");
        write(game, "tf/custom/gun/models/player/scout.mdl", "x");
        write(game, "tf/custom/ping/sound/ui/hitsound.wav", "x");
        write(game, "tf/custom/boom/particles/explosion.pcf", "x");
        let old = "models/weapons/w_models/w_scattergun.mdl";
        write(game, &format!("tf/custom/old/{old}"), "x");
        let manifest = manifest(serde_json::json!([
            record("gun", None, false),
            record("ping", None, false),
            record("boom", None, false),
            record("old", None, false),
            record("lost", None, true),
        ]));
        let setup = Setup {
            tf2_root: game,
            profiles_dir: game,
            manifest: Some(&manifest),
        };
        let index = Arc::new(index());
        let state = state_from(&setup, &index, false);
        let notes: Vec<Option<Note>> = state.mods.iter().map(|m| m.note).collect();
        assert_eq!(
            notes,
            [
                Some(Note::NeedsPreload),
                Some(Note::Sound),
                Some(Note::Effect),
                Some(Note::Ignored),
                None,
            ]
        );
        assert!(state.mods[0].enabled && !state.mods[4].enabled);
        let scout = &state.classes[0];
        assert_eq!(
            (scout.id.as_str(), &scout.mods[..]),
            ("scout", &["gun".to_string()][..])
        );
        assert_eq!(scout.weapons[0].mods, ["gun", "old"]);
        assert!(scout.weapons[1].mods.is_empty());
        assert_eq!(state_from(&setup, &index, true).mods[0].note, None);

        let json = serde_json::to_value(&state).unwrap();
        let gun = &json["classes"][0]["weapons"][0];
        assert_eq!(gun["item"], 13);
        assert_eq!(gun["icon"], "materials/backpack/x.vtf");
        assert_eq!(gun["category"], 7972);
        assert_eq!(json["mods"][0]["note"], "needsPreload");
        assert_eq!(json["mods"][1]["touches"][0]["kind"], "sound");

        // A changed pack is read again.
        write(game, "tf/custom/ping/particles/explosion.pcf", "x");
        assert_eq!(state_from(&setup, &index, false).mods[1].touches.len(), 2);
    }
}
