//! Cuts one place out of an installed map and packs it with the map's own
//! light, sky, fog, props and pictures.
//!
//! Root nodes are `world`, `sky` (far scenery, drawn behind everything) and
//! `sky2d` (the sky itself). Positions are metres, y up. A prop's mesh node may
//! carry `lod`, `"high"` or `"low"`, of which one is drawn, and `fade`, the
//! nearest and farthest distance at which the game drops the props in it. Any
//! mesh node may carry `unseen`: only the mirrored picture for water shows it.
//!
//! Material extras, with textures by number:
//! - `kind`: `lm` (baked light picture at `TEXCOORD_1`), `vl` (light in
//!   `COLOR_0`, `(value * 2) ^ 2.2`), `over` (as `lm`, laid over a surface),
//!   `unlit`, `sky2d`, or `card` (light as `vl`; `POSITION` is the foot,
//!   `TEXCOORD_1` the offset from it in metres, the colour's alpha is 0 at the
//!   foot and 1 at the tip).
//! - `tag`: `water`, `fence`, `glass`, `plant`, `grass`, `glow`, `rope`, `prop`.
//! - `map`, `map2`, `blendMap`, `detailMap`, `normalMap`, `envMap`. Only the
//!   first two hold sRGB colours; the rest are read as plain numbers.
//! - `nofog`: the fog leaves it alone.
//! - `alphatest`, `translucent`, `additive`, `modulate`, `selfillum`, `alpha`,
//!   `color`, `blend`, `blendmod`, `detail: [scale, strength]`.
//! - `bumplight`: light comes from `bumpLightmap`; `ssbump` says how its
//!   normal map mixes the directions.
//! - `env`: `{ cube, tint, mask, contrast, saturation, fresnel }`, where `cube`
//!   counts into the scene's `cubes` and `mask` is `map`, `normal` or `base`.
//! - `water`: `{ color, start, end, refract, reflect, cheap, depth, tint,
//!   scale }`, beside `level`. The ripples are one still picture to slide about.
//! - `turn`: `up` or `all`, how a card follows the camera; `fade: [start, end]`.
//!
//! Scene extras: `lightmap` and `bumpLightmap` (linear light, 1 is fully lit;
//! the bumpy one is a two by two sheet of even light and three directions),
//! `cubes: [{ size, faces: [[view per level]; 6] }]` in map axes, and `meta`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Map, Value};

use super::bsp::{
    add, cross, dot, length, mix, mul, spread, sub, unit, Bsp, Entity, Face, SURF_BUMPLIGHT,
    SURF_HIDDEN, V3,
};
use super::files::{take, GameFiles};
use super::material;
use super::pack::{Pack, VERTICES};
use super::places::{Camera, Kind as PlaceKind, Place, PLACES};
use super::texture::{self, Texture};
use super::SCALE;

mod cube;
mod look;
mod mesh;
mod model;
mod scenery;
pub(crate) mod sight;

use look::Look;
use mesh::{Detail, Key, Kind, Light, Mesh, Room, Sheet};
use model::Model;
use sight::Shape;

/// How far the camera may drift while the place is on screen, in metres.
const REACH: f32 = 3.0;
/// Things outside this angle from the view direction are left out.
const HALF_VIEW: f32 = 1.31;
/// The same for the cameras in front of each class, which never turn.
const HALF_CLOSE: f32 = 0.8;
/// Texture detail is chosen for a screen this many pixels tall.
const SCREEN: f32 = 1440.0;
const MAX_TEXTURE: u32 = 2048;
const MAX_TRIANGLE_NUMBERS: usize = 9_000_000;
/// Corners and the like looked at, drawn or not. The game's places need under a million.
const MAX_EFFORT: usize = 100_000_000;
const MAX_LOOKS: usize = 4096;
const MAX_MATERIALS_BYTES: usize = 64 * 1024 * 1024;
const MAX_MODEL_BYTES: usize = 256 * 1024 * 1024;
const MAX_TEXTURE_BYTES: usize = 512 * 1024 * 1024;
const MAX_CUBE_BYTES: usize = 256 * 1024 * 1024;
const MAX_BOUND: f32 = 1e6;

const BRUSHES: [&str; 13] = [
    "func_brush",
    "func_door",
    "func_door_rotating",
    "func_movelinear",
    "func_illusionary",
    "func_wall",
    "func_wall_toggle",
    "func_lod",
    "func_rotating",
    "func_tracktrain",
    "func_breakable",
    "func_button",
    "func_physbox",
];
const PROPS: [&str; 6] = [
    "prop_dynamic",
    "prop_dynamic_override",
    "prop_physics",
    "prop_physics_override",
    "prop_physics_multiplayer",
    "prop_dynamic_ornament",
];

/// Map axes to scene axes; lengths stay as they are.
fn turned(p: V3) -> V3 {
    [p[0], p[2], -p[1]]
}

fn to_map(p: V3) -> V3 {
    [p[0] / SCALE, -p[2] / SCALE, p[1] / SCALE]
}

/// Rows of the rotation the game builds from pitch, yaw and roll in degrees.
fn rotation(angles: V3) -> [V3; 3] {
    let [(sp, cp), (sy, cy), (sr, cr)] = angles.map(|a| a.to_radians().sin_cos());
    [
        [cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy],
        [cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy],
        [-sp, sr * cp, cr * cp],
    ]
}

fn rotate(r: &[V3; 3], p: V3) -> V3 {
    [dot(r[0], p), dot(r[1], p), dot(r[2], p)]
}

/// Linear light as the byte the interface reads back with `(value * 2) ^ 2.2`.
/// The place's own camera, then two in front of each class in a line-up: the
/// usual one, and one further back and to the side for long weapons.
fn cameras(place: &Place) -> Vec<Camera> {
    let close = place.spots.iter().flat_map(|spot| {
        let (sin, cos) = spot.yaw.sin_cos();
        [(3.9, 0.0), (5.5, 0.5)].map(|(back, side)| {
            let at = add(spot.pos, mul([cos, 0.0, -sin], side));
            Camera {
                pos: add(add(at, mul([sin, 0.0, cos], back)), [0.0, 1.32, 0.0]),
                target: add(at, [0.0, 1.0, 0.0]),
                fov: 40.0,
            }
        })
    });
    std::iter::once(place.camera).chain(close).collect()
}

fn light_byte(c: V3) -> [u8; 3] {
    c.map(|v| ((v.max(0.0).powf(1.0 / 2.2) / 2.0).min(1.0) * 255.0).round() as u8)
}

/// `r g b strength`, as lamps are written in a map.
fn lamp(numbers: &[f32]) -> V3 {
    let get = |i: usize| numbers.get(i).copied().unwrap_or(255.0) / 255.0;
    [0, 1, 2].map(|i| get(i).max(0.0).powf(2.2) * get(3).max(0.0))
}

struct Sun {
    /// The way the light travels, in map axes.
    dir: V3,
    color: V3,
}

