//! What each class can hold, read from the installed item list, and what one
//! mod changes, worked out from the names of its files.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::Serialize;

use super::files::{normalize, GameFiles};
use super::keyvalues::{decode, get, get_text, parse, Entry, Value};
use super::material;
use super::weapon::{Hold, Weapon};

/// In the order the game's class menu shows them.
pub const CLASSES: [&str; 9] = [
    "scout", "soldier", "pyro", "demoman", "heavy", "engineer", "medic", "sniper", "spy",
];
const SLOTS: [&str; 6] = ["primary", "secondary", "melee", "building", "pda", "pda2"];
const ITEMS: &str = "scripts/items/items_game.txt";
const ENGLISH: &str = "resource/tf_english.txt";
const MAX_PREFAB_DEPTH: usize = 16;
/// Textures shared by more models than this say nothing about what a mod is for.
const MAX_SHARED: usize = 6;
/// More cosmetics than this in one mod are listed as one.
const MAX_COSMETICS: usize = 6;

/// The name a class has in model and animation files.
pub fn model_name(class: &str) -> &str {
    if class == "demoman" {
        "demo"
    } else {
        class
    }
}

/// The item a class holds in the game's class menu.
pub fn usual_item(class: &str) -> Option<u32> {
    Some(match class {
        "scout" => 13,
        "soldier" => 18,
        "pyro" => 21,
        "demoman" => 19,
        "heavy" => 15,
        "engineer" => 7,
        "medic" => 29,
        "sniper" => 14,
        "spy" => 4,
        _ => return None,
    })
}

/// A class named by a file or folder, whichever of its names was used.
fn class_named(name: &str) -> Option<&'static str> {
    match name {
        "demo" => Some("demoman"),
        "hvyweapon" | "hwg" | "heavyweapons" => Some("heavy"),
        _ => CLASSES.into_iter().find(|class| *class == name),
    }
}

// ---------------------------------------------------------------------------
// The item list
// ---------------------------------------------------------------------------

struct Schema<'a> {
    prefabs: HashMap<&'a str, &'a [Entry]>,
    /// The attribute class behind each attribute's name.
    attributes: HashMap<String, &'a str>,
    items: Vec<(u32, &'a [Entry])>,
}

impl<'a> Schema<'a> {
    fn read(root: &'a [Entry]) -> Option<Self> {
        let game = get(root, "items_game")?.block();
        let mut schema = Self {
            prefabs: HashMap::new(),
            attributes: HashMap::new(),
            items: Vec::new(),
        };
        for entry in game {
            let block = entry.value.block().iter();
            match entry.key.as_str() {
                "prefabs" => schema
                    .prefabs
                    .extend(block.map(|e| (e.key.as_str(), e.value.block()))),
                "attributes" => schema.attributes.extend(block.filter_map(|e| {
                    let own = e.value.block();
                    let name = get_text(own, "name")?.to_lowercase();
                    Some((name, get_text(own, "attribute_class")?))
                })),
                "items" => schema
                    .items
                    .extend(block.filter_map(|e| Some((e.key.parse().ok()?, e.value.block())))),
                _ => {}
            }
        }
        (!schema.items.is_empty()).then_some(schema)
    }

    /// The item's own block, then the ones it inherits from, strongest first.
    fn layers(&self, item: &'a [Entry]) -> Vec<&'a [Entry]> {
        let mut out = Vec::new();
        self.collect(item, 0, &mut out);
        out
    }

    fn collect(&self, block: &'a [Entry], depth: usize, out: &mut Vec<&'a [Entry]>) {
        if depth > MAX_PREFAB_DEPTH || out.len() >= 64 {
            return;
        }
        out.push(block);
        // A later prefab overrides an earlier one.
        let parents = get_text(block, "prefab").unwrap_or("");
        for name in parents.split_whitespace().rev() {
            if let Some(parent) = self.prefabs.get(name.to_lowercase().as_str()) {
                self.collect(parent, depth + 1, out);
            }
        }
    }
}

fn text<'a>(layers: &[&'a [Entry]], key: &str) -> Option<&'a str> {
    layers.iter().find_map(|layer| get_text(layer, key))
}

fn blocks<'a>(layers: &[&'a [Entry]], key: &str) -> Vec<&'a [Entry]> {
    layers
        .iter()
        .flat_map(|layer| layer.iter())
        .filter(|entry| entry.key == key)
        .map(|entry| entry.value.block())
        .collect()
}

/// Every model an item names, including those of its styles.
fn models_in(entries: &[Entry], depth: usize, out: &mut Vec<String>) {
    for entry in entries {
        match &entry.value {
            Value::Text(value) => {
                let lower = value.to_lowercase();
                if !lower.ends_with(".mdl") {
                    continue;
                }
                if lower.contains("%s") {
                    let names = CLASSES.iter().map(|class| model_name(class));
                    out.extend(names.filter_map(|name| normalize(&lower.replace("%s", name))));
                } else {
                    out.extend(normalize(&lower));
                }
            }
            Value::Block(inner) if depth < 8 => models_in(inner, depth + 1, out),
            Value::Block(_) => {}
        }
    }
}

/// The game's English names, by lowercase token.
fn english(files: &GameFiles) -> HashMap<String, String> {
    let bytes = files.read(ENGLISH).unwrap_or_default();
    let mut out = HashMap::new();
    for line in decode(&bytes).lines() {
        let mut parts = line.split('"');
        let (Some(_), Some(key), Some(_), Some(value)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        out.entry(key.to_lowercase())
            .or_insert_with(|| value.to_string());
    }
    out
}

/// A part of the game's `sprites/crosshairs` picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Crosshair {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Full ammo. `clip` is absent for a weapon that feeds from the reserve.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Ammo {
    pub clip: Option<u32>,
    pub reserve: u32,
}

/// What a weapon's own script says about it.
#[derive(Default)]
struct Script {
    /// How a class stands with it unless the item says otherwise.
    role: String,
    /// The kind of ammo, such as `tf_ammo_primary`.
    ammo: String,
    clip: Option<u32>,
    crosshair: Option<Crosshair>,
}

impl Script {
    fn read(files: &GameFiles, name: &str) -> Option<Self> {
        let bytes = [".ctx", ".txt"]
            .iter()
            .find_map(|end| files.read(&format!("scripts/{name}{end}")))?;
        let root = parse(&crate::crosshair::decode_weapon_bytes(&bytes).ok()?);
        let script = root.first()?.value.block();
        let word = |key| get_text(script, key).unwrap_or("").to_lowercase();
        let crosshair = || {
            let own = get(get(script, "texturedata")?.block(), "crosshair")?.block();
            let number = |key| get_text(own, key)?.trim().parse().ok();
            let file = normalize(get_text(own, "file")?)?;
            let part = Crosshair {
                x: number("x")?,
                y: number("y")?,
                width: number("width")?,
                height: number("height")?,
            };
            (file == "sprites/crosshairs").then_some(part)
        };
        Some(Self {
            role: word("weapontype"),
            ammo: word("primary_ammo"),
            // -1 stands for none.
            clip: word("clip_size").parse().ok().filter(|size| *size > 0),
            crosshair: crosshair(),
        })
    }
}

/// What the screen shows while a weapon is out.
#[derive(Debug, Clone, Default)]
pub struct Hud {
    /// Its weapon script, such as `tf_weapon_bat`, which crosshair packs go by.
    pub script: String,
    pub crosshair: Option<Crosshair>,
    pub ammo: Option<Ammo>,
}

/// By class and item.
type Huds = HashMap<(String, u32), Hud>;

type Scripts = HashMap<String, Option<Script>>;

