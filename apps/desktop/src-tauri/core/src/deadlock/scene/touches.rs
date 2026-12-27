//! What a mod changes, told from the names of its files alone.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::Serialize;

use super::heroes::{model_folder, stem, Hero, Words};

/// A mod for more heroes than this, such as a pack of every sound, is for the
/// game as a whole: it belongs to none of them.
const MANY_HEROES: usize = 8;
/// For one mod. More than any page can show.
const MAX_SHARES: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Model,
    Texture,
    Effect,
    Sound,
    /// The hero's pictures and name in menus and the top bar.
    Portrait,
    Hud,
    Map,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct Touch {
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hero: Option<String>,
    /// How many files that is.
    pub files: usize,
}

/// Files of another installed mod that this one has as well.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Share {
    pub id: String,
    #[serde(flatten)]
    pub touch: Touch,
}

type Seen<'a> = (Kind, Option<&'a str>);
type Counts<'a> = BTreeMap<Seen<'a>, usize>;

/// `None` for files that say nothing about a look, such as a readme or translations.
fn touch_of<'a>(path: &str, words: &Words<'a>) -> Option<Seen<'a>> {
    let path = path.to_lowercase();
    let parts: Vec<&str> = path.split('/').take(16).collect();
    let (file, folders) = parts.split_last()?;
    let (top, folders) = folders.split_first()?;
    let name = stem(file);
    let in_folder = || folders.iter().find_map(|folder| words.whole(folder));
    let first = folders.first().copied().unwrap_or_default();
    Some(match *top {
        "models" => match first {
            _ if first.starts_with("heroes") => {
                let hero = model_folder(&path).and_then(|folder| words.start(folder));
                let texture = file.contains(".vtex") || file.contains(".vmat");
                let kind = if texture { Kind::Texture } else { Kind::Model };
                (kind, hero)
            }
            "abilities" | "particle" | "weapons" => {
                (Kind::Effect, in_folder().or_else(|| words.start(name)))
            }
            "npc" | "npc_units" | "hideout" | "animgraph2" | "ui" | "dev" | "editor" => {
                (Kind::Other, None)
            }
            _ => (Kind::Map, None),
        },
        "materials" => match first {
            "particle" => (Kind::Effect, in_folder()),
            "voting" | "dev" | "editor" | "tools" => (Kind::Other, None),
            _ => (Kind::Map, None),
        },
        "particles" => (Kind::Effect, in_folder()),
        "sounds" if first.is_empty() => (Kind::Sound, words.start(name)),
        "sounds" => (Kind::Sound, in_folder()),
        "soundevents" => {
            let name = name.strip_prefix("generated_vo_hero_").unwrap_or(name);
            let hero = words.whole(name).filter(|_| !first.is_empty());
            (Kind::Sound, hero)
        }
        "soundstacks" => (Kind::Sound, None),
        "panorama" => match folders {
            ["images", "heroes", ..] => (Kind::Portrait, words.start(name)),
            ["images", "hud", "abilities" | "hero_specific", rest @ ..] => {
                let name = rest.first().copied().unwrap_or(name);
                (Kind::Hud, words.short(name))
            }
            _ => (Kind::Hud, None),
        },
        "maps" | "postprocessing" => (Kind::Map, None),
        "" | "resource" | "deadlockforge" => return None,
        _ => (Kind::Other, None),
    })
}

fn told(counts: &Counts<'_>) -> Vec<Touch> {
    let heroes: BTreeSet<&str> = counts.keys().filter_map(|(_, hero)| *hero).collect();
    let many = heroes.len() > MANY_HEROES;
    let mut told = Counts::new();
    for ((kind, hero), files) in counts {
        *told.entry((*kind, hero.filter(|_| !many))).or_default() += files;
    }
    let touch = |((kind, hero), files): (Seen<'_>, usize)| Touch {
        kind,
        hero: hero.map(str::to_string),
        files,
    };
    told.into_iter().map(touch).collect()
}

/// Each kind and hero once.
pub fn of<'p>(paths: impl IntoIterator<Item = &'p str>, heroes: &[Hero]) -> Vec<Touch> {
    let words = Words::new(heroes);
    let mut counts = Counts::new();
    for touch in paths.into_iter().filter_map(|path| touch_of(path, &words)) {
        *counts.entry(touch).or_default() += 1;
    }
    if counts.is_empty() {
        counts.insert((Kind::Other, None), 0);
    }
    told(&counts)
}

