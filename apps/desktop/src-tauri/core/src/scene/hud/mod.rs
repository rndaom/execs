//! The player's HUD, drawn from its own files: layout, colours, fonts and
//! pictures, packed for the interface to place on a canvas.

mod animations;
mod font;
mod layout;
mod panel;
mod parts;
pub(crate) mod picture;
mod scheme;
mod tree;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;

use super::files::{self, GameFiles};
use super::pack::Pack;
use panel::{Look, Panel};
use parts::Builder;
use picture::{Picture, Room};

/// Pictures without a fixed size on screen keep at most this many pixels a side.
const LARGEST: u32 = 1024;
/// Pixels per HUD unit on a 4K screen.
const DENSEST: f64 = 4.5;
const MAX_PICTURES: usize = 256;
/// Of all pictures together, as they are unpacked.
const MAX_PIXELS: usize = 1 << 27;
/// Larger ones are unpacked one at a time.
const LARGE: usize = 2048 * 2048;
const MAX_LARGE: usize = 4096 * 4096;
const CORNERS: [&str; 4] = [
    "vgui/hud/800corner1",
    "vgui/hud/800corner2",
    "vgui/hud/800corner4",
    "vgui/hud/800corner3",
];

/// Drops what can never show. A hidden part stays, empty, while another is pinned to it.
fn prune(panel: &mut Panel) {
    if let Some(team) = &mut panel.team {
        prune(&mut team.panel);
    }
    if let Some(points) = &mut panel.points {
        prune(&mut points.icon);
    }
    let pinned: HashSet<String> = panel
        .kids
        .iter()
        .filter_map(|k| Some(k.pin.as_ref()?.0.clone()))
        .collect();
    let lead = panel.lead.clone();
    panel.kids.retain_mut(|kid| {
        if kid.can_show() {
            prune(kid);
            return true;
        }
        let place = Look {
            visible: Some(false),
            x: kid.look.x.take(),
            y: kid.look.y.take(),
            w: kid.look.w.take(),
            h: kid.look.h.take(),
            ..Look::default()
        };
        *kid = Panel {
            name: std::mem::take(&mut kid.name),
            look: place,
            in_parent: kid.in_parent,
            pin: kid.pin.take(),
            ..Panel::default()
        };
        pinned.contains(&kid.name) || lead.as_ref() == Some(&kid.name)
    });
}

/// As many pixels as a panel of this size covers on a large screen.
fn side_of(panel: &Panel, look: &Look) -> u32 {
    let units = |own: &Option<String>, or: &Option<String>| {
        let text = own.as_deref().or(or.as_deref());
        layout::is_plain(text).then(|| tree::number(text, 0.0))
    };
    let sizes = [units(&look.w, &panel.look.w), units(&look.h, &panel.look.h)];
    match sizes {
        [Some(w), Some(h)] if panel.fit && panel.slices.is_none() && panel.crop.is_none() => {
            ((w.max(h) * DENSEST) as u32)
                .clamp(32, LARGEST)
                .next_power_of_two()
        }
        _ => LARGEST,
    }
}

/// The pictures a HUD needs, each as large as its largest use.
#[derive(Default)]
struct Wanted(BTreeMap<String, u32>);

impl Wanted {
    fn add(&mut self, name: &Option<String>, side: u32) {
        if let Some(name) = name {
            let known = self.0.contains_key(name);
            if known || self.0.len() < MAX_PICTURES {
                let most = self.0.entry(name.clone()).or_default();
                *most = side.max(*most);
            }
        }
    }

    fn collect(&mut self, panel: &Panel) {
        self.add(&panel.look.picture, side_of(panel, &panel.look));
        for look in panel.on.values() {
            self.add(&look.picture, side_of(panel, look));
        }
        if let Some(border) = &panel.border {
            self.add(&border.picture, LARGEST);
        }
        if let Some(points) = &panel.points {
            let side = side_of(
                &Panel {
                    fit: true,
                    ..Panel::default()
                },
                &points.icon.look,
            );
            points
                .pictures
                .values()
                .for_each(|p| self.add(&Some(p.clone()), side));
        }
        if let Some(team) = &panel.team {
            let side = ((team.max * DENSEST) as u32)
                .clamp(32, 256)
                .next_power_of_two();
            team.pictures
                .values()
                .for_each(|p| self.add(&Some(p.clone()), side));
        }
    }

