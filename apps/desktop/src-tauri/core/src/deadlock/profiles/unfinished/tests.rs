//! Stops a change after each of its writes and starts again.

use std::time::SystemTime;

use super::super::live_settings::tests::{competitive, Fixture, MACHINE};
use super::*;
use crate::power_cut::killed_at;
use crate::vpk::write_vpk_v2;

const NONE: [&str; 0] = [];

type Files = BTreeMap<PathBuf, (Vec<u8>, SystemTime)>;

fn files_in(dir: &Path) -> Files {
    let mut files = Files::new();
    let mut dirs = vec![dir.to_path_buf()];
    while let Some(next) = dirs.pop() {
        for entry in fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
                continue;
            }
            let time = fs::metadata(&path).unwrap().modified().unwrap();
            let name = path.strip_prefix(dir).unwrap().to_path_buf();
            files.insert(name, (fs::read(&path).unwrap(), time));
        }
    }
    files
}

struct Setup {
    fx: Fixture,
    second: String,
}

/// What a profile holds, without the times and the names given by chance.
type Saved = (serde_json::Value, BTreeMap<PathBuf, Vec<u8>>);

impl Setup {
    /// Two profiles that differ in everything, "Main" in use.
    fn new() -> Self {
        let fx = Fixture::new();
        fs::create_dir_all(fx.root.join("game/citadel/addons")).unwrap();
        let main = fx.main.clone();
        let second = fx.create("Second");
        let setup = Self { fx, second };
        setup.fill(&main, "main", 144);
        setup.fx.switch(&setup.second);
        setup.fill(&setup.second, "second", 165);
        setup.fx.switch(&main);
        setup
    }

    fn fill(&self, id: &str, name: &str, fps: u16) {
        let (data_dir, root, steam) = (&self.fx.data_dir, &self.fx.root, &self.fx.steam);
        for title in [name, "both"] {
            let source = DeadlockModSource::External;
            let file = format!("{title}.vpk");
            let bytes = mod_file(title);
            install_deadlock_mod_bytes_in(data_dir, root, id, &file, &bytes, source, NONE).unwrap();
        }
        let mut perf = competitive();
        perf.overrides.fps_max = Some(fps);
        perf.overrides.aspect_ratio = Some(if fps == 144 { 2.1 } else { 2.3 });
        set_deadlock_perf_config_in(data_dir, root, id, perf, steam, NONE).unwrap();
        let cfg = format!("{name}.cfg");
        save_deadlock_cfg_file_in(data_dir, root, id, &cfg, "fps_max 1\n", NONE).unwrap();
        self.edit_gameinfo(&format!("mine_{name}"));
        self.fx.switch(id);
    }

    fn edit_gameinfo(&self, key: &str) {
        let path = live_gameinfo_path(&self.fx.root);
        let text = fs::read_to_string(&path).unwrap();
        let line = "// >>> execs-convars";
        assert!(text.contains(line), "{text}");
        let edited = text.replacen(line, &format!("\"{key}\" \"1\"\n\t\t{line}"), 1);
        fs::write(path, edited).unwrap();
    }

    /// What the player does before the change: nothing of it is saved yet.
    fn edit_by_hand(&self) {
        let citadel = self.fx.root.join("game/citadel");
        self.fx.set(MACHINE, "fps_max", "240");
        self.edit_gameinfo("mine_too");
        fs::write(citadel.join("cfg/main.cfg"), "fps_max 2\n").unwrap();
        fs::write(citadel.join("addons/pak03_dir.vpk"), mod_file("by hand")).unwrap();
    }

    fn all(&self) -> Files {
        files_in(self.fx.root.parent().unwrap())
    }

    fn put(&self, files: &Files) {
        let base = self.fx.root.parent().unwrap();
        for entry in fs::read_dir(base).unwrap() {
            fs::remove_dir_all(entry.unwrap().path()).unwrap();
        }
        for (name, (bytes, time)) in files {
            let path = base.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            let file = fs::File::options().write(true).open(path).unwrap();
            file.set_modified(*time).unwrap();
        }
        let addons = self.fx.root.join("game/citadel/addons");
        fs::create_dir_all(addons).unwrap();
    }