/// The most ammo of each kind each class carries.
type Carried = HashMap<(&'static str, String), f64>;

fn carried(files: &GameFiles) -> Carried {
    let mut out = Carried::new();
    for class in CLASSES {
        let file = if class == "heavy" {
            "heavyweapons"
        } else {
            class
        };
        let Some(bytes) = files.read(&format!("scripts/playerclasses/{file}.ctx")) else {
            continue;
        };
        let text = crate::ice::decrypt_weapon_ctx(&bytes);
        let root = parse(&decode(&text));
        let own = root.first().map_or(&[][..], |entry| entry.value.block());
        for entry in get(own, "ammomax").map_or(&[][..], Value::block) {
            if let Some(most) = entry.value.text().and_then(|text| text.trim().parse().ok()) {
                out.insert((class, entry.key.clone()), most);
            }
        }
    }
    out
}

/// What an item's own attributes multiply together to for one of the game's
/// attribute classes, or `None` when it has none.
fn attribute(schema: &Schema, layers: &[&[Entry]], wanted: &str) -> Option<f64> {
    let mut seen = HashSet::new();
    let mut found = None;
    for key in ["static_attrs", "attributes"] {
        for entry in blocks(layers, key).into_iter().flatten() {
            let of = schema.attributes.get(entry.key.as_str());
            if of.is_none_or(|class| !class.eq_ignore_ascii_case(wanted)) {
                continue;
            }
            let value = match &entry.value {
                Value::Text(value) => Some(value.as_str()),
                Value::Block(own) => get_text(own, "value"),
            };
            // The item's word on an attribute goes before its template's.
            if let Some(value) = value.and_then(|value| value.trim().parse::<f64>().ok()) {
                if seen.insert(entry.key.as_str()) {
                    found = Some(found.unwrap_or(1.0) * value);
                }
            }
        }
    }
    found
}

fn ammo(
    schema: &Schema,
    layers: &[&[Entry]],
    script: &Script,
    class: &'static str,
    carried: &Carried,
) -> Option<Ammo> {
    let has = |wanted| attribute(schema, layers, wanted).is_some_and(|value| value != 0.0);
    if has("energy_weapon_no_ammo") {
        return None;
    }
    // Weapons that feed on metal have no clip either.
    let metal = has("mod_use_metal_ammo_type");
    let kind = if metal { "tf_ammo_metal" } else { &script.ammo };
    let most = *carried.get(&(class, kind.to_string()))?;
    let of_kind = format!("mult_maxammo_{}", kind.trim_start_matches("tf_ammo_"));
    let adjusted = |amount: f64, wanted: &str| {
        let amount = amount * attribute(schema, layers, wanted).unwrap_or(1.0);
        amount.round_ties_even().clamp(0.0, 10_000.0) as u32
    };
    let clip = script.clip.filter(|_| !metal);
    let clip = clip.map(|size| adjusted(size.into(), "mult_clipsize").max(1));
    let reserve = adjusted(most, &of_kind);
    (reserve > 0).then_some(Ammo { clip, reserve })
}

/// Some weapons are one item but a different script for each class.
fn script_for<'a>(item_class: &'a str, class: &str) -> &'a str {
    match (item_class, class) {
        ("tf_weapon_shotgun", "soldier") => "tf_weapon_shotgun_soldier",
        ("tf_weapon_shotgun", "heavy") => "tf_weapon_shotgun_hwg",
        ("tf_weapon_shotgun", "pyro") => "tf_weapon_shotgun_pyro",
        ("tf_weapon_shotgun", _) => "tf_weapon_shotgun_primary",
        ("tf_weapon_pistol", "scout") => "tf_weapon_pistol_scout",
        ("saxxy", "scout") => "tf_weapon_bat",
        ("saxxy", "soldier") => "tf_weapon_shovel",
        ("saxxy", "pyro") => "tf_weapon_fireaxe",
        ("saxxy", "demoman") => "tf_weapon_bottle",
        ("saxxy", "heavy") => "tf_weapon_fists",
        ("saxxy", "engineer") => "tf_weapon_wrench",
        ("saxxy", "medic") => "tf_weapon_bonesaw",
        ("saxxy", "sniper") => "tf_weapon_club",
        ("saxxy", "spy") => "tf_weapon_knife",
        _ => item_class,
    }
}

fn hold_named(role: &str) -> Option<Hold> {
    Some(match role {
        "primary" | "primary2" => Hold::Primary,
        "secondary" | "secondary2" => Hold::Secondary,
        "melee" | "melee_allclass" => Hold::Melee,
        "item1" => Hold::Item1,
        "item2" => Hold::Item2,
        "item3" => Hold::Item3,
        "item4" => Hold::Item4,
        "building" => Hold::Building,
        "pda" => Hold::Pda,
        _ => return None,
    })
}

fn slot_hold(slot: &str) -> Hold {
    match slot {
        "secondary" => Hold::Secondary,
        "melee" => Hold::Melee,
        "building" => Hold::Building,
        "pda" | "pda2" => Hold::Pda,
        _ => Hold::Primary,
    }
}

/// The material family RED wears.
fn red_skin(layers: &[&[Entry]]) -> u32 {
    let direct = |key: &str| {
        blocks(layers, key)
            .into_iter()
            .find_map(|b| get_text(b, "skin")?.trim().parse().ok())
    };
    let style = || {
        blocks(layers, "visuals").into_iter().find_map(|b| {
            let first = get(get(b, "styles")?.block(), "0")?.block();
            get_text(first, "skin_red")?.trim().parse().ok()
        })
    };
    direct("visuals_red")
        .or_else(style)
        .or_else(|| direct("visuals"))
        .unwrap_or(0)
}

fn model_path(value: &str) -> Option<String> {
    normalize(value).filter(|path| path.ends_with(".mdl"))
}

fn extra_models(layers: &[&[Entry]]) -> Vec<String> {
    let mut out: Vec<String> = text(layers, "extra_wearable")
        .and_then(model_path)
        .into_iter()
        .collect();
    for key in ["visuals", "visuals_red"] {
        for visuals in blocks(layers, key) {
            let attached = get(visuals, "attached_models").map_or(&[][..], Value::block);
            for model in attached {
                out.extend(get_text(model.value.block(), "model").and_then(model_path));
            }
        }
    }
    let mut seen = HashSet::new();
    out.retain(|model| seen.insert(model.clone()));
    out
}

/// Seasonal, trophy and recoloured copies of a weapon already listed.
fn is_repeat(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["festive ", "golden ", "reissued "]
        .iter()
        .any(|start| lower.starts_with(start))
        || lower.contains("botkiller")
}

#[derive(Default)]
struct Listed {
    weapons: BTreeMap<String, Vec<Weapon>>,
    /// Every model any item uses, and which item.
    models: HashMap<String, ItemModel>,
    icons: HashMap<u32, String>,
    huds: Huds,
}

#[derive(Clone)]
struct ItemModel {
    name: String,
    item: u32,
    class: Option<&'static str>,
    weapon: bool,
}

fn list(files: &GameFiles) -> Result<Listed, String> {
    let missing = || "TF2's item list could not be read.".to_string();
    let bytes = files.read(ITEMS).ok_or_else(missing)?;
    let root = parse(&decode(&bytes));
    let schema = Schema::read(&root).ok_or_else(missing)?;
    let names = english(files);
    let carried = carried(files);
    let mut scripts = Scripts::new();
    let mut listed = Listed::default();
    let mut order: Vec<&(u32, &[Entry])> = schema.items.iter().collect();
    order.sort_by_key(|(id, _)| *id);

    for (id, item) in order {
        let layers = schema.layers(item);
        let slot = text(&layers, "item_slot").unwrap_or("").to_lowercase();
        let mut users: BTreeMap<&'static str, &str> = BTreeMap::new();
        let mut used_by = blocks(&layers, "used_by_classes");
        // The shotgun and pistol players start with are an item for each
        // class, though the template they share names them all.
        if text(&layers, "baseitem") == Some("1") {
            used_by.truncate(1);
        }
        for entry in used_by.into_iter().flatten() {
            if let (Some(class), Some(value)) = (class_named(&entry.key), entry.value.text()) {
                users.entry(class).or_insert(value);
            }
        }
        let schema_name = text(&layers, "name").unwrap_or("");
        let name = text(&layers, "item_name")
            .and_then(|token| names.get(&token.trim_start_matches('#').to_lowercase()))
            .cloned()
            .unwrap_or_else(|| schema_name.to_string());
        let weapon = SLOTS.contains(&slot.as_str());

        let mut own = Vec::new();
        for layer in &layers {
            models_in(layer, 0, &mut own);
        }
        let class = match users.len() {
            1 => users.keys().next().copied(),
            _ => None,
        };
        for model in own {
            listed.models.entry(model).or_insert_with(|| ItemModel {
                name: name.clone(),
                item: *id,
                class,
                weapon,
            });
        }
        if !weapon || is_repeat(&name) || is_repeat(schema_name) {
            continue;
        }
        add_weapon(
            (files, &schema, &carried),
            &layers,
            (*id, &name, &slot),
            &users,
            &mut scripts,
            &mut listed,
        );
    }
    for list in listed.weapons.values_mut() {
        list.sort_by_key(|w| {
            let slot = SLOTS.iter().position(|slot| *slot == w.slot);
            (!w.stock, slot, w.item)
        });
    }
    if listed.weapons.is_empty() {
        return Err(missing());
    }
    Ok(listed)
}

