//! One corner of a map with its light, as one pack in the shape of
//! `scene::pack`. Metres, y up; light values are linear.
//!
//! Nodes: `world`, and `sky2d`, a cube to draw around the camera. Everything
//! with the same material is one mesh. Vertices may have:
//! - `TEXCOORD_0`, and `TEXCOORD_1` as the place in the light map;
//! - `TEXCOORD_2`, the second mapping some materials ask for;
//! - `COLOR_0`: rgb is a tint, linear = value^2.2. Alpha is the share of the
//!   second layer, or how much it shines (`paintedGlow`), or its opacity;
//! - `_LIGHT`, on `vl` only: rgb is the light there, linear = (value * 2)^2.2,
//!   alpha the share of the sun that reaches it.
//!
//! Material extras:
//! - `kind`: `lm` (light map), `vl` (light in the vertices), `over` (as `lm`,
//!   lying on another surface), `unlit`, `sky2d`;
//! - `map`, `normalMap` (hemi-octahedral in red and green, roughness in blue);
//! - `mask`: the tint counts by the alpha of `map`; `maskMap`: by its red;
//! - `matrix`: three rows of four that correct the colour before the tint;
//! - `uv`: two rows of three applied to `TEXCOORD_0` for `map`;
//! - `blend`: a second layer, with `map2`, `mask2`, `matrix2`, `uv2`, and
//!   `reveal: { map, second, uv, invert, offset, soft }`;
//! - `window`: glass with a room painted behind it, and the `matrix` for that;
//! - `glowMap` (red) with `glow` (rgb), `paintedGlow`;
//! - `alphatest`, `translucent`, `additive`, `alpha`, `tag`.
//!
//! Scene extras: `lightmap` and `lightdir`, the light from every side and where
//! most of it comes from; `sunmap`, how much of the sun gets there (red);
//! `missing`, the small models and the materials that couldn't be read; and
//! `meta`, see `meta()`.

pub mod bc6h;
mod cull;
mod light;
mod model;
mod picture;
mod room;
mod shrink;
mod surface;
mod thin;
mod world;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::{json, Map, Value};

use super::places::{Camera, Duel, Kind, Place, Spot, PLACES};
use crate::deadlock::hideout::kv::floats;
use crate::scene::bsp::{add, cross, dot, length, mul, rows, spread, sub, unit, work_alone, V3};
use crate::scene::files::GameFiles;
use crate::scene::pack::{Pack, VERTICES};
use crate::scene::place::sight;
use crate::scene::places::Camera as Eye;
use crate::scene::texture::{Format, Texture};
use crate::scene::SCALE;
use cull::Look;
use light::{Baked, Cube, Probes};
use model::{Budget, Model, Part};
use picture::Picture;
use surface::{linear, sane, Mix, Surface};
use world::{axes, metres, moved, turned, Affine, Entity, Placed};

/// Triangles that are kept or dropped together.
const CLUSTER: usize = 16;
/// Models that are unpacked at once.
const TOGETHER: usize = 64;
/// What is this close to the way to a hero may matter to where they stand.
const ROOM: V3 = [2.0, 4.0, 2.0];
/// Parts with fewer triangles are left as they are.
const THIN: usize = 32;
/// Smaller things than this share of the picture's height are left out.
const SPECK: f32 = 0.004;
const FAR: f32 = 1200.0;
/// No map reaches this far, in metres.
const LIMIT: f32 = 10_000.0;
const MAX_PICTURE: u32 = 1024;

/// More than any map needs.
#[derive(Clone, Copy)]
struct Limits {
    items: usize,
    corners: usize,
    triangles: usize,
    texture_bytes: usize,
    model_bytes: usize,
    calls: usize,
    volumes: usize,
}

const LIMITS: Limits = Limits {
    items: 100_000,
    corners: 12 << 20,
    triangles: 8 << 20,
    texture_bytes: 160 << 20,
    model_bytes: 3 << 29,
    calls: 1 << 20,
    volumes: 2048,
};
/// Past a limit there is no place at all, rather than one with walls missing.
const TOO_LARGE: &str = "This map is too large to show.";
const DAMAGED: &str = "A part of this map can't be read.";
/// Smaller things than this, in metres, are left out when they can't be read.
const TRIFLE: f32 = 0.6;
const MAX_MISSING: usize = 5;
/// How often the light map may be read over.
const MAX_LIGHT: u64 = 8;
/// The share of a view that may lack its materials.
const MAX_PLAIN: f32 = 0.2;
/// How far the front camera opens for the tallest heroes, in degrees.
const WIDEST: f32 = 46.0;
/// Where the camera over the shoulder usually is: metres back, to the right and up.
const SHOULDER: V3 = [2.4, 0.82, 1.78];
/// The same for the smallest, the tallest and the broadest heroes.
const SHOULDERS: [V3; 3] = [[1.97, 0.67, 1.25], [3.2, 1.5, 2.67], [3.12, 2.6, 2.67]];
/// The widest view of the game's settings, with the margin `sight` adds.
const WIDE_SHOULDER: f32 = 84.0;
/// Turned this far to both sides, a camera sees what the widest screens show.
const ASIDE: f32 = 10.0;
/// Textures have to be sharper up to here, in metres.
const CLOSE: f32 = 10.0;
/// Height of the picture that textures have to be sharp for.
const TALL: f32 = 1200.0;

/// The error of a build that `Pace::Stop` ended.
pub const STOPPED: &str = "Stopped.";

/// How a build goes on.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Pace {
    Full,
    /// With one thread, leaving the rest of the computer alone.
    Quiet,
    /// Not at all: it ends with an error.
    Stop,
}

/// `pace` is asked now and then, so a build can be hurried or stopped.
pub fn build(files: &GameFiles, id: &str, pace: &dyn Fn() -> Pace) -> Result<Vec<u8>, String> {
    let place = PLACES.iter().find(|p| p.id == id);
    let place = place.ok_or("There is no such place.")?;
    build_within(files, place, true, &LIMITS, pace)
}

struct Item {
    placed: usize,
    model: usize,
    call: usize,
    material: usize,
}

/// Where the corners of one draw call are, in metres, and which triangles of it
/// are still wanted.
struct Draft {
    item: usize,
    points: Vec<V3>,
    triangles: Vec<u32>,
    /// Hides what is behind it.
    solid: bool,
}

/// The parts of a map that may be in view.
struct Scenery<'m> {
    files: &'m GameFiles,
    budget: &'m Budget,
    limits: &'m Limits,
    placed: &'m [Placed],
    models: &'m [Option<Model>],
    items: &'m [Item],
    /// Around every item, in metres.
    boxes: &'m [(V3, V3)],
    /// Which materials hide what is behind them.
    solid: Vec<bool>,
    cones: &'m [Cone],
    /// How many are in memory.
    corners: AtomicUsize,
    triangles: AtomicUsize,
}