struct SkyRoom {
    origin: V3,
    scale: f32,
    mins: V3,
    maxs: V3,
    entity: usize,
}

struct Viewer {
    /// In map axes.
    eye: V3,
    /// Every camera's place and direction, the main one first.
    lines: Vec<[V3; 2]>,
    clusters: Vec<bool>,
    /// Screen pixels one unit covers at a distance of one.
    pixels: f32,
}

impl Viewer {
    fn new(bsp: &Bsp, cameras: &[Camera]) -> Self {
        let mut near = vec![false; bsp.clusters()];
        let step = |i: i32| i as f32 * REACH / 3.0;
        for x in -3..=3 {
            for z in -3..=3 {
                if x * x + z * z > 9 {
                    continue;
                }
                for y in [-0.8, 0.0, 1.5] {
                    for camera in cameras {
                        let p = add(camera.pos, [step(x), y, step(z)]);
                        if let Some(c) = bsp.cluster_at(to_map(p)).and_then(|c| near.get_mut(c)) {
                            *c = true;
                        }
                    }
                }
            }
        }
        // A camera outside the map's rooms, or a map without this data, sees everything.
        let known = near.iter().any(|&c| c);
        let mut clusters = vec![!known; near.len()];
        for (c, _) in near.iter().enumerate().filter(|(_, &on)| on) {
            clusters[c] = true;
            bsp.mark_visible(c, &mut clusters);
        }
        let fov = cameras.first().map_or(60.0, |c| c.fov);
        let half = (fov.clamp(5.0, 150.0) / 2.0).to_radians();
        let lines: Vec<[V3; 2]> = cameras
            .iter()
            .map(|c| (to_map(c.pos), to_map(c.target)))
            .map(|(eye, target)| [eye, unit(sub(target, eye))])
            .collect();
        Self {
            eye: lines.first().map_or([0.0; 3], |l| l[0]),
            lines,
            clusters,
            pixels: SCREEN / 2.0 / half.tan(),
        }
    }

    fn cluster(&self, c: i32) -> bool {
        self.clusters.is_empty()
            || usize::try_from(c).is_ok_and(|c| self.clusters.get(c).copied().unwrap_or(false))
    }

    fn ahead(&self, center: V3, radius: f32) -> bool {
        let close = radius + REACH / SCALE;
        self.lines.iter().enumerate().any(|(i, [eye, dir])| {
            let to = sub(center, *eye);
            let far = length(to);
            if far <= close {
                return true;
            }
            let angle = (dot(to, *dir) / far).clamp(-1.0, 1.0).acos();
            angle <= if i == 0 { HALF_VIEW } else { HALF_CLOSE } + (close / far).asin()
        })
    }
}

fn bounds(points: &[V3]) -> (V3, f32) {
    let edge = |pick: fn(f32, f32) -> f32, from: f32| {
        [0, 1, 2].map(|i| points.iter().fold(from, |m, p| pick(m, p[i])))
    };
    let (low, high) = (edge(f32::min, f32::MAX), edge(f32::max, f32::MIN));
    (mix(low, high, 0.5), length(sub(high, low)) / 2.0)
}

struct Placed<'p> {
    model: &'p str,
    origin: V3,
    angles: V3,
    skin: usize,
    scale: f32,
    /// Where the map says to measure its light.
    light_at: Option<V3>,
    baked: Option<Vec<u8>>,
    fade: Option<f32>,
    /// Even light, for small rocks.
    even: Option<V3>,
    cover: bool,
}

struct Builder<'a> {
    bsp: &'a Bsp<'a>,
    /// The game's files with the map's own materials on top.
    files: GameFiles,
    map: &'a str,
    viewer: Viewer,
    sky: Option<SkyRoom>,
    sun: Sun,
    looks: Vec<Look>,
    /// The game's name of a material and whether it is on a model, to its look.
    known: HashMap<(String, bool), Option<usize>>,
    models: HashMap<String, Option<Model>>,
    model_looks: HashMap<(String, usize, usize), Option<usize>>,
    meshes: BTreeMap<Key, Mesh>,
    light: Light,
    cubes: Vec<String>,
    waters: Vec<[f32; 2]>,
    /// Sizes of the pictures that marks and glows take theirs from.
    sizes: HashMap<String, Option<[f32; 2]>>,
    indices: usize,
    effort: AtomicUsize,
    /// Bytes that the shapes of more models may take.
    room_for_models: AtomicUsize,
}

/// Reads the place called `id` out of its map.
pub fn build(files: &GameFiles, id: &str) -> Result<Vec<u8>, String> {
    let place = PLACES
        .iter()
        .find(|p| p.id == id)
        .ok_or("This place does not exist.")?;
    build_place(files, place)
}

pub fn build_place(files: &GameFiles, place: &Place) -> Result<Vec<u8>, String> {
    let raw = files
        .read(&format!("maps/{}.bsp", place.map))
        .ok_or_else(|| format!("{} is not installed.", place.map))?;
    let bsp = Bsp::parse(&raw)?;
    Builder::new(files, &bsp, place).finish(place)
}

impl<'a> Builder<'a> {
    fn new(files: &GameFiles, bsp: &'a Bsp<'a>, place: &'a Place) -> Self {
        // Materials are small and looked up by several names, so those are
        // opened up front; pictures and light only when something needs them.
        let mut left = MAX_MATERIALS_BYTES;
        let names: Vec<&str> = bsp
            .pak
            .names()
            .filter(|(n, size)| n.ends_with(".vmt") && *size <= material::MAX_BYTES)
            .map_while(|(n, size)| {
                left = left.checked_sub(size)?;
                Some(n)
            })
            .collect();
        let texts = spread(&names, |n| bsp.pak.read(n));
        let mut files = files.clone();
        files.put_memory_first(
            names
                .iter()
                .zip(texts)
                .filter_map(|(n, t)| Some(((*n).to_string(), t?)))
                .collect(),
        );
        let find = |class: &str| bsp.entities.iter().position(|e| e.class() == class);
        let sky = find("sky_camera").and_then(|entity| {
            let e = &bsp.entities[entity];
            let origin = e.vector("origin")?;
            let area = bsp.leaves.get(bsp.leaf_at(origin)?)?.area;
            let rooms = bsp
                .leaves
                .iter()
                .filter(|l| l.area == area && !l.solid && l.cluster >= 0);
            let (mut mins, mut maxs) = ([f32::MAX; 3], [f32::MIN; 3]);
            for l in rooms {
                mins = [0, 1, 2].map(|i| mins[i].min(l.mins[i] - 1.0));
                maxs = [0, 1, 2].map(|i| maxs[i].max(l.maxs[i] + 1.0));
            }
            Some(SkyRoom {
                origin,
                scale: e.number("scale", 16.0).clamp(0.01, 1000.0),
                mins,
                maxs,
                entity,
            })
        });
        let sun = find("light_environment").map(|i| &bsp.entities[i]);
        let sun = sun.map_or(
            Sun {
                dir: [0.0, 0.0, -1.0],
                color: [0.0; 3],
            },
            |e| {
                let angles = e.vector("angles").unwrap_or_default();
                let (sp, cp) = e.number("pitch", angles[0]).to_radians().sin_cos();
                let (sy, cy) = angles[1].to_radians().sin_cos();
                Sun {
                    dir: [cy * cp, sy * cp, sp],
                    color: lamp(&e.numbers("_light")),
                }
            },
        );
        Self {
            bsp,
            files,
            map: place.map,
            viewer: Viewer::new(bsp, &cameras(place)),
            sky,
            sun,
            looks: Vec::new(),
            known: HashMap::new(),
            models: HashMap::new(),
            model_looks: HashMap::new(),
            meshes: BTreeMap::new(),
            light: Light::default(),
            cubes: Vec::new(),
            waters: Vec::new(),
            sizes: HashMap::new(),
            indices: 0,
            effort: AtomicUsize::new(0),
            room_for_models: AtomicUsize::new(MAX_MODEL_BYTES),
        }
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        self.bsp.pak.read(path).or_else(|| self.files.read(path))
    }