fn add_weapon(
    (files, schema, carried): (&GameFiles, &Schema, &Carried),
    layers: &[&[Entry]],
    (id, name, slot): (u32, &str, &str),
    users: &BTreeMap<&'static str, &str>,
    scripts: &mut Scripts,
    listed: &mut Listed,
) {
    let item_class = text(layers, "item_class").unwrap_or("").to_lowercase();
    let anim = text(layers, "anim_slot").unwrap_or("").to_lowercase();
    let stock = text(layers, "baseitem") == Some("1");
    let skin = red_skin(layers);
    for (class, wanted) in users {
        let wanted = wanted.to_lowercase();
        let slot = if SLOTS.contains(&wanted.as_str()) {
            wanted
        } else {
            slot.to_string()
        };
        let per_class = blocks(layers, "model_player_per_class")
            .into_iter()
            .find_map(|b| {
                let own = get_text(b, class).or_else(|| get_text(b, model_name(class)));
                own.map(str::to_string)
                    .or_else(|| Some(get_text(b, "basename")?.replace("%s", model_name(class))))
            });
        let model = per_class
            .or_else(|| text(layers, "model_player").map(str::to_string))
            .and_then(|path| model_path(&path))
            .unwrap_or_default();
        let mut extra = extra_models(layers);
        extra.retain(|path| *path != model);
        let list = listed.weapons.entry(class.to_string()).or_default();
        let repeated = list.iter().any(|w| {
            let same = !model.is_empty() && w.model == model && w.skin == skin;
            w.name == name || (same && w.extra == extra)
        });
        if repeated {
            continue;
        }
        let script_name = script_for(&item_class, class);
        let script = scripts
            .entry(script_name.to_string())
            .or_insert_with(|| Script::read(files, script_name))
            .as_ref();
        let role = || hold_named(&script?.role);
        let hold = hold_named(&anim)
            .or_else(role)
            .unwrap_or_else(|| slot_hold(&slot));
        if let Some(icon) = text(layers, "image_inventory").and_then(normalize) {
            listed.icons.insert(id, icon);
        }
        if let Some(script) = script {
            let ammo = || ammo(schema, layers, script, class, carried);
            let hud = Hud {
                script: script_name.to_string(),
                crosshair: script.crosshair,
                ammo: (slot != "melee").then(ammo).flatten(),
            };
            listed.huds.insert((class.to_string(), id), hud);
        }
        list.push(Weapon {
            item: id,
            // The game calls the toolbox "PDA", like nothing a player would pick.
            name: if model.ends_with("/c_toolbox.mdl") {
                "Toolbox".into()
            } else {
                name.to_string()
            },
            slot,
            hold,
            model,
            extra,
            skin,
            stock,
        });
    }
}

/// Each class's weapons: the ones it starts with first, then the rest by slot.
/// `model` is empty for bare hands.
pub fn weapons(files: &GameFiles) -> Result<BTreeMap<String, Vec<Weapon>>, String> {
    list(files).map(|listed| listed.weapons)
}

