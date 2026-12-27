use super::*;
use crate::deadlock::binds::DeadlockActionBind;
use crate::deadlock::perf::{
    deadlock_user_baselines_dir, DeadlockPerfOverrides, DeadlockPerfPreset,
};
use crate::deadlock::profiles::unfinished::note_change;

const NONE: [&str; 0] = [];
const VIDEO: &str = "local/cfg/video.txt";
pub const MACHINE: &str = "local/cfg/machine_convars.vcfg";
const USER: &str = "local/cfg/user_convars_0_slot0.vcfg";
const USER_CLOUD: &str = "remote/user_convars.vcfg";
const HERO: &str = "remote/cfg/citadel_hero_settings.lst";
const KEYS: &str = "remote/cfg/citadelkeys_personal.lst";
const CONSOLE: &str = "local/cfg/user_keys_0_slot0.vcfg";
const CONSOLE_CLOUD: &str = "remote/user_keys.vcfg";

pub struct Fixture {
    _tmp: tempfile::TempDir,
    pub data_dir: PathBuf,
    pub root: PathBuf,
    pub steam: Vec<PathBuf>,
    pub main: String,
}

impl Fixture {
    /// A profile "Main" in use, and a player who started Deadlock before.
    pub fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        // As execs names it: the temp folder can have a short name on Windows.
        let base = crate::finder::existing_canonical(tmp.path()).unwrap();
        let root = base.join("Deadlock");
        let citadel = root.join("game/citadel");
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(
            citadel.join("gameinfo.gi"),
            "\"GameInfo\"\n{\n\tPGIVersion \"A\"\n\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n\t\t\tGame\tcitadel\n\t\t\tGame\tcore\n\t\t}\n\t}\n\tConVars\n\t{\n\t\t\"rate\" \"786432\"\n\t}\n}\n",
        )
        .unwrap();
        fs::write(
            citadel.join("steam.inf"),
            "appID=1422450\nProductName=citadel\n",
        )
        .unwrap();
        let mut fx = Self {
            data_dir: base.join("data"),
            steam: vec![base.join("Steam")],
            root,
            main: String::new(),
            _tmp: tmp,
        };
        let convars =
            |lines: &str| format!("\"config\"\n{{\n\t\"convars\"\n\t{{\n{lines}\t}}\n}}\n");
        fs::create_dir_all(fx.path("local")).unwrap();
        fx.write(
            "../config/localconfig.vdf",
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" {} } } } } }\n",
        );
        fx.write(
            VIDEO,
            "\"video.cfg\"\n{\n\t\"Version\"\t\t\"20\"\n\t\"VendorID\"\t\t\"4098\"\n\t\"DeviceID\"\t\t\"1\"\n\t\"setting.r_citadel_shadow_quality\"\t\t\"2\"\n\t\"setting.r_fullscreen_gamma\"\t\t\"2.200000\"\n\t\"setting.mat_viewportscale\"\t\t\"1.000000\"\n}\n",
        );
        fx.write(
            MACHINE,
            &convars("\t\t\"fps_max\"\t\t\"400\"\n\t\t\"rate$2\"\t\t\"786432\"\n\t\t\"cl_citadel_quickcast_ability1\"\t\t\"0\"\n\t\t\"citadel_unit_status_show_health_value\"\t\t\"true\"\n"),
        );
        let user =
            convars("\t\t\"citadel_camera_hero_fov\"\t\t\"90\"\n\t\t\"sensitivity\"\t\t\"1.25\"\n");
        fx.write(USER, &user);
        fx.write(USER_CLOUD, &user);
        fx.write(
            HERO,
            "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->\n{\n\tbase = \n\t{\n\t\tcrosshair_dot_size = \"4\"\n\t\tmouse_sensitivity = \"1.25\"\n\t}\n\theroes = \n\t{\n\t}\n}\n",
        );
        fx.write(
            KEYS,
            "\"KeyBindings\"\n{\n\t\"Keys\"\n\t{\n\t\t\"Reload\"\n\t\t{\n\t\t\t\"Key\"\t\t\"R\"\n\t\t\t\"Key2\"\t\t\"NONE\"\n\t\t}\n\t\t\"AbilityQuickCastMode1\"\n\t\t{\n\t\t\t\"Key\"\t\t\"0\"\n\t\t}\n\t}\n}\n",
        );
        let binds = "\"config\"\n{\n\t\"bindings\"\n\t{\n\t\t\"F7\"\t\t\"toggleconsole\"\n\t}\n}\n";
        fx.write(CONSOLE, binds);
        fx.write(CONSOLE_CLOUD, binds);
        fx.main = fx.create("Main");
        fx
    }

    pub fn path(&self, file: &str) -> PathBuf {
        self.steam[0].join("userdata/12345/1422450").join(file)
    }

    pub fn write(&self, file: &str, text: &str) {
        let path = self.path(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    pub fn text(&self, file: &str) -> String {
        fs::read_to_string(self.path(file)).unwrap()
    }

    /// Changes the value of `key`, as Deadlock does when it closes.
    pub fn set(&self, file: &str, key: &str, value: &str) {
        let line = |line: &str| match line.trim_start().trim_start_matches('"') {
            start if start.starts_with(key) => {
                let (before, _) = line.rsplit_once('"').unwrap();
                let (before, _) = before.rsplit_once('"').unwrap();
                format!("{before}\"{value}\"\n")
            }
            _ => line.to_string(),
        };
        let text = self.text(file);
        let changed: String = text.split_inclusive('\n').map(line).collect();
        assert_ne!(changed, text, "{key}");
        self.write(file, &changed);
    }

    /// The records of the video and convar files as execs wrote them at first: one Steam account,
    /// and no graphics card.
    pub fn older_records(&self) {
        let path = deadlock_user_baselines_dir(&self.data_dir).join("state.json");
        let mut state: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        for file in ["video", "archive"] {
            let mut record = state[file][0].take();
            record.as_object_mut().unwrap().remove("madeFor");
            state[file] = record;
        }
        fs::write(&path, state.to_string()).unwrap();
    }

    #[track_caller]
    pub fn expect(&self, file: &str, key: &str, value: &str) {
        let text = self.text(file);
        let mut lines = text.lines().map(str::trim);
        let line = lines.find(|line| line.trim_start_matches('"').starts_with(key));
        let line = line.unwrap_or_else(|| panic!("no {key} in {text}"));
        assert!(line.ends_with(&format!("\"{value}\"")), "{line}");
    }

    pub fn create(&self, name: &str) -> String {
        let library =
            create_deadlock_profile_in(&self.data_dir, &self.root, name, false, NONE).unwrap();
        let profile = library.profiles.iter().find(|p| p.name == name).unwrap();
        if self.main.is_empty() {
            self.switch(&profile.id);
        }
        profile.id.clone()
    }

    pub fn switch(&self, id: &str) -> DeadlockLibrary {
        let (data_dir, root) = (&self.data_dir, &self.root);
        switch_deadlock_profile_with_steam_in(data_dir, root, id, &self.steam, NONE).unwrap()
    }

    pub fn detail(&self, id: &str) -> DeadlockProfileDetail {
        let (data_dir, root) = (&self.data_dir, &self.root);
        load_deadlock_profile_detail_with_steam_in(data_dir, root, id, &self.steam).unwrap()
    }

    pub fn perf(&self, config: &DeadlockPerfConfig) -> DeadlockProfileDetail {
        let (data_dir, root, config) = (&self.data_dir, &self.root, config.clone());
        set_deadlock_perf_config_in(data_dir, root, &self.main, config, &self.steam, NONE).unwrap()
    }

    pub fn gameplay(&self, config: &DeadlockGameplayConfig) -> DeadlockProfileDetail {
        let (data_dir, root, config) = (&self.data_dir, &self.root, config.clone());
        set_deadlock_gameplay_config_in(data_dir, root, &self.main, config, &self.steam, NONE)
            .unwrap()
    }

    pub fn crosshair(&self, config: &DeadlockCrosshairConfig) -> DeadlockProfileDetail {
        let (data_dir, root, config) = (&self.data_dir, &self.root, config.clone());
        set_deadlock_crosshair_config_in(data_dir, root, &self.main, config, &self.steam, NONE)
            .unwrap()
    }

    pub fn binds(&self, config: &DeadlockBindsConfig) -> DeadlockProfileDetail {
        let (data_dir, root, config) = (&self.data_dir, &self.root, config.clone());
        set_deadlock_binds_config_in(data_dir, root, &self.main, config, &self.steam, NONE).unwrap()
    }
}

pub fn competitive() -> DeadlockPerfConfig {
    DeadlockPerfConfig {
        preset: DeadlockPerfPreset::Competitive,
        overrides: DeadlockPerfOverrides {
            fullscreen_gamma: Some(2.1),
            ..Default::default()
        },
        ..Default::default()
    }
}

#[test]
fn options_changed_in_the_game_show_up_and_stay() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    fx.set(VIDEO, "setting.r_citadel_shadow_quality", "3");
    fx.set(VIDEO, "setting.r_fullscreen_gamma", "2.171932");
    fx.set(MACHINE, "fps_max", "240");
    fx.set(MACHINE, "rate", "786432.000001");

    let shown = fx.detail(&fx.main).performance;
    assert_eq!(shown.preset, DeadlockPerfPreset::Competitive);
    let changed = DeadlockPerfOverrides {
        shadow_quality: Some(3),
        fullscreen_gamma: Some(2.17),
        fps_max: Some(240),
        ..Default::default()
    };
    assert_eq!(shown.overrides, changed);

    // Another setting is changed on a page that still has the old values.
    let mut sent = competitive();
    sent.overrides.vsync = Some(true);
    let detail = fx.perf(&sent);
    assert_eq!(detail.kept_edits, None);
    assert_eq!(
        detail.performance.overrides,
        DeadlockPerfOverrides {
            vsync: Some(true),
            ..changed
        }
    );
    fx.expect(VIDEO, "setting.r_citadel_shadow_quality", "3");
    fx.expect(VIDEO, "setting.mat_vsync", "1");
    fx.expect(MACHINE, "fps_max", "240");
    assert_eq!(fx.detail(&fx.main).performance, detail.performance);
}

