//! Builds the packs for everything that stands or is held: a class with a
//! weapon, the first-person hands with a weapon, and buildings and pickups.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::{json, Value};

use super::files::GameFiles;
use super::keyvalues::{self, Entry};
use super::material::{self, Material};
use super::pack::{Pack, VERTICES};
use super::studio::{
    apply, inverse, matrix, places, quat_dot, settle_helpers, times, turn, Bone, Found, Joint,
    Library, Mat, Mesh, Model, Vec3, Vertex,
};
use super::texture::{self, Format, Texture};
use super::weapon::{Hold, Weapon};
use super::SCALE;

const ARMS: &str = "models/weapons/c_models";
/// Used when an item gives no offset of its own for minimised viewmodels.
const MINIMIZED: Vec3 = [10.0, 0.0, -10.0];

/// The longest side of a texture that is stored uncompressed.
const PLAIN: u32 = 1024;

struct Class {
    id: &'static str,
    /// What the game's files call it.
    stem: &'static str,
    /// The stance of its class menu animations, and what it holds in them.
    stance: &'static str,
    weapon: &'static str,
    /// The resting expression: face shapes and how strongly.
    face: &'static [(&'static str, f32)],
}

const CLASSES: [Class; 9] = [
    Class {
        id: "scout",
        stem: "scout",
        stance: "PRIMARY",
        weapon: "c_scattergun.mdl",
        face: &[("happysmall", 0.55)],
    },
    Class {
        id: "soldier",
        stem: "soldier",
        stance: "PRIMARY",
        weapon: "c_rocketlauncher/c_rocketlauncher.mdl",
        face: &[("mad", 0.45)],
    },
    Class {
        id: "pyro",
        stem: "pyro",
        stance: "PRIMARY",
        weapon: "c_flamethrower/c_flamethrower.mdl",
        face: &[],
    },
    Class {
        id: "demoman",
        stem: "demo",
        // The game counts the grenade launcher as a secondary.
        stance: "SECONDARY",
        weapon: "c_grenadelauncher/c_grenadelauncher.mdl",
        face: &[("defaultface", 0.7), ("evilhappy", 0.35)],
    },
    Class {
        id: "heavy",
        stem: "heavy",
        stance: "PRIMARY",
        weapon: "c_minigun/c_minigun.mdl",
        face: &[("idleface", 0.9), ("happy1", 0.25)],
    },
    Class {
        id: "engineer",
        stem: "engineer",
        stance: "MELEE",
        weapon: "c_wrench/c_wrench.mdl",
        face: &[("happysmall", 0.6), ("defaultface", 0.3)],
    },
    Class {
        id: "medic",
        stem: "medic",
        stance: "SECONDARY",
        weapon: "c_medigun/c_medigun.mdl",
        face: &[("evilsmile", 0.55), ("defaultface", 0.3)],
    },
    Class {
        id: "sniper",
        stem: "sniper",
        stance: "PRIMARY",
        weapon: "c_sniperrifle/c_sniperrifle.mdl",
        face: &[("happysmall", 0.5), ("madupper", 0.2)],
    },
    Class {
        id: "spy",
        stem: "spy",
        stance: "MELEE",
        weapon: "c_knife/c_knife.mdl",
        face: &[("smile01", 0.5), ("defaultface", 0.5)],
    },
];

fn class_of(id: &str) -> Result<&'static Class, String> {
    CLASSES
        .iter()
        .find(|c| c.id == id || c.stem == id)
        .ok_or_else(|| "This is not a class.".to_string())
}

/// What the game's item list says about how an item is held and worn.
#[derive(Debug, Default, PartialEq)]
struct Item {
    /// Lowercase code name, such as `tf_weapon_bat`.
    kind: String,
    stance: Option<String>,
    /// Its model where every class has its own, by class.
    models: BTreeMap<String, String>,
    /// Hung beside the weapon in first person, such as a trophy.
    beside: Option<String>,
    minimized: Option<Vec3>,
    /// Body groups it changes on its wearer, by name.
    groups: BTreeMap<String, usize>,
    /// Body group number and piece, on the body and on the first-person hands.
    body_group: Option<(usize, usize)>,
    hands_group: Option<(usize, usize)>,
    /// Activities it plays in place of the usual ones, uppercase.
    swaps: BTreeMap<String, String>,
}

const MAX_ITEM_BYTES: usize = 1024 * 1024;
/// Of all pictures in one pack.
const MAX_TEXTURE_BYTES: usize = 512 * 1024 * 1024;

/// One named block, two tabs deep, out of the item list. The whole list is 8 MB,
/// so only the blocks that matter are parsed.
fn block_of(section: &str, name: &str) -> Vec<Entry> {
    let head = format!("\n\t\t\"{name}\"");
    let Some(start) = section.find(&head) else {
        return Vec::new();
    };
    let end = section[start..]
        .find("\n\t\t}")
        .map_or(section.len(), |e| start + e + 4);
    if end - start > MAX_ITEM_BYTES {
        return Vec::new();
    }
    keyvalues::parse(&section[start..end])
        .into_iter()
        .next()
        .map_or_else(Vec::new, |e| e.value.block().to_vec())
}

impl Item {
    fn read(files: &GameFiles, number: u32) -> Self {
        let mut item = Self::default();
        let Some(bytes) = files.read("scripts/items/items_game.txt") else {
            return item;
        };
        let text = String::from_utf8(bytes)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        let items = text.find("\n\t\"items\"").unwrap_or(0);
        let prefabs = text.find("\n\t\"prefabs\"").unwrap_or(0).min(items);
        let mut waiting = vec![block_of(&text[items..], &number.to_string())];
        // An item's own words come first, then those of the templates it builds on.
        let mut left = 32;
        while let (Some(block), 1..) = (waiting.pop(), left) {
            left -= 1;
            item.learn(&block);
            let names = keyvalues::get_text(&block, "prefab").unwrap_or_default();
            for name in names.split_whitespace().rev().take(8) {
                waiting.push(block_of(&text[prefabs..items], name));
            }
        }
        item
    }

    fn learn(&mut self, block: &[Entry]) {
        let text = |key| keyvalues::get_text(block, key);
        if self.kind.is_empty() {
            self.kind = text("item_class").unwrap_or_default().to_lowercase();
        }
        if self.stance.is_none() {
            // An empty one still counts: it undoes what a template says.
            self.stance = text("anim_slot").map(str::to_uppercase);
        }
        let inner = |key| keyvalues::get(block, key).map_or(&[][..], |v| v.block());
        if self.minimized.is_none() {
            let offset = keyvalues::get_text(inner("static_attrs"), "min_viewmodel_offset");
            if let Some([x, y, z]) = offset.map(keyvalues::numbers).as_deref() {
                self.minimized = Some([*x, *y, *z]);
            }
        }
        if self.beside.is_none() {
            self.beside = text("extra_wearable_vm").map(str::to_string);
        }
        for entry in inner("model_player_per_class") {
            if let Some(model) = entry.value.text() {
                self.models
                    .entry(entry.key.clone())
                    .or_insert_with(|| model.to_string());
            }
        }
        let looks = inner("visuals");
        let number = |key| -> Option<usize> { keyvalues::get_text(looks, key)?.parse().ok() };
        let pair = |a, b| Some((number(a)?, number(b)?));
        self.body_group = self
            .body_group
            .or_else(|| pair("wm_bodygroup_override", "wm_bodygroup_state_override"));
        self.hands_group = self
            .hands_group
            .or_else(|| pair("vm_bodygroup_override", "vm_bodygroup_state_override"));
        let looks = |key| keyvalues::get(looks, key).map_or(&[][..], |v| v.block());
        for entry in looks("player_bodygroups") {
            if let Some(piece) = entry.value.text().and_then(|t| t.parse().ok()) {
                self.groups.entry(entry.key.clone()).or_insert(piece);
            }
        }
        for entry in looks("animation_replacement") {
            if let Some(to) = entry.value.text() {
                self.swaps
                    .entry(entry.key.to_uppercase())
                    .or_insert_with(|| to.to_uppercase());
            }
        }
    }

    /// The held model: the one asked for, or this class's own version of the item.
    fn model(&self, class: &Class, weapon: &Weapon) -> String {
        let own = || self.models.get(class.id).cloned().unwrap_or_default();
        Some(weapon.model.clone())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(own)
    }

