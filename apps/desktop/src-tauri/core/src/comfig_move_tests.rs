use super::*;
use crate::absorb::{absorb_packs_to, PackChoice};
use crate::profile::{
    load_library_from, recover_all_profile_mutations_to, save_current_as_to,
    with_profile_process_sampler, SaveCurrentOptions,
};
use crate::restore_points::{create_restore_point, restore_restore_point};
use crate::vpk::write_vpk_v1;
use std::sync::atomic::{AtomicUsize, Ordering};

const HUD: &str = "tf/custom/hud/info.vdf";

fn tf2_process() -> String {
    if cfg!(windows) {
        "tf_win64.exe".into()
    } else {
        "tf_linux64".into()
    }
}

fn base() -> Vec<u8> {
    write_vpk_v1(&BTreeMap::from([
        (
            "cfg/autoexec.cfg".into(),
            b"exec comfig/comfig.cfg;exec overrides/setup_hook.cfg;preset;exec overrides/modules.cfg;outlines;lod;exec overrides/autoexec.cfg\n".to_vec(),
        ),
        (
            "cfg/comfig/comfig.cfg".into(),
            br#"mp_decals 1
rate 262144
fov_desired 90
cl_interp_ratio 2
alias outlines
alias lod
alias outlines=off"alias outlines glow_outline_effect_enable 0"
alias preset=high"alias preset exec presets/high.cfg"
alias preset=low"alias preset exec presets/low.cfg"
alias lod=low"alias lod r_rootlod 2"
alias spectate"cmd spectate"
alias snapshot_high"cl_interp .03;mat_picmip 2"
alias game_overrides_c"exec overrides/game_overrides.cfg"
"#
            .to_vec(),
        ),
        (
            "cfg/presets/high.cfg".into(),
            b"mat_picmip -1\nr_rootlod 0\nmat_hdr_level 2\n".to_vec(),
        ),
        (
            "cfg/presets/low.cfg".into(),
            b"mat_picmip 2\nr_rootlod 2\nmat_hdr_level 0\n".to_vec(),
        ),
        (
            "cfg/scout.cfg".into(),
            b"exec overrides/scout.cfg\n".to_vec(),
        ),
        (
            "cfg/spy.cfg".into(),
            b"cl_interp .015;cl_interp_ratio 1\nexec overrides/spy.cfg\n".to_vec(),
        ),
    ]))
}

struct Game {
    dir: PathBuf,
    root: PathBuf,
    profiles: PathBuf,
    data: PathBuf,
    base: Vec<u8>,
}

impl Drop for Game {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

type Tree = BTreeMap<String, Vec<u8>>;

fn tree(dir: &Path) -> Tree {
    fn walk(dir: &Path, root: &Path, out: &mut Tree) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, root, out);
            } else {
                let rel = path.strip_prefix(root).unwrap().to_string_lossy();
                out.insert(rel.replace('\\', "/"), fs::read(&path).unwrap());
            }
        }
    }
    let mut out = Tree::new();
    walk(dir, dir, &mut out);
    out
}

impl Game {
    fn new(files: &[(&str, &str)]) -> Self {
        Self::with_launch(files, "-novid")
    }

    fn with_launch(files: &[(&str, &str)], launch: &str) -> Self {
        let game = Self::unsaved(files);
        game.save(launch);
        game
    }

    /// Already on mastercomfig when execs first saves it.
    fn with_base(files: &[(&str, &str)]) -> Self {
        let game = Self::unsaved(files);
        game.write(BASE_VPK, &game.base);
        game.save("-novid");
        game
    }

    fn unsaved(files: &[(&str, &str)]) -> Self {
        let dir = crate::test_temp_dir();
        let game = Self {
            root: dir.join("Team Fortress 2"),
            data: dir.join("data"),
            profiles: dir.join("data/profiles"),
            base: base(),
            dir,
        };
        game.write("tf/steam.inf", "appID=440\n");
        game.write("tf/cfg/config.cfg", "bind \"w\" \"+forward\"\n");
        for (path, text) in files {
            game.write(path, text);
        }
        game
    }

    fn save(&self, launch: &str) {
        save_current_as_to(
            &self.profiles,
            &self.root,
            "Main",
            ["not-running"],
            SaveCurrentOptions {
                launch_options: Some(launch),
                cloud_config: None,
            },
        )
        .unwrap();
    }

    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let path = self.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn live(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.root.join(path)).ok()
    }

    fn with<T>(&self, running: &[&str], run: impl FnOnce(&MoveContext<'_>) -> T) -> T {
        let running: Vec<String> = running.iter().map(ToString::to_string).collect();
        run(&MoveContext {
            profiles_dir: &self.profiles,
            data_dir: &self.data,
            tf2_root: &self.root,
            running: &running,
            absorb: AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        })
    }

    fn enter(&self) -> Result<ComfigMove, ProfileError> {
        self.with(&["not-running"], |context| self.enter_with(context))
    }

    fn enter_with(&self, context: &MoveContext<'_>) -> Result<ComfigMove, ProfileError> {
        let release = ComfigRelease {
            version: "9.100.1".into(),
            packages: BTreeMap::from([(BASE_VPK.into(), sha256_hex(&self.base))]),
        };
        move_to_comfig_to(
            context,
            ComfigPreset::High,
            &[(BASE_VPK.into(), self.base.clone())],
            &release,
        )
    }

    fn leave(&self) -> Result<ComfigMove, ProfileError> {
        self.with(&["not-running"], leave_comfig_to)
    }

    fn preset(&self, preset: ComfigPreset) {
        crate::comfig::write_comfig_preset_to(
            &self.profiles,
            &self.root,
            &self.manifest().id,
            preset,
            ["not-running"],
        )
        .unwrap();
    }

    fn modules(&self, modules: &[(&str, &str)]) {
        let modules = modules
            .iter()
            .map(|(name, level)| (name.to_string(), level.to_string()))
            .collect();
        crate::comfig::write_comfig_modules_to(
            &self.profiles,
            &self.root,
            &self.manifest().id,
            &modules,
            ["not-running"],
        )
        .unwrap();
    }

    fn undo(&self, done: &ComfigMove) -> Result<ProfileDetail, ProfileError> {
        self.with(&["not-running"], |context| {
            undo_comfig_move_to(context, &done.restore_point.id, &done.revision)
        })
    }

    fn manifest(&self) -> ProfileManifest {
        let library = load_library_from(&self.profiles, Some(&self.root)).unwrap();
        load_manifest(&self.profiles, &library.active_profile_id.unwrap()).unwrap()
    }

    /// The game folder with the profile's own bytes, which must always agree.
    fn state(&self) -> (Tree, String) {
        let manifest = self.manifest();
        let live = tree(&self.root);
        for file in &manifest.files {
            assert_eq!(
                live.get(&file.path).map(|bytes| sha256_hex(bytes)),
                Some(file.sha256.clone()),
                "{} differs from the game's",
                file.path
            );
            let saved = manifest_source_path(&self.profiles, &manifest.id, file).unwrap();
            assert_eq!(crate::hash::sha256_file(&saved).unwrap(), file.sha256);
        }
        let known: BTreeSet<&str> = manifest
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        for path in live.keys().filter(|path| *path != "tf/steam.inf") {
            assert!(
                known.contains(path.as_str()),
                "{path} is not in the profile"
            );
        }
        (live, manifest.launch_options)
    }

    fn points(&self) -> usize {
        list_restore_points(&self.data).unwrap().points.len()
    }
}