    fn room(&self, p: V3) -> Room {
        let inside = self
            .sky
            .as_ref()
            .is_some_and(|s| (0..3).all(|i| p[i] >= s.mins[i] && p[i] <= s.maxs[i]));
        if inside {
            Room::Sky
        } else {
            Room::World
        }
    }

    /// Where a map point ends up, still in map axes and units.
    fn settle(&self, room: Room, p: V3) -> V3 {
        match (&self.sky, room) {
            (Some(s), Room::Sky) => mul(sub(p, s.origin), s.scale),
            _ => p,
        }
    }

    fn scene(&self, room: Room, p: V3) -> V3 {
        turned(mul(self.settle(room, p), SCALE)).map(|v| v.clamp(-MAX_BOUND, MAX_BOUND))
    }

    fn ahead(&self, room: Room, center: V3, radius: f32) -> bool {
        let grown = match (&self.sky, room) {
            (Some(s), Room::Sky) => radius * s.scale,
            _ => radius,
        };
        self.viewer.ahead(self.settle(room, center), grown)
    }

    fn look(&mut self, name: &str, model: bool) -> Option<usize> {
        if let Some(found) = self.known.get(&(name.to_string(), model)) {
            return *found;
        }
        // Maps carry a copy of a material per reflection; those draw as one.
        let look = look::read(&self.files, name, model).and_then(|mut look| {
            if let Some(name) = plain_name(&look.name, self.map) {
                look.name = name;
            }
            let same = self.looks.iter().position(|l| *l == look);
            same.or_else(|| {
                (self.looks.len() < MAX_LOOKS).then(|| {
                    self.looks.push(look);
                    self.looks.len() - 1
                })
            })
        });
        self.known.insert((name.to_string(), model), look);
        look
    }

    /// The surroundings a surface reflects: the ones its material names, or the closest.
    fn cube(&mut self, look: usize, at: V3) -> Option<usize> {
        let env = self.looks[look].env.as_ref()?;
        let path = env
            .cube
            .clone()
            .filter(|p| p.contains("/cubemaps/") || self.find_cube(p).is_some())
            .or_else(|| {
                let far = |c: &[i32; 3]| length(sub(c.map(|v| v as f32), at));
                let near = self
                    .bsp
                    .cubemaps
                    .iter()
                    .min_by(|a, b| far(a).total_cmp(&far(b)))?;
                let [x, y, z] = near;
                Some(format!("materials/maps/{}/c{x}_{y}_{z}.vtf", self.map))
            })?;
        let path = self.find_cube(&path)?;
        Some(match self.cubes.iter().position(|c| *c == path) {
            Some(i) => i,
            None => {
                self.cubes.push(path);
                self.cubes.len() - 1
            }
        })
    }

    fn find_cube(&self, path: &str) -> Option<String> {
        let base = path.strip_suffix(".vtf")?;
        [format!("{base}.hdr.vtf"), path.to_string()]
            .into_iter()
            .find(|p| self.bsp.pak.has(p) || self.files.exists(p))
    }

    fn mesh(&mut self, key: Key) -> &mut Mesh {
        self.meshes.entry(key).or_default()
    }

    fn full(&self) -> bool {
        self.indices > MAX_TRIANGLE_NUMBERS || self.effort.load(Ordering::Relaxed) > MAX_EFFORT
    }

    /// Damaged maps list the same few things over and over without drawing any.
    fn spend(&self, effort: usize) {
        self.effort.fetch_add(effort, Ordering::Relaxed);
    }

