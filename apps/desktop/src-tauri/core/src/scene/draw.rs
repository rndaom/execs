//! Reads for the scene while a save may be replacing the same files. What
//! was drawn before still answers then, by the files as they were before the
//! save. Anything new must come from files that did not change while it was
//! made; it is tried again quietly, and fails only once no save is running.

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use super::cache::Cache;
use super::files::GameFiles;
use super::looks::{Look, Rested, Setup};
use super::BUILDER_VERSION;
use crate::profile::{load_library_from, load_manifest, load_manifest_raw, ProfileManifest};

/// Each build reads and packs tens of megabytes; more at once only slows all.
const MAX_BUILDS: usize = 3;
/// How often files may change without a save before what was made has to do.
const MAX_CHANGES: usize = 3;
const FIRST_PAUSE: Duration = Duration::from_millis(50);
const LAST_PAUSE: Duration = Duration::from_millis(400);

static BUILDS: Mutex<usize> = Mutex::new(0);
static BUILT: Condvar = Condvar::new();

/// One of the few builds that may run at once, for as long as it is held.
pub(crate) struct Turn;

impl Turn {
    pub(crate) fn wait() -> Self {
        let builds = BUILDS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut builds = BUILT
            .wait_while(builds, |builds| *builds >= MAX_BUILDS)
            .unwrap_or_else(PoisonError::into_inner);
        *builds += 1;
        Self
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        *BUILDS.lock().unwrap_or_else(PoisonError::into_inner) -= 1;
        BUILT.notify_one();
    }
}

/// The profile's files as they last were with no save running.
#[derive(Default)]
pub struct Memory(Mutex<Option<Arc<Rested>>>);

impl Memory {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    fn get(&self) -> Option<Arc<Rested>> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn set(&self, rested: Rested) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(rested));
    }
}

pub struct Source<'a> {
    pub tf2_root: &'a Path,
    pub profiles_dir: &'a Path,
    pub memory: &'a Memory,
}

pub(crate) enum Attempt<T> {
    Done(Result<T, String>),
    /// The files changed meanwhile, so this may be half of each.
    Changed(Result<T, String>),
}

const BUSY: &str = "The profile is being saved.";

impl Source<'_> {
    fn active(&self, saving: bool) -> Result<Option<String>, String> {
        let library = load_library_from(self.profiles_dir, Some(self.tf2_root));
        let library = library.map_err(|err| err.message())?;
        if saving && library.pending_switch_profile_id.is_some() {
            return Err(BUSY.to_string());
        }
        Ok(library.active_profile_id)
    }

    /// The active profile, refused while its files are being replaced.
    fn manifest(&self, saving: bool) -> Result<Option<ProfileManifest>, String> {
        let id = self.active(saving)?;
        id.map(|id| load_manifest(self.profiles_dir, &id).map_err(|err| err.message()))
            .transpose()
    }

    fn setup<'a>(&'a self, manifest: Option<&'a ProfileManifest>) -> Setup<'a> {
        Setup {
            tf2_root: self.tf2_root,
            profiles_dir: self.profiles_dir,
            manifest,
        }
    }

    /// What `work` makes of the profile. `saving` is whether a save may be
    /// running.
    pub fn read<T>(
        &self,
        saving: impl Fn() -> bool,
        work: impl Fn(&Setup<'_>) -> T,
    ) -> Result<T, String> {
        until_done(&saving, |busy| {
            let manifest = match self.manifest(busy) {
                Ok(manifest) => manifest,
                Err(err) => return Attempt::Changed(Err(err)),
            };
            let setup = self.setup(manifest.as_ref());
            let rested = (!busy).then(|| setup.rested());
            let done = Ok(work(&setup));
            if self.manifest(busy || saving()).as_ref() != Ok(&manifest) {
                return Attempt::Changed(done);
            }
            if let Some(rested) = rested.filter(|_| !saving()) {
                self.memory.set(rested);
            }
            Attempt::Done(done)
        })
    }

    /// The picture `name` stands for, from the disk when none of the files
    /// that shape it have changed.
    pub fn draw(
        &self,
        cache: &Cache,
        look: &Look,
        name: &str,
        saving: impl Fn() -> bool,
        build: impl Fn(&GameFiles, &Path) -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        let name = format!("{BUILDER_VERSION} {:x} {name}", self.setup(None).game());
        let build = |files: &GameFiles| {
            let _turn = Turn::wait();
            build(files, self.tf2_root)
        };
        // Files that are gone stay gone until the save is over.
        let tried: Mutex<Option<Arc<Rested>>> = Mutex::new(None);
        until_done(&saving, |busy| {
            if let Some(rested) = self.memory.get().filter(|_| busy) {
                let mut tried = tried.lock().unwrap_or_else(PoisonError::into_inner);
                let first = !tried.as_ref().is_some_and(|t| Arc::ptr_eq(t, &rested));
                if let Some(files) = self.rested_files(&rested, look) {
                    if let Some(bytes) = cache.kept(&name, &files) {
                        return Attempt::Done(Ok(bytes));
                    }
                    if first {
                        if let Ok(bytes) = cache.get_or(&name, &files, build) {
                            return Attempt::Done(Ok(bytes));
                        }
                    }
                }
                *tried = Some(rested);
            }
            let manifest = match self.manifest(busy) {
                Ok(manifest) => manifest,
                Err(err) => return Attempt::Changed(Err(err)),
            };
            let setup = self.setup(manifest.as_ref());
            let before = setup.stamp(look);
            let drawn = setup
                .files(look)
                .and_then(|files| cache.get_or(&name, &files, build));
            // The page may have asked for the state while something was saved.
            let missed = !busy && !self.memory.get().is_some_and(|known| known.is_of(&setup));
            let rested = missed.then(|| setup.rested());
            let same = setup.stamp(look) == before;
            if same && self.manifest(busy || saving()).as_ref() == Ok(&manifest) {
                if let Some(rested) = rested.filter(|_| !saving()) {
                    self.memory.set(rested);
                }
                Attempt::Done(drawn)
            } else {
                Attempt::Changed(drawn)
            }
        })
    }

    fn rested_files(&self, rested: &Rested, look: &Look) -> Option<GameFiles> {
        // Replaced as a whole at the end of a save, so it is never half new.
        let now = match self.active(false).ok()? {
            Some(id) => Some(load_manifest_raw(self.profiles_dir, &id).ok()?),
            None => None,
        };
        rested.files(&self.setup(now.as_ref()), look)
    }
}