fn message(result: Result<ComfigMove, ProfileError>) -> String {
    let err = result.unwrap_err();
    assert_eq!(err.code(), "ComfigMoveRefused", "{}", err.message());
    err.message()
}

const SETUP: &[(&str, &str)] = &[
    (
        "tf/cfg/autoexec.cfg",
        "// mine\r\nexec execs_binds // execs:managed\r\nexec execs_gameplay // execs:managed\r\nexec execs_hud_minmode // execs:managed\r\nexec practice\r\nbind p \"exec autoexec; say exec scout\"\r\n",
    ),
    ("tf/cfg/scout.cfg", "exec reset\nviewmodel_fov 80\n"),
    ("tf/cfg/reset.cfg", "exec autoexec.cfg\n"),
    ("tf/cfg/practice.cfg", "alias jump \"exec soldier\"\n"),
    ("tf/cfg/execs_binds.cfg", "bind w +forward\n"),
    ("tf/cfg/execs_gameplay.cfg", "fov_desired 90\n"),
    ("tf/cfg/execs_preload.cfg", "map itemtest\n"),
    ("tf/cfg/execs_hud_minmode.cfg", "cl_hud_minmode 1\n"),
    (HUD, "\"hud\"\n{\n\t\"ui_version\"\t\"3\"\n}\n"),
    ("tf/custom/hud/cfg/hud_colors.cfg", "echo hud\n"),
    ("tf/custom/skin/materials/skin.vmt", "skin\n"),
];

#[test]
fn a_whole_setup_moves_to_mastercomfig_and_back_unchanged() {
    let game = Game::with_launch(SETUP, "-novid +exec execs_preload -high");
    let before = game.state();
    let done = game.enter().unwrap();
    game.state();

    assert_eq!(done.detail.layer, CfgLayer::Comfig);
    assert_eq!(done.restore_point.label.as_deref(), Some(BEFORE_MOVE));
    assert_eq!(
        done.detail.launch_options,
        "-novid +exec overrides/execs_preload -high"
    );
    assert!(game.manifest().launch_sync_pending);
    assert_eq!(
        game.live("tf/cfg/overrides/setup_hook.cfg").unwrap(),
        "preset=high\n"
    );
    assert_eq!(
        game.live("tf/cfg/overrides/autoexec.cfg").unwrap(),
        "// mine\r\nexec overrides/execs_binds // execs:managed\r\nexec overrides/execs_gameplay // execs:managed\r\nexec overrides/execs_hud_minmode // execs:managed\r\nexec practice\r\nbind p \"exec overrides/autoexec; say exec scout\"\r\n"
    );
    assert_eq!(
        game.live("tf/cfg/overrides/scout.cfg").unwrap(),
        "exec reset\nviewmodel_fov 80\n"
    );
    assert_eq!(
        game.live("tf/cfg/reset.cfg").unwrap(),
        "exec overrides/autoexec.cfg\n"
    );
    assert_eq!(game.live("tf/cfg/autoexec.cfg"), None);
    for path in [
        HUD,
        "tf/custom/hud/cfg/hud_colors.cfg",
        "tf/custom/skin/materials/skin.vmt",
    ] {
        assert_eq!(game.live(path).unwrap().as_bytes(), before.0[path]);
    }
    // The panels keep writing where the settings now live.
    let id = game.manifest().id;
    crate::apply::write_managed_cfg_to(
        &game.profiles,
        &game.root,
        &id,
        "tf/cfg/overrides/execs_gameplay.cfg",
        b"fov_desired 90\n",
        ["not-running"],
    )
    .unwrap();

    let back = game.leave().unwrap();
    assert_eq!(back.detail.layer, CfgLayer::Vanilla);
    assert_eq!(back.restore_point.label.as_deref(), Some(BEFORE_LEAVE));
    assert_eq!(game.state(), before);
    assert_eq!(game.manifest().comfig_release, None);
}

#[test]
fn undo_takes_each_move_back_exactly() {
    let game = Game::with_launch(SETUP, "-novid +exec execs_preload");
    let before = game.state();
    let done = game.enter().unwrap();
    let after = game.state();

    // Another preset is no reason to refuse.
    let id = game.manifest().id;
    crate::comfig::write_comfig_preset_to(
        &game.profiles,
        &game.root,
        &id,
        ComfigPreset::Ultra,
        ["not-running"],
    )
    .unwrap();
    assert_eq!(game.undo(&done).unwrap().layer, CfgLayer::Vanilla);
    assert_eq!(game.state(), before);

    game.enter().unwrap();
    assert_eq!(game.state(), after);
    let release = game.manifest().comfig_release;
    let left = game.leave().unwrap();
    assert_eq!(game.undo(&left).unwrap().layer, CfgLayer::Comfig);
    assert_eq!(game.state(), after);
    assert_eq!(game.manifest().comfig_release, release);
}