    fn face(&mut self, face: &Face, moved: Option<(&[V3; 3], V3)>) {
        let bsp = self.bsp;
        let Some((info, material)) = bsp.material_of(face.texinfo) else {
            return;
        };
        if info.flags & SURF_HIDDEN != 0 || tool(&material.name) || self.full() {
            return;
        }
        let grid = face.disp.and_then(|_| bsp.grid(face));
        if face.disp.is_some() && grid.is_none() {
            return;
        }
        let points = match &grid {
            Some(g) => g.points.clone(),
            None => bsp.polygon(face),
        };
        self.spend(1 + points.len());
        if points.len() < 3 {
            return;
        }
        let (center, _) = bounds(&points);
        let room = self.room(center);
        let place = |p: V3| match moved {
            Some((r, by)) => add(rotate(r, p), by),
            None => p,
        };
        let world: Vec<V3> = points.iter().map(|&p| place(p)).collect();
        let (center, radius) = bounds(&world);
        if !self.ahead(room, center, radius) {
            return;
        }
        if grid.is_some() && room == Room::World {
            // Sculpted ground is not listed in the rooms it is seen from.
            let seen = world.iter().step_by(7).any(|&p| {
                [6.0, 40.0].iter().any(|&up| {
                    bsp.cluster_at(add(p, [0.0, 0.0, up]))
                        .is_some_and(|c| self.viewer.cluster(c as i32))
                })
            });
            if !seen && !self.viewer.clusters.is_empty() {
                return;
            }
        }
        let Some(look) = self.look(&material.name, false) else {
            return;
        };
        let l = &self.looks[look];
        if l.sprite || (l.map.is_none() && l.water.is_none()) {
            return;
        }
        let (unlit, blends, water) = (l.unlit, l.map2.is_some(), l.water.is_some());
        let shaped = l.normal_map.is_some();
        let want_normals = shaped || l.env.is_some();
        if water && bsp.normal(face)[2] < 0.5 {
            return;
        }
        let bumped = shaped && info.flags & SURF_BUMPLIGHT != 0;
        let mut patch = None;
        let mut kind = Kind::Unlit;
        let mut has_bumps = false;
        if !unlit {
            if bumped {
                patch = self.light.patch(bsp, face, true);
                has_bumps = patch.is_some();
            }
            patch = patch.or_else(|| self.light.patch(bsp, face, false));
            if patch.is_some() {
                kind = Kind::Light;
            }
        }
        let mut key = Key {
            cube: self.cube(look, center),
            bumped: has_bumps,
            ..Key::new(room, kind, look)
        };
        if water {
            let body = self.body(center[2]);
            key.water = Some(body);
        }
        let flat = grid.as_ref().map_or(&points, |g| &g.flat);
        let project = |rows: &[[f32; 4]; 2], p: V3| rows.map(|r| dot([r[0], r[1], r[2]], p) + r[3]);
        let mut uvs: Vec<[f32; 2]> = flat
            .iter()
            .map(|&p| {
                let [u, v] = project(&info.texture, p);
                [u / material.size[0], v / material.size[1]]
            })
            .collect();
        // Large offsets would cost precision; whole repeats change nothing.
        let n = uvs.len() as f32;
        let middle = [0, 1].map(|i| (uvs.iter().map(|u| u[i]).sum::<f32>() / n).round());
        let look = &self.looks[look];
        for uv in &mut uvs {
            *uv = look.shifted([uv[0] - middle[0], uv[1] - middle[1]]);
        }
        let second: Vec<[f32; 2]> = match &grid {
            Some(g) => (0..flat.len())
                .map(|i| {
                    let [a, b] = g.at(i);
                    [
                        b * (face.light_size[0] - 1) as f32 + 0.5,
                        a * (face.light_size[1] - 1) as f32 + 0.5,
                    ]
                })
                .collect(),
            None => flat
                .iter()
                .map(|&p| {
                    let at = project(&info.light, p);
                    [0, 1].map(|i| {
                        (at[i] - face.light_mins[i]).clamp(0.0, (face.light_size[i] - 1) as f32)
                            + 0.5
                    })
                })
                .collect(),
        };
        let triangles = grid.as_ref().map(|g| g.triangles());
        let mut normals = Vec::new();
        if want_normals {
            let face_normal = place_normal(moved.map(|m| m.0), bsp.normal(face));
            normals = match &triangles {
                Some(t) => smooth(&world, t),
                None => vec![face_normal; world.len()],
            };
        }
        let world: Vec<V3> = world.iter().map(|&p| self.scene(room, p)).collect();
        let mesh = self.mesh(key);
        let first = mesh.start();
        let count = world.len();
        mesh.points.extend(world);
        mesh.uvs.extend(uvs);
        mesh.normals.extend(normals.into_iter().map(turned));
        if let Some(patch) = patch {
            mesh.second.extend(second);
            mesh.patches.extend(std::iter::repeat_n(patch, count));
        }
        if blends {
            mesh.colors.extend((0..count).map(|i| {
                let alpha = grid.as_ref().map_or(0.0, |g| g.alpha[i]);
                [255, 255, 255, (alpha * 255.0).round() as u8]
            }));
        }
        let before = mesh.triangles.len();
        match triangles {
            Some(t) => mesh
                .triangles
                .extend(t.into_iter().flatten().map(|i| i + first)),
            None => mesh.fan(first, count as u32),
        }
        let added = mesh.triangles.len() - before;
        self.indices += added;
    }

    /// Which body of water a surface belongs to.
    fn body(&mut self, height: f32) -> usize {
        self.spend(self.bsp.water.len() + self.waters.len());
        let bed = self
            .bsp
            .water
            .iter()
            .filter(|w| (w[0] - height).abs() < 4.0)
            .map(|w| w[1])
            .fold(height, f32::min);
        let body = [height, bed];
        let same = self.waters.iter().position(|w| (w[0] - height).abs() < 1.0);
        same.unwrap_or_else(|| {
            self.waters.push(body);
            self.waters.len() - 1
        })
    }

    fn world(&mut self) {
        let bsp = self.bsp;
        let mut seen = vec![self.viewer.clusters.is_empty(); bsp.faces.len()];
        for leaf in &bsp.leaves {
            if self.full() {
                break;
            }
            if leaf.cluster >= 0 && self.viewer.cluster(leaf.cluster) {
                let to = leaf.first_face.saturating_add(leaf.faces);
                let list = bsp.leaf_faces.get(leaf.first_face..to);
                self.spend(leaf.faces);
                for &f in list.unwrap_or_default() {
                    if let Some(s) = seen.get_mut(usize::from(f)) {
                        *s = true;
                    }
                }
            }
        }
        for i in bsp.faces_of(0) {
            let face = &bsp.faces[i];
            let far = || {
                let first = bsp.polygon(face).first().copied();
                first.is_some_and(|p| self.room(p) == Room::Sky)
            };
            if seen[i] || face.disp.is_some() || far() {
                self.face(face, None);
            }
        }
        for e in &bsp.entities {
            if !BRUSHES.contains(&e.class()) || hidden(e) || self.full() {
                continue;
            }
            let model = e.text("model").and_then(|m| m.strip_prefix('*'));
            let Some(model) = model.and_then(|m| m.parse::<usize>().ok()) else {
                continue;
            };
            let turn = rotation(e.vector("angles").unwrap_or_default());
            let by = e.vector("origin").unwrap_or_default();
            self.spend(bsp.faces_of(model).len());
            for i in bsp.faces_of(model) {
                self.face(&bsp.faces[i], Some((&turn, by)));
            }
        }
    }

    fn props(&mut self) {
        let bsp = self.bsp;
        let mut list: Vec<Placed> = Vec::new();
        let baked: Vec<_> = bsp
            .props
            .iter()
            .filter(|p| p.flags & 4 == 0 && self.prop_seen(p))
            .collect();
        let light = spread(&baked, |p| bsp.pak.read(&format!("sp_{}.vhv", p.index)));
        for (p, baked) in baked.iter().zip(light) {
            let Some(model) = bsp.prop_models.get(p.model) else {
                continue;
            };
            // Some fade by their size on the screen instead of by distance.
            let fades = p.flags & 1 != 0 && p.flags & 0x20 == 0 && p.fade[1] > 0.0;
            let scale = if p.fade_scale > 0.0 {
                p.fade_scale
            } else {
                1.0
            };
            list.push(Placed {
                model,
                origin: p.origin,
                angles: p.angles,
                skin: p.skin,
                scale: 1.0,
                light_at: (p.flags & 2 != 0).then_some(p.light_origin),
                baked,
                fade: fades.then_some(p.fade[1] / scale),
                even: None,
                cover: false,
            });
        }
        for e in &bsp.entities {
            let model = e.text("model").filter(|m| m.ends_with(".mdl"));
            let (Some(model), Some(origin)) = (model, e.vector("origin")) else {
                continue;
            };
            if !PROPS.contains(&e.class()) || hidden(e) {
                continue;
            }
            let fade = e.number("fademaxdist", 0.0);
            list.push(Placed {
                model,
                origin,
                angles: e.vector("angles").unwrap_or_default(),
                skin: e.number("skin", 0.0).max(0.0) as usize,
                scale: e.number("modelscale", 1.0).clamp(0.01, 100.0),
                light_at: None,
                baked: None,
                fade: (fade > 0.0).then_some(fade),
                even: None,
                cover: false,
            });
        }
        list.extend(self.rocks());
        self.place_all(list);
    }

