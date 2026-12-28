//! A hero with skeleton, textures and two movements: `idle`, at ease, and `aim`,
//! ready to shoot.
//!
//! The pack is laid out like the figures of `crate::scene::cast`: metres, y up,
//! facing +z, a node `scene` holding `stance`, which holds the bones and the
//! node `body`. Extras of the scene:
//! - `hero`: the hero's id. `height`: from the ground to about the top of the bare
//!   head, in metres; that of the rider when there is one.
//! - `width`: of the body, without thin parts that stick out, in metres.
//! - `head`: name of the head's node.
//! - `feet`: `[{ node, sole }]`, `sole` being how far the node is above the sole.
//! - `box`: `{ min, max }` of the first moment of `idle`, `boxes`: of each clip.
//! - `clips`: length of each clip in seconds.
//! - `missing`: files that could not be read. `outdated`: true when a mod's own
//!   model could not be read and the game's is drawn instead.
//!
//! Extras of a material. A picture is a number in the pack's list of textures.
//! Where the game stores a single color instead, the same name with `Value` at
//! its end holds it, from 0 to 1. What the material does not have is left out.
//! - `map`: color (sRGB). Its alpha is the metalness on solid materials, and the
//!   opacity when there is `alphatest` or `translucent`. `mapValue`: four numbers.
//! - `normal`: red and green hold the normal, blue the roughness. The normal is a
//!   half octahedron: `x = r + g - 256/255`, `y = r - g`, `z = 1 - |x| - |y|`.
//!   Without the picture, `roughness` is a number.
//! - `metal`: metalness in red, only with `alphatest` or `translucent`.
//! - `ao`: ambient occlusion in red.
//! - `rim`: red says where `tint` applies, green where the rim light shows.
//! - `through`: color of light that shines through or wraps around (sRGB).
//! - `glow`: red says where the surface shines, in the color `glowTint` (sRGB)
//!   times `glowScale`. `glowAlbedo` mixes the surface's own color into it.
//! - `lineTint`: color (sRGB) of the outline; left out when it is not a plain
//!   color. `line`: red scales its width. `noLine`: there is no outline.
//! - `tint`: color (sRGB) laid over `map`. `adjust`: `[contrast, saturation,
//!   brightness]` of it.
//! - `vertexColor`: how much `COLOR_0` counts.
//! - `alphatest`: least opacity still drawn. `translucent`, `additive`, `unlit`,
//!   true when they apply. `opacity`: scales a translucent one.
//! - `glass`: red says how much of the surface is glass. It is drawn like a solid
//!   one, except that its diffuse light is multiplied by one minus this, and what
//!   lies behind it is added, times this and the color of `map` (linear) to the
//!   power `1 / max(0.01, dot(normal, eye))`. Glass does not show through glass.
//! - `fade`: power of how squarely the surface faces the eye, multiplied into the
//!   opacity. Below zero the silhouette fades instead of the middle.
//! - `scroll`, `glowScroll`: how far `map` and `glow` move in one second.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use super::clip::{over, Clip};
use super::cloth::Cloth;
use super::files::compiled;
use super::heroes::Hero;
use super::material::Materials;
use super::movements::{self, data};
use super::skeleton::{conjugate, normalized, product, rotate, Fit, Helpers, Place, Skeleton};
use crate::deadlock::hideout::kv::{arr, text};
use crate::deadlock::hideout::model::{read_meshes, Mesh, Primitive};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};
use crate::scene::files::GameFiles;
use crate::scene::pack::{Pack, VERTICES};
use crate::scene::studio::{dot3, Vec3};

/// The game counts in inches.
const SCALE: f32 = 0.0254;
const MAX_VERTICES: usize = 2_000_000;
const MAX_MATERIALS: usize = 256;
/// Frames times bones of one movement.
const MAX_PLACES: usize = 400_000;
/// Farther than this from the ground, a hero is meant to float or to sit.
const MAX_LIFT: f32 = 4.0;

/// A clip shorter than this only holds a pose.
const SHORT: f32 = 0.9;
/// Farther than this many times its height from the hips, nothing belongs to a hero any more.
const FAR_AWAY: f32 = 1.0;
/// The top of a head compared with the bone it turns on.
const CROWN: f32 = 1.12;
/// How much higher than the first head that of a rider is, at least.
const RIDER: f32 = 1.3;

const SCENE: usize = 0;
const STANCE: usize = 1;

pub fn build(files: &GameFiles, hero: &Hero) -> Result<Vec<u8>, String> {
    let game = files.without_packs();
    draw(files, &game, hero, false).or_else(|error| {
        // A mod made for another build of the game breaks there too, but the hero stays.
        draw(&game, &game, hero, true).map_err(|_| error)
    })
}

struct Model {
    data: Kv3Node,
    skeleton: Skeleton,
    meshes: Vec<Mesh>,
    cloth: Option<Cloth>,
}

impl Model {
    fn open(files: &GameFiles, path: &str) -> Result<Self, String> {
        let raw = files
            .read(&compiled(path))
            .ok_or("The hero's model is missing.")?;
        let res = Source2Resource::parse(&raw).map_err(|_| "The hero's model is damaged.")?;
        let block = res.block(b"DATA").ok_or("The hero's model is empty.")?;
        let data = decode_kv3(block)
            .map_err(|_| "The hero's model could not be read.")?
            .root;
        let skeleton = Skeleton::of_model(&data)?;
        let meshes = read_meshes(&res, &data)?;
        let cloth = Cloth::of_model(&res, &skeleton);
        let mut model = Self {
            cloth,
            data,
            skeleton,
            meshes,
        };
        model.number_by_skeleton()?;
        Ok(model)
    }

    /// Meshes count their own bones. This makes them count the model's.
    fn number_by_skeleton(&mut self) -> Result<(), String> {
        let array = |key: &str| self.data.get(key).map(arr).unwrap_or_default();
        let (table, starts) = (array("m_remappingTable"), array("m_remappingTableStarts"));
        let whole = |node: &Kv3Node| node.as_f64().filter(|v| *v >= 0.0).map(|v| v as usize);
        let bones = self.skeleton.bones.len();
        for mesh in &mut self.meshes {
            let start = starts.get(mesh.index).and_then(whole);
            for part in &mut mesh.primitives {
                for (joints, weights) in part.joints.iter_mut().zip(&part.weights) {
                    for (joint, &weight) in joints.iter_mut().zip(weights) {
                        if weight == 0.0 {
                            *joint = 0;
                            continue;
                        }
                        let own = usize::from(*joint);
                        let to = match start {
                            Some(start) => table.get(start.saturating_add(own)).and_then(whole),
                            None => Some(own),
                        };
                        let to = to.filter(|&to| to < bones);
                        *joint = to.ok_or("A mesh follows a bone that is not there.")? as u16;
                    }
                }
            }
        }
        Ok(())
    }