/// A setting saved and undone leaves an empty file, the line that runs it, or
/// the same lines in another order. None of that is a change.
#[test]
fn undo_still_works_after_another_change_was_undone() {
    const GAMEPLAY: &str = "tf/cfg/overrides/execs_gameplay.cfg";
    const BINDS: &str = "tf/cfg/overrides/execs_binds.cfg";
    const AUTOEXEC: &str = "tf/cfg/overrides/autoexec.cfg";
    let undone = |files: &[(&str, &str)], changes: &[(&str, &str)]| {
        let game = Game::new(files);
        let before = game.state();
        let done = game.enter().unwrap();
        for (path, text) in changes {
            game.write(path, text);
        }
        let result = game.undo(&done).map(|_| ());
        assert!(result.is_err() || game.state() == before, "{changes:?}");
        result
    };
    let runs = "exec overrides/execs_gameplay // execs:managed\n";
    let new = &[("tf/cfg/scout.cfg", "echo scout\n")][..];
    for changes in [
        vec![(GAMEPLAY, ""), (AUTOEXEC, runs)],
        vec![(BINDS, "// execs binds — managed, do not edit by hand\n")],
    ] {
        undone(new, &changes).unwrap();
    }
    for changes in [
        vec![(GAMEPLAY, "cl_autoreload 1\n")],
        vec![(GAMEPLAY, "// mine\n")],
        vec![(AUTOEXEC, "echo mine\n")],
        vec![(AUTOEXEC, "exec overrides/mine // execs:managed\n")],
    ] {
        undone(new, &changes).unwrap_err();
    }

    let gameplay = "fov_desired 90\ncl_autoreload 0\necho one\necho two\n";
    let binds = "bind f \"slot1\"\nbind g slot2 // execs:custom-bind\n";
    let saved = &[
        (
            "tf/cfg/autoexec.cfg",
            "exec execs_gameplay // execs:managed\n",
        ),
        ("tf/cfg/execs_gameplay.cfg", gameplay),
        ("tf/cfg/execs_binds.cfg", binds),
    ][..];
    for (path, text) in [
        (
            GAMEPLAY,
            "echo one\necho two\ncl_autoreload 0\nfov_desired \"90\"\n",
        ),
        (
            GAMEPLAY,
            "fov_desired 70\ncl_autoreload 0\nfov_desired 90\necho one\necho two\n",
        ),
        (BINDS, "bind g slot2 // execs:custom-bind\nbind F slot1\n"),
    ] {
        undone(saved, &[(path, text)]).unwrap();
    }
    for (path, text) in [
        (
            GAMEPLAY,
            "fov_desired 90\ncl_autoreload 1\necho one\necho two\n",
        ),
        (
            GAMEPLAY,
            "fov_desired 90\ncl_autoreload 0\necho two\necho one\n",
        ),
        (GAMEPLAY, "cl_autoreload 0\necho one\necho two\n"),
        (GAMEPLAY, ""),
        (BINDS, "bind f slot1\nbind g slot2\n"),
        (
            BINDS,
            "bind f slot1; echo hi\nbind g slot2 // execs:custom-bind\n",
        ),
        (AUTOEXEC, "echo off\n"),
    ] {
        undone(saved, &[(path, text)]).unwrap_err();
    }
}

#[test]
fn undo_refuses_once_a_cfg_changed_and_the_restore_point_still_restores() {
    let game = Game::new(SETUP);
    let done = game.enter().unwrap();
    game.write("tf/cfg/overrides/scout.cfg", "echo new\n");
    let err = game.undo(&done).unwrap_err();
    assert_eq!(err.code(), "ProfileChanged");
    assert!(err.message().contains(BEFORE_MOVE));
    assert_eq!(
        game.live("tf/cfg/overrides/scout.cfg").unwrap(),
        "echo new\n"
    );

    let library = restore_restore_point(
        &game.profiles,
        &game.data,
        &game.root,
        &done.restore_point.id,
        "Main before",
        ["not-running"],
    )
    .unwrap();
    let copy = library
        .profiles
        .iter()
        .find(|entry| entry.name == "Main before")
        .unwrap();
    let copy = load_manifest(&game.profiles, &copy.id).unwrap();
    assert_eq!(
        cfg_layer_from_manifest(&game.profiles, &copy).unwrap(),
        CfgLayer::Vanilla
    );
    assert!(copy
        .files
        .iter()
        .any(|file| file.path == "tf/cfg/scout.cfg"));
}

#[test]
fn leftovers_of_an_older_setup_stay_asleep() {
    let game = Game::new(&[
        (
            "tf/cfg/autoexec.cfg",
            "exec execs_gameplay // execs:managed\nexec overrides/mine\n",
        ),
        ("tf/cfg/execs_gameplay.cfg", "fov_desired 90\n"),
        (
            "tf/cfg/overrides/autoexec.cfg",
            "exec overrides/execs_gameplay // execs:managed\n",
        ),
        ("tf/cfg/overrides/execs_gameplay.cfg", "fov_desired 75\n"),
        ("tf/cfg/overrides/modules.cfg", "shadows=off\n"),
        ("tf/cfg/overrides/spy.cfg", "echo old spy\n"),
        ("tf/cfg/overrides/mine.cfg", "echo mine\n"),
    ]);
    let before = game.state();
    game.enter().unwrap();
    game.state();
    assert_eq!(
        game.live("tf/cfg/overrides/autoexec.cfg").unwrap(),
        "exec overrides/execs_gameplay // execs:managed\nexec overrides/mine\n"
    );
    assert_eq!(
        game.live("tf/cfg/overrides/execs_gameplay.cfg").unwrap(),
        "fov_desired 90\n"
    );
    assert_eq!(game.live("tf/cfg/overrides/modules.cfg"), None);
    assert_eq!(game.live("tf/cfg/overrides/spy.cfg"), None);
    assert_eq!(
        game.live("tf/cfg/overrides/unused/spy.cfg").unwrap(),
        "echo old spy\n"
    );
    assert_eq!(
        game.live("tf/cfg/overrides/unused/autoexec.cfg").unwrap(),
        "exec overrides/unused/execs_gameplay // execs:managed\n"
    );
    game.leave().unwrap();
    assert_eq!(game.state(), before);
}

#[test]
fn leaving_keeps_edits_and_hides_cfgs_that_ran_nothing() {
    let game = Game::new(&[("tf/cfg/autoexec.cfg", "exec mine\n")]);
    game.enter().unwrap();
    game.write(
        "tf/cfg/overrides/autoexec.cfg",
        "exec mine\nexec overrides/new\n",
    );
    game.write(
        "tf/cfg/overrides/new.cfg",
        "exec overrides/medic\nspectate\n",
    );
    game.write("tf/cfg/overrides/medic.cfg", "echo medic\n");
    game.write("tf/cfg/overrides/modules.cfg", "shadows=off\n");
    // mastercomfig's own soldier.cfg hides this one.
    game.write("tf/cfg/soldier.cfg", "echo hidden\n");
    game.leave().unwrap();
    game.state();
    assert_eq!(
        game.live("tf/cfg/autoexec.cfg").unwrap(),
        "exec mine\nexec overrides/new\n"
    );
    assert_eq!(
        game.live("tf/cfg/overrides/new.cfg").unwrap(),
        "exec medic\nspectate\n"
    );
    assert_eq!(game.live("tf/cfg/medic.cfg").unwrap(), "echo medic\n");
    assert_eq!(game.live("tf/cfg/soldier.cfg"), None);
    assert_eq!(
        game.live("tf/cfg/unused/soldier.cfg").unwrap(),
        "echo hidden\n"
    );
    assert_eq!(game.live("tf/cfg/overrides/modules.cfg"), None);
    assert_eq!(game.live("tf/cfg/overrides/setup_hook.cfg"), None);
}

