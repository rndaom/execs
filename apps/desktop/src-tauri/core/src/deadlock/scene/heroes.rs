//! The heroes a player can pick, as the game's own files list them.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::files::compiled;
use crate::deadlock::hideout::texture;
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Kv3Value, Source2Resource};
use crate::scene::files::GameFiles;
use crate::scene::hud::picture::png;
use crate::scene::keyvalues::{self, Entry};

const LIST: &str = "scripts/heroes.vdata";
const NAMES: &str = "resource/localization/citadel_gc_hero_names/citadel_gc_hero_names_english.txt";
/// A texture that holds a whole PNG file.
const FORMAT_PNG: u8 = 16;
/// The files a list is made from.
pub(super) const SOURCES: [&str; 2] = ["scripts/heroes.vdata_c", NAMES];
const MAX_PORTRAIT: u32 = 256;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Hero {
    /// The game's own name for it, such as `hero_inferno`.
    pub id: String,
    /// What players call it.
    pub name: String,
    /// `models/….vmdl`.
    pub model: String,
    pub skin: u32,
    /// The head from the top bar, `panorama/….vtex`.
    pub portrait: String,
    /// What the game's folders and files call it. Each belongs to one hero.
    pub words: Vec<String>,
}

/// Names that are a hero's own, then those it may share with others.
type Claims = [BTreeSet<String>; 2];

fn text<'a>(node: &'a Kv3Node, key: &str) -> &'a str {
    node.get(key).and_then(Kv3Node::as_str).unwrap_or_default()
}

/// `file://{images}/heroes/inferno_sm.psd` is built as `inferno_sm_psd.vtex`.
fn image(link: &str) -> Option<String> {
    let path = link.strip_prefix("file://{images}/")?;
    let (stem, kind) = path.rsplit_once('.')?;
    Some(format!("panorama/images/{stem}_{kind}.vtex"))
}

pub(super) fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

/// `kelvin_v2` and `kelvin` are the same hero's.
fn without_version(word: &str) -> &str {
    match word.rsplit_once("_v") {
        Some((start, number))
            if !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()) =>
        {
            start
        }
        _ => word,
    }
}

/// The folder a hero's model is in: `models/heroes_wip/mcginnis/…`.
pub(super) fn model_folder(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("models/heroes")?;
    let (_, rest) = rest.split_once('/')?;
    rest.split_once('/').map(|(folder, _)| folder)
}

fn claims(id: &str, name: &str, hero: &Kv3Node) -> Claims {
    let mut own = BTreeSet::from([id.strip_prefix("hero_").unwrap_or(id).to_string()]);
    let mut shared = BTreeSet::new();
    for key in ["m_strModelName", "m_strWIPModelName"] {
        if let Some(folder) = model_folder(text(hero, key)) {
            own.extend([folder.to_string(), without_version(folder).to_string()]);
        }
    }
    for (key, end) in [
        ("m_strIconImageSmall", "_sm"),
        ("m_strIconHeroCard", "_card"),
        ("m_strTopBarVertical", "_vertical"),
        ("m_strMinimapImage", "_mm"),
    ] {
        shared.extend(stem(text(hero, key)).strip_suffix(end).map(str::to_string));
    }
    let voice = stem(text(hero, "m_hGeneratedVOEventScript"));
    shared.extend(voice.strip_prefix("generated_vo_hero_").map(str::to_string));
    for key in [
        "m_hGameSoundEventScript",
        "m_strUIPortraitMap",
        "m_strLogoImageEnglish",
    ] {
        shared.insert(stem(text(hero, key)).to_string());
    }
    let spoken = name.to_lowercase();
    shared.insert(spoken.chars().filter(char::is_ascii_alphanumeric).collect());
    shared.retain(|word| !word.is_empty() && !own.contains(word));
    [own, shared]
}

fn names(files: &GameFiles) -> Vec<Entry> {
    let bytes = files.read(NAMES).unwrap_or_default();
    let mut file = keyvalues::parse(&keyvalues::decode(&bytes));
    for key in ["lang", "tokens"] {
        file = keyvalues::get(&file, key).map_or_else(Vec::new, |value| value.block().to_vec());
    }
    file
}

