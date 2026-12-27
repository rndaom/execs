//! What a snapshot of the live setup can keep from the active profile's
//! records. The files alone don't say what installed them, and a record that
//! no longer fits its files would misreport them, so each one is kept only
//! when all the files it describes are the same bytes in both profiles.

use super::*;
use crate::absorb::pack_key;
use crate::hitsound::{HitsoundRecord, EXECS_HITSOUNDS_PACK, HITSOUND_REL, KILLSOUND_REL};
use crate::hud::{hud_packs, is_managed_hud_cfg, manifest_hud_packs, selected_hud_pack};
use crate::viewmodel::{
    has_preload_launch, is_preload_path, EXECS_VIEWMODELS_PACK, EXECS_VIEWMODELS_VPK,
};

type Files<'a> = BTreeSet<(&'a str, String)>;

fn files_where(manifest: &ProfileManifest, wanted: impl Fn(&str) -> bool) -> Files<'_> {
    let files = manifest.files.iter().filter(|file| wanted(&file.path));
    files
        .map(|file| (file.path.as_str(), file.sha256.to_ascii_lowercase()))
        .collect()
}

fn in_pack(path: &str, pack: &str) -> bool {
    path.strip_prefix("tf/custom/")
        .and_then(|rest| rest.strip_prefix(pack))
        .is_some_and(|rest| rest.starts_with('/'))
}

fn is_cfg(path: &str, name: &str) -> bool {
    let rest = path.strip_prefix("tf/cfg/");
    rest.is_some_and(|rest| rest.strip_prefix("overrides/").unwrap_or(rest) == name)
}

/// Copies the records of `active` that still describe the files of `saved`,
/// whose launch options are already set.
pub(super) fn keep_records(active: &ProfileManifest, saved: &mut ProfileManifest) {
    saved.mods = crate::mods::records_of_same_packs(active, saved);
    let release = active.comfig_release.as_ref();
    saved.comfig_release = release
        .filter(|release| release.matches_files(&saved.files))
        .cloned();
    if saved.comfig_release.is_some() {
        saved.before_comfig.clone_from(&active.before_comfig);
    }
    saved.hitsound = hitsound(active, saved);
    saved.viewmodel = viewmodel(active, saved);
    saved.crosshair = crosshair(active, saved);
    if let Some((record, folder)) = hud(active, saved) {
        saved.hud = Some(record);
        saved.hud_selected_root = Some(folder);
    }
}

fn same(
    active: &ProfileManifest,
    saved: &ProfileManifest,
    wanted: impl Fn(&str) -> bool + Copy,
) -> bool {
    files_where(active, wanted) == files_where(saved, wanted)
}

fn hitsound(active: &ProfileManifest, saved: &ProfileManifest) -> Option<HitsoundRecord> {
    let record = active.hitsound.as_ref()?;
    let holds = |rel: &str| saved.files.iter().any(|file| file.path == rel);
    let keep = same(active, saved, |path| in_pack(path, EXECS_HITSOUNDS_PACK))
        && holds(HITSOUND_REL) == record.hit.is_some()
        && holds(KILLSOUND_REL) == record.kill.is_some();
    keep.then(|| record.clone())
}

/// The record also says whether the pack is preloaded, which takes a cfg and
/// a launch option.
fn viewmodel(active: &ProfileManifest, saved: &ProfileManifest) -> Option<ViewmodelRecord> {
    let record = active.viewmodel.as_ref()?;
    let own = |path: &str| {
        path == EXECS_VIEWMODELS_VPK
            || in_pack(path, EXECS_VIEWMODELS_PACK)
            || is_preload_path(path)
    };
    let keep = saved
        .files
        .iter()
        .any(|file| file.path == EXECS_VIEWMODELS_VPK)
        && same(active, saved, own)
        && has_preload_launch(&active.launch_options) == has_preload_launch(&saved.launch_options);
    keep.then(|| record.clone())
}

