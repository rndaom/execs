use super::*;
use crate::deadlock::perf::{DeadlockPerfOverrides, DeadlockPerfPreset};
use crate::deadlock::steam_files::testing;

/// A made-up `gameinfo.gi` with the shape of the real one.
fn game_file(pgi: &str, extra: &str) -> String {
    format!(
        "\"GameInfo\"\n{{\n\tgame \"citadel\"\n\tPGIVersion \"{pgi}\"\n\tFileSystem\n\t{{\n\t\tSearchPaths\n\t\t{{\n\t\t\tGame\tcitadel\n\t\t\tGame\tcore\n\t\t}}\n\t}}\n\tSceneSystem\n\t{{\n\t\t\"Shadows\" \"1\"\n\t}}\n\tConVars\n\t{{\n\t\t\"rate\" \"786432\"\n\t\t\"cl_wide\" \"1\"{extra}\n\t}}\n}}\n"
    )
}

struct Fixture {
    tmp: tempfile::TempDir,
    data_dir: PathBuf,
    root: PathBuf,
    steam: Vec<PathBuf>,
}

const NONE: [&str; 0] = [];

impl Fixture {
    /// A game Steam installed, with a profile "Main" in use.
    fn new() -> (Self, String) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("library/steamapps/common/Deadlock");
        fs::create_dir_all(root.join("game/citadel/addons")).unwrap();
        fs::create_dir_all(root.join("game/citadel/cfg")).unwrap();
        let fx = Self {
            data_dir: tmp.path().join("data"),
            steam: vec![tmp.path().join("Steam")],
            root,
            tmp,
        };
        fx.install(1, &game_file("A", ""));
        let id = fx.create("Main");
        (fx, id)
    }

    fn install(&self, version: u64, gameinfo: &str) {
        testing::install(&self.root, &self.steam[0], version, gameinfo);
    }

    fn lose_list(&self, version: u64) {
        fs::remove_file(testing::list_path(&self.steam[0], version)).unwrap();
    }

    fn create(&self, name: &str) -> String {
        let library =
            create_deadlock_profile_in(&self.data_dir, &self.root, name, true, NONE).unwrap();
        library.active_profile_id.unwrap()
    }

    fn switch(&self, id: &str) -> Result<DeadlockLibrary, ProfileError> {
        switch_deadlock_profile_with_steam_in(&self.data_dir, &self.root, id, &self.steam, NONE)
    }

    fn perf(
        &self,
        id: &str,
        config: &DeadlockPerfConfig,
    ) -> Result<DeadlockProfileDetail, ProfileError> {
        let config = config.clone();
        set_deadlock_perf_config_in(&self.data_dir, &self.root, id, config, &self.steam, NONE)
    }

    fn repair(&self, id: &str) -> DeadlockProfileDetail {
        repair_deadlock_gameinfo_in(&self.data_dir, &self.root, id, &self.steam, NONE).unwrap()
    }

    fn take_in(&self, id: &str) -> Option<DeadlockKeptEdits> {
        self.take_in_while(id, &[])
    }

    fn take_in_while(&self, id: &str, running: &[&str]) -> Option<DeadlockKeptEdits> {
        take_in_deadlock_edits_in(&self.data_dir, &self.root, id, &self.steam, running).unwrap()
    }

    /// Every file of execs and when it was written.
    fn saved(&self) -> Vec<(PathBuf, std::time::SystemTime)> {
        let mut files = Vec::new();
        let mut dirs = vec![self.data_dir.clone()];
        while let Some(dir) = dirs.pop() {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let meta = entry.metadata().unwrap();
                if meta.is_dir() {
                    dirs.push(entry.path());
                } else {
                    files.push((entry.path(), meta.modified().unwrap()));
                }
            }
        }
        files.sort();
        files
    }

    fn restore(&self, running: &[&str]) -> Result<bool, ProfileError> {
        restore_deadlock_gameinfo_in(&self.data_dir, &self.root, &self.steam, running)
    }

    fn add_mod(&self, id: &str) {
        let (data_dir, root) = (&self.data_dir, &self.root);
        let asset = ("models/hero.vmdl_c".to_string(), b"A".to_vec());
        let bytes = crate::vpk::write_vpk_v2(&BTreeMap::from([asset]));
        let source = DeadlockModSource::External;
        install_deadlock_mod_bytes_in(data_dir, root, id, "a.vpk", &bytes, source, NONE).unwrap();
    }

    fn reset(&self, id: &str) -> Result<DeadlockProfileDetail, ProfileError> {
        let (data_dir, root) = (&self.data_dir, &self.root);
        reset_deadlock_profile_gameinfo_to_stock_in(data_dir, root, id, &self.steam, NONE)
    }

    fn detail(&self, id: &str) -> DeadlockProfileDetail {
        load_deadlock_profile_detail_with_steam_in(&self.data_dir, &self.root, id, &self.steam)
            .unwrap()
    }

    fn state(&self, id: &str) -> DeadlockGameinfoState {
        self.detail(id).gameinfo.state
    }

    fn save_text(&self, id: &str, text: &str) -> Result<Vec<DeadlockCfgFile>, ProfileError> {
        save_gameinfo_text(&self.data_dir, &self.root, id, text, &self.steam, NONE)
    }

    fn live(&self) -> String {
        fs::read_to_string(live_gameinfo_path(&self.root)).unwrap()
    }

    fn write_live(&self, text: &str) {
        fs::write(live_gameinfo_path(&self.root), text).unwrap();
    }

    fn edit_live(&self, from: &str, to: &str) {
        let live = self.live();
        assert!(live.contains(from), "{live}");
        self.write_live(&live.replacen(from, to, 1));
    }

    /// Changes the value on the line of `key`.
    fn set(&self, key: &str, value: &str) {
        self.write_live(&with_value(&self.live(), key, value));
    }

    fn set_wide(&self, value: &str) {
        self.set("cl_wide", value);
    }

    fn value(&self, key: &str) -> Option<String> {
        convar_values(&self.live()).unwrap().remove(key)
    }

    #[track_caller]
    fn expect(&self, values: &[(&str, &str)]) {
        for (key, value) in values {
            assert_eq!(self.value(key).as_deref(), Some(*value), "{key}");
        }
    }

    fn copies(&self, id: &str) -> Copies {
        Copies::read(&self.data_dir, id).unwrap()
    }
}

