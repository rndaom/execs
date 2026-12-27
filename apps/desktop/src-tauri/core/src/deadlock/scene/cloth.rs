//! Coats, hair, straps and chains, which the game moves with physics.
//!
//! Clips leave them wherever the pose they were made in had them, so without this
//! they stick out. A model says what hangs from what, how heavy it is and which
//! parts of the body stop it (`m_pFeModel` in its PHYS block). This lets it all
//! fall and swing along with a clip, then writes the result into the clip's poses.
//!
//! It follows the same pulls, lengths and shapes as the game, but not its exact
//! steps, so folds differ a little from what the game shows.

use std::collections::{HashMap, HashSet};

use crate::deadlock::hideout::kv::{arr, floats, num};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};
use crate::scene::studio::{Quat, Vec3};

use super::skeleton::{between, normalized, product, rotate, Place, Skeleton, MAX_BONES};

const MAX_RODS: usize = 20_000;
const MAX_BODIES: usize = 256;
const MAX_MAPS: usize = 256;
/// Steps a second, as the game takes.
const RATE: f32 = 60.0;
const ROUNDS: usize = 3;
/// Steps to come to rest in before a clip starts.
const SETTLE: usize = 150;
/// The least speed lost in a step. Real cloth has air around it.
const DRAG: f32 = 0.04;
/// How much of a link's stiffness is used in a step.
const STIFFNESS: f32 = 0.2;
/// For clips too long to follow at that rate.
const MAX_STEPS: usize = 4_000;
/// Links and pairs of a body and a point looked at for one clip. Real heroes need
/// a small part of it.
const MAX_WORK: usize = 300_000_000;
/// Moments times points of one clip.
const MAX_PLACES: usize = 1_000_000;

#[derive(Debug, Clone)]
struct Point {
    /// The bone it moves, if any.
    bone: Option<usize>,
    /// Where it is while the hero stands in its first pose.
    start: Place,
    /// Moves with the clip only.
    fixed: bool,
    /// Placed by other points once they have moved.
    driven: bool,
    /// The part of the body that carries it, which no cloth moves.
    body: usize,
    /// The bone that says where a clip would have it.
    guide: usize,
    /// The point it hangs on.
    parent: Option<usize>,
    /// What shows the way it points.
    child: Option<usize>,
    /// Four points: from the first to the second is one direction, and from the
    /// third to the fourth another.
    frame: Option<[usize; 4]>,
    fall: f32,
    /// How far it goes toward the clip's own place in a step.
    pull: f32,
    slow: f32,
    radius: f32,
    /// How far it may be from the clip's own place.
    leash: Option<f32>,
    grounded: bool,
}

#[derive(Debug, Clone)]
struct Rod {
    ends: [usize; 2],
    least: f32,
    most: f32,
    /// How much of a change the first end makes.
    share: f32,
    strength: f32,
    /// As long as it is in the clip.
    follows: bool,
}

/// Part of the body that cloth stays out of.
#[derive(Debug, Clone)]
enum Body {
    /// Two balls and everything between them.
    Limb {
        on: usize,
        ends: [(Vec3, f32); 2],
    },
    Box {
        on: usize,
        place: Place,
        half: Vec3,
    },
}

/// A wall on one point of the body that keeps one point of the cloth outside.
#[derive(Debug, Clone)]
struct Wall {
    on: usize,
    point: usize,
    way: Vec3,
    far: f32,
}

#[derive(Debug, Clone, Default)]
pub struct Cloth {
    /// The way back from where each bone starts.
    away: Vec<Place>,
    points: Vec<Point>,
    rods: Vec<Rod>,
    /// Points that keep their direction from the first to the second.
    stiff: Vec<([usize; 2], f32)>,
    /// Each with the points it stops, when it does not stop all.
    bodies: Vec<(Body, Option<Vec<bool>>)>,
    walls: Vec<Wall>,
    /// Bones held at a fixed offset from a point.
    held: HashMap<usize, usize>,
    /// Bones among several points, each with how much it counts.
    among: HashMap<usize, Vec<(usize, f32)>>,
    /// Bones with points above them, parents first.
    order: Vec<(usize, usize)>,
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    std::array::from_fn(|i| a[i] - b[i])
}

fn add(a: Vec3, b: Vec3, k: f32) -> Vec3 {
    std::array::from_fn(|i| a[i] + b[i] * k)
}

fn dot(a: Vec3, b: Vec3) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn unit(v: Vec3) -> Option<Vec3> {
    let len = dot(v, v).sqrt();
    (len > 1e-4 && len.is_finite()).then(|| v.map(|c| c / len))
}

/// The shortest turn from one direction to another.
fn arc(from: Vec3, to: Vec3) -> Quat {
    let (Some(a), Some(b)) = (unit(from), unit(to)) else {
        return Place::STILL.turn;
    };
    let cos = dot(a, b);
    if cos < -0.9999 {
        let side = if a[0].abs() < 0.7 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let axis = unit(cross(a, side)).unwrap_or(side);
        return [axis[0], axis[1], axis[2], 0.0];
    }
    let c = cross(a, b);
    normalized([c[0], c[1], c[2], 1.0 + cos])
}

