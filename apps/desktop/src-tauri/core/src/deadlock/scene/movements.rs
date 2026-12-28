//! Finds a hero's movements the way the game does, through its animation graph.
//! Folders and even the hero's own name differ from one to the next, so clips
//! are known only by the last part of their paths.

use std::collections::{HashSet, VecDeque};

use super::files::compiled;
use crate::deadlock::hideout::kv::{arr, text};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};
use crate::scene::files::GameFiles;

/// A hero's graph leads to about forty others.
const MAX_GRAPHS: usize = 400;
/// Together they are a few megabytes.
const MAX_GRAPH_BYTES: usize = 128 * 1024 * 1024;
/// A graph names about ten of each.
const MAX_FOUND: usize = 20_000;

/// How a hero is shown in menus, best first. Many are leaps or seats that only
/// look right there.
const MENU: [&str; 12] = [
    "ui_hero_select",
    "ui_pose",
    "ui_hero_pose",
    "hero_pose",
    "ui_pose_alt",
    "ui_main_menu",
    "ui_shop_idle",
    "ui_shop",
    "shop_ui_idle",
    "primary_shop_menu_idle",
    "ui_hero_info",
    "ui_matchmaking",
];
/// At ease, best first.
const IDLE: [&str; 8] = [
    "out_of_combat_stand_idle",
    "outofcombat_stand_idle",
    "out_of_combat_idle",
    "hideout_stand_idle",
    "idle_hideout",
    "weapon_stand_idle",
    "weapon_idle",
    "stand_idle",
];
/// Ready to shoot.
const READY: [&str; 3] = ["weapon_stand_idle", "weapon_idle", "stand_idle"];
/// How to change that to aim up, ahead and down.
const AIM: [&str; 5] = [
    "aim_weapon_idle",
    "aim_weapon_idle_center",
    "aim_idle",
    "aim_idle_center",
    "idle_aim",
];

#[derive(Debug, Default, PartialEq)]
pub struct Movements {
    pub menu: Vec<String>,
    pub idle: Option<String>,
    pub ready: Option<String>,
    pub aim: Option<String>,
}

/// The DATA block of a compiled file.
pub fn data(files: &GameFiles, path: &str) -> Option<Kv3Node> {
    unpacked(&files.read(&compiled(path))?)
}

fn unpacked(raw: &[u8]) -> Option<Kv3Node> {
    let res = Source2Resource::parse(raw).ok()?;
    Some(decode_kv3(res.block(b"DATA")?).ok()?.root)
}

/// `model` is the DATA block of the hero's model.
pub fn find(files: &GameFiles, model: &Kv3Node) -> Movements {
    find_within(files, model, MAX_GRAPH_BYTES)
}

/// `left` is how many bytes of graphs may still be read.
fn find_within(files: &GameFiles, model: &Kv3Node, mut left: usize) -> Movements {
    let list = model.get("m_animGraph2Refs").map(arr).unwrap_or_default();
    // The hero's own graph comes before the one for menus.
    let mut graphs: Vec<&Kv3Node> = list.iter().collect();
    graphs.sort_by_key(|g| text(g, "m_sIdentifier") == "ui");
    let mut next: VecDeque<String> = graphs
        .iter()
        .map(|g| path_of(text(g, "m_hGraph")))
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut clips: Vec<String> = Vec::new();
    while let Some(graph) = next.pop_front() {
        if graph.is_empty() || seen.len() >= MAX_GRAPHS || !seen.insert(graph.clone()) {
            continue;
        }
        let Some(raw) = files.read(&compiled(&graph)) else {
            continue;
        };
        let Some(rest) = left.checked_sub(raw.len()) else {
            break;
        };
        left = rest;
        let Some(data) = unpacked(&raw) else {
            continue;
        };
        for item in data.get("m_resources").map(arr).unwrap_or_default() {
            if clips.len() + next.len() >= MAX_FOUND {
                break;
            }
            let path = path_of(item.as_str().unwrap_or(""));
            if path.contains(".vnmclip") {
                clips.push(path);
            } else if path.contains(".vnmgraph") {
                next.push_back(path);
            }
        }
    }
    let menu = MENU.iter().filter_map(|name| best(&clips, &[name]));
    Movements {
        menu: menu.collect(),
        idle: best(&clips, &IDLE),
        ready: best(&clips, &READY),
        aim: best(&clips, &AIM),
    }
}

fn path_of(path: &str) -> String {
    path.trim_end_matches("_c").to_string()
}

/// Clips may carry the hero's name in front, but a clip without it is preferred.
fn best(clips: &[String], names: &[&str]) -> Option<String> {
    let name = |path: &str| {
        let file = path.rsplit('/').next().unwrap_or(path);
        file.split(".vnmclip").next().unwrap_or(file).to_lowercase()
    };
    let named: Vec<(String, &String)> = clips.iter().map(|c| (name(c), c)).collect();
    names.iter().find_map(|wanted| {
        let exact = named.iter().find(|(name, _)| name == wanted);
        let close = || {
            named.iter().find(|(name, _)| {
                name.strip_suffix(wanted)
                    .and_then(|front| front.strip_suffix('_'))
                    .is_some_and(|front| !front.contains('_'))
                    && !name.starts_with("item")
            })
        };
        exact.or_else(close).map(|(_, path)| path.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::super::testing;
    use super::*;

    #[test]
    fn picks_the_plain_clip_before_others_of_the_same_kind() {
        let clips: Vec<String> = [
            "models/a/clips/item_stand_idle.vnmclip",
            "models/a/clips/bat_weapon_stand_idle.vnmclip",
            "models/a/clips/aim_out_of_combat_idle.vnmclip",
            "models/a/clips/aim_weapon_idle.vnmclip+x.vnmclip",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(best(&clips, &IDLE).as_ref(), Some(&clips[2]));
        assert_eq!(best(&clips[..2], &IDLE).as_ref(), Some(&clips[1]));
        assert_eq!(best(&clips, &AIM).as_ref(), Some(&clips[3]));
        assert_eq!(best(&clips[..1], &IDLE), None);
        assert_eq!(best(&clips[2..3], &AIM), None);
    }

    #[test]
    fn stops_reading_graphs_at_a_limit() {
        let all = testing::all();
        let size = |path: &str| all[&compiled(path)].len();
        let both = size("graphs/ann.vnmgraph") + size("graphs/idle.vnmgraph");
        let raw = testing::model().file();
        let files = testing::files(all.clone());
        let model = unpacked(&raw).unwrap();
        let ready = |left: usize| find_within(&files, &model, left).ready;
        assert!(ready(both).is_some());
        assert_eq!(ready(both - 1), None);
        assert_eq!(ready(0), None);
    }
}