fn with_value(text: &str, key: &str, value: &str) -> String {
    let start = format!("\"{key}\"");
    let line = |line: &str| match line.trim_start().strip_prefix(&start) {
        Some(_) => format!("\t\t{start} \"{value}\"\n"),
        None => line.to_string(),
    };
    let changed: String = text.split_inclusive('\n').map(line).collect();
    assert_ne!(changed, text);
    changed
}

fn competitive_plus() -> DeadlockPerfConfig {
    DeadlockPerfConfig {
        preset: DeadlockPerfPreset::CompetitivePlus,
        overrides: DeadlockPerfOverrides {
            aspect_ratio: Some(2.1),
            ..Default::default()
        },
        ..Default::default()
    }
}

fn kept(profile_name: &str, new_profile: bool) -> Option<DeadlockKeptEdits> {
    Some(DeadlockKeptEdits {
        files: vec![GAMEINFO.to_string()],
        profile_name: profile_name.to_string(),
        new_profile,
    })
}

#[test]
fn an_edit_with_competitive_plus_on_is_kept_and_the_settings_take_its_values() {
    let (fx, main) = Fixture::new();
    let sent = competitive_plus();
    fx.perf(&main, &sent).unwrap();
    fx.expect(&[("cloth_update", "false")]);

    fx.edit_live("\"cl_wide\" \"1\"", "\"cl_wide\" \"1\"\n\t\t\"mine\" \"5\"");
    fx.set("r_aspectratio", "2.4");
    fx.set("cloth_update", "true");

    // Shown before anything is saved.
    let detail = fx.detail(&main);
    assert_eq!(detail.performance.overrides.aspect_ratio, Some(2.4));
    assert_eq!(detail.performance.overrides.cloth_simulation, Some(true));
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Yours);
    assert_eq!(fx.copies(&main), Copies::default());

    // The page still has the old values and changes something else.
    let mut next = sent.clone();
    next.overrides.ragdoll_duration = Some(2);
    let detail = fx.perf(&main, &next).unwrap();
    assert_eq!(detail.kept_edits, kept("Main", false));
    fx.expect(&[
        ("r_aspectratio", "2.4"),
        ("cloth_update", "true"),
        ("citadel_death_ragdoll_duration", "2"),
        ("mine", "5"),
        ("cl_generate_postdataupdatepreserved", "false"),
    ]);

    let own = fx.copies(&main).own.unwrap();
    assert!(!has_execs_marks(&own));
    let values = convar_values(&own).unwrap();
    assert_eq!(values["mine"], "5");
    assert!(!values.contains_key("r_aspectratio"), "{own}");
    assert!(!values.contains_key("cl_generate_postdataupdatepreserved"));

    // Said once, and a setting changed in execs wins again.
    let mut next = detail.performance.clone();
    next.overrides.cloth_simulation = Some(false);
    let detail = fx.perf(&main, &next).unwrap();
    assert_eq!(detail.kept_edits, None);
    fx.expect(&[("cloth_update", "false")]);
}

#[test]
fn only_a_changed_value_of_a_setting_needs_no_file_of_its_own() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.set("r_aspectratio", "2.4");
    let detail = fx.detail(&main);
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Game);
    assert_eq!(detail.performance.overrides.aspect_ratio, Some(2.4));
    let library = fx.switch(&main).unwrap();
    assert_eq!(library.kept_edits, kept("Main", false));
    assert_eq!(fx.copies(&main), Copies::default());
    fx.expect(&[("r_aspectratio", "2.4")]);
}

#[test]
fn a_value_no_setting_holds_stays_until_its_setting_changes() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    // Out of the range of the field of view.
    fx.set("r_aspectratio", "3.7");
    fx.switch(&main).unwrap();
    fx.switch(&main).unwrap();
    fx.expect(&[("r_aspectratio", "3.7")]);
    let mut next = fx.detail(&main).performance;
    assert_eq!(next.overrides.aspect_ratio, Some(2.1));
    for (ratio, value) in [(2.2, "2.2"), (2.1, "2.1")] {
        next.overrides.aspect_ratio = Some(ratio);
        fx.perf(&main, &next).unwrap();
        fx.expect(&[("r_aspectratio", value)]);
    }
}

#[test]
fn a_line_taken_out_turns_its_setting_off() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    let live = fx.live();
    let line = live.lines().find(|l| l.contains("r_aspectratio")).unwrap();
    fx.write_live(&live.replace(&format!("{line}\n"), ""));
    let detail = fx.perf(&main, &competitive_plus()).unwrap();
    assert_eq!(detail.performance.overrides.aspect_ratio, Some(0.0));
    assert_eq!(fx.value("r_aspectratio"), None);
}

#[test]
fn a_whole_file_from_elsewhere_replaces_the_one_in_use() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    let theirs = game_file("A", "\n\t\t\"theirs\" \"1\"").replace("786432", "900000");
    let downloaded = format!("// a guide's file\n{theirs}").replace('\n', "\r\n");
    fx.write_live(&downloaded);
    let detail = fx.perf(&main, &competitive_plus()).unwrap();
    assert_eq!(detail.kept_edits, kept("Main", false));
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Yours);
    assert_eq!(detail.performance, competitive_plus());
    fx.expect(&[
        ("rate", "900000"),
        ("theirs", "1"),
        ("cloth_update", "false"),
    ]);
    assert_eq!(fx.copies(&main).own.as_deref(), Some(downloaded.as_str()));
    assert!(!fx.live().replace("\r\n", "").contains('\n'));
}