/// The turn that takes one pair of directions to another.
fn turn_between(from: [Vec3; 2], to: [Vec3; 2]) -> Option<Quat> {
    let first = arc(from[0], to[0]);
    let along = unit(to[0])?;
    let flat = |v: Vec3| unit(add(v, along, -dot(v, along)));
    let (a, b) = (flat(rotate(first, from[1]))?, flat(to[1])?);
    let angle = dot(cross(a, b), along).atan2(dot(a, b)) / 2.0;
    let (sin, cos) = angle.sin_cos();
    let spin = [along[0] * sin, along[1] * sin, along[2] * sin, cos];
    Some(normalized(product(spin, first)))
}

fn whole(node: &Kv3Node, key: &str) -> Option<usize> {
    index(node.get(key)?)
}

fn index(node: &Kv3Node) -> Option<usize> {
    node.as_f64()
        .filter(|v| (0.0..1e6).contains(v))
        .map(|v| v as usize)
}

/// Pairs of points, which are written as numbers or in groups of four.
fn pairs(node: &Kv3Node) -> Vec<[usize; 2]> {
    match node.get("nNode").map(arr) {
        Some([a, b]) if arr(a).is_empty() => index(a)
            .zip(index(b))
            .map(|(a, b)| [a, b])
            .into_iter()
            .collect(),
        Some([a, b]) => {
            let both = arr(a).iter().zip(arr(b));
            both.filter_map(|(a, b)| Some([index(a)?, index(b)?]))
                .collect()
        }
        _ => Vec::new(),
    }
}

impl Cloth {
    /// What a model says about its cloth, if it has any.
    pub fn of_model(res: &Source2Resource, skeleton: &Skeleton) -> Option<Self> {
        let physics = decode_kv3(res.block(b"PHYS")?).ok()?.root;
        Self::read(physics.get("m_pFeModel")?, skeleton)
    }

