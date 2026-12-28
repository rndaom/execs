//! The commands behind Files, Mods and Launch, run on a made-up Deadlock.
//!
//! Commands find the player's folders through the environment, so they run in a
//! process of their own whose home folder is a temporary one.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use execs_core::deadlock::DeadlockGameinfoState;
use execs_core::{DeadlockModSource, DeadlockProfileDetail};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::deadlock::{
    create_deadlock_profile, get_deadlock_profile_detail, repair_deadlock_gameinfo,
    save_deadlock_cfg_file, take_in_deadlock_edits,
};
use super::finder::{confirm_deadlock_root, ready_deadlock};
use crate::WriteGate;

const HOME: &str = "EXECS_TEST_DEADLOCK_HOME";
const ADDONS: &str = "citadel/addons";

/// Deadlock's own files by version, with the checksums Steam lists for them.
const VERSIONS: [(&str, &str, [u8; 20], [u8; 20]); 3] = [
    (
        "A",
        "1",
        [
            0x06, 0x24, 0x2e, 0x19, 0xd6, 0xb0, 0xa8, 0x04, 0x2d, 0x41, 0x28, 0xe9, 0x9e, 0xba,
            0xa3, 0x84, 0x2c, 0x4e, 0x98, 0x82,
        ],
        [
            0xbc, 0x5f, 0x64, 0x8d, 0x51, 0x6d, 0x34, 0xf9, 0x42, 0x8c, 0xe0, 0x6c, 0x26, 0x3a,
            0x9c, 0x86, 0xae, 0xd5, 0x19, 0x27,
        ],
    ),
    (
        "B",
        "3",
        [
            0x87, 0x1f, 0x5d, 0xfa, 0x93, 0xaa, 0x6b, 0x12, 0x5f, 0x36, 0x19, 0xd7, 0x64, 0x8e,
            0x13, 0xcf, 0x66, 0xbc, 0xd8, 0x81,
        ],
        [
            0x38, 0x79, 0xbc, 0x9e, 0xaa, 0x82, 0x1c, 0x7a, 0x90, 0x2b, 0xa4, 0xff, 0xe6, 0x77,
            0xf2, 0x29, 0xb6, 0xed, 0x7d, 0xb0,
        ],
    ),
    (
        "C",
        "3",
        [
            0x3a, 0x20, 0x79, 0xc6, 0xf1, 0xbf, 0xd0, 0x77, 0x30, 0x38, 0x6c, 0xc2, 0x78, 0x10,
            0x0f, 0xad, 0xbe, 0x47, 0x8f, 0xda,
        ],
        [
            0x98, 0x42, 0x56, 0xd3, 0x3a, 0xc1, 0xf3, 0x7d, 0xde, 0xe4, 0xad, 0x72, 0x06, 0x00,
            0xbd, 0x8d, 0x69, 0x1b, 0xd5, 0x43,
        ],
    ),
];

fn own_file(pgi: &str, width: &str) -> String {
    format!(
        "\"GameInfo\"\n{{\n\tPGIVersion \"{pgi}\"\n\tFileSystem\n\t{{\n\t\tSearchPaths\n\t\t{{\n\t\t\tGame\tcitadel\n\t\t\tGame\tcore\n\t\t}}\n\t}}\n\tConVars\n\t{{\n\t\t\"cl_wide\" \"{width}\"\n\t\t\"rate\" \"786432\"\n\t}}\n}}\n"
    )
}

fn steam_inf(version: usize) -> String {
    format!("ClientVersion={version}\nProductName=citadel\nappID=1422450\n")
}

struct Game {
    steam: PathBuf,
    root: PathBuf,
}