/// The size and color are settings in the gameplay cfg, which autoexec runs.
fn crosshair(active: &ProfileManifest, saved: &ProfileManifest) -> Option<CrosshairRecord> {
    let record = active.crosshair.as_ref()?;
    let pack = |path: &str| in_pack(path, crate::crosshair::EXECS_CROSSHAIRS_PACK);
    let own = |path: &str| {
        pack(path) || is_cfg(path, "execs_gameplay.cfg") || is_cfg(path, "autoexec.cfg")
    };
    let keep = saved.files.iter().any(|file| pack(&file.path)) && same(active, saved, own);
    keep.then(|| record.clone())
}

/// The options are written to the HUD's own files and to cfgs that autoexec
/// runs. With several HUDs the live files don't settle which one is meant.
fn hud(active: &ProfileManifest, saved: &ProfileManifest) -> Option<(HudRecord, String)> {
    let record = active.hud.as_ref()?;
    let folder = selected_hud_pack(active)?;
    let selected = |pack: &String| pack.eq_ignore_ascii_case(&folder);
    let only = |packs: Vec<String>| packs.len() == 1 && packs.iter().all(selected);
    let one = only(manifest_hud_packs(active))
        && only(hud_packs(&active.files))
        && only(hud_packs(&saved.files));
    let optioned = saved
        .files
        .iter()
        .chain(&active.files)
        .any(|file| is_managed_hud_cfg(&file.path));
    let own = |path: &str| {
        pack_key(path).is_some_and(|pack| pack.eq_ignore_ascii_case(&folder))
            || is_managed_hud_cfg(path)
            || (optioned && is_cfg(path, "autoexec.cfg"))
    };
    let keep = one && !active.hud_review_pending && same(active, saved, own);
    keep.then(|| (record.clone(), folder.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::comfig::{apply_release_batch_to, set_comfig_addons_to, ComfigRelease};
    use crate::crosshair::{
        apply_crosshairs_configured_with_scripts, remove_crosshairs_to, CrosshairBuildSettings,
    };
    use crate::hitsound::{
        apply_hitsounds_to, encode_pcm16, HitsoundChange, HitsoundEntry, HitsoundSource,
    };
    use crate::hud::{apply_schema_options_to, install_hud_pack_to, return_to_stock_hud_to};
    use crate::viewmodel::{import_viewmodel_vpk_to, remove_viewmodels_to, with_preload_launch};
    use crate::wizard::OfficialAddon;
    use crate::{profile_file_bytes_from, HudTree};

    fn unlocked() -> Vec<String> {
        Vec::new()
    }

    struct Setup {
        dir: PathBuf,
        profiles: PathBuf,
        tf2: PathBuf,
        id: String,
    }

    impl Setup {
        fn new() -> Self {
            let dir = crate::test_temp_dir();
            let tf2 = dir.join("tf2");
            fs::create_dir_all(tf2.join("tf/cfg")).unwrap();
            fs::create_dir_all(tf2.join("tf/custom")).unwrap();
            fs::write(tf2.join("tf/steam.inf"), "appID=440\n").unwrap();
            let profiles = dir.join("profiles");
            let library = create_profile_record_to(&profiles, &tf2, "Main", unlocked()).unwrap();
            let id = library.profiles[0].id.clone();
            set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
            Self {
                dir,
                profiles,
                tf2,
                id,
            }
        }

        fn manifest(&self, id: &str) -> ProfileManifest {
            load_manifest(&self.profiles, id).unwrap()
        }

        /// Saves the live files as a new profile, which must leave them alone.
        fn save(&self, launch: &str) -> ProfileManifest {
            let live = || -> BTreeMap<String, Vec<u8>> {
                let files = inventory_live_surface_with(&self.tf2, None)
                    .unwrap()
                    .entries;
                let files = files.into_iter();
                files
                    .map(|file| (file.dest_rel, fs::read(file.source).unwrap()))
                    .collect()
            };
            let before = live();
            let options = SaveCurrentOptions {
                launch_options: Some(launch),
                cloud_config: None,
            };
            let library =
                save_current_as_to(&self.profiles, &self.tf2, "Copy", unlocked(), options).unwrap();
            assert_eq!(live(), before);
            let id = library.profiles.last().unwrap().id.clone();
            assert_ne!(id, self.id);
            self.manifest(&id)
        }

        fn activate(&self, id: &str) {
            set_active_profile_to(&self.profiles, &self.tf2, id, unlocked()).unwrap();
        }

        fn live(&self, rel: &str) -> PathBuf {
            self.tf2.join(rel)
        }

        fn append(&self, rel: &str, text: &str) {
            let path = self.live(rel);
            let mut bytes = fs::read(&path).unwrap_or_default();
            bytes.extend(text.as_bytes());
            fs::write(path, bytes).unwrap();
        }
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn a_snapshot_keeps_the_hit_and_kill_sounds() {
        let setup = Setup::new();
        let install = |name: &str, level: f32| HitsoundChange::Install {
            entry: HitsoundEntry::new(name.into(), HitsoundSource::File),
            wav: encode_pcm16(&[vec![level; 64]], 44_100).unwrap(),
        };
        let apply = |id: &str, hit, kill| {
            let done =
                apply_hitsounds_to(&setup.profiles, &setup.tf2, id, hit, kill, unlocked()).unwrap();
            done.hitsound
        };
        apply(&setup.id, install("hit", 0.1), install("kill", 0.2));
        let recorded = setup.manifest(&setup.id).hitsound;

        let copy = setup.save("");
        assert!(recorded.is_some());
        assert_eq!(copy.hitsound, recorded);

        setup.append(KILLSOUND_REL, "edited");
        assert_eq!(setup.save("").hitsound, None);
        fs::remove_file(setup.live(KILLSOUND_REL)).unwrap();
        assert_eq!(setup.save("").hitsound, None);

        let kill = profile_file_bytes_from(&setup.profiles, &copy.id, KILLSOUND_REL).unwrap();
        fs::write(setup.live(KILLSOUND_REL), kill).unwrap();
        setup.activate(&copy.id);
        let changed = apply(&copy.id, install("other", 0.3), HitsoundChange::Keep).unwrap();
        assert_eq!(changed.hit.unwrap().name, "other");
        assert_eq!(changed.kill.unwrap().name, "kill");
        let removed = apply(&copy.id, HitsoundChange::Clear, HitsoundChange::Clear);
        assert_eq!(removed, None);
        assert!(!setup.live(HITSOUND_REL).exists());
        assert!(!setup.live(KILLSOUND_REL).exists());
        assert_eq!(setup.manifest(&setup.id).hitsound, recorded);
    }

    #[test]
    fn a_snapshot_keeps_the_viewmodels() {
        let setup = Setup::new();
        let data = setup.dir.join("data");
        let pack = |bytes: &[u8]| {
            let member = "models/weapons/c_models/c_scout_animations.mdl";
            crate::vpk::write_vpk_v1(&BTreeMap::from([(member.to_string(), bytes.to_vec())]))
        };
        let import = |id: &str, bytes: &[u8], preload: bool| {
            import_viewmodel_vpk_to(
                &setup.profiles,
                &data,
                &setup.tf2,
                id,
                &pack(bytes),
                preload,
                ViewmodelSource::Imported,
                BTreeMap::from([("fov".to_string(), "70".to_string())]),
                unlocked(),
            )
            .unwrap()
        };
        import(&setup.id, b"first", true);
        let recorded = setup.manifest(&setup.id).viewmodel;
        assert!(recorded.as_ref().unwrap().preload);

        let preloading = with_preload_launch("-novid", true);
        let copy = setup.save(&preloading);
        assert_eq!(copy.viewmodel, recorded);
        // The game was not told to preload the pack, so the record would be wrong.
        assert_eq!(setup.save("-novid").viewmodel, None);

        let vpk = setup.live(EXECS_VIEWMODELS_VPK);
        fs::write(&vpk, pack(b"by hand")).unwrap();
        assert_eq!(setup.save(&preloading).viewmodel, None);
        fs::write(&vpk, pack(b"first")).unwrap();
        setup.append("tf/cfg/execs_preload.cfg", "echo by hand\n");
        assert_eq!(setup.save(&preloading).viewmodel, None);

        let cfg = "tf/cfg/execs_preload.cfg";
        let cfg_bytes = profile_file_bytes_from(&setup.profiles, &copy.id, cfg).unwrap();
        fs::write(setup.live(cfg), cfg_bytes).unwrap();
        setup.activate(&copy.id);
        import(&copy.id, b"second", true);
        assert_eq!(fs::read(&vpk).unwrap(), pack(b"second"));
        let removed =
            remove_viewmodels_to(&setup.profiles, &data, &setup.tf2, &copy.id, unlocked()).unwrap();
        assert_eq!(removed.viewmodel, None);
        assert!(!vpk.exists());
        assert!(!has_preload_launch(
            &setup.manifest(&copy.id).launch_options
        ));
        assert_eq!(setup.manifest(&setup.id).viewmodel, recorded);
    }

    #[test]
    fn a_snapshot_keeps_the_crosshairs() {
        let setup = Setup::new();
        let script = "WeaponData\n{\n\tTextureData\n\t{\n\t}\n}\n".to_string();
        let scripts = BTreeMap::from([("scripts/tf_weapon_scattergun.txt".to_string(), script)]);
        let build = |id: &str, scale: u32| {
            let settings = CrosshairBuildSettings {
                scale,
                library_names: None,
                stock: CrosshairStockSettings {
                    file: "crosshair3".into(),
                    scale: 32,
                },
            };
            let built = apply_crosshairs_configured_with_scripts(
                &setup.profiles,
                &setup.tf2,
                id,
                "execs-chevron",
                &BTreeMap::new(),
                None,
                Some([17, 123, 241]),
                &BTreeMap::new(),
                None,
                Some(&settings),
                &scripts,
                unlocked(),
            );
            built.unwrap().crosshair.unwrap()
        };
        build(&setup.id, 48);
        let recorded = setup.manifest(&setup.id).crosshair;
        let copy = setup.save("");
        assert_eq!(copy.crosshair, recorded);

        let patched = "tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt";
        for rel in [patched, "tf/cfg/execs_gameplay.cfg", "tf/cfg/autoexec.cfg"] {
            let before = fs::read(setup.live(rel)).unwrap();
            setup.append(rel, "// by hand\n");
            assert_eq!(setup.save("").crosshair, None, "{rel}");
            fs::write(setup.live(rel), before).unwrap();
        }

        setup.activate(&copy.id);
        assert_eq!(build(&copy.id, 24).scale, Some(24));
        let cfg = fs::read_to_string(setup.live("tf/cfg/execs_gameplay.cfg")).unwrap();
        assert!(cfg.contains("cl_crosshair_scale 24"), "{cfg}");
        let removed =
            remove_crosshairs_to(&setup.profiles, &setup.tf2, &copy.id, unlocked()).unwrap();
        assert_eq!(removed.crosshair, None);
        assert!(!setup.live(patched).exists());
        assert_eq!(setup.manifest(&setup.id).crosshair, recorded);
    }

    #[test]
    fn a_snapshot_keeps_the_hud_and_its_options() {
        let setup = Setup::new();
        let mut tree = HudTree::default();
        let info = b"\"toonhud\"\n{\n\t\"ui_version\"\t\"3\"\n}\n";
        tree.insert("info.vdf", info.to_vec());
        tree.insert("resource/ui/hudlayout.res", b"layout\n".to_vec());
        let record = HudRecord {
            id: "toonhud".into(),
            hash: Some("a".repeat(40)),
            source: HudSource::HudDb,
            options: BTreeMap::new(),
            files_sha256: None,
        };
        install_hud_pack_to(
            &setup.profiles,
            &setup.tf2,
            &setup.id,
            &tree,
            record,
            unlocked(),
        )
        .unwrap();
        let schema = r#"{
            "Author": "Test",
            "Controls": { "Extras": [{
                "Name": "th_minmode",
                "Type": "CheckBox",
                "Value": "false",
                "WriteCfg": {
                    "FileName": "minmode.cfg",
                    "TrueText": "cl_hud_minmode 1\n",
                    "FalseText": "cl_hud_minmode 0\n"
                }
            }] }
        }"#;
        let schema = crate::hud_apply::parse_hud_schema(schema).unwrap();
        let choose = |id: &str, value: &str| {
            let options = BTreeMap::from([("th_minmode".to_string(), value.to_string())]);
            let applied = apply_schema_options_to(
                &setup.profiles,
                &setup.tf2,
                id,
                &schema,
                options,
                unlocked(),
            );
            applied.unwrap().hud.unwrap().options
        };
        choose(&setup.id, "true");
        let recorded = setup.manifest(&setup.id).hud;

        let copy = setup.save("");
        assert_eq!(copy.hud, recorded);
        let option = copy
            .files
            .iter()
            .find(|file| is_managed_hud_cfg(&file.path));
        let option = option.unwrap().path.clone();

        let layout = "tf/custom/toonhud/resource/ui/hudlayout.res";
        for rel in [layout, &option, "tf/cfg/autoexec.cfg"] {
            let before = fs::read(setup.live(rel)).unwrap();
            setup.append(rel, "// by hand\n");
            assert_eq!(setup.save("").hud, None, "{rel}");
            fs::write(setup.live(rel), before).unwrap();
        }
        let second = setup.live("tf/custom/other");
        fs::create_dir_all(&second).unwrap();
        fs::write(second.join("info.vdf"), info).unwrap();
        assert_eq!(setup.save("").hud, None);
        fs::remove_dir_all(second).unwrap();

        setup.activate(&copy.id);
        assert_eq!(choose(&copy.id, "false")["th_minmode"], "false");
        let cfg = fs::read_to_string(setup.live(&option)).unwrap();
        assert!(cfg.contains("cl_hud_minmode 0"), "{cfg}");
        let removed =
            return_to_stock_hud_to(&setup.profiles, &setup.tf2, &copy.id, unlocked()).unwrap();
        assert_eq!(removed.hud, None);
        assert!(!setup.live(layout).exists());
        assert!(!setup.live(&option).exists());
        assert_eq!(setup.manifest(&setup.id).hud, recorded);
    }

    #[test]
    fn a_snapshot_keeps_the_mastercomfig_release() {
        let setup = Setup::new();
        crate::cfg_layer::install_test_base(&setup.profiles, &setup.tf2, &setup.id);
        let addon = OfficialAddon::NoTutorial.rel_path();
        let files: Vec<(String, Vec<u8>)> = vec![
            (
                "tf/custom/mastercomfig-base.vpk".into(),
                crate::cfg_layer::test_base_vpk(),
            ),
            (addon.clone(), b"addon".to_vec()),
        ];
        let release = ComfigRelease {
            version: "9.100.1".into(),
            packages: files
                .iter()
                .map(|(path, bytes)| (path.clone(), crate::hash::sha256_hex(bytes)))
                .collect(),
        };
        apply_release_batch_to(
            &setup.profiles,
            &setup.tf2,
            &setup.id,
            &files,
            Some(&release),
            unlocked(),
        )
        .unwrap();
        let copy = setup.save("");
        assert_eq!(copy.comfig_release.as_ref(), Some(&release));

        setup.append(&addon, "by hand");
        assert_eq!(setup.save("").comfig_release, None);
        fs::remove_file(setup.live(&addon)).unwrap();
        assert_eq!(setup.save("").comfig_release, None);

        fs::write(setup.live(&addon), b"addon").unwrap();
        setup.activate(&copy.id);
        let profiles = &setup.profiles;
        set_comfig_addons_to(profiles, &setup.tf2, &copy.id, &[], &[], unlocked()).unwrap();
        assert!(!setup.live(&addon).exists());
        assert_eq!(setup.manifest(&setup.id).comfig_release, Some(release));
    }
}