    fn read(data: &Kv3Node, skeleton: &Skeleton) -> Option<Self> {
        let list = |key: &str| data.get(key).map(arr).unwrap_or_default();
        let names = list("m_CtrlName");
        let count = names.len();
        let fixed = whole(data, "m_nStaticNodes")?;
        if count == 0 || count > MAX_BONES || fixed == 0 || fixed >= count {
            return None;
        }
        let starts = list("m_InitPose");
        let parents = list("m_SkelParents");
        let pulls = list("m_NodeIntegrator");
        let masses = floats(data, "m_NodeInvMasses");
        let radii = floats(data, "m_NodeCollisionRadii");
        let driven = whole(data, "m_nFirstPositionDrivenNode").unwrap_or(count);
        let gravity = data
            .get("m_flDefaultGravityScale")
            .and_then(Kv3Node::as_f64);
        let gravity = gravity.unwrap_or(1.0) as f32;
        let mut points = Vec::with_capacity(count);
        for (i, name) in names.iter().enumerate() {
            let start = starts.get(i).map(arr)?;
            let mut v = [0.0f32; 8];
            for (v, n) in v.iter_mut().zip(start) {
                *v = n.as_f64()? as f32;
            }
            let part = |key: &str| pulls.get(i).map_or(0.0, |p| num(p, key) as f32);
            let limited = |v: f32, most: f32| {
                if v.is_finite() {
                    v.clamp(-most, most)
                } else {
                    0.0
                }
            };
            points.push(Point {
                bone: skeleton.find(name.as_str().unwrap_or("")),
                start: Place {
                    turn: normalized([v[4], v[5], v[6], v[7]]),
                    at: [v[0], v[1], v[2]].map(|v| limited(v, 1e5)),
                    size: 1.0,
                },
                fixed: i < fixed || masses.get(i) == Some(&0.0),
                driven: i >= driven,
                body: 0,
                guide: 0,
                parent: parents
                    .get(i)
                    .and_then(index)
                    .filter(|&p| p < count && p != i),
                child: None,
                frame: None,
                fall: limited(part("flGravity") * gravity, 4000.0),
                pull: limited(part("flAnimationForceAttraction"), 1.0).max(0.0),
                slow: limited(part("flAnimationVertexAttraction"), 1.0).max(DRAG),
                radius: i
                    .checked_sub(fixed)
                    .and_then(|i| radii.get(i))
                    .map_or(0.0, |&r| limited(r, 100.0).max(0.0)),
                leash: None,
                grounded: false,
            });
        }

        let inside = |p: &[usize]| p.iter().all(|&p| p < count);
        for base in list("m_NodeBases") {
            let keys = ["nNodeX0", "nNodeX1", "nNodeY0", "nNodeY1"].map(|k| whole(base, k));
            if let (Some(node), [Some(a), Some(b), Some(c), Some(d)]) = (whole(base, "nNode"), keys)
            {
                if inside(&[node, a, b, c, d]) {
                    points[node].frame = Some([a, b, c, d]);
                }
            }
        }
        for i in 0..count {
            if let Some(parent) = points[i].parent {
                if points[parent].child.is_none() && points[i].bone.is_some() {
                    points[parent].child = Some(i);
                }
            }
        }
        for node in list("m_WorldCollisionNodes") {
            if let Some(point) = index(node).and_then(|i| points.get_mut(i)) {
                point.grounded = true;
            }
        }
        for stray in list("m_AnimStrayRadii") {
            if let Some([a, _]) = pairs(stray).first() {
                if let Some(point) = points.get_mut(*a) {
                    point.leash = Some(num(stray, "flMaxDist").clamp(0.0, 1e4) as f32);
                }
            }
        }

        let mut panels = Vec::new();
        let mut rods = Vec::new();
        for rod in list("m_Rods").iter().take(MAX_RODS) {
            for ends in pairs(rod) {
                rods.push(Rod {
                    ends,
                    least: num(rod, "flMinDist") as f32,
                    most: num(rod, "flMaxDist") as f32,
                    share: num(rod, "flWeight0") as f32,
                    strength: num(rod, "flRelaxationFactor") as f32,
                    follows: false,
                });
            }
        }
        for group in list("m_SimdRodsAnim").iter().take(MAX_RODS / 4) {
            let (shares, strengths) = (
                floats(group, "f4Weight0"),
                floats(group, "f4RelaxationFactor"),
            );
            for (i, ends) in pairs(group).into_iter().enumerate().take(4) {
                rods.push(Rod {
                    ends,
                    least: 0.0,
                    most: 0.0,
                    share: shares.get(i).copied().unwrap_or(0.5),
                    strength: strengths.get(i).copied().unwrap_or(1.0),
                    follows: true,
                });
            }
        }
        rods.truncate(MAX_RODS);
        rods.retain(|r| {
            let sound = [r.least, r.most, r.share, r.strength];
            inside(&r.ends)
                && r.ends[0] != r.ends[1]
                && sound.iter().all(|v| (0.0..1e5).contains(v))
                && r.least <= r.most + 1e-3
        });
        for panel in list("m_Quads").iter().chain(list("m_Tris")).take(MAX_RODS) {
            let corners = panel.get("nNode").map(arr).unwrap_or_default();
            let corners: Vec<usize> = corners.iter().filter_map(index).take(4).collect();
            if inside(&corners) {
                panels.push(corners);
            }
        }
        rods.extend(seams(&points, &rods, &panels));
        rods.truncate(2 * MAX_RODS);
        let mut stiff = Vec::new();
        for link in list("m_Twists").iter().take(MAX_RODS) {
            let ends = whole(link, "nNodeOrient").zip(whole(link, "nNodeEnd"));
            let Some((from, to)) = ends.filter(|&(a, b)| inside(&[a, b])) else {
                continue;
            };
            let much = num(link, "flSwingRelax").clamp(0.0, 1.0) as f32;
            // Each link is written both ways. Only the way down matters here.
            if much > 0.0 && points[from].parent != Some(to) && !points[to].fixed {
                stiff.push(([from, to], much));
            }
        }

        let mut bodies = Vec::new();
        let maps: Vec<Vec<bool>> = {
            let shares = floats(data, "m_VertexMapValues");
            let one = |map: &Kv3Node| {
                let at = ["nVertexBase", "nVertexCount", "nMapOffset"].map(|k| whole(map, k));
                let mut stops = vec![false; count];
                if let [Some(first), Some(many), Some(offset)] = at {
                    let own = shares.get(offset..).unwrap_or_default().iter().take(many);
                    for (stop, share) in stops.iter_mut().skip(first).zip(own) {
                        *stop = *share > 0.0;
                    }
                }
                stops
            };
            list("m_VertexMaps")
                .iter()
                .take(MAX_MAPS)
                .map(one)
                .collect()
        };
        // Nothing when it is for points of a list that is not there.
        let stops = |rigid: &Kv3Node| match whole(rigid, "nVertexMapIndex") {
            None | Some(0xffff) => Some(None),
            Some(map) => maps.get(map).cloned().map(Some),
        };
        let on = |rigid: &Kv3Node| whole(rigid, "nNode").filter(|&n| n < count);
        let round = |node: &Kv3Node| -> Option<(Vec3, f32)> {
            let v: Vec<f32> = arr(node)
                .iter()
                .filter_map(|n| Some(n.as_f64()? as f32))
                .collect();
            let sound = v.len() == 4 && v.iter().all(|v| v.abs() < 1e4);
            sound.then(|| ([v[0], v[1], v[2]], v[3].max(0.0)))
        };
        for limb in list("m_TaperedCapsuleRigids").iter().take(MAX_BODIES) {
            let ends = limb.get("vSphere").map(arr).unwrap_or_default();
            if let (Some(stops), Some(on), [a, b]) = (stops(limb), on(limb), ends) {
                if let Some(ends) = round(a).zip(round(b)) {
                    let ends = [ends.0, ends.1];
                    bodies.push((Body::Limb { on, ends }, stops));
                }
            }
        }
        for ball in list("m_SphereRigids").iter().take(MAX_BODIES) {
            let shape = ball.get("vSphere").and_then(round);
            if let (Some(stops), Some(on), Some(shape)) = (stops(ball), on(ball), shape) {
                let ends = [shape; 2];
                bodies.push((Body::Limb { on, ends }, stops));
            }
        }
        for block in list("m_BoxRigids").iter().take(MAX_BODIES) {
            let (v, half) = (floats(block, "tmFrame2"), floats(block, "vSize"));
            let sound = v.len() == 8 && half.len() == 3 && v.iter().all(|v| v.abs() < 1e4);
            if let (true, Some(stops), Some(on)) = (sound, stops(block), on(block)) {
                let body = Body::Box {
                    on,
                    place: Place {
                        turn: normalized([v[4], v[5], v[6], v[7]]),
                        at: [v[0], v[1], v[2]],
                        size: 1.0,
                    },
                    half: [half[0], half[1], half[2]],
                };
                bodies.push((body, stops));
            }
        }

        let mut walls = Vec::new();
        for wall in list("m_CollisionPlanes").iter().take(MAX_RODS) {
            let Some(plane) = wall.get("m_Plane") else {
                continue;
            };
            let way = floats(plane, "m_vNormal");
            let way = <[f32; 3]>::try_from(way).ok().and_then(unit);
            let ends = whole(wall, "nCtrlParent").zip(whole(wall, "nChildNode"));
            let far = num(plane, "m_flOffset") as f32;
            if let (Some(way), Some((on, point))) = (way, ends) {
                if inside(&[on, point]) && !points[point].fixed && far.abs() < 1e4 {
                    walls.push(Wall {
                        on,
                        point,
                        way,
                        far,
                    });
                }
            }
        }

        let mut held = HashMap::new();
        for hold in list("m_ReverseOffsets") {
            if let Some((bone, to)) = whole(hold, "nBoneCtrl").zip(whole(hold, "nTargetNode")) {
                if inside(&[bone, to]) && !points[bone].fixed {
                    held.entry(bone).or_insert(to);
                }
            }
        }
        let weights = list("m_FitWeights");
        let mut among = HashMap::new();
        let mut begin = 0;
        for fit in list("m_FitMatrices").iter().take(MAX_BONES) {
            let end = whole(fit, "nEnd").unwrap_or(0).min(weights.len());
            let part = weights.get(begin..end).unwrap_or_default();
            begin = end.max(begin);
            let part: Vec<(usize, f32)> = part
                .iter()
                .filter_map(|w| Some((whole(w, "nNode")?, num(w, "flWeight") as f32)))
                .filter(|(n, w)| *n < count && (1e-4..1e4).contains(w))
                .take(64)
                .collect();
            if let Some(node) = whole(fit, "nNode").filter(|&n| n < count && !part.is_empty()) {
                among.entry(node).or_insert(part);
            }
        }

        let mut soft = vec![false; skeleton.bones.len()];
        for point in points.iter().filter(|p| !p.fixed) {
            if let Some(bone) = point.bone {
                soft[bone] = true;
            }
        }
        let mut hung = HashMap::new();
        for offset in list("m_CtrlOffsets") {
            if let Some((child, parent)) =
                whole(offset, "nCtrlChild").zip(whole(offset, "nCtrlParent"))
            {
                hung.entry(child).or_insert(parent);
            }
        }
        for i in 0..count {
            let guide = guide(&points, i, &hung);
            let up = |bone: usize| skeleton.bones[bone].parent;
            let mut body = guide;
            while let (true, Some(parent)) = (soft[body], up(body)) {
                body = parent;
            }
            (points[i].guide, points[i].body) = (guide, body);
        }
        let away = skeleton.stand(&skeleton.rest());
        let away = away.iter().map(Place::back).collect();
        let mut order: Vec<(usize, usize)> = points
            .iter()
            .enumerate()
            .filter(|(i, p)| {
                let placed = held.contains_key(i) || among.contains_key(i);
                !p.fixed && (!p.driven || placed)
            })
            .filter_map(|(i, p)| Some((p.bone?, i)))
            .collect();
        order.sort_unstable();
        order.dedup_by_key(|(bone, _)| *bone);
        Some(Self {
            away,
            points,
            rods,
            stiff,
            bodies,
            walls,
            held,
            among,
            order,
        })
    }

