//! A change of one HUD option leaves the rest of the HUD as its author ships
//! it, and taking the change back gives the same files again.
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use execs_core::hud::install_hud_pack_to;
use execs_core::hud_schema_compat::parse_schema_file;
use execs_core::profile::{create_profile_record_to, load_manifest, set_active_profile_to};
use execs_core::{
    apply_fitting_hud_options, apply_schema_options_to, extract_hud_archive, parse_hud_schema,
    unavailable_controls, HudRecord, HudSchema, HudSource, HudTree,
};

const NONE: [&str; 0] = [];

type Options = BTreeMap<String, String>;

fn options(values: &[(&str, &str)]) -> Options {
    values
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

struct Profile {
    base: PathBuf,
    root: PathBuf,
    profiles: PathBuf,
    id: String,
    schema: HudSchema,
}

impl Profile {
    fn with(hud: &HudTree, schema: HudSchema, saved: Options) -> Self {
        execs_core::process_lock::ignore_programs_in_tests();
        let name = uuid::Uuid::new_v4().simple().to_string();
        let base = std::env::temp_dir().join(format!("execs-ho-{}", &name[..12]));
        let (root, profiles) = (base.join("game"), base.join("profiles"));
        fs::create_dir_all(root.join("tf/custom")).unwrap();
        fs::create_dir_all(root.join("tf/cfg")).unwrap();
        fs::write(root.join("tf/steam.inf"), b"appID=440\n").unwrap();
        let library = create_profile_record_to(&profiles, &root, "Main", NONE).unwrap();
        let id = library.profiles[0].id.clone();
        set_active_profile_to(&profiles, &root, &id, NONE).unwrap();
        let record = HudRecord {
            id: "a-hud".into(),
            hash: None,
            source: HudSource::HudDb,
            options: saved,
            files_sha256: None,
        };
        install_hud_pack_to(&profiles, &root, &id, hud, record, NONE).unwrap();
        Self {
            base,
            root,
            profiles,
            id,
            schema,
        }
    }

    fn save(&self, values: &Options) {
        apply_schema_options_to(
            &self.profiles,
            &self.root,
            &self.id,
            &self.schema,
            values.clone(),
            NONE,
        )
        .unwrap_or_else(|error| panic!("{values:?}: {}", error.message()));
    }

    fn record(&self) -> HudRecord {
        let manifest = load_manifest(&self.profiles, &self.id).unwrap();
        manifest.hud.unwrap()
    }

    /// The HUD in TF2, which has to be the one in the library.
    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        let manifest = load_manifest(&self.profiles, &self.id).unwrap();
        let own = manifest.files.iter().filter_map(|file| {
            let path = file.path.strip_prefix("tf/custom/a-hud/")?;
            let bytes = fs::read(self.root.join(&file.path)).unwrap();
            assert_eq!(execs_core::hash::sha256_hex(&bytes), file.sha256);
            Some((path.to_string(), bytes))
        });
        own.collect()
    }

    fn text(&self, path: &str) -> String {
        String::from_utf8(self.files().remove(path).unwrap()).unwrap()
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

const LAYOUT: &str = "scripts/hudlayout.res";
const MEDIC: &str = "resource/ui/hudmediccharge.res";
const LINES: &str = "scripts/hudanimations_custom.txt";

/// The files say something else than the schema's defaults in several places.
fn hud() -> HudTree {
    let mut hud = HudTree::default();
    for (path, text) in [
        ("info.vdf", "\"a hud\" { \"ui_version\" \"3\" }\n"),
        (LAYOUT, "\"Resource/HudLayout.res\"\n{\n\t\"Meter\"\n\t{\n\t\t\"xpos\"\t\"c-250\"\t// left\n\t}\n\t\"Crosshair\"\n\t{\n\t\t\"labelText\"\t\"0\"\n\t\t\"font\"\t\"Size:13 | Outline:OFF\"\n\t}\n}\n"),
        (MEDIC, "\"Resource/UI/HudMedicCharge.res\"\n{\n\t\"Label\"\n\t{\n\t\t\"ypos\"\t\"r100\"\n\t\t\"tall\"\t\"33\"\n\t}\n}\n"),
        (LINES, "event Healed\n{\n\tRunEvent Bonus 0.0\n\t//RunEvent Cross 0.0\n}\n"),
        ("styles/big_off/fonts.res", "\"Big\" { }\n"),
        ("styles/flat_off/fonts.res", "\"Flat\" { }\n"),
        ("extra/chat.res", "\"Chat\" { }\n"),
    ] {
        hud.insert(path, text.as_bytes().to_vec());
    }
    hud
}

fn schema() -> HudSchema {
    parse_hud_schema(
        r#"{"CustomizationsFolder":"extra","EnabledFolder":"extra/on","Controls":{"A":[
        {"Name":"glyph","Type":"Crosshair","Value":"<","Files":{"scripts/hudlayout.res":{"Crosshair":{"labelText":"$value"}}}},
        {"Name":"size","Type":"IntegerUpDown","Value":"18","Files":{"scripts/hudlayout.res":{
            "Crosshair":{"font":"Size:$value | Outline:{$outline ? ON : OFF}","tall":"$value"}}}},
        {"Name":"outline","Type":"Checkbox","Value":"false"},
        {"Name":"corner","Type":"Checkbox","Value":"false","Files":{
            "scripts/hudlayout.res":{"Meter":{"xpos":{"true":"125","false":"c155"},"ypos":{"true":"r30","false":"r85"}}},
            "resource/ui/hudmediccharge.res":{"Label":{"ypos":{"true":"13","false":"r112"},"tall":{"true":"43","false":"30"}}}}},
        {"Name":"centre","Type":"Checkbox","Value":"false","Files":{
            "Resource\\UI\\HudMedicCharge.res":{"Label":{"ypos":{"true":"c15","false":"r112"},"wide":{"true":"48","false":"110"}}}}},
        {"Name":"chat","Type":"Checkbox","Value":"false","FileName":"chat.res"},
        {"Name":"cross","Type":"Checkbox","Value":"false","Files":{"scripts/hudanimations_custom.txt":{
            "comment":["RunEvent Bonus"],"uncomment":["RunEvent Cross"]}}},
        {"Name":"style","Type":"ComboBox","Value":"0","Options":[
            {"Label":"None","Value":"0"},
            {"Label":"Big","Value":"1","RenameFile":{"OldName":"styles/big_off/","NewName":"styles/big/"}},
            {"Label":"Flat","Value":"2","RenameFile":{"OldName":"styles/flat_off/","NewName":"styles/flat/"},
             "Files":{"scripts/hudlayout.res":{"Meter":{"wide":"50"}}}}]}]}}"#,
    )
    .unwrap()
}