    /// The files of the game and of Steam.
    fn live(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        let files = self.all().into_iter();
        files
            .filter(|(path, _)| !path.starts_with("data"))
            .map(|(path, (bytes, _))| (path, bytes))
            .collect()
    }

    fn saved(&self, id: &str) -> Saved {
        let manifest = load_manifest(&self.fx.data_dir, id).unwrap();
        let mut manifest = serde_json::to_value(manifest).unwrap();
        for entry in manifest["mods"].as_array_mut().unwrap() {
            let entry = entry.as_object_mut().unwrap();
            entry.remove("id");
            entry.remove("installedAt");
        }
        let mut files: BTreeMap<_, _> = files_in(&profile_dir(&self.fx.data_dir, id).unwrap())
            .into_iter()
            .map(|(path, (bytes, _))| (path, bytes))
            .collect();
        files.remove(Path::new("manifest.json"));
        // The next write of the same file replaces it.
        files.retain(|path, _| !path.to_string_lossy().ends_with(PART_SUFFIX));
        (manifest, files)
    }

    fn active(&self) -> String {
        let index = load_index(&self.fx.data_dir).unwrap();
        index.active_profile_id.unwrap()
    }

    fn try_switch(&self, id: &str) -> Result<DeadlockLibrary, ProfileError> {
        let (data_dir, root, steam) = (&self.fx.data_dir, &self.fx.root, &self.fx.steam);
        switch_deadlock_profile_with_steam_in(data_dir, root, id, steam, NONE)
    }

    fn finish(&self) -> Result<bool, ProfileError> {
        let (data_dir, root, steam) = (&self.fx.data_dir, &self.fx.root, &self.fx.steam);
        finish_deadlock_change_in(data_dir, root, steam, NONE)
    }

    /// What the app does when it starts. Returns whether there was a change to finish.
    fn start(&self) -> bool {
        let finished = self.finish().unwrap();
        assert_eq!(self.unfinished(), None);
        let (data_dir, root, steam) = (&self.fx.data_dir, &self.fx.root, &self.fx.steam);
        take_in_deadlock_edits_in(data_dir, root, &self.active(), steam, NONE).unwrap();
        finished
    }

    fn unfinished(&self) -> Option<String> {
        unfinished_change(&self.fx.data_dir, &self.fx.root)
    }

    /// Cuts the switch to "Second" off after its first writes to the game.
    fn cut_off_switch(&self) {
        let addons = self.fx.root.join("game/citadel/addons");
        let mods = || files_in(&addons).into_values().map(|(bytes, _)| bytes);
        let before: Vec<_> = mods().collect();
        let start = self.all();
        for at in 1.. {
            self.put(&start);
            let switched = killed_at(at, || self.try_switch(&self.second).unwrap());
            assert!(switched.is_none());
            if self.unfinished().is_some() && mods().ne(before.iter().cloned()) {
                break;
            }
        }
    }
}

fn mod_file(title: &str) -> Vec<u8> {
    let asset = (format!("models/{title}.vmdl_c"), title.as_bytes().to_vec());
    write_vpk_v2(&BTreeMap::from([asset]))
}

fn differences<K: Ord + std::fmt::Debug, V: PartialEq>(
    a: &BTreeMap<K, V>,
    b: &BTreeMap<K, V>,
) -> Vec<String> {
    let names: BTreeSet<&K> = a.keys().chain(b.keys()).collect();
    names
        .into_iter()
        .filter(|name| a.get(name) != b.get(name))
        .map(|name| format!("{name:?}"))
        .collect()
}