    /// Lets the cloth hang and swing over poses that are `times` apart, and ends as
    /// it began when they do.
    pub fn sway(&self, skeleton: &Skeleton, times: &[f32], poses: &mut [Vec<Place>]) {
        if poses.is_empty() || times.len() != poses.len() || self.order.is_empty() {
            return;
        }
        let seconds = times[times.len() - 1].max(0.0);
        let steps = ((seconds * RATE) as usize).min(MAX_STEPS);
        let step = self.rods.len()
            + self.stiff.len()
            + self.walls.len()
            + (self.bodies.len() + 1) * self.points.len();
        if step * ROUNDS * (SETTLE + 2 * steps) > MAX_WORK
            || poses.len() * self.points.len() > MAX_PLACES
        {
            return;
        }
        let stands: Vec<Vec<Place>> = poses.iter().map(|p| skeleton.stand(p)).collect();
        let goals: Vec<Moment> = stands.iter().map(|s| self.moment(s)).collect();
        let mut run = Run::new(self, &goals[0]);
        for step in 0..SETTLE {
            // Thick air at first, so nothing starts to swing.
            let slow = 0.3 * (1.0 - step as f32 / SETTLE as f32);
            run.step(&goals[0], slow);
        }
        if times.len() == 1 || steps == 0 {
            for (pose, stand) in poses.iter_mut().zip(&stands) {
                self.write(skeleton, &run, stand, pose);
            }
            return;
        }
        // Once around to get into the swing of it, then once more to keep.
        let mut kept: Vec<Vec<Vec3>> = Vec::with_capacity(poses.len());
        for around in 0..2 {
            let mut frame = 0;
            for step in 0..=steps {
                let time = step as f32 / steps as f32 * seconds;
                while frame + 2 < times.len() && times[frame + 1] < time {
                    frame += 1;
                }
                let span = (times[frame + 1] - times[frame]).max(1e-6);
                let part = ((time - times[frame]) / span).clamp(0.0, 1.0);
                let goal = goals[frame].toward(&goals[frame + 1], part);
                if step > 0 || around > 0 {
                    run.step(&goal, 0.0);
                }
                while around == 1 && kept.len() < times.len() && times[kept.len()] <= time + 1e-4 {
                    kept.push(run.at.clone());
                }
            }
        }
        while kept.len() < times.len() {
            kept.push(run.at.clone());
        }
        // What is left between the end and the start is spread over the clip, seen
        // from what carries each point.
        let last = kept.len() - 1;
        let gaps: Vec<Vec3> = (0..self.points.len())
            .map(|i| {
                let own = |f: usize| goals[f].carry[i].back().point(kept[f][i]);
                sub(own(0), own(last))
            })
            .collect();
        for (f, pose) in poses.iter_mut().enumerate() {
            let part = times[f] / seconds.max(1e-6);
            run.now.clone_from(&goals[f]);
            for (i, gap) in gaps.iter().enumerate() {
                run.at[i] = add(kept[f][i], rotate(goals[f].carry[i].turn, *gap), part);
            }
            self.write(skeleton, &run, &stands[f], pose);
        }
    }