#[test]
fn a_profile_keeps_its_own_options_and_another_is_left_alone() {
    let fx = Fixture::new();
    let fov = |fov| DeadlockGameplayConfig {
        camera_fov: Some(fov),
        ..Default::default()
    };
    let second = fx.create("Second");
    fx.gameplay(&fov(100));
    fx.set(USER, "citadel_camera_hero_fov", "105");
    fx.set(USER_CLOUD, "citadel_camera_hero_fov", "105");
    let library = fx.switch(&second);
    assert_eq!(library.kept_edits, None);
    assert_eq!(
        fx.detail(&second).gameplay,
        DeadlockGameplayConfig::default()
    );
    // Second has nothing to say about it, so the choice in the game stays.
    fx.expect(USER, "citadel_camera_hero_fov", "105");
    fx.set(USER, "citadel_camera_hero_fov", "80");
    fx.switch(&fx.main);
    assert_eq!(fx.detail(&fx.main).gameplay, fov(105));
    for file in [USER, USER_CLOUD] {
        fx.expect(file, "citadel_camera_hero_fov", "105");
    }
}

#[test]
fn an_old_cloud_copy_is_no_choice() {
    let fx = Fixture::new();
    let config = DeadlockGameplayConfig {
        camera_fov: Some(100),
        ..Default::default()
    };
    fx.gameplay(&config);
    fx.set(USER_CLOUD, "citadel_camera_hero_fov", "90");
    assert_eq!(fx.detail(&fx.main).gameplay, config);
    fx.switch(&fx.main);
    fx.expect(USER_CLOUD, "citadel_camera_hero_fov", "100");
}