#[test]
fn edits_stay_with_the_profile_they_were_made_in() {
    let (fx, main) = Fixture::new();
    let second = fx.create("Second");
    fx.switch(&main).unwrap();
    fx.set_wide("7");
    let library = fx.switch(&second).unwrap();
    assert_eq!(library.kept_edits, kept("Main", false));
    assert_eq!(fx.live(), game_file("A", ""));
    assert_eq!(fx.copies(&second), Copies::default());
    let library = fx.switch(&main).unwrap();
    assert_eq!(library.kept_edits, None);
    fx.expect(&[("cl_wide", "7")]);
}

#[test]
fn an_update_or_steams_check_of_the_files_is_no_edit() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    for (version, file) in [
        (1, game_file("A", "")),
        (2, game_file("A", "\n\t\t\"new\" \"1\"")),
        (3, game_file("B", "")),
    ] {
        fx.install(version, &file);
        assert_eq!(fx.state(&main), DeadlockGameinfoState::Game);
        assert_eq!(fx.switch(&main).unwrap().kept_edits, None);
        assert_eq!(fx.copies(&main), Copies::default());
        let expected = convar_values(&file).unwrap();
        assert_eq!(fx.value("new"), expected.get("new").cloned());
        assert_eq!(parse_pgi_version(&fx.live()), parse_pgi_version(&file));
        fx.expect(&[("r_aspectratio", "2.1")]);
    }
}

/// A profile with an own file, followed by an update that changes some of the same.
fn updated() -> (Fixture, String) {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.edit_live("\"cl_wide\" \"1\"", "\"cl_wide\" \"1\"\n\t\t\"mine\" \"5\"");
    fx.set("rate", "900000");
    fx.switch(&main).unwrap();
    let new = game_file("B", "\n\t\t\"new\" \"1\"").replace("786432", "800000");
    fx.install(2, &new);
    (fx, main)
}

#[test]
fn after_an_update_repair_puts_back_what_fits_and_names_the_rest() {
    let (fx, main) = updated();
    let detail = fx.detail(&main);
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Updated);
    assert!(detail.gameinfo.sure);
    let named = |detail: &DeadlockProfileDetail| -> Vec<(String, bool)> {
        let changes = detail.gameinfo.changes.iter();
        changes.map(|c| (c.key.clone(), c.fits)).collect()
    };
    assert_eq!(
        named(&detail),
        [("rate".into(), false), ("mine".into(), true)]
    );

    // The game runs with its new file until then, and settings still work.
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.expect(&[("rate", "800000"), ("r_aspectratio", "2.1")]);
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Updated);

    let detail = fx.repair(&main);
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Yours);
    assert_eq!(named(&detail), [("rate".into(), false)]);
    fx.expect(&[("mine", "5"), ("new", "1"), ("rate", "800000")]);
    assert_eq!(parse_pgi_version(&fx.live()).as_deref(), Some("B"));

    // The leftovers go with the next edit.
    fx.set("mine", "6");
    let library = fx.switch(&main).unwrap();
    assert_eq!(library.kept_edits, kept("Main", false));
    let copies = fx.copies(&main);
    assert_eq!((copies.old, copies.old_original), (None, None));
    assert!(copies.own.unwrap().contains("\"mine\" \"6\""));
}

#[test]
fn an_edit_after_the_update_leaves_the_older_copy_to_repair() {
    let (fx, main) = updated();
    fx.set_wide("3");
    fx.switch(&main).unwrap();
    let gameinfo = fx.detail(&main).gameinfo;
    assert_eq!(gameinfo.state, DeadlockGameinfoState::Yours);
    assert!(gameinfo.changes.iter().any(|c| c.key == "mine" && c.fits));
    fx.repair(&main);
    fx.expect(&[("cl_wide", "3"), ("mine", "5")]);
}

#[test]
fn a_profile_that_is_not_in_use_follows_the_update_too() {
    let (fx, main) = Fixture::new();
    fx.set_wide("7");
    fx.create("Second");
    fx.install(2, &game_file("B", ""));
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Updated);
    fx.switch(&main).unwrap();
    assert_eq!(fx.live(), game_file("B", ""));
    fx.repair(&main);
    let expected = game_file("B", "").replace("cl_wide\" \"1", "cl_wide\" \"7");
    assert_eq!(fx.live(), expected);
}

#[test]
fn an_update_that_leaves_the_file_alone_changes_nothing() {
    let (fx, main) = Fixture::new();
    fx.set_wide("7");
    fx.switch(&main).unwrap();
    let live = fx.live();
    for (version, lost_list) in [(2, false), (3, true)] {
        fx.install(version, &game_file("A", ""));
        fx.write_live(&live);
        if lost_list {
            fx.lose_list(version);
        }
        assert_eq!(fx.state(&main), DeadlockGameinfoState::Yours);
        assert_eq!(fx.switch(&main).unwrap().kept_edits, None);
        assert_eq!(fx.live(), live);
    }
}

#[test]
fn a_file_nobody_can_be_named_for_stays_in_use_until_steam_says() {
    for by_player in [false, true] {
        let (fx, main) = updated();
        let list = fs::read(testing::list_path(&fx.steam[0], 2)).unwrap();
        fx.lose_list(2);
        if by_player {
            fx.set_wide("3");
        }
        let found = fx.live();
        // It isn't decided by asking again.
        for _ in 0..2 {
            assert_eq!(fx.switch(&main).unwrap().kept_edits, None);
            assert_eq!(fx.state(&main), DeadlockGameinfoState::Unsure);
            assert_eq!(fx.copies(&main).found.as_deref(), Some(found.as_str()));
            fx.expect(&[("rate", "800000"), ("r_aspectratio", "2.1")]);
        }

        fs::write(testing::list_path(&fx.steam[0], 2), list).unwrap();
        let (state, wide) = if by_player {
            (DeadlockGameinfoState::Yours, "3")
        } else {
            (DeadlockGameinfoState::Updated, "1")
        };
        assert_eq!(fx.state(&main), state);
        fx.switch(&main).unwrap();
        assert_eq!(fx.copies(&main).found, None);
        fx.expect(&[("cl_wide", wide)]);
        fx.repair(&main);
        fx.expect(&[("cl_wide", wide), ("mine", "5")]);
    }
}