impl Game {
    /// Has Steam install a version.
    fn install(&self, version: usize) {
        let (pgi, width, gameinfo_sum, inf_sum) = VERSIONS[version - 1];
        let citadel = self.root.join("game/citadel");
        fs::create_dir_all(citadel.join("addons")).unwrap();
        fs::create_dir_all(citadel.join("cfg")).unwrap();
        fs::write(citadel.join("steam.inf"), steam_inf(version)).unwrap();
        fs::write(citadel.join("gameinfo.gi"), own_file(pgi, width)).unwrap();

        let field =
            |number: u8, value: &[u8]| [&[number << 3 | 2, value.len() as u8][..], value].concat();
        let file =
            |name: &str, sum: &[u8]| field(1, &[field(1, name.as_bytes()), field(5, sum)].concat());
        let list = [
            file("game\\citadel\\gameinfo.gi", &gameinfo_sum),
            file("game\\citadel\\steam.inf", &inf_sum),
        ]
        .concat();
        // The names are readable: field 4 says whether they are encrypted.
        let about = vec![4 << 3, 0];
        let mut bytes = Vec::new();
        for (magic, part) in [
            (0x71F6_17D0_u32, list),
            (0x1F48_12BE, about),
            (0x1B81_B817, Vec::new()),
        ] {
            bytes.extend(magic.to_le_bytes());
            bytes.extend((part.len() as u32).to_le_bytes());
            bytes.extend(part);
        }
        bytes.extend(0x32C4_15AB_u32.to_le_bytes());
        let lists = self.steam.join("depotcache");
        fs::create_dir_all(&lists).unwrap();
        fs::write(lists.join(format!("1422456_{version}.manifest")), bytes).unwrap();
        self.set_state(version, 4);
    }

    fn set_state(&self, version: usize, flags: u32) {
        let text = format!(
            "\"AppState\"\n{{\n\t\"appid\"\t\"1422450\"\n\t\"StateFlags\"\t\"{flags}\"\n\t\"InstalledDepots\"\n\t{{\n\t\t\"1422456\"\n\t\t{{\n\t\t\t\"manifest\"\t\"{version}\"\n\t\t}}\n\t}}\n}}\n"
        );
        fs::write(self.steam.join("steamapps/appmanifest_1422450.acf"), text).unwrap();
    }

    fn gameinfo(&self) -> String {
        fs::read_to_string(self.root.join("game/citadel/gameinfo.gi")).unwrap()
    }
}

fn detail() -> DeadlockProfileDetail {
    block_on(get_deadlock_profile_detail()).unwrap().unwrap()
}

#[test]
fn an_edited_gameinfo_goes_through_files_updates_repair_and_launch() {
    if let Some(home) = std::env::var_os(HOME) {
        return in_made_up_home(Path::new(&home));
    }
    let home = std::env::temp_dir().join(format!(
        "execs-deadlock-commands-{}",
        execs_core::hash::random_token()
    ));
    fs::create_dir_all(&home).unwrap();
    let name =
        "commands::deadlock_tests::an_edited_gameinfo_goes_through_files_updates_repair_and_launch";
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", name, "--nocapture"]).env_clear();
    for kept in ["PATH", "LD_LIBRARY_PATH"] {
        command.envs(std::env::var_os(kept).map(|value| (kept, value)));
    }
    let output = command
        .env("HOME", &home)
        .env(HOME, &home)
        .output()
        .unwrap();
    fs::remove_dir_all(&home).unwrap();
    let said = String::from_utf8_lossy(&output.stdout);
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success() && said.contains("1 passed"),
        "{said}\n{errors}"
    );
}