/// Move in, play with what TF2 then saves, and move out again.
fn played(before: &str, saved: &str) -> String {
    let game = Game::new(&[("tf/cfg/config.cfg", before)]);
    game.enter().unwrap();
    assert_eq!(game.live(CONFIG_CFG).unwrap(), before);
    game.write(CONFIG_CFG, saved);
    game.leave().unwrap();
    game.state();
    assert_eq!(game.manifest().before_comfig, None);
    game.live(CONFIG_CFG).unwrap()
}

#[test]
fn leaving_puts_back_only_what_mastercomfig_set() {
    assert_eq!(
        played(
            "bind \"p\" \"slot1\"\r\nrate \"80000\"\r\nmat_picmip \"1\"\r\nglow_outline_effect_enable \"1\"\r\nviewmodel_fov \"70\"\r\nvolume \"0.5\"\r\n",
            // The other presets set mat_picmip 2, and glow_outline_effect_enable 0
            // needs a module, so both are the player's.
            "bind \"p\" \"slot2\"\r\nrate \"262144\"\r\nmat_picmip \"2\"\r\nglow_outline_effect_enable \"0\"\r\nvolume \"0.25\"\r\nmat_hdr_level \"2.000\"\r\ncl_interp \"0.1\"\r\n",
        ),
        "bind \"p\" \"slot2\"\r\nrate \"80000\"\r\nmat_picmip \"2\"\r\nglow_outline_effect_enable \"0\"\r\nvolume \"0.25\"\r\ncl_interp \"0.1\"\r\n"
    );
    // TF2 didn't run, or saved nothing new.
    let same = "rate \"262144\"\nmat_picmip \"-1\"\nr_rootlod \"1\"\n";
    assert_eq!(played(same, same), same);
}

/// TF2 leaves a setting out of `config.cfg` while it is at its default, and
/// High's `r_rootlod 0` is the default.
#[test]
fn settings_mastercomfig_put_at_their_default_come_back() {
    assert_eq!(
        played(
            "cfgver \"1\"\nr_rootlod \"2\"\nmat_picmip \"2\"\nvolume \"0.5\"",
            "cfgver \"1\"\nmat_picmip \"-1\"",
        ),
        "cfgver \"1\"\nmat_picmip \"2\"\nr_rootlod \"2\"\n"
    );
}

#[test]
fn settings_of_every_class_and_of_the_panels_come_back() {
    assert_eq!(
        played(
            "cl_interp \"0.05\"\nfov_desired \"75\"\n",
            "cl_interp \".015\"\ncl_interp_ratio \"1\"\nfov_desired \"90\"\n",
        ),
        "cl_interp \"0.05\"\nfov_desired \"75\"\n"
    );
    // The autoexec's value counts too: any class could have been last.
    assert_eq!(played("", "cl_interp_ratio \"2\"\n"), "");
}

#[test]
fn passwords_are_not_remembered() {
    let game = Game::new(&[(
        "tf/cfg/config.cfg",
        "password \"hunter2\"\nrate \"80000\"\n",
    )]);
    game.enter().unwrap();
    let remembered = format!("{:?}", game.manifest().before_comfig.unwrap());
    assert!(remembered.contains("80000") && !remembered.contains("hunter2"));
}

/// What was set last counts, however the preset, modules or packages changed
/// between or after the sessions.
#[test]
fn values_from_an_earlier_choice_still_go_back() {
    let before =
        "mat_picmip \"1\"\nr_rootlod \"1\"\nglow_outline_effect_enable \"1\"\nmat_newthing \"5\"\n";
    let fresh = || {
        let game = Game::new(&[("tf/cfg/config.cfg", before)]);
        game.enter().unwrap();
        game
    };
    let assert_back = |game: &Game| {
        game.leave().unwrap();
        game.state();
        let lines: BTreeSet<String> = game
            .live(CONFIG_CFG)
            .unwrap()
            .lines()
            .map(ToString::to_string)
            .collect();
        assert_eq!(lines, before.lines().map(ToString::to_string).collect());
    };

    let game = fresh();
    game.write(
        CONFIG_CFG,
        "mat_picmip \"-1\"\nmat_hdr_level \"2\"\nglow_outline_effect_enable \"1\"\nmat_newthing \"5\"\n",
    );
    game.preset(ComfigPreset::Low);
    game.preset(ComfigPreset::Medium);
    assert_back(&game);

    let game = fresh();
    game.modules(&[("outlines", "off"), ("lod", "low")]);
    let played = "mat_picmip \"-1\"\nr_rootlod \"2\"\nglow_outline_effect_enable \"0\"\nmat_newthing \"5\"\n";
    game.write(CONFIG_CFG, played);
    game.modules(&[]);
    // r_rootlod is High's again, but nothing sets the outlines back.
    game.write(CONFIG_CFG, played.replace("r_rootlod \"2\"\n", ""));
    assert_back(&game);

    // The player's own, with a value of the preset that came after.
    let game = fresh();
    game.write(CONFIG_CFG, "mat_picmip \"2\"\n");
    game.preset(ComfigPreset::Low);
    game.leave().unwrap();
    assert!(game
        .live(CONFIG_CFG)
        .unwrap()
        .contains("mat_picmip \"2\"\n"));

    // An update that sets more, and one that sets it no longer.
    let game = fresh();
    let id = game.manifest().id;
    let mut files = scripts_in_bytes(&game.base).unwrap();
    files
        .get_mut("cfg/comfig/comfig.cfg")
        .unwrap()
        .extend_from_slice(b"mat_newthing 1\n");
    let package = |bytes: Vec<u8>| {
        crate::comfig::apply_official_vpk_batch_to(
            &game.profiles,
            &game.root,
            &id,
            &[(BASE_VPK.to_string(), bytes)],
            ["not-running"],
        )
        .unwrap();
    };
    package(write_vpk_v1(&files));
    game.write(
        CONFIG_CFG,
        "mat_picmip \"-1\"\nglow_outline_effect_enable \"1\"\nmat_newthing \"1\"\n",
    );
    package(game.base.clone());
    assert_back(&game);
}

#[test]
fn restore_points_keep_the_settings_from_before() {
    let game = Game::new(&[("tf/cfg/config.cfg", "rate \"60000\"\n")]);
    game.enter().unwrap();
    game.write(CONFIG_CFG, "rate \"262144\"\n");
    let left = game.leave().unwrap();
    let library = restore_restore_point(
        &game.profiles,
        &game.data,
        &game.root,
        &left.restore_point.id,
        "Copy",
        ["not-running"],
    )
    .unwrap();
    let copy = library
        .profiles
        .iter()
        .find(|profile| profile.name == "Copy")
        .unwrap();
    crate::switch::switch_profile_to(
        &game.profiles,
        &game.root,
        &copy.id,
        ["not-running"],
        AbsorbOptions::default(),
        |_| {},
    )
    .unwrap();
    assert_eq!(game.live(CONFIG_CFG).unwrap(), "rate \"262144\"\n");
    game.leave().unwrap();
    assert_eq!(game.live(CONFIG_CFG).unwrap(), "rate \"60000\"\n");
}