    fn stance(&self, class: &Class, weapon: &Weapon) -> String {
        if self.kind == "tf_weapon_katana" && class.id == "demoman" {
            // Held like his other swords, whatever the item says.
            return "ITEM1".into();
        }
        match self.stance.as_deref() {
            Some(stance) if !stance.is_empty() && stance != "FORCE_NOT_USED" => stance.to_string(),
            _ => stance_of(weapon.hold).to_string(),
        }
    }

    /// Worn on the body, so the hands keep holding something else.
    fn is_worn(&self) -> bool {
        self.kind.starts_with("tf_wearable") || self.kind == "tf_weapon_parachute"
    }

    /// Only ever seen by its owner, such as the Spy's watch.
    fn is_hidden(&self) -> bool {
        self.kind == "tf_weapon_invis"
    }
}

fn stance_of(hold: Hold) -> &'static str {
    match hold {
        Hold::Primary => "PRIMARY",
        Hold::Secondary => "SECONDARY",
        Hold::Melee => "MELEE",
        Hold::Item1 => "ITEM1",
        Hold::Item2 => "ITEM2",
        Hold::Item3 => "ITEM3",
        Hold::Item4 => "ITEM4",
        Hold::Building => "BUILDING",
        Hold::Pda => "PDA",
    }
}

/// Stances to try when a class has no animation for the exact one.
fn stances(stance: &str) -> Vec<&str> {
    let mut out = vec![stance];
    if stance.starts_with("MELEE") {
        out.push("MELEE");
    }
    for plain in ["PRIMARY", "SECONDARY", "MELEE"] {
        if stance.starts_with(plain) && stance != plain {
            out.push(plain);
        }
    }
    out.extend(["SECONDARY", "MELEE", "PRIMARY"]);
    out
}

fn short(v: f32) -> f64 {
    (f64::from(v) * 1e6).round() / 1e6
}

fn list(v: &[f32]) -> Value {
    v.iter().map(|&c| short(c)).collect()
}

/// Bones may carry any name a modder likes, so keep them clear of the names used here.
fn node_name(name: &str) -> String {
    match name.to_lowercase().as_str() {
        "body" | "weapon" | "stance" | "scene" | "eyes" => format!("{name}_bone"),
        _ => name.to_string(),
    }
}

/// How far each vertex moves for the resting face, and for closed eyes.
fn expressions(mesh: &Mesh, face: &[(&str, f32)]) -> Option<(Vec<Vec3>, Vec<Vec3>)> {
    let mut rest = vec![[0.0; 3]; mesh.vertices.len()];
    let mut blink = rest.clone();
    let mut moved = false;
    let mut add = |to: &mut Vec<Vec3>, moves: &[(u32, Vec3)], strength: f32| {
        for (i, delta) in moves {
            if let Some(v) = to.get_mut(*i as usize) {
                *v = std::array::from_fn(|k| v[k] + delta[k] * strength);
                moved = true;
            }
        }
    };
    for (name, moves) in &mesh.shapes {
        let name = name.to_lowercase();
        if let Some((_, strength)) = face.iter().find(|f| f.0 == name) {
            add(&mut rest, moves, *strength);
        }
        if name.starts_with("closelidup") {
            add(&mut blink, moves, 1.0);
        }
        if name.starts_with("closelidlo") {
            add(&mut blink, moves, 0.6);
        }
    }
    moved.then_some((rest, blink))
}

/// Opens models, in the game's own version where a mod's no longer fits or is damaged.
struct Models<'a> {
    files: &'a GameFiles,
    game: GameFiles,
    outdated: Cell<bool>,
}

impl<'a> Models<'a> {
    fn new(files: &'a GameFiles) -> Self {
        Self {
            files,
            game: files.without_packs(),
            outdated: Cell::new(false),
        }
    }

    /// The model, its meshes, and the files its other parts are to be read from.
    /// `picks` and `wants` are what `Model::meshes` takes.
    fn open(
        &self,
        path: &str,
        picks: &dyn Fn(&Model) -> BTreeMap<String, usize>,
        wants: &dyn Fn(&str) -> bool,
    ) -> Result<(Model, Vec<Mesh>, &GameFiles), String> {
        let meshes = |model: Model, files| {
            let meshes = model.meshes(files, &picks(&model), wants)?;
            Ok((model, meshes))
        };
        let own = || Model::open(&self.game, path).and_then(|model| meshes(model, &self.game));
        let model = Model::open(self.files, path);
        if model.as_ref().is_ok_and(|m| m.is_outdated(self.files)) {
            self.outdated.set(true);
            return own().map(|(model, meshes)| (model, meshes, &self.game));
        }
        match model.and_then(|model| meshes(model, self.files)) {
            Ok((model, meshes)) => Ok((model, meshes, self.files)),
            Err(error) => {
                let (model, meshes) = own().map_err(|_| error)?;
                self.outdated.set(true);
                Ok((model, meshes, &self.game))
            }
        }
    }

    /// The same with nothing to choose.
    fn open_plain(&self, path: &str) -> Result<(Model, Vec<Mesh>, &GameFiles), String> {
        self.open(path, &|_| BTreeMap::new(), &|_| false)
    }
}

/// How a model hangs on the body, bone by bone.
struct Rig {
    /// The node that moves each bone.
    joints: Vec<usize>,
    /// The body bone each one follows, and where it sits on it.
    hung: Vec<Option<(usize, Mat)>>,
}

impl Rig {
    /// The body itself.
    fn own(nodes: &[usize]) -> Self {
        Self {
            joints: nodes.to_vec(),
            hung: (0..nodes.len()).map(|i| Some((i, IDENTITY))).collect(),
        }
    }
}

/// A corner of something drawn: the body bone it hangs from, and where.
type Corner = (usize, Vec3);

/// Uncompressed textures take four times the room of the rest, and those saved
/// without smaller levels shimmer from afar. Cuts them down and adds the levels.
fn lighter(mut t: Texture, side: u32) -> Texture {
    if t.format != Format::Rgba8 {
        return t;
    }
    let half = |v: u32| (v / 2).max(1);
    while t.width.max(t.height) > side {
        if t.mips.len() < 2 {
            let Some(next) = t.mips.last().map(|m| halved(m, t.width, t.height)) else {
                return t;
            };
            t.mips.push(next);
        }
        t.mips.remove(0);
        (t.width, t.height) = (half(t.width), half(t.height));
    }
    if t.mips.len() == 1 {
        let (mut w, mut h) = (t.width, t.height);
        while w.max(h) > 1 {
            let next = halved(&t.mips[t.mips.len() - 1], w, h);
            t.mips.push(next);
            (w, h) = (half(w), half(h));
        }
    }
    t
}

/// The average of every two by two pixels.
fn halved(pixels: &[u8], width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    if pixels.len() < w * h * 4 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity((w / 2).max(1) * (h / 2).max(1) * 4);
    for y in 0..(h / 2).max(1) {
        let row = |y: usize| &pixels[y.min(h - 1) * w * 4..][..w * 4];
        let (above, below) = (row(y * 2), row(y * 2 + 1));
        for (a, b) in above.chunks(8).zip(below.chunks(8)).take((w / 2).max(1)) {
            let next = if a.len() == 8 { 4 } else { 0 };
            for c in 0..4 {
                let sum = [a[c], a[c + next], b[c], b[c + next]].map(u32::from);
                out.push(((sum.iter().sum::<u32>() + 2) / 4) as u8);
            }
        }
    }
    out
}

/// The average colour, as light, that a texture file states in its header.
fn average(vtf: &[u8]) -> Option<[f32; 3]> {
    if !vtf.starts_with(b"VTF\0") {
        return None;
    }
    let (parts, _) = vtf.get(32..44)?.as_chunks::<4>();
    let color = [parts[0], parts[1], parts[2]].map(f32::from_le_bytes);
    color
        .iter()
        .all(|c| (0.0..=1.0).contains(c))
        .then_some(color)
}