#[test]
fn an_option_in_two_files_takes_the_newest_value() {
    let fx = Fixture::new();
    let sensitivity = |value| DeadlockGameplayConfig {
        mouse_sensitivity: Some(value),
        ..Default::default()
    };
    fx.gameplay(&sensitivity(2.0));
    fx.set(USER, "sensitivity", "1.4");
    assert_eq!(fx.detail(&fx.main).gameplay, sensitivity(1.4));
    fx.set(HERO, "mouse_sensitivity", "1.7");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
    let file = fs::File::options().write(true).open(fx.path(HERO)).unwrap();
    file.set_modified(later).unwrap();
    assert_eq!(fx.detail(&fx.main).gameplay, sensitivity(1.7));
    fx.switch(&fx.main);
    fx.expect(USER, "sensitivity", "1.7");
    fx.expect(HERO, "mouse_sensitivity", "1.7");
}

#[test]
fn a_crosshair_changed_in_the_game_is_taken_over() {
    let fx = Fixture::new();
    let config = DeadlockCrosshairConfig {
        enabled: true,
        dot_size: 2,
        color: "#FF0000".into(),
        hit_marker_duration_ms: 250,
        ..Default::default()
    };
    fx.crosshair(&config);
    fx.set(HERO, "crosshair_dot_size", "3");
    fx.set(HERO, "crosshair_color_g", "128");
    fx.set(HERO, "crosshair_pip_opacity", "0.699999988");
    fx.set(MACHINE, "citadel_crosshair_hit_marker_duration", "0.1");
    let expected = DeadlockCrosshairConfig {
        dot_size: 3,
        color: "#FF8000".into(),
        pip_opacity_pct: 70,
        hit_marker_duration_ms: 100,
        ..config
    };
    assert_eq!(fx.detail(&fx.main).crosshair, expected);
    assert_eq!(fx.switch(&fx.main).kept_edits, None);
    assert_eq!(fx.detail(&fx.main).crosshair, expected);
    fx.expect(HERO, "crosshair_color_g", "128");
}