#[test]
fn nothing_is_written_while_steam_updates_the_game() {
    let (fx, main) = Fixture::new();
    fx.set_wide("7");
    let live = fx.live();
    testing::set_flags(&fx.root, 1, 1_048_582);
    let result = set_deadlock_perf_config_in(
        &fx.data_dir,
        &fx.root,
        &main,
        competitive_plus(),
        &fx.steam,
        ["steam"],
    );
    assert!(is_deadlock_updating(&result.unwrap_err()));
    assert_eq!(fx.live(), live);
    assert_eq!(fx.copies(&main), Copies::default());
    // Steam was closed in the middle of it.
    fx.perf(&main, &competitive_plus()).unwrap();
}

#[test]
fn a_file_with_a_mistake_is_named_and_not_written_over() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.edit_live("\"cl_wide\" \"1\"", "\"cl_wide\" {");
    let broken = fx.live();
    let Err(ProfileError::Io(message)) = fx.perf(&main, &competitive_plus()) else {
        panic!("a broken file was accepted");
    };
    assert!(message.contains("has a mistake"), "{message}");
    assert_eq!(fx.live(), broken);
    let detail = fx.detail(&main);
    assert_eq!(detail.cfg_files[0].path, GAMEINFO);
    assert!(detail.cfg_files[0].text.contains("\"cl_wide\" {"));

    let detail = fx.reset(&main).unwrap();
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Game);
    fx.expect(&[("r_aspectratio", "2.1"), ("cl_wide", "1")]);
}

#[test]
fn without_a_profile_the_edit_goes_into_previous_setup() {
    let (fx, main) = Fixture::new();
    delete_deadlock_profile_in(&fx.data_dir, &fx.root, &main, NONE).unwrap();
    fx.set_wide("7");
    let library = create_deadlock_profile_in(&fx.data_dir, &fx.root, "Second", true, NONE).unwrap();
    assert_eq!(library.kept_edits, kept("Previous setup", true));
    assert_eq!(fx.live(), game_file("A", ""));
    let previous = library.profiles.iter().find(|p| p.name == "Previous setup");
    fx.switch(&previous.unwrap().id).unwrap();
    fx.expect(&[("cl_wide", "7")]);
}

#[test]
fn the_own_file_of_a_deleted_profile_is_saved_and_deadlocks_is_not() {
    for own in [false, true] {
        let (fx, main) = Fixture::new();
        fx.perf(&main, &competitive_plus()).unwrap();
        if own {
            fx.set_wide("7");
            fx.switch(&main).unwrap();
        }
        delete_deadlock_profile_in(&fx.data_dir, &fx.root, &main, NONE).unwrap();
        let library =
            create_deadlock_profile_in(&fx.data_dir, &fx.root, "Second", true, NONE).unwrap();
        let expected = own.then(|| kept("Previous setup", true)).flatten();
        assert_eq!(library.kept_edits, expected);
        assert_eq!(fx.live(), game_file("A", ""));
    }
}

#[test]
fn an_edit_survives_a_switch_that_fails() {
    let (fx, main) = Fixture::new();
    let second = fx.create("Second");
    fx.switch(&main).unwrap();
    let mut broken = load_manifest(&fx.data_dir, &second).unwrap();
    broken.cfg_files.push("missing.cfg".into());
    save_manifest(&fx.data_dir, &broken).unwrap();
    fx.set_wide("7");
    let live = fx.live();
    fx.switch(&second).unwrap_err();
    assert_eq!(fx.live(), live);
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.expect(&[("cl_wide", "7")]);
}

#[test]
fn a_file_without_a_record_is_the_players_where_the_settings_say_otherwise() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    let record = applied_gameinfo_path(&fx.data_dir);
    fs::remove_file(&record).unwrap();
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Game);
    assert_eq!(fx.switch(&main).unwrap().kept_edits, None);
    assert_eq!(fx.copies(&main), Copies::default());

    fs::remove_file(&record).unwrap();
    fx.set("r_aspectratio", "2.3");
    assert_eq!(fx.switch(&main).unwrap().kept_edits, kept("Main", false));
    assert_eq!(fx.copies(&main), Copies::default());
    fx.expect(&[("r_aspectratio", "2.3")]);

    fs::remove_file(&record).unwrap();
    fx.set_wide("7");
    assert_eq!(fx.switch(&main).unwrap().kept_edits, kept("Main", false));
    fx.expect(&[("cl_wide", "7")]);
}

#[test]
fn the_file_can_be_edited_in_execs() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    let shown = fx.detail(&main).cfg_files[0].clone();
    assert_eq!((shown.path.as_str(), shown.read_only), (GAMEINFO, false));
    assert!(!has_execs_marks(&shown.text));
    let values = |text: &str| convar_values(text).unwrap();
    assert_eq!(values(&shown.text), values(&fx.live()));

    // Saved as it is, nothing becomes the player's.
    fx.save_text(&main, &shown.text).unwrap();
    assert_eq!(fx.copies(&main), Copies::default());

    let text = with_value(&shown.text, "cl_wide", "7");
    let text = with_value(&text, "r_aspectratio", "2.4");
    let files = fx.save_text(&main, &text).unwrap();
    assert_eq!(values(&files[0].text), values(&text));
    fx.expect(&[("cl_wide", "7"), ("r_aspectratio", "2.4")]);
    let detail = fx.detail(&main);
    assert_eq!(detail.performance.overrides.aspect_ratio, Some(2.4));
    assert_eq!(detail.gameinfo.state, DeadlockGameinfoState::Yours);
    assert_eq!(fx.switch(&main).unwrap().kept_edits, None);

    let live = fx.live();
    let too_large = " ".repeat(MAX_GAMEINFO_BYTES + 1);
    for bad in ["", "\"GameInfo\" {", "\"GameInfo\"\n{\n}\n", &too_large] {
        fx.save_text(&main, bad).unwrap_err();
    }
    assert_eq!(fx.live(), live);

    // For a profile that isn't in use, only its own copy changes.
    let second = fx.create("Second");
    let text = with_value(&text, "cl_wide", "8");
    fx.save_text(&main, &text).unwrap();
    assert_eq!(fx.live(), game_file("A", ""));
    assert_eq!(fx.copies(&second), Copies::default());
    fx.switch(&main).unwrap();
    fx.expect(&[("cl_wide", "8")]);
}