/// What a material's proxies leave in its variables on average. Only those fed
/// by constants and sines are known; paint, burning and the like need a game.
fn resting(files: &GameFiles, name: &str, m: &Material) -> BTreeMap<String, [f32; 3]> {
    let mut known = BTreeMap::new();
    let mut unknown = BTreeSet::new();
    let mut path = format!("materials/{name}.vmt");
    for _ in 0..8 {
        let entries = material::entries(files, &path).unwrap_or_default();
        let Some(root) = entries.first() else {
            break;
        };
        let body = root.value.block();
        if root.key == "patch" {
            let Some(include) = keyvalues::get_text(body, "include") else {
                break;
            };
            path = include.replace('\\', "/").to_lowercase();
            continue;
        }
        let proxies = keyvalues::get(body, "proxies").map_or(&[][..], |p| p.block());
        for proxy in proxies {
            let of = |key: &str| keyvalues::get_text(proxy.value.block(), key);
            let Some(result) = of("resultvar").map(str::to_lowercase) else {
                continue;
            };
            let input = |key: &str| {
                let var = of(key)?.to_lowercase();
                if unknown.contains(&var) {
                    return None;
                }
                let written = m.text(&var).map(|_| m.color(&var));
                known.get(&var).copied().or(written)
            };
            let bound = |key: &str, or: f32| of(key).map_or(Some(or), |t| t.trim().parse().ok());
            let value: Option<[f32; 3]> = match proxy.key.as_str() {
                "sine" => bound("sinemin", -1.0)
                    .zip(bound("sinemax", 1.0))
                    .map(|(low, high)| [(low + high) / 2.0; 3]),
                "multiply" => input("srcvar1")
                    .zip(input("srcvar2"))
                    .map(|(a, b)| [a[0] * b[0], a[1] * b[1], a[2] * b[2]]),
                _ => None,
            };
            match value.filter(|v| v.iter().all(|c| c.is_finite())) {
                Some(value) => {
                    unknown.remove(&result);
                    known.insert(result, value);
                }
                None => {
                    // `$color[1]` sets one part of `$color`.
                    let whole = result.split('[').next().unwrap_or_default().to_string();
                    known.remove(&whole);
                    unknown.insert(whole);
                }
            }
        }
        break;
    }
    known
}

struct Builder<'a> {
    models: &'a Models<'a>,
    files: &'a GameFiles,
    /// A sample of everything solid, to find out how much room a pose takes.
    corners: Vec<Corner>,
    pack: Pack,
    textures: HashMap<(String, u32), Option<(usize, bool)>>,
    /// Bytes that more pictures may take.
    room: usize,
    materials: HashMap<String, usize>,
    /// Takes pictures at half their usual size, for things seen from further away.
    half_size: bool,
    /// Files that could not be used, for the interface to mention or ignore.
    missing: Vec<String>,
}

/// The node everything hangs from, and the one that lifts it onto the ground.
const SCENE: usize = 0;
const STANCE: usize = 1;

impl<'a> Builder<'a> {
    fn new(models: &'a Models<'a>) -> Self {
        let mut pack = Pack::new();
        let k = SCALE;
        // The game counts in inches with z up and x forward.
        pack.nodes.push(json!({
            "name": "scene",
            "matrix": [0, 0, k, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 0, 1],
            "children": [STANCE],
        }));
        pack.nodes.push(json!({ "name": "stance", "children": [] }));
        Self {
            models,
            files: models.files,
            corners: Vec::new(),
            pack,
            textures: HashMap::new(),
            room: MAX_TEXTURE_BYTES,
            materials: HashMap::new(),
            half_size: false,
            missing: Vec::new(),
        }
    }

    fn child(&mut self, parent: usize, node: Value) -> usize {
        let id = self.pack.nodes.len();
        self.pack.nodes.push(node);
        let parent = &mut self.pack.nodes[parent];
        match parent.get_mut("children").and_then(Value::as_array_mut) {
            Some(children) => children.push(id.into()),
            None => parent["children"] = json!([id]),
        }
        id
    }

    fn bone(&mut self, parent: usize, name: &str, at: Joint) -> usize {
        self.child(
            parent,
            json!({ "name": name, "translation": list(&at.p), "rotation": list(&at.q) }),
        )
    }

    /// The texture's number, and whether its alpha channel holds anything.
    fn texture(&mut self, path: Option<String>, max_side: u32) -> Option<(usize, bool)> {
        // Ramps are small already, and shading shows every step they lose.
        let halve = self.half_size && max_side > 256;
        let max_side = if halve { max_side / 2 } else { max_side };
        let key = (path?, max_side);
        if let Some(known) = self.textures.get(&key) {
            return *known;
        }
        // Some names keep the extension of the picture they were made from.
        let bare = key
            .0
            .strip_suffix(".vtf")
            .and_then(|p| p.rsplit_once('.'))
            .filter(|(_, end)| end.len() < 5 && !end.contains('/'))
            .map(|(p, _)| format!("{p}.vtf"));
        let read = self
            .files
            .read(&key.0)
            .or_else(|| self.files.read(&bare?))
            .and_then(|bytes| texture::read(&bytes, max_side, 0).ok())
            .map(|t| lighter(t, max_side.min(PLAIN)))
            .and_then(|t| {
                let size = t.mips.iter().map(Vec::len).sum();
                self.room = self.room.checked_sub(size)?;
                // The engine reads alpha whether or not the file's flags mention it.
                let alpha = t.alpha || t.format != Format::Bc1;
                Some((self.pack.texture(&t), alpha))
            });
        if read.is_none() {
            self.missing.push(key.0.clone());
        }
        self.textures.insert(key, read);
        read
    }

    fn material(&mut self, name: &str) -> usize {
        if let Some(&known) = self.materials.get(name) {
            return known;
        }
        let found = material::read(self.files, name);
        if found.is_none() {
            self.missing.push(format!("materials/{name}.vmt"));
        }
        let m = found.unwrap_or_default();
        let mut e = json!({
            "name": name,
            "shader": if m.shader.is_empty() { "missing" } else { &m.shader },
        });
        let mut set = |key: &str, value: Option<usize>| {
            if let Some(value) = value {
                e[key] = value.into();
            }
        };
        let map = self.texture(m.texture("$basetexture"), 2048);
        let bump = self.texture(m.texture("$bumpmap"), 2048);
        set("map", map.map(|t| t.0));
        set("bump", bump.map(|t| t.0));
        let shine = self.texture(m.texture("$phongexponenttexture"), 1024);
        for (key, source, side) in [
            ("warp", "$lightwarptexture", 256),
            ("iris", "$iris", 1024),
            ("ao", "$ambientoccltexture", 512),
            ("envMask", "$envmapmask", 1024),
            ("illumMask", "$selfillummask", 1024),
            ("detail", "$detail", 512),
        ] {
            let texture = self.texture(m.texture(source), side);
            set(key, texture.map(|t| t.0));
        }
        set("expTex", shine.map(|t| t.0));
        // A picture reflected in place of the surroundings, by its average colour.
        if let Some(color) = m
            .texture("$envmap")
            .and_then(|path| average(&self.files.read(&path)?))
        {
            e["envColor"] = list(&color);
        }
        let resting = resting(self.files, name, &m);
        let tint = |key: &str| {
            let written = m.text(key).map(|_| m.color(key));
            resting.get(key).copied().or(written)
        };
        let color = tint("$color2").or_else(|| tint("$color"));
        let color = color.unwrap_or([1.0; 3]);
        let alpha = resting.get("$alpha").map(|a| a[0]);
        // Lenses bend what is behind them and have no picture of their own.
        let lens = map.is_none() && m.shader.starts_with("refract");
        let bare = !lens && map.is_none() && m.texture("$iris").is_none();
        let values = json!({
            "mapAlpha": map.is_some_and(|t| t.1),
            "bumpAlpha": bump.is_some_and(|t| t.1),
            "missing": bare,
            "phong": m.number("$phong", 0.0),
            "exp": m.number("$phongexponent", if shine.is_some() { 150.0 } else { 5.0 }),
            "expFactor": m.number("$phongexponentfactor", 149.0),
            "boost": m.number("$phongboost", 1.0),
            "fresnel": list(&m.vector("$phongfresnelranges", [0.0, 0.5, 1.0])),
            "phongTint": list(&m.vector("$phongtint", [1.0; 3])),
            "rim": m.number("$rimlight", 0.0),
            "rimExp": m.number("$rimlightexponent", 4.0),
            "rimBoost": m.number("$rimlightboost", 1.0),
            "rimMask": m.number("$rimmask", 0.0),
            "baseMask": m.number("$basemapalphaphongmask", 0.0),
            "half": m.number("$halflambert", 1.0),
            "albedoTint": m.number("$phongalbedotint", 0.0),
            "selfIllum": m.number("$selfillum", 0.0),
            "selfIllumTint": list(&m.vector("$selfillumtint", [1.0; 3])),
            "env": m.text("$envmap").is_some(),
            "envTint": list(&m.vector("$envmaptint", [1.0; 3])),
            "envBaseMask": m.number("$basealphaenvmapmask", 0.0),
            "envBumpMask": m.number("$normalmapalphaenvmapmask", 0.0),
            "color": if bare || lens { json!([0.5, 0.5, 0.5]) } else { list(&color) },
            "tintByAlpha": m.number("$blendtintbybasealpha", 0.0),
            "detailScale": m.number("$detailscale", 4.0),
            "detailBlend": m.number("$detailblendfactor", 1.0),
            "detailMode": m.number("$detailblendmode", 0.0),
            "alpha": alpha.unwrap_or_else(|| m.number("$alpha", if lens { 0.25 } else { 1.0 })),
            "alphaTest": m.number("$alphatest", 0.0),
            "translucent": m.number("$translucent", if lens { 1.0 } else { 0.0 }),
            "additive": m.number("$additive", 0.0),
            "noCull": m.number("$nocull", 0.0),
        });
        if let (Some(e), Value::Object(values)) = (e.as_object_mut(), values) {
            e.extend(values);
        }
        self.pack.materials.push(json!({
            "name": name,
            "extras": e,
            "doubleSided": m.flag("$nocull"),
        }));
        self.materials
            .insert(name.to_string(), self.pack.materials.len() - 1);
        self.pack.materials.len() - 1
    }