#[test]
fn a_value_no_setting_can_hold_is_left_alone_until_the_setting_changes() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    fx.set(MACHINE, "fps_max", "30");
    let library = fx.switch(&fx.main);
    let kept = library.kept_edits.unwrap();
    assert_eq!(kept.files, [ARCHIVE_FILE_NAME]);
    assert_eq!(kept.profile_name, "Main");
    fx.expect(MACHINE, "fps_max", "30");
    assert_eq!(fx.switch(&fx.main).kept_edits, None);
    fx.expect(MACHINE, "fps_max", "30");

    // It belongs to this profile only.
    let second = fx.create("Second");
    fx.switch(&second);
    fx.expect(MACHINE, "fps_max", "400");
    fx.switch(&fx.main);
    fx.expect(MACHINE, "fps_max", "30");

    let mut config = competitive();
    config.overrides.fps_max = Some(144);
    fx.perf(&config);
    fx.expect(MACHINE, "fps_max", "144");
    config.overrides.fps_max = None;
    fx.perf(&config);
    fx.expect(MACHINE, "fps_max", "1000");
}

#[test]
fn back_to_the_value_of_the_setting_ends_the_players_own() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    fx.set(MACHINE, "fps_max", "30");
    fx.switch(&fx.main);
    fx.set(MACHINE, "fps_max", "1000");
    fx.switch(&fx.main);
    fx.expect(MACHINE, "fps_max", "1000");
    let manifest = load_manifest(&fx.data_dir, &fx.main).unwrap();
    assert!(manifest.edits.own_values.is_empty());
}

#[test]
fn a_missing_line_is_written_again() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    let text = fx.text(MACHINE);
    let without: String = text
        .split_inclusive('\n')
        .filter(|line| !line.contains("fps_max"))
        .collect();
    fx.write(MACHINE, &without);
    assert_eq!(fx.detail(&fx.main).performance, competitive());
    fx.switch(&fx.main);
    fx.expect(MACHINE, "fps_max", "1000");
}

#[test]
fn video_settings_made_for_another_graphics_card_are_no_choice() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    fx.set(VIDEO, "DeviceID", "2");
    fx.set(VIDEO, "setting.r_citadel_shadow_quality", "3");
    assert_eq!(fx.detail(&fx.main).performance, competitive());
    fx.switch(&fx.main);
    fx.expect(VIDEO, "setting.r_citadel_shadow_quality", "1");
    // From now on it is the player's card.
    fx.set(VIDEO, "setting.r_citadel_shadow_quality", "3");
    let shown = fx.detail(&fx.main).performance;
    assert_eq!(shown.overrides.shadow_quality, Some(3));
}