#[test]
fn a_file_of_an_old_deadlock_never_gets_into_the_game() {
    let (fx, main) = updated();
    let second = fx.create("Second");
    fx.save_text(&second, &game_file("A", "\n\t\t\"theirs\" \"1\""))
        .unwrap();
    assert_eq!(parse_pgi_version(&fx.live()).as_deref(), Some("B"));
    let gameinfo = fx.detail(&second).gameinfo;
    assert_eq!(gameinfo.state, DeadlockGameinfoState::Updated);
    assert!(gameinfo.sure);
    fx.repair(&second);
    fx.expect(&[("theirs", "1"), ("new", "1"), ("rate", "800000")]);

    // The same by hand, from a Deadlock nobody has a copy of.
    fx.write_live(&game_file("0", "\n\t\t\"theirs\" \"2\""));
    fx.switch(&second).unwrap();
    assert_eq!(parse_pgi_version(&fx.live()).as_deref(), Some("B"));
    let gameinfo = fx.detail(&second).gameinfo;
    assert_eq!(gameinfo.state, DeadlockGameinfoState::Updated);
    assert!(!gameinfo.sure);
    fx.switch(&main).unwrap();
}

#[test]
fn deadlocks_own_file_comes_back_only_when_it_is_known() {
    let (mut fx, main) = updated();
    fx.reset(&main).unwrap();
    assert_eq!(fx.copies(&main), Copies::default());
    fx.expect(&[("rate", "800000")]);
    assert_eq!(fx.value("mine"), None);

    // Changed before the first profile was saved, so the original was never seen.
    fx.data_dir = fx.tmp.path().join("other");
    fx.write_live(&with_value(&game_file("B", ""), "cl_wide", "7"));
    capture_deadlock_profile_in(&fx.data_dir, &fx.root, &fx.steam, "Mine", NONE).unwrap();
    let id = load_index(&fx.data_dir).unwrap().active_profile_id.unwrap();
    assert_eq!(fx.state(&id), DeadlockGameinfoState::Yours);
    let live = fx.live();
    fx.reset(&id).unwrap_err();
    assert_eq!(fx.live(), live);
    assert_eq!(fx.state(&id), DeadlockGameinfoState::Yours);
}

#[test]
fn a_comment_is_kept() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    let shown = fx.detail(&main).cfg_files[0].text.clone();
    let files = fx
        .save_text(&main, &format!("// for the big screen\n{shown}"))
        .unwrap();
    assert!(files[0].text.starts_with("// for the big screen\n"));
    assert!(fx.live().contains("// for the big screen"));
    fx.switch(&main).unwrap();
    assert!(fx.live().contains("// for the big screen"));
}

/// Main has a mod, and Deadlock's own new file is in the game folder.
fn updated_with_a_mod(edit: impl Fn(&Fixture), new_file: &str) -> (Fixture, String) {
    let (fx, main) = Fixture::new();
    fx.add_mod(&main);
    assert!(has_addons_search_path(&fx.live()));
    edit(&fx);
    fx.switch(&main).unwrap();
    fx.install(2, new_file);
    (fx, main)
}

#[test]
fn starting_after_an_update_turns_the_mods_on_again() {
    let (fx, main) = updated_with_a_mod(|_| {}, &game_file("B", "\n\t\t\"new\" \"1\""));
    let shown = fx.detail(&main).gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Game);
    assert!(shown.mods_off && shown.replaced && !shown.updating);

    assert!(fx.restore(&[]).unwrap());
    assert!(has_addons_search_path(&fx.live()));
    fx.expect(&[("new", "1")]);
    let shown = fx.detail(&main).gameinfo;
    assert!(!shown.mods_off && !shown.replaced);
    assert!(!fx.restore(&[]).unwrap());
}

#[test]
fn repair_turns_the_mods_on_without_edits_too() {
    let (fx, main) = updated_with_a_mod(|_| {}, &game_file("B", ""));
    let detail = fx.repair(&main);
    assert!(!detail.gameinfo.mods_off && !detail.gameinfo.replaced);
    assert_eq!(detail.kept_edits, None);
    assert!(has_addons_search_path(&fx.live()));
}

#[test]
fn starting_after_an_update_puts_back_edits_that_fit() {
    let edit = |fx: &Fixture| fx.set_wide("7");
    let (fx, main) = updated_with_a_mod(edit, &game_file("B", "\n\t\t\"new\" \"1\""));
    let shown = fx.detail(&main).gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Updated);
    assert!(shown.mods_off && shown.replaced);

    assert!(fx.restore(&[]).unwrap());
    assert!(has_addons_search_path(&fx.live()));
    fx.expect(&[("cl_wide", "7"), ("new", "1")]);
    let shown = fx.detail(&main).gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Yours);
    assert!(shown.changes.is_empty() && !shown.replaced);
}

#[test]
fn starting_after_an_update_leaves_edits_that_do_not_fit_to_the_notice() {
    let new = with_value(&game_file("B", ""), "cl_wide", "3");
    let edit = |fx: &Fixture| {
        fx.set_wide("7");
        fx.set("rate", "100000");
    };
    let (fx, main) = updated_with_a_mod(edit, &new);
    assert!(fx.restore(&[]).unwrap());
    assert!(has_addons_search_path(&fx.live()));
    fx.expect(&[("cl_wide", "3"), ("rate", "100000")]);
    let left = fx.detail(&main).gameinfo.changes;
    let left: Vec<_> = left.iter().map(|c| (c.key.as_str(), c.fits)).collect();
    assert_eq!(left, [("cl_wide", false)]);
    assert!(!fx.restore(&[]).unwrap());
}