fn defaults(schema: &HudSchema, hud: &HudTree) -> Options {
    let blocked = unavailable_controls(schema, hud);
    let controls = schema.controls.values().flatten();
    controls
        .filter(|control| !blocked.contains_key(&control.name))
        .map(|control| (control.name.clone(), control.value.clone()))
        .collect()
}

#[test]
fn a_changed_option_writes_only_what_it_is_about() {
    let profile = Profile::with(&hud(), schema(), Options::new());
    let shipped = profile.files();
    profile.save(&options(&[("glyph", "+")]));
    let mut expected = shipped.clone();
    let layout = String::from_utf8(shipped[LAYOUT].clone()).unwrap();
    expected.insert(
        LAYOUT.into(),
        layout
            .replace("\"labelText\"\t\"0\"", "\"labelText\"\t\"+\"")
            .into(),
    );
    assert_eq!(profile.files(), expected);
    assert_eq!(profile.record().options, options(&[("glyph", "+")]));
}

#[test]
fn taking_changes_back_one_by_one_gives_the_same_files_each_time() {
    let profile = Profile::with(&hud(), schema(), Options::new());
    let changes = [
        ("corner", "true"),
        ("style", "1"),
        ("chat", "true"),
        ("cross", "true"),
        ("style", "2"),
        ("centre", "true"),
        ("outline", "true"),
        ("centre", "false"),
        ("chat", "false"),
        ("glyph", "+"),
        ("corner", "false"),
        ("style", "0"),
    ];
    let mut now = Options::new();
    let mut past = Vec::new();
    for (name, value) in changes {
        past.push((now.clone(), profile.files(), profile.record()));
        now.insert(name.into(), value.into());
        profile.save(&now);
        assert_eq!(profile.record().options, now);
    }
    for (options, files, record) in past.into_iter().rev() {
        profile.save(&options);
        assert_eq!(profile.files(), files, "back to {options:?}");
        assert_eq!(profile.record(), record);
    }
}