#[test]
fn keys_bound_in_the_game_are_taken_over() {
    let fx = Fixture::new();
    let bind = |key: &str| DeadlockActionBind {
        key: key.into(),
        ..Default::default()
    };
    let config = DeadlockBindsConfig {
        actions: BTreeMap::from([("Reload".to_string(), bind("T"))]),
        ability_quick_cast_1: Some(1),
        console_binds: BTreeMap::from([
            ("F5".to_string(), "say hi".to_string()),
            ("F6".to_string(), "say bye".to_string()),
        ]),
        ..Default::default()
    };
    fx.binds(&config);
    let keys = fx.text(KEYS);
    fx.write(
        KEYS,
        &keys
            .replace("\"T\"", "\"MOUSE4\"")
            .replace("\"1\"", "\"3\""),
    );
    let console: String = fx
        .text(CONSOLE)
        .replace("say hi", "say hello")
        .split_inclusive('\n')
        .filter(|line| !line.contains("F6"))
        .collect();
    fx.write(CONSOLE, &console);

    let expected = DeadlockBindsConfig {
        actions: BTreeMap::from([("Reload".to_string(), bind("MOUSE4"))]),
        ability_quick_cast_1: Some(3),
        console_binds: BTreeMap::from([("F5".to_string(), "say hello".to_string())]),
        ..Default::default()
    };
    assert_eq!(fx.detail(&fx.main).binds, expected);
    // The page still has the old ones and adds one.
    let mut sent = config;
    sent.console_binds.insert("F8".into(), "say new".into());
    let detail = fx.binds(&sent);
    assert_eq!(detail.kept_edits, None);
    let mut expected = expected;
    expected.console_binds.insert("F8".into(), "say new".into());
    assert_eq!(detail.binds, expected);
    let console = fx.text(CONSOLE);
    assert!(console.contains("say hello") && !console.contains("F6"));
    assert!(fx.text(CONSOLE_CLOUD).contains("say hello"));
    fx.expect(MACHINE, "cl_citadel_quickcast_ability1", "3");
}

#[test]
fn a_mode_execs_does_not_know_is_left_to_the_game() {
    let fx = Fixture::new();
    fx.binds(&DeadlockBindsConfig {
        ability_quick_cast_1: Some(1),
        ..Default::default()
    });
    let keys = fx.text(KEYS);
    fx.write(KEYS, &keys.replace("\"1\"", "\"4\""));
    fx.switch(&fx.main);
    assert_eq!(fx.detail(&fx.main).binds, DeadlockBindsConfig::default());
    assert!(fx.text(KEYS).contains("\"4\""));
}

#[test]
fn health_numbers_changed_while_hp_bars_has_them_stay_changed() {
    let fx = Fixture::new();
    let mut manifest = load_manifest(&fx.data_dir, &fx.main).unwrap();
    manifest.hp_bars.enabled = true;
    save_manifest(&fx.data_dir, &manifest).unwrap();
    fx.switch(&fx.main);
    fx.expect(MACHINE, "citadel_unit_status_show_health_value", "true");
    fx.set(MACHINE, "citadel_unit_status_show_health_value", "false");
    fx.switch(&fx.main);
    fx.expect(MACHINE, "citadel_unit_status_show_health_value", "false");
}

#[test]
fn after_a_change_that_stopped_partway_nothing_counts_as_a_choice() {
    let fx = Fixture::new();
    fx.perf(&competitive());
    fx.set(MACHINE, "fps_max", "240");
    note_change(&fx.data_dir, &fx.root, &fx.main).unwrap();
    assert_eq!(fx.detail(&fx.main).performance, competitive());
    fx.switch(&fx.main);
    fx.expect(MACHINE, "fps_max", "1000");
    assert_eq!(unfinished_change(&fx.data_dir, &fx.root), None);
}

#[test]
fn records_of_an_older_execs_still_count() {
    let fx = Fixture::new();
    let mut perf = competitive();
    perf.overrides.fps_max = Some(240);
    fx.perf(&perf);
    fx.older_records();

    fx.set(MACHINE, "fps_max", "144");
    fx.set(VIDEO, "setting.r_fullscreen_gamma", "2.200000");
    let shown = fx.detail(&fx.main).performance;
    assert_eq!(shown.overrides.fps_max, Some(144));
    fx.switch(&fx.main);
    fx.expect(MACHINE, "fps_max", "144");
    fx.expect(VIDEO, "setting.r_fullscreen_gamma", "2.200000");
}

#[test]
fn a_new_video_file_is_no_choice_for_an_older_record_either() {
    let fx = Fixture::new();
    let new_file = fx.text(VIDEO);
    fx.perf(&competitive());
    fx.older_records();
    let written = fx.text(VIDEO);
    assert_ne!(written, new_file);

    fx.write(VIDEO, &new_file);
    assert_eq!(fx.detail(&fx.main).performance, competitive());
    fx.switch(&fx.main);
    fx.expect(VIDEO, "setting.r_citadel_shadow_quality", "1");
}