#[test]
fn starting_with_a_file_nobody_can_be_named_for_only_adds_to_it() {
    let (fx, main) = updated_with_a_mod(|_| {}, &game_file("B", "\n\t\t\"new\" \"1\""));
    fx.lose_list(2);
    let shown = fx.detail(&main).gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Unsure);
    assert!(shown.mods_off && !shown.replaced);
    assert!(fx.restore(&[]).unwrap());
    assert!(has_addons_search_path(&fx.live()));
    fx.expect(&[("new", "1")]);
    let shown = fx.detail(&main).gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Unsure);
    assert!(!shown.mods_off);
}

#[test]
fn starting_while_steam_updates_or_the_game_runs_writes_nothing() {
    let (fx, main) = updated_with_a_mod(|_| {}, &game_file("B", ""));
    let (live, record) = (fx.live(), applied_gameinfo_path(&fx.data_dir));
    let before = fs::read(&record).unwrap();
    assert!(fx.restore(&["deadlock.exe"]).is_err());
    testing::set_flags(&fx.root, 2, 1_048_582);
    assert!(fx.detail(&main).gameinfo.updating);
    assert!(!fx.restore(&["steam"]).unwrap());
    assert_eq!(fx.live(), live);
    assert_eq!(fs::read(&record).unwrap(), before);
}

#[test]
fn starting_without_anything_to_put_back_writes_nothing() {
    let (fx, main) = Fixture::new();
    fx.install(2, &game_file("B", ""));
    let shown = fx.detail(&main).gameinfo;
    assert!(!shown.mods_off && !shown.replaced);
    let record = fs::read(applied_gameinfo_path(&fx.data_dir)).ok();
    assert!(!fx.restore(&[]).unwrap());
    assert_eq!(fx.live(), game_file("B", ""));
    assert_eq!(fs::read(applied_gameinfo_path(&fx.data_dir)).ok(), record);
}

#[test]
fn an_edit_with_the_mods_on_waits_for_the_next_change() {
    let (fx, main) = Fixture::new();
    fx.add_mod(&main);
    fx.set_wide("7");
    let live = fx.live();
    assert!(!fx.restore(&[]).unwrap());
    assert_eq!(fx.live(), live);
    // A file from elsewhere without the line would start the game without mods.
    fx.write_live(&game_file("A", "\n\t\t\"mine\" \"1\""));
    assert!(fx.detail(&main).gameinfo.mods_off);
    assert!(fx.restore(&[]).unwrap());
    assert!(has_addons_search_path(&fx.live()));
    fx.expect(&[("mine", "1")]);
}

#[test]
#[cfg(unix)]
fn a_failed_write_stops_the_start_and_changes_nothing() {
    use std::os::unix::fs::PermissionsExt;
    let edit = |fx: &Fixture| fx.set_wide("7");
    let (fx, main) = updated_with_a_mod(edit, &game_file("B", ""));
    let before = (fx.live(), fx.copies(&main));
    let citadel = fx.root.join("game/citadel");
    let mode = |mode| fs::set_permissions(&citadel, fs::Permissions::from_mode(mode)).unwrap();
    mode(0o555);
    let result = fx.restore(&[]);
    mode(0o755);
    assert!(result.is_err());
    assert_eq!((fx.live(), fx.copies(&main)), before);
    assert!(fx.restore(&[]).unwrap());
}

#[test]
fn an_edit_is_saved_when_it_is_seen_and_an_update_cannot_take_it() {
    let (fx, main) = Fixture::new();
    fx.perf(&main, &competitive_plus()).unwrap();
    fx.set_wide("7");
    fx.set("r_aspectratio", "2.4");
    let live = fx.live();
    assert_eq!(fx.take_in(&main), kept("Main", false));
    assert_eq!(fx.live(), live);

    let saved = fx.saved();
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.saved(), saved);
    let shown = fx.detail(&main);
    assert_eq!(shown.gameinfo.state, DeadlockGameinfoState::Yours);
    assert_eq!(shown.performance.overrides.aspect_ratio, Some(2.4));

    fx.install(2, &game_file("B", ""));
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Updated);
    fx.repair(&main);
    fx.expect(&[("cl_wide", "7"), ("r_aspectratio", "2.4")]);
}

#[test]
fn an_edit_undone_by_hand_leaves_the_profile_too() {
    let (fx, main) = Fixture::new();
    fx.add_mod(&main);
    fx.perf(&main, &competitive_plus()).unwrap();
    let written = fx.live();
    let performance = fx.detail(&main).performance;
    // The last one is out of the range of its setting.
    for (key, value) in [
        ("cl_wide", "7"),
        ("r_aspectratio", "2.4"),
        ("r_aspectratio", "3.7"),
    ] {
        fx.set(key, value);
        assert_eq!(fx.take_in(&main), kept("Main", false), "{key} {value}");
        fx.write_live(&written);
        assert_eq!(fx.take_in(&main), kept("Main", false), "{key} {value}");
        assert_eq!(fx.copies(&main), Copies::default(), "{key} {value}");
        assert_eq!(fx.detail(&main).performance, performance, "{key} {value}");
        fx.switch(&main).unwrap();
        assert_eq!(fx.live(), written, "{key} {value}");
    }
}

#[test]
fn an_edited_cfg_is_saved_when_it_is_seen() {
    let (fx, main) = Fixture::new();
    let save = |text: &str| {
        let (data_dir, root) = (&fx.data_dir, &fx.root);
        save_deadlock_cfg_file_in(data_dir, root, &main, "autoexec.cfg", text, NONE).unwrap();
    };
    save("fps_max 240\n");
    let live = live_cfg_dir(&fx.root).join("autoexec.cfg");
    let stored = || read_stored_cfg(&fx.data_dir, &main, "autoexec.cfg").unwrap();
    for text in ["fps_max 300\n", "fps_max 240\n"] {
        fs::write(&live, text).unwrap();
        assert_eq!(fx.take_in(&main).unwrap().files, ["autoexec.cfg"]);
        assert_eq!(stored(), text);
        assert_eq!(fx.take_in(&main), None);
    }
}