#[test]
fn an_option_that_matched_the_hud_already_changes_nothing_when_taken_back() {
    let profile = Profile::with(&hud(), schema(), Options::new());
    let shipped = profile.files();
    profile.save(&options(&[("glyph", "0")]));
    assert_eq!(profile.files(), shipped);
    profile.save(&options(&[("glyph", "0"), ("corner", "true")]));
    profile.save(&options(&[("glyph", "0")]));
    profile.save(&Options::new());
    assert_eq!(profile.files(), shipped);
}

#[test]
fn a_shared_place_gets_what_the_whole_schema_gives_it() {
    let label = |values: &[(&str, &str)]| {
        let profile = Profile::with(&hud(), schema(), Options::new());
        for at in 1..=values.len() {
            profile.save(&options(&values[..at]));
        }
        let text = profile.text(MEDIC);
        let value = |key: &str| {
            let line = text.lines().find(|line| line.contains(key))?;
            line.split('"').nth(3).map(str::to_string)
        };
        [value("ypos"), value("tall"), value("wide")].map(Option::unwrap_or_default)
    };
    assert_eq!(label(&[("corner", "true")]), ["r112", "43", ""]);
    assert_eq!(label(&[("centre", "true")]), ["c15", "33", "48"]);
    let both = ["c15", "43", "48"];
    assert_eq!(label(&[("corner", "true"), ("centre", "true")]), both);
    assert_eq!(label(&[("centre", "true"), ("corner", "true")]), both);
    let off_again = [("corner", "true"), ("centre", "true"), ("centre", "false")];
    assert_eq!(label(&off_again), ["r112", "43", "110"]);
}

#[test]
fn an_option_that_only_another_one_reads_writes_through_it() {
    let profile = Profile::with(&hud(), schema(), Options::new());
    profile.save(&options(&[("outline", "true")]));
    let text = profile.text(LAYOUT);
    assert!(text.contains("Size:18 | Outline:ON"), "{text}");
    assert!(!text.contains("tall"), "{text}");
}

/// Saved by a version that wrote every option with each save.
#[test]
fn a_profile_that_lists_every_option_changes_only_where_the_player_does() {
    let (schema, mut saved_hud) = (schema(), hud());
    let mut all = defaults(&schema, &saved_hud);
    all.insert("corner".into(), "true".into());
    let layer = execs_core::surface::CfgLayer::Vanilla;
    apply_fitting_hud_options(&mut saved_hud, &schema, "a-hud", &all, layer).unwrap();
    // The player moved it by hand since.
    let layout = String::from_utf8(saved_hud.files[LAYOUT].clone()).unwrap();
    assert!(layout.contains("\"125\""), "{layout}");
    saved_hud.insert(LAYOUT, layout.replace("\"125\"", "\"99\"").into());

    let profile = Profile::with(&saved_hud, schema, all.clone());
    let before = profile.files();
    profile.save(&all);
    assert_eq!(profile.files(), before);
    let mut changed = all.clone();
    changed.insert("glyph".into(), "+".into());
    profile.save(&changed);
    let layout = String::from_utf8(before[LAYOUT].clone()).unwrap();
    let mut expected = before.clone();
    let layout = layout.replace("\"labelText\"\t\"<\"", "\"labelText\"\t\"+\"");
    expected.insert(LAYOUT.into(), layout.into());
    assert_eq!(profile.files(), expected);
    profile.save(&all);
    assert_eq!(profile.files(), before);
    assert_eq!(profile.record().options, all);
}