impl Scenery<'_> {
    fn much(&self) -> bool {
        self.corners.load(Ordering::Relaxed) > self.limits.corners
            || self.triangles.load(Ordering::Relaxed) > self.limits.triangles
    }

    /// Unpacks where some items are. Damaged ones go to `unread`.
    fn drafts(
        &self,
        some: &[usize],
        looks: &[Mutex<Look>],
        unread: &mut BTreeSet<usize>,
    ) -> Vec<Draft> {
        let mut models: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &i in some {
            models.entry(self.items[i].model).or_default().push(i);
        }
        let models: Vec<(usize, Vec<usize>)> = models.into_iter().collect();
        let looks: Vec<_> = looks.iter().map(look).collect();
        let hidden = |low: V3, high: V3| {
            !self.cones.iter().any(|cone| cone.holds(low, high))
                || !looks.is_empty() && looks.iter().all(|look| look.hides(low, high))
        };
        let found = spread(&models, |(m, some)| {
            let mut calls: Vec<usize> = some.iter().map(|&i| self.items[i].call).collect();
            calls.sort_unstable();
            calls.dedup();
            let model = self.models[*m].as_ref();
            let parts = model
                .map(|model| model.shapes(self.files, &calls, self.budget))
                .unwrap_or_default();
            let draft = |&i: &usize| {
                let item = &self.items[i];
                let at = &self.placed[item.placed].at;
                let part = parts.get(&item.call).ok_or(i)?;
                self.corners.fetch_add(part.points.len(), Ordering::Relaxed);
                if self.much() {
                    return Err(i);
                }
                let points: Vec<V3> = part.points.iter().map(|&p| metres(moved(at, p))).collect();
                let inside = |p: &V3| p.iter().all(|v| v.abs() < LIMIT);
                let fine = points.iter().all(inside);
                let triangles = if fine {
                    ahead(part, at, hidden)
                } else {
                    Vec::new()
                };
                let count = triangles.len() / 3;
                self.triangles.fetch_add(count, Ordering::Relaxed);
                Ok(Draft {
                    item: i,
                    triangles,
                    points,
                    solid: self.solid[item.material],
                })
            };
            let drafts: Vec<Result<Draft, usize>> = some.iter().map(draft).collect();
            self.budget.back(parts.values().map(Part::bytes).sum());
            drafts
        });
        let mut out = Vec::new();
        for draft in found.into_iter().flatten() {
            match draft {
                Ok(draft) => out.push(draft),
                Err(i) => {
                    unread.insert(i);
                }
            }
        }
        out
    }

    /// The items in view with those of their triangles that show up. `fit` first
    /// moves the place to where the map has its floor.
    fn seen(
        &self,
        place: &mut Place,
        fit: bool,
        unread: &mut BTreeSet<usize>,
        go_on: &dyn Fn() -> Result<(), &'static str>,
    ) -> Result<Vec<(usize, Vec<u32>)>, String> {
        let around = lines(place).map(|(a, b)| {
            let low = [0, 1, 2].map(|i| a[i].min(b[i]) - ROOM[i]);
            (low, [0, 1, 2].map(|i| a[i].max(b[i]) + ROOM[i]))
        });
        let around: Vec<(V3, V3)> = around.collect();
        let close = |i: usize| {
            let (low, high) = self.boxes[i];
            let meets = |(a, b): &(V3, V3)| (0..3).all(|k| a[k] <= high[k] && b[k] >= low[k]);
            around.iter().any(meets)
        };
        let (first, rest): (Vec<usize>, Vec<usize>) =
            (0..self.items.len()).partition(|&i| fit && close(i));
        let mut drafts = self.drafts(&first, &[], unread);
        if fit {
            settle(place, &mut drafts)?;
        }
        let eyes = views(place);
        let looks: Vec<Mutex<Look>> = sight::views(&eyes, 0.8)
            .into_iter()
            .map(|view| Look::new(view).into())
            .collect();

        // By model, so that none is unpacked twice.
        let mut models: BTreeMap<usize, (f32, Vec<usize>)> = BTreeMap::new();
        for i in rest {
            let (low, high) = self.boxes[i];
            let away = |eye: &Eye| {
                length([0, 1, 2].map(|k| {
                    let (low, high) = (low[k] - eye.pos[k], eye.pos[k] - high[k]);
                    low.max(high).max(0.0)
                }))
            };
            let away = eyes.iter().map(away).fold(f32::MAX, f32::min);
            let model = models.entry(self.items[i].model);
            let model = model.or_insert((f32::MAX, Vec::new()));
            model.0 = model.0.min(away);
            model.1.push(i);
        }
        let mut models: Vec<(f32, Vec<usize>)> = models.into_values().collect();
        models.sort_by(|a, b| a.0.total_cmp(&b.0));

        let mut out = Vec::new();
        let mut more = models.chunks(TOGETHER);
        loop {
            go_on()?;
            if self.much() || self.budget.spent() {
                return Err(TOO_LARGE.into());
            }
            if unread.len() > MAX_MISSING {
                return Err(DAMAGED.into());
            }
            spread(&looks, |l| {
                let mut look = look(l);
                for draft in drafts.iter().filter(|d| d.solid) {
                    look.add(&draft.points, &draft.triangles);
                }
                look.added();
            });
            out.append(&mut drafts);
            let Some(next) = more.next() else { break };
            let next = next.iter().flat_map(|(_, items)| items).copied();
            let next: Vec<usize> = {
                let looks: Vec<_> = looks.iter().map(look).collect();
                let hidden = |i: &usize| {
                    let (low, high) = self.boxes[*i];
                    looks.iter().all(|look| look.hides(low, high))
                };
                next.filter(|i| !hidden(i)).collect()
            };
            drafts = self.drafts(&next, &looks, unread);
        }
        go_on()?;
        out.sort_by_key(|draft| draft.item);

        let found = spread(&looks, |l| {
            let mut look = look(l);
            let seen = out.iter().map(|draft| {
                let (low, high) = self.boxes[draft.item];
                if draft.triangles.is_empty() || look.hides(low, high) {
                    return Vec::new();
                }
                look.seen(&draft.points, &draft.triangles)
            });
            seen.collect::<Vec<Vec<bool>>>()
        });
        let kept = out.iter().enumerate().map(|(d, draft)| {
            let seen = |t: usize| found.iter().any(|f| f[d].get(t) == Some(&true));
            (draft.item, keep(&draft.triangles, seen))
        });
        Ok(kept
            .filter(|(_, triangles)| !triangles.is_empty())
            .collect())
    }
}

fn look(look: &Mutex<Look>) -> MutexGuard<'_, Look> {
    look.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One draw call where it stands, in metres.
struct Piece {
    surface: usize,
    lit: bool,
    part: Part,
    tint: V3,
    alpha: f32,
    /// Light at the corners, when it was read from the light map.
    baked: Vec<V3>,
}

#[derive(Default)]
struct Batch {
    points: Vec<V3>,
    normals: Vec<V3>,
    uvs: Vec<[f32; 2]>,
    light: Vec<[f32; 2]>,
    second: Vec<[f32; 2]>,
    colors: Vec<[u8; 4]>,
    shade: Vec<[u8; 4]>,
    triangles: Vec<u32>,
}

/// `fit` moves the spot to the floor and clears the view of it. Without it any
/// camera is taken as it is.
pub fn build_place(files: &GameFiles, place: &Place, fit: bool) -> Result<Vec<u8>, String> {
    build_within(files, place, fit, &LIMITS, &|| Pace::Full)
}