#[test]
fn a_look_at_the_edits_waits_and_never_fails() {
    let (fx, main) = Fixture::new();
    let second = fx.create("Second");
    fx.switch(&main).unwrap();
    fx.set_wide("7");
    let saved = fx.saved();
    assert_eq!(fx.take_in(&second), None);
    assert_eq!(fx.take_in_while(&main, &["project8.exe"]), None);
    testing::set_flags(&fx.root, 1, 1_048_582);
    assert_eq!(fx.take_in_while(&main, &["steam"]), None);
    testing::set_flags(&fx.root, 1, 4);
    let edited = fx.live();
    fx.write_live("\"GameInfo\" {");
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.saved(), saved);
    assert!(fx.switch(&main).is_err());
    fx.write_live(&edited);
    assert_eq!(fx.take_in(&main), kept("Main", false));
}

#[test]
fn a_file_nobody_can_be_named_for_is_saved_once() {
    let (fx, main) = Fixture::new();
    fx.set_wide("7");
    fx.take_in(&main);
    fx.install(2, &game_file("B", "\n\t\t\"new\" \"1\""));
    fx.lose_list(2);
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Unsure);
    let saved = fx.saved();
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.saved(), saved);
}

impl Fixture {
    /// The same game for an execs that was just installed: it knows no file and saves this setup.
    fn first_run(&self) -> String {
        fs::remove_dir_all(&self.data_dir).unwrap();
        let (data_dir, root) = (&self.data_dir, &self.root);
        let library =
            capture_deadlock_profile_in(data_dir, root, &self.steam, "Main", NONE).unwrap();
        library.active_profile_id.unwrap()
    }
}

#[test]
fn a_first_profile_has_what_an_earlier_execs_left_in_the_file() {
    let (fx, main) = Fixture::new();
    let mut perf = competitive_plus();
    perf.preset = DeadlockPerfPreset::Stock;
    perf.overrides.ragdoll_duration = Some(0);
    perf.extra_convars
        .insert("not_a_setting".into(), "0.12".into());
    fx.perf(&main, &perf).unwrap();
    let left = fx.live();
    assert!(has_execs_marks(&left));

    let main = fx.first_run();
    assert_eq!(fx.live(), left);
    assert_eq!(fx.take_in(&main), None);
    let overrides = fx.detail(&main).performance.overrides;
    assert_eq!(overrides.aspect_ratio, Some(2.1));
    assert_eq!(overrides.ragdoll_duration, Some(0));
    fx.set("citadel_death_ragdoll_duration", "3");
    assert_eq!(fx.take_in(&main), kept("Main", false));

    fx.install(2, &game_file("B", ""));
    fx.repair(&main);
    fx.expect(&[
        ("r_aspectratio", "2.1"),
        ("citadel_death_ragdoll_duration", "3"),
        ("not_a_setting", "0.12"),
    ]);
}

#[test]
fn an_update_of_a_file_nobody_saw_unchanged_keeps_its_new_lines() {
    let (fx, _) = Fixture::new();
    let top = "ConVars\n\t{\n";
    let mine = format!("{top}\t\t\"mine\" \"7\"\n\t\t\"r_aspectratio\" \"2.35\"\n");
    fx.edit_live(top, &mine);
    let main = fx.first_run();
    assert_eq!(fx.take_in(&main), None);
    let aspect_ratio = |fx: &Fixture| fx.detail(&main).performance.overrides.aspect_ratio;
    assert_eq!(aspect_ratio(&fx), Some(2.35));

    let new = game_file("A", "").replace(top, &format!("{top}\t\t\"new\" \"1\"\n"));
    fx.install(2, &new);
    let shown = fx.detail(&main).gameinfo;
    assert!(shown.changes.iter().all(|c| c.key != "new"), "{shown:?}");
    fx.repair(&main);
    fx.expect(&[("mine", "7"), ("r_aspectratio", "2.35"), ("new", "1")]);
}

#[test]
fn a_line_of_the_players_own_turns_its_setting_on_and_off() {
    let (fx, main) = Fixture::new();
    let ratio = "\n\t\t\"r_aspectratio\" \"2.35\"";
    fx.write_live(&game_file("A", &format!("\n\t\t\"mine\" \"7\"{ratio}")));
    assert_eq!(fx.take_in(&main), kept("Main", false));
    let shown = || fx.detail(&main).performance.overrides.aspect_ratio;
    assert_eq!(shown(), Some(2.35));
    let saved = fx.saved();
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.saved(), saved);

    fx.edit_live(ratio, "");
    assert_eq!(fx.take_in(&main), kept("Main", false));
    assert!(shown().is_none_or(|ratio| ratio == 0.0));
    fx.switch(&main).unwrap();
    fx.expect(&[("mine", "7")]);
    assert_eq!(fx.value("r_aspectratio"), None);
}

#[test]
fn an_update_that_stopped_before_the_new_file_is_still_one() {
    let (fx, main) = Fixture::new();
    fx.set_wide("7");
    fx.take_in(&main);
    let edited = fx.live();
    fx.install(2, &game_file("A", "\n\t\t\"new\" \"1\""));
    let new = fx.live();
    fx.write_live(&edited);
    fx.take_in(&main);
    fx.write_live(&new);
    fx.take_in(&main);
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Updated);
    fx.repair(&main);
    fx.expect(&[("cl_wide", "7"), ("new", "1")]);
}