    fn prop_seen(&self, p: &super::bsp::Prop) -> bool {
        if self.room(p.origin) == Room::Sky {
            return true;
        }
        if self.full() {
            return false;
        }
        self.spend(p.leaves);
        let leaves = self
            .bsp
            .prop_leaves
            .get(p.first_leaf..p.first_leaf.saturating_add(p.leaves));
        leaves.unwrap_or_default().iter().any(|&l| {
            let leaf = self.bsp.leaves.get(usize::from(l));
            leaf.is_some_and(|l| l.cluster >= 0 && self.viewer.cluster(l.cluster))
        })
    }

    fn place_all(&mut self, list: Vec<Placed>) {
        let mut paths: Vec<String> = list.iter().map(|p| p.model.to_lowercase()).collect();
        paths.sort_unstable();
        paths.dedup();
        paths.retain(|p| !self.models.contains_key(p));
        let read = spread(&paths, |p| {
            Model::read(&self.files, p, |path| self.bsp.pak.read(path))
        });
        self.models.extend(paths.into_iter().zip(read));
        let models = std::mem::take(&mut self.models);

        let mut jobs = Vec::new();
        for p in &list {
            let path = p.model.to_lowercase();
            let Some(Some(model)) = models.get(&path) else {
                continue;
            };
            let turn = rotation(p.angles);
            let center = mul(mix(model.mins, model.maxs, 0.5), p.scale);
            let center = add(rotate(&turn, center), p.origin);
            let radius = length(sub(model.maxs, model.mins)) / 2.0 * p.scale;
            let room = self.room(add(p.origin, [1e-3; 3]));
            if !self.ahead(room, center, radius) {
                continue;
            }
            let far = length(sub(self.settle(room, p.origin), self.viewer.eye));
            if p.fade.is_some_and(|f| far - REACH / SCALE > f) {
                continue;
            }
            let grown = match (&self.sky, room) {
                (Some(s), Room::Sky) => s.scale,
                _ => p.scale,
            };
            let near = (far - REACH / SCALE).max(1.0);
            let mut high = model.level_for(self.viewer.pixels * grown / near);
            let mut low = model.last_level().max(high);
            if let Some(raw) = &p.baked {
                // Light is baked for some levels only.
                let has = |k: usize| model::has_level(raw, k);
                high = (0..=high).rev().find(|&k| has(k)).unwrap_or(high);
                low = (high..=low).rev().find(|&k| has(k)).unwrap_or(high);
            }
            jobs.push((p, path, model, turn, room, high, low));
        }
        let mut levels: Vec<(&Model, usize)> = Vec::new();
        let mut listed: HashSet<(&str, usize)> = HashSet::new();
        for (_, path, model, _, _, high, low) in &jobs {
            for k in [*high, *low] {
                if listed.insert((path, k)) {
                    levels.push((model, k));
                }
            }
        }
        spread(&levels, |(m, k)| m.level(*k, &self.room_for_models).len());
        for (p, path, model, turn, room, high, low) in jobs {
            if high == low {
                self.prop(p, &path, model, &turn, room, high, Detail::Always);
            } else {
                self.prop(p, &path, model, &turn, room, high, Detail::High);
                self.prop(p, &path, model, &turn, room, low, Detail::Low);
            }
        }
        self.models = models;
    }

    fn model_look(&mut self, path: &str, model: &Model, skin: usize, mesh: usize) -> Option<usize> {
        let key = (path.to_string(), skin, mesh);
        if let Some(found) = self.model_looks.get(&key) {
            return *found;
        }
        let name = model
            .materials(skin, mesh)
            .find(|n| self.files.exists(&format!("materials/{n}.vmt")));
        let look = name.and_then(|n| self.look(&n, true));
        self.model_looks.insert(key, look);
        look
    }

    #[allow(clippy::too_many_arguments)]
    fn prop(
        &mut self,
        p: &Placed,
        path: &str,
        model: &Model,
        turn: &[V3; 3],
        room: Room,
        level: usize,
        detail: Detail,
    ) {
        let baked = p
            .baked
            .as_ref()
            .map(|raw| model::baked(raw, level))
            .unwrap_or_default();
        let mut ambient = None;
        let meshes = model.level(level, &self.room_for_models);
        for (i, m) in meshes.iter().enumerate() {
            self.spend(1 + m.points.len());
            if !m.shown || m.points.is_empty() || self.full() {
                continue;
            }
            let Some(look) = self.model_look(path, model, p.skin, m.material) else {
                continue;
            };
            let l = &self.looks[look];
            if l.map.is_none() || l.sprite {
                continue;
            }
            let (unlit, want_normals) = (l.unlit, l.env.is_some());
            let colors: Vec<[u8; 3]> = match (baked.get(i), p.even) {
                _ if unlit => vec![[128; 3]; m.points.len()],
                (Some(c), _) if c.len() == m.points.len() => c.clone(),
                (_, Some(even)) => vec![light_byte(even); m.points.len()],
                _ => {
                    let at = p
                        .light_at
                        .unwrap_or_else(|| add(p.origin, rotate(turn, model.light_at)));
                    let (cube, sunny) = *ambient.get_or_insert_with(|| {
                        self.spend(1000);
                        (self.bsp.ambient(at), self.sunny(at))
                    });
                    let normals = m.normals.iter().map(|&n| rotate(turn, n));
                    normals
                        .map(|n| light_byte(self.lit(&cube, sunny, n)))
                        .collect()
                }
            };
            let key = Key {
                cube: self.cube(look, p.origin),
                detail,
                fades: p.fade.is_some(),
                cover: p.cover,
                ..Key::new(room, Kind::Vertex, look)
            };
            let uvs: Vec<[f32; 2]> = m.uvs.iter().map(|&u| self.looks[look].shifted(u)).collect();
            let points: Vec<V3> = m
                .points
                .iter()
                .map(|&v| self.scene(room, add(mul(rotate(turn, v), p.scale), p.origin)))
                .collect();
            let mesh = self.mesh(key);
            let first = mesh.start();
            mesh.points.extend(points);
            mesh.uvs.extend(uvs);
            if want_normals {
                let normals = m.normals.iter().map(|&n| turned(rotate(turn, n)));
                mesh.normals.extend(normals);
            }
            mesh.colors
                .extend(colors.iter().map(|c| [c[0], c[1], c[2], 255]));
            for t in &m.triangles {
                mesh.triangles
                    .extend([t[0] + first, t[2] + first, t[1] + first]);
            }
            if let Some(fade) = p.fade {
                mesh.fades(fade * SCALE);
            }
            self.indices += m.triangles.len() * 3;
        }
    }

    fn sunny(&self, at: V3) -> bool {
        self.bsp.sees_sky(at, mul(self.sun.dir, -1.0))
    }