    /// Beams and glows, which are not part of a figure's size.
    fn is_light(&self, material: usize) -> bool {
        let e = &self.pack.materials[material]["extras"];
        let on = |key: &str| e[key].as_f64().is_some_and(|v| v != 0.0);
        on("additive") || (on("translucent") && e["shader"] == "unlitgeneric")
    }

    /// Adds a model's meshes, hung on `rig`.
    fn draw(
        &mut self,
        name: &str,
        model: &Model,
        meshes: &[Mesh],
        rig: &Rig,
        skin: usize,
        face: &[(&str, f32)],
    ) {
        let mut pieces = Vec::new();
        for mesh in meshes {
            let bones = model.bones.len();
            if mesh
                .vertices
                .iter()
                .any(|v| v.bones.iter().any(|&b| usize::from(b) >= bones))
            {
                self.missing.push(model.path.clone());
                continue;
            }
            let material = model.material(self.files, mesh.material, skin);
            let material = self.material(&material);
            let v = &mesh.vertices;
            if !self.is_light(material) {
                for v in v.iter().step_by(v.len() / 256 + 1) {
                    let bone = main_bone(v);
                    if let Some((to, at)) = &rig.hung[bone] {
                        let own = apply(&model.bones[bone].to_bone, v.pos);
                        self.corners.push((*to, apply(at, own)));
                    }
                }
            }
            let p = &mut self.pack;
            let mut parts = json!({
                "POSITION": p.floats(&column(v, |v| v.pos), Some(VERTICES)),
                "NORMAL": p.floats(&column(v, |v| v.normal), Some(VERTICES)),
                "TANGENT": p.floats(&column(v, |v| v.tangent), Some(VERTICES)),
                "JOINTS_0": p.bytes4(&column(v, |v| v.bones), false),
                "WEIGHTS_0": p.floats(&column(v, |v| v.weights), Some(VERTICES)),
            });
            let mut uv = column(v, |v| v.uv);
            if let Some(eye) = &mesh.eye {
                // The iris is drawn where the eye looks, not where the model's own map puts it.
                let rest = inverse(&model.bones[eye.bone].to_bone);
                let center = apply(&rest, eye.center);
                let up = turn(&rest, eye.up);
                let ahead = turn(&rest, eye.forward);
                let side = [
                    ahead[1] * up[2] - ahead[2] * up[1],
                    ahead[2] * up[0] - ahead[0] * up[2],
                    ahead[0] * up[1] - ahead[1] * up[0],
                ];
                let from: Vec<Vec3> = v
                    .iter()
                    .map(|v| std::array::from_fn(|i| (v.pos[i] - center[i]) * eye.iris))
                    .collect();
                parts["TEXCOORD_1"] = p.floats(&uv, Some(VERTICES)).into();
                uv = from
                    .iter()
                    .map(|d| {
                        let along = |a: Vec3| d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
                        [0.5 - along(side), 0.5 - along(up)]
                    })
                    .collect();
                parts["_OFF"] = p.floats(&from, Some(VERTICES)).into();
                parts["_FWD"] = p.floats(&vec![ahead; v.len()], Some(VERTICES)).into();
                parts["_UP"] = p.floats(&vec![up; v.len()], Some(VERTICES)).into();
            }
            parts["TEXCOORD_0"] = p.floats(&uv, Some(VERTICES)).into();
            if let Some((rest, blink)) = expressions(mesh, face) {
                parts["_FACE"] = p.floats(&rest, Some(VERTICES)).into();
                parts["_BLINK"] = p.floats(&blink, Some(VERTICES)).into();
            }
            pieces.push(json!({
                "attributes": parts,
                "indices": p.indices(&mesh.indices),
                "material": material,
            }));
        }
        if pieces.is_empty() {
            return;
        }
        let binds: Vec<[f32; 16]> = model
            .bones
            .iter()
            .map(|b| {
                let m = &b.to_bone;
                std::array::from_fn(|i| match (i / 4, i % 4) {
                    (3, 3) => 1.0,
                    (_, 3) => 0.0,
                    (c, r) => m[r][c],
                })
            })
            .collect();
        let binds = self.pack.floats(&binds, None);
        self.pack
            .skins
            .push(json!({ "joints": rig.joints, "inverseBindMatrices": binds }));
        self.pack.meshes.push(json!({ "primitives": pieces }));
        let (mesh, skin) = (self.pack.meshes.len() - 1, self.pack.skins.len() - 1);
        self.child(STANCE, json!({ "name": name, "mesh": mesh, "skin": skin }));
    }

    /// Hangs a held or worn model on a body the way the game does: bones with the
    /// same name move together, the rest follow their own parents.
    fn attach(&mut self, path: &str, skin: usize, body: &Model, nodes: &[usize], held: bool) {
        let models = self.models;
        let Ok((model, meshes, files)) = models.open_plain(path) else {
            self.missing.push(path.to_string());
            return;
        };
        let own = at_rest(files, &model);
        let shared: Vec<Option<usize>> = model.bones.iter().map(|b| body.bone(&b.name)).collect();
        if !held && shared.iter().all(Option::is_none) {
            return;
        }
        let hand = ["weapon_bone", "bip_hand_R"]
            .iter()
            .find_map(|n| body.bone(n));
        let grip = hand.map_or(STANCE, |i| nodes[i]);
        let mut hung: Vec<Option<(usize, Mat)>> = Vec::with_capacity(model.bones.len());
        for (i, bone) in model.bones.iter().enumerate() {
            hung.push(match (shared[i], bone.parent) {
                (Some(to), _) => Some((to, IDENTITY)),
                (None, parent) => parent
                    .map_or_else(|| hand.map(|h| (h, IDENTITY)), |p| hung[p])
                    .map(|(to, at)| (to, times(&at, &matrix(own[i].q, own[i].p)))),
            });
        }
        let mut joints: Vec<usize> = Vec::with_capacity(model.bones.len());
        for (i, bone) in model.bones.iter().enumerate() {
            joints.push(match (shared[i], bone.parent) {
                (Some(to), _) => nodes[to],
                (None, parent) => {
                    let parent = parent.map_or(grip, |p| joints[p]);
                    self.bone(parent, &format!("w_{}", bone.name), own[i])
                }
            });
        }
        self.draw("weapon", &model, &meshes, &Rig { joints, hung }, skin, &[]);
    }