fn build_within(
    files: &GameFiles,
    place: &Place,
    fit: bool,
    limits: &Limits,
    pace: &dyn Fn() -> Pace,
) -> Result<Vec<u8>, String> {
    let go_on = || {
        let pace = pace();
        work_alone(pace == Pace::Quiet);
        (pace != Pace::Stop).then_some(()).ok_or(STOPPED)
    };
    go_on()?;
    let place = &mut place.clone();
    let map = place.map;
    let read = |rel: &str| files.read(&format!("maps/{map}/{rel}_c"));
    let raw = read("worldnodes/n0.vwnod").ok_or("The map is missing.")?;
    let placed = world::read_node(&raw).ok_or("The map can't be read.")?;
    let entities = read("entities/default_ents.vents").and_then(|raw| world::read_entities(&raw));
    let entities = entities.unwrap_or_default();
    let eyes = views(place);

    let mut names: Vec<&str> = placed.iter().map(|p| p.model.as_str()).collect();
    names.sort_unstable();
    names.dedup();
    let budget = Budget::new(limits.model_bytes, limits.calls);
    let models = spread(&names, |name| Model::open(files, name, &budget));
    for (name, model) in names.iter().zip(&models) {
        // Names without a file are left over from the map's making.
        if model.is_none()
            && files
                .read_part(&super::files::compiled(name), 0, 1)
                .is_some()
        {
            return Err(if budget.spent() { TOO_LARGE } else { DAMAGED }.into());
        }
    }
    let number: HashMap<&str, usize> = names.iter().enumerate().map(|(i, n)| (*n, i)).collect();

    let mut materials: Vec<&str> = Vec::new();
    let mut known: HashMap<&str, usize> = HashMap::new();
    let mut items = Vec::new();
    let cones: Vec<Cone> = eyes.iter().map(Cone::new).collect();
    for (p, one) in placed.iter().enumerate() {
        let m = number[one.model.as_str()];
        let Some(model) = &models[m] else { continue };
        let calls = match one.call {
            Some(call) => call..call.saturating_add(1).min(model.calls.len()),
            None => 0..model.calls.len(),
        };
        for c in calls {
            let call = &model.calls[c];
            let (low, high) = bounds(&one.at, call.low, call.high);
            if !cones.iter().any(|cone| cone.sees(low, high)) {
                continue;
            }
            if items.len() == limits.items {
                return Err(TOO_LARGE.into());
            }
            let material = one.materials.get(&c).unwrap_or(&call.material).as_str();
            let material = *known.entry(material).or_insert_with(|| {
                materials.push(material);
                materials.len() - 1
            });
            items.push(Item {
                placed: p,
                model: m,
                call: c,
                material,
            });
        }
    }
    go_on()?;
    let mut surfaces = spread(&materials, |path| surface::read(files, path, &budget));
    fit_in(files, &mut surfaces);
    items.retain(|i| surfaces[i.material].is_some());

    let boxes: Vec<(V3, V3)> = items
        .iter()
        .map(|i| {
            let call = models[i.model].as_ref().map(|m| &m.calls[i.call]);
            let (low, high) = call.map_or(([0.0; 3], [0.0; 3]), |c| (c.low, c.high));
            bounds(&placed[i.placed].at, low, high)
        })
        .collect();
    let trifle = |i: usize| length(sub(boxes[i].1, boxes[i].0)) < TRIFLE;
    let scenery = Scenery {
        files,
        budget: &budget,
        limits,
        placed: &placed,
        models: &models,
        items: &items,
        boxes: &boxes,
        solid: surfaces
            .iter()
            .map(|s| {
                let s = s.as_ref();
                s.is_some_and(|s| s.mix == Mix::Solid && s.cutoff.is_none())
            })
            .collect(),
        cones: &cones,
        corners: 0.into(),
        triangles: 0.into(),
    };
    let mut unread = BTreeSet::new();
    let left = scenery.seen(place, fit, &mut unread, &go_on)?;
    go_on()?;
    let mut needed: BTreeMap<usize, BTreeMap<usize, Vec<bool>>> = BTreeMap::new();
    for (i, triangles) in &left {
        let calls = needed.entry(items[*i].model).or_default();
        let corners = calls.entry(items[*i].call).or_default();
        for &t in triangles {
            let t = t as usize;
            corners.resize(corners.len().max(t + 1), false);
            corners[t] = true;
        }
    }

    // Only now, with most of the map gone, comes everything else about it.
    let needed: Vec<(usize, BTreeMap<usize, Vec<bool>>)> = needed.into_iter().collect();
    let unpacked = spread(&needed, |(m, calls)| {
        let model = models[*m].as_ref();
        model
            .map(|model| model.corners(files, calls, &budget))
            .unwrap_or_default()
    });
    if budget.spent() {
        return Err(TOO_LARGE.into());
    }
    let mut parts: HashMap<(usize, usize), (&Part, Vec<u32>)> = HashMap::new();
    for ((m, calls), unpacked) in needed.iter().zip(&unpacked) {
        for (c, part) in unpacked {
            let mut next = 0;
            let number = |&some: &bool| {
                next += u32::from(some);
                next.saturating_sub(1)
            };
            parts.insert((*m, *c), (part, calls[c].iter().map(number).collect()));
        }
    }
    for (i, _) in &left {
        if !parts.contains_key(&(items[*i].model, items[*i].call)) {
            unread.insert(*i);
        }
    }
    if unread.len() > MAX_MISSING || !unread.iter().all(|&i| trifle(i)) {
        return Err(DAMAGED.into());
    }
    let mut missing: Vec<&str> = unread.iter().map(|&i| names[items[i].model]).collect();
    let mut pieces: Vec<Piece> = spread(&left, |(i, triangles)| {
        let item = &items[*i];
        let (part, number) = parts.get(&(item.model, item.call))?;
        let triangles: Vec<u32> = triangles.iter().map(|&i| number[i as usize]).collect();
        let part = pick(part, &triangles).0;
        let (model, surface) = (
            models[item.model].as_ref()?,
            surfaces[item.material].as_ref()?,
        );
        Some(stand(&part, &placed[item.placed], model, item, surface))
    })
    .into_iter()
    .flatten()
    .collect();
    drop((left, parts));
    drop((unpacked, needed));
    let unknown = |s: usize| surfaces[s].as_ref().is_some_and(|s| s.plain.is_some());
    if share(&pieces, &eyes, unknown) > MAX_PLAIN {
        return Err(DAMAGED.into());
    }
    let without: BTreeSet<usize> = pieces.iter().map(|p| p.surface).collect();
    missing.extend(
        without
            .into_iter()
            .filter(|s| unknown(*s))
            .map(|s| materials[s]),
    );

    go_on()?;
    let mut pack = Pack::new();
    let mut extras = Map::new();
    let sun = sun(&entities);
    let cameras = cameras(place);
    light_map(
        files,
        map,
        &cameras,
        sun.as_ref(),
        &mut pieces,
        &mut pack,
        &mut extras,
    )?;
    go_on()?;
    let volumes = entities.iter().filter(|e| light::is_volume(e)).count();
    if volumes > limits.volumes {
        return Err(TOO_LARGE.into());
    }
    let probes = Probes::open(files, map, &entities);
    let eyes = near(&cameras);
    let thinner = spread(&pieces, |p| {
        let fine = !p.lit && p.part.triangles.len() >= THIN * 3;
        fine.then(|| thin::thin(&p.part, &p.baked, &eyes))
    });
    for (piece, thinner) in pieces.iter_mut().zip(thinner) {
        if let Some((part, baked)) = thinner {
            (piece.part, piece.baked) = (part, baked);
        }
    }

    let mut batches: BTreeMap<(usize, bool), Batch> = BTreeMap::new();
    for piece in &pieces {
        if let Some(surface) = &surfaces[piece.surface] {
            let batch = batches.entry((piece.surface, piece.lit)).or_default();
            batch.add(piece, surface, probes.as_ref());
        }
    }

    let sharp = |surface: usize| {
        let mine = batches.iter().filter(|((s, _), _)| *s == surface);
        mine.map(|(_, b)| b.sharpness(&cameras)).fold(0.0, f32::max)
    };
    let mut textures = Textures {
        files,
        known: HashMap::new(),
        left: limits.texture_bytes,
        spent: false,
        pictured: false,
    };
    let mut primitives = Vec::new();
    for (n, ((s, lit), batch)) in batches.iter().enumerate() {
        if n % 16 == 0 {
            go_on()?;
        }
        let Some(surface) = &surfaces[*s] else {
            continue;
        };
        let look = textures.look(&mut pack, surface, *lit, sharp(*s));
        if textures.spent {
            return Err(TOO_LARGE.into());
        }
        pack.materials.push(json!({
            "name": materials[*s],
            "doubleSided": surface.two_sided,
            "extras": look,
        }));
        primitives.push(batch.write(&mut pack, surface, textures.pictured));
    }
    let world = pack.meshes.len();
    pack.meshes.push(json!({ "primitives": primitives }));
    pack.nodes.push(json!({ "name": "world", "mesh": world }));
    let mut roots = vec![0];
    let sky = sky(files, &entities, &mut pack);
    roots.extend(sky.map(|s| s.0));
    let haze = sky.map(|s| s.1);
    let meta = meta(place, &entities, sun.as_ref(), probes.as_ref(), haze);
    extras.insert("meta".into(), meta);
    extras.insert("missing".into(), missing.into());
    pack.extras = extras;
    Ok(pack.finish(&roots))
}