/// `hero_lady_geist` as `Lady Geist`, for a hero whose name is not known.
fn spelled(id: &str) -> String {
    let words = id.strip_prefix("hero_").unwrap_or(id).split('_');
    let words = words.map(|word| {
        let mut letters = word.chars();
        let first = letters.next().map(|c| c.to_ascii_uppercase());
        first.into_iter().chain(letters).collect::<String>()
    });
    words.collect::<Vec<_>>().join(" ")
}

/// By name, as the game orders them. A mod that brings its own list or names
/// does not change them.
pub fn list(files: &GameFiles) -> Vec<Hero> {
    let files = files.without_packs();
    let Some(bytes) = files.read(&compiled(LIST)) else {
        return Vec::new();
    };
    let list = Source2Resource::parse(&bytes)
        .ok()
        .and_then(|resource| decode_kv3(resource.block(b"DATA")?).ok());
    list.map_or_else(Vec::new, |list| from_list(&list.root, &names(&files)))
}

fn from_list(list: &Kv3Node, names: &[Entry]) -> Vec<Hero> {
    let named = |id: &str, end: &str| {
        let name = keyvalues::get_text(names, &format!("{}{end}:n", id.to_lowercase()));
        name.filter(|name| !name.is_empty())
    };
    let mut found: Vec<(String, Hero, Claims)> = Vec::new();
    for (id, hero) in list.as_object().unwrap_or_default() {
        let off = hero.get("m_bDisabled").map(|node| &node.value) == Some(&Kv3Value::Bool(true));
        // Released heroes may still be marked as in development.
        let released = text(hero, "m_eHeroDevelopmentState") == "EHeroDevState_Release";
        let model = text(hero, "m_strModelName").to_lowercase();
        if off || !released || model.is_empty() {
            continue;
        }
        let name = named(id, "").map_or_else(|| spelled(id), str::to_string);
        let order = named(id, "_sort").unwrap_or(&name).to_lowercase();
        let skin = hero.get("m_nModelSkin").and_then(Kv3Node::as_f64);
        let claims = claims(id, &name, hero);
        let hero = Hero {
            id: id.clone(),
            name,
            model,
            skin: skin.unwrap_or_default() as u32,
            portrait: image(text(hero, "m_strIconImageSmall")).unwrap_or_default(),
            words: Vec::new(),
        };
        found.push((order, hero, claims));
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));

    // Several heroes borrow another's sounds; a shared name then is that
    // hero's, or nobody's.
    let mut owners: BTreeMap<String, Option<usize>> = BTreeMap::new();
    for kind in 0..2 {
        let mut claimed: BTreeMap<&str, Option<usize>> = BTreeMap::new();
        for (at, (_, _, claims)) in found.iter().enumerate() {
            for word in &claims[kind] {
                let owner = claimed.entry(word).or_insert(Some(at));
                *owner = owner.filter(|own| *own == at);
            }
        }
        for (word, owner) in claimed {
            owners.entry(word.to_string()).or_insert(owner);
        }
    }
    let mut heroes: Vec<Hero> = found.into_iter().map(|(_, hero, _)| hero).collect();
    for (word, owner) in owners {
        if let Some(at) = owner {
            heroes[at].words.push(word);
        }
    }
    heroes
}

/// Which hero a word from a path belongs to.
pub struct Words<'a>(HashMap<&'a str, &'a str>);

impl<'a> Words<'a> {
    pub fn new(heroes: &'a [Hero]) -> Self {
        let words = |hero: &'a Hero| {
            let words = hero.words.iter();
            words.map(|word| (word.as_str(), hero.id.as_str()))
        };
        Self(heroes.iter().flat_map(words).collect())
    }

    /// The hero this is the whole name of.
    pub fn whole(&self, word: &str) -> Option<&'a str> {
        let known = self.0.get(word);
        known.or_else(|| self.0.get(without_version(word))).copied()
    }

    /// The hero a longer name such as `engineer_turret_psd` starts with.
    pub fn start(&self, name: &str) -> Option<&'a str> {
        let mut ends: Vec<usize> = name.match_indices('_').map(|(at, _)| at).take(8).collect();
        ends.push(name.len());
        ends.iter().rev().find_map(|&end| self.whole(&name[..end]))
    }

    /// As `start`, where the game also shortens names: `giga_storm`, `chess`.
    pub fn short(&self, name: &str) -> Option<&'a str> {
        let first = name.split('_').next().unwrap_or(name);
        self.start(name).or_else(|| {
            if first.len() < 4 {
                return None;
            }
            let mut heroes = self.0.iter().filter(|(word, _)| word.starts_with(first));
            let hero = heroes.next()?.1;
            heroes.all(|(_, other)| other == hero).then_some(*hero)
        })
    }
}