    /// Where a clip would put every point.
    fn moment(&self, stand: &[Place]) -> Moment {
        let level = |p: Place| Place { size: 1.0, ..p };
        let moved = |bone: usize| level(stand[bone]).then(&level(self.away[bone]));
        let goal = |p: &Point| match p.bone {
            Some(bone) => level(stand[bone]),
            None => moved(p.guide).then(&p.start),
        };
        Moment {
            goal: self.points.iter().map(goal).collect(),
            carry: self.points.iter().map(|p| moved(p.body)).collect(),
        }
    }

    fn write(&self, skeleton: &Skeleton, run: &Run, stand: &[Place], pose: &mut [Place]) {
        let turns = run.turns();
        let mut now = stand.to_vec();
        let mut place: Vec<Option<Place>> = vec![None; now.len()];
        for &(bone, point) in &self.order {
            let start = &self.points[point].start;
            let mut at = run.at[point];
            if let Some(to) = self.held.get(&point) {
                let away = sub(start.at, self.points[*to].start.at);
                at = add(run.at[*to], rotate(turns[point], away), 1.0);
            }
            if let Some(part) = self.among.get(&point) {
                let sum: f32 = part.iter().map(|(_, w)| w).sum();
                let mut middle = [[0.0; 3]; 2];
                for &(n, w) in part {
                    middle[0] = add(middle[0], self.points[n].start.at, w / sum);
                    middle[1] = add(middle[1], run.at[n], w / sum);
                }
                let away = sub(start.at, middle[0]);
                at = add(middle[1], rotate(turns[point], away), 1.0);
            }
            if at.iter().all(|v| v.is_finite()) {
                place[bone] = Some(Place {
                    turn: normalized(product(turns[point], start.turn)),
                    at,
                    size: stand[bone].size,
                });
            }
        }
        // Everything else keeps its place on its parent.
        for i in 0..now.len() {
            let parent = skeleton.bones[i].parent;
            now[i] = parent.map_or(pose[i], |p| now[p].then(&pose[i]));
            if let Some(own) = place[i] {
                now[i] = own;
                pose[i] = parent.map_or(own, |p| now[p].back().then(&own));
            }
        }
    }
}

/// The sides of panels, for points that would hang on nothing without them.
fn seams(points: &[Point], rods: &[Rod], panels: &[Vec<usize>]) -> Vec<Rod> {
    let mut held: Vec<bool> = points.iter().map(|p| p.fixed || p.driven).collect();
    let mut grew = true;
    while grew {
        grew = false;
        for [a, b] in rods.iter().map(|r| r.ends) {
            if held[a] != held[b] {
                (held[a], held[b], grew) = (true, true, true);
            }
        }
    }
    let mut known = HashSet::new();
    let mut seams = Vec::new();
    for panel in panels {
        for (i, &a) in panel.iter().enumerate() {
            for &b in &panel[i + 1..] {
                let ends = [a.min(b), a.max(b)];
                let loose = !held[a] || !held[b];
                if a == b || !loose || !known.insert(ends) {
                    continue;
                }
                let away = sub(points[a].start.at, points[b].start.at);
                let long = dot(away, away).sqrt();
                let weight = |i: usize| if points[i].fixed { 0.0 } else { 1.0 };
                let sum: f32 = weight(ends[0]) + weight(ends[1]);
                seams.push(Rod {
                    ends,
                    least: long,
                    most: long,
                    share: weight(ends[0]) / sum.max(1.0),
                    strength: 1.0,
                    follows: false,
                });
            }
        }
    }
    seams
}

/// The bone nearest to a point among those it hangs on.
fn guide(points: &[Point], of: usize, hung: &HashMap<usize, usize>) -> usize {
    let mut at = of;
    for _ in 0..points.len() {
        if let Some(bone) = points[at].bone {
            return bone;
        }
        match points[at].parent.or_else(|| hung.get(&at).copied()) {
            Some(up) if up < points.len() => at = up,
            _ => break,
        }
    }
    let far = |p: &Point| {
        let d = sub(p.start.at, points[of].start.at);
        dot(d, d)
    };
    let boned = points.iter().filter_map(|p| Some((far(p), p.bone?)));
    let nearest = boned.min_by(|a, b| a.0.total_cmp(&b.0));
    nearest.map_or(0, |(_, bone)| bone)
}

/// What a clip says at one time.
#[derive(Debug, Clone)]
struct Moment {
    /// Where it would put every point.
    goal: Vec<Place>,
    /// How far the body that carries each point has moved from its first pose.
    carry: Vec<Place>,
}

impl Moment {
    fn toward(&self, next: &Self, part: f32) -> Self {
        let mix = |a: &[Place], b: &[Place]| {
            let all = a.iter().zip(b);
            all.map(|(a, b)| Place {
                turn: between(a.turn, b.turn, part),
                at: add(a.at, sub(b.at, a.at), part),
                size: 1.0,
            })
            .collect()
        };
        Self {
            goal: mix(&self.goal, &next.goal),
            carry: mix(&self.carry, &next.carry),
        }
    }
}

