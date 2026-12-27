//! What the last HUD change replaced in TF2, so Undo can put back exactly that.
//! Known only until execs closes, as Undo is.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::hud::{hud_id_from_name, is_hud_dir, manifest_hud_packs, selected_hud_pack};
use crate::hud_backups::{has_own_files, reviewed_copy, saved_cfgs, usable_copy, SavedHud};
use crate::profile::{
    load_library_from, load_manifest, HudRecord, HudSource, ProfileError, ProfileLiveRename,
    ProfileManifest,
};
use crate::surface::HUD_BACKUP_CONTAINER;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HudCopyRef {
    pub id: String,
    pub revision: String,
}

/// What the profile said of a HUD that a folder alone doesn't tell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudCopyOrigin {
    pub hud: HudRecord,
    /// The library copy with the cfgs its options had written.
    pub option_files: Option<HudCopyRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ReplacedHud {
    /// TF2 had its own HUD.
    Stock,
    /// The catalog brings back the same files.
    Download { id: String },
    Copy {
        id: String,
        revision: String,
        was: HudCopyOrigin,
    },
}

struct Change {
    profile: String,
    /// The HUD the change left the profile with.
    now: Option<String>,
    /// `None` when it can't be known or put back as it was.
    replaced: Option<ReplacedHud>,
}

static LAST: Mutex<BTreeMap<PathBuf, Change>> = Mutex::new(BTreeMap::new());

fn last() -> MutexGuard<'static, BTreeMap<PathBuf, Change>> {
    LAST.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The HUDs TF2 has before a change.
pub(crate) enum LiveHuds {
    /// The profile isn't the one in TF2, so only its saved HUD counts.
    Elsewhere,
    None,
    One(String),
    /// Several, or a folder that is no HUD but goes away with one.
    Unclear,
}

impl LiveHuds {
    /// `leaving` are the folders a change replaces.
    pub(crate) fn read(
        root: &Path,
        manifest: &ProfileManifest,
        leaving: &[ProfileLiveRename],
    ) -> Result<Self, ProfileError> {
        let own = manifest_hud_packs(manifest);
        let mut huds = Vec::new();
        for entry in fs::read_dir(root.join("tf/custom")).into_iter().flatten() {
            let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let leaves = |plan: &ProfileLiveRename| plan.from.rsplit('/').next() == Some(&*name);
            let is_own = own.iter().any(|own| own.eq_ignore_ascii_case(&name));
            if !is_own && !leaving.iter().any(leaves) {
                continue;
            }
            if is_hud_dir(&entry.path()) {
                huds.push(name);
            } else if has_own_files(root, &entry.path())? {
                return Ok(Self::Unclear);
            }
        }
        Ok(match huds.len() {
            0 => Self::None,
            1 => Self::One(huds.remove(0)),
            _ => Self::Unclear,
        })
    }
}

/// A HUD change begins: what an earlier one replaced no longer counts.
pub(crate) fn forget(profiles: &Path) {
    last().remove(profiles);
}

/// A HUD change is made: `before` was the profile, `live` was in TF2 and
/// `leaving` went to the backups.
pub(crate) fn remember(
    (profiles, root): (&Path, &Path),
    before: &ProfileManifest,
    now: Option<&str>,
    live: &LiveHuds,
    leaving: &[ProfileLiveRename],
    saved: &SavedHud,
) {
    let change = Change {
        profile: before.id.clone(),
        now: now.map(str::to_string),
        replaced: replaced((profiles, root), before, live, leaving, saved),
    };
    last().insert(profiles.to_path_buf(), change);
}