    fn clip(&mut self, clip: &Clip, nodes: &[usize]) {
        let mut samplers = Vec::new();
        let mut targets = Vec::new();
        let times: Vec<[f32; 1]> = clip.times.iter().map(|&t| [t]).collect();
        let times = self.pack.floats(&times, None);
        let ends = [[0.0], [clip.times.last().copied().unwrap_or(0.0)]];
        let ends = self.pack.floats(&ends, None);
        let start = self.pack.floats(&[[0.0]], None);
        let mut track = |node: usize, path: &str, input: usize, output: usize| {
            samplers.push(json!({ "input": input, "output": output }));
            targets.push(json!({
                "sampler": samplers.len() - 1,
                "target": { "node": node, "path": path },
            }));
        };
        // This one also gives the clip its length when nothing moves.
        let lift = self.pack.floats(&[[0.0, 0.0, clip.lift]; 2], None);
        track(STANCE, "translation", ends, lift);
        for (i, &node) in nodes.iter().enumerate() {
            let mut turns: Vec<[f32; 4]> = clip.frames.iter().map(|f| f[i].q).collect();
            for k in 1..turns.len() {
                if quat_dot(turns[k - 1], turns[k]) < 0.0 {
                    turns[k] = turns[k].map(|c| -c);
                }
            }
            let moves: Vec<Vec3> = clip.frames.iter().map(|f| f[i].p).collect();
            // Every bone gets a track, moving or not: a clip may be played on
            // the same body from another pack, which rests differently.
            let still = !differs(&turns, turns[0], 1e-5);
            let (at, turns) = if still {
                (start, &turns[..1])
            } else {
                (times, &turns[..])
            };
            track(node, "rotation", at, self.pack.floats(turns, None));
            let still = !differs(&moves, moves[0], 1e-4);
            let (at, moves) = if still {
                (start, &moves[..1])
            } else {
                (times, &moves[..])
            };
            track(node, "translation", at, self.pack.floats(moves, None));
        }
        self.pack
            .animations
            .push(json!({ "name": clip.name, "samplers": samplers, "channels": targets }));
    }

    fn finish(mut self) -> Vec<u8> {
        self.missing.sort();
        self.missing.dedup();
        self.pack
            .extras
            .insert("missing".into(), self.missing.into());
        if self.models.outdated.get() {
            self.pack.extras.insert("outdated".into(), true.into());
        }
        self.pack.finish(&[SCENE])
    }
}

fn column<T, U>(items: &[T], pick: impl Fn(&T) -> U) -> Vec<U> {
    items.iter().map(pick).collect()
}

fn differs<const N: usize>(values: &[[f32; N]], from: [f32; N], by: f32) -> bool {
    values
        .iter()
        .any(|v| v.iter().zip(&from).any(|(a, b)| (a - b).abs() > by))
}

/// A held model's own bones as its first animation leaves them.
fn at_rest(files: &GameFiles, model: &Model) -> Vec<Joint> {
    let mut pose: Vec<Joint> = model.bones.iter().map(|b| b.at).collect();
    if model.bones.len() > 1 {
        let mut library = Library::new(files, model, &[]);
        if let Some(first) = library.find(|_| true) {
            library.add(&mut pose, first, 0.0, 1.0);
        }
    }
    pose
}

struct Clip {
    name: &'static str,
    times: Vec<f32>,
    frames: Vec<Vec<Joint>>,
    /// Raises the body so its shoes meet the ground, in inches.
    lift: f32,
}

/// Plays `base`, with `over` laid on top for its own length if there is one.
fn play(
    library: &Library,
    bones: &[Bone],
    name: &'static str,
    base: Found,
    over: Option<Found>,
) -> Clip {
    let seconds = |f: Found| {
        let (frames, fps) = library.length(f);
        (frames - 1) as f32 / fps
    };
    let (frames, fps) = library.length(over.unwrap_or(base));
    let length = seconds(over.unwrap_or(base));
    let every = if frames > 60 { 2 } else { 1 };
    let mut times: Vec<f32> = (0..frames).step_by(every).map(|f| f as f32 / fps).collect();
    if times.last().is_some_and(|&t| t < length - 1e-4) {
        times.push(length);
    }
    let period = seconds(base);
    let frames = times
        .iter()
        .map(|&t| {
            let mut pose: Vec<Joint> = bones.iter().map(|b| b.at).collect();
            let cycle = |t: f32| if period > 0.0 { t / period } else { 0.0 };
            match over {
                None => library.add(&mut pose, base, cycle(t), 1.0),
                Some(over) => {
                    library.add(&mut pose, base, cycle(t) % 1.0, 1.0);
                    let (rise, fall) = library.fades(over);
                    let weight = (t / rise.max(0.01))
                        .min((length - t) / fall.max(0.01))
                        .clamp(0.0, 1.0);
                    library.add(&mut pose, over, t / length.max(0.01), weight);
                }
            }
            settle_helpers(bones, &mut pose);
            pose
        })
        .collect();
    Clip {
        name,
        times,
        frames,
        lift: 0.0,
    }
}

/// The ankle bone of a shoe, and its points with the bone each one follows.
struct Shoe {
    ankle: usize,
    points: Vec<(Vec3, usize)>,
}

/// Looks through the body and everything worn on it, as some items are shoes.
fn shoes(body: &Model, parts: &[(&Model, &[Mesh])]) -> Vec<Shoe> {
    let follows: Vec<Vec<Option<usize>>> = parts
        .iter()
        .map(|(model, _)| model.bones.iter().map(|b| body.bone(&b.name)).collect())
        .collect();
    ["L", "R"]
        .iter()
        .filter_map(|side| {
            let ankle = body.bone(&format!("bip_foot_{side}"))?;
            let toe = body.bone(&format!("bip_toe_{side}")).unwrap_or(ankle);
            let mut points = Vec::new();
            for ((model, meshes), follows) in parts.iter().zip(&follows) {
                for v in meshes.iter().flat_map(|m| &m.vertices) {
                    let bone = main_bone(v);
                    let to = follows.get(bone).copied().flatten();
                    if let Some(to) = to.filter(|b| *b == ankle || *b == toe) {
                        points.push((apply(&model.bones[bone].to_bone, v.pos), to));
                    }
                }
            }
            (!points.is_empty()).then_some(Shoe { ankle, points })
        })
        .collect()
}

/// How far to raise a clip so the lower shoe usually rests on the ground.
fn lift(body: &Model, shoes: &[Shoe], clip: &Clip) -> f32 {
    let step = clip.frames.len().div_ceil(24).max(1);
    let mut lows: Vec<f32> = clip
        .frames
        .iter()
        .step_by(step)
        .map(|pose| {
            let world = places(&body.bones, pose);
            shoes
                .iter()
                .flat_map(|s| &s.points)
                .map(|(p, bone)| {
                    let m = &world[*bone][2];
                    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3]
                })
                .fold(f32::MAX, f32::min)
        })
        .collect();
    lows.sort_by(f32::total_cmp);
    match lows.get(lows.len() / 2) {
        Some(low) if low.abs() < 24.0 => -low,
        _ => 0.0,
    }
}

fn main_bone(v: &Vertex) -> usize {
    let heaviest = (0..4).fold(0, |a, b| if v.weights[b] > v.weights[a] { b } else { a });
    usize::from(v.bones[heaviest])
}

const IDENTITY: Mat = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
];

/// The room some poses take, in metres with y up.
fn extent(bones: &[Bone], corners: &[Corner], poses: &[Vec<Joint>], lift: f32) -> Value {
    let (mut low, mut high) = ([f32::MAX; 3], [f32::MIN; 3]);
    for pose in poses.iter().step_by(poses.len() / 12 + 1) {
        let world = places(bones, pose);
        for (bone, at) in corners {
            let p = apply(&world[*bone], *at);
            for (i, c) in [p[1], p[2] + lift, p[0]].into_iter().enumerate() {
                low[i] = low[i].min(c * SCALE);
                high[i] = high[i].max(c * SCALE);
            }
        }
    }
    if low[0] > high[0] {
        return Value::Null;
    }
    json!({ "min": list(&low), "max": list(&high) })
}

/// Adds the skeleton and gives back the node of every bone.
fn skeleton(b: &mut Builder, model: &Model, rest: &[Joint]) -> Vec<usize> {
    let mut nodes: Vec<usize> = Vec::with_capacity(model.bones.len());
    for (bone, at) in model.bones.iter().zip(rest) {
        let parent = bone.parent.map_or(STANCE, |p| nodes[p]);
        nodes.push(b.bone(parent, &node_name(&bone.name), *at));
    }
    nodes
}