struct Run<'a> {
    cloth: &'a Cloth,
    now: Moment,
    at: Vec<Vec3>,
    before: Vec<Vec3>,
}

impl<'a> Run<'a> {
    fn new(cloth: &'a Cloth, now: &Moment) -> Self {
        // Starts as it was made, carried by the body.
        let carried = cloth.points.iter().zip(&now.carry);
        let at: Vec<Vec3> = carried.map(|(p, carry)| carry.point(p.start.at)).collect();
        Self {
            cloth,
            now: now.clone(),
            before: at.clone(),
            at,
        }
    }

    fn step(&mut self, now: &Moment, slow: f32) {
        self.now.clone_from(now);
        let goal = &now.goal;
        let points = &self.cloth.points;
        let fall = 1.0 / (RATE * RATE);
        for (i, p) in points.iter().enumerate() {
            let own = goal[i].at;
            if p.fixed || p.driven {
                self.at[i] = own;
                continue;
            }
            let speed = sub(self.at[i], self.before[i]).map(|v| v * (1.0 - p.slow.max(slow)));
            self.before[i] = self.at[i];
            let mut at = add(self.at[i], speed, 1.0);
            at[2] -= p.fall * fall;
            self.at[i] = add(at, sub(own, at), p.pull);
        }
        for _ in 0..ROUNDS {
            self.straighten();
            for rod in &self.cloth.rods {
                self.stretch(rod);
            }
            self.keep_out();
        }
        for (i, p) in points.iter().enumerate() {
            if p.fixed {
                continue;
            }
            if let Some(leash) = p.leash {
                let away = sub(self.at[i], goal[i].at);
                let far = dot(away, away).sqrt();
                if far > leash {
                    self.at[i] = add(goal[i].at, away, leash / far);
                }
            }
            if self.at[i].iter().any(|v| !v.is_finite() || v.abs() > 1e6) {
                self.at[i] = goal[i].at;
                self.before[i] = goal[i].at;
            }
        }
    }

    fn stretch(&mut self, rod: &Rod) {
        let [a, b] = rod.ends;
        let away = sub(self.at[b], self.at[a]);
        let far = dot(away, away).sqrt();
        let wanted = if rod.follows {
            let own = sub(self.now.goal[b].at, self.now.goal[a].at);
            dot(own, own).sqrt()
        } else {
            far.clamp(rod.least, rod.most.max(rod.least))
        };
        if far < 1e-4 || wanted == far {
            return;
        }
        let change = (far - wanted) / far * rod.strength.min(1.0);
        let points = &self.cloth.points;
        if !points[a].fixed {
            self.at[a] = add(self.at[a], away, change * rod.share.min(1.0));
        }
        if !points[b].fixed {
            self.at[b] = add(self.at[b], away, -change * (1.0 - rod.share).max(0.0));
        }
    }

    /// Links that resist bending turn back toward their old direction.
    fn straighten(&mut self) {
        let points = &self.cloth.points;
        let mut turns: Vec<Option<Quat>> = vec![None; points.len()];
        for &([from, to], much) in &self.cloth.stiff {
            let turn = turns[from].unwrap_or(self.now.carry[from].turn);
            let way = rotate(turn, sub(points[to].start.at, points[from].start.at));
            let wanted = add(self.at[from], way, 1.0);
            let much = 1.0 - (1.0 - much).powf(STIFFNESS);
            self.at[to] = add(self.at[to], sub(wanted, self.at[to]), much);
            let now = sub(self.at[to], self.at[from]);
            turns[to] = Some(normalized(product(arc(way, now), turn)));
        }
    }