    /// The materials of a skin, as what stands in for what.
    fn skin(&self, number: u32) -> HashMap<String, String> {
        let list = |group: &Kv3Node| -> Vec<String> {
            let all = group.get("m_materials").map(arr).unwrap_or_default();
            let path = |n: &Kv3Node| n.as_str().unwrap_or("").trim_end_matches("_c").to_string();
            all.iter().map(path).collect()
        };
        let groups = self.data.get("m_materialGroups").map(arr);
        let groups = groups.unwrap_or_default();
        match (groups.first(), groups.get(number as usize)) {
            (Some(usual), Some(wanted)) if number > 0 => {
                list(usual).into_iter().zip(list(wanted)).collect()
            }
            _ => HashMap::new(),
        }
    }
}

struct Movement {
    name: &'static str,
    times: Vec<f32>,
    poses: Vec<Vec<Place>>,
    /// Raises the hero so the feet meet the ground, in inches.
    lift: f32,
}

/// Clips and their skeletons, each read once.
struct Library<'a> {
    files: &'a GameFiles,
    model: &'a Skeleton,
    helpers: Helpers,
    skeletons: HashMap<String, Option<(Skeleton, Fit)>>,
}

impl Library<'_> {
    fn clip(&mut self, path: &str) -> Option<Clip> {
        let clip = Clip::read(&data(self.files, path)?).ok()?;
        if !self.skeletons.contains_key(&clip.skeleton) {
            let own = data(self.files, &clip.skeleton)
                .and_then(|d| Skeleton::of_clips(&d).ok())
                .map(|s| {
                    let fit = Fit::new(&s, self.model);
                    (s, fit)
                });
            self.skeletons.insert(clip.skeleton.clone(), own);
        }
        let (skeleton, fit) = self.skeletons[&clip.skeleton].as_ref()?;
        let whole = clip.frame(0).len() == skeleton.bones.len() && fit.shared() > 0;
        whole.then_some(clip)
    }

    /// Plays `path`, with the middle of `change` laid on top.
    fn play(&mut self, name: &'static str, path: &str, change: Option<&str>) -> Option<Movement> {
        let clip = self.clip(path).filter(|c| !c.additive)?;
        let change = change
            .and_then(|path| self.clip(path))
            .filter(|c| c.additive && c.skeleton == clip.skeleton)
            .map(|c| c.frame(c.frames / 2));
        let (skeleton, fit) = self.skeletons[&clip.skeleton].as_ref()?;
        let last = clip.frames - 1;
        // Long clips keep every other frame, which nobody can tell.
        let most = (MAX_PLACES / self.model.bones.len()).max(1);
        let step = (last / most + 1).max(if last > 120 { 2 } else { 1 });
        let mut frames: Vec<usize> = (0..last).step_by(step).collect();
        frames.push(last);
        let poses = frames.iter().map(|&frame| {
            let mut pose = clip.frame(frame);
            if let Some(change) = &change {
                pose = over(&pose, change);
            }
            let mut pose = fit.pose(skeleton, self.model, &pose);
            self.helpers.settle(&mut pose);
            pose
        });
        let time = |&frame: &usize| frame as f32 / last.max(1) as f32 * clip.seconds;
        Some(Movement {
            name,
            times: frames.iter().map(time).collect(),
            poses: poses.collect(),
            lift: 0.0,
        })
    }
}

impl Movement {
    fn seconds(&self) -> f32 {
        self.times.last().copied().unwrap_or(0.0)
    }
}

/// What tells how a hero stands.
struct Body<'a> {
    skeleton: &'a Skeleton,
    head: usize,
    hips: usize,
    shoes: &'a [Shoe],
}

impl Body<'_> {
    /// Whether a clip has the hero upright on both feet, compared with one that does.
    fn stands_as(&self, clip: &Movement, idle: &Movement) -> bool {
        let look = |pose: &[Place]| {
            let stand = self.skeleton.stand(pose);
            let soles: Vec<f32> = self.shoes.iter().map(|s| s.low(&stand)).collect();
            (stand[self.hips].at[2], stand[self.head].at[2], soles)
        };
        let (hips, head, soles) = look(&clip.poses[0]);
        let (own_hips, own_head, own) = look(&idle.poses[0]);
        let near = own_head.abs() * 0.1;
        let low = |soles: &[f32]| soles.iter().copied().fold(f32::MAX, f32::min);
        let level = soles.iter().all(|s| s - low(&soles) < near);
        level
            && (soles.is_empty() || (low(&soles) - low(&own)).abs() < near)
            && hips > own_hips * 0.8
            && head > own_head * 0.8
    }

    /// Turns a movement so the hero looks ahead, and stands it in the middle.
    fn face_front(&self, clip: &mut Movement) {
        let rest = self.skeleton.stand(&self.skeleton.rest());
        let stand = self.skeleton.stand(&clip.poses[0]);
        let mut ahead = [0.0f32; 2];
        let chest = self.skeleton.bones[self.head].parent.unwrap_or(self.head);
        // The face counts as much as the body, for those who look over a shoulder.
        for (bone, much) in [(self.head, 2.0), (chest, 1.0), (self.hips, 1.0)] {
            let turned = product(stand[bone].turn, conjugate(rest[bone].turn));
            let way = rotate(turned, [1.0, 0.0, 0.0]);
            ahead[0] += way[0] * much;
            ahead[1] += way[1] * much;
        }
        let angle = if ahead[0].hypot(ahead[1]) > 0.5 {
            -ahead[1].atan2(ahead[0])
        } else {
            0.0
        };
        let turn = [0.0, 0.0, (angle / 2.0).sin(), (angle / 2.0).cos()];
        let middle = rotate(turn, stand[self.hips].at);
        let turned = Place {
            turn,
            at: [-middle[0], -middle[1], 0.0],
            size: 1.0,
        };
        for pose in &mut clip.poses {
            for (bone, place) in self.skeleton.bones.iter().zip(pose) {
                if bone.parent.is_none() {
                    *place = turned.then(place);
                }
            }
        }
    }
}