pub(crate) fn until_done<T>(
    saving: &impl Fn() -> bool,
    attempt: impl Fn(bool) -> Attempt<T>,
) -> Result<T, String> {
    let mut changes = 0;
    let mut pause = FIRST_PAUSE;
    loop {
        let busy = saving();
        let (result, changed) = match attempt(busy) {
            Attempt::Done(Ok(done)) => return Ok(done),
            Attempt::Done(result) => (result, false),
            Attempt::Changed(result) => (result, true),
        };
        if busy || saving() {
            std::thread::sleep(pause);
            pause = (pause * 2).min(LAST_PAUSE);
            continue;
        }
        changes += 1;
        if !changed || changes >= MAX_CHANGES {
            return result;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    use super::super::cache::tests::pack_of;
    use super::*;
    use crate::mods::{install_mods_to, remove_mod_to, set_mod_enabled_to, ModContent, ModSource};
    use crate::profile::{
        create_profile_record_to, set_active_profile_to, with_profile_process_sampler,
    };

    const PARTS: usize = 24;

    fn unlocked() -> Vec<String> {
        Vec::new()
    }

    /// Each file the picture asks for by its first letter, or a dash.
    fn picture(files: &GameFiles, mod_name: &str) -> Result<Vec<u8>, String> {
        let part = |n| files.read(&format!("materials/{mod_name}/{n}.vmt"));
        let letter = |n| part(n).map_or(b'-', |bytes| bytes[0]);
        let letters: Vec<u8> = (0..PARTS).map(letter).collect();
        Ok(pack_of(&letters))
    }

    fn all(letter: u8) -> Result<Vec<u8>, String> {
        Ok(pack_of(&[letter; PARTS]))
    }

    fn look(on: &[&str]) -> Look {
        let on = on.iter().map(|id| id.to_string()).collect();
        Look::With { on, off: vec![] }
    }

    struct Game {
        dir: tempfile::TempDir,
        id: String,
        memory: Memory,
        cache: Cache,
        saving: AtomicBool,
    }

    impl Game {
        /// A profile with two mods that are turned off, both drawn once.
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let (tf2, profiles) = (dir.path().join("tf2"), dir.path().join("profiles"));
            std::fs::create_dir_all(tf2.join("tf/custom")).unwrap();
            std::fs::create_dir_all(tf2.join("tf/cfg")).unwrap();
            std::fs::write(tf2.join("tf/steam.inf"), "appID=440\n").unwrap();
            let library = create_profile_record_to(&profiles, &tf2, "Main", unlocked()).unwrap();
            let id = library.profiles[0].id.clone();
            set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
            let game = Self {
                cache: Cache::new(dir.path().join("scene-cache")),
                dir,
                id,
                memory: Memory::new(),
                saving: AtomicBool::new(false),
            };
            game.install("lucy", b'L');
            game.install("bat", b'B');
            with_profile_process_sampler(Vec::new, || {
                game.switch("lucy", false);
                game.switch("bat", false);
            });
            game.rest();
            for name in ["lucy", "bat"] {
                assert_eq!(game.draw(&Look::Profile, name), all(b'-'));
            }
            assert_eq!(game.draw(&look(&["lucy"]), "lucy"), all(b'L'));
            assert_eq!(game.draw(&look(&["bat"]), "bat"), all(b'B'));
            game
        }

        fn tf2(&self) -> std::path::PathBuf {
            self.dir.path().join("tf2")
        }

        fn profiles(&self) -> std::path::PathBuf {
            self.dir.path().join("profiles")
        }

        fn install(&self, name: &str, letter: u8) {
            let file = |n| (format!("materials/{name}/{n}.vmt"), vec![letter; 32 * 1024]);
            let packs = vec![(
                name.to_string(),
                ModContent::Tree((0..PARTS).map(file).collect()),
            )];
            let (profiles, tf2) = (self.profiles(), self.tf2());
            let source = ModSource::Local;
            // Looking for a running game takes longer than all the rest.
            with_profile_process_sampler(Vec::new, || {
                install_mods_to(&profiles, &tf2, &self.id, packs, source, unlocked()).unwrap()
            });
        }

        fn switch(&self, name: &str, on: bool) {
            let (profiles, tf2) = (self.profiles(), self.tf2());
            set_mod_enabled_to(&profiles, &tf2, &self.id, name, on, unlocked()).unwrap();
        }

        fn with_source<T>(&self, work: impl FnOnce(&Source<'_>) -> T) -> T {
            work(&Source {
                tf2_root: &self.tf2(),
                profiles_dir: &self.profiles(),
                memory: &self.memory,
            })
        }

        fn is_saving(&self) -> bool {
            self.saving.load(Ordering::SeqCst)
        }

        fn rest(&self) {
            self.with_source(|source| source.read(|| self.is_saving(), |_| ()))
                .unwrap();
        }

        fn draw(&self, look: &Look, name: &str) -> Result<Vec<u8>, String> {
            self.draw_as(look, name, |files| picture(files, name))
        }

        fn draw_as(
            &self,
            look: &Look,
            name: &str,
            build: impl Fn(&GameFiles) -> Result<Vec<u8>, String>,
        ) -> Result<Vec<u8>, String> {
            self.with_source(|source| {
                source.draw(
                    &self.cache,
                    look,
                    name,
                    || self.is_saving(),
                    |files, _| build(files),
                )
            })
        }

        /// Turns mods on one right after the other, each taking seconds.
        fn slowly_turn_on(&self, names: &[&str]) {
            let pause = || {
                std::thread::sleep(Duration::from_millis(10));
                Vec::new()
            };
            with_profile_process_sampler(pause, || {
                names.iter().for_each(|name| self.switch(name, true));
            });
            self.saving.store(false, Ordering::SeqCst);
        }

        /// Waits until some of a mod's files are in the game and some are not.
        fn until_half_copied(&self, name: &str) {
            let live = self
                .tf2()
                .join(format!("tf/custom/{name}/materials/{name}"));
            let until = Instant::now() + Duration::from_secs(60);
            while std::fs::read_dir(&live).map_or(0, Iterator::count) < PARTS / 8 {
                assert!(Instant::now() < until);
                std::thread::sleep(Duration::from_millis(2));
            }
        }

        fn at_once(&self, look: &Look, name: &str) -> Result<Vec<u8>, String> {
            let again = |_: &GameFiles| Err("drawn again".to_string());
            let drawn = self.draw_as(look, name, again);
            assert!(self.is_saving(), "{name} waited for the save");
            drawn
        }
    }

    #[test]
    fn quick_switches_draw_whole_pictures_while_a_large_mod_is_saved() {
        let game = Game::new();
        let both = look(&["lucy", "bat"]);
        game.saving.store(true, Ordering::SeqCst);
        std::thread::scope(|threads| {
            threads.spawn(|| game.slowly_turn_on(&["lucy", "bat"]));
            game.until_half_copied("lucy");
            // Pointed at before, so both show although neither is saved yet.
            assert_eq!(game.at_once(&both, "lucy"), all(b'L'));
            assert_eq!(game.at_once(&both, "bat"), all(b'B'));
            assert_eq!(game.at_once(&Look::Profile, "lucy"), all(b'-'));
            // None of these files are moved, so a first picture is no wait.
            assert_eq!(game.draw(&look(&["bat"]), "other"), all(b'-'));
            assert!(game.is_saving());
            // One that needs the files on the move waits for them.
            let new = threads.spawn(|| game.draw_as(&both, "new", |files| picture(files, "lucy")));
            let state = threads.spawn(|| game.rest());

            game.until_half_copied("bat");
            assert_eq!(game.at_once(&Look::Profile, "lucy"), all(b'L'));
            assert_eq!(game.at_once(&Look::Profile, "bat"), all(b'-'));
            assert_eq!(new.join().unwrap(), all(b'L'));
            state.join().unwrap();
        });
        game.rest();
        assert_eq!(game.draw(&Look::Profile, "lucy"), all(b'L'));
        assert_eq!(game.draw(&Look::Profile, "bat"), all(b'B'));
    }

    #[test]
    fn a_changed_mod_never_shows_its_old_picture() {
        // By hand, and as an update that keeps every name and size.
        let by_hand = |game: &Game| {
            let live = game.tf2().join("tf/custom/bat/materials/bat");
            for n in 0..PARTS {
                std::fs::write(live.join(format!("{n}.vmt")), vec![b'E'; 32 * 1024]).unwrap();
            }
        };
        let update = |game: &Game| {
            let (profiles, tf2) = (game.profiles(), game.tf2());
            with_profile_process_sampler(Vec::new, || {
                remove_mod_to(&profiles, &tf2, &game.id, "bat", unlocked()).unwrap()
            });
            game.install("bat", b'E');
        };
        for change in [&by_hand as &dyn Fn(&Game), &update] {
            let game = Game::new();
            with_profile_process_sampler(Vec::new, || game.switch("bat", true));
            game.rest();
            assert_eq!(game.draw(&Look::Profile, "bat"), all(b'B'));
            change(&game);
            game.saving.store(true, Ordering::SeqCst);
            std::thread::scope(|threads| {
                threads.spawn(|| game.slowly_turn_on(&["lucy"]));
                game.until_half_copied("lucy");
                assert_eq!(game.draw(&look(&["lucy"]), "bat"), all(b'E'));
            });
            assert_eq!(game.draw(&Look::Profile, "bat"), all(b'E'));
        }
    }

    #[test]
    fn an_error_shows_once_no_save_is_running() {
        let game = Game::new();
        let broken = || {
            game.draw_as(&Look::Profile, "broken", |_| {
                Err("The model is damaged.".into())
            })
        };
        assert_eq!(broken(), Err("The model is damaged.".into()));
        assert_eq!(
            game.draw(&look(&["gone"]), "gone"),
            Err("This mod is not installed.".into())
        );
        // Undo turns a mod off and removes it: one that is gone is off too.
        let off = Look::With {
            on: vec![],
            off: vec!["gone".into()],
        };
        assert_eq!(game.draw(&off, "lucy"), all(b'-'));

        game.saving.store(true, Ordering::SeqCst);
        std::thread::scope(|threads| {
            threads.spawn(|| {
                std::thread::sleep(Duration::from_millis(300));
                game.saving.store(false, Ordering::SeqCst);
            });
            assert_eq!(broken(), Err("The model is damaged.".into()));
            assert!(!game.is_saving());
        });

        // Left by a save that was cut off: it has to be recovered first.
        let journal = game
            .profiles()
            .join(&game.id)
            .join(".mutation-journal.json");
        std::fs::write(journal, "{}").unwrap();
        let err = game.draw(&Look::Profile, "lucy").unwrap_err();
        assert!(err.contains("must be recovered"), "{err}");
    }
}