fn lengths(clips: &[Clip]) -> Value {
    clips
        .iter()
        .map(|c| (c.name, short(c.times.last().copied().unwrap_or(0.0))))
        .collect::<BTreeMap<_, _>>()
        .into_iter()
        .map(|(name, seconds)| (name.to_string(), json!(seconds)))
        .collect::<serde_json::Map<_, _>>()
        .into()
}

fn stand(library: &mut Library, stance: &str) -> Option<Found> {
    stances(stance)
        .iter()
        .find_map(|s| {
            let activity = format!("ACT_MP_STAND_{s}");
            library.find(|q| q.activity == activity)
        })
        .or_else(|| library.find(|q| q.name.contains("stand")))
        .or_else(|| library.find(|q| q.name.contains("idle")))
}

/// A short cheer to lay over the stance.
fn cheer(library: &mut Library, stance: &str) -> Option<Found> {
    stances(stance).iter().take(3).find_map(|s| {
        let activity = format!("ACT_MP_GESTURE_VC_FISTPUMP_{s}");
        library.find(|q| q.activity == activity)
    })
}

/// A whole character with a weapon. Without a weapon it holds what the class
/// menu shows; `body` stands in for the class's own model.
pub fn character(
    files: &GameFiles,
    class: &str,
    weapon: Option<&Weapon>,
    body: Option<&str>,
) -> Result<Vec<u8>, String> {
    let class = class_of(class)?;
    let own = format!("models/player/{}.mdl", class.stem);
    let path = body.unwrap_or(&own);
    let usual = format!("{ARMS}/{}", class.weapon);
    let item = weapon.map_or_else(Item::default, |w| Item::read(files, w.item));
    // What the hands hold, how, and everything else hung on the body.
    let mut held = Some((usual.clone(), 0));
    let mut stance = class.stance.to_string();
    let mut worn: Vec<(&str, usize)> = Vec::new();
    if let Some(w) = weapon {
        let skin = w.skin as usize;
        if item.is_worn() {
            worn.push((&w.model, skin));
            if class.id == "demoman" {
                held = Some((format!("{ARMS}/c_bottle/c_bottle.mdl"), 0));
                stance = "MELEE".into();
            }
        } else if !item.is_hidden() {
            // Some weapons are only a different pair of hands.
            let model = item.model(class, w);
            let bare = model.is_empty() || item.kind == "tf_weapon_robot_arm";
            held = (!bare).then_some((model, skin));
            stance = item.stance(class, w);
        }
        for extra in &w.extra {
            if *extra != w.model {
                worn.push((extra, skin));
            }
        }
    }

    worn.retain(|(path, _)| !path.is_empty());

    let models = Models::new(files);
    let picks = |model: &Model| {
        let groups = model.groups();
        let mut picks: BTreeMap<String, usize> = item
            .groups
            .iter()
            .filter(|(name, _)| groups.iter().any(|g| g.0 == **name))
            .map(|(name, piece)| (name.clone(), *piece))
            .collect();
        if let Some((name, piece)) = item
            .body_group
            .and_then(|(group, piece)| Some((groups.get(group)?.0.clone(), piece)))
        {
            picks.insert(name, piece);
        }
        picks
    };
    let wants = |name: &str| {
        let name = name.to_lowercase();
        name.starts_with("closelid") || class.face.iter().any(|f| f.0 == name)
    };
    let (model, meshes, files) = models.open(path, &picks, &wants)?;

    let more = [
        own.clone(),
        format!("models/player/{}_animations.mdl", class.stem),
    ];
    let mut library = Library::new(files, &model, &more);
    let standing = stand(&mut library, &stance);
    let mut clips = Vec::new();
    let boots: Vec<(Model, Vec<Mesh>)> = worn
        .iter()
        .filter_map(|(path, _)| {
            let (model, meshes, _) = models.open_plain(path).ok()?;
            Some((model, meshes))
        })
        .collect();
    let mut parts = vec![(&model, &meshes[..])];
    parts.extend(boots.iter().map(|(m, v)| (m, &v[..])));
    let shoes = shoes(&model, &parts);
    if let Some(standing) = standing {
        let menu = (stance == class.stance)
            .then(|| {
                let idle = library.find(|q| q.name == "selectionmenu_idle")?;
                let pick = library.find(|q| {
                    matches!(
                        q.name.as_str(),
                        "selectionmenu_anim01" | "selectionmenu_anim0l"
                    )
                })?;
                Some((idle, pick, None))
            })
            .flatten();
        let (idle, pick, over) = menu.unwrap_or_else(|| {
            let over = cheer(&mut library, &stance);
            (standing, standing, over)
        });
        for (name, base, over) in [
            ("idle", idle, None),
            ("pick", pick, over),
            ("stand", standing, None),
        ] {
            let mut clip = play(&library, &model.bones, name, base, over);
            clip.lift = lift(&model, &shoes, &clip);
            clips.push(clip);
        }
    }

    let rest: Vec<Joint> = clips.first().map_or_else(
        || model.bones.iter().map(|b| b.at).collect(),
        |c| c.frames[0].clone(),
    );
    let raised = clips.first().map_or(0.0, |c| c.lift);
    let mut b = Builder::new(&models);
    b.pack.nodes[STANCE]["translation"] = list(&[0.0, 0.0, raised]);
    let nodes = skeleton(&mut b, &model, &rest);
    b.draw("body", &model, &meshes, &Rig::own(&nodes), 0, class.face);
    let figure = b.corners.len();
    if let Some((path, skin)) = &held {
        b.attach(path, *skin, &model, &nodes, true);
    }
    for (path, skin) in worn {
        b.attach(path, skin, &model, &nodes, false);
    }
    for clip in &clips {
        b.clip(clip, &nodes);
    }

    let name_of = |b: &Builder, i: usize| b.pack.nodes[nodes[i]]["name"].clone();
    let head = model
        .bone("bip_head")
        .or_else(|| {
            let named = |b: &Bone| b.name.to_lowercase().contains("head");
            model.bones.iter().position(named)
        })
        .unwrap_or(0);
    let mut feet = Vec::new();
    for shoe in &shoes {
        let rest = inverse(&model.bones[shoe.ankle].to_bone);
        let low = shoe.points.iter().fold(f32::MAX, |low, (p, bone)| {
            low.min(apply(&inverse(&model.bones[*bone].to_bone), *p)[2])
        });
        feet.push(json!({
            "node": name_of(&b, shoe.ankle),
            "sole": short(((rest[2][3] - low) * SCALE).max(0.0)),
        }));
    }
    let mut glows = Vec::new();
    let is_robot = model.path.to_lowercase().starts_with("models/bots/");
    for spot in &model.attachments {
        let glow = is_robot && matches!(spot.name.as_str(), "eye_1" | "eye_2");
        if glow || spot.name == "eyes" {
            let node = json!({ "name": spot.name, "translation": list(&spot.at) });
            b.child(nodes[spot.bone], node);
            if glow {
                let color = [1.0, 0.451, 0.063];
                glows.push(json!({ "node": spot.name, "color": color, "size": 0.107 }));
            }
        }
    }
    let boxes: serde_json::Map<String, Value> = clips
        .iter()
        .map(|c| {
            let room = extent(&model.bones, &b.corners, &c.frames, c.lift);
            (c.name.to_string(), room)
        })
        .collect();
    let extras = json!({
        "class": class.id,
        "head": name_of(&b, head),
        "feet": feet,
        "glows": glows,
        "box": extent(&model.bones, &b.corners[..figure], std::slice::from_ref(&rest), raised),
        "boxes": boxes,
        "clips": lengths(&clips),
    });
    if let Value::Object(extras) = extras {
        b.pack.extras.extend(extras);
    }
    Ok(b.finish())
}