/// Moves the spots onto the floor and clears the view of the heroes.
/// From the cameras to the heroes in front of them.
fn lines(place: &Place) -> impl Iterator<Item = (V3, V3)> {
    let over = place.duel.as_ref().map(|duel| {
        let eye = shoulder(duel, SHOULDER).pos;
        [(eye, duel.hero), (eye, duel.enemy)]
    });
    let front = (place.camera.pos, place.hero.pos);
    std::iter::once(front).chain(over.into_iter().flatten())
}

fn settle(place: &mut Place, drafts: &mut [Draft]) -> Result<(), String> {
    fn shape(draft: &Draft) -> room::Shape<'_> {
        room::Shape {
            points: &draft.points,
            triangles: &draft.triangles,
            solid: draft.solid,
        }
    }
    fn shapes(drafts: &[Draft]) -> Vec<room::Shape<'_>> {
        drafts.iter().map(shape).collect()
    }
    let all = shapes(drafts);
    let up = room::rise(&all, place.hero.pos).ok_or("There is no floor at this place.")?;
    place.hero.pos[1] += up;
    place.camera.pos[1] += up;
    place.camera.target[1] += up;
    place.duel = place.duel.and_then(|mut duel| {
        for spot in [&mut duel.hero, &mut duel.enemy] {
            spot[1] += room::rise(&all, *spot)?;
        }
        Some(duel)
    });
    let lines: Vec<(V3, V3)> = lines(place).collect();
    let mut loose: Vec<Vec<bool>> = Vec::new();
    for (eye, hero) in &lines {
        let more = room::in_the_way(&all, *eye, *hero);
        if loose.is_empty() {
            loose = more;
        } else {
            for (a, b) in loose.iter_mut().flatten().zip(more.iter().flatten()) {
                *a |= b;
            }
        }
    }
    drop(all);
    for (draft, loose) in drafts.iter_mut().zip(&loose) {
        if loose.iter().any(|l| *l) {
            let all = rows::<3, _>(&draft.triangles).zip(loose);
            draft.triangles = all.filter(|(_, l)| !**l).flat_map(|(t, _)| *t).collect();
        }
    }
    let all = shapes(drafts);
    let mut hidden = lines
        .iter()
        .map(|(eye, hero)| room::hidden(&all, *eye, *hero));
    if hidden.next() == Some(true) {
        return Err("Something stands in front of the hero at this place.".into());
    }
    if hidden.any(|h| h) {
        place.duel = None;
    }
    Ok(())
}

/// The camera over the hero's shoulder.
fn shoulder(duel: &Duel, [back, aside, up]: V3) -> Camera {
    let way = sub(duel.enemy, duel.hero);
    let ahead = unit([way[0], 0.0, way[2]]);
    let right = cross(ahead, [0.0, 1.0, 0.0]);
    let aside = add(mul(ahead, -back), mul(right, aside));
    Camera {
        pos: add(add(duel.hero, aside), [0.0, up, 0.0]),
        target: add(duel.enemy, [0.0, 1.22, 0.0]),
        fov: 74.0,
    }
}

fn cameras(place: &Place) -> Vec<Camera> {
    let over = place.duel.as_ref().map(|duel| shoulder(duel, SHOULDER));
    std::iter::once(place.camera).chain(over).collect()
}

/// The cameras, and what they may turn into when the window or the hero changes.
fn views(place: &Place) -> Vec<Eye> {
    let Camera { pos, target, fov } = place.camera;
    let fov = fov.max(WIDEST);
    let mut all = Vec::new();
    if place.kind == Kind::Hero {
        all.push(Eye { pos, target, fov });
    }
    for from in std::iter::once(SHOULDER).chain(SHOULDERS) {
        let Some(duel) = &place.duel else { continue };
        let Camera { pos, target, .. } = shoulder(duel, from);
        let ahead = sub(target, pos);
        for turn in [0.0, ASIDE, -ASIDE] {
            let (sin, cos) = turn.to_radians().sin_cos();
            let [x, y, z] = ahead;
            all.push(Eye {
                pos,
                target: add(pos, [x * cos + z * sin, y, z * cos - x * sin]),
                fov: WIDE_SHOULDER,
            });
        }
    }
    all
}

/// What one camera could show if nothing were in the way.
struct Cone {
    eye: V3,
    sides: [V3; 5],
    tall: f32,
}

impl Cone {
    fn new(eye: &Eye) -> Self {
        let ahead = unit(sub(eye.target, eye.pos));
        let right = unit(cross(ahead, [0.0, 1.0, 0.0]));
        let up = cross(right, ahead);
        // As wide as `sight` looks, and a little more.
        let tall = (eye.fov / 2.0).to_radians().tan() * 1.3;
        let wide = tall * 2.45;
        let side = |v: V3, by: f32| unit([0, 1, 2].map(|i| ahead[i] * by + v[i]));
        Self {
            eye: eye.pos,
            sides: [
                side(right, wide),
                side(mul(right, -1.0), wide),
                side(up, tall),
                side(mul(up, -1.0), tall),
                ahead,
            ],
            tall,
        }
    }

    fn holds(&self, low: V3, high: V3) -> bool {
        self.sides.iter().all(|side| {
            let far = [0, 1, 2].map(|i| if side[i] > 0.0 { high[i] } else { low[i] });
            dot(sub(far, self.eye), *side) > -1.0
        })
    }

    fn sees(&self, low: V3, high: V3) -> bool {
        let inside = self.holds(low, high);
        let (low, high) = (sub(low, self.eye), sub(high, self.eye));
        let gap = [0, 1, 2].map(|i| low[i].max(-high[i]).max(0.0));
        let (gap, size) = (length(gap), length(sub(high, low)));
        inside && gap < FAR && size > gap * self.tall * 2.0 * SPECK
    }
}

/// The clusters of a part that may show up. Whole streets may be one part.
fn ahead(part: &Part, at: &Affine, hidden: impl Fn(V3, V3) -> bool) -> Vec<u32> {
    let mut triangles = Vec::new();
    for cluster in part.triangles.chunks(CLUSTER * 3) {
        let (mut low, mut high) = ([f32::MAX; 3], [f32::MIN; 3]);
        for i in cluster {
            let p = part.points[*i as usize];
            low = [0, 1, 2].map(|k| low[k].min(p[k]));
            high = [0, 1, 2].map(|k| high[k].max(p[k]));
        }
        let (low, high) = bounds(at, low, high);
        if !hidden(low, high) {
            triangles.extend_from_slice(cluster);
        }
    }
    triangles
}