/// Clips throw what should not be seen far away. Makes that vanish instead.
fn put_away(skeleton: &Skeleton, hips: usize, head: usize, clip: &mut Movement) {
    let tall = skeleton.stand(&skeleton.rest())[head].at[2].abs();
    let far = |pose: &Vec<Place>| -> Vec<bool> {
        let stand = skeleton.stand(pose);
        let from = |p: &Place| {
            let d: Vec3 = std::array::from_fn(|i| p.at[i] - stand[hips].at[i]);
            dot3(d, d).sqrt() > FAR_AWAY * tall
        };
        stand.iter().map(from).collect()
    };
    let mut gone = vec![true; skeleton.bones.len()];
    for pose in &clip.poses {
        for (gone, far) in gone.iter_mut().zip(far(pose)) {
            *gone &= far;
        }
    }
    for (bone, _) in gone.iter().enumerate().filter(|(_, gone)| **gone) {
        let own = skeleton.bones[bone].parent;
        if own.is_none_or(|parent| !gone[parent]) {
            for pose in &mut clip.poses {
                pose[bone] = Place {
                    size: 1e-3,
                    at: [0.0; 3],
                    ..pose[bone]
                };
            }
        }
    }
}

/// Menus hold some poses still. This gives one the breath of a movement.
fn breathing(body: &Body, still: &Movement, mut moving: Movement) -> Movement {
    let (held, chest) = (&still.poses[0], chest(body.skeleton));
    let first = moving.poses[0].clone();
    for pose in &mut moving.poses {
        for (i, bone) in pose.iter_mut().enumerate() {
            let turned = product(conjugate(first[i].turn), bone.turn);
            *bone = held[i];
            if chest[i] {
                bone.turn = normalized(product(held[i].turn, turned));
            }
        }
    }
    moving
}

/// Bones between the hips and the head, which breathing moves.
fn chest(skeleton: &Skeleton) -> Vec<bool> {
    let above = |bone: usize| {
        let mut own = vec![false; skeleton.bones.len()];
        let mut next = Some(bone);
        while let Some(bone) = next {
            own[bone] = true;
            next = skeleton.bones[bone].parent;
        }
        own
    };
    let mut chest = above(head(skeleton));
    for foot in feet(skeleton) {
        for (own, under) in chest.iter_mut().zip(above(foot)) {
            *own &= !under;
        }
    }
    chest
}

/// Points of the drawn hero, each with the bone it follows most and where it
/// lies from there.
type Corner = (usize, Vec3);

fn draw(
    files: &GameFiles,
    game: &GameFiles,
    hero: &Hero,
    outdated: bool,
) -> Result<Vec<u8>, String> {
    let model = Model::open(files, &hero.model)?;
    let bones = &model.skeleton;
    let settings = model.data.get("m_modelInfo");
    let settings = settings.map_or("", |info| text(info, "m_keyValueText"));
    let mut library = Library {
        files,
        model: bones,
        helpers: Helpers::new(settings, bones),
        skeletons: HashMap::new(),
    };
    let mut found = movements::find(files, &model.data);
    if found.idle.is_none() {
        // Older models do not say how they move.
        if let Some(data) = data(game, &hero.model) {
            found = movements::find(files, &data);
        }
    }
    let mut pack = Pack::new();
    let k = SCALE;
    // The game has z up and x forward.
    pack.nodes.push(json!({
        "name": "scene",
        "matrix": [0, 0, k, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 0, 1],
        "children": [STANCE],
    }));
    pack.nodes.push(json!({ "name": "stance" }));

    let mut materials = Materials::new(files);
    let skin = model.skin(hero.skin);
    let rest = bones.stand(&bones.rest());
    let away: Vec<Place> = rest.iter().map(Place::back).collect();
    let mut parts: Vec<(usize, Primitive)> = Vec::new();
    let mut corners: Vec<Corner> = Vec::new();
    let drawn = model.meshes.iter().flat_map(|m| &m.primitives);
    let drawn: Vec<(&String, &Primitive)> = drawn
        .filter(|part| !part.indices.is_empty() && is_sound(part))
        .map(|part| (skin.get(&part.material).unwrap_or(&part.material), part))
        .collect();
    let count: usize = drawn.iter().map(|(_, p)| p.positions.len()).sum();
    if count == 0 || count > MAX_VERTICES {
        return Err("The hero's model has no shape or too much of it.".into());
    }
    let mut stretched: HashMap<&String, Vec<[f32; 2]>> = HashMap::new();
    for &(name, part) in &drawn {
        stretch(part, stretched.entry(name).or_default());
    }
    if stretched.len() > MAX_MATERIALS {
        return Err("The hero's model has too many materials.".into());
    }
    let often: HashMap<&String, f32> = stretched
        .into_iter()
        .map(|(name, pieces)| (name, repeats(pieces)))
        .collect();
    for &(name, part) in &drawn {
        let material = materials.add(&mut pack, name, often[name]);
        let e = &pack.materials[material]["extras"];
        // Glows are not part of a hero's size.
        if e["additive"] != true && e["translucent"] != true {
            for v in (0..part.positions.len()).step_by(part.positions.len() / 400 + 1) {
                let bone = main_bone(part, v);
                corners.push((bone, away[bone].point(part.positions[v])));
            }
        }
        match parts
            .iter_mut()
            .find(|(m, p)| *m == material && alike(p, part))
        {
            Some((_, whole)) => join(whole, part),
            None => parts.push((material, part.clone())),
        }
    }
    // Bones nothing hangs on would only make the pack larger.
    let feet = feet(bones);
    let head = head(bones);
    let mut used = vec![false; bones.bones.len()];
    used[head] = true;
    for &foot in &feet {
        used[foot] = true;
    }
    for (_, part) in &parts {
        for (joints, weights) in part.joints.iter().zip(&part.weights) {
            for (&joint, &weight) in joints.iter().zip(weights) {
                used[usize::from(joint)] |= weight > 0.0;
            }
        }
        used[0] |= part.joints.is_empty();
    }
    let skinned: Vec<usize> = (0..used.len()).filter(|&i| used[i]).collect();
    for i in (0..used.len()).rev() {
        if let (true, Some(parent)) = (used[i], bones.bones[i].parent) {
            used[parent] = true;
        }
    }

    let shoes = shoes(bones, &feet, &parts, &away);
    let body = Body {
        skeleton: bones,
        head,
        hips: bones
            .find("pelvis")
            .or_else(|| bones.find("hip"))
            .unwrap_or(0),
        shoes: &shoes,
    };
    let mut clips: Vec<Movement> = Vec::new();
    if let Some(path) = &found.idle {
        let own = library.play("idle", path, None);
        clips.extend(own.map(|idle| {
            let mut menu = found
                .menu
                .iter()
                .filter_map(|m| library.play("idle", m, None));
            let mut shown = match menu.find(|clip| body.stands_as(clip, &idle)) {
                Some(clip) if clip.seconds() < SHORT => breathing(&body, &clip, idle),
                Some(clip) => clip,
                None => idle,
            };
            body.face_front(&mut shown);
            shown
        }));
    }
    if let Some(path) = &found.ready {
        clips.extend(library.play("aim", path, found.aim.as_deref()));
    }
    for clip in &mut clips {
        if let Some(cloth) = &model.cloth {
            cloth.sway(bones, &clip.times, &mut clip.poses);
        }
        put_away(bones, body.hips, head, clip);
        clip.lift = lift(bones, &shoes, clip);
    }
    let still = [bones.rest()];
    let first = clips.first().map_or(&still[0], |c| &c.poses[0]);
    let raised = clips.first().map_or(0.0, |c| c.lift);
    pack.nodes[STANCE]["translation"] = list(&[0.0, 0.0, raised]);
    let mut nodes: Vec<Option<usize>> = Vec::with_capacity(used.len());
    let mut names: HashMap<String, usize> = HashMap::new();
    for (i, bone) in bones.bones.iter().enumerate() {
        if !used[i] {
            nodes.push(None);
            continue;
        }
        let place = &first[i];
        let mut name = node_name(&bone.name);
        let same = names.entry(name.to_lowercase()).or_insert(0);
        *same += 1;
        if *same > 1 {
            name = format!("{name}_{same}");
        }
        let mut node = json!({
            "name": name,
            "translation": list(&place.at),
            "rotation": list(&place.turn),
        });
        if (place.size - 1.0).abs() > 1e-4 {
            node["scale"] = list(&[place.size; 3]);
        }
        let parent = bone.parent.and_then(|p| nodes[p]).unwrap_or(STANCE);
        nodes.push(Some(child(&mut pack, parent, node)));
    }

    add_shape(&mut pack, parts, &skinned, &nodes, &away);
    for clip in &clips {
        add_clip(&mut pack, clip, &nodes);
    }

    let name_of = |i: usize| nodes[i].map(|n| pack.nodes[n]["name"].clone());
    let soles: Vec<Value> = shoes
        .iter()
        .map(|shoe| {
            let sole = ((rest[shoe.foot].at[2] - shoe.low(&rest)) * SCALE).max(0.0);
            json!({ "node": name_of(shoe.foot), "sole": short(sole) })
        })
        .collect();
    let room = extent(bones, &corners, std::slice::from_ref(first), raised);
    if !room["max"][1].is_f64() {
        return Err("The hero's model has no size.".into());
    }
    let mut extras = Map::new();
    extras.insert("hero".into(), hero.id.as_str().into());
    // Hats and raised guns do not count, or a hero would look small next to others.
    let stand = bones.stand(first);
    let all = bones.bones.iter().zip(&stand);
    // Someone may ride on the first. Pets on a shoulder do not count.
    let own = stand[head].at[2];
    let riders = all
        .filter(|(bone, at)| bone.name.to_lowercase().ends_with("_head") && at.at[2] > own * RIDER);
    let top = riders.fold(own, |top, (_, at)| top.max(at.at[2]));
    let tall = (top + raised) * CROWN * SCALE;
    extras.insert("height".into(), short(tall.max(0.1)));
    extras.insert("width".into(), short(width(&stand, &corners)));
    extras.insert("head".into(), name_of(head).unwrap_or_default());
    extras.insert("feet".into(), soles.into());
    extras.insert("box".into(), room);
    let boxes: Map<String, Value> = clips
        .iter()
        .map(|c| (c.name.into(), extent(bones, &corners, &c.poses, c.lift)))
        .collect();
    extras.insert("boxes".into(), boxes.into());
    let lengths: Map<String, Value> = clips
        .iter()
        .map(|c| (c.name.into(), short(c.times.last().copied().unwrap_or(0.0))))
        .collect();
    extras.insert("clips".into(), lengths.into());
    materials.missing.sort();
    materials.missing.dedup();
    extras.insert("missing".into(), materials.missing.into());
    if outdated {
        extras.insert("outdated".into(), true.into());
    }
    pack.extras = extras;
    Ok(pack.finish(&[SCENE]))
}