    /// Reads them side by side; most of a HUD's build time is spent here.
    fn read(self, files: &GameFiles) -> Vec<(String, Picture)> {
        let list: Vec<(String, u32)> = self.0.into_iter().collect();
        let (next, left) = (AtomicUsize::new(0), AtomicUsize::new(MAX_PIXELS));
        let room = |each| Room { each, left: &left };
        let work = || {
            let mut done = Vec::new();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some((name, side)) = list.get(i) else {
                    return done;
                };
                done.push((i, picture::read(files, name, *side, &room(LARGE))));
            }
        };
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(8));
        let mut done: Vec<(usize, Option<Picture>)> = std::thread::scope(|scope| {
            let running: Vec<_> = (0..threads).map(|_| scope.spawn(work)).collect();
            running
                .into_iter()
                .flat_map(|t| t.join().unwrap_or_default())
                .collect()
        });
        done.sort_by_key(|d| d.0);
        list.into_iter()
            .zip(done)
            .filter_map(|((name, side), (_, picture))| {
                let picture =
                    picture.or_else(|| picture::read(files, &name, side, &room(MAX_LARGE)))?;
                Some((name, picture))
            })
            .collect()
    }
}

/// Packs the HUD `files` shows: the player's own when it is on top, else the game's.
pub fn build(files: &GameFiles) -> Result<Vec<u8>, String> {
    if !files.exists("scripts/hudlayout.res") {
        return Err("TF2's HUD files are missing.".into());
    }
    let hud = Builder::new(files);
    let mut parts = [
        ("health", hud.health()),
        ("ammo", hud.ammo()),
        ("class", hud.class()),
        ("points", hud.points()),
        ("timer", hud.timer()),
    ];
    let mut wanted = Wanted::default();
    let mut letters: BTreeMap<String, BTreeSet<u32>> = BTreeMap::new();
    let mut names = BTreeSet::new();
    for (_, part) in &mut parts {
        prune(part);
        part.every(&mut |p| names.extend(p.text.clone().filter(|t| t.starts_with('#'))));
    }
    let words = hud.words(&names);
    for (_, part) in &mut parts {
        part.every(&mut |p| {
            if let Some(word) = p.text.as_ref().and_then(|t| words.get(t)) {
                p.text = Some(word.clone());
            }
            wanted.collect(p);
            let fonts = std::iter::once(&p.look).chain(p.on.values());
            for font in fonts.filter_map(|l| l.font.as_ref()) {
                let text = p.text.as_deref().unwrap_or_default().chars();
                letters.entry(font.clone()).or_default().extend(
                    text.flat_map(|c| c.to_uppercase().chain([c]))
                        .map(u32::from),
                );
            }
        });
    }
    let mut faces: BTreeMap<String, scheme::Face> = letters
        .keys()
        .filter_map(|name| Some((name.clone(), hud.scheme.face_of(name)?)))
        .collect();
    for corner in CORNERS {
        wanted.add(&Some(corner.into()), 64);
    }
    for bitmap in faces.values().filter_map(|f| f.bitmap.as_ref()) {
        wanted.add(&Some(bitmap.picture.clone()), LARGEST);
    }

    let mut pack = Pack::new();
    let mut numbers: BTreeMap<String, usize> = BTreeMap::new();
    let mut pictures = Vec::new();
    let mut keep = |picture: Picture| {
        pictures.push(json!({
            "view": pack.view(&picture.png, None),
            "width": picture.width,
            "height": picture.height,
            "bounds": picture.bounds,
        }));
        pictures.len() - 1
    };
    for (name, picture) in wanted.read(files) {
        numbers.insert(name, keep(picture));
    }
    let mut covers = hud.covers().take(MAX_PICTURES);
    let left = AtomicUsize::new(MAX_PIXELS);
    let room = Room {
        each: MAX_LARGE,
        left: &left,
    };
    let clear = covers.find_map(|name| picture::refraction(files, &name, LARGEST, &room));
    let clear = clear.map(keep);
    let find = |name: &Option<String>| numbers.get(name.as_ref()?).copied();
    for (_, part) in &mut parts {
        part.every(&mut |p| {
            p.look.tex = find(&p.look.picture);
            for look in p.on.values_mut() {
                look.tex = find(&look.picture);
            }
            if let Some(border) = &mut p.border {
                border.tex = find(&border.picture);
            }
            let number = |all: &BTreeMap<String, String>| {
                all.iter()
                    .filter_map(|(k, name)| Some((k.clone(), *numbers.get(name)?)))
                    .collect()
            };
            if let Some(points) = &mut p.points {
                points.tex = number(&points.pictures);
            }
            if let Some(team) = &mut p.team {
                team.tex = number(&team.pictures);
            }
        });
    }

    let mut used: BTreeMap<usize, BTreeSet<u32>> = BTreeMap::new();
    for (name, face) in &faces {
        if let Some(file) = face.file {
            used.entry(file).or_default().extend(&letters[name]);
        }
    }
    let mut font_files = Vec::new();
    let mut places = BTreeMap::new();
    for (index, extra) in used {
        let wanted = |c: u32| (0x20..0x180).contains(&c) || extra.contains(&c);
        let bytes = hud.scheme.file(index).trimmed(wanted);
        places.insert(index, font_files.len());
        font_files.push(json!({
            "view": pack.view(&bytes, None),
            "key": format!("{:08x}", crc32fast::hash(&bytes)),
        }));
    }
    for face in faces.values_mut() {
        face.file = face.file.and_then(|f| places.get(&f).copied());
        if let Some(bitmap) = &mut face.bitmap {
            bitmap.tex = numbers.get(&bitmap.picture).copied();
        }
    }
    let parts: BTreeMap<_, _> = parts.into_iter().collect();
    let mut extras = json!({
        "parts": parts,
        "faces": faces,
        "files": font_files,
        "pictures": pictures,
        "corners": CORNERS.map(|c| numbers.get(c).copied()),
    });
    if let Some(clear) = clear {
        extras["clear"] = clear.into();
    }
    pack.extras.insert("hud".into(), extras);
    Ok(pack.finish(&[]))
}