/// The box around a box that has been moved, in metres.
fn bounds(at: &Affine, low: V3, high: V3) -> (V3, V3) {
    let (mut a, mut b) = ([f32::MAX; 3], [f32::MIN; 3]);
    for corner in 0..8 {
        let p = [0, 1, 2].map(|i| {
            if corner >> i & 1 == 0 {
                low[i]
            } else {
                high[i]
            }
        });
        let p = metres(moved(at, p));
        a = [0, 1, 2].map(|i| a[i].min(p[i]));
        b = [0, 1, 2].map(|i| b[i].max(p[i]));
    }
    (a, b)
}

fn stand(part: &Part, placed: &Placed, model: &Model, item: &Item, surface: &Surface) -> Piece {
    let call = &model.calls[item.call];
    let at = &placed.at;
    let axis = |i: usize| [at[0][i], at[1][i], at[2][i]];
    let (x, y, z) = (axis(0), axis(1), axis(2));
    let mirrored = dot(cross(x, y), z) < 0.0;
    // Normals turn with the inverse of the scale.
    let normal = |n: V3| {
        let turn = [cross(y, z), cross(z, x), cross(x, y)];
        let out = [0, 1, 2].map(|i| turn[0][i] * n[0] + turn[1][i] * n[1] + turn[2][i] * n[2]);
        unit(axes(if mirrored { mul(out, -1.0) } else { out }))
    };
    let planar = surface.layers.first().and_then(|l| l.planar);
    let game: Vec<V3> = part.points.iter().map(|&p| moved(at, p)).collect();
    let uvs = match planar {
        Some(tiling) => {
            let all = game.iter().zip(&part.normals);
            all.map(|(&p, &n)| flat(p, turned(at, n), tiling)).collect()
        }
        None => part.uvs.clone(),
    };
    let mut triangles = part.triangles.clone();
    if mirrored {
        for t in triangles.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
    }
    let tint = [0, 1, 2].map(|i| linear(placed.tint[i]) * call.tint[i].max(0.0));
    Piece {
        surface: item.material,
        lit: call.lit && !part.light.is_empty() && !surface.unlit,
        tint,
        alpha: (placed.tint[3] * call.tint[3]).clamp(0.0, 1.0),
        baked: Vec::new(),
        part: Part {
            points: game.into_iter().map(metres).collect(),
            normals: part.normals.iter().map(|&n| normal(n)).collect(),
            uvs,
            second: part.second.clone(),
            light: part.light.clone(),
            paint: part.paint.clone(),
            blend: part.blend.clone(),
            triangles,
        },
    }
}

/// Lays a picture over the world along the axis a surface faces most.
fn flat(p: V3, n: V3, tiling: f32) -> [f32; 2] {
    let n = n.map(f32::abs);
    let k = 1.0 / if tiling == 0.0 { 1.0 } else { tiling };
    let (u, v) = if n[0] > n[1] && n[0] > n[2] {
        (p[1], p[2])
    } else if n[1] > n[2] {
        (p[0], p[2])
    } else {
        (p[0], p[1])
    };
    [u * k, -v * k]
}

/// Gives surfaces without a readable material the average colour of the others.
fn fit_in(files: &GameFiles, surfaces: &mut [Option<Surface>]) {
    if !surfaces.iter().flatten().any(|s| s.plain.is_some()) {
        return;
    }
    let known = surfaces.iter().flatten().filter(|s| s.plain.is_none());
    let colors: Vec<V3> = known
        .filter_map(|s| Picture::open(files, &s.layers.first()?.map))
        .map(|p| p.average.map(sane))
        .take(64)
        .collect();
    if colors.is_empty() {
        return;
    }
    let sum = colors.iter().fold([0.0; 3], |sum, c| add(sum, *c));
    for plain in surfaces
        .iter_mut()
        .flatten()
        .filter_map(|s| s.plain.as_mut())
        .filter(|plain| **plain != surface::BLACK)
    {
        *plain = mul(sum, 1.0 / colors.len() as f32);
    }
}

/// How much of what the worst camera shows is made of these surfaces.
fn share(pieces: &[Piece], eyes: &[Eye], which: impl Fn(usize) -> bool) -> f32 {
    let one = |eye: &Eye| {
        let (mut some, mut all) = (0.0, 0.0);
        for piece in pieces {
            let size = |t: &[u32; 3]| {
                let [a, b, c] = t.map(|i| sub(piece.part.points[i as usize], eye.pos));
                let far = length(a).max(0.1);
                dot(cross(sub(b, a), sub(c, a)), a).abs() / far.powi(3)
            };
            let triangles = piece.part.triangles.as_chunks::<3>().0;
            let sum: f32 = triangles.iter().map(size).sum();
            all += sum;
            if which(piece.surface) {
                some += sum;
            }
        }
        if all > 0.0 {
            some / all
        } else {
            0.0
        }
    };
    eyes.iter().map(one).fold(0.0, f32::max)
}

/// The clusters of triangles of which something is seen.
fn keep(triangles: &[u32], seen: impl Fn(usize) -> bool) -> Vec<u32> {
    let mut kept = Vec::new();
    for (c, cluster) in triangles.chunks(CLUSTER * 3).enumerate() {
        if (0..cluster.len() / 3).any(|t| seen(c * CLUSTER + t)) {
            kept.extend_from_slice(cluster);
        }
    }
    kept
}

/// Some triangles with only the corners they use, and which ones those were.
fn pick(part: &Part, triangles: &[u32]) -> (Part, Vec<usize>) {
    let mut triangles = triangles.to_vec();
    let mut to = vec![u32::MAX; part.points.len()];
    let mut order = Vec::new();
    for i in &mut triangles {
        let slot = &mut to[*i as usize];
        if *slot == u32::MAX {
            *slot = order.len() as u32;
            order.push(*i as usize);
        }
        *i = *slot;
    }
    fn those<T: Copy>(from: &[T], order: &[usize]) -> Vec<T> {
        order.iter().filter_map(|&i| from.get(i).copied()).collect()
    }
    let part = Part {
        points: those(&part.points, &order),
        normals: those(&part.normals, &order),
        uvs: those(&part.uvs, &order),
        second: those(&part.second, &order),
        light: those(&part.light, &order),
        paint: those(&part.paint, &order),
        blend: those(&part.blend, &order),
        triangles,
    };
    (part, order)
}