#[test]
fn a_record_with_more_than_settings_is_not_plain() {
    let before = |name: &str, value: &str| BeforeComfig {
        settings: BTreeMap::from([(name.to_string(), value.to_string())]),
        ..BeforeComfig::new(b"")
    };
    assert!(before("rate", "60000").is_plain());
    assert!(before("cl_logofile", "").is_plain());
    for (name, value) in [
        ("rate", "1\";quit;\""),
        ("rate", "1\nquit"),
        ("rate 1;quit;rate", "1"),
        ("", "1"),
        ("a;quit", "x"),
        ("exec", "overrides/other"),
        ("unbindall", ""),
        ("rcon_password", "x"),
    ] {
        assert!(!before(name, value).is_plain(), "{name} {value}");
        let mut applied = BeforeComfig::new(b"");
        let values = BTreeSet::from([value.to_string()]);
        applied.applied.0.insert(name.to_string(), values);
        assert_eq!(applied.is_plain(), name == "rate", "{name}");
    }
    let held = settings(b"exec \"other\"\nunbind \"w\"\nrate \"5\"\n");
    assert_eq!(held.into_keys().collect::<Vec<_>>(), ["rate"]);
}

/// A shared profile still arrives, without the record.
#[test]
fn a_record_that_is_not_plain_is_left_out_of_an_import() {
    let game = Game::new(&[(CONFIG_CFG, "rate \"60000\"\n")]);
    game.enter().unwrap();
    let id = game.manifest().id;
    let export = || {
        let zip = game.dir.join("shared.zip");
        let _ = fs::remove_file(&zip);
        crate::zip::export_profile_to(&game.profiles, &game.root, &id, &zip).unwrap();
        zip
    };
    let import = |zip: PathBuf| {
        let running = ["not-running"];
        let library = crate::zip::import_profile_from(&game.profiles, &game.root, &zip, running);
        let newest = library.unwrap().profiles.last().unwrap().id.clone();
        load_manifest(&game.profiles, &newest)
            .unwrap()
            .before_comfig
    };
    assert_eq!(import(export()), game.manifest().before_comfig);

    let path = crate::profile::manifest_file(&game.profiles, &id);
    let saved = fs::read_to_string(&path).unwrap();
    for (from, to) in [
        ("\"rate\": \"60000\"", "\"exec\": \"overrides/other\""),
        ("\"settings\":", "\"unknown\":"),
    ] {
        assert!(saved.contains(from));
        fs::write(&path, saved.replacen(from, to, 1)).unwrap();
        assert_eq!(import(export()), None);
    }
}

/// The save that would replace a damaged package is not refused because of it.
#[test]
fn a_damaged_package_or_config_does_not_block_changes() {
    const ADDON: &str = "tf/custom/mastercomfig-addon-flat-mouse.vpk";
    for damaged in [ADDON, BASE_VPK, CONFIG_CFG] {
        let game = Game::new(&[(CONFIG_CFG, "rate \"60000\"\n")]);
        game.enter().unwrap();
        let id = game.manifest().id;
        // The loader is still found in the package that is whole.
        for path in [ADDON, BASE_VPK] {
            let bytes = if path == damaged {
                b"junkjunk"
            } else {
                game.base.as_slice()
            };
            mutate_profile_files_checked_to(
                &game.profiles,
                &game.root,
                &id,
                &[(path.to_string(), FileSource::Bytes(bytes))],
                &[],
                ProfileLiveProjection::MirrorIfActive,
                ["not-running"],
                |_| Ok(()),
                None,
            )
            .unwrap();
        }
        #[cfg(unix)]
        if damaged == CONFIG_CFG {
            let real = game.root.join("tf/cfg/real.cfg");
            fs::rename(game.root.join(CONFIG_CFG), &real).unwrap();
            std::os::unix::fs::symlink(&real, game.root.join(CONFIG_CFG)).unwrap();
        }
        let record = game.manifest().before_comfig;
        game.preset(ComfigPreset::Low);
        game.modules(&[("lod", "low")]);
        assert!(record.is_some());
        assert_eq!(game.manifest().before_comfig, record, "{damaged}");
        crate::comfig::apply_release_batch_to(
            &game.profiles,
            &game.root,
            &id,
            &[(ADDON.to_string(), base()), (BASE_VPK.to_string(), base())],
            None,
            ["not-running"],
        )
        .unwrap();
    }
}

/// The saved copies still tell what mastercomfig set.
#[test]
fn a_damaged_package_in_the_game_folder_leaves_the_saved_ones_to_judge_by() {
    for whole in [false, true] {
        let game = Game::new(&[(CONFIG_CFG, "rate \"60000\"\n")]);
        game.enter().unwrap();
        game.write(CONFIG_CFG, "rate \"262144\"\nmat_picmip \"-1\"\n");
        if !whole {
            game.write(BASE_VPK, "junkjunk");
        }
        let before = before_comfig_now(&game.profiles, &game.root, &game.manifest(), true);
        let applied = before.unwrap().applied;
        assert!(applied.sets("rate", "262144") && applied.sets("mat_picmip", "-1"));
    }
}

/// TF2 may have run before the change, after it, or both.
#[test]
fn values_from_before_an_outside_change_still_go_back() {
    let mut files = scripts_in_bytes(&base()).unwrap();
    files.insert("cfg/presets/high.cfg".into(), b"mat_picmip 1\n".to_vec());
    let other = write_vpk_v1(&files);
    let modules = b"outlines=off\n".to_vec();
    let hook = b"preset=low\n".to_vec();
    for (path, new, played) in [
        (
            MODULES_CFG,
            &modules,
            "mat_picmip \"-1\"\nr_rootlod \"2\"\n",
        ),
        (
            MODULES_CFG,
            &modules,
            "mat_picmip \"-1\"\nglow_outline_effect_enable \"0\"\n",
        ),
        (SETUP_HOOK, &hook, "mat_picmip \"-1\"\nr_rootlod \"2\"\n"),
        (SETUP_HOOK, &hook, "mat_picmip \"2\"\nr_rootlod \"2\"\n"),
        (BASE_VPK, &other, "mat_picmip \"-1\"\nr_rootlod \"2\"\n"),
        (BASE_VPK, &other, "mat_picmip \"1\"\nr_rootlod \"2\"\n"),
    ] {
        let game = Game::new(&[(CONFIG_CFG, "rate \"60000\"\n")]);
        game.enter().unwrap();
        game.modules(&[("lod", "low")]);
        game.write(
            CONFIG_CFG,
            format!("rate \"262144\"\nvolume \"0.4\"\n{played}"),
        );
        game.write(path, new);
        absorb_packs_to(
            &game.profiles,
            &game.root,
            PackChoice::Update,
            ["not-running"],
            AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        )
        .unwrap();
        game.leave().unwrap();
        let config = game.live(CONFIG_CFG).unwrap();
        let lines: BTreeSet<&str> = config.lines().collect();
        assert_eq!(
            lines,
            BTreeSet::from(["rate \"60000\"", "volume \"0.4\""]),
            "{path} {played}"
        );
    }
}

