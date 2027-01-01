//! What the scene shows for a profile: its heroes and mods, and the files a
//! picture is drawn from. Mods are read from the profile's own copies, which
//! never change once stored; only the list that names them does.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use super::heroes::{self, Hero};
use super::places::PLACES;
use super::touches::{self, Share, Touch};
use super::{categories, files, BUILDER_VERSION};
use crate::deadlock::citadel_dir;
use crate::deadlock::profiles::{
    active_mods, blob_path, live_addon_paths, load_blob_entry_paths, DeadlockModRecord,
    DeadlockModSource,
};
use crate::scene::cache::Cache;
use crate::scene::draw::{until_done, Attempt, Turn};
use crate::scene::files::GameFiles;
use crate::scene::looks::NOT_INSTALLED;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Look {
    /// What the game loads the next time it starts.
    Profile,
    /// The game as Valve ships it.
    Stock,
    /// The game with one installed mod, turned on or not.
    Mod { id: String },
    /// The profile with some mods turned on, above all others in this order,
    /// and some turned off.
    With { on: Vec<String>, off: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HeroState {
    pub id: String,
    pub name: String,
    pub category: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModState {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub touches: Vec<Touch>,
    pub shares: Vec<Share>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct State {
    /// False when the game's files cannot be read.
    pub available: bool,
    pub heroes: Vec<HeroState>,
    /// The player's mods, the one the game asks first at the start. Packs this
    /// app makes from its own settings are left out.
    pub mods: Vec<ModState>,
    pub places: Vec<PlaceState>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlaceState {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
}

impl State {
    /// Everything but the mods.
    pub fn of_game(heroes: &[Hero]) -> Self {
        Self {
            available: !heroes.is_empty(),
            heroes: heroes
                .iter()
                .map(|hero| HeroState {
                    id: hero.id.clone(),
                    name: hero.name.clone(),
                    category: categories::of_hero(&hero.id),
                })
                .collect(),
            mods: Vec::new(),
            places: PLACES
                .iter()
                .map(|place| PlaceState {
                    id: place.id,
                    name: place.name,
                    kind: place.kind.name(),
                    revision: None,
                })
                .collect(),
        }
    }
}

/// An installed Deadlock and the folder its profiles are stored in.
#[derive(Debug, Clone, Copy)]
pub struct Source<'a> {
    pub root: &'a Path,
    pub data_dir: &'a Path,
}

/// The active profile's mods in slot order, on or off; `None` without a profile.
type Mods = Option<Vec<DeadlockModRecord>>;

fn is_own_pack(source: &DeadlockModSource) -> bool {
    match source {
        DeadlockModSource::HitsoundPack
        | DeadlockModSource::HpBarPack
        | DeadlockModSource::PerfMod { .. } => true,
        DeadlockModSource::External
        | DeadlockModSource::Local { .. }
        | DeadlockModSource::GameBanana { .. } => false,
    }
}

/// The records a look mounts, the first of them wins.
fn chosen<'m>(
    look: &Look,
    mods: &'m [DeadlockModRecord],
) -> Result<Vec<&'m DeadlockModRecord>, String> {
    let find = |id: &String| {
        let found = mods.iter().find(|record| record.id == *id);
        found.ok_or_else(|| NOT_INSTALLED.to_string())
    };
    Ok(match look {
        Look::Stock => Vec::new(),
        Look::Mod { id } => vec![find(id)?],
        Look::Profile => mods.iter().filter(|record| record.enabled).collect(),
        Look::With { on, off } => {
            let mut chosen = on.iter().map(find).collect::<Result<Vec<_>, _>>()?;
            chosen.extend(mods.iter().filter(|record| {
                record.enabled && !on.contains(&record.id) && !off.contains(&record.id)
            }));
            chosen
        }
    })
}

impl Source<'_> {
    fn mods(&self) -> Result<Mods, String> {
        active_mods(self.data_dir).map_err(|err| err.message())
    }

    fn game(&self, map: Option<&str>) -> GameFiles {
        files::game(&citadel_dir(self.root), map)
    }

    fn paths(&self, look: &Look, mods: &Mods) -> Result<Vec<PathBuf>, String> {
        match (mods, look) {
            (Some(mods), _) => {
                let chosen = chosen(look, mods)?.into_iter();
                Ok(chosen
                    .filter_map(|record| blob_path(self.data_dir, &record.blob_sha256))
                    .collect())
            }
            // Without a profile the game's own folder is all there is.
            (None, Look::Profile) => Ok(live_addon_paths(self.root)),
            (None, _) => chosen(look, &[]).map(|_| Vec::new()),
        }
    }

    /// The heroes of the installed game, read again when it was updated.
    pub fn heroes(&self) -> Arc<Vec<Hero>> {
        type Kept = Option<(Vec<u64>, Arc<Vec<Hero>>)>;
        static KEPT: Mutex<Kept> = Mutex::new(None);
        let files = self.game(None);
        let marks = heroes::SOURCES.map(|path| files.mark(path)).to_vec();
        let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, heroes)) = kept.as_ref().filter(|(known, _)| *known == marks) {
            return heroes.clone();
        }
        let heroes = Arc::new(heroes::list(&files));
        *kept = Some((marks, heroes.clone()));
        heroes
    }

    pub fn hero(&self, id: &str) -> Result<Hero, String> {
        let heroes = self.heroes();
        let hero = heroes.iter().find(|hero| hero.id == id);
        hero.cloned()
            .ok_or_else(|| "This hero is not in the game.".to_string())
    }

    pub fn state(&self) -> Result<State, String> {
        let heroes = self.heroes();
        if heroes.is_empty() {
            return Ok(State::default());
        }
        let mods = self.mods()?;
        let enabled = self.paths(&Look::Profile, &mods)?;
        let cache = Cache::new(self.data_dir.join("deadlock/caches/scene"));
        let mut state = State::of_game(&heroes);
        for (entry, place) in state.places.iter_mut().zip(PLACES) {
            let name = format!("deadlock {BUILDER_VERSION} place {}", place.id);
            entry.revision = cache.revision(&name, || {
                files::with_mods(self.game(Some(place.map)), &enabled)
            });
        }
        let mods = mods.unwrap_or_default();
        let own: Vec<&DeadlockModRecord> = mods
            .iter()
            .filter(|record| !is_own_pack(&record.source))
            .collect();
        let paths: Vec<Vec<String>> = own
            .iter()
            .map(|record| {
                // A mod whose file is gone still has to be there to be removed.
                load_blob_entry_paths(self.data_dir, &record.blob_sha256).unwrap_or_default()
            })
            .collect();
        let listed: Vec<(&str, &[String])> = own
            .iter()
            .zip(&paths)
            .map(|(record, paths)| (record.id.as_str(), paths.as_slice()))
            .collect();
        let shares = touches::shares(&listed, &heroes);
        let mods = own.iter().zip(&paths).zip(shares);
        Ok(State {
            mods: mods
                .map(|((record, paths), shares)| ModState {
                    id: record.id.clone(),
                    name: record.name.clone(),
                    enabled: record.enabled,
                    touches: touches::of(paths.iter().map(String::as_str), &heroes),
                    shares,
                })
                .collect(),
            ..state
        })
    }

    /// The hero's head with the profile's mods.
    pub fn portrait(&self, hero: &str) -> Result<Vec<u8>, String> {
        let hero = self.hero(hero)?;
        let paths = self.paths(&Look::Profile, &self.mods()?)?;
        heroes::portrait(&files::with_mods(self.game(None), &paths), &hero)
    }

    /// The picture `name` stands for, from the disk when none of the files
    /// that shape it have changed. A save beside it replaces the profile's
    /// list as a whole, so what is read is always from before or after it.
    pub fn draw(
        &self,
        cache: &Cache,
        look: &Look,
        name: &str,
        map: Option<&str>,
        saving: impl Fn() -> bool,
        build: impl Fn(&GameFiles) -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        let name = format!("deadlock {BUILDER_VERSION} {name}");
        until_done(&saving, |_| {
            let mods = match self.mods() {
                Ok(mods) => mods,
                Err(err) => return Attempt::Changed(Err(err)),
            };
            let drawn = self.paths(look, &mods).and_then(|paths| {
                let files = files::with_mods(self.game(map), &paths);
                cache.get_or(&name, &files, |files| {
                    let _turn = Turn::wait();
                    build(files)
                })
            });
            if self.mods().as_ref() == Ok(&mods) {
                Attempt::Done(drawn)
            } else {
                Attempt::Changed(drawn)
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;

    use super::super::heroes::tests::{png_texture, vdata, GAME_NAMES};
    use super::*;
    use crate::deadlock::profiles::{
        create_deadlock_profile_in, install_deadlock_mod_bytes_in, set_deadlock_mods_in,
        DeadlockModSwitch,
    };
    use crate::vpk::write_vpk_v2;

    const MODEL: &str = "models/heroes_wip/mcginnis/mcginnis.vmdl_c";

    fn pack_of(body: &[u8]) -> Vec<u8> {
        let len = (12 + body.len()) as u32;
        [&b"glTF\x02\0\0\0"[..], &len.to_le_bytes(), body].concat()
    }

    struct Fixture {
        dir: tempfile::TempDir,
        profile: String,
        ids: Vec<String>,
    }

    fn vpk(files: &[(&str, &[u8])]) -> Vec<u8> {
        let files = files.iter();
        let files: BTreeMap<_, _> = files.map(|(p, b)| (p.to_string(), b.to_vec())).collect();
        write_vpk_v2(&files)
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let citadel = dir.path().join("Deadlock/game/citadel");
            fs::create_dir_all(citadel.join("addons")).unwrap();
            fs::create_dir_all(citadel.join("cfg")).unwrap();
            let names = citadel.join(heroes::SOURCES[1]);
            fs::create_dir_all(names.parent().unwrap()).unwrap();
            fs::write(names, GAME_NAMES).unwrap();
            fs::write(
                citadel.join("steam.inf"),
                "appID=1422450\nClientVersion=6895\n",
            )
            .unwrap();
            let info = "\"GameInfo\"\n{\n\tgame\t\"citadel\"\n\tPGIVersion \"A\"\n\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n\t\t\tGame\t\t\t\tcitadel\n\t\t\tGame\t\t\t\tcore\n\t\t}\n\t}\n}\n";
            fs::write(citadel.join("gameinfo.gi"), info).unwrap();
            let picture = "panorama/images/heroes/engineer_sm_psd.vtex_c";
            let game = vpk(&[
                ("scripts/heroes.vdata_c", &vdata()),
                (picture, &png_texture()),
                (MODEL, b"stock"),
            ]);
            fs::write(citadel.join("pak01_dir.vpk"), game).unwrap();

            let mut fixture = Self {
                dir,
                profile: String::new(),
                ids: Vec::new(),
            };
            let (root, data) = (fixture.root(), fixture.data());
            let library =
                create_deadlock_profile_in(&data, &root, "Main", true, Vec::<String>::new());
            fixture.profile = library.unwrap().active_profile_id.unwrap();
            for name in ["one", "two"] {
                let file = vpk(&[(MODEL, name.as_bytes())]);
                let detail = install_deadlock_mod_bytes_in(
                    &data,
                    &root,
                    &fixture.profile,
                    &format!("{name}.vpk"),
                    &file,
                    DeadlockModSource::Local {
                        file_name: format!("{name}.vpk"),
                    },
                    Vec::<String>::new(),
                );
                let mods = detail.unwrap().mods;
                fixture.ids.push(mods.last().unwrap().id.clone());
            }
            fixture
        }

        fn root(&self) -> PathBuf {
            self.dir.path().join("Deadlock")
        }

        fn data(&self) -> PathBuf {
            self.dir.path().join("data")
        }

        fn set(&self, at: usize, enabled: bool) {
            let id = self.ids[at].clone();
            let switch = [DeadlockModSwitch { id, enabled }];
            let names = Vec::<String>::new();
            set_deadlock_mods_in(
                &self.data(),
                &self.root(),
                &self.profile,
                &switch,
                None,
                names,
            )
            .unwrap();
        }

        /// What a picture of McGinnis is made from.
        fn drawn(&self, look: &Look) -> Result<String, String> {
            let (root, data_dir) = (self.root(), self.data());
            let source = Source {
                root: &root,
                data_dir: &data_dir,
            };
            let cache = Cache::new(self.dir.path().join("cache"));
            let pack = source.draw(
                &cache,
                look,
                "hero",
                None,
                || false,
                |files| Ok(pack_of(&files.read(MODEL).unwrap())),
            )?;
            Ok(String::from_utf8(pack[12..].to_vec()).unwrap())
        }
    }

    #[test]
    fn each_look_reads_its_own_mods() {
        let game = Fixture::new();
        let [one, two] = [game.ids[0].clone(), game.ids[1].clone()];
        let drawn = |look: &Look| game.drawn(look).unwrap();
        let with = |on: &[&String], off: &[&String]| Look::With {
            on: on.iter().map(ToString::to_string).collect(),
            off: off.iter().map(ToString::to_string).collect(),
        };
        assert_eq!(drawn(&Look::Profile), "one");
        assert_eq!(drawn(&Look::Stock), "stock");
        assert_eq!(drawn(&Look::Mod { id: two.clone() }), "two");
        assert_eq!(drawn(&with(&[&two], &[])), "two");
        assert_eq!(drawn(&with(&[], &[&one])), "two");
        assert_eq!(drawn(&with(&[], &[&one, &two])), "stock");
        let gone = Look::Mod { id: "gone".into() };
        assert_eq!(game.drawn(&gone), Err(NOT_INSTALLED.into()));

        game.set(0, false);
        assert_eq!(drawn(&Look::Profile), "two");
        assert_eq!(drawn(&Look::Mod { id: one }), "one");
        game.set(1, false);
        assert_eq!(drawn(&Look::Profile), "stock");
    }

    #[test]
    fn the_profile_counts_and_not_the_games_folder() {
        let game = Fixture::new();
        let addons = game.root().join("game/citadel/addons");
        fs::write(addons.join("pak01_dir.vpk"), vpk(&[(MODEL, b"by hand")])).unwrap();
        assert_eq!(game.drawn(&Look::Profile).unwrap(), "one");
    }

    #[test]
    fn places_follow_only_the_files_they_used() {
        let game = Fixture::new();
        let (root, data_dir) = (game.root(), game.data());
        let source = Source {
            root: &root,
            data_dir: &data_dir,
        };
        let cache = Cache::new(data_dir.join("deadlock/caches/scene"));
        let revisions = || {
            source
                .state()
                .unwrap()
                .places
                .into_iter()
                .map(|place| place.revision)
                .collect::<Vec<_>>()
        };
        assert_eq!(revisions(), vec![None; PLACES.len()]);
        for (place, path) in PLACES.iter().zip([heroes::SOURCES[1], MODEL]) {
            source
                .draw(
                    &cache,
                    &Look::Profile,
                    &format!("place {}", place.id),
                    Some(place.map),
                    || false,
                    |files| Ok(pack_of(&files.read(path).unwrap())),
                )
                .unwrap();
        }
        let before = revisions();
        assert!(before[0].is_some() && before[1].is_some());
        game.set(0, false);
        let after = revisions();
        assert_eq!(before[0], after[0]);
        assert_ne!(before[1], after[1]);
    }

    #[test]
    fn lists_heroes_and_the_players_mods() {
        let game = Fixture::new();
        game.set(1, false);
        let (root, data_dir) = (game.root(), game.data());
        let source = Source {
            root: &root,
            data_dir: &data_dir,
        };
        let state = source.state().unwrap();
        assert!(state.available);
        assert_eq!(state.heroes.len(), 4);
        assert_eq!(state.heroes[1].category, Some(36472));
        let on: Vec<bool> = state.mods.iter().map(|own| own.enabled).collect();
        assert_eq!(on, [true, false]);
        for (own, other) in [(0, 1), (1, 0)] {
            let own = &state.mods[own];
            assert_eq!(own.touches[0].hero.as_deref(), Some("hero_forge"));
            assert_eq!(own.shares.len(), 1);
            assert_eq!(own.shares[0].id, game.ids[other]);
        }

        assert!(source
            .portrait("hero_forge")
            .unwrap()
            .starts_with(b"\x89PNG"));
        assert!(source.portrait("hero_wraith").is_err());
        assert!(source.portrait("hero_nobody").is_err());

        fs::remove_file(root.join("game/citadel/pak01_dir.vpk")).unwrap();
        assert_eq!(source.state().unwrap(), State::default());
    }
}