fn replaced(
    (profiles, root): (&Path, &Path),
    before: &ProfileManifest,
    live: &LiveHuds,
    leaving: &[ProfileLiveRename],
    saved: &SavedHud,
) -> Option<ReplacedHud> {
    let own = selected_hud_pack(before);
    let has_cfgs = !saved_cfgs(before).is_empty();
    let folder = match live {
        LiveHuds::Unclear => return None,
        LiveHuds::One(folder) => Some(folder),
        LiveHuds::Elsewhere => own.as_ref(),
        LiveHuds::None => None,
    };
    let Some(folder) = folder else {
        // Option cfgs can't be put back without a HUD.
        return (!has_cfgs).then_some(ReplacedHud::Stock);
    };
    let is_own = own
        .as_ref()
        .is_some_and(|own| own.eq_ignore_ascii_case(folder));
    let container = format!("tf/custom/{HUD_BACKUP_CONTAINER}/");
    let moved = leaving.iter().find_map(|plan| {
        let from = plan.from.rsplit('/').next()?;
        let to = plan.to.strip_prefix(&container)?;
        (from == folder).then(|| format!("live/{to}"))
    });
    let copy = match (moved, &saved.id) {
        (Some(moved), _) => moved,
        // Only the profile's own folder can go without a move.
        _ if !is_own => return None,
        (None, Some(saved)) => saved.clone(),
        (None, None) => {
            let id = before.hud.as_ref()?.id.clone();
            return Some(ReplacedHud::Download { id });
        }
    };
    let by_ref = |id: &String| {
        let revision = reviewed_copy(profiles, root, id).ok()?;
        let id = id.clone();
        Some(HudCopyRef { id, revision })
    };
    let HudCopyRef { id, revision } =
        by_ref(&copy).filter(|copy| usable_copy(profiles, root, &copy.id))?;
    let record = before.hud.clone().filter(|_| is_own);
    let hud = HudRecord {
        id: hud_id_from_name(folder),
        ..record.unwrap_or(HudRecord {
            id: String::new(),
            hash: None,
            source: HudSource::Local,
            options: BTreeMap::new(),
            files_sha256: None,
        })
    };
    let option_files = match &saved.id {
        Some(saved) if has_cfgs => Some(by_ref(saved)?),
        None if has_cfgs => return None,
        _ => None,
    };
    Some(ReplacedHud::Copy {
        id,
        revision,
        was: HudCopyOrigin { hud, option_files },
    })
}