    fn lit(&self, cube: &[V3; 6], sunny: bool, normal: V3) -> V3 {
        let mut out = [0.0; 3];
        for (i, n) in normal.iter().enumerate() {
            let side = cube[2 * i + usize::from(*n < 0.0)];
            out = add(out, mul(side, n * n));
        }
        if sunny {
            let facing = (-dot(normal, self.sun.dir)).max(0.0);
            out = add(out, mul(self.sun.color, facing));
        }
        out
    }

    fn finish(mut self, place: &Place) -> Result<Vec<u8>, String> {
        self.world();
        self.overlays();
        self.decals();
        self.props();
        self.grass();
        self.glows();
        self.ropes();
        if self.meshes.is_empty() {
            return Err("There is nothing to draw at this place.".into());
        }
        let bsp = self.bsp;
        let mut pack = Pack::new();
        let left = AtomicUsize::new(MAX_CUBE_BYTES);
        let (sheets, cubes) = std::thread::scope(|scope| {
            let cubes = scope.spawn(|| {
                spread(&self.cubes, |c| {
                    cube::read(&self.read(c)?).filter(|c| take(&left, c.bytes()))
                })
            });
            let sheets = spread(&[false, true], |&bumped| self.light.sheet(bsp, bumped));
            (sheets, cubes.join().unwrap_or_default())
        });
        for (sheet, name) in sheets.iter().zip(["lightmap", "bumpLightmap"]) {
            if let Some(sheet) = sheet {
                let number = pack.texture(&sheet.texture);
                pack.extras.insert(name.into(), number.into());
            }
        }
        let mut cube_numbers = Vec::new();
        let mut packed = Vec::new();
        for cube in &cubes {
            cube_numbers.push(cube.as_ref().map(|c| {
                let faces: Vec<Vec<usize>> = c
                    .faces
                    .iter()
                    .map(|levels| levels.iter().map(|l| pack.view(l, None)).collect())
                    .collect();
                packed.push(json!({ "size": c.size, "faces": faces }));
                packed.len() - 1
            }));
        }
        pack.extras.insert("cubes".into(), packed.into());

        let cameras = cameras(place);
        let mut seen = self.seen(&cameras);
        if self.waters.is_empty() {
            // Only a reflection could show the rest.
            let keep: Vec<bool> = seen
                .iter()
                .zip(self.meshes.keys())
                .map(|(s, key)| key.kind == Kind::Card || s.contains(&true))
                .collect();
            let (mut a, mut b) = (keep.iter(), keep.iter());
            seen.retain(|_| a.next() == Some(&true));
            self.meshes.retain(|_, _| b.next() == Some(&true));
        }
        let textures = self.textures(&mut pack, &place.camera, &seen);
        let mut rooms: BTreeMap<Room, Vec<usize>> = BTreeMap::new();
        for ((key, mesh), seen) in self.meshes.iter().zip(&seen) {
            let look = &self.looks[key.look];
            let numbers = Numbers {
                textures: &textures,
                cubes: &cube_numbers,
            };
            let Some(material) = self.material(key, mesh, look, &numbers) else {
                continue;
            };
            let node = write_mesh(&mut pack, key, mesh, look, material, &sheets);
            if key.kind != Kind::Card && !seen.contains(&true) {
                pack.nodes[node]["extras"]["unseen"] = true.into();
            }
            rooms.entry(key.room).or_default().push(node);
        }
        if rooms.is_empty() {
            return Err("There is nothing to draw at this place.".into());
        }
        let mut roots = Vec::new();
        let mut root = |pack: &mut Pack, name: &str, children: Vec<usize>| {
            pack.nodes
                .push(json!({ "name": name, "children": children }));
            roots.push(pack.nodes.len() - 1);
        };
        for (room, children) in rooms {
            let name = if room == Room::World { "world" } else { "sky" };
            root(&mut pack, name, children);
        }
        let sky = self.flat_sky(&mut pack);
        if !sky.is_empty() {
            root(&mut pack, "sky2d", sky);
        }
        pack.extras.insert("meta".into(), self.meta(place));
        Ok(pack.finish(&roots))
    }

    /// Which triangles of each mesh show up from about where the camera is.
    fn seen(&self, cameras: &[Camera]) -> Vec<Vec<bool>> {
        let shapes: Vec<Shape> = self
            .meshes
            .iter()
            .map(|(key, mesh)| {
                let look = &self.looks[key.look];
                let clear = look.translucent || look.additive || look.alphatest.is_some();
                let flat = matches!(key.kind, Kind::Card | Kind::Over);
                Shape {
                    points: &mesh.points,
                    triangles: &mesh.triangles,
                    solid: !clear && !flat && key.detail != Detail::Low,
                    behind: key.room == Room::Sky,
                }
            })
            .collect();
        sight::seen(&shapes, cameras, REACH / 2.0)
    }

    /// Reads every texture in use once, no larger than the screen can show.
    fn textures(
        &self,
        pack: &mut Pack,
        camera: &Camera,
        seen: &[Vec<bool>],
    ) -> HashMap<String, usize> {
        let mut wanted: BTreeMap<String, (f32, bool)> = BTreeMap::new();
        for ((key, mesh), seen) in self.meshes.iter().zip(seen) {
            let look = &self.looks[key.look];
            let need = match key.kind {
                Kind::Card => 1024.0,
                _ => mesh.stretch(seen, camera.pos, self.viewer.pixels, REACH / 3.0),
            };
            let mut want = |path: &Option<String>, need: f32, plain: bool| {
                if let Some(path) = path {
                    let now = wanted.entry(path.clone()).or_insert((0.0, true));
                    *now = (now.0.max(need), now.1 && plain);
                }
            };
            want(&look.map, need, false);
            want(&look.map2, need, false);
            want(&look.env_map, need / 2.0, false);
            if key.kind != Kind::Over {
                want(
                    &look.detail_map,
                    (need / look.detail[0].max(0.01)).min(1024.0),
                    false,
                );
                want(&look.blend_map, 512.0, false);
            }
            if key.kind != Kind::Over || look.env.is_some() {
                want(&look.normal_map, need / 2.0, true);
            }
        }
        let list: Vec<(String, f32, bool)> = wanted
            .into_iter()
            .map(|(path, (need, bump))| (path, need, bump))
            .collect();
        let left = AtomicUsize::new(MAX_TEXTURE_BYTES);
        let read: Vec<Option<Texture>> = spread(&list, |(path, need, bump)| {
            // Up to twice as large on the screen as in the file still looks sharp.
            let mut side = ((need * 0.5).clamp(128.0, MAX_TEXTURE as f32) as u32)
                .next_power_of_two()
                .min(MAX_TEXTURE);
            let bytes = self.read(path)?;
            let mut made = texture::read(&bytes, side, 0).ok()?;
            // Uncompressed bumps cost four times as much as they show.
            while *bump && made.format == texture::Format::Rgba8 && side > 256 {
                side /= 2;
                made = texture::read(&bytes, side, 0).ok()?;
            }
            take(&left, made.mips.iter().map(Vec::len).sum()).then_some(made)
        });
        let mut numbers = HashMap::new();
        for ((path, ..), made) in list.into_iter().zip(read) {
            if let Some(made) = made {
                numbers.insert(path, pack.texture(&made));
            }
        }
        numbers
    }