/// Cuts what the pieces need out of the map's light map and moves them there.
/// Finely detailed parts get their light at the corners instead, and pieces
/// without a place in the light map are left to the probes.
fn light_map(
    files: &GameFiles,
    map: &str,
    cameras: &[Camera],
    sun: Option<&Sun>,
    pieces: &mut Vec<Piece>,
    pack: &mut Pack,
    extras: &mut Map<String, Value>,
) -> Result<(), String> {
    let Some(baked) = Baked::open(files, map, sun.and_then(|s| s.channel)) else {
        pieces.iter_mut().for_each(|p| p.lit = false);
        return Ok(());
    };
    let info = files
        .read(&format!("maps/{map}/world.vwrld_c"))
        .and_then(|raw| model::data(&raw));
    let scale = info.and_then(|d| {
        let info = d.get("m_worldLightingInfo")?;
        <[f32; 2]>::try_from(floats(info, "m_vLightmapUvScale")).ok()
    });
    let scale = scale.unwrap_or([1.0; 2]);
    let (lit, mut done): (Vec<Piece>, Vec<Piece>) =
        std::mem::take(pieces).into_iter().partition(|p| p.lit);
    let split = spread(&lit, |piece| divide(piece, &baked, scale, cameras, sun));
    let mut large = Vec::new();
    let mut rects = Vec::new();
    for (more, parts) in split {
        let mut number = vec![0; more.len()];
        for (number, rect) in number.iter_mut().zip(more) {
            if let Some(rect) = rect {
                *number = rects.len();
                rects.push(rect);
            }
        }
        for (piece, groups) in parts {
            if piece.lit {
                let groups = groups.iter().map(|&g| number[g as usize]);
                large.push((piece, groups.collect::<Vec<usize>>()));
            } else {
                done.push(piece);
            }
        }
    }
    let (mut rects, became) = light::join(&rects);
    let [w, h] = baked.side.map(u64::from);
    if rects.iter().map(light::Rect::pixels).sum::<u64>() > w * h * MAX_LIGHT {
        return Err(TOO_LARGE.into());
    }
    let layout = light::arrange(&mut rects).ok_or(TOO_LARGE)?;
    let mut corners: Vec<Vec<[f32; 2]>> = vec![Vec::new(); rects.len()];
    for (piece, groups) in &large {
        for t in rows::<3, _>(&piece.part.triangles) {
            let mine = &mut corners[became[groups[t[0] as usize]] as usize];
            mine.extend(t.map(|i| piece.part.light[i as usize]));
        }
    }
    for (piece, groups) in &mut large {
        for (uv, &g) in piece.part.light.iter_mut().zip(groups.iter()) {
            let g = became[g] as usize;
            *uv = light::follow(*uv, &rects[g], layout.at[g], layout.size);
        }
    }
    if !rects.is_empty() {
        let sheet = baked.cut(&rects, &layout, &corners);
        extras.insert("lightmap".into(), pack.texture(&sheet.light).into());
        for (key, texture) in [("lightdir", sheet.way), ("sunmap", sheet.sun)] {
            if let Some(texture) = texture {
                extras.insert(key.into(), pack.texture(&texture).into());
            }
        }
    }
    pieces.extend(large.into_iter().map(|(piece, _)| piece));
    pieces.extend(done);
    Ok(())
}

/// A piece without its finely detailed parts, and those with their light, each
/// with the number of the rectangle every corner is in.
type Divided = (Vec<Option<light::Rect>>, Vec<(Piece, Vec<u32>)>);

fn divide(
    piece: &Piece,
    baked: &Baked,
    scale: [f32; 2],
    cameras: &[Camera],
    sun: Option<&Sun>,
) -> Divided {
    let mut part = piece.part.clone();
    for uv in &mut part.light {
        *uv = [0, 1].map(|k| {
            let v = uv[k] * scale[k] * baked.side[k] as f32;
            v.clamp(0.0, baked.side[k] as f32)
        });
    }
    let eyes = near(cameras);
    let (rects, groups) = light::charts(
        &part.points,
        &part.light,
        &part.triangles,
        baked.side,
        &eyes,
    );
    let (small, large): (Vec<[u32; 3]>, Vec<[u32; 3]>) = rows::<3, _>(&part.triangles)
        .partition(|t| rects[groups[t[0] as usize] as usize].is_none());
    let mut out = Vec::new();
    for (triangles, fine) in [(small, true), (large, false)] {
        if triangles.is_empty() {
            continue;
        }
        let (part, order) = pick(&part, triangles.as_flattened());
        let light = |(uv, n): (&[f32; 2], &V3)| {
            let (light, share) = baked.at(*uv, game(*n));
            let direct = |sun: &Sun| mul(sun.color, dot(*n, sun.dir).max(0.0) * share);
            add(light, sun.map_or([0.0; 3], direct))
        };
        let corners = part.light.iter().zip(&part.normals);
        let corners = corners.take(if fine { usize::MAX } else { 0 });
        let piece = Piece {
            surface: piece.surface,
            lit: !fine,
            tint: piece.tint,
            alpha: piece.alpha,
            baked: corners.map(light).collect(),
            part,
        };
        out.push((piece, order.iter().map(|&i| groups[i]).collect()));
    }
    (rects, out)
}

/// Where the cameras are, with `pixels` of each.
fn near(cameras: &[Camera]) -> Vec<(V3, f32)> {
    cameras.iter().map(|c| (c.pos, pixels(c))).collect()
}

/// How many pixels a metre covers one metre away from the camera.
fn pixels(camera: &Camera) -> f32 {
    TALL / 2.0 / (camera.fov / 2.0).to_radians().tan()
}

struct Sun {
    /// Points to the sun.
    dir: V3,
    color: V3,
    /// The channel of the light map with its share, if that was baked.
    channel: Option<usize>,
}

fn sun(entities: &[Entity]) -> Option<Sun> {
    let mut all = entities.iter();
    let e = all.find(|e| e.class() == "light_environment" && !e.is("StartDisabled"))?;
    let ahead = world::basis(e.vector("angles").unwrap_or_default());
    let number = |key: &str| e.number(key).unwrap_or(1.0);
    let color = e.vector("color").unwrap_or([255.0; 3]);
    let bright = number("brightness") * number("brightnessscale");
    let channel = e.number("bakedshadowindex");
    Some(Sun {
        dir: mul(axes([ahead[0][0], ahead[1][0], ahead[2][0]]), -1.0),
        color: color.map(|v| sane(linear(v / 255.0) * bright)),
        channel: channel
            .filter(|c| (0.0..4.0).contains(c))
            .map(|c| c as usize),
    })
}

fn byte(v: f32) -> u8 {
    (v * 255.0 + 0.5).clamp(0.0, 255.0) as u8
}

/// Metres with y up back to the game's own axes.
fn game(v: V3) -> V3 {
    [v[2], v[0], v[1]]
}

fn cube_at(probes: &Probes, p: V3) -> Cube {
    probes.at(mul(game(p), 1.0 / SCALE))
}

impl Batch {
    fn add(&mut self, piece: &Piece, surface: &Surface, probes: Option<&Probes>) {
        let part = &piece.part;
        let first = self.points.len() as u32;
        let layer = &surface.layers[0];
        // Uv values may be far from 0, where halves of the graphics card lose detail.
        for (i, &p) in part.points.iter().enumerate() {
            let paint = part.paint.get(i).copied().unwrap_or([1.0; 4]);
            let blend = part.blend.get(i).copied().unwrap_or([0.0; 4]);
            let of = |k: usize| {
                let painted = 1.0 + (linear(paint[k]) - 1.0) * paint[3];
                let vertex = 1.0 + (piece.tint[k] * painted - 1.0) * layer.paint;
                byte((vertex * layer.tint[k]).max(0.0).powf(1.0 / 2.2))
            };
            let last = if surface.window.is_some() || surface.reveal.is_some() {
                blend[0]
            } else if surface.painted_glow {
                blend[2]
            } else {
                piece.alpha * if surface.over { paint[3] } else { 1.0 }
            };
            self.colors.push([of(0), of(1), of(2), byte(last)]);
            let n = part.normals[i];
            if !piece.lit {
                // A little off the surface, where no probe is inside of it.
                let near = [0, 1, 2].map(|k| p[k] + n[k] * 0.15);
                let light = piece.baked.get(i).copied().unwrap_or_else(|| {
                    let cube = probes.map(|probes| cube_at(probes, near));
                    cube.map_or([0.5; 3], |cube| light::from_cube(&cube, game(n)))
                });
                let light = light.map(|v| byte(v.max(0.0).powf(1.0 / 2.2) / 2.0));
                self.shade.push([light[0], light[1], light[2], 255]);
            }
            self.points.push(p);
            self.normals.push(n);
            self.uvs.push(part.uvs[i]);
            self.second
                .push(part.second.get(i).copied().unwrap_or(part.uvs[i]));
            if piece.lit {
                self.light.push(part.light[i]);
            }
        }
        self.triangles
            .extend(part.triangles.iter().map(|i| i + first));
    }