fn short(v: f32) -> Value {
    ((f64::from(v) * 1e6).round() / 1e6).into()
}

fn list(v: &[f32]) -> Value {
    v.iter().map(|&c| short(c)).collect()
}

/// Bones may carry any name a modder likes, so keep them clear of the names used here.
fn node_name(name: &str) -> String {
    match name.to_lowercase().as_str() {
        "body" | "weapon" | "stance" | "scene" => format!("{name}_bone"),
        _ => name.to_string(),
    }
}

fn child(pack: &mut Pack, parent: usize, node: Value) -> usize {
    let id = pack.nodes.len();
    pack.nodes.push(node);
    let parent = &mut pack.nodes[parent];
    match parent.get_mut("children").and_then(Value::as_array_mut) {
        Some(children) => children.push(id.into()),
        None => parent["children"] = json!([id]),
    }
    id
}

/// How large each triangle is on the hero, in square metres, and how often its
/// picture repeats on one metre there.
fn stretch(part: &Primitive, out: &mut Vec<[f32; 2]>) {
    for corners in part.indices.as_chunks::<3>().0 {
        let all = |i: usize| {
            let v = corners[i] as usize;
            Some((*part.positions.get(v)?, *part.uvs.get(v)?))
        };
        let (Some(a), Some(b), Some(c)) = (all(0), all(1), all(2)) else {
            continue;
        };
        let side = |p: Vec3| -> Vec3 { std::array::from_fn(|i| (p[i] - a.0[i]) * SCALE) };
        let (u, v) = (side(b.0), side(c.0));
        let (uu, vv, uv) = (dot3(u, u), dot3(v, v), dot3(u, v));
        let size = (uu * vv - uv * uv).max(0.0).sqrt();
        let flat = |p: [f32; 2]| [p[0] - a.1[0], p[1] - a.1[1]];
        let (s, t) = (flat(b.1), flat(c.1));
        let often = ((s[0] * t[1] - s[1] * t[0]).abs() / size).sqrt();
        if size > 0.0 && often.is_finite() {
            out.push([size, often]);
        }
    }
}

/// How often a picture repeats on one metre where it is stretched most, leaving
/// out a quarter that is stretched even more.
fn repeats(mut pieces: Vec<[f32; 2]>) -> f32 {
    pieces.sort_by(|a, b| a[1].total_cmp(&b[1]));
    let mut left = pieces.iter().map(|p| p[0]).sum::<f32>() * 0.25;
    for [size, often] in pieces {
        left -= size;
        if left <= 0.0 {
            return often;
        }
    }
    0.0
}

fn is_sound(part: &Primitive) -> bool {
    let count = part.positions.len();
    part.positions.iter().flatten().all(|v| v.is_finite())
        && part.weights.len() == part.joints.len()
        && (part.joints.is_empty() || part.joints.len() == count)
}