/// Runs `case` with 0, 1, 2 and so on until it answers that it is done, several
/// side by side.
fn until_done(case: impl Fn(usize) -> bool + Sync) {
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(usize::MAX);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let number = next.fetch_add(1, Ordering::Relaxed);
                if number >= done.load(Ordering::Relaxed) {
                    return;
                }
                assert!(number < 1000);
                if case(number) {
                    done.fetch_min(number, Ordering::Relaxed);
                }
            });
        }
    });
}

/// Once a move is committed, TF2 starting doesn't turn it into a failure.
#[test]
fn a_finished_move_is_never_reported_as_failed() {
    for leaving in [false, true] {
        until_done(|allowed| {
            let game = Game::new(&[
                ("tf/cfg/autoexec.cfg", "echo mine\n"),
                ("tf/cfg/config.cfg", "bind \"p\" \"exec autoexec\"\n"),
            ]);
            if leaving {
                game.enter().unwrap();
            }
            let looks = std::rc::Rc::new(std::cell::Cell::new(0));
            let counted = looks.clone();
            let result = with_profile_process_sampler(
                move || {
                    counted.set(counted.get() + 1);
                    if counted.get() > allowed {
                        vec![tf2_process()]
                    } else {
                        Vec::new()
                    }
                },
                || if leaving { game.leave() } else { game.enter() },
            );
            with_profile_process_sampler(Vec::new, || {
                recover_all_profile_mutations_to(&game.profiles, &game.root, ["not-running"])
                    .unwrap();
            });
            let moved = game.root.join(BASE_VPK).exists() != leaving;
            assert_eq!(
                result.is_ok(),
                moved,
                "leaving {leaving}, TF2 after {allowed}"
            );
            let done = looks.get() <= allowed;
            assert!(moved || !done);
            done
        });
    }
}

#[test]
fn undo_refuses_a_pack_that_would_wake_up() {
    let game = Game::new(&[("tf/cfg/autoexec.cfg", "echo mine\n")]);
    let entered = game.enter().unwrap();
    game.write("tf/custom/a_pack/cfg/autoexec.cfg", "echo theirs\n");
    let refused = |done| {
        let err = game.undo(done).unwrap_err();
        assert_eq!(err.code(), "ComfigMoveRefused");
        err.message()
    };
    assert!(refused(&entered).contains("“a_pack” has its own cfg/autoexec.cfg, which would take"));
    fs::remove_dir_all(game.root.join("tf/custom/a_pack")).unwrap();
    let left = game.leave().unwrap();
    game.write("tf/custom/z_pack/cfg/overrides/scout.cfg", "echo theirs\n");
    assert!(refused(&left).contains("“z_pack” has its own cfg/overrides/scout.cfg"));
}

/// Nothing is known about their settings from before, so only the picture goes
/// back, to TF2's default.
const NEVER_MOVED: &[(&str, &str)] = &[
    (
        "tf/cfg/config.cfg",
        "bind \"w\" \"+forward\"\nrate \"262144\"\nmat_picmip \"-1\"\nmat_hdr_level \"0\"\nmp_decals \"1\"\n",
    ),
    ("tf/cfg/overrides/setup_hook.cfg", "preset=high\n"),
    ("tf/cfg/overrides/autoexec.cfg", "exec overrides/scout\n"),
    ("tf/cfg/overrides/scout.cfg", "echo scout\n"),
];

fn assert_left_without_a_record(game: &Game) {
    assert_eq!(game.manifest().before_comfig, None);
    assert_eq!(game.leave().unwrap().detail.layer, CfgLayer::Vanilla);
    game.state();
    assert_eq!(
        game.live("tf/cfg/config.cfg").unwrap(),
        "bind \"w\" \"+forward\"\nrate \"262144\"\nmat_hdr_level \"0\"\n"
    );
    assert_eq!(game.live("tf/cfg/autoexec.cfg").unwrap(), "exec scout\n");
    assert_eq!(game.live("tf/cfg/scout.cfg").unwrap(), "echo scout\n");
    assert!(!game.root.join(BASE_VPK).exists());
}

#[test]
fn a_profile_saved_with_mastercomfig_can_leave() {
    assert_left_without_a_record(&Game::with_base(NEVER_MOVED));
}

#[test]
fn a_profile_from_an_older_version_can_leave() {
    let game = Game::with_base(NEVER_MOVED);
    let id = game.manifest().id;
    let path = crate::profile::manifest_file(&game.profiles, &id);
    let mut json: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let fields = json.as_object_mut().unwrap();
    fields.remove("beforeComfig");
    fields.remove("comfigRelease");
    fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
    assert_left_without_a_record(&game);
}

#[test]
fn an_unknown_mastercomfig_is_left_alone() {
    let game = Game::unsaved(&[]);
    let old = write_vpk_v1(&BTreeMap::from([(
        "cfg/autoexec.cfg".into(),
        b"exec old_comfig\n".to_vec(),
    )]));
    game.write(BASE_VPK, &old);
    game.write("tf/cfg/overrides/autoexec.cfg", "echo mine\n");
    game.save("-novid");
    let before = tree(&game.root);
    let expected =
        "execs doesn't know this profile's version of mastercomfig, so it can't move its cfgs.";
    assert_eq!(message(game.enter()), expected);
    assert_eq!(message(game.leave()), expected);
    assert_eq!(tree(&game.root), before);
}

#[test]
fn config_cfg_reaches_the_steam_cloud_copy_too() {
    let game = Game::new(&[
        ("tf/cfg/autoexec.cfg", "echo mine\n"),
        ("tf/cfg/config.cfg", "bind \"p\" \"exec autoexec\"\n"),
    ]);
    let steam = game.dir.join("Steam");
    let cloud = steam.join("userdata/111/440/remote/cfg/config.cfg");
    fs::create_dir_all(cloud.parent().unwrap()).unwrap();
    fs::write(&cloud, "bind \"p\" \"exec autoexec\"\n").unwrap();
    let account = steam.join("userdata/111/config/localconfig.vdf");
    fs::create_dir_all(account.parent().unwrap()).unwrap();
    fs::write(account, "\"UserLocalConfigStore\"\n{\n}\n").unwrap();
    let roots = [steam];
    game.with(&["not-running"], |context| {
        game.enter_with(&MoveContext {
            absorb: AbsorbOptions {
                cloud_config: Some(&cloud),
                steam_roots: Some(&roots),
            },
            ..*context
        })
    })
    .unwrap();
    let expected = "bind \"p\" \"exec overrides/autoexec\"\n";
    assert_eq!(game.live("tf/cfg/config.cfg").unwrap(), expected);
    assert_eq!(fs::read_to_string(&cloud).unwrap(), expected);
    assert!(!game.manifest().cloud_sync_pending);
}