    /// How large the texture has to be where it is closest. Somewhat softer
    /// than one to one doesn't show on painted surfaces.
    fn sharpness(&self, cameras: &[Camera]) -> f32 {
        cameras
            .iter()
            .map(|c| self.sharpness_from(c))
            .fold(0.0, f32::max)
    }

    fn sharpness_from(&self, camera: &Camera) -> f32 {
        let pixels = pixels(camera);
        let ahead = unit(sub(camera.target, camera.pos));
        let edge = TALL / 2.0 * 2.0 / pixels;
        let mut all = Vec::new();
        for t in rows::<3, _>(&self.triangles) {
            let [a, b, c] = t.map(|i| i as usize);
            let (pa, pb, pc) = (self.points[a], self.points[b], self.points[c]);
            let (ua, ub, uc) = (self.uvs[a], self.uvs[b], self.uvs[c]);
            let area = length(cross(sub(pb, pa), sub(pc, pa)));
            let uv = (ub[0] - ua[0]) * (uc[1] - ua[1]) - (ub[1] - ua[1]) * (uc[0] - ua[0]);
            if uv.abs() < 1e-9 || area < 1e-7 {
                continue;
            }
            let middle = mul(add(add(pa, pb), pc), 1.0 / 3.0);
            // Only what is in the picture counts.
            let depth = [pa, pb, pc, middle].map(|p| {
                let v = sub(p, camera.pos);
                let depth = dot(v, ahead);
                let aside = length(sub(v, mul(ahead, depth)));
                if depth > 0.5 && aside < depth * edge {
                    depth
                } else {
                    f32::MAX
                }
            });
            let near = depth.into_iter().fold(f32::MAX, f32::min);
            if near < f32::MAX {
                let soft = if near < CLOSE { 0.7 } else { 0.5 };
                let need = soft * pixels / near * (area / uv.abs()).sqrt();
                all.push((need, area / (near * near)));
            }
        }
        // A few odd triangles must not decide for the rest.
        all.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut left = all.iter().map(|t| t.1).sum::<f32>() * 0.15;
        for (need, area) in &all {
            left -= area;
            if left <= 0.0 {
                return *need;
            }
        }
        0.0
    }

    fn write(&self, pack: &mut Pack, surface: &Surface, pictured: bool) -> Value {
        let mut attributes = json!({
            "POSITION": pack.floats(&self.points, Some(VERTICES)),
            "NORMAL": pack.small_directions(&self.normals),
            "COLOR_0": pack.bytes4(&self.colors, true),
        });
        // A picture of one colour is the same everywhere.
        if pictured {
            attributes["TEXCOORD_0"] = pack.floats(&self.uvs, Some(VERTICES)).into();
        }
        if !self.light.is_empty() {
            attributes["TEXCOORD_1"] = pack.shares(&self.light).into();
        }
        if !self.shade.is_empty() && !surface.unlit {
            attributes["_LIGHT"] = pack.bytes4(&self.shade, true).into();
        }
        let second = surface.reveal.as_ref().is_some_and(|r| r.second)
            || surface
                .window
                .as_ref()
                .is_some_and(|w| w.second != [false; 2]);
        if second {
            attributes["TEXCOORD_2"] = pack.floats(&self.second, Some(VERTICES)).into();
        }
        json!({
            "attributes": attributes,
            "indices": pack.indices(&self.triangles),
            "material": pack.materials.len() - 1,
        })
    }
}

/// Stands in for a picture that can't be read. The colour is linear.
fn plain(pack: &mut Pack, color: V3) -> usize {
    let [r, g, b] = color.map(|v| (v.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0).round() as u8);
    pack.texture(&Texture {
        width: 1,
        height: 1,
        format: Format::Rgba8,
        mips: vec![vec![r, g, b, 255]],
        clamp: [false; 2],
        alpha: false,
    })
}

struct Textures<'a> {
    files: &'a GameFiles,
    known: HashMap<(String, u32, bool), Option<usize>>,
    /// Bytes the rest may still take.
    left: usize,
    spent: bool,
    /// Whether the last look has a picture of more than one colour.
    pictured: bool,
}

impl Textures<'_> {
    fn add(&mut self, pack: &mut Pack, path: &str, side: u32, clear: bool) -> Option<usize> {
        let key = (path.to_string(), side, clear);
        if let Some(found) = self.known.get(&key) {
            let large = found.is_some_and(|i| pack.texture_side(i) > 4);
            self.pictured |= large;
            return *found;
        }
        let texture =
            Picture::open(self.files, path).and_then(|p| p.texture(self.files, side, clear));
        let made = texture.and_then(|t| {
            let size = t.mips.iter().map(Vec::len).sum();
            let Some(left) = self.left.checked_sub(size) else {
                self.spent = true;
                return None;
            };
            self.left = left;
            self.pictured |= t.width.max(t.height) > 4;
            Some(pack.texture(&t))
        });
        self.known.insert(key, made);
        made
    }

    fn look(&mut self, pack: &mut Pack, surface: &Surface, lit: bool, sharp: f32) -> Value {
        let side = (sharp.clamp(64.0, 8192.0) as u32)
            .next_power_of_two()
            .min(MAX_PICTURE);
        self.pictured = false;
        let first = &surface.layers[0];
        let kind = match () {
            () if surface.unlit => "unlit",
            () if surface.over && lit => "over",
            () if lit => "lm",
            () => "vl",
        };
        let color = surface.plain.unwrap_or([0.2; 3]);
        let clear = first.masked || surface.cutoff.is_some() || surface.mix != Mix::Solid;
        let mut look = json!({
            "kind": kind,
            "map": self.add(pack, &first.map, side, clear).unwrap_or_else(|| plain(pack, color)),
        });
        let mut set = |key: &str, value: Value| look[key] = value;
        if let Some(normal) = &first.normal {
            if side >= 512 && !normal.contains("materials/default/") {
                if let Some(map) = self.add(pack, normal, side / 2, true) {
                    set("normalMap", map.into());
                }
            }
        }
        if first.masked {
            set("mask", true.into());
        }
        if let Some(matrix) = &first.matrix {
            set("matrix", json!(matrix));
        }
        if let Some(uv) = &first.uv {
            set("uv", json!(uv));
        }
        if let Some(mask) = &surface.mask {
            if let Some(map) = self.add(pack, mask, side / 2, true) {
                set("maskMap", map.into());
            }
        }
        if let Some((map, color)) = &surface.glow {
            if let Some(map) = self.add(pack, map, side / 2, true) {
                set("glowMap", map.into());
                set("glow", json!(color));
            }
        }
        if let Some(second) = surface.layers.get(1) {
            if let Some(map) = self.add(pack, &second.map, side, true) {
                set("blend", true.into());
                set("map2", map.into());
                if second.masked {
                    set("mask2", true.into());
                }
                if second.paint == 0.0 {
                    set("plain2", true.into());
                }
                if let Some(matrix) = &second.matrix {
                    set("matrix2", json!(matrix));
                }
                if let Some(uv) = &second.uv {
                    set("uv2", json!(uv));
                }
            }
            if let Some(reveal) = &surface.reveal {
                if let Some(map) = self.add(pack, &reveal.map, side / 2, true) {
                    set(
                        "reveal",
                        json!({
                            "map": map,
                            "second": reveal.second,
                            "uv": reveal.uv,
                            "invert": reveal.invert,
                            "offset": reveal.offset,
                            "soft": reveal.soft,
                        }),
                    );
                }
            }
        }
        if let Some(window) = &surface.window {
            let mask = self.add(pack, &window.mask, side, true);
            let behind = self.add(pack, &window.behind, side, true);
            if let (Some(mask), Some(behind)) = (mask, behind) {
                set(
                    "window",
                    json!({
                        "mask": mask,
                        "behind": behind,
                        "depth": window.depth,
                        "limit": window.limit,
                        "second": window.second,
                        "glow": window.glow,
                        "matrix": window.matrix,
                    }),
                );
            }
        }
        if surface.painted_glow {
            set("paintedGlow", true.into());
        }
        match surface.mix {
            Mix::Solid => {}
            Mix::Alpha => set("translucent", true.into()),
            Mix::Add => set("additive", true.into()),
        }
        if surface.opacity < 1.0 {
            set("alpha", surface.opacity.into());
        }
        if let Some(cutoff) = surface.cutoff {
            set("alphatest", cutoff.into());
        }
        if let Some(tag) = surface.tag {
            set("tag", tag.into());
        }
        look
    }
}