fn in_made_up_home(home: &Path) {
    let steam = home.join(".local/share/Steam");
    let root = steam.join("steamapps/common/Deadlock");
    fs::create_dir_all(&root).unwrap();
    let data_dir = execs_core::try_execs_data_dir().unwrap();
    assert!(data_dir.starts_with(home));
    let home = fs::canonicalize(home).unwrap();
    let found = execs_core::discover_steam_roots();
    assert!(!found.is_empty() && found.iter().all(|path| path.starts_with(&home)));
    // The commands refuse to write while someone plays on this computer.
    if execs_core::refuse_if_deadlock_running().is_err() {
        return;
    }

    let game = Game { steam, root };
    game.install(1);
    let app = tauri::test::mock_app();
    app.manage(WriteGate::new());
    let gate = || app.state::<WriteGate>();
    let path = game.root.to_string_lossy().into_owned();
    block_on(confirm_deadlock_root(gate(), path)).unwrap();
    let library = block_on(create_deadlock_profile(gate(), "Main".into(), true)).unwrap();
    let id = library.active_profile_id.unwrap();
    let asset = ("models/hero.vmdl_c".to_string(), b"A".to_vec());
    let bytes = execs_core::vpk::write_vpk_v2(&BTreeMap::from([asset]));
    let source = DeadlockModSource::External;
    execs_core::install_deadlock_mod_bytes(&game.root, &id, "a.vpk", &bytes, source).unwrap();
    assert!(game.gameinfo().contains(ADDONS));

    // Changed by hand, then something else is saved in execs.
    let edited = game
        .gameinfo()
        .replace("\"rate\" \"786432\"", "\"rate\" \"800000\"");
    fs::write(game.root.join("game/citadel/gameinfo.gi"), &edited).unwrap();
    let save = |path: &str, text: &str| {
        block_on(save_deadlock_cfg_file(
            gate(),
            path.into(),
            text.into(),
            id.clone(),
        ))
    };
    let files = save("autoexec.cfg", "fps_max 240\n").unwrap();
    assert_eq!(files[0].path, "gameinfo.gi");
    assert!(files[0].text.contains("\"rate\" \"800000\""));
    assert_eq!(detail().gameinfo.state, DeadlockGameinfoState::Yours);
    assert!(game.gameinfo().contains(ADDONS));

    // Changed in Files.
    let typed = files[0]
        .text
        .replace("\"cl_wide\" \"1\"", "\"cl_wide\" \"7\"");
    save("gameinfo.gi", &typed).unwrap();
    assert!(game.gameinfo().contains("\"cl_wide\" \"7\""));
    let refused = save("gameinfo.gi", "\"GameInfo\" {").unwrap_err();
    assert!(!refused.message.is_empty());
    assert!(game.gameinfo().contains("\"cl_wide\" \"7\""));

    // Changed in another program, and nothing else is changed in execs before the update.
    let edited = game
        .gameinfo()
        .replace("\"rate\" \"800000\"", "\"rate\" \"900000\"");
    fs::write(game.root.join("game/citadel/gameinfo.gi"), &edited).unwrap();
    let take_in = |id: &str| block_on(take_in_deadlock_edits(gate(), id.into()));
    assert!(take_in("another").is_err());
    assert_eq!(take_in(&id).unwrap().unwrap().files, ["gameinfo.gi"]);
    assert_eq!(take_in(&id).unwrap(), None);
    assert_eq!(game.gameinfo(), edited);

    // The update takes the mods and all changes out, and has its own width.
    game.install(2);
    let shown = detail().gameinfo;
    assert_eq!(shown.state, DeadlockGameinfoState::Updated);
    assert!(shown.mods_off && shown.replaced && !shown.updating);
    let repaired = block_on(repair_deadlock_gameinfo(gate(), id.clone())).unwrap();
    assert!(!repaired.gameinfo.mods_off && !repaired.gameinfo.replaced);
    let left: Vec<_> = repaired
        .gameinfo
        .changes
        .iter()
        .map(|c| c.key.as_str())
        .collect();
    assert_eq!(left, ["cl_wide"]);
    let live = game.gameinfo();
    assert!(live.contains(ADDONS) && live.contains("\"rate\" \"900000\""));
    assert!(live.contains("\"cl_wide\" \"3\"") && live.contains("PGIVersion \"B\""));

    // Another one, and the next thing the player does is Launch.
    game.install(3);
    game.set_state(3, 1_048_582);
    let own = game.gameinfo();
    block_on(ready_deadlock()).unwrap();
    assert_eq!(game.gameinfo(), own);
    game.set_state(3, 4);
    block_on(ready_deadlock()).unwrap();
    let live = game.gameinfo();
    assert!(live.contains(ADDONS) && live.contains("\"rate\" \"900000\""));
    assert!(live.contains("PGIVersion \"C\""));
    assert!(!detail().gameinfo.replaced);
}