/// TF2 starting at any check cuts a move off there. The next start then has the
/// profile as it was or as it was to be, in the library and in the game.
#[test]
fn a_move_cut_off_anywhere_is_done_or_undone() {
    for leaving in [false, true] {
        let fresh = || {
            let game = Game::with_launch(
                &[
                    ("tf/cfg/autoexec.cfg", "exec execs_preload\n"),
                    ("tf/cfg/execs_preload.cfg", "map itemtest\n"),
                    ("tf/cfg/overrides/autoexec.cfg", "echo old\n"),
                ],
                "-novid +exec execs_preload",
            );
            if leaving {
                game.enter().unwrap();
            }
            game
        };
        let run = |game: &Game| if leaving { game.leave() } else { game.enter() };
        let game = fresh();
        let before = game.state();
        run(&game).unwrap();
        let after = game.state();
        let undone = AtomicUsize::new(0);
        until_done(|allowed| {
            let game = fresh();
            let mut looks = 0;
            let result = with_profile_process_sampler(
                move || {
                    looks += 1;
                    if looks > allowed {
                        vec![tf2_process()]
                    } else {
                        Vec::new()
                    }
                },
                || run(&game),
            );
            with_profile_process_sampler(Vec::new, || {
                recover_all_profile_mutations_to(&game.profiles, &game.root, ["not-running"])
                    .unwrap();
            });
            let state = game.state();
            if state != after {
                assert_eq!(state, before, "leaving {leaving}, cut off after {allowed}");
                assert!(result.is_err());
                undone.fetch_add(1, Ordering::Relaxed);
            }
            result.is_ok()
        });
        assert!(undone.into_inner() > 5);
    }
}

#[test]
fn nothing_changes_while_tf2_runs_or_without_a_restore_point() {
    let game = Game::new(SETUP);
    let before = game.state();
    let running = tf2_process();
    let err = game
        .with(&[&running], |context| game.enter_with(context))
        .unwrap_err();
    assert_eq!(err, ProfileError::GameRunning);
    assert_eq!(
        game.with(&[&running], leave_comfig_to).unwrap_err(),
        ProfileError::GameRunning
    );
    assert_eq!(game.points(), 0);

    fs::write(game.data.join("restore-points"), "not a folder").unwrap();
    assert!(game.enter().is_err());
    assert_eq!(game.state(), before);
}

#[test]
fn moving_back_and_forth_keeps_the_players_restore_points() {
    let game = Game::new(SETUP);
    let id = game.manifest().id;
    let mut saved = Vec::new();
    for number in 1..=5 {
        // Even one that has the same name.
        let label = if number == 1 { BEFORE_MOVE } else { "Mine" };
        let point =
            create_restore_point(&game.profiles, &game.data, &game.root, &id, Some(label)).unwrap();
        saved.insert(0, point);
    }
    for turn in 0..10 {
        let before = game.state();
        let leaving = turn % 2 == 1;
        let run = || if leaving { game.leave() } else { game.enter() };
        let after = run().unwrap();
        let moved = game.state();
        game.undo(&after).unwrap();
        assert_eq!(game.state(), before);
        run().unwrap();
        assert_eq!(game.state(), moved);
    }
    let points = list_restore_points(&game.data).unwrap().points;
    let labels: Vec<_> = points.iter().map(|point| point.label.as_deref()).collect();
    assert_eq!(labels[..2], [Some(BEFORE_LEAVE), Some(BEFORE_MOVE)]);
    assert!(points[..2].iter().all(|point| point.automatic));
    assert_eq!(points[2..], saved);
}

#[test]
fn a_move_that_fails_keeps_the_restore_point_of_the_last_one() {
    let game = Game::new(SETUP);
    game.enter().unwrap();
    game.leave().unwrap();
    let points = list_restore_points(&game.data).unwrap();
    let before = game.state();
    let release = ComfigRelease {
        version: "9.100.1".into(),
        packages: BTreeMap::from([(BASE_VPK.into(), "0".repeat(64))]),
    };
    let result = game.with(&["not-running"], |context| {
        move_to_comfig_to(
            context,
            ComfigPreset::High,
            &[(BASE_VPK.into(), game.base.clone())],
            &release,
        )
    });
    assert!(result.is_err());
    assert_eq!(game.state(), before);
    assert_eq!(points.points.len(), 2);
    assert_eq!(list_restore_points(&game.data).unwrap(), points);
}

#[test]
fn packs_that_would_clash_are_named() {
    for (path, expected) in [
        (
            "tf/custom/a_pack/cfg/autoexec.cfg",
            "“a_pack” has its own cfg/autoexec.cfg",
        ),
        (
            "tf/custom/z_pack/cfg/scout.cfg",
            "“z_pack” has its own cfg/scout.cfg",
        ),
        (
            "tf/custom/a_pack/cfg/overrides/autoexec.cfg",
            "“a_pack” has its own cfg/overrides/autoexec.cfg, which only runs with mastercomfig",
        ),
        (
            "tf/cfg/presets/high.cfg",
            "mastercomfig has its own presets/high.cfg",
        ),
        (
            "tf/cfg/app/autoexec.cfg",
            "tf/cfg/app/autoexec.cfg in TF2's folder",
        ),
    ] {
        let game = Game::new(&[("tf/cfg/autoexec.cfg", "echo mine\n")]);
        game.write(path, "echo theirs\n");
        let before = tree(&game.root);
        let message = message(game.enter());
        assert!(message.contains(expected), "{message}");
        assert_eq!(tree(&game.root), before);
        assert_eq!(game.points(), 0);
    }
    let game = Game::new(&[]);
    game.write(
        "tf/custom/z_pack.vpk",
        write_vpk_v1(&BTreeMap::from([(
            "cfg/medic.cfg".into(),
            b"echo\n".to_vec(),
        )])),
    );
    assert!(message(game.enter()).contains("“z_pack.vpk” has its own cfg/medic.cfg"));
    let game = Game::new(&[]);
    let pack = write_vpk_v1(&BTreeMap::from([("materials/a.vtf".into(), vec![7; 4096])]));
    // Its data is cut off, but what it holds is known.
    game.write("tf/custom/cut.vpk", &pack[..pack.len() - 1000]);
    game.enter().unwrap();
    game.leave().unwrap();
    // The same class cfg before mastercomfig's runs either way.
    let game = Game::new(&[("tf/custom/a_pack/cfg/medic.cfg", "echo\n")]);
    game.enter().unwrap();
    game.leave().unwrap();
}