/// Corners of the six pictures of a sky, each as the camera inside sees it, in
/// the game's own axes: right, left, back, front, up and down of the file.
const SKY: [[V3; 3]; 6] = [
    [[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, -1.0, 0.0]],
    [[-1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]],
    [[0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]],
    [[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, -1.0]],
    [[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, -1.0, 0.0]],
    [[0.0, 0.0, -1.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]],
];

/// The sky's node and its average colour.
fn sky(files: &GameFiles, entities: &[Entity], pack: &mut Pack) -> Option<(usize, V3)> {
    let entity = entities
        .iter()
        .find(|e| e.class() == "env_sky" && !e.is("StartDisabled"))?;
    let material = files.read(&super::files::compiled(entity.text("skyname")))?;
    let data = model::data(&material)?;
    let param = |list: &str, name: &str| {
        let mut all = model::list(&data, list).iter();
        all.find(|p| crate::deadlock::hideout::kv::text(p, "m_name") == name)
    };
    let picture = picture::path(param("m_textureParams", "g_tSkyTexture")?)?;
    let picture = Picture::open(files, &picture).filter(|p| p.sides == 6)?;
    let bias = ["g_flBrightnessExposureBias", "g_flRenderOnlyExposureBias"]
        .iter()
        .filter_map(|name| {
            let p = param("m_floatParams", name)?;
            Some(crate::deadlock::hideout::kv::num(p, "m_flValue") as f32)
        })
        .sum::<f32>();
    let bright = bias.clamp(-10.0, 10.0).exp2() * entity.number("brightnessscale").unwrap_or(1.0);
    let tint = entity.vector("tint_color").unwrap_or([255.0; 3]);
    let color = tint.map(|v| sane(linear(v / 255.0) * bright));
    let mut primitives = Vec::new();
    let faces = picture.faces(files, MAX_PICTURE)?;
    for ([ahead, right, down], face) in SKY.iter().zip(&faces) {
        let map = pack.texture(face);
        let corner = |u: f32, v: f32| {
            axes([0, 1, 2].map(|k| (ahead[k] + right[k] * u + down[k] * v) * 100.0))
        };
        let points = [
            corner(-1.0, -1.0),
            corner(1.0, -1.0),
            corner(1.0, 1.0),
            corner(-1.0, 1.0),
        ];
        let uvs = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        pack.materials.push(json!({
            "name": "sky",
            "doubleSided": true,
            "extras": { "kind": "sky2d", "map": map, "color": color, "nofog": true },
        }));
        primitives.push(json!({
            "attributes": {
                "POSITION": pack.floats(&points, Some(VERTICES)),
                "TEXCOORD_0": pack.floats(&uvs, Some(VERTICES)),
            },
            "indices": pack.indices(&[0, 1, 2, 0, 2, 3]),
            "material": pack.materials.len() - 1,
        }));
    }
    let mesh = pack.meshes.len();
    pack.meshes.push(json!({ "primitives": primitives }));
    pack.nodes.push(json!({ "name": "sky2d", "mesh": mesh }));
    let haze = [0, 1, 2].map(|i| sane(picture.average[i] * color[i]));
    Some((pack.nodes.len() - 1, haze))
}

/// `{ id, name, kind, camera: { pos, target, fov }, hero: { pos, yaw },
/// duel: { hero, enemy }, sun: { dir, color }, ambient: { hero, duel, enemy }, fog,
/// haze }`.
/// `duel` is where the two stand for the camera over the shoulder, and is null
/// when there is no free view there. `fog` and `haze` have a colour, reach from
/// `start` to `end` and change between the heights `low` and `high`; `haze` takes
/// the average colour of the sky.
/// `dir` points to the sun. `ambient` holds the light from +x, -x, +y, -y, +z, -z.
fn meta(
    place: &Place,
    entities: &[Entity],
    sun: Option<&Sun>,
    probes: Option<&Probes>,
    haze: Option<V3>,
) -> Value {
    let of = |class: &str| {
        let mut all = entities.iter();
        all.find(|e| e.class() == class && !e.is("StartDisabled"))
    };
    let spot = |s: &Spot| json!({ "pos": s.pos, "yaw": s.yaw });
    let ambient = |pos: V3| {
        let chest = add(pos, [0.0, 1.1, 0.0]);
        let c = cube_at(probes?, chest);
        // The game's axes are z, x and y here.
        Some(json!([c[1], c[4], c[2], c[5], c[0], c[3]]))
    };
    let color = |e: &Entity, key: &str| {
        let c = e.vector(key).unwrap_or([255.0; 3]);
        c.map(|v| sane(linear(v / 255.0)))
    };
    let duel = place.duel.map(|Duel { hero, enemy }| {
        let way = sub(enemy, hero);
        let yaw = way[0].atan2(way[2]);
        json!({
            "hero": spot(&Spot { pos: hero, yaw }),
            "enemy": spot(&Spot { pos: enemy, yaw: yaw + std::f32::consts::PI }),
        })
    });
    let sun = sun.map(|s| json!({ "dir": s.dir, "color": s.color }));
    let fog = of("env_gradient_fog").map(|e| {
        let n = |key: &str, or: f32| sane(e.number(key).unwrap_or(or));
        json!({
            "color": mul(color(e, "fogcolor"), n("fogstrength", 1.0)).map(sane),
            "start": n("fogstart", 0.0) * SCALE,
            "end": n("fogend", 1.0) * SCALE,
            "low": n("fogstartheight", 0.0) * SCALE,
            "high": n("fogendheight", 0.0) * SCALE,
            "max": n("fogmaxopacity", 1.0),
            "exponent": n("fogfalloffexponent", 1.0),
            "heightExponent": n("fogverticalexponent", 1.0),
        })
    });
    let haze = of("env_cubemap_fog").zip(haze).map(|(e, color)| {
        let n = |key: &str| sane(e.number(key).unwrap_or(0.0));
        let low = n("cubemapfogheightstart");
        json!({
            "color": color,
            "start": n("cubemapfogstartdistance") * SCALE,
            "end": n("cubemapfogenddistance") * SCALE,
            "low": low * SCALE,
            "high": (low + n("cubemapfogheightwidth")) * SCALE,
            "max": 1.0,
            "exponent": n("cubemapfogfalloffexponent"),
            "heightExponent": n("cubemapfogheightexponent"),
        })
    });
    json!({
        "id": place.id,
        "name": place.name,
        "kind": place.kind.name(),
        "camera": {
            "pos": place.camera.pos,
            "target": place.camera.target,
            "fov": place.camera.fov,
        },
        "hero": spot(&place.hero),
        "duel": duel,
        "sun": sun,
        "ambient": {
            "hero": ambient(place.hero.pos),
            "duel": place.duel.and_then(|d| ambient(d.hero)),
            "enemy": place.duel.and_then(|d| ambient(d.enemy)),
        },
        "fog": fog,
        "haze": haze,
    })
}

#[cfg(test)]
mod tests;