#[test]
fn a_switch_cut_off_anywhere_leaves_one_whole_profile() {
    let setup = Setup::new();
    let (main, second) = (&setup.fx.main, &setup.second);
    let second_saved = setup.saved(second);
    setup.edit_by_hand();
    let before = setup.all();
    setup.try_switch(second).unwrap();
    let second_live = setup.live();
    let main_saved = setup.saved(main);
    assert_eq!(setup.saved(second), second_saved);
    setup.try_switch(main).unwrap();
    let main_live = setup.live();

    let mut wrong = Vec::new();
    let mut finished = 0;
    for at in 1.. {
        setup.put(&before);
        if killed_at(at, || setup.try_switch(second).unwrap()).is_some() {
            break;
        }
        if setup.start() {
            finished += 1;
            assert_eq!(setup.active(), *second, "{at}");
            let off = differences(&setup.live(), &second_live);
            if !off.is_empty() {
                wrong.push(format!("{at}: not finished: {off:?}"));
            }
        }
        setup.try_switch(second).unwrap();
        for (name, id, saved) in [
            ("Main", main, &main_saved),
            ("Second", second, &second_saved),
        ] {
            let now = setup.saved(id);
            if now != *saved {
                let off = differences(&now.1, &saved.1);
                wrong.push(format!(
                    "{at}: {name} has something else saved: {off:?}\n{}\n{}",
                    now.0, saved.0
                ));
            }
        }
        let off = differences(&setup.live(), &second_live);
        if !off.is_empty() {
            wrong.push(format!("{at}: Second is not whole: {off:?}"));
        }
        setup.try_switch(main).unwrap();
        let off = differences(&setup.live(), &main_live);
        if !off.is_empty() {
            wrong.push(format!("{at}: Main is not whole: {off:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}\n{}", wrong.len(), wrong.join("\n"));
    assert!(finished > 20, "{finished}");
}

#[test]
fn finishing_can_be_cut_off_too() {
    let setup = Setup::new();
    let second = &setup.second;
    let before = setup.all();
    setup.try_switch(second).unwrap();
    let second_live = setup.live();
    setup.put(&before);
    setup.cut_off_switch();
    let half = setup.all();
    for at in 1.. {
        setup.put(&half);
        if killed_at(at, || setup.finish().unwrap()).is_some() {
            break;
        }
        setup.start();
        assert_eq!(setup.active(), *second, "{at}");
        assert_eq!(differences(&setup.live(), &second_live), [""; 0], "{at}");
    }
}

#[test]
fn a_change_within_a_profile_is_there_or_not() {
    let setup = Setup::new();
    let fx = &setup.fx;
    let (data_dir, root) = (&fx.data_dir, &fx.root);
    let before = setup.all();
    let old = setup.saved(&fx.main);
    let mut perf = fx.detail(&fx.main).performance;
    perf.overrides.fps_max = Some(90);
    perf.overrides.aspect_ratio = Some(2.4);
    let settings = || drop(fx.perf(&perf));
    let bytes = mod_file("new");
    let install = || {
        let source = DeadlockModSource::External;
        install_deadlock_mod_bytes_in(data_dir, root, &fx.main, "new.vpk", &bytes, source, NONE)
            .map(drop)
            .unwrap()
    };
    let changes: [&dyn Fn(); 2] = [&settings, &install];
    for change in changes {
        setup.put(&before);
        change();
        let new = setup.saved(&fx.main);
        assert_ne!(new, old);
        let mut seen = [0, 0];
        for at in 1.. {
            setup.put(&before);
            if killed_at(at, change).is_some() {
                break;
            }
            setup.start();
            let now = setup.saved(&fx.main);
            assert!(
                now == new || now == old,
                "{at}: {:?}\n{}\n{}",
                differences(&now.1, &old.1),
                now.0,
                old.0
            );
            seen[usize::from(now == new)] += 1;
            let live = setup.live();
            fx.switch(&fx.main);
            assert_eq!(differences(&setup.live(), &live), [""; 0], "{at}");
        }
        assert!(seen[0] > 0 && seen[1] > 0, "{seen:?}");
    }
}

#[test]
fn a_new_profile_that_is_cut_off_is_finished() {
    let setup = Setup::new();
    let (data_dir, root) = (&setup.fx.data_dir, &setup.fx.root);
    let create = || create_deadlock_profile_in(data_dir, root, "Third", true, NONE).unwrap();
    let before = setup.all();
    let mut finished = 0;
    for at in 1.. {
        setup.put(&before);
        if killed_at(at, create).is_some() {
            break;
        }
        if setup.start() {
            finished += 1;
            let index = load_index(data_dir).unwrap();
            assert_eq!(index.profiles.len(), 3, "{at}");
            assert_eq!(index.profiles[2].id, setup.active(), "{at}");
            let mods = files_in(&root.join("game/citadel/addons"));
            assert_eq!(mods.len(), 0, "{at}");
        }
    }
    assert!(finished > 5, "{finished}");
}

#[test]
fn it_waits_for_deadlock_and_goes_back_when_it_cannot_go_on() {
    let setup = Setup::new();
    let fx = &setup.fx;
    let main_live = setup.live();
    setup.cut_off_switch();
    assert_eq!(
        fx.detail(&fx.main).gameinfo.unfinished.as_deref(),
        Some("Second")
    );
    let half = setup.live();
    let (data_dir, root, steam) = (&fx.data_dir, &fx.root, &fx.steam);
    let running = ["deadlock.exe"];
    assert!(finish_deadlock_change_in(data_dir, root, steam, running).is_err());
    assert_eq!(setup.live(), half);

    let blobs = deadlock_blobs_dir(data_dir);
    let sha = crate::hash::sha256_hex(&mod_file("second"));
    fs::remove_file(blobs.join(format!("{sha}.vpk"))).unwrap();
    assert!(setup.finish().unwrap());
    assert_eq!(setup.active(), fx.main);
    assert_eq!(differences(&setup.live(), &main_live), [""; 0]);
    assert_eq!(fx.detail(&fx.main).gameinfo.unfinished, None);
}

#[test]
fn what_the_player_does_after_the_cut_is_kept() {
    let setup = Setup::new();
    let fx = &setup.fx;
    setup.cut_off_switch();
    setup.edit_gameinfo("mine_late");
    let addons = fx.root.join("game/citadel/addons");
    fs::write(addons.join("pak07_dir.vpk"), mod_file("late")).unwrap();
    setup.start();
    let names = |id: &str| {
        let mods = load_manifest(&fx.data_dir, id).unwrap().mods.into_iter();
        mods.map(|m| (m.original_name, m.enabled))
            .collect::<Vec<_>>()
    };
    let on = |name: &str| (format!("{name}.vpk"), true);
    let late = ("pak07_dir.vpk".to_string(), true);
    assert_eq!(names(&fx.main), [on("main"), on("both"), late]);
    assert_eq!(names(&setup.second), [on("second"), on("both")]);
    let changes = fx.detail(&setup.second).gameinfo.changes;
    let keys: Vec<&str> = changes.iter().map(|c| c.key.as_str()).collect();
    assert_eq!(keys, ["mine_late"]);
}

#[test]
fn a_note_that_says_nothing_means_the_profile_in_use() {
    let setup = Setup::new();
    let (data_dir, root) = (&setup.fx.data_dir, &setup.fx.root);
    let main = Some(setup.fx.main.clone());
    fs::write(note_path(data_dir), "{").unwrap();
    assert_eq!(setup.unfinished(), main);
    assert!(setup.start());
    note_change(data_dir, root, "gone").unwrap();
    assert_eq!(setup.unfinished(), main);
    assert!(setup.start());
    fs::write(older_mark(data_dir), "").unwrap();
    assert_eq!(setup.unfinished(), main);
    assert!(setup.start());
    assert!(!older_mark(data_dir).exists());
    assert!(!note_path(data_dir).exists());
}

#[test]
fn another_deadlock_folder_keeps_its_note() {
    let setup = Setup::new();
    let (data_dir, second) = (&setup.fx.data_dir, &setup.second);
    let other = setup.fx.root.parent().unwrap().join("Other");
    fs::create_dir(&other).unwrap();
    note_change(data_dir, &other, second).unwrap();
    assert_eq!(setup.unfinished(), None);
    assert!(!setup.start());
    setup.try_switch(second).unwrap();
    assert_eq!(unfinished_change(data_dir, &other).as_ref(), Some(second));
    fs::remove_dir(&other).unwrap();
    setup.try_switch(second).unwrap();
    assert!(!note_path(data_dir).exists());
}