/// The hero's head as a PNG, 128 pixels wide, on nothing.
pub fn portrait(files: &GameFiles, hero: &Hero) -> Result<Vec<u8>, String> {
    let texture = files.read(&compiled(&hero.portrait));
    texture
        .and_then(|texture| picture(&texture))
        .ok_or_else(|| format!("{} has no picture.", hero.name))
}

fn picture(texture: &[u8]) -> Option<Vec<u8>> {
    if let Some(file) = whole_png(texture) {
        return Some(file);
    }
    let image = texture::decode(texture, MAX_PORTRAIT)?;
    png(image.width as usize, image.height as usize, &image.rgba)
}

/// The PNG some textures hold in place of pixels, only the parts that draw it.
fn whole_png(texture: &[u8]) -> Option<Vec<u8>> {
    const START: &[u8] = b"\x89PNG\r\n\x1a\n";
    let head = texture::header(texture)?;
    if head.format != FORMAT_PNG || head.width.max(head.height) > 1024 {
        return None;
    }
    let after = u32::from_le_bytes(texture.get(..4)?.try_into().ok()?) as usize;
    let mut rest = texture.get(after..)?.strip_prefix(START)?;
    let mut out = START.to_vec();
    loop {
        let len = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let chunk = rest.get(..len.checked_add(12)?)?;
        let kind = &chunk[4..8];
        if matches!(kind, b"IHDR" | b"PLTE" | b"tRNS" | b"IDAT" | b"IEND") {
            out.extend(chunk);
        }
        if kind == b"IEND" {
            return Some(out);
        }
        rest = &rest[chunk.len()..];
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::deadlock::kv3::{encode_kv3_v5, Kv3Document};

    /// A built file with one `DATA` block, and what follows it.
    pub fn resource(data: &[u8], after: &[u8]) -> Vec<u8> {
        let size = data.len() as u32;
        let head = [28 + size, 0x0001_000c, 8, 1];
        let mut out: Vec<u8> = head.iter().flat_map(|v| v.to_le_bytes()).collect();
        out.extend(b"DATA");
        out.extend([8u32, size].iter().flat_map(|v| v.to_le_bytes()));
        out.extend(data);
        out.extend(after);
        out
    }

    fn hero(folder: &str, picture: &str, sounds: &str) -> Vec<(String, Kv3Node)> {
        let string = |key: &str, value: String| (key.to_string(), Kv3Node::string(value));
        vec![
            string("m_eHeroDevelopmentState", "EHeroDevState_Release".into()),
            string(
                "m_strModelName",
                format!("models/heroes_wip/{folder}/{folder}.vmdl"),
            ),
            string(
                "m_strIconImageSmall",
                format!("file://{{images}}/heroes/{picture}_sm.psd"),
            ),
            string(
                "m_hGameSoundEventScript",
                format!("soundevents/hero/{sounds}.vsndevts"),
            ),
        ]
    }

    pub fn game_list() -> Kv3Node {
        let mut unready = hero("yeti", "yeti", "yeti");
        unready[0].1 = Kv3Node::string("EHeroDevState_InDevelopment");
        let mut off = hero("tank", "tank", "tank");
        off.push(("m_bDisabled".into(), Kv3Node::bool(true)));
        let mut skinned = hero("wraith_v2", "wraith", "wraith");
        skinned.push(("m_nModelSkin".into(), Kv3Node::int32(1)));
        let heroes = [
            ("hero_wraith", skinned),
            ("hero_forge", hero("mcginnis", "engineer", "forge")),
            ("hero_yeti", unready),
            ("hero_tank", off),
            ("hero_astro", hero("astro", "astro", "forge")),
            ("hero_doorman", hero("doorman", "doorman", "doorman")),
        ];
        let heroes = heroes.map(|(id, fields)| (id.to_string(), Kv3Node::object(fields)));
        Kv3Node::object(heroes.into())
    }

    pub const GAME_NAMES: &str = r#""lang" { "Tokens" {
        "hero_wraith:n" "Wraith"
        "hero_forge:n" "McGinnis"
        "hero_astro:n" "Holliday"
        "hero_doorman:n" "The Doorman"
        "hero_doorman_sort:n" "Doorman"
    } }"#;

    pub fn game_heroes() -> Vec<Hero> {
        let mut names = keyvalues::parse(GAME_NAMES);
        for key in ["lang", "tokens"] {
            names = keyvalues::get(&names, key).unwrap().block().to_vec();
        }
        from_list(&game_list(), &names)
    }

    pub fn vdata() -> Vec<u8> {
        let document = Kv3Document {
            format_guid: [0; 16],
            root: game_list(),
        };
        resource(&encode_kv3_v5(&document), &[])
    }

    #[test]
    fn lists_what_can_be_picked_by_name() {
        let heroes = game_heroes();
        let names: Vec<&str> = heroes.iter().map(|hero| hero.name.as_str()).collect();
        assert_eq!(names, ["The Doorman", "Holliday", "McGinnis", "Wraith"]);
        let wraith = &heroes[3];
        assert_eq!(wraith.id, "hero_wraith");
        assert_eq!(wraith.model, "models/heroes_wip/wraith_v2/wraith_v2.vmdl");
        assert_eq!(wraith.skin, 1);
        assert_eq!(wraith.portrait, "panorama/images/heroes/wraith_sm_psd.vtex");

        let unnamed = from_list(&game_list(), &[]);
        assert!(unnamed.iter().any(|hero| hero.name == "Doorman"));
        assert!(from_list(&Kv3Node::string("broken"), &[]).is_empty());
    }

    #[test]
    fn a_name_two_heroes_use_is_its_owners() {
        let heroes = game_heroes();
        let words = Words::new(&heroes);
        assert_eq!(words.whole("forge"), Some("hero_forge"));
        assert_eq!(words.whole("engineer"), Some("hero_forge"));
        assert_eq!(words.whole("mcginnis"), Some("hero_forge"));
        assert_eq!(words.whole("holliday"), Some("hero_astro"));
        assert_eq!(words.whole("wraith_v3"), Some("hero_wraith"));
        assert_eq!(words.whole("tank"), None);
        assert_eq!(words.start("engineer_turret_psd"), Some("hero_forge"));
        assert_eq!(words.start("engineers"), None);
        assert_eq!(words.short("holl_gun"), Some("hero_astro"));
        assert_eq!(words.short("mc_gun"), None);
    }

    /// A texture that holds a PNG file with some text in it.
    pub fn png_texture() -> Vec<u8> {
        let mut head = vec![0; 40];
        head[20] = 1;
        head[22] = 1;
        head[24] = 1;
        head[26] = FORMAT_PNG;
        head[27] = 1;
        let file = png(1, 1, &[10, 20, 30, 255]).unwrap();
        let note = b"\0\0\0\x04tEXtnote\0\0\0\0";
        let file = [&file[..33], note, &file[33..]].concat();
        resource(&head, &file)
    }

    #[test]
    fn a_picture_keeps_only_what_draws_it() {
        let texture = png_texture();
        let expected = png(1, 1, &[10, 20, 30, 255]).unwrap();
        assert_eq!(picture(&texture), Some(expected));
    }

    #[test]
    fn a_damaged_picture_is_no_picture() {
        let texture = png_texture();
        for end in 0..texture.len() {
            assert_eq!(picture(&texture[..end]), None, "{end}");
        }
        for at in 0..texture.len() {
            let mut texture = texture.clone();
            texture[at] = 0xff;
            let _ = picture(&texture);
        }
    }
}