/// The font the HUD writes the label `name` of `file` in, with only plain letters and signs.
pub fn label_font(files: &GameFiles, file: &str, name: &str) -> Result<Vec<u8>, String> {
    let read = || {
        let reader = tree::Reader::new(files);
        let layout = reader.load(&files::normalize(file)?)?;
        let asked = layout.block(&name.to_lowercase())?.get("font")?;
        let scheme = scheme::Scheme::read(&reader);
        let key = scheme.font(&reader, Some(asked))?;
        // An unknown name would be written in the HUD's ordinary letters.
        if key != asked.trim().to_lowercase() {
            return None;
        }
        let font = scheme.file(scheme.face_of(&key)?.file?);
        Some(font.trimmed(|c| (0x20..0x7f).contains(&c)))
    };
    read().ok_or_else(|| "This HUD's font can't be read.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hud() -> Vec<(&'static str, Vec<u8>)> {
        let pixel = [255, 0, 0, 255];
        vec![
            (
                "scripts/hudlayout.res",
                b"L { HudPlayerStatus { xpos c-300 ypos p-0.05 wide f0 tall 700 } HudWeaponAmmo { xpos r90 ypos 400 wide 80 tall 40 } HudMatchStatus { wide f0 tall f0 } HudControlPointIcons { ypos 410 wide f0 tall 100 } }".to_vec(),
            ),
            (
                "scripts/hudanimations.txt",
                b"event HudHealthDyingPulse { Animate PlayerStatusHealthValue FgColor \"Low\" Linear 0 0.1 RunEvent HudHealthDyingPulseLoop 0.4 }".to_vec(),
            ),
            (
                "resource/clientscheme.res",
                b"S { Colors { Low \"9 8 7 255\" } CustomFontFiles { 1 resource/a.ttf } Fonts { Default { 1 { name hud tall 20 } } } Borders { Thin { left { 1 { color Low } } } } }".to_vec(),
            ),
            ("resource/a.ttf", font::tests::font()),
            (
                "resource/ui/hudplayerhealth.res",
                b"R { HudPlayerHealth { xpos c-10 ypos r60 wide 80 tall 40 } PlayerStatusHealthImageBG { ControlName ImagePanel wide 40 tall 40 image ../hud/bg scaleImage 1 border Thin } PlayerStatusHealthValue { ControlName CExLabel pin_to_sibling PlayerStatusHealthImageBG wide 40 tall 20 labelText %Health% } Gone { ControlName ImagePanel visible 0 image ../hud/bg } }".to_vec(),
            ),
            (
                "resource/ui/hudammoweapons.res",
                b"R { AmmoInClip { ControlName CExLabel wide 40 tall 20 labelText %Ammo% } }".to_vec(),
            ),
            (
                "resource/ui/hudmatchstatus.res",
                b"R { ObjectiveStatusTimePanel { ControlName X xpos cs-0.5 wide 40 tall 20 } TeamStatus { ControlName X wide f0 tall 20 playerpanels_kv { wide 20 tall 20 classimage { ControlName ImagePanel wide 20 tall 20 scaleImage 1 } } } RoundCounter { wide 300 tall 25 Background { ypos 9999 } } }".to_vec(),
            ),
            (
                "resource/ui/hudroundcounter.res",
                b"R { Background { ControlName ImagePanel ypos 1 wide 40 tall 9 image ../hud/bg } }".to_vec(),
            ),
            (
                "resource/ui/controlpointicon.res",
                b"R { ControlPointIcon { wide 20 tall 20 } }".to_vec(),
            ),
            (
                "materials/vgui/../hud/bg.vmt",
                Vec::new(),
            ),
            (
                "materials/hud/bg.vmt",
                b"UnlitGeneric { $basetexture hud/bg $translucent 1 }".to_vec(),
            ),
            ("materials/hud/bg.vtf", picture::tests::vtf(1, 1, &[&pixel])),
        ]
    }

    fn files(list: &[(&'static str, Vec<u8>)]) -> GameFiles {
        let mut files = GameFiles::default();
        let all = list.iter().map(|(k, v)| (k.to_string(), v.clone()));
        files.put_memory_first(all.collect());
        files
    }

    fn extras(pack: &[u8]) -> serde_json::Value {
        let size = u32::from_le_bytes(pack[12..16].try_into().unwrap()) as usize;
        let gltf: serde_json::Value = serde_json::from_slice(&pack[20..20 + size]).unwrap();
        gltf["scenes"][0]["extras"]["hud"].clone()
    }

    #[test]
    fn packs_only_what_can_show() {
        let hud = extras(&build(&files(&hud())).unwrap());
        assert_eq!(hud["pictures"].as_array().unwrap().len(), 1);
        assert_eq!(hud["files"].as_array().unwrap().len(), 1);
        let health = &hud["parts"]["health"];
        let kids = health["kids"].as_array().unwrap();
        assert_eq!(kids.len(), 2);
        assert_eq!(health["lead"], "playerstatushealthimagebg");
        assert_eq!(health["parent"]["x"], "c-300");
        assert_eq!(health["parent"]["y"], "p-0.05");
        assert_eq!(hud["parts"]["ammo"].get("parent"), None);
        assert_eq!(kids[0]["tex"], 0);
        assert_eq!(kids[0]["border"]["lines"][0][0][0], 9);
        assert_eq!(kids[1]["on"]["low"]["color"][1], 8);
        // The file around the round counter has the last word on what is in it.
        let timer = hud["parts"]["timer"]["kids"].as_array().unwrap();
        let counter = timer.iter().find(|k| k["name"] == "roundcounter").unwrap();
        assert_eq!(counter["kids"][0]["y"], "9999");
        assert_eq!(counter["kids"][0]["w"], "40");
        assert_eq!(hud["faces"]["default"]["file"], 0);
        assert!(build(&GameFiles::default()).is_err());
    }

    #[test]
    fn a_labels_font_comes_as_the_hud_has_it() {
        let mut hud = hud();
        hud.push((
            "#own/cross.res",
            b"R { Cross { font \"Default\" } Other { font Nowhere } Bare { } }".to_vec(),
        ));
        let files = files(&hud);
        let font = label_font(&files, "#own/Cross.res", "Cross").unwrap();
        assert!(font::FontFile::read(font).is_some());
        for (file, name) in [
            ("#own/cross.res", "Other"),
            ("#own/cross.res", "Bare"),
            ("#own/cross.res", "Gone"),
            ("#own/none.res", "Cross"),
            ("../../cfg/config.cfg", "Cross"),
        ] {
            assert!(label_font(&files, file, name).is_err(), "{file} {name}");
        }
    }

    const REFRACT: &str = "Refract { $normalmap any $refractamount 0 }";
    const FAINT: [u8; 4] = [128, 128, 255, 90];

    /// The HUD with a picture of this material on top.
    fn covered(panel: &str, material: &str) -> serde_json::Value {
        let mut hud = hud();
        let layout = String::from_utf8(hud[0].1.clone()).unwrap();
        let layout = layout.trim_end_matches('}');
        let panel = format!("Any {{ ControlName ImagePanel image replay/any {panel} }}");
        hud[0].1 = format!("{layout} {panel} }}").into_bytes();
        hud.push(("materials/vgui/replay/any.vmt", material.into()));
        hud.push(("materials/any.vtf", picture::tests::vtf(1, 1, &[&FAINT])));
        extras(&build(&files(&hud)).unwrap())
    }

    #[test]
    fn finds_what_makes_the_held_weapon_see_through() {
        for panel in [
            "wide f0 tall 480",
            "wide 854 tall f0 visible 1 enabled 1",
            "xpos -10 wide 900 tall 500",
        ] {
            let hud = covered(panel, REFRACT);
            assert_eq!(hud["pictures"].as_array().unwrap().len(), 2, "{panel}");
            assert_eq!(hud["clear"], 1, "{panel}");
        }
        let files = files(&[
            ("materials/vgui/any.vmt", REFRACT.into()),
            ("materials/any.vtf", picture::tests::vtf(1, 1, &[&FAINT])),
        ]);
        let left = picture::tests::left();
        let room = picture::tests::all(&left);
        let map = picture::refraction(&files, "vgui/any", LARGEST, &room).unwrap();
        assert_eq!(picture::tests::unpack(&map.png)[1..], FAINT);
    }

    #[test]
    fn a_hidden_cover_changes_nothing() {
        for hidden in ["visible 0", "enabled 0", "xpos 9999"] {
            let hud = covered(&format!("wide f0 tall 480 {hidden}"), REFRACT);
            assert_eq!(hud.get("clear"), None, "{hidden}");
        }
    }

    #[test]
    fn a_small_refracting_panel_is_no_cover() {
        for panel in ["wide 200 tall 480", "wide f0 tall 40"] {
            assert_eq!(covered(panel, REFRACT).get("clear"), None, "{panel}");
        }
    }

    #[test]
    fn only_a_refracting_material_with_a_texture_is_a_cover() {
        for material in [
            "UnlitGeneric { $basetexture any $normalmap any }",
            "Refract { $normalmap nothing }",
        ] {
            let hud = covered("wide f0 tall 480", material);
            assert_eq!(hud.get("clear"), None, "{material}");
        }
    }

    #[test]
    fn survives_damaged_files() {
        let good = hud();
        for i in 0..good.len() {
            let bytes = &good[i].1;
            for step in 1..12 {
                let mut bad = good.clone();
                let at = bytes.len() * step / 12;
                bad[i].1.truncate(at);
                let _ = build(&files(&bad));
                if at < bytes.len() {
                    bad[i].1 = bytes.clone();
                    bad[i].1[at] ^= 0xff;
                    let _ = build(&files(&bad));
                }
            }
        }
    }
}