/// For each mod the others that hold a file of the same path, and what those
/// files are.
pub fn shares(mods: &[(&str, &[String])], heroes: &[Hero]) -> Vec<Vec<Share>> {
    let words = Words::new(heroes);
    let mut owners: HashMap<&str, Vec<usize>> = HashMap::new();
    for (at, (_, paths)) in mods.iter().enumerate() {
        for path in *paths {
            let own = owners.entry(path).or_default();
            if own.last() != Some(&at) {
                own.push(at);
            }
        }
    }
    // Large packs share thousands of files, always between the same few mods.
    let mut groups: HashMap<Vec<usize>, Counts<'_>> = HashMap::new();
    for (path, own) in owners {
        if own.len() > 1 {
            if let Some(touch) = touch_of(path, &words) {
                *groups.entry(own).or_default().entry(touch).or_default() += 1;
            }
        }
    }
    let mut pairs: BTreeMap<(usize, usize), Counts<'_>> = BTreeMap::new();
    for (own, touches) in &groups {
        for &one in own {
            for &other in own.iter().filter(|&&other| other != one) {
                let pair = pairs.entry((one, other)).or_default();
                for (touch, files) in touches {
                    *pair.entry(*touch).or_default() += files;
                }
            }
        }
    }
    let mut out = vec![Vec::new(); mods.len()];
    for ((one, other), touches) in pairs {
        let own: &mut Vec<Share> = &mut out[one];
        let id = mods[other].0;
        let shares = told(&touches).into_iter().map(|touch| Share {
            id: id.to_string(),
            touch,
        });
        let room = MAX_SHARES - own.len();
        own.extend(shares.take(room));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::heroes::tests::game_heroes;
    use super::*;

    fn touch(kind: Kind, hero: &str, files: usize) -> Touch {
        Touch {
            kind,
            hero: (!hero.is_empty()).then(|| hero.to_string()),
            files,
        }
    }

    #[test]
    fn tells_what_a_file_changes_from_where_it_is() {
        let heroes = game_heroes();
        for (path, kind, hero) in [
            (
                "models/heroes_wip/mcginnis/mcginnis.vmdl_c",
                Kind::Model,
                "hero_forge",
            ),
            (
                "models/heroes_staging/wraith_v2/materials/coat_color.vtex_c",
                Kind::Texture,
                "hero_wraith",
            ),
            ("models/heroes_wip/yeti/yeti.vmdl_c", Kind::Model, ""),
            (
                "models/abilities/engineer_turret.vmdl_c",
                Kind::Effect,
                "hero_forge",
            ),
            (
                "particles/weapon_fx/astro/shot.vpcf_c",
                Kind::Effect,
                "hero_astro",
            ),
            ("sounds/vo/forge/hello_01.vsnd_c", Kind::Sound, "hero_forge"),
            ("sounds/ui/buy.vsnd_c", Kind::Sound, ""),
            (
                "soundevents/vo/generated_vo_hero_wraith.vsndevts_c",
                Kind::Sound,
                "hero_wraith",
            ),
            ("soundevents/music.vsndevts_c", Kind::Sound, ""),
            (
                "Panorama/images/heroes/engineer_card_psd.vtex_c",
                Kind::Portrait,
                "hero_forge",
            ),
            (
                "panorama/images/hud/abilities/holl/lasso_psd.vtex_c",
                Kind::Hud,
                "hero_astro",
            ),
            ("panorama/styles/hud.vcss_c", Kind::Hud, ""),
            ("maps/dl_midtown.vpk", Kind::Map, ""),
            ("scripts/abilities.vdata_c", Kind::Other, ""),
        ] {
            assert_eq!(of([path], &heroes), [touch(kind, hero, 1)], "{path}");
        }
        let nothing = [touch(Kind::Other, "", 0)];
        for path in ["readme.txt", "", "/", "resource/localization/x.txt"] {
            assert_eq!(of([path], &heroes), nothing, "{path}");
        }
    }

    #[test]
    fn a_pack_for_most_heroes_is_for_none() {
        let hero = |at: usize| Hero {
            id: format!("hero_{at}"),
            words: vec![at.to_string()],
            ..Hero::default()
        };
        let heroes: Vec<Hero> = (0..=MANY_HEROES).map(hero).collect();
        let path = |at: usize| format!("sounds/vo/{at}/hello.vsnd_c");
        let paths: Vec<String> = (0..=MANY_HEROES).map(path).collect();
        let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
        let few = of(paths[1..].iter().copied(), &heroes);
        assert_eq!(few.len(), MANY_HEROES);
        assert!(few.iter().all(|touch| touch.hero.is_some()));
        assert_eq!(of(paths, &heroes), [touch(Kind::Sound, "", 9)]);
    }

    #[test]
    fn mods_share_the_files_of_one_path() {
        let heroes = game_heroes();
        let paths = |paths: &[&str]| paths.iter().map(ToString::to_string).collect::<Vec<_>>();
        let model = "models/heroes_wip/mcginnis/mcginnis.vmdl_c";
        let one = paths(&[
            model,
            "sounds/vo/forge/a.vsnd_c",
            "sounds/vo/forge/b.vsnd_c",
            "readme.txt",
        ]);
        let two = paths(&["sounds/vo/forge/a.vsnd_c", "readme.txt"]);
        let three = paths(&[
            model,
            "sounds/vo/forge/a.vsnd_c",
            "sounds/vo/forge/b.vsnd_c",
        ]);
        let mods = [
            ("one", one.as_slice()),
            ("two", two.as_slice()),
            ("three", three.as_slice()),
            ("alone", &[]),
        ];
        let share = |id: &str, kind, files| Share {
            id: id.into(),
            touch: touch(kind, "hero_forge", files),
        };
        let shares = shares(&mods, &heroes);
        assert_eq!(
            shares[0],
            [
                share("two", Kind::Sound, 1),
                share("three", Kind::Model, 1),
                share("three", Kind::Sound, 2),
            ]
        );
        assert_eq!(
            shares[1],
            [share("one", Kind::Sound, 1), share("three", Kind::Sound, 1)]
        );
        assert!(shares[3].is_empty());
        let json = serde_json::to_string(&shares[1][0]).unwrap();
        assert_eq!(
            json,
            r#"{"id":"one","kind":"sound","hero":"hero_forge","files":1}"#
        );
    }
}