    fn material(&self, key: &Key, mesh: &Mesh, look: &Look, numbers: &Numbers) -> Option<Value> {
        let mut x = look.extras();
        x.insert("kind".into(), key.kind.name().into());
        let mut put = |name: &str, path: &Option<String>| {
            let number = path.as_ref().and_then(|p| numbers.textures.get(p)).copied();
            if let Some(number) = number {
                x.insert(name.into(), number.into());
            }
            number.is_some()
        };
        if !put("map", &look.map) && look.water.is_none() {
            return None;
        }
        let over = key.kind == Kind::Over;
        let blend = put("map2", &look.map2) && !mesh.colors.is_empty();
        let blendmod = blend && put("blendMap", &look.blend_map);
        let detail = !over && put("detailMap", &look.detail_map);
        let bump = put("normalMap", &look.normal_map);
        put("envMap", &look.env_map);
        for (name, on) in [
            ("blend", blend),
            ("blendmod", blendmod),
            ("bumplight", key.bumped && bump),
            ("ssbump", look.ssbump && bump),
        ] {
            if on {
                x.insert(name.into(), true.into());
            }
        }
        if detail {
            x.insert("detail".into(), json!(look.detail));
        }
        let cube = key
            .cube
            .and_then(|c| numbers.cubes.get(c).copied().flatten());
        if let (Some(env), Some(cube)) = (&look.env, cube) {
            x.insert(
                "env".into(),
                json!({
                    "cube": cube,
                    "tint": env.tint,
                    "mask": env.mask,
                    "contrast": env.contrast,
                    "saturation": env.saturation,
                    "fresnel": env.fresnel,
                }),
            );
        }
        if let (Some(water), Some(body)) = (&look.water, key.water) {
            let [top, bed] = self.waters[body].map(|h| self.scene(key.room, [0.0, 0.0, h])[1]);
            x.insert("level".into(), json!(top));
            x.insert(
                "water".into(),
                json!({
                    "color": water.color,
                    "start": water.start,
                    "end": water.end,
                    "refract": water.refract,
                    "reflect": water.reflect,
                    "cheap": water.cheap,
                    "depth": top - bed,
                    "tint": water.tint,
                    "scale": water.scale,
                }),
            );
        }
        self.card_extras(key, &mut x);
        let mut out = json!({ "name": look.name, "extras": x });
        if look.double || key.kind == Kind::Card {
            out["doubleSided"] = true.into();
        }
        Some(out)
    }

    fn meta(&self, place: &Place) -> Value {
        let fog = |e: Option<&Entity>| {
            let e = e.filter(|e| e.number("fogenable", 0.0) == 1.0)?;
            let color = e.vector("fogcolor").unwrap_or_default();
            let far = |key| e.number(key, 0.0) * SCALE;
            let most = e.number("fogmaxdensity", 0.0);
            Some(json!({
                "color": color.map(|c| (c / 255.0).max(0.0).powf(2.2)),
                "start": far("fogstart"),
                "end": far("fogend"),
                "max": if most > 0.0 { most } else { 1.0 },
            }))
        };
        let fogs = || {
            let all = self.bsp.entities.iter();
            all.filter(|e| e.class() == "env_fog_controller")
        };
        let main = fogs()
            .find(|e| e.number("spawnflags", 0.0) as i32 & 1 != 0)
            .or_else(|| fogs().next());
        let sky = self.sky.as_ref().map(|s| &self.bsp.entities[s.entity]);
        let chest: Vec<V3> = place
            .spots
            .iter()
            .map(|s| to_map(add(s.pos, [0.0, 1.1, 0.0])))
            .collect();
        let ambient: Vec<[V3; 6]> = chest
            .iter()
            .map(|&p| {
                let [east, west, north, south, up, down] = self.bsp.ambient(p);
                [east, west, up, down, south, north]
            })
            .collect();
        let sunlit: Vec<bool> = chest.iter().map(|&p| self.sunny(p)).collect();
        let camera = json!({
            "pos": place.camera.pos,
            "target": place.camera.target,
            "fov": place.camera.fov,
        });
        let spots: Vec<Value> = place
            .spots
            .iter()
            .map(|s| json!({ "class": s.class, "pos": s.pos, "yaw": s.yaw }))
            .collect();
        let (view, stand) = match place.kind {
            PlaceKind::Team => ("lineup", "spots"),
            PlaceKind::View => ("eye", "eyeSpots"),
        };
        let mut out = json!({
            "id": place.id,
            "name": place.name,
            "map": place.map,
            "kind": place.kind.name(),
            "exposure": 1,
            "fog": fog(main),
            "skyfog": fog(sky),
            "sun": { "dir": turned(mul(self.sun.dir, -1.0)), "color": self.sun.color },
            "camera": camera,
        });
        out[view] = camera;
        out[stand] = spots.into();
        out["ambient"] = json!({ stand: ambient });
        out["sunlit"] = json!({ stand: sunlit });
        out
    }
}

struct Numbers<'n> {
    textures: &'n HashMap<String, usize>,
    cubes: &'n [Option<usize>],
}

/// `maps/<map>/metal/wall_120_-40_8` to `metal/wall`.
fn plain_name(name: &str, map: &str) -> Option<String> {
    let mut rest = name.strip_prefix("maps/")?.strip_prefix(map)?;
    rest = rest.strip_prefix('/')?;
    for _ in 0..3 {
        let (head, tail) = rest.rsplit_once('_')?;
        tail.parse::<i32>().ok()?;
        rest = head;
    }
    Some(rest.to_string())
}

/// Materials the map maker's tools use, and the sky, which is drawn on its own.
fn tool(name: &str) -> bool {
    name.starts_with("tools")
        || name.contains("/tools/")
        || name.starts_with("skybox/")
        || name.contains("/sky_")
}

fn hidden(e: &Entity) -> bool {
    let mode = e.number("rendermode", 0.0);
    e.number("startdisabled", 0.0) == 1.0
        || mode == 10.0
        || (mode != 0.0 && e.number("renderamt", 255.0) == 0.0)
}

fn place_normal(turn: Option<&[V3; 3]>, normal: V3) -> V3 {
    turn.map_or(normal, |t| rotate(t, normal))
}

fn smooth(points: &[V3], triangles: &[[u32; 3]]) -> Vec<V3> {
    let mut out = vec![[0.0; 3]; points.len()];
    for t in triangles {
        let [a, b, c] = t.map(|i| i as usize);
        let n = cross(sub(points[b], points[a]), sub(points[c], points[a]));
        for i in [a, b, c] {
            out[i] = add(out[i], n);
        }
    }
    out.into_iter().map(unit).collect()
}