/// What was in TF2 before the last HUD change of the active profile. An error
/// when that can't be known or can't come back as it was.
pub fn replaced_hud_to(profiles: &Path, root: &Path) -> Result<ReplacedHud, ProfileError> {
    let unknown = ProfileError::ReplacedHudUnknown;
    let (profile, then, replaced) = match last().get(profiles) {
        Some(change) => (
            change.profile.clone(),
            change.now.clone(),
            change.replaced.clone(),
        ),
        None => return Err(unknown),
    };
    let active = load_library_from(profiles, Some(root))?.active_profile_id;
    if active.as_ref() != Some(&profile) {
        return Err(unknown);
    }
    let now = load_manifest(profiles, &profile)?.hud;
    let is_now = match (&now, &then) {
        (Some(hud), Some(id)) => hud.id.eq_ignore_ascii_case(id),
        (now, then) => now.is_none() && then.is_none(),
    };
    replaced.filter(|_| is_now).ok_or(unknown)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hud::{
        install_hud_pack_to, install_hud_pack_with_cfgs_to, return_to_stock_hud_to, HudTree,
    };
    use crate::hud_backups::{install_hud_backup_to, move_live_hud_backup_to_data};
    use crate::process_lock::tf2_process;
    use crate::profile::{create_profile_record_to, set_active_profile_to};
    use std::fs;

    const LAYOUT: &str = "resource/ui/hudlayout.res";
    const CFG: &str = "tf/cfg/execs_hud_color.cfg";
    const NONE: [&str; 0] = [];

    struct Game {
        dir: PathBuf,
        profiles: PathBuf,
        root: PathBuf,
        id: String,
    }

    impl Game {
        fn new() -> Self {
            let dir = crate::test_temp_dir();
            let (profiles, root) = (dir.join("data/profiles"), dir.join("game"));
            fs::create_dir_all(root.join("tf/cfg")).unwrap();
            fs::write(root.join("tf/steam.inf"), b"appID=440\n").unwrap();
            let library = create_profile_record_to(&profiles, &root, "Main", NONE).unwrap();
            let id = library.profiles[0].id.clone();
            set_active_profile_to(&profiles, &root, &id, NONE).unwrap();
            Self {
                dir,
                profiles,
                root,
                id,
            }
        }

        fn install(&self, name: &str) {
            let record = record(name, &[]);
            install_hud_pack_to(&self.profiles, &self.root, &self.id, &tree(), record, NONE)
                .unwrap();
        }

        fn install_with_options(&self, name: &str) {
            install_hud_pack_with_cfgs_to(
                &self.profiles,
                &self.root,
                &self.id,
                &tree(),
                record(name, &[("color", "red")]),
                &[(CFG.into(), b"cl_hud_color 1\n".to_vec())],
                NONE,
            )
            .unwrap();
        }

        fn layout(&self, name: &str) -> PathBuf {
            self.root.join("tf/custom").join(name).join(LAYOUT)
        }

        /// Files of a HUD the player puts into TF2.
        fn place(&self, name: &str, text: &[u8]) {
            let folder = self.root.join("tf/custom").join(name);
            fs::create_dir_all(folder.join("resource/ui")).unwrap();
            fs::write(folder.join("info.vdf"), &tree().files["info.vdf"]).unwrap();
            fs::write(folder.join(LAYOUT), text).unwrap();
        }

        fn to_stock(&self) {
            return_to_stock_hud_to(&self.profiles, &self.root, &self.id, NONE).unwrap();
        }

        fn replaced(&self) -> ReplacedHud {
            replaced_hud_to(&self.profiles, &self.root).unwrap()
        }

        fn is_unknown(&self) -> bool {
            let replaced = replaced_hud_to(&self.profiles, &self.root);
            replaced == Err(ProfileError::ReplacedHudUnknown)
        }

        /// The copy's id, when it is one.
        fn copy(&self) -> String {
            match self.replaced() {
                ReplacedHud::Copy { id, .. } => id,
                other => panic!("no copy: {other:?}"),
            }
        }

        fn put_back(&self, hud: &ReplacedHud) -> Result<HudRecord, ProfileError> {
            let ReplacedHud::Copy { id, revision, was } = hud else {
                panic!("no copy: {hud:?}");
            };
            let (profiles, root) = (&self.profiles, &self.root);
            install_hud_backup_to(profiles, root, &self.id, id, revision, Some(was), &[])
                .map(|detail| detail.hud.unwrap())
        }

        fn undo(&self) -> HudRecord {
            self.put_back(&self.replaced()).unwrap()
        }

        fn offer(&self, name: &str) {
            let repo = "https://github.com/raysfire/rayshud";
            let json = format!(r#"{{"name":"r","author":"a","repo":"{repo}","hash":"1"}}"#);
            let sha = "a".repeat(40);
            let entry = crate::catalog_entry_from_json(name, &json, &sha).unwrap();
            let cache = crate::hud::HudCatalogCache {
                tree_sha: sha,
                entries: vec![entry],
            };
            let folder = self.dir.join("data/hud-catalog");
            crate::hud::save_catalog_cache_to(&folder, &cache).unwrap();
        }
    }

    impl Drop for Game {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn tree() -> HudTree {
        let mut tree = HudTree::default();
        tree.insert("info.vdf", b"\"HUD\" { \"ui_version\" \"3\" }".to_vec());
        tree.insert(LAYOUT, b"original".to_vec());
        tree
    }

    fn record(name: &str, options: &[(&str, &str)]) -> HudRecord {
        let options = options.iter().map(|(k, v)| (k.to_string(), v.to_string()));
        HudRecord {
            id: name.into(),
            hash: Some("1".into()),
            source: HudSource::HudDb,
            options: options.collect(),
            files_sha256: None,
        }
    }

    #[test]
    fn an_edited_hud_comes_back_with_its_edits_options_and_cfgs() {
        let game = Game::new();
        game.install_with_options("rayshud");
        fs::write(game.layout("rayshud"), b"mine").unwrap();
        game.install("other");
        assert!(game.copy().starts_with("live/"));
        // Without a digest, as the files are not a fresh download.
        assert_eq!(game.undo(), record("rayshud", &[("color", "red")]));
        assert_eq!(fs::read(game.layout("rayshud")).unwrap(), b"mine");
        assert_eq!(fs::read(game.root.join(CFG)).unwrap(), b"cl_hud_color 1\n");
        let autoexec = fs::read_to_string(game.root.join("tf/cfg/autoexec.cfg")).unwrap();
        assert!(autoexec.contains("execs_hud_color"));
        // Undo is a change itself, so the other HUD can come back too.
        assert_eq!(game.undo().id, "other");
    }

    #[test]
    fn an_unedited_hud_comes_back_from_the_saved_files() {
        let game = Game::new();
        game.install_with_options("rayshud");
        game.to_stock();
        let first = game.copy();
        assert!(first.starts_with("library/"));
        assert_eq!(game.undo().options["color"], "red");
        assert_eq!(game.replaced(), ReplacedHud::Stock);
        // Leaving it again finds the same copy.
        game.to_stock();
        assert_eq!(game.copy(), first);
    }

    #[test]
    fn a_folder_with_added_files_is_the_copy() {
        let game = Game::new();
        game.install("rayshud");
        let notes = game.root.join("tf/custom/rayshud/resource/new.res");
        fs::write(&notes, b"added").unwrap();
        game.install("other");
        assert!(game.copy().starts_with("live/"));
        assert_eq!(game.undo(), record("rayshud", &[]));
        assert_eq!(fs::read(&notes).unwrap(), b"added");
    }

    #[test]
    fn a_file_the_player_deleted_stays_deleted() {
        let game = Game::new();
        game.offer("rayshud");
        game.install("rayshud");
        fs::remove_file(game.layout("rayshud")).unwrap();
        // One that TF2 wrote doesn't make up for it.
        fs::write(game.root.join("tf/custom/rayshud/sound.cache"), b"x").unwrap();
        game.install("other");
        assert!(game.copy().starts_with("live/"));
        assert_eq!(game.undo().id, "rayshud");
        assert!(game.root.join("tf/custom/rayshud/info.vdf").is_file());
        assert!(!game.layout("rayshud").exists());
    }

    #[test]
    fn a_hud_placed_by_hand_comes_back() {
        // The profile has none, or one that is no longer in TF2.
        for saved in [false, true] {
            let game = Game::new();
            if saved {
                game.install_with_options("rayshud");
                fs::remove_dir_all(game.root.join("tf/custom/rayshud")).unwrap();
            }
            game.place("MyHud", b"by hand");
            game.install("other");
            assert!(game.copy().starts_with("live/"), "{saved}");
            let back = game.undo();
            assert_eq!((back.id.as_str(), back.source), ("myhud", HudSource::Local));
            assert!(back.options.is_empty());
            assert_eq!(fs::read(game.layout("myhud")).unwrap(), b"by hand");
            assert!(!game.layout("rayshud").exists());
            // The cfgs were there with it.
            assert_eq!(game.root.join(CFG).exists(), saved);
        }
    }

    #[test]
    fn a_saved_hud_that_was_not_in_tf2_is_not_what_was_replaced() {
        let game = Game::new();
        game.install("rayshud");
        fs::remove_dir_all(game.root.join("tf/custom/rayshud")).unwrap();
        game.install("other");
        assert_eq!(game.replaced(), ReplacedHud::Stock);
    }

    #[test]
    fn several_huds_or_the_rest_of_one_are_unknown() {
        let game = Game::new();
        game.install("rayshud");
        game.place("MyHud", b"by hand");
        game.install("other");
        assert!(game.is_unknown());

        // TF2 still read these files, but they can't be installed.
        fs::write(game.root.join("tf/custom/other/info.vdf"), b"").unwrap();
        game.to_stock();
        assert!(game.is_unknown());

        // A folder that is no HUD makes way for one of the same name.
        fs::create_dir_all(game.root.join("tf/custom/third")).unwrap();
        fs::write(game.root.join("tf/custom/third/mod.txt"), b"mod").unwrap();
        game.install("third");
        assert!(game.is_unknown());
    }

    #[test]
    fn nothing_was_there_is_not_the_same_as_unknown() {
        let game = Game::new();
        assert!(game.is_unknown());
        game.to_stock();
        assert_eq!(game.replaced(), ReplacedHud::Stock);
        game.install("rayshud");
        assert_eq!(game.replaced(), ReplacedHud::Stock);
    }

    #[test]
    fn a_copy_never_answers_for_another_change_or_profile() {
        let game = Game::new();
        game.install("rayshud");
        game.install("other");
        let replaced = game.replaced();

        // A change that is refused replaces nothing.
        let (profiles, root, id) = (&game.profiles, &game.root, &game.id);
        let refused = return_to_stock_hud_to(profiles, root, id, [tf2_process()]);
        assert!(refused.is_err());
        assert!(game.is_unknown());

        game.install("rayshud");
        game.install("other");
        assert_eq!(game.replaced(), replaced);
        let library = create_profile_record_to(profiles, root, "Second", NONE).unwrap();
        let second = library.profiles.iter().find(|p| p.id != *id).unwrap();
        set_active_profile_to(profiles, root, &second.id, NONE).unwrap();
        assert!(game.is_unknown());
    }

    #[test]
    fn a_hud_the_catalog_brings_back_has_no_copy() {
        let game = Game::new();
        game.offer("rayshud");
        game.install("rayshud");
        game.install("other");
        let id = "rayshud".to_string();
        assert_eq!(game.replaced(), ReplacedHud::Download { id });
        // Its edits are not in the catalog.
        game.install("rayshud");
        fs::write(game.layout("rayshud"), b"mine").unwrap();
        game.install("other");
        game.undo();
        assert_eq!(fs::read(game.layout("rayshud")).unwrap(), b"mine");
    }

    #[test]
    fn option_cfgs_are_kept_without_chosen_options() {
        let game = Game::new();
        game.offer("rayshud");
        let (profiles, root, id) = (&game.profiles, &game.root, &game.id);
        let install = || {
            let hud = record("rayshud", &[]);
            let cfgs = [(CFG.into(), b"cl_hud_color 1\n".to_vec())];
            install_hud_pack_with_cfgs_to(profiles, root, id, &tree(), hud, &cfgs, NONE).unwrap();
        };
        install();
        game.install("other");
        assert!(game.copy().starts_with("library/"));
        game.undo();
        assert_eq!(fs::read(root.join(CFG)).unwrap(), b"cl_hud_color 1\n");

        // The same when the HUD itself has left the profile already.
        let folder = root.join("tf/custom/rayshud");
        fs::remove_dir_all(folder).unwrap();
        let options = crate::absorb::AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(&[]),
        };
        let choice = crate::absorb::PackChoice::Update;
        crate::absorb::absorb_packs_to(profiles, root, choice, NONE, options).unwrap();
        let manifest = load_manifest(profiles, id).unwrap();
        assert!(manifest_hud_packs(&manifest).is_empty() && !saved_cfgs(&manifest).is_empty());
        let copies = profiles.join(id).join("hud-backups");
        fs::remove_dir_all(&copies).unwrap();
        game.install("other");
        assert!(game.is_unknown());
        let kept = fs::read_dir(&copies).unwrap().next().unwrap().unwrap();
        let kept = fs::read(kept.path().join("files").join(CFG)).unwrap();
        assert_eq!(kept, b"cl_hud_color 1\n");
    }

    #[test]
    fn a_copy_is_found_where_tidying_up_moved_it() {
        let game = Game::new();
        game.install_with_options("rayshud");
        fs::write(game.layout("rayshud"), b"mine").unwrap();
        game.install("other");
        let replaced = game.replaced();
        let copy = game.copy();
        let (profiles, root) = (&game.profiles, &game.root);
        let ReplacedHud::Copy { revision, .. } = &replaced else {
            unreachable!()
        };
        let moved = move_live_hud_backup_to_data(profiles, root, &copy, revision, &[]).unwrap();
        assert_eq!(game.put_back(&replaced).unwrap().options["color"], "red");
        assert_eq!(fs::read(game.layout("rayshud")).unwrap(), b"mine");

        // Neither a changed copy nor the saved original stands in for it.
        let moved = game
            .dir
            .join("data/hud-backups")
            .join(&moved["data/".len()..]);
        fs::write(moved.join(LAYOUT), b"changed").unwrap();
        let changed = game.put_back(&replaced).unwrap_err();
        assert!(
            changed.message().contains("This copy changed"),
            "{changed:?}"
        );
        fs::remove_dir_all(moved).unwrap();
        let gone = game.put_back(&replaced);
        assert_eq!(gone, Err(ProfileError::HudCopyGone));
        assert_eq!(fs::read(game.layout("rayshud")).unwrap(), b"mine");
    }
}