// ---------------------------------------------------------------------------
// What a mod changes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    Map,
    Body,
    Building,
    Weapon,
    Cosmetic,
    Hands,
    Projectile,
    Hud,
    Effect,
    Sound,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum By {
    Model,
    Texture,
    Animation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Touch {
    pub kind: Part,
    /// What players call it: a weapon, a cosmetic, a building.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Absent when several classes share it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<u32>,
    /// The game's own model, for things drawn on their own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub by: Vec<By>,
    /// The game no longer loads these files.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ignored: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Target {
    kind: Part,
    name: Option<String>,
    class: Option<&'static str>,
    item: Option<u32>,
    model: Option<String>,
}

impl Target {
    fn new(kind: Part, name: &str) -> Self {
        Self {
            kind,
            name: (!name.is_empty()).then(|| name.to_string()),
            class: None,
            item: None,
            model: None,
        }
    }

    fn of(mut self, class: Option<&'static str>) -> Self {
        self.class = class;
        self
    }

    fn drawn(mut self, stem: &str) -> Self {
        self.model = Some(format!("{stem}.mdl"));
        self
    }
}

/// Which parts use a material, and whether it is one they mostly consist of.
type Users = Vec<(usize, bool)>;
/// The files behind a material already read.
type Read = HashMap<String, Vec<(String, bool)>>;

/// The game's parts by the files that make them up.
pub struct Index {
    pub weapons: BTreeMap<String, Vec<Weapon>>,
    /// Backpack pictures by item, without `materials/` or an extension.
    pub icons: HashMap<u32, String>,
    pub huds: Huds,
    targets: Vec<Target>,
    /// Model paths without an extension.
    models: HashMap<String, Vec<usize>>,
    /// Material and texture paths the game's own models use.
    materials: HashMap<String, Users>,
    items: HashMap<String, ItemModel>,
    /// Folders that hold one cosmetic, for its textures.
    folders: HashMap<String, Option<String>>,
    /// Weapons by the short name their old model files carried.
    old: HashMap<String, usize>,
}

const PROJECTILES: [(&str, &str, &str); 22] = [
    ("w_models/w_rocket", "Rocket", "soldier"),
    (
        "w_models/w_rocket_airstrike/w_rocket_airstrike",
        "Air Strike rocket",
        "soldier",
    ),
    ("w_models/w_grenade_grenadelauncher", "Grenade", "demoman"),
    ("w_models/w_grenade_pipebomb", "Grenade", "demoman"),
    ("w_models/w_cannonball", "Cannonball", "demoman"),
    ("w_models/w_stickybomb", "Stickybomb", "demoman"),
    ("w_models/w_stickybomb2", "Sticky Jumper bomb", "demoman"),
    ("w_models/w_stickybomb3", "Stickybomb", "demoman"),
    (
        "w_models/w_stickybomb_d",
        "Scottish Resistance bomb",
        "demoman",
    ),
    ("w_models/w_arrow", "Arrow", "sniper"),
    ("w_models/w_arrow_xmas", "Arrow", "sniper"),
    ("w_models/w_baseball", "Baseball", "scout"),
    ("v_models/v_baseball", "Baseball", "scout"),
    ("w_models/w_syringe", "Syringe", "medic"),
    ("w_models/w_syringe_proj", "Syringe", "medic"),
    ("w_models/w_flaregun_shell", "Flare", "pyro"),
    ("w_models/w_repair_claw", "Rescue Ranger bolt", "engineer"),
    ("w_models/w_drg_ball", "Energy ball", ""),
    ("w_models/w_nail", "Nail", ""),
    (
        "w_models/w_breadmonster/w_breadmonster",
        "Bread monster",
        "",
    ),
    (
        "c_models/c_grapple_proj/c_grapple_proj",
        "Grappling hook",
        "",
    ),
    ("c_models/c_xms_festive_ornament", "Ornament", "scout"),
];

const PICKUPS: [(&str, &str); 14] = [
    ("items/medkit_small", "Small health kit"),
    ("items/medkit_medium", "Medium health kit"),
    ("items/medkit_large", "Large health kit"),
    ("items/medkit_small_bday", "Small health kit"),
    ("items/medkit_medium_bday", "Medium health kit"),
    ("items/medkit_large_bday", "Large health kit"),
    ("items/ammopack_small", "Small ammo pack"),
    ("items/ammopack_medium", "Medium ammo pack"),
    ("items/ammopack_large", "Large ammo pack"),
    ("items/ammopack_small_bday", "Small ammo pack"),
    ("items/ammopack_medium_bday", "Medium ammo pack"),
    ("items/ammopack_large_bday", "Large ammo pack"),
    ("flag/briefcase", "Intelligence"),
    ("items/tf_gift", "Gift"),
];

const BUILDINGS: [(&str, &str); 14] = [
    ("sentry1", "Sentry Gun, level 1"),
    ("sentry1_heavy", "Sentry Gun, level 1"),
    ("sentry2", "Sentry Gun, level 2"),
    ("sentry2_heavy", "Sentry Gun, level 2"),
    ("sentry3", "Sentry Gun, level 3"),
    ("sentry3_heavy", "Sentry Gun, level 3"),
    ("dispenser", "Dispenser, level 1"),
    ("dispenser_light", "Dispenser, level 1"),
    ("dispenser_lvl2", "Dispenser, level 2"),
    ("dispenser_lvl2_light", "Dispenser, level 2"),
    ("dispenser_lvl3", "Dispenser, level 3"),
    ("dispenser_lvl3_light", "Dispenser, level 3"),
    ("teleporter", "Teleporter"),
    ("teleporter_light", "Teleporter"),
];

/// Models a weapon uses that the item list does not name.
const UNLISTED: [(u32, &str); 10] = [
    (142, "weapons/c_models/c_engineer_gunslinger"),
    (27, "weapons/v_models/v_pda_spy"),
    (735, "buildables/sapper_placed"),
    (735, "buildables/sapper_placement"),
    (933, "buildables/p2rec_placed"),
    (933, "buildables/p2rec_placement"),
    (810, "buildables/sd_sapper_placed"),
    (810, "buildables/sd_sapper_placement"),
    (1102, "buildables/breadmonster_sapper_placed"),
    (1102, "buildables/breadmonster_sapper_placement"),
];

const MODEL_ENDS: [&str; 8] = [
    ".dx90.vtx",
    ".dx80.vtx",
    ".sw.vtx",
    ".vtx",
    ".mdl",
    ".vvd",
    ".phy",
    ".ani",
];

fn model_stem(path: &str) -> Option<&str> {
    MODEL_ENDS.iter().find_map(|end| path.strip_suffix(end))
}

/// `models/weapons/v_models/v_scattergun_scout` gives `scattergun` and `scout`.
fn short_name(stem: &str) -> (String, Option<&'static str>) {
    let file = stem.rsplit('/').next().unwrap_or(stem);
    let file = ["c_", "v_", "w_"]
        .iter()
        .find_map(|start| file.strip_prefix(start))
        .unwrap_or(file);
    let file = file.strip_suffix("_xmas").unwrap_or(file);
    let (file, class) = match file.rsplit_once('_') {
        Some((rest, last)) if class_named(last).is_some() => (rest, class_named(last)),
        _ => (file, None),
    };
    let known = match file {
        "fist" => "fists",
        "club" => "machete",
        "stickybomb_defender" => "scottish_resistance",
        "dartgun" => "sydney_sleeper",
        other => other,
    };
    (known.to_string(), class)
}

/// For each texture a model names, the materials it may be, in search order.
fn read_materials(bytes: &[u8], skin: Option<u32>) -> Option<Vec<Vec<String>>> {
    let int = |at: usize| -> Option<usize> {
        let raw = bytes.get(at..at.checked_add(4)?)?;
        usize::try_from(i32::from_le_bytes(raw.try_into().ok()?)).ok()
    };
    let string = |at: usize| -> Option<String> {
        let rest = bytes.get(at..)?;
        let end = rest.iter().take(260).position(|b| *b == 0)?;
        Some(String::from_utf8_lossy(&rest[..end]).into_owned())
    };
    let dirs = crate::mdl::material_dirs(bytes)?;
    let (count, table) = (int(204)?.min(512), int(208)?);
    let mut names = Vec::new();
    for slot in 0..count {
        let at = table.checked_add(slot * 64)?;
        names.push(string(at.checked_add(int(at)?)?)?);
    }
    let (width, families, skins) = (int(220)?.min(512), int(224)?.min(512), int(228)?);
    let used: BTreeSet<usize> = match skin.map(|skin| skin as usize) {
        // RED's family and, as the game pairs them, BLU's right after it.
        Some(skin) if skin < families => (skin..families.min(skin + 2))
            .flat_map(|family| (0..width).map(move |slot| family * width + slot))
            .filter_map(|slot| {
                let at = skins.checked_add(slot * 2)?;
                let raw = bytes.get(at..at.checked_add(2)?)?;
                Some(usize::from(u16::from_le_bytes(raw.try_into().ok()?)))
            })
            .collect(),
        _ => (0..names.len()).collect(),
    };
    let places = |name: &String| -> Vec<String> {
        dirs.iter()
            .filter_map(|dir| normalize(&format!("{dir}/{name}")))
            .collect()
    };
    Some(
        used.iter()
            .filter_map(|i| names.get(*i))
            .map(places)
            .collect(),
    )
}

/// What a model mostly looks like; the settings after it are often shared by
/// unrelated models.
const MAIN_TEXTURE: &str = "$basetexture";
const MORE_TEXTURES: [&str; 8] = [
    "$bumpmap",
    "$normalmap",
    "$phongexponenttexture",
    "$lightwarptexture",
    "$detail",
    "$selfillummask",
    "$envmapmask",
    "$basetexture2",
];

impl Index {
    pub fn read(files: &GameFiles) -> Result<Self, String> {
        let listed = list(files)?;
        let mut index = Self {
            weapons: listed.weapons,
            icons: listed.icons,
            huds: listed.huds,
            targets: Vec::new(),
            models: HashMap::new(),
            materials: HashMap::new(),
            items: HashMap::new(),
            folders: HashMap::new(),
            old: HashMap::new(),
        };
        let mut read = Read::new();
        for class in CLASSES {
            let file = model_name(class);
            let body = Target::new(Part::Body, "").of(Some(class));
            index.add(
                files,
                &mut read,
                body,
                &format!("models/player/{file}"),
                None,
            );
            let hands = Target::new(Part::Hands, "").of(Some(class));
            let arms = format!("models/weapons/c_models/c_{file}_arms");
            index.add(files, &mut read, hands, &arms, None);
        }
        index.add_weapons(files, &mut read);
        for (path, name, class) in PROJECTILES {
            let stem = format!("models/weapons/{path}");
            let target = Target::new(Part::Projectile, name).of(class_named(class));
            index.add(files, &mut read, target.drawn(&stem), &stem, None);
        }
        for (path, name) in PICKUPS {
            let stem = format!("models/{path}");
            let target = Target::new(Part::Other, name).drawn(&stem);
            index.add(files, &mut read, target, &stem, None);
        }
        for (file, name) in BUILDINGS {
            let stem = format!("models/buildables/{file}");
            let shown = stem.trim_end_matches("_heavy").trim_end_matches("_light");
            let target = Target::new(Part::Building, name)
                .of(Some("engineer"))
                .drawn(shown);
            index.add(files, &mut read, target, &stem, None);
        }
        for (model, item) in listed.models {
            let Some(stem) = model.strip_suffix(".mdl") else {
                continue;
            };
            if !item.weapon {
                if let Some(folder) = stem.rsplit('/').nth(1) {
                    let own = index
                        .folders
                        .entry(folder.to_string())
                        .or_insert_with(|| Some(stem.to_string()));
                    let shared = own
                        .as_ref()
                        .and_then(|first| index.items.get(first))
                        .is_some_and(|first| first.name != item.name);
                    if shared {
                        *own = None;
                    }
                }
            }
            index.items.insert(stem.to_string(), item);
        }
        Ok(index)
    }

    /// Records one of the game's models as part of `target`, with the
    /// materials it uses.
    fn add(
        &mut self,
        files: &GameFiles,
        read: &mut Read,
        target: Target,
        stem: &str,
        skin: Option<u32>,
    ) -> usize {
        let id = match self.targets.iter().position(|t| *t == target) {
            Some(id) => id,
            None => {
                self.targets.push(target);
                self.targets.len() - 1
            }
        };
        let known = self.models.entry(stem.to_string()).or_default();
        if !known.contains(&id) {
            known.push(id);
        }
        let materials = files
            .read(&format!("{stem}.mdl"))
            .and_then(|bytes| read_materials(&bytes, skin))
            .unwrap_or_default();
        for places in materials {
            let found = places
                .into_iter()
                .find(|name| read.contains_key(name) || files.exists(&material_file(name)));
            let Some(name) = found else { continue };
            let paths = read.entry(name).or_insert_with_key(|name| {
                let mut paths = vec![(material_file(name), true)];
                if let Some(found) = material::read(files, name) {
                    let main = found.texture(MAIN_TEXTURE).map(|t| (t, true));
                    let more = MORE_TEXTURES
                        .iter()
                        .filter_map(|key| Some((found.texture(key)?, false)));
                    paths.extend(main.into_iter().chain(more));
                }
                paths
            });
            for (path, main) in paths.iter() {
                let users = self.materials.entry(path.clone()).or_default();
                match users.iter_mut().find(|(user, _)| *user == id) {
                    Some(user) => user.1 |= *main,
                    None => users.push((id, *main)),
                }
            }
        }
        id
    }

    fn add_weapons(&mut self, files: &GameFiles, read: &mut Read) {
        // The same weapon in several classes' hands is one thing to a mod.
        let mut shared: Vec<(Weapon, Vec<&'static str>)> = Vec::new();
        for class in CLASSES {
            for weapon in self.weapons.get(class).into_iter().flatten() {
                match shared.iter_mut().find(|(w, _)| w.name == weapon.name) {
                    Some((w, classes)) => {
                        classes.push(class);
                        // Half-Zatoichi has a model of its own for each class.
                        if w.model != weapon.model && !w.extra.contains(&weapon.model) {
                            w.extra.push(weapon.model.clone());
                        }
                    }
                    None => shared.push((weapon.clone(), vec![class])),
                }
            }
        }
        for (weapon, classes) in shared {
            let mut target = Target::new(Part::Weapon, &weapon.name);
            target.item = Some(weapon.item);
            target.class = (classes.len() == 1).then(|| classes[0]);
            let mut own = vec![(weapon.model.clone(), Some(weapon.skin))];
            own.extend(weapon.extra.iter().map(|m| (m.clone(), None)));
            let unlisted = UNLISTED.iter().filter(|(item, _)| *item == weapon.item);
            own.extend(unlisted.map(|(_, path)| (format!("models/{path}.mdl"), None)));
            for (model, skin) in own {
                let Some(stem) = model.strip_suffix(".mdl") else {
                    continue;
                };
                let id = self.add(files, read, target.clone(), stem, skin);
                self.old.entry(short_name(stem).0).or_insert(id);
            }
            if weapon.name == "Fists" {
                self.targets.push(target);
                self.old.insert("fists".into(), self.targets.len() - 1);
            }
        }
    }
}

fn material_file(name: &str) -> String {
    format!("materials/{name}.vmt")
}

struct Hit {
    target: Target,
    ignored: bool,
    by: BTreeSet<By>,
    files: usize,
}

#[derive(Default)]
struct Found {
    hits: Vec<Hit>,
    /// Materials of the mod's own making; they belong to whatever model it ships.
    unknown: usize,
}

impl Found {
    fn add(&mut self, target: Target, by: Option<By>, ignored: bool) {
        let same = |hit: &&mut Hit| hit.target == target && hit.ignored == ignored;
        if let Some(hit) = self.hits.iter_mut().find(same) {
            hit.by.extend(by);
            hit.files += 1;
        } else {
            self.hits.push(Hit {
                target,
                ignored,
                by: by.into_iter().collect(),
                files: 1,
            });
        }
    }

    fn part(&mut self, kind: Part, name: &str, by: Option<By>) {
        self.add(Target::new(kind, name), by, false);
    }
}

fn effect_name(file: &str) -> &'static str {
    const NAMES: [(&str, &str); 20] = [
        ("explosion", "Explosions"),
        ("bigboom", "Explosions"),
        ("dirty_explode", "Explosions"),
        ("rockettrail", "Rocket trails"),
        ("classic_rocket_trail", "Rocket trails"),
        ("rocketbackblast", "Rocket trails"),
        ("medicgun", "Medi Gun beam"),
        ("medicbeam", "Medi Gun beam"),
        ("muzzle", "Muzzle flashes"),
        ("firstperson_weapon", "Muzzle flashes"),
        ("flamethrower", "Flames"),
        ("burningplayer", "Burning players"),
        ("blood", "Blood"),
        ("bullet_tracers", "Bullet tracers"),
        ("stickybomb", "Stickybomb trails"),
        ("teleport", "Teleporter glow"),
        ("disguise", "Disguise smoke"),
        ("minicrit", "Mini-crit text"),
        ("crit", "Critical hit text"),
        ("doubledonk", "Double Donk text"),
    ];
    NAMES
        .iter()
        .find(|(start, _)| file.starts_with(start))
        .map_or("", |(_, name)| name)
}

impl Index {
    fn model(&self, stem: &str, found: &mut Found) {
        let by = Some(By::Model);
        if let Some(targets) = self.models.get(stem) {
            for id in targets {
                found.add(self.targets[*id].clone(), by, false);
            }
            return;
        }
        let parts: Vec<&str> = stem.split('/').collect();
        let file = *parts.last().unwrap_or(&"");
        let mut animated = |kind: Part, name: &str| {
            let class = class_named(name.split('_').next().unwrap_or(""));
            found.add(Target::new(kind, "").of(class), Some(By::Animation), false);
        };
        match parts[..] {
            [_, "player", name] if name.ends_with("_animations") => {
                return animated(Part::Body, name)
            }
            [_, "player", "animations", name, ..] | [_, "player", name, "animations", ..] => {
                return animated(Part::Body, name)
            }
            [_, "weapons", "c_models", "animations", name, ..] => {
                return animated(Part::Hands, name)
            }
            [_, "weapons", "c_models", name] if name.ends_with("_animations") => {
                return animated(Part::Hands, name.trim_start_matches("c_"))
            }
            // Meant for a facial animation mode the released game keeps off.
            [_, "player", "hwm", name] => {
                return found.add(Target::new(Part::Body, "").of(class_named(name)), by, true)
            }
            _ => {}
        }
        if let Some(item) = self.items.get(stem) {
            return found.add(self.item(item), by, false);
        }
        let class = parts.iter().find_map(|part| class_named(part));
        match parts.get(1).copied().unwrap_or("") {
            "buildables" => {
                if file.contains("sapper") || file.starts_with("p2rec") {
                    let sapper = self.old.get("sapper").map(|id| self.targets[*id].clone());
                    let sapper = sapper.unwrap_or_else(|| Target::new(Part::Weapon, "Sapper"));
                    return found.add(sapper, by, false);
                }
                let name = match file {
                    f if f.starts_with("sentry") => "Sentry Gun",
                    f if f.starts_with("dispenser") => "Dispenser",
                    f if f.starts_with("teleporter") => "Teleporter",
                    _ => "",
                };
                let target = Target::new(Part::Building, name).of(Some("engineer"));
                found.add(target, by, false);
            }
            "weapons" if stem.contains("/shells/") => {
                found.part(Part::Effect, "Bullet casings", by);
            }
            _ if stem.contains("/weapons/") => {
                let (short, class) = short_name(stem);
                let target = match self.old.get(&short) {
                    Some(id) => self.narrowed(&self.targets[*id], class),
                    None => Target::new(Part::Weapon, "").of(class),
                };
                found.add(target, by, true);
            }
            _ if stem.contains("/gibs/") => found.part(Part::Other, "Gibs", by),
            _ if stem.contains("/items/") && stem.contains("/player/") => {
                found.add(Target::new(Part::Cosmetic, "").of(class), by, true);
            }
            "bots" => found.part(Part::Other, "Robots", by),
            "items" | "flag" | "pickups" => found.part(Part::Other, "Pickups", by),
            _ => found.part(Part::Other, "Map props", by),
        }
    }

    fn item(&self, item: &ItemModel) -> Target {
        let kind = if item.weapon {
            Part::Weapon
        } else {
            Part::Cosmetic
        };
        // The heads differ by drop; players know them as one thing.
        let name = match item.name.split_once("Botkiller ") {
            Some((_, rest)) => {
                let weapon = rest.split_once(" Mk").map_or(rest, |(weapon, _)| weapon);
                &format!("{BOTKILLER}{weapon}")
            }
            None => &item.name,
        };
        let known = |t: &&Target| t.kind == kind && t.name.as_ref() == Some(name);
        if let Some(listed) = self.targets.iter().find(known) {
            return listed.clone();
        }
        let mut target = Target::new(kind, name).of(item.class);
        // A copy keeps its own name: changing it leaves the plain weapon alone.
        target.item = (!name.starts_with(BOTKILLER)).then_some(item.item);
        target
    }

    /// A weapon several classes share, pointed at one of them.
    fn narrowed(&self, target: &Target, class: Option<&'static str>) -> Target {
        let mut target = target.clone();
        let own = class
            .filter(|_| target.class.is_none())
            .and_then(|class| self.weapons.get(class))
            .and_then(|list| list.iter().find(|w| Some(&w.name) == target.name.as_ref()));
        if let Some(own) = own {
            target.class = class;
            target.item = Some(own.item);
        }
        target
    }

    fn material(&self, path: &str, found: &mut Found) {
        let by = Some(By::Texture);
        // Worn over a Spy's face while he is disguised.
        if path.contains("/player/spy/mask_") {
            return found.part(Part::Other, "Disguise masks", by);
        }
        if let Some(users) = self.materials.get(path) {
            let any = users.iter().any(|(_, main)| *main);
            let users = users.iter().filter(|(_, main)| *main || !any);
            let users: Vec<&Target> = users.map(|(id, _)| &self.targets[*id]).collect();
            if users.len() > MAX_SHARED {
                return found.part(Part::Other, "Shared textures", by);
            }
            for target in users {
                found.add(target.clone(), by, false);
            }
            return;
        }
        let parts: Vec<&str> = path.split('/').collect();
        let folder = |at: usize| parts.get(at).copied().unwrap_or("");
        match folder(1) {
            "models" if path.contains("/items/") && path.contains("/player/") => {
                let folders = parts.iter().rev().skip(1);
                let known = folders
                    .filter_map(|part| self.folders.get(*part)?.as_ref())
                    .find_map(|stem| self.items.get(stem));
                let target = known.map(|item| self.item(item)).unwrap_or_else(|| {
                    let class = parts.iter().find_map(|part| class_named(part));
                    Target::new(Part::Cosmetic, "").of(class)
                });
                found.add(target, by, false);
            }
            "models" if folder(2).starts_with("props") => {
                found.part(Part::Other, "Map props", by);
            }
            "effects" | "particle" | "particles" | "sprites" => {
                found.part(Part::Effect, effect_name(parts.last().unwrap_or(&"")), by);
            }
            "vgui" if folder(2) == "crosshairs" => found.part(Part::Other, "Crosshair", by),
            "vgui" | "hud" | "backpack" | "console" | "logo" | "overviews" | "voice" => {
                found.part(Part::Other, "Pictures", by);
            }
            "patterns" => found.part(Part::Other, "War paints", by),
            "skybox" => found.part(Part::Other, "Sky", by),
            // Mods keep a model's textures in folders of any name, so only the
            // game's own map folders count as map textures.
            "brick" | "concrete" | "glass" | "metal" | "nature" | "wood" | "tile" | "water"
            | "signs" | "decals" | "overlays" | "detail" | "dev" | "egypt" | "swamp"
            | "medieval" | "moon" | "soho" | "props" | "lights" | "cubemaps" | "maps" => {
                found.part(Part::Other, "Map textures", by);
            }
            _ => found.unknown += 1,
        }
    }

    fn file(&self, path: &str, found: &mut Found) {
        let (root, rest) = path.split_once('/').unwrap_or(("", path));
        let file = rest.rsplit('/').next().unwrap_or(rest);
        let ending = file.rsplit('.').next().unwrap_or("");
        match root {
            "models" => {
                if let Some(stem) = model_stem(path) {
                    self.model(stem, found);
                }
            }
            "materials" if matches!(ending, "vmt" | "vtf") => self.material(path, found),
            "particles" if ending == "pcf" => found.part(Part::Effect, effect_name(file), None),
            "sound" if matches!(ending, "wav" | "mp3" | "ogg") => {
                let voice = file.split(['_', '.']).next().and_then(class_named);
                let (name, class) = match rest.split('/').next().unwrap_or("") {
                    "vo" if file.starts_with("announcer") => ("Announcer", None),
                    "vo" => ("Voice lines", voice),
                    "weapons" => ("Weapon sounds", None),
                    "music" => ("Music", None),
                    "ui" if file.starts_with("hitsound") => ("Hit sound", None),
                    "ui" if file.starts_with("killsound") => ("Kill sound", None),
                    "ui" => ("Menu sounds", None),
                    _ => ("", None),
                };
                found.add(Target::new(Part::Sound, name).of(class), None, false);
            }
            "maps" => {
                if let Some(name) = rest.strip_suffix(".bsp") {
                    found.part(Part::Map, name, None);
                }
            }
            "scripts" if rest.starts_with("hud") => found.part(Part::Hud, "", None),
            "scripts" if rest.starts_with("game_sounds") || rest.starts_with("soundscape") => {
                found.part(Part::Sound, "", None);
            }
            "scripts" => found.part(Part::Other, "Game scripts", None),
            "resource" if ending == "txt" => found.part(Part::Other, "Game text", None),
            "resource" => found.part(Part::Hud, "", None),
            "cfg" => found.part(Part::Other, "Settings", None),
            "media" => found.part(Part::Other, "Startup video", None),
            _ => {}
        }
    }

    /// What one mod changes, the main thing first.
    pub fn touches(&self, files: &[String]) -> Vec<Touch> {
        let mut found = Found::default();
        let mut full_hud = false;
        for path in files.iter().filter_map(|file| normalize(file)) {
            full_hud |= matches!(
                path.as_str(),
                "scripts/hudlayout.res" | "resource/clientscheme.res" | "info.vdf"
            );
            self.file(&path, &mut found);
        }

        // Leftovers beside something the game does load are not worth a line.
        // Textures nobody can place serve the model beside them.
        let loose = |hit: &Hit| {
            hit.target.kind == Part::Cosmetic
                && hit.target.name.is_none()
                && !hit.by.contains(&By::Model)
        };
        let live = found.hits.iter().any(|hit| {
            let drawn = !hit.ignored && hit.target.kind < Part::Hud;
            drawn && !loose(hit) && copied(&hit.target).is_none()
        });
        let modelled = |kinds: &[Part]| {
            let own = |hit: &&Hit| {
                !hit.ignored && hit.by.contains(&By::Model) && kinds.contains(&hit.target.kind)
            };
            let targets = found.hits.iter().filter(own).map(|hit| hit.target.clone());
            targets.collect::<Vec<Target>>()
        };
        let replaced = modelled(&[Part::Body, Part::Weapon, Part::Building, Part::Cosmetic]);
        let named = found
            .hits
            .iter()
            .any(|hit| hit.target.kind != Part::Other && hit.target.name.is_some());
        found.hits.retain(|hit| {
            let target = &hit.target;
            if let Some(plain) = copied(target) {
                return !replaced.iter().any(|t| t.name.as_deref() == Some(plain));
            }
            let nameless = target.name.is_none() && target.kind != Part::Body;
            if !hit.ignored {
                return !loose(hit) || replaced.is_empty();
            }
            let same = |t: &Target| {
                t.kind == target.kind
                    && t.name == target.name
                    && (t.name.is_some() || t.class == target.class)
            };
            !(nameless && (live || named) || replaced.iter().any(same))
        });
        // Textures often come split from the model they are for.
        let only_sound = found.hits.iter().all(|hit| hit.target.kind == Part::Sound);
        if found.unknown > 0 && only_sound {
            found.part(Part::Other, "Textures", Some(By::Texture));
        }
        merge_levels(&mut found.hits);
        merge_cosmetics(&mut found.hits);

        found.hits.sort_by_key(|hit| {
            let kind = hit.target.kind;
            let how = match hit.by.first() {
                _ if copied(&hit.target).is_some() => 2,
                Some(By::Model) => 0,
                _ if kind == Part::Map || (kind == Part::Hud && full_hud) => 0,
                Some(By::Texture) if kind < Part::Hud => 1,
                Some(By::Animation) => 2,
                _ => 3,
            };
            // Classes and weapons in the game's order, the rest by weight.
            let order = match kind {
                Part::Body | Part::Weapon | Part::Hands => {
                    let own = self.targets.iter().position(|t| *t == hit.target);
                    own.unwrap_or(usize::MAX)
                }
                _ => 0,
            };
            let weight = std::cmp::Reverse(hit.files);
            (
                hit.ignored && live,
                kind == Part::Other,
                how,
                kind,
                order,
                weight,
            )
        });
        let touches = found.hits.into_iter().map(|hit| Touch {
            kind: hit.target.kind,
            name: hit.target.name,
            class: hit.target.class.map(str::to_string),
            item: hit.target.item,
            model: hit.target.model,
            by: hit.by.into_iter().collect(),
            ignored: hit.ignored,
        });
        touches.collect()
    }

    /// Better names for the parts of an archive that offers several, taken
    /// from what each one changes. `None` keeps the file's own name.
    pub fn choice_names(&self, choices: &[(String, Vec<String>)]) -> Vec<Option<String>> {
        let names: Vec<Option<String>> = choices
            .iter()
            .map(|(_, files)| describe(&self.touches(files)))
            .collect();
        let mut uses: HashMap<&str, usize> = HashMap::new();
        for name in names.iter().flatten() {
            *uses.entry(name).or_default() += 1;
        }
        let named = |((label, _), name): (&(String, Vec<String>), &Option<String>)| {
            let name = name.as_ref()?;
            if uses[name.as_str()] == 1 {
                return Some(name.clone());
            }
            let file = label.rsplit('/').next().unwrap_or(label);
            let file = file.strip_suffix(".vpk").unwrap_or(file);
            let same = |(other, _): &&(String, Vec<String>)| {
                other.rsplit('/').next().unwrap_or(other).starts_with(file)
            };
            let label = if choices.iter().filter(same).count() > 1 {
                label
            } else {
                file
            };
            Some(format!("{name} ({label})"))
        };
        choices.iter().zip(&names).map(named).collect()
    }
}

/// Whether a mod is meant for this weapon in this class's hands. One the game
/// ignores counts too: that is where its player will look for it.
pub fn changes(touches: &[Touch], class: &str, weapon: &Weapon) -> bool {
    touches.iter().any(|t| {
        t.kind == Part::Weapon
            && t.name.as_deref() == Some(weapon.name.as_str())
            && t.class.as_deref().is_none_or(|own| own == class)
    })
}

const BOTKILLER: &str = "Botkiller ";

/// The weapon a festive or trophy copy is made from.
fn copied(target: &Target) -> Option<&str> {
    let name = target.name.as_deref()?;
    if target.kind != Part::Weapon {
        return None;
    }
    [BOTKILLER, "Festive "]
        .iter()
        .find_map(|start| name.strip_prefix(start))
}

/// Three sentry levels in one mod are one sentry.
fn merge_levels(hits: &mut Vec<Hit>) {
    for base in ["Sentry Gun", "Dispenser"] {
        let own = |hit: &Hit| {
            let name = hit.target.name.as_deref().unwrap_or("");
            hit.target.kind == Part::Building && name.split(',').next() == Some(base)
        };
        if hits.iter().filter(|hit| own(hit)).count() < 2 {
            continue;
        }
        let (levels, rest): (Vec<Hit>, Vec<Hit>) =
            std::mem::take(hits).into_iter().partition(|hit| own(hit));
        *hits = rest;
        let model = levels.iter().find_map(|hit| hit.target.model.clone());
        let target = Target {
            model,
            ..Target::new(Part::Building, base).of(Some("engineer"))
        };
        hits.push(Hit {
            target,
            ignored: false,
            by: levels
                .iter()
                .flat_map(|hit| hit.by.iter().copied())
                .collect(),
            files: levels.iter().map(|hit| hit.files).sum(),
        });
    }
}

/// A replaced character often blanks every hat; those are one line, not fifty.
fn merge_cosmetics(hits: &mut Vec<Hit>) {
    let own = |hit: &Hit| hit.target.kind == Part::Cosmetic && !hit.ignored;
    if hits.iter().filter(|hit| own(hit)).count() <= MAX_COSMETICS {
        return;
    }
    let (many, rest): (Vec<Hit>, Vec<Hit>) = std::mem::take(hits).into_iter().partition(own);
    *hits = rest;
    hits.push(Hit {
        target: Target::new(Part::Cosmetic, ""),
        ignored: false,
        by: many.iter().flat_map(|hit| hit.by.iter().copied()).collect(),
        files: many.iter().map(|hit| hit.files).sum(),
    });
}

impl Touch {
    /// A short name for it, such as `Scattergun` or `Scout`.
    pub fn label(&self) -> Option<String> {
        if self.name.is_some() {
            return self.name.clone();
        }
        let class = self.class.as_deref().map(|class| {
            let (first, rest) = class.split_at(1);
            first.to_uppercase() + rest
        });
        let moves = self.by == [By::Animation];
        let of_class = |what: &str| class.as_ref().map(|class| format!("{class}{what}"));
        match self.kind {
            Part::Body if moves => of_class(" animations"),
            Part::Body => class,
            Part::Hands if moves => of_class(" weapon animations"),
            Part::Hands => of_class(" hands"),
            Part::Hud => Some("HUD".into()),
            Part::Effect => Some("Effects".into()),
            Part::Sound => Some("Sounds".into()),
            Part::Cosmetic => Some("Cosmetics".into()),
            _ => None,
        }
    }
}

/// The mod in a few words: the main thing it changes.
pub fn describe(touches: &[Touch]) -> Option<String> {
    let first = touches.first()?;
    let mut names = Vec::new();
    let alike = |t: &&Touch| t.kind == first.kind && t.by.first() == first.by.first();
    for touch in touches.iter().filter(alike) {
        if let Some(label) = touch.label().filter(|label| !names.contains(label)) {
            names.push(label);
        }
    }
    match names.len() {
        0 => None,
        1 => names.pop(),
        2 => Some(names.join(" and ")),
        more => Some(format!("{} and {} more", names[0], more - 1)),
    }
}

/// The installed game's index, kept until its item list or archives change.
pub fn index(tf2_root: &Path) -> Result<Arc<Index>, String> {
    type Stamp = Vec<Option<(u64, SystemTime)>>;
    static CACHE: Mutex<Option<(PathBuf, Stamp, Arc<Index>)>> = Mutex::new(None);
    let stamp: Stamp = [
        "tf/scripts/items/items_game.txt",
        "tf/resource/tf_english.txt",
        "tf/tf2_misc_dir.vpk",
        "tf/tf2_textures_dir.vpk",
    ]
    .iter()
    .map(|rel| {
        let meta = std::fs::metadata(tf2_root.join(rel)).ok()?;
        Some((meta.len(), meta.modified().ok()?))
    })
    .collect();
    // Held while reading, so requests that arrive together read the list once.
    let mut cache = CACHE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((root, known, index)) = cache.as_ref() {
        if root == tf2_root && *known == stamp {
            return Ok(index.clone());
        }
    }
    let index = Arc::new(Index::read(&GameFiles::stock(tf2_root))?);
    *cache = Some((tf2_root.to_path_buf(), stamp, index.clone()));
    Ok(index)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const ENGLISH_TEXT: &str = r#""lang" { "Tokens" {
        "TF_Scattergun" "Scattergun"
        "TF_Festive" "Festive Scattergun"
        "TF_Bat" "Bat"
        "TF_Shotgun" "Shotgun"
        "TF_Shield" "Chargin' Targe"
        "TF_Hat" "Big Hat"
    } }"#;

    const ITEMS_TEXT: &str = r##""items_game" {
        "prefabs" {
            "base" { "baseitem" "1" "image_inventory" "backpack/x" }
            "gun" { "item_slot" "primary" "item_class" "tf_weapon_scattergun"
                "item_name" "#TF_Scattergun" "used_by_classes" { "scout" "1" }
                "model_player" "models/weapons/c_models/c_scattergun.mdl" }
        }
        "items" {
            "default" { "name" "default" }
            "13" { "name" "gun" "prefab" "base gun" }
            "200" { "name" "Upgradeable gun" "prefab" "gun" }
            "669" { "name" "Festive gun" "prefab" "gun" "item_name" "#TF_Festive"
                "visuals" { "attached_models" { "0" {
                    "model" "models/player/items/scout/xms_gun.mdl" } } } }
            "0" { "name" "bat" "prefab" "base" "item_name" "#TF_Bat" "item_slot" "melee"
                "used_by_classes" { "scout" "1" }
                "model_player" "models/weapons/c_models/c_bat.mdl"
                "visuals" { "styles" { "0" { "skin_red" "2" } } } }
            "9" { "name" "shotgun" "prefab" "base" "item_name" "#TF_Shotgun"
                "item_slot" "primary" "item_class" "tf_weapon_shotgun"
                "used_by_classes" { "engineer" "1" "heavy" "secondary" }
                "model_player" "models/weapons/c_models/c_shotgun.mdl" }
            "131" { "name" "shield" "item_name" "#TF_Shield" "item_slot" "secondary"
                "used_by_classes" { "demoman" "1" } "anim_slot" "FORCE_NOT_USED"
                "model_player" "models/workshop/weapons/c_models/c_targe/c_targe.mdl" }
            "50" { "name" "hat" "item_name" "#TF_Hat" "item_slot" "head"
                "used_by_classes" { "medic" "1" }
                "model_player" "models/player/items/medic/big_hat/big_hat.mdl" }
            "51" { "name" "loop" "prefab" "loop" "item_slot" "head" }
        }
        "prefabs" { "loop" { "prefab" "loop" } }
    }"##;

    /// A model that names one texture per skin, in one folder.
    fn model(folder: &str, textures: &[&str]) -> Vec<u8> {
        let mut bytes = vec![0; 408];
        bytes[..8].copy_from_slice(b"IDST\x30\0\0\0");
        let put = |bytes: &mut Vec<u8>, at: usize, value: usize| {
            bytes[at..at + 4].copy_from_slice(&(value as i32).to_le_bytes());
        };
        let table = bytes.len();
        bytes.resize(table + textures.len() * 64, 0);
        for (i, name) in textures.iter().enumerate() {
            let (at, end) = (table + i * 64, bytes.len());
            put(&mut bytes, at, end - at);
            bytes.extend(name.bytes().chain([0]));
        }
        let dir = bytes.len();
        bytes.extend([0; 4]);
        put(&mut bytes, dir, dir + 4);
        bytes.extend(folder.bytes().chain([0]));
        let skins = bytes.len();
        for skin in 0..textures.len() {
            bytes.extend((skin as u16).to_le_bytes());
        }
        let len = bytes.len();
        for (at, value) in [
            (76, len),
            (204, textures.len()),
            (208, table),
            (212, 1),
            (216, dir),
            (220, 1),
            (224, textures.len()),
            (228, skins),
        ] {
            put(&mut bytes, at, value);
        }
        bytes
    }

    fn game() -> GameFiles {
        let vmt = |texture: &str| {
            format!("\"VertexLitGeneric\" {{ \"$basetexture\" \"{texture}\" }}").into_bytes()
        };
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([
            (ITEMS.to_string(), ITEMS_TEXT.as_bytes().to_vec()),
            (ENGLISH.to_string(), ENGLISH_TEXT.as_bytes().to_vec()),
            (
                "scripts/tf_weapon_shotgun_hwg.txt".into(),
                b"WeaponData { \"WeaponType\" \"secondary\" }".to_vec(),
            ),
            (
                "models/weapons/c_models/c_scattergun.mdl".into(),
                model("models\\weapons\\c_items\\", &["c_scattergun"]),
            ),
            (
                "materials/models/weapons/c_items/c_scattergun.vmt".into(),
                vmt("models/weapons/w_scattergun/w_scattergun"),
            ),
            (
                "models/weapons/c_models/c_bat.mdl".into(),
                model("models/weapons/c_items", &["gold", "c_other", "c_bat"]),
            ),
            (
                "materials/models/weapons/c_items/c_bat.vmt".into(),
                vmt("models/weapons/c_items/c_bat"),
            ),
            (
                "materials/models/weapons/c_items/gold.vmt".into(),
                vmt("models/weapons/c_items/gold"),
            ),
            (
                "models/player/scout.mdl".into(),
                model("models/player/scout", &["scout_red", "scout_blue"]),
            ),
            (
                "materials/models/player/scout/scout_red.vmt".into(),
                vmt("models/player/scout/scout_red"),
            ),
        ]));
        files
    }

    pub(crate) fn index() -> Index {
        Index::read(&game()).unwrap()
    }

    fn touched(files: &[&str]) -> Vec<Touch> {
        index().touches(&files.iter().map(|f| f.to_string()).collect::<Vec<_>>())
    }

    /// Kind, label and whether the game ignores it.
    fn short(touches: &[Touch]) -> Vec<(Part, String, bool)> {
        touches
            .iter()
            .map(|t| (t.kind, t.label().unwrap_or_default(), t.ignored))
            .collect()
    }

    #[test]
    fn ammo_follows_the_script_the_class_and_the_item() {
        const SCHEMA: &str = r##""items_game" {
            "attributes" {
                "3" { "name" "Clip penalty" "attribute_class" "mult_clipsize" }
                "76" { "name" "more" "attribute_class" "mult_maxammo_primary" }
                "281" { "name" "energy" "attribute_class" "energy_weapon_no_ammo" }
                "301" { "name" "metal" "attribute_class" "mod_use_metal_ammo_type" }
            }
            "prefabs" { "gun" { "item_slot" "primary" "item_class" "tf_weapon_gun"
                "used_by_classes" { "scout" "1" "heavy" "1" }
                "static_attrs" { "clip penalty" "0.5" } } }
            "items" {
                "1" { "name" "plain" "item_slot" "primary" "item_class" "tf_weapon_gun"
                    "used_by_classes" { "scout" "1" "heavy" "1" } }
                "2" { "name" "small" "prefab" "gun" }
                "3" { "name" "own" "prefab" "gun" "static_attrs" { "clip penalty" "0.34" }
                    "attributes" { "more" { "attribute_class" "x" "value" "0.25" } } }
                "4" { "name" "energy" "prefab" "gun" "static_attrs" { "energy" "1" } }
                "5" { "name" "metal" "prefab" "gun" "static_attrs" { "metal" "1" } }
                "6" { "name" "melee" "prefab" "gun" "item_slot" "melee" }
                "7" { "name" "wearable" "prefab" "gun" "item_class" "tf_wearable" }
            }
        }"##;
        let script = br#"WeaponData { "primary_ammo" "TF_AMMO_PRIMARY" "clip_size" "6"
            TextureData { "crosshair" { "file" "sprites/crosshairs"
                "x" "64" "y" "0" "width" "32" "height" "32" } } }"#;
        let mut class = br#"PlayerClass { AmmoMax { "tf_ammo_primary" "50"
            "tf_ammo_metal" "100" } }"#
            .to_vec();
        class.resize(class.len().next_multiple_of(8), b' ');
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([
            (ITEMS.to_string(), SCHEMA.as_bytes().to_vec()),
            ("scripts/tf_weapon_gun.txt".into(), script.to_vec()),
            (
                "scripts/playerclasses/scout.ctx".into(),
                crate::ice::encrypt_weapon_ctx(&class),
            ),
        ]));
        let huds = list(&files).unwrap().huds;
        let hud = |item: u32| huds.get(&("scout".to_string(), item)).cloned();
        let ammo = |item: u32| hud(item)?.ammo.map(|ammo| (ammo.clip, ammo.reserve));
        assert_eq!(ammo(1), Some((Some(6), 50)));
        assert_eq!(ammo(2), Some((Some(3), 50)));
        // The item's word replaces its template's, and halves go to the even side.
        assert_eq!(ammo(3), Some((Some(2), 12)));
        assert_eq!(ammo(4), None);
        assert_eq!(ammo(5), Some((None, 100)));
        assert_eq!(ammo(6), None);
        assert!(hud(7).is_none());
        let part = hud(6).unwrap().crosshair.unwrap();
        assert_eq!((part.x, part.y, part.width, part.height), (64, 0, 32, 32));
        // Without the class's own file nothing is known.
        assert!(huds[&("heavy".to_string(), 1)].ammo.is_none());
    }

    #[test]
    fn weapons_come_from_the_item_list() {
        let weapons = weapons(&game()).unwrap();
        let names = |class: &str| -> Vec<(u32, &str, bool)> {
            let own = weapons.get(class).into_iter().flatten();
            own.map(|w| (w.item, w.name.as_str(), w.stock)).collect()
        };
        // The festive and the renamed copy are the same gun again.
        assert_eq!(names("scout"), [(13, "Scattergun", true), (0, "Bat", true)]);
        assert_eq!(names("demoman"), [(131, "Chargin' Targe", false)]);
        assert_eq!(names("medic"), []);
        assert_eq!(weapons["scout"][1].skin, 2);
        assert_eq!(weapons["scout"][1].hold, Hold::Melee);
        let heavy = &weapons["heavy"][0];
        assert_eq!(
            (heavy.slot.as_str(), heavy.hold),
            ("secondary", Hold::Secondary)
        );
        assert_eq!(weapons["engineer"][0].hold, Hold::Primary);
        assert_eq!(index().icons[&13], "backpack/x");
    }

    #[test]
    fn a_missing_or_broken_item_list_is_an_error() {
        assert!(weapons(&GameFiles::default()).is_err());
        for text in ["", "{", "\"items_game\" { \"items\" \"x\" }"] {
            let mut files = GameFiles::default();
            files.put_memory_first(HashMap::from([(ITEMS.into(), text.into())]));
            assert!(weapons(&files).is_err());
        }
    }

    #[test]
    fn models_name_what_they_replace() {
        let touches = touched(&[
            "models/weapons/c_models/c_scattergun.mdl",
            "models/weapons/c_models/c_scattergun.dx90.vtx",
            "materials/models/weapons/my_gun/my_gun.vmt",
            "sound/weapons/scatter_gun_shoot.wav",
        ]);
        assert_eq!(
            short(&touches),
            [
                (Part::Weapon, "Scattergun".into(), false),
                (Part::Sound, "Weapon sounds".into(), false),
            ]
        );
        assert_eq!(touches[0].item, Some(13));
        assert_eq!(touches[0].class.as_deref(), Some("scout"));
        assert_eq!(touches[0].by, [By::Model]);
        let index = index();
        assert!(changes(&touches, "scout", &index.weapons["scout"][0]));
        assert!(!changes(&touches, "scout", &index.weapons["scout"][1]));

        let body = touched(&["models/player/scout.mdl", "models/player/hwm/scout.mdl"]);
        assert_eq!(short(&body), [(Part::Body, "Scout".into(), false)]);
        let hat = touched(&["models/player/items/medic/big_hat/big_hat.mdl"]);
        assert_eq!(short(&hat), [(Part::Cosmetic, "Big Hat".into(), false)]);
        let moves = touched(&["models/player/scout_animations.mdl"]);
        assert_eq!(
            short(&moves),
            [(Part::Body, "Scout animations".into(), false)]
        );
    }

    #[test]
    fn textures_are_matched_to_the_model_that_uses_them() {
        for file in [
            "materials/models/weapons/c_items/c_scattergun.vmt",
            "materials\\models\\Weapons\\w_scattergun\\w_scattergun.vtf",
        ] {
            let touches = touched(&[file]);
            assert_eq!(
                short(&touches),
                [(Part::Weapon, "Scattergun".into(), false)]
            );
            assert_eq!(touches[0].by, [By::Texture]);
        }
        // The bat in play never wears its gold skin.
        let gold = touched(&["materials/models/weapons/c_items/gold.vtf"]);
        assert_eq!(short(&gold), [(Part::Other, "Textures".into(), false)]);
        let hat = touched(&["materials/models/player/items/medic/big_hat/red.vtf"]);
        assert_eq!(short(&hat), [(Part::Cosmetic, "Big Hat".into(), false)]);
    }

    #[test]
    fn old_weapon_models_are_marked_as_ignored() {
        let old = [
            "models/weapons/v_models/v_scattergun_scout.mdl",
            "models/weapons/w_models/w_scattergun.mdl",
        ];
        assert_eq!(
            short(&touched(&old)),
            [(Part::Weapon, "Scattergun".into(), true)]
        );
        // The shield moved; the game no longer reads its first place.
        let moved = touched(&["models/weapons/c_models/c_targe/c_targe.mdl"]);
        assert_eq!(
            short(&moved),
            [(Part::Weapon, "Chargin' Targe".into(), true)]
        );
        // Beside the current model the old copy says nothing new.
        let both = touched(&[old[0], "models/weapons/c_models/c_scattergun.mdl"]);
        assert_eq!(short(&both), [(Part::Weapon, "Scattergun".into(), false)]);
        // Lights for the festive copy do not change the plain gun.
        let lights = touched(&[old[0], "models/player/items/scout/xms_gun.mdl"]);
        assert_eq!(
            short(&lights),
            [
                (Part::Weapon, "Scattergun".into(), true),
                (Part::Weapon, "Festive Scattergun".into(), false),
            ]
        );
    }

    #[test]
    fn other_kinds_are_told_apart() {
        let cases: [(&[&str], Part, &str); 9] = [
            (&["particles/explosion.pcf"], Part::Effect, "Explosions"),
            (&["sound/ui/hitsound.wav"], Part::Sound, "Hit sound"),
            (&["scripts/hudlayout.res"], Part::Hud, "HUD"),
            (&["maps/koth_test.bsp"], Part::Map, "koth_test"),
            (
                &[
                    "models/buildables/sentry1.mdl",
                    "models/buildables/sentry3.mdl",
                ],
                Part::Building,
                "Sentry Gun",
            ),
            (
                &["models/buildables/sentry2_heavy.mdl"],
                Part::Building,
                "Sentry Gun, level 2",
            ),
            (
                &["models/weapons/w_models/w_rocket.mdl"],
                Part::Projectile,
                "Rocket",
            ),
            (
                &["materials/vgui/crosshairs/crosshair1.vtf"],
                Part::Other,
                "Crosshair",
            ),
            (
                &["models/items/medkit_small.mdl"],
                Part::Other,
                "Small health kit",
            ),
        ];
        for (files, kind, name) in cases {
            assert_eq!(short(&touched(files)), [(kind, name.into(), false)]);
        }
        assert_eq!(touched(&["readme.txt", "../../x.mdl", ""]), []);
    }

    #[test]
    fn choices_are_named_by_what_they_change() {
        let choice = |label: &str, file: &str| (label.to_string(), vec![file.to_string()]);
        let names = index().choice_names(&[
            choice("a/one.vpk", "models/weapons/c_models/c_bat.mdl"),
            choice("a/red.vpk", "models/weapons/c_models/c_scattergun.mdl"),
            choice("a/blue.vpk", "models/weapons/c_models/c_scattergun.mdl"),
            choice("notes.vpk", "notes.txt"),
        ]);
        let names: Vec<Option<&str>> = names.iter().map(Option::as_deref).collect();
        assert_eq!(
            names,
            [
                Some("Bat"),
                Some("Scattergun (red)"),
                Some("Scattergun (blue)"),
                None,
            ]
        );
    }

    #[test]
    fn damaged_models_are_read_without_panicking() {
        let whole = model("models/weapons/c_items", &["a", "b", "c"]);
        assert_eq!(read_materials(&whole, Some(1)).unwrap().len(), 2);
        for end in 0..whole.len() {
            read_materials(&whole[..end], Some(0));
        }
        for at in 0..whole.len() {
            for value in [0x7f, 0x80, 0xff] {
                let mut bytes = whole.clone();
                bytes[at] = value;
                read_materials(&bytes, Some(u32::MAX));
                read_materials(&bytes, None);
            }
        }
    }
}