/// The first-person sequence for one activity, tried the way the game picks it:
/// the item's own replacement, the stance's version, then anything close.
fn hands_sequence(
    library: &mut Library,
    item: &Item,
    stance: &str,
    whole: bool,
    activities: &[&str],
    names: &[&str],
) -> Option<Found> {
    let mut find = |activity: &str| library.find(|q| q.activity == activity);
    for activity in activities {
        if let Some(found) = item
            .swaps
            .get(&format!("ACT_VM_{activity}"))
            .and_then(|to| find(to))
        {
            return Some(found);
        }
    }
    for stance in stances(stance) {
        for activity in activities {
            let mut wanted = format!("ACT_{stance}_VM_{activity}");
            if let Some(to) = item.swaps.get(&wanted) {
                wanted.clone_from(to);
            }
            // Items without a stance of their own, such as the sapper.
            let plain = format!("ACT_VM_{activity}");
            if let Some(found) = find(&wanted).or_else(|| {
                (whole || stance == "BUILDING")
                    .then(|| find(&plain))
                    .flatten()
            }) {
                return Some(found);
            }
        }
    }
    names
        .iter()
        .find_map(|n| library.find(|q| q.name.contains(n)))
}

/// The class's first-person hands holding a weapon.
pub fn hands(files: &GameFiles, class: &str, weapon: &Weapon) -> Result<Vec<u8>, String> {
    let class = class_of(class)?;
    let item = Item::read(files, weapon.item);
    let skin = weapon.skin as usize;
    let mut path = format!("{ARMS}/c_{}_arms.mdl", class.stem);
    let mut held = Some((item.model(class, weapon), skin));
    let mut stance = item.stance(class, weapon);
    let kit = "models/weapons/v_models/v_pda_spy.mdl";
    if weapon.model.to_lowercase().contains("/v_models/") {
        // Older first-person models bring their own arms.
        (path, held) = (weapon.model.clone(), None);
    } else if item.kind == "tf_weapon_pda_spy" && files.exists(kit) {
        (path, held) = (kit.into(), None);
    } else if item.kind == "tf_weapon_robot_arm" {
        (path, held) = (format!("{ARMS}/c_engineer_gunslinger.mdl"), None);
    } else if item.is_worn() {
        let own = if class.id == "demoman" {
            stance = "MELEE".into();
            "c_bottle/c_bottle.mdl"
        } else {
            stance = class.stance.into();
            class.weapon
        };
        held = Some((format!("{ARMS}/{own}"), 0));
    }
    let models = Models::new(files);
    let picks = |model: &Model| {
        let pick = item
            .hands_group
            .and_then(|(group, piece)| Some((model.groups().get(group)?.0.clone(), piece)));
        BTreeMap::from_iter(pick)
    };
    let (model, meshes, files) = models.open(&path, &picks, &|_| false)?;
    // A model with arms of its own is animated by itself, not by the class.
    let whole = path.to_lowercase().contains("/v_models/");
    let more = [format!("{ARMS}/c_{}_animations.mdl", class.stem)];
    let mut library = Library::new(files, &model, if whole { &[] } else { &more });
    let swings = stance.starts_with("MELEE") || weapon.slot == "melee";
    let fire: &[&str] = if swings {
        &[
            "HITCENTER",
            "SWINGHARD",
            "HITRIGHT",
            "HITLEFT",
            "PRIMARYATTACK",
        ]
    } else {
        &["PRIMARYATTACK", "FIRE", "HITCENTER"]
    };
    let mut clips = Vec::new();
    for (name, activities, names) in [
        ("idle", &["IDLE"][..], &["idle", "ref"][..]),
        ("draw", &["DRAW"][..], &["draw"][..]),
        ("fire", fire, &[][..]),
    ] {
        let found = hands_sequence(&mut library, &item, &stance, whole, activities, names);
        if let Some(found) =
            found.or_else(|| (name == "idle").then(|| library.find(|_| true)).flatten())
        {
            clips.push(play(&library, &model.bones, name, found, None));
        }
    }
    let rest: Vec<Joint> = clips.first().map_or_else(
        || model.bones.iter().map(|b| b.at).collect(),
        |c| c.frames[0].clone(),
    );
    let mut b = Builder::new(&models);
    let nodes = skeleton(&mut b, &model, &rest);
    b.draw("body", &model, &meshes, &Rig::own(&nodes), 0, &[]);
    if let Some((path, skin)) = held.filter(|h| !h.0.is_empty()) {
        b.attach(&path, skin, &model, &nodes, true);
    }
    if let Some(path) = &item.beside {
        b.attach(path, 0, &model, &nodes, false);
    }
    for clip in &clips {
        b.clip(clip, &nodes);
    }
    let [ahead, right, up] = item.minimized.unwrap_or(MINIMIZED);
    let extras = json!({
        "class": class.id,
        "minimized": list(&[right * SCALE, up * SCALE, ahead * SCALE]),
        "clips": lengths(&clips),
    });
    if let Value::Object(extras) = extras {
        b.pack.extras.extend(extras);
    }
    Ok(b.finish())
}

/// A building, pickup or projectile, in its idle pose or a named sequence.
pub fn prop(
    files: &GameFiles,
    model: &str,
    skin: u32,
    sequence: Option<&str>,
) -> Result<Vec<u8>, String> {
    let models = Models::new(files);
    let (model, meshes, files) = models.open_plain(model)?;
    let mut library = Library::new(files, &model, &[]);
    let wanted = sequence.map(str::to_lowercase);
    let idle = wanted
        .and_then(|name| library.find(|q| q.name == name))
        .or_else(|| library.find(|q| q.name.starts_with("idle")))
        .or_else(|| library.find(|q| q.name.starts_with("ref")));
    let clip = match idle {
        Some(found) => Some(play(&library, &model.bones, "idle", found, None)),
        // Some buildings only have the animation that puts them up; show its end.
        None => library.find(|_| true).map(|found| {
            let mut clip = play(&library, &model.bones, "idle", found, None);
            clip.frames.drain(..clip.frames.len() - 1);
            clip.times = vec![0.0];
            clip
        }),
    };
    let rest: Vec<Joint> = clip.as_ref().map_or_else(
        || model.bones.iter().map(|b| b.at).collect(),
        |c| c.frames[0].clone(),
    );
    let mut b = Builder::new(&models);
    b.half_size = true;
    let nodes = skeleton(&mut b, &model, &rest);
    b.draw(
        "body",
        &model,
        &meshes,
        &Rig::own(&nodes),
        skin as usize,
        &[],
    );
    if let Some(clip) = &clip {
        b.clip(clip, &nodes);
    }
    let room = extent(&model.bones, &b.corners, std::slice::from_ref(&rest), 0.0);
    b.pack.extras.insert("box".into(), room);
    Ok(b.finish())
}

#[cfg(test)]
mod tests {
    use super::super::studio::sample;
    use super::*;

    const ITEMS: &str = "\"items_game\"\n{\n\t\"prefabs\"\n\t{\n\t\t\"sword\"\n\t\t{\n\
        \t\t\t\"item_class\"\t\"tf_weapon_sword\"\n\t\t\t\"anim_slot\"\t\"item1\"\n\
        \t\t\t\"static_attrs\"\n\t\t\t{\n\t\t\t\t\"min_viewmodel_offset\"\t\"10 2 -5\"\n\t\t\t}\n\
        \t\t}\n\t}\n\t\"items\"\n\t{\n\t\t\"5\"\n\t\t{\n\t\t\t\"prefab\"\t\"sword\"\n\t\t}\n\
        \t\t\"6\"\n\t\t{\n\t\t\t\"prefab\"\t\"sword\"\n\t\t\t\"anim_slot\"\t\"\"\n\
        \t\t\t\"model_player_per_class\"\n\t\t\t{\n\t\t\t\t\"scout\"\t\"models/w.mdl\"\n\t\t\t}\n\
        \t\t}\n\t}\n}\n";

    fn game() -> GameFiles {
        let mut list = sample::model("models/player/scout", 1, "ACT_MP_STAND_MELEE");
        list.extend(sample::model("models/w", 2, "ACT_VM_IDLE"));
        let arms = "models/weapons/c_models/c_scout_arms";
        list.extend(sample::model(arms, 3, "ACT_MELEE_VM_IDLE"));
        list.insert("scripts/items/items_game.txt".into(), ITEMS.into());
        let mut files = GameFiles::default();
        files.put_memory_first(list);
        files
    }