#[test]
fn leaving_refuses_what_only_mastercomfig_runs() {
    for (path, text, expected) in [
        (
            "tf/cfg/overrides/autoexec.cfg",
            "snapshot_high\n",
            "overrides/autoexec.cfg uses “snapshot_high”",
        ),
        (
            "tf/cfg/overrides/autoexec.cfg",
            "alias game_overrides_c \"echo mine\"\n",
            "uses “game_overrides_c”",
        ),
        (
            "tf/cfg/overrides/autoexec.cfg",
            "echo \"hi\nsnapshot_high\n",
            "overrides/autoexec.cfg uses “snapshot_high”",
        ),
        (
            "tf/cfg/config.cfg",
            "bind \"p\" \"snapshot_high\"\n",
            "One of your binds runs “snapshot_high”",
        ),
        (
            "tf/cfg/overrides/game_overrides.cfg",
            "cl_autoreload 1\n",
            "overrides/game_overrides.cfg has your own commands",
        ),
        (
            "tf/cfg/overrides/setup_hook.cfg",
            "preset=high\necho mine\n",
            "overrides/setup_hook.cfg has your own commands",
        ),
    ] {
        let game = Game::new(&[]);
        game.enter().unwrap();
        game.write(path, text);
        let before = tree(&game.root);
        let message = message(game.leave());
        assert!(message.contains(expected), "{message}");
        assert!(message.ends_with("Or restore “Before mastercomfig” from the restore points."));
        assert_eq!(tree(&game.root), before);
        assert_eq!(game.points(), 1);
    }
    // An alias of the player's own is theirs, even with a name mastercomfig has.
    let game = Game::new(&[]);
    game.enter().unwrap();
    game.write(
        "tf/cfg/overrides/autoexec.cfg",
        "// snapshot_high\nalias snapshot_high \"echo mine\"\nbind p snapshot_high\n",
    );
    game.leave().unwrap();
}

#[test]
fn moving_twice_is_refused() {
    let game = Game::new(&[]);
    assert_eq!(
        message(game.leave()),
        "This profile doesn't use mastercomfig."
    );
    game.enter().unwrap();
    assert_eq!(
        message(game.enter()),
        "This profile already uses mastercomfig."
    );
}

#[test]
fn only_real_execs_of_a_moved_cfg_follow_it() {
    let moved = [("scout".to_string(), "overrides/scout".to_string())];
    for (text, expected) in [
        ("exec scout", "exec overrides/scout"),
        ("EXEC \"Scout.cfg\"", "EXEC \"overrides/scout.cfg\""),
        (
            "bind x \"slot1;exec scout\"",
            "bind x \"slot1;exec overrides/scout\"",
        ),
        (
            "alias x\"exec scout;alias y z\"",
            "alias x\"exec overrides/scout;alias y z\"",
        ),
        ("alias x exec scout", "alias x exec overrides/scout"),
        ("+exec scout -novid", "+exec overrides/scout -novid"),
        ("execifexists scout", "execifexists overrides/scout"),
        ("exec scout2", "exec scout2"),
        ("exec overrides/scout", "exec overrides/scout"),
        ("exec", "exec"),
        ("exec\nscout", "exec\nscout"),
        (
            "// exec scout\nexec scout",
            "// exec scout\nexec overrides/scout",
        ),
        ("bind x \"say exec scout\"", "bind x \"say exec scout\""),
        ("say \"go // exec scout", "say \"go // exec scout"),
        ("myexec scout", "myexec scout"),
        ("exec scout//mine", "exec overrides/scout//mine"),
        (
            "bind x \"exec scout//mine\"",
            "bind x \"exec overrides/scout//mine\"",
        ),
        ("exec \"scout//mine\"", "exec \"scout//mine\""),
        ("\"exec\" scout", "\"exec\" overrides/scout"),
        ("\"exec\" \"scout\"", "\"exec\" \"overrides/scout\""),
        ("alias x \"exec\" scout", "alias x \"exec\" overrides/scout"),
        ("exec\"scout\"", "exec\"overrides/scout\""),
        ("\"say\" exec scout", "\"say\" exec scout"),
    ] {
        assert_eq!(
            String::from_utf8(follow_execs(text.as_bytes(), &moved)).unwrap(),
            expected
        );
    }
    let raw = b"\xff exec scout \xfe";
    assert_eq!(follow_execs(raw, &moved), b"\xff exec overrides/scout \xfe");
}

#[test]
#[ignore = "requires explicitly downloaded mastercomfig 9.100.1 assets"]
fn a_published_mastercomfig_base_moves_in_and_out() {
    let dir = PathBuf::from(std::env::var("EXECS_TEST_MASTERCOMFIG_DIR").unwrap());
    let mut game = Game::with_launch(SETUP, "-novid +exec execs_preload");
    game.base = fs::read(dir.join("mastercomfig-base.vpk")).unwrap();
    let before = game.state();
    game.enter().unwrap();

    let mut scripts = ComfigScripts::default();
    scripts.add(&scripts_in_bytes(&game.base).unwrap());
    let played = |hook: &str, modules: &str| scripts.applied(hook.as_bytes(), modules.as_bytes());
    let high = played("preset=high", "");
    let low = played("preset=low", "");
    for (name, value) in [
        ("mat_picmip", "-10"),
        ("r_rootlod", "0"),
        ("rate", "262144"),
        ("voice_enable", "1"),
    ] {
        assert!(high.sets(name, value), "{name} {value}");
    }
    assert!(!high.sets("r_rootlod", "2"));
    assert!(low.sets("r_rootlod", "2"));
    assert!(!high.sets("glow_outline_effect_enable", "0"));
    assert!(played("preset=high", "outlines=off").sets("glow_outline_effect_enable", "0"));
    // Set by some class cfgs only.
    assert!(high.sets("cl_interp", ".015") && high.sets("cl_smooth", "0"));

    let id = game.manifest().id;
    crate::comfig::write_comfig_preset_to(
        &game.profiles,
        &game.root,
        &id,
        ComfigPreset::Low,
        ["not-running"],
    )
    .unwrap();
    let config: String = low
        .0
        .iter()
        .map(|(name, values)| format!("{name} \"{}\"\n", values.first().unwrap()))
        .collect();
    game.write("tf/cfg/config.cfg", format!("{config}volume \"0.5\"\n"));
    game.leave().unwrap();
    assert_eq!(game.live("tf/cfg/config.cfg").unwrap(), "volume \"0.5\"\n");
    let mut after = game.state();
    after
        .0
        .insert(CONFIG_CFG.into(), before.0[CONFIG_CFG].clone());
    assert_eq!(after, before);
}