fn main_bone(part: &Primitive, vertex: usize) -> usize {
    let (Some(joints), Some(weights)) = (part.joints.get(vertex), part.weights.get(vertex)) else {
        return 0;
    };
    let most = (0..4).fold(0, |a, b| if weights[b] > weights[a] { b } else { a });
    usize::from(joints[most])
}

/// Whether two parts have the same kinds of numbers for each vertex.
fn alike(a: &Primitive, b: &Primitive) -> bool {
    let kinds = |p: &Primitive| {
        [
            p.normals.is_empty(),
            p.tangents.is_empty(),
            p.uvs.is_empty(),
            p.colors.is_none(),
            p.joints.is_empty(),
        ]
    };
    kinds(a) == kinds(b)
}

/// Puts a part with the same material into another, to draw both at once.
fn join(whole: &mut Primitive, part: &Primitive) {
    let start = whole.positions.len() as u32;
    whole.positions.extend(&part.positions);
    whole.normals.extend(&part.normals);
    whole.tangents.extend(&part.tangents);
    whole.uvs.extend(&part.uvs);
    whole.joints.extend(&part.joints);
    whole.weights.extend(&part.weights);
    if let (Some(all), Some(more)) = (&mut whole.colors, &part.colors) {
        all.extend(more);
    }
    whole.indices.extend(part.indices.iter().map(|i| i + start));
}

fn head(skeleton: &Skeleton) -> usize {
    let named = |name: &str| {
        skeleton
            .bones
            .iter()
            .position(|b| b.name.to_lowercase().contains(name))
    };
    skeleton
        .find("head")
        .or_else(|| skeleton.find("head_0"))
        .or_else(|| named("head"))
        .or_else(|| named("neck"))
        .unwrap_or(0)
}

fn feet(skeleton: &Skeleton) -> Vec<usize> {
    let pair = |name: &str| {
        let both = ["l", "r"].map(|side| skeleton.find(&format!("{name}_{side}")));
        both.into_iter().flatten().collect::<Vec<_>>()
    };
    let named = ["ankle", "foot", "ankle_0", "foot_0"].map(pair);
    named
        .into_iter()
        .find(|f| !f.is_empty())
        .unwrap_or_default()
}

/// Whether each bone is this one or hangs on it.
fn below(skeleton: &Skeleton, bone: usize) -> Vec<bool> {
    let mut own = vec![false; skeleton.bones.len()];
    own[bone] = true;
    for (i, b) in skeleton.bones.iter().enumerate() {
        own[i] |= b.parent.is_some_and(|p| own[p]);
    }
    own
}

struct Shoe {
    foot: usize,
    points: Vec<Corner>,
}

impl Shoe {
    /// How high the sole is.
    fn low(&self, stand: &[Place]) -> f32 {
        let all = self.points.iter();
        all.map(|(bone, at)| stand[*bone].point(*at)[2])
            .fold(f32::MAX, f32::min)
    }
}

fn shoes(
    skeleton: &Skeleton,
    feet: &[usize],
    parts: &[(usize, Primitive)],
    away: &[Place],
) -> Vec<Shoe> {
    let mut out: Vec<Shoe> = Vec::new();
    for &foot in feet {
        let own = below(skeleton, foot);
        let mut points = Vec::new();
        for (_, part) in parts {
            for v in 0..part.joints.len() {
                let bone = main_bone(part, v);
                if own[bone] {
                    points.push((bone, away[bone].point(part.positions[v])));
                }
            }
        }
        if !points.is_empty() {
            out.push(Shoe { foot, points });
        }
    }
    out
}

/// How far to raise a clip so the lower foot usually rests on the ground.
fn lift(skeleton: &Skeleton, shoes: &[Shoe], clip: &Movement) -> f32 {
    let step = clip.poses.len().div_ceil(16).max(1);
    let mut lows: Vec<f32> = clip
        .poses
        .iter()
        .step_by(step)
        .map(|pose| {
            let stand = skeleton.stand(pose);
            let soles = shoes.iter().map(|s| s.low(&stand));
            soles.fold(f32::MAX, f32::min)
        })
        .collect();
    lows.sort_by(f32::total_cmp);
    match lows.get(lows.len() / 2) {
        Some(&low) if low < MAX_LIFT && low > -24.0 => -low,
        _ => 0.0,
    }
}