    fn weapon(item: u32, model: &str) -> Weapon {
        Weapon {
            item,
            name: String::new(),
            slot: "melee".into(),
            hold: Hold::Melee,
            model: model.into(),
            extra: Vec::new(),
            skin: 0,
            stock: false,
        }
    }

    fn header(pack: &[u8]) -> Value {
        let size = u32::from_le_bytes(pack[12..16].try_into().unwrap()) as usize;
        serde_json::from_slice(&pack[20..20 + size]).unwrap()
    }

    #[test]
    fn a_character_stands_on_the_ground_and_holds_its_weapon() {
        let files = game();
        let pack = character(&files, "scout", Some(&weapon(6, "")), None).unwrap();
        let g = header(&pack);
        let nodes = g["nodes"].as_array().unwrap();
        for name in ["body", "weapon", "bip_foot_L", "weapon_bone"] {
            assert!(nodes.iter().any(|n| n["name"] == name), "{name}");
        }
        // The lowest corner hangs three inches below the feet.
        assert_eq!(nodes[STANCE]["translation"], json!([0.0, 0.0, 3.0]));
        let extras = &g["scenes"][0]["extras"];
        assert_eq!(extras["feet"][0]["sole"], json!(0.0762));
        assert_eq!(extras["box"]["min"][1], json!(0.0));
        assert_eq!(extras["boxes"]["idle"]["max"][1], json!(0.3302));
        assert_eq!(extras["outdated"], Value::Null);
    }

    #[test]
    fn an_outdated_body_gives_way_to_the_games_own() {
        let folder = tempfile::tempdir().unwrap();
        let models = folder.path().join("models/player");
        std::fs::create_dir_all(&models).unwrap();
        std::fs::write(models.join("scout.mdl"), sample::mdl(9, "A")).unwrap();
        let mut files = game();
        files.put_first(folder.path());
        let g = header(&character(&files, "scout", None, None).unwrap());
        assert_eq!(g["scenes"][0]["extras"]["outdated"], json!(true));
    }

    #[test]
    fn damaged_models_give_way_to_the_games_own() {
        let mut boneless = sample::mdl(1, "A");
        boneless[156..160].fill(0);
        let folder = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(folder.path().join("models/player")).unwrap();
        for name in ["models/player/scout.mdl", "models/w.mdl", "models/new.mdl"] {
            std::fs::write(folder.path().join(name), &boneless).unwrap();
        }
        let stock = game();
        let mut files = game();
        files.put_first(folder.path());
        let of = |files: &GameFiles, model: &str| {
            let g = header(&character(files, "scout", Some(&weapon(5, model)), None).unwrap());
            (g["nodes"].clone(), g["scenes"][0]["extras"].clone())
        };
        let (nodes, extras) = of(&files, "models/w.mdl");
        assert_eq!(nodes, of(&stock, "models/w.mdl").0);
        assert_eq!(extras["outdated"], json!(true));
        // Nothing stands in for a model the game does not have.
        let (_, extras) = of(&files, "models/new.mdl");
        assert!(extras["missing"].to_string().contains("models/new.mdl"));
        assert!(prop(&files, "models/new.mdl", 0, None).is_err());
    }

    #[test]
    fn hands_and_props() {
        let files = game();
        let g = header(&hands(&files, "scout", &weapon(5, "models/w.mdl")).unwrap());
        let extras = &g["scenes"][0]["extras"];
        assert_eq!(extras["minimized"], json!([0.0508, -0.127, 0.254]));
        assert!(extras["clips"]["idle"].is_number());
        assert!(extras["clips"]["fire"].is_null());
        assert!(prop(&files, "models/w.mdl", 0, None).is_ok());
        assert!(prop(&files, "models/none.mdl", 0, None).is_err());
        assert!(character(&files, "nobody", None, None).is_err());
    }

    #[test]
    fn stances_come_from_the_item_then_the_loadout() {
        let files = game();
        let scout = class_of("scout").unwrap();
        let of = |n| Item::read(&files, n).stance(scout, &weapon(n, ""));
        assert_eq!(of(5), "ITEM1");
        // An empty one undoes the template's.
        assert_eq!(of(6), "MELEE");
        assert_eq!(of(99), "MELEE");
    }

    #[test]
    fn a_reflected_picture_gives_its_average_colour() {
        let mut gold = b"VTF\0".to_vec();
        gold.resize(32, 0);
        for c in [0.5f32, 0.25, 0.0] {
            gold.extend(c.to_le_bytes());
        }
        assert_eq!(average(&gold), Some([0.5, 0.25, 0.0]));
        assert_eq!(average(&gold[..43]), None);
        gold[32..36].copy_from_slice(&f32::NAN.to_le_bytes());
        assert_eq!(average(&gold), None);
    }

    #[test]
    fn tints_come_from_constants_and_sines_only() {
        let light = "UnlitGeneric { $tint \"{255 0 255}\" $color2 \"[.5 .5 .5]\" Proxies {
            Sine { resultVar $wave sinemin 0.5 sinemax 1 }
            Multiply { srcVar1 $tint srcVar2 $wave resultVar $color2 } } }";
        let paint = "VertexLitGeneric { $tint 1 $paint 0 Proxies {
            ItemTintColor { resultVar $paint }
            Multiply { srcVar1 $tint srcVar2 $paint resultVar $color2 } } }";
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([
            ("materials/light.vmt".into(), light.into()),
            ("materials/paint.vmt".into(), paint.into()),
            (
                "materials/patch.vmt".into(),
                b"patch { include materials/light.vmt }".to_vec(),
            ),
            (
                "materials/loop.vmt".into(),
                b"patch { include materials/loop.vmt }".to_vec(),
            ),
            (
                "materials/eye.vmt".into(),
                b"EyeRefract { $iris eye }".to_vec(),
            ),
            ("materials/lens.vmt".into(), b"Refract { }".to_vec()),
        ]));
        let tint = |name: &str| {
            let m = material::read(&files, name).unwrap_or_default();
            resting(&files, name, &m).get("$color2").copied()
        };
        assert_eq!(tint("light"), Some([0.75, 0.0, 0.75]));
        assert_eq!(tint("patch"), Some([0.75, 0.0, 0.75]));
        assert_eq!(tint("paint"), None);
        assert_eq!(tint("loop"), None);

        let models = Models::new(&files);
        let mut b = Builder::new(&models);
        let mut alpha = |name: &str| {
            let id = b.material(name);
            b.pack.materials[id]["extras"]["alpha"].clone()
        };
        assert_eq!(alpha("eye"), json!(1.0));
        assert_eq!(alpha("lens"), json!(0.25));
    }

    #[test]
    fn half_size_leaves_small_pictures_alone() {
        let mut vtf = b"VTF\0".to_vec();
        for part in [7u32, 2, 80] {
            vtf.extend(part.to_le_bytes());
        }
        vtf.resize(80, 0);
        vtf[16..18].copy_from_slice(&512u16.to_le_bytes());
        vtf[18..20].copy_from_slice(&512u16.to_le_bytes());
        vtf[24] = 1;
        // Four colours and alpha to a pixel, one level, no thumbnail.
        vtf[56] = 1;
        vtf[57..61].copy_from_slice(&(-1i32).to_le_bytes());
        vtf[63] = 1;
        vtf.resize(80 + 512 * 512 * 4, 200);
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([("materials/a.vtf".into(), vtf)]));
        let models = Models::new(&files);
        let side = |half_size: bool, most: u32| {
            let mut b = Builder::new(&models);
            b.half_size = half_size;
            b.texture(Some("materials/a.vtf".into()), most).unwrap();
            let g = header(&b.finish());
            g["scenes"][0]["extras"]["textures"][0]["width"].clone()
        };
        assert_eq!(side(false, 512), json!(512));
        assert_eq!(side(true, 512), json!(256));
        assert_eq!(side(true, 256), side(false, 256));
    }

    #[test]
    fn plain_textures_shrink_and_gain_levels() {
        let t = lighter(
            Texture {
                width: 8,
                height: 4,
                format: Format::Rgba8,
                mips: vec![[0, 100, 200, 255].repeat(32)],
                clamp: [false; 2],
                alpha: false,
            },
            4,
        );
        assert_eq!((t.width, t.height, t.mips.len()), (4, 2, 3));
        assert_eq!(t.mips[2], [0, 100, 200, 255]);
    }
}