    fn keep_out(&mut self) {
        let points = &self.cloth.points;
        for (body, stops) in &self.cloth.bodies {
            let free = |i: usize| points[i].fixed || stops.as_ref().is_some_and(|s| !s[i]);
            let (on, ends) = match body {
                Body::Limb { on, ends } => (*on, *ends),
                Body::Box { on, place, half } => {
                    let place = self.now.goal[*on].then(place);
                    let back = place.back();
                    for (i, p) in points.iter().enumerate().filter(|(i, _)| !free(*i)) {
                        let mut own = back.point(self.at[i]);
                        let deep: Vec3 = std::array::from_fn(|k| half[k] + p.radius - own[k].abs());
                        if deep.iter().all(|d| *d > 0.0) {
                            let k = (0..3).min_by(|a, b| deep[*a].total_cmp(&deep[*b]));
                            let k = k.unwrap_or(0);
                            own[k] += deep[k] * own[k].signum();
                            self.at[i] = place.point(own);
                        }
                    }
                    continue;
                }
            };
            let place = self.now.goal[on];
            let [a, b] = ends.map(|(at, _)| place.point(at));
            let along = sub(b, a);
            let long = dot(along, along);
            for (i, p) in points.iter().enumerate().filter(|(i, _)| !free(*i)) {
                let part = if long > 1e-6 {
                    (dot(sub(self.at[i], a), along) / long).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let near = add(a, along, part);
                let radius = ends[0].1 + (ends[1].1 - ends[0].1) * part + p.radius;
                let away = sub(self.at[i], near);
                let far = dot(away, away).sqrt();
                if far < radius && far > 1e-4 {
                    self.at[i] = add(near, away, radius / far);
                }
            }
        }
        for wall in &self.cloth.walls {
            let on = self.now.goal[wall.on];
            let way = rotate(on.turn, wall.way);
            let deep = wall.far - dot(sub(self.at[wall.point], on.at), way);
            if deep > 0.0 {
                self.at[wall.point] = add(self.at[wall.point], way, deep);
            }
        }
        for (i, p) in points.iter().enumerate() {
            if p.grounded && !p.fixed {
                self.at[i][2] = self.at[i][2].max(p.radius);
            }
        }
    }

    /// How far every point has turned from how it started.
    fn turns(&self) -> Vec<Quat> {
        let points = &self.cloth.points;
        let mut turns: Vec<Quat> = self.now.carry.iter().map(|c| c.turn).collect();
        let start = |a: usize, b: usize| sub(points[b].start.at, points[a].start.at);
        let now = |a: usize, b: usize| sub(self.at[b], self.at[a]);
        for &(_, i) in &self.cloth.order {
            let p = &points[i];
            if let Some([a, b, c, d]) = p.frame {
                let turn = turn_between([start(a, b), start(c, d)], [now(a, b), now(c, d)]);
                if let Some(turn) = turn {
                    turns[i] = turn;
                    continue;
                }
            }
            if let Some(parent) = p.parent {
                turns[i] = turns[parent];
            }
            if p.driven {
                continue;
            }
            // Chains point at their next link, and the last one as the one before.
            let next = p.child.map(|c| (i, c)).or(p.parent.map(|p| (p, i)));
            if let Some((a, b)) = next {
                let way = rotate(turns[i], start(a, b));
                turns[i] = normalized(product(arc(way, now(a, b)), turns[i]));
            }
        }
        turns
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::skeleton::Bone;
    use super::super::testing::kv;
    use super::*;

    const LINK: f32 = 10.0;

    /// A hip with a chain of three links, made sticking out to the side.
    fn chain() -> (Skeleton, Value) {
        let names = ["hip", "chain_0", "chain_1", "chain_2"];
        let bone = |i: usize| Bone {
            name: names[i].into(),
            parent: i.checked_sub(1),
            rest: Place {
                at: if i == 0 {
                    [0.0, 0.0, 40.0]
                } else {
                    [0.0, LINK, 0.0]
                },
                ..Place::STILL
            },
        };
        let skeleton = Skeleton::new((0..4).map(bone).collect()).unwrap();
        let start = |i: usize| json!([0.0, i as f32 * LINK, 40.0, 1.0, 0.0, 0.0, 0.0, 1.0]);
        let rod = |a: usize, b: usize| {
            json!({ "nNode": [a, b], "flMinDist": LINK, "flMaxDist": LINK,
                    "flWeight0": if a == 1 { 0.0 } else { 0.5 }, "flRelaxationFactor": 1.0 })
        };
        let pull = json!({ "flGravity": 360.0, "flPointDamping": 0.0,
                           "flAnimationForceAttraction": 0.0,
                           "flAnimationVertexAttraction": 0.1 });
        let data = json!({
            "m_CtrlName": names,
            "m_nStaticNodes": 2,
            "m_nFirstPositionDrivenNode": 4,
            "m_SkelParents": [-1, 0, 1, 2],
            "m_InitPose": (0..4).map(start).collect::<Vec<_>>(),
            "m_NodeInvMasses": [0.0, 0.0, 1.0, 1.0],
            "m_NodeIntegrator": vec![pull; 4],
            "m_Rods": [rod(1, 2), rod(2, 3)],
            "m_flDefaultGravityScale": 1.0,
        });
        (skeleton, data)
    }

    fn swayed(skeleton: &Skeleton, data: &Value, frames: usize) -> Vec<Vec<Place>> {
        let cloth = Cloth::read(&kv(data), skeleton).unwrap();
        let times: Vec<f32> = (0..frames).map(|f| f as f32 / 30.0).collect();
        let mut poses = vec![skeleton.rest(); frames];
        cloth.sway(skeleton, &times, &mut poses);
        poses
    }

    fn near(a: Vec3, b: Vec3, by: f32) {
        let far = sub(a, b).iter().any(|v| v.abs() > by);
        assert!(!far, "{a:?} is not {b:?}");
    }

    #[test]
    fn a_chain_falls_and_turns_with_its_links() {
        let (skeleton, data) = chain();
        for frames in [1, 20] {
            let poses = swayed(&skeleton, &data, frames);
            let stand = skeleton.stand(&poses[frames - 1]);
            near(stand[1].at, [0.0, LINK, 40.0], 0.01);
            near(stand[2].at, [0.0, LINK, 30.0], 0.6);
            near(stand[3].at, [0.0, LINK, 20.0], 1.0);
            // What pointed at the next link still does.
            near(
                rotate(stand[2].turn, [0.0, 1.0, 0.0]),
                [0.0, 0.0, -1.0],
                0.1,
            );
        }
    }

    #[test]
    fn walls_and_chosen_points_hold_cloth_too() {
        let (skeleton, data) = chain();
        let height = |data: &Value| {
            let poses = swayed(&skeleton, data, 1);
            skeleton.stand(&poses[0])[2].at[2]
        };
        let mut walled = data.clone();
        walled["m_CollisionPlanes"] = json!([{
            "nCtrlParent": 1, "nChildNode": 2, "flStrength": 1.0,
            "m_Plane": { "m_vNormal": [0.0, 0.0, 1.0], "m_flOffset": -4.0 },
        }]);
        assert!(height(&data) < 32.0 && height(&walled) > 35.0);
        let from_ball = |data: &Value| {
            let poses = swayed(&skeleton, data, 1);
            let at = skeleton.stand(&poses[0])[2].at;
            (at[1] - 14.0).hypot(at[2] - 30.0)
        };
        let mut chosen = data.clone();
        chosen["m_VertexMaps"] = json!([{ "nVertexBase": 2, "nVertexCount": 2, "nMapOffset": 1 }]);
        chosen["m_SphereRigids"] =
            json!([{ "nNode": 0, "nVertexMapIndex": 0, "vSphere": [0.0, 14.0, -10.0, 6.0] }]);
        chosen["m_VertexMapValues"] = json!([0.0, 255.0, 255.0]);
        assert!(from_ball(&chosen) > 5.9);
        chosen["m_VertexMapValues"] = json!([255.0, 0.0, 0.0]);
        assert!(from_ball(&chosen) < 4.5);
        chosen["m_VertexMaps"] = json!([]);
        assert!(from_ball(&chosen) < 4.5);
    }

    #[test]
    fn panels_hold_what_no_link_does() {
        let (skeleton, mut data) = chain();
        data["m_Rods"] = json!([]);
        data["m_Quads"] = json!([{ "nNode": [1, 2, 3, 3] }, { "nNode": [1, 9, 2] }]);
        let poses = swayed(&skeleton, &data, 1);
        let stand = skeleton.stand(&poses[0]);
        near(stand[3].at, [0.0, LINK, 20.0], 1.0);
    }

    #[test]
    fn the_body_holds_cloth_up() {
        let (skeleton, mut data) = chain();
        data["m_TaperedCapsuleRigids"] = json!([{
            "nNode": 0, "nCollisionMask": 15, "nVertexMapIndex": 65535, "nFlags": 0,
            "vSphere": [[-20.0, 24.0, -12.0, 8.0], [20.0, 24.0, -12.0, 8.0]],
        }]);
        let poses = swayed(&skeleton, &data, 1);
        let stand = skeleton.stand(&poses[0]);
        for link in &stand[2..] {
            let away = [link.at[1] - 24.0, link.at[2] - 28.0];
            assert!(away[0].hypot(away[1]) > 7.9, "{away:?}");
        }
    }

    #[test]
    fn a_clip_ends_as_it_began() {
        let (skeleton, data) = chain();
        let cloth = Cloth::read(&kv(&data), &skeleton).unwrap();
        let times: Vec<f32> = (0..=30).map(|f| f as f32 / 30.0).collect();
        let mut poses = vec![skeleton.rest(); 31];
        for (pose, time) in poses.iter_mut().zip(&times) {
            pose[0].at[1] = 6.0 * (time * std::f32::consts::TAU).sin();
        }
        cloth.sway(&skeleton, &times, &mut poses);
        let end = |f: usize| skeleton.stand(&poses[f])[3].at;
        near(end(0), end(30), 0.01);
        assert!((end(8)[1] - end(0)[1]).abs() > 1.0);
    }

    #[test]
    fn cloth_that_takes_too_long_is_left_alone() {
        let (skeleton, mut data) = chain();
        let link = json!({ "nNode": [1, 2], "flMaxDist": 10.0, "flWeight0": 0.5,
                           "flRelaxationFactor": 1.0 });
        data["m_Rods"] = vec![link; MAX_RODS + 5].into();
        let cloth = Cloth::read(&kv(&data), &skeleton).unwrap();
        assert_eq!(cloth.rods.len(), MAX_RODS);
        let mut poses = vec![skeleton.rest(); 2];
        cloth.sway(&skeleton, &[0.0, 1e6], &mut poses);
        assert_eq!(poses[1], skeleton.rest());
    }

    #[test]
    fn nonsense_changes_nothing_or_little() {
        let (skeleton, data) = chain();
        let read = |data: &Value| Cloth::read(&kv(data), &skeleton);
        let with = |key: &str, value: Value| {
            let mut data = data.clone();
            data[key] = value;
            data
        };
        assert!(read(&json!({})).is_none());
        assert!(read(&with("m_nStaticNodes", json!(0))).is_none());
        assert!(read(&with("m_nStaticNodes", json!(1e18))).is_none());
        assert!(read(&with("m_InitPose", json!([[1.0]]))).is_none());
        for bad in [
            with("m_SkelParents", json!([1, 2, 3, 1])),
            with("m_SkelParents", json!([9, -4, 1e30, 77])),
            with(
                "m_Rods",
                json!([{ "nNode": [2, 99], "flMaxDist": 1e30 }, { "nNode": 3 }]),
            ),
            with(
                "m_NodeBases",
                json!([{ "nNode": 2, "nNodeX0": 2, "nNodeX1": 2,
                                         "nNodeY0": 3, "nNodeY1": 3 }]),
            ),
            with("m_FitMatrices", json!([{ "nNode": 3, "nEnd": 5000 }])),
            with(
                "m_Twists",
                json!([{ "nNodeOrient": 3, "nNodeEnd": 3, "flSwingRelax": 1e9 }]),
            ),
            with("m_flDefaultGravityScale", json!(1e30)),
        ] {
            let Some(cloth) = read(&bad) else { continue };
            let mut poses = vec![skeleton.rest(); 2];
            cloth.sway(&skeleton, &[0.0, 0.1], &mut poses);
            let all = poses.iter().flatten();
            assert!(all.flat_map(|p| p.at).all(|v| v.is_finite()));
        }
    }
}