/// What execs kept before it had records of `gameinfo.gi`, with "Main" in use.
fn older_library(fx: &Fixture, performance: &str, own: Option<&str>) -> String {
    let id = "11111111-2222-4333-8444-555555555555";
    let dir = fx.data_dir.join("deadlock");
    fs::remove_dir_all(&dir).unwrap();
    let profile = dir.join("profiles").join(id);
    fs::create_dir_all(profile.join("cfg")).unwrap();
    fs::create_dir_all(dir.join("gameinfo-stock")).unwrap();
    let root = serde_json::to_string(&fx.root).unwrap();
    let mode = if own.is_some() {
        "custom"
    } else {
        "stock_managed"
    };
    let has_own = own.is_some();
    for (path, text) in [
        (
            dir.join("profiles/index.json"),
            format!(
                r#"{{"version":1,"deadlockRoot":{root},"activeProfileId":"{id}","profiles":[{{"id":"{id}","name":"Main","createdAt":1,"updatedAt":1}}]}}"#
            ),
        ),
        (
            dir.join("profiles/applied.json"),
            format!(r#"{{"deadlockRoot":{root},"mods":[]}}"#),
        ),
        (
            profile.join("manifest.json"),
            format!(
                r#"{{"version":1,"id":"{id}","name":"Main","gameinfoMode":"{mode}","gameinfoPgi":"A","hasCustomGameinfo":{has_own},"launchOptions":"-novid","mods":[],"cfgFiles":[],"performance":{performance}}}"#
            ),
        ),
        (dir.join("gameinfo-stock/A.gi"), game_file("A", "")),
    ] {
        fs::write(path, text).unwrap();
    }
    if let Some(own) = own {
        fs::write(profile.join("gameinfo.gi"), own).unwrap();
    }
    id.to_string()
}

const OLDER_PERF: &str =
    r#"{"preset":"stock","overrides":{"aspectRatio":2.35,"ragdollDuration":0}}"#;
/// The lines that made of it.
const OLDER_LINES: &str = "\n\t\t// >>> execs-convars\n\t\t\"citadel_death_ragdoll_duration\"\t\t\"0\"\n\t\t\"r_aspectratio\"\t\t\"2.35\"\n\t\t// <<< execs-convars";

fn older_file(lines: &str) -> String {
    let file = game_file("A", lines);
    format!("// execs:perf (managed by execs)\n{file}")
}

#[test]
fn a_library_of_an_older_execs_goes_on_as_it_was() {
    let (fx, _) = Fixture::new();
    let main = older_library(&fx, OLDER_PERF, None);
    fx.write_live(&older_file(OLDER_LINES));
    assert_eq!(fx.take_in(&main), None);
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Game);
    assert_eq!(fx.switch(&main).unwrap().kept_edits, None);
    assert_eq!(fx.copies(&main), Copies::default());
    fx.expect(&[
        ("r_aspectratio", "2.35"),
        ("citadel_death_ragdoll_duration", "0"),
    ]);

    // The first start of the new execs may come after an update.
    let main = older_library(&fx, OLDER_PERF, None);
    fx.install(2, &game_file("B", "\n\t\t\"new\" \"1\""));
    assert!(fx.detail(&main).gameinfo.replaced);
    assert!(fx.restore(&[]).unwrap());
    fx.expect(&[("r_aspectratio", "2.35"), ("new", "1")]);
}

#[test]
fn what_an_older_execs_left_and_no_profile_explains_is_kept() {
    let (fx, _) = Fixture::new();
    let main = older_library(&fx, OLDER_PERF, None);
    let lines = OLDER_LINES.replace("2.35", "2.1").replace(
        "\n\t\t// <<<",
        "\n\t\t\"cloth_update\"\t\t\"false\"\n\t\t\"decay\"\t\t\"0.12\"\n\t\t// <<<",
    );
    fx.write_live(&older_file(&lines));
    assert_eq!(fx.take_in(&main), kept("Main", false));
    assert_eq!(fx.take_in(&main), None);
    let overrides = fx.detail(&main).performance.overrides;
    assert_eq!(overrides.aspect_ratio, Some(2.1));
    assert_eq!(overrides.cloth_simulation, Some(false));
    fx.install(2, &game_file("B", ""));
    fx.repair(&main);
    fx.expect(&[
        ("r_aspectratio", "2.1"),
        ("cloth_update", "false"),
        ("decay", "0.12"),
        ("citadel_death_ragdoll_duration", "0"),
    ]);
}

#[test]
fn an_own_file_of_an_older_execs_goes_onto_the_games_new_one() {
    let (fx, _) = Fixture::new();
    let own = game_file("A", "\n\t\t\"mine\" \"7\"");
    // An update can leave `PGIVersion` as it was.
    let new = game_file("A", "").replace("ConVars\n\t{\n", "ConVars\n\t{\n\t\t\"new\" \"1\"\n");
    let main = older_library(&fx, OLDER_PERF, Some(&own));
    fx.write_live(&older_file(&format!("\n\t\t\"mine\" \"7\"{OLDER_LINES}")));
    assert_eq!(fx.state(&main), DeadlockGameinfoState::Yours);
    fx.switch(&main).unwrap();
    fx.expect(&[("mine", "7"), ("r_aspectratio", "2.35")]);

    for in_use in [true, false] {
        let main = older_library(&fx, OLDER_PERF, Some(&own));
        fx.install(2, &new);
        if !in_use {
            fx.create("Second");
        }
        assert_eq!(fx.state(&main), DeadlockGameinfoState::Updated, "{in_use}");
        fx.switch(&main).unwrap();
        fx.expect(&[("new", "1"), ("r_aspectratio", "2.35")]);
        fx.repair(&main);
        fx.expect(&[("new", "1"), ("mine", "7"), ("r_aspectratio", "2.35")]);
    }
}

#[test]
fn an_own_file_of_an_older_execs_is_kept_when_steams_list_is_missing() {
    let (fx, _) = Fixture::new();
    let own = game_file("A", "\n\t\t\"mine\" \"7\"");
    let main = older_library(&fx, OLDER_PERF, Some(&own));
    fx.install(2, &game_file("A", "\n\t\t\"new\" \"1\""));
    fx.lose_list(2);
    for _ in 0..2 {
        fx.take_in(&main);
        assert_eq!(fx.state(&main), DeadlockGameinfoState::Unsure);
        assert_eq!(fx.copies(&main).old.as_deref(), Some(own.as_str()));
    }
    for _ in 0..2 {
        fx.switch(&main).unwrap();
        fx.expect(&[("new", "1"), ("r_aspectratio", "2.35")]);
        assert_eq!(fx.copies(&main).old.as_deref(), Some(own.as_str()));
    }
}