#[test]
fn an_edit_made_by_hand_stays_when_an_option_is_taken_back() {
    let profile = Profile::with(&hud(), schema(), Options::new());
    profile.save(&options(&[("corner", "true")]));
    let edited = profile
        .text(LAYOUT)
        .replace("\t// left", "\t// mine")
        .replace("Size:13", "Size:14");
    let path = format!("tf/custom/a-hud/{LAYOUT}");
    execs_core::apply::write_owned_file_to(
        &profile.profiles,
        &profile.root,
        &profile.id,
        &path,
        edited.as_bytes(),
        NONE,
        Default::default(),
    )
    .unwrap();
    profile.save(&Options::new());
    let text = profile.text(LAYOUT);
    assert!(
        text.contains("// mine") && text.contains("Size:14"),
        "{text}"
    );
    // What the author had is not known for the edited file: the default.
    assert!(text.contains("\"c155\""), "{text}");
}

#[test]
#[ignore = "requires pinned HUD archives; set EXECS_HUD_AUDIT_FIXTURES"]
fn every_option_of_the_real_huds_can_be_taken_back() {
    let base = std::env::var_os("EXECS_HUD_AUDIT_FIXTURES").expect("set EXECS_HUD_AUDIT_FIXTURES");
    let read = |hud: &str| {
        let dir = Path::new(&base).join(hud);
        let hud_files = extract_hud_archive(&fs::read(dir.join("archive.bin")).unwrap()).unwrap();
        let raw = fs::read_to_string(dir.join("schema.json")).unwrap();
        let schema = parse_schema_file(&format!("{hud}.json"), &raw).unwrap();
        (hud_files.tree, schema)
    };

    let (hud, schema) = read("flawhud");
    let profile = Profile::with(&hud, schema, Options::new());
    let shipped = profile.files();
    profile.save(&options(&[("fh_val_xhair_style", "+")]));
    let changed: Vec<_> = profile.files().into_iter().collect();
    let differ = changed
        .iter()
        .filter(|(path, bytes)| shipped[path] != *bytes);
    assert_eq!(differ.count(), 1);
    profile.save(&Options::new());
    assert_eq!(profile.files(), shipped);
    drop(profile);

    for hud in ["budhud", "rayshud", "kbnhud"] {
        let (files, schema) = read(hud);
        let blocked = unavailable_controls(&schema, &files);
        let changes: Vec<(String, String)> = schema
            .controls
            .values()
            .flatten()
            .filter(|control| !blocked.contains_key(&control.name))
            .filter_map(|control| {
                let value = match control.control_type.to_ascii_lowercase().as_str() {
                    "checkbox" => (!matches!(control.value.as_str(), "true" | "1")).to_string(),
                    "combobox" => {
                        let choices = control.options.as_ref()?;
                        choices
                            .iter()
                            .rfind(|choice| choice.value != control.value)?
                            .value
                            .clone()
                    }
                    "integerupdown" => "17".into(),
                    "colorpicker" => "1 2 3 200".into(),
                    "crosshair" => "+".into(),
                    _ => return None,
                };
                Some((control.name.clone(), value))
            })
            .collect();
        // A profile's transaction takes a while with thousands of files.
        for changes in changes.chunks(changes.len().div_ceil(6)) {
            let mut now = Options::new();
            let profile = Profile::with(&files, schema.clone(), Options::new());
            let mut past = Vec::new();
            for (name, value) in changes.iter().take(5) {
                past.push((now.clone(), profile.files()));
                now.insert(name.clone(), value.clone());
                profile.save(&now);
            }
            for (options, files) in past.into_iter().rev() {
                profile.save(&options);
                let mut now = profile.files();
                now.retain(|path, bytes| files.get(path) != Some(bytes));
                let differ: Vec<_> = now.keys().collect();
                assert!(differ.is_empty(), "{hud}, back to {options:?}: {differ:?}");
                assert_eq!(profile.files().len(), files.len());
            }
        }
    }
}