/// The room some poses take, in metres with y up.
fn extent(skeleton: &Skeleton, corners: &[Corner], poses: &[Vec<Place>], lift: f32) -> Value {
    let (mut low, mut high) = ([f32::MAX; 3], [f32::MIN; 3]);
    for pose in poses.iter().step_by(poses.len() / 12 + 1) {
        let stand = skeleton.stand(pose);
        for (bone, at) in corners {
            let p = stand[*bone].point(*at);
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

/// How wide a hero is around the middle, leaving out the few points farthest away.
fn width(stand: &[Place], corners: &[Corner]) -> f32 {
    let mut sides: Vec<f32> = corners
        .iter()
        .map(|(bone, at)| stand[*bone].point(*at)[1].abs())
        .collect();
    sides.sort_by(f32::total_cmp);
    sides
        .get(sides.len() * 97 / 100)
        .map_or(0.0, |side| side * 2.0 * SCALE)
}

/// Four shares as bytes that still add up to one.
fn quarters(weights: [f32; 4]) -> [u8; 4] {
    let mut out = weights.map(|w| (w.clamp(0.0, 1.0) * 255.0).round() as u8);
    let sum: i32 = out.iter().map(|&b| i32::from(b)).sum();
    let most = (0..4).fold(0, |a, b| if out[b] > out[a] { b } else { a });
    out[most] = (i32::from(out[most]) + 255 - sum).clamp(0, 255) as u8;
    out
}

fn add_shape(
    pack: &mut Pack,
    parts: Vec<(usize, Primitive)>,
    skinned: &[usize],
    nodes: &[Option<usize>],
    away: &[Place],
) {
    let mut numbers = vec![0u16; nodes.len()];
    for (number, &bone) in skinned.iter().enumerate() {
        numbers[bone] = number as u16;
    }
    let mut pieces = Vec::new();
    for (material, part) in parts {
        let count = part.positions.len();
        let mut attributes = Map::new();
        let mut add = |name: &str, at: usize| {
            attributes.insert(name.into(), at.into());
        };
        add("POSITION", pack.floats(&part.positions, Some(VERTICES)));
        if part.normals.len() == count {
            let normals: Vec<[f32; 4]> = part
                .normals
                .iter()
                .map(|n| [n[0], n[1], n[2], 0.0])
                .collect();
            add("NORMAL", pack.directions(&normals));
        }
        if part.tangents.len() == count {
            add("TANGENT", pack.directions(&part.tangents));
        }
        if part.uvs.len() == count {
            add("TEXCOORD_0", pack.floats(&part.uvs, Some(VERTICES)));
        }
        let colored = !pack.materials[material]["extras"]["vertexColor"].is_null();
        if let Some(colors) = part.colors.filter(|c| colored && c.len() == count) {
            let bytes: Vec<[u8; 4]> = colors
                .iter()
                .map(|c| c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8))
                .collect();
            add("COLOR_0", pack.bytes4(&bytes, true));
        }
        let (joints, weights): (Vec<[u16; 4]>, Vec<[u8; 4]>) = if part.joints.is_empty() {
            (
                vec![[numbers[0], 0, 0, 0]; count],
                vec![[255, 0, 0, 0]; count],
            )
        } else {
            let joints = part.joints.iter();
            (
                joints.map(|j| j.map(|j| numbers[usize::from(j)])).collect(),
                part.weights.iter().copied().map(quarters).collect(),
            )
        };
        add("JOINTS_0", pack.joints(&joints));
        add("WEIGHTS_0", pack.bytes4(&weights, true));
        pieces.push(json!({
            "attributes": attributes,
            "indices": pack.indices(&part.indices),
            "material": material,
        }));
    }
    let binds: Vec<[f32; 16]> = skinned.iter().map(|&bone| columns(&away[bone])).collect();
    let binds = pack.floats(&binds, None);
    let joints: Vec<Option<usize>> = skinned.iter().map(|&bone| nodes[bone]).collect();
    pack.skins
        .push(json!({ "joints": joints, "inverseBindMatrices": binds }));
    pack.meshes.push(json!({ "primitives": pieces }));
    child(
        pack,
        STANCE,
        json!({ "name": "body", "mesh": 0, "skin": 0 }),
    );
}

/// A place as the matrix glTF writes, one column after the other.
fn columns(place: &Place) -> [f32; 16] {
    let zero = Place {
        at: [0.0; 3],
        ..*place
    };
    let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(|axis| zero.point(axis));
    std::array::from_fn(|i| match (i / 4, i % 4) {
        (3, 3) => 1.0,
        (_, 3) => 0.0,
        (3, r) => place.at[r],
        (c, r) => axes[c][r],
    })
}

fn add_clip(pack: &mut Pack, clip: &Movement, nodes: &[Option<usize>]) {
    let mut samplers = Vec::new();
    let mut targets = Vec::new();
    let times: Vec<[f32; 1]> = clip.times.iter().map(|&t| [t]).collect();
    let times = pack.floats(&times, None);
    let ends = [[0.0], [clip.times.last().copied().unwrap_or(0.0)]];
    let ends = pack.floats(&ends, None);
    let start = pack.floats(&[[0.0]], None);
    let mut track = |node: usize, path: &str, input: usize, output: usize| {
        samplers.push(json!({ "input": input, "output": output }));
        targets.push(json!({
            "sampler": samplers.len() - 1,
            "target": { "node": node, "path": path },
        }));
    };
    // This one also gives the clip its length when nothing moves.
    let lift = pack.floats(&[[0.0, 0.0, clip.lift]; 2], None);
    track(STANCE, "translation", ends, lift);
    for (i, node) in nodes.iter().enumerate() {
        let Some(node) = *node else { continue };
        let mut turns: Vec<[f32; 4]> = clip.poses.iter().map(|p| p[i].turn).collect();
        for k in 1..turns.len() {
            let cos: f32 = turns[k - 1].iter().zip(turns[k]).map(|(a, b)| a * b).sum();
            if cos < 0.0 {
                turns[k] = turns[k].map(|c| -c);
            }
        }
        let (at, turns) = kept(&turns, 1e-4, start, times);
        track(node, "rotation", at, pack.floats(turns, None));
        let moves: Vec<Vec3> = clip.poses.iter().map(|p| p[i].at).collect();
        let (at, moves) = kept(&moves, 1e-3, start, times);
        track(node, "translation", at, pack.floats(moves, None));
        let sizes: Vec<Vec3> = clip.poses.iter().map(|p| [p[i].size; 3]).collect();
        let (at, sizes) = kept(&sizes, 1e-4, start, times);
        if sizes.len() > 1 || (sizes[0][0] - 1.0).abs() > 1e-4 {
            track(node, "scale", at, pack.floats(sizes, None));
        }
    }
    pack.animations
        .push(json!({ "name": clip.name, "samplers": samplers, "channels": targets }));
}

/// The values worth keeping and their times: one when nothing moves.
fn kept<const N: usize>(
    values: &[[f32; N]],
    by: f32,
    start: usize,
    times: usize,
) -> (usize, &[[f32; N]]) {
    let first = values[0];
    let moves = |v: &[f32; N]| v.iter().zip(first).any(|(a, b)| (a - b).abs() > by);
    if values.iter().any(moves) {
        (times, values)
    } else {
        (start, &values[..1])
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::super::testing::{all, clip, file, files, hero, kv, material, model, MODEL};
    use super::*;

    /// The JSON of a pack.
    fn json_of(pack: &[u8]) -> Value {
        let len = u32::from_le_bytes(pack[12..16].try_into().unwrap()) as usize;
        serde_json::from_slice(&pack[20..20 + len]).unwrap()
    }

    fn drawn(change: impl FnOnce(&mut HashMap<String, Vec<u8>>)) -> Result<Value, String> {
        let mut all = all();
        change(&mut all);
        build(&files(all), &hero()).map(|pack| json_of(&pack))
    }

    #[test]
    fn a_hero_stands_on_the_ground_in_metres() {
        let pack = drawn(|_| {}).unwrap();
        let extras = &pack["scenes"][0]["extras"];
        assert_eq!(extras["hero"], "hero_ann");
        assert_eq!(extras["head"], "head");
        assert_eq!(extras["feet"].as_array().unwrap().len(), 2);
        assert_eq!(extras["feet"][0]["node"], "ankle_L");
        assert_eq!(extras["feet"][0]["sole"], 0.0762);
        assert_eq!(extras["missing"], json!([]));
        assert_eq!(extras["clips"], json!({ "idle": 0.5, "aim": 0.5 }));
        let height = extras["height"].as_f64().unwrap();
        assert!(
            (height - 54.0 * CROWN as f64 * 0.0254).abs() < 0.01,
            "{height}"
        );
        assert!(extras.get("outdated").is_none());
        // The clip lifts the hips, and the stance puts the feet back on the ground.
        assert_eq!(
            pack["nodes"][STANCE]["translation"],
            json!([0.0, 0.0, -2.0])
        );
        assert_eq!(pack["animations"][0]["name"], "idle");
        assert_eq!(pack["skins"][0]["joints"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn materials_name_their_pictures_and_plain_colors() {
        let pack = drawn(|_| {}).unwrap();
        let material = &pack["materials"][0];
        assert_eq!(material["name"], "ann");
        assert_eq!(material["doubleSided"], true);
        let e = &material["extras"];
        assert_eq!((&e["map"], &e["roughness"]), (&json!(0), &json!(0.2)));
        assert_eq!(e["tint"], json!([1.0, 0.5, 0.0]));
        assert_eq!(e["glowScale"], 2.0);
        assert!(e.get("lineTint").is_none() && e.get("adjust").is_none());
        let mut other = hero();
        other.skin = 1;
        let pack = json_of(&build(&files(all()), &other).unwrap());
        assert_eq!(pack["materials"][0]["name"], "other");
        assert_eq!(
            pack["materials"][0]["extras"]["mapValue"],
            json!([1.0, 0.0, 0.2, 1.0])
        );
    }

    #[test]
    fn glass_says_how_much_of_it_there_is() {
        let glass = |on: u32| {
            let mut data = material("materials/flat.vtex");
            data["m_intParams"] = json!([{ "m_name": "F_GLASS", "m_nValue": on }]);
            let mask = json!({ "m_name": "g_tGlass", "m_pValue": "materials/flat.vtex" });
            data["m_textureParams"].as_array_mut().unwrap().push(mask);
            let pack = drawn(|all| {
                all.insert("materials/ann.vmat_c".into(), file(&data));
            });
            pack.unwrap()["materials"][0]["extras"]["glassValue"].clone()
        };
        assert_eq!((glass(1), glass(0)), (json!(1.0), Value::Null));
    }

    #[test]
    fn pictures_are_as_sharp_as_their_most_stretched_part() {
        let side = |uv: f32| Primitive {
            positions: vec![[0.0; 3], [100.0, 0.0, 0.0], [0.0, 100.0, 0.0]],
            uvs: vec![[0.0; 2], [uv, 0.0], [0.0, uv]],
            indices: vec![0, 1, 2, 0, 0, 1, 7, 8, 9],
            ..Primitive::default()
        };
        let mut pieces = Vec::new();
        stretch(&side(25.4), &mut pieces);
        assert_eq!(pieces.len(), 1);
        assert!((pieces[0][1] - 10.0).abs() < 1e-3);
        stretch(&side(2.54), &mut pieces);
        assert!((repeats(pieces) - 1.0).abs() < 1e-3);
        assert_eq!(repeats(Vec::new()), 0.0);
    }

    fn ann() -> Skeleton {
        Skeleton::of_model(&kv(&model().data)).unwrap()
    }

    fn still(pose: Vec<Place>, seconds: f32) -> Movement {
        Movement {
            name: "idle",
            times: vec![0.0, seconds],
            poses: vec![pose.clone(), pose],
            lift: 0.0,
        }
    }

    #[test]
    fn menu_poses_are_used_when_the_hero_stands() {
        let shown = |hips: f64| {
            let mut menu = clip();
            menu["m_flDuration"] = 2.0.into();
            menu["m_trackCompressionSettings"][0]["m_translationRangeZ"]["m_flRangeStart"] =
                hips.into();
            let pack = drawn(|all| {
                all.insert("clips/ui_pose.vnmclip_c".into(), file(&menu));
                let used = ["clips/weapon_stand_idle.vnmclip", "clips/ui_pose.vnmclip"];
                let graph = file(&json!({ "m_resources": used }));
                all.insert("graphs/idle.vnmgraph_c".into(), graph);
            });
            pack.unwrap()["scenes"][0]["extras"]["clips"]["idle"].clone()
        };
        assert_eq!(shown(36.0), 2.0);
        assert_eq!(shown(5.0), 0.5);
        assert_eq!(shown(90.0), 0.5);
    }

    #[test]
    fn a_hero_faces_the_front_and_only_the_chest_breathes() {
        let skeleton = ann();
        let body = Body {
            skeleton: &skeleton,
            head: 1,
            hips: 0,
            shoes: &[],
        };
        let half = std::f32::consts::FRAC_1_SQRT_2;
        let mut turned = skeleton.rest();
        turned[0].turn = [0.0, 0.0, half, half];
        turned[0].at = [7.0, -9.0, 36.0];
        let mut clip = still(turned, 1.0);
        body.face_front(&mut clip);
        let foot = skeleton.stand(&clip.poses[1])[2].at;
        for (is, wanted) in foot.iter().zip([0.0, 5.0, 3.0]) {
            assert!((is - wanted).abs() < 1e-3, "{foot:?}");
        }

        let mut moving = still(skeleton.rest(), 1.0);
        let nod = [0.0, 0.1f32.sin(), 0.0, 0.1f32.cos()];
        moving.poses[1][1].turn = nod;
        moving.poses[1][2].turn = nod;
        let mut held = skeleton.rest();
        held[1].at[2] = 19.0;
        let out = breathing(&body, &still(held, 0.1), moving);
        let last = &out.poses[1];
        assert_eq!((last[1].at[2], last[2].turn), (19.0, Place::STILL.turn));
        assert!((last[1].turn[1] - nod[1]).abs() < 1e-5);
    }

    #[test]
    fn what_is_thrown_far_away_vanishes() {
        let skeleton = ann();
        let mut pose = skeleton.rest();
        pose[2].at = [500.0, 0.0, 0.0];
        let mut clip = still(pose, 1.0);
        put_away(&skeleton, 0, 1, &mut clip);
        assert!(clip
            .poses
            .iter()
            .all(|p| p[2].size < 0.01 && p[2].at == [0.0; 3]));
        assert!(clip.poses.iter().all(|p| p[3] == skeleton.rest()[3]));
        // Seen for a moment, it stays.
        clip.poses[0] = skeleton.rest();
        clip.poses[1][3].at = [500.0, 0.0, 0.0];
        put_away(&skeleton, 0, 1, &mut clip);
        assert_eq!(clip.poses[1][3].size, 1.0);
    }

    #[test]
    fn without_clips_or_pictures_a_hero_rests() {
        let pack = drawn(|all| {
            all.retain(|path, _| path.starts_with(MODEL));
        })
        .unwrap();
        assert!(pack.get("animations").is_none());
        let missing = &pack["scenes"][0]["extras"]["missing"];
        assert_eq!(missing, &json!(["materials/ann.vmat"]));
    }

    #[test]
    fn long_clips_of_many_bones_stay_small() {
        let pack = drawn(|all| {
            let mut long = clip();
            long["m_nNumFrames"] = 19_999.into();
            all.insert("clips/weapon_stand_idle.vnmclip_c".into(), file(&long));
        })
        .unwrap();
        let times = pack["accessors"].as_array().unwrap().iter();
        assert!(times.map(|a| a["count"].as_u64().unwrap()).max() < Some(20_000));
    }

    #[test]
    fn models_that_ask_for_too_much_are_refused() {
        let start = Instant::now();
        let refused = |change: &dyn Fn(&mut super::super::testing::Parts)| {
            let mut parts = model();
            change(&mut parts);
            drawn(|all| {
                all.insert(compiled(MODEL), parts.file());
            })
            .is_err()
        };
        let whole = |v: u32| json!(v);
        assert!(refused(&|p| p.vertices.truncate(20)));
        assert!(refused(&|p| p.indices = vec![9; 6]));
        assert!(refused(
            &|p| p.data["m_remappingTable"] = json!([99, 99, 99])
        ));
        assert!(refused(
            &|p| p.data["m_modelSkeleton"]["m_nParent"] = json!([3, 0, 0, 0])
        ));
        // Rows of no size, which any number of would fit.
        assert!(refused(&|p| {
            let buffer = &mut p.ctrl["embedded_meshes"][0]["m_vertexBuffers"][0];
            buffer["m_nElementSizeInBytes"] = whole(0);
            buffer["m_nElementCount"] = whole(u32::MAX);
        }));
        // The same buffer many times over.
        assert!(refused(&|p| {
            let list = &mut p.ctrl["embedded_meshes"][0]["m_vertexBuffers"];
            list[0]["m_bMeshoptCompressed"] = true.into();
            list[0]["m_nElementCount"] = whole(4_000_000);
            *list = vec![list[0].clone(); 500].into();
        }));
        // The same faces drawn many times over.
        assert!(refused(&|p| {
            p.indices = [0u16, 1, 2]
                .repeat(100_000)
                .iter()
                .flat_map(|i| i.to_le_bytes())
                .collect();
            let buffer = &mut p.ctrl["embedded_meshes"][0]["m_indexBuffers"][0];
            buffer["m_nElementCount"] = whole(300_000);
            let calls = &mut p.mesh["m_sceneObjects"][0]["m_drawCalls"];
            calls[0]["m_nIndexCount"] = whole(300_000);
            *calls = vec![calls[0].clone(); 500].into();
        }));
        // More meshes than any hero has.
        assert!(refused(&|p| {
            let list = &mut p.ctrl["embedded_meshes"];
            *list = vec![list[0].clone(); 257].into();
        }));
        // One long description read many times over.
        assert!(refused(&|p| {
            p.mesh["m_note"] = "x".repeat(100_000).into();
            let list = &mut p.ctrl["embedded_meshes"];
            *list = vec![list[0].clone(); 100].into();
        }));
        // More materials than any hero has.
        assert!(refused(&|p| {
            let calls = &mut p.mesh["m_sceneObjects"][0]["m_drawCalls"];
            let call = |i: usize| {
                let mut call = calls[0].clone();
                call["m_material"] = json!(format!("materials/{i}.vmat"));
                call
            };
            *calls = (0..=MAX_MATERIALS).map(call).collect();
        }));
        assert!(start.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn buffers_may_be_packed_with_zstandard() {
        let mut parts = model();
        let raw = parts.vertices.len() as u8;
        // One frame that holds the bytes as they are.
        let mut frame = vec![0x28, 0xb5, 0x2f, 0xfd, 0x20, raw];
        frame.extend(&(u32::from(raw) << 3 | 1).to_le_bytes()[..3]);
        frame.append(&mut parts.vertices);
        parts.vertices = frame;
        let buffer = &mut parts.ctrl["embedded_meshes"][0]["m_vertexBuffers"][0];
        buffer["m_bCompressedZSTD"] = true.into();
        let packed = drawn(|all| {
            all.insert(compiled(MODEL), parts.file());
        });
        assert!(packed.unwrap() == drawn(|_| {}).unwrap());
    }

    #[test]
    fn only_what_a_damaged_side_buffer_holds_is_lost() {
        let with = |semantic: &str| {
            let mut parts = model();
            let list = &mut parts.ctrl["embedded_meshes"][0]["m_vertexBuffers"];
            let field = json!({ "m_pSemanticName": semantic, "m_nSemanticIndex": 0,
                                "m_Format": 28, "m_nOffset": 0 });
            let side = json!({ "m_nBlockIndex": 2, "m_nElementCount": 3,
                "m_nElementSizeInBytes": 4, "m_bMeshoptCompressed": false,
                "m_bCompressedZSTD": true, "m_inputLayoutFields": [field] });
            *list = json!([side, list[0]]);
            parts.mesh["m_sceneObjects"][0]["m_drawCalls"][0]["m_vertexBuffers"] = json!([
                { "m_hBuffer": 0, "m_nBindOffsetBytes": 0 },
                { "m_hBuffer": 1, "m_nBindOffsetBytes": 0 },
            ]);
            drawn(|all| {
                all.insert(compiled(MODEL), parts.file());
            })
        };
        assert!(with("COLOR").is_ok());
        assert!(with("BLENDINDICES").is_err());
    }

    #[test]
    fn vertices_may_lie_far_apart() {
        let mut parts = model();
        let row = parts.vertices.len() / 3;
        let last = parts.vertices.split_off(2 * row);
        parts.vertices.resize(60_000 * row, 0);
        parts.vertices.extend(last);
        let buffer = &mut parts.ctrl["embedded_meshes"][0]["m_vertexBuffers"][0];
        buffer["m_nElementCount"] = json!(60_001);
        let faces = [0u16, 1, 60_000];
        parts.indices = faces.iter().flat_map(|i| i.to_le_bytes()).collect();
        let near = drawn(|_| {}).unwrap();
        let far = drawn(|all| {
            all.insert(compiled(MODEL), parts.file());
        });
        assert!(far.unwrap() == near);
    }

    #[test]
    fn damaged_files_never_stop_the_program() {
        let good = all();
        let mut names: Vec<&String> = good.keys().collect();
        names.sort();
        for name in names {
            let bytes = &good[name];
            let step = bytes.len() / 60 + 1;
            for at in (0..bytes.len()).step_by(step) {
                for cut in [true, false] {
                    let mut bad = bytes.clone();
                    if cut {
                        bad.truncate(at);
                    } else {
                        bad[at] = !bad[at];
                        let next = (at + 5) % bytes.len();
                        bad[next] = 0xff;
                    }
                    let _ = drawn(|all| {
                        all.insert(name.clone(), bad);
                    });
                }
            }
        }
    }
}