fn write_mesh(
    pack: &mut Pack,
    key: &Key,
    mesh: &Mesh,
    look: &Look,
    material: Value,
    sheets: &[Option<Sheet>],
) -> usize {
    let mut attributes = Map::new();
    let mut put = |name: &str, number: usize| {
        attributes.insert(name.into(), number.into());
    };
    put("POSITION", pack.floats(&mesh.points, Some(VERTICES)));
    put("TEXCOORD_0", pack.floats(&mesh.uvs, Some(VERTICES)));
    if mesh.normals.len() == mesh.points.len() {
        let normals: Vec<V3> = mesh.normals.iter().map(|&n| unit(n)).collect();
        put("NORMAL", pack.floats(&normals, Some(VERTICES)));
    }
    if key.kind == Kind::Card {
        put("TEXCOORD_1", pack.floats(&mesh.second, Some(VERTICES)));
    } else if let Some(Some(sheet)) = sheets.get(usize::from(key.bumped)) {
        if mesh.patches.len() == mesh.points.len() {
            let (w, h) = (sheet.texture.width as f32, sheet.texture.height as f32);
            let at: Vec<[f32; 2]> = mesh
                .patches
                .iter()
                .zip(&mesh.second)
                .map(|(&p, s)| {
                    let corner = sheet.at[p as usize];
                    [corner[0] + s[0] / w, corner[1] + s[1] / h]
                })
                .collect();
            put("TEXCOORD_1", pack.floats(&at, Some(VERTICES)));
        }
    }
    if mesh.colors.len() == mesh.points.len() {
        put("COLOR_0", pack.bytes4(&mesh.colors, true));
    }
    let indices = pack.indices(&mesh.triangles);
    pack.materials.push(material);
    pack.meshes.push(json!({
        "name": look.name,
        "primitives": [{
            "attributes": attributes,
            "indices": indices,
            "material": pack.materials.len() - 1,
        }],
    }));
    let mut node = json!({ "name": look.name, "mesh": pack.meshes.len() - 1 });
    let mut extras = Map::new();
    match key.detail {
        Detail::Always => {}
        Detail::High => drop(extras.insert("lod".into(), "high".into())),
        Detail::Low => drop(extras.insert("lod".into(), "low".into())),
    }
    if let (Some(fade), Kind::Vertex) = (mesh.fade, key.kind) {
        extras.insert("fade".into(), json!(fade));
    }
    if !extras.is_empty() {
        node["extras"] = extras.into();
    }
    pack.nodes.push(node);
    pack.nodes.len() - 1
}

#[cfg(test)]
mod tests {
    use super::super::bsp::tests::tiny_map;
    use super::*;

    const HERE: Place = Place {
        id: "test",
        name: "Test",
        map: "test",
        kind: PlaceKind::View,
        camera: Camera {
            pos: [0.0, 1.5, 2.0],
            target: [0.0, 0.0, 0.0],
            fov: 60.0,
        },
        spots: &[],
    };

    /// One grey pixel.
    fn grey() -> Vec<u8> {
        let mut b = vec![0u8; 80];
        b[..4].copy_from_slice(b"VTF\0");
        for (at, v) in [
            (4, 7),
            (8, 2),
            (12, 80),
            (16, 1),
            (18, 1),
            (24, 1),
            (56, 1),
            (63, 1),
        ] {
            b[at] = v;
        }
        b[57..61].copy_from_slice(&(-1i32).to_le_bytes());
        b.extend([128, 128, 128, 255]);
        b
    }

    fn build_from(map: Vec<u8>) -> Result<Vec<u8>, String> {
        let mut files = GameFiles::stock(std::path::Path::new("/nowhere"));
        files.put_memory_first(HashMap::from([
            ("maps/test.bsp".to_string(), map),
            (
                "materials/test/floor.vmt".to_string(),
                b"LightmappedGeneric { $basetexture test/floor }".to_vec(),
            ),
            ("materials/test/floor.vtf".to_string(), grey()),
        ]));
        build_place(&files, &HERE)
    }

    fn json_of(pack: &[u8]) -> Value {
        let len = u32::from_le_bytes(pack[12..16].try_into().unwrap()) as usize;
        serde_json::from_slice(&pack[20..20 + len]).unwrap()
    }

    #[test]
    fn a_small_map_becomes_a_pack() {
        let json = json_of(&build_from(tiny_map()).unwrap());
        let scene = &json["scenes"][0];
        assert_eq!(
            json["nodes"][scene["nodes"][0].as_u64().unwrap() as usize]["name"],
            "world"
        );
        assert_eq!(json["materials"][0]["extras"]["kind"], "lm");
        assert_eq!(scene["extras"]["textures"][0]["format"], "rgb9e5");
        assert_eq!(scene["extras"]["lightmap"], 0);
        assert!(scene["extras"]["meta"]["camera"].is_object());
    }

    /// A map with another list in place of its own.
    fn with_lump(mut map: Vec<u8>, number: usize, list: &[u8]) -> Vec<u8> {
        let row = [map.len(), list.len()].map(|v| (v as i32).to_le_bytes());
        map[8 + number * 16..][..8].copy_from_slice(row.as_flattened());
        map.extend(list);
        map
    }

    #[test]
    fn a_map_that_repeats_itself_is_given_up() {
        // Rooms that all list the same faces, as many as one may.
        let rooms = |count: usize| {
            let map = tiny_map();
            let at = u32::from_le_bytes(map[8 + 10 * 16..][..4].try_into().unwrap()) as usize;
            let mut rows = map[at..at + 64].to_vec();
            let mut room = map[at..at + 32].to_vec();
            room[22..24].fill(0xff);
            rows.extend(room.repeat(count));
            with_lump(with_lump(map, 10, &rows), 16, &[0; 2 * 0xffff])
        };
        assert!(build_from(rooms(10)).is_ok());
        assert!(build_from(rooms(MAX_EFFORT / 0xffff + 1)).is_err());
    }

    #[test]
    fn a_missing_or_foreign_map_is_an_error() {
        assert!(build_from(Vec::new()).is_err());
        assert!(build_from(b"VBSP\x14\0\0\0".to_vec()).is_err());
        let files = GameFiles::stock(std::path::Path::new("/nowhere"));
        assert!(build_place(&files, &HERE).is_err());
        assert!(build(&files, "nothing").is_err());
    }

    #[test]
    fn damaged_maps_are_survived() {
        let whole = tiny_map();
        for end in (0..whole.len()).step_by(29) {
            let _ = build_from(whole[..end].to_vec());
        }
        for at in (0..whole.len()).step_by(4) {
            for value in [0u32, 0xffff_ffff, 0x7f7f_ffff] {
                let mut map = whole.clone();
                let to = (at + 4).min(map.len());
                map[at..to].copy_from_slice(&value.to_le_bytes()[..to - at]);
                let _ = build_from(map);
            }
        }
    }
}
