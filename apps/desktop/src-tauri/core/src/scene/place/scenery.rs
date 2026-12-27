//! What a map lays over and around its geometry: pictures on walls, grass,
//! light glows, cables and the sky.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use super::super::bsp::{
    add, cross, dot, length, mix, mul, sub, u16_at, unit, Overlay, SURF_HIDDEN, V3,
};
use super::super::keyvalues::numbers;
use super::super::material;
use super::super::pack::{Pack, VERTICES};
use super::super::texture;
use super::super::SCALE;
use super::mesh::{clip, Key, Kind, Mesh, Room};
use super::{bounds, light_byte, rotation, turned, Builder, Placed};

/// Grass farther away than this is never kept, however high the settings.
const GRASS_FAR: f32 = 60.0;
const ROPE_PARTS: usize = 8;
/// Finding out what sees a point, next to the corners `spend` counts.
const SIGHT_EFFORT: usize = 100;

/// Fully seen up to the first distance, gone at the second.
fn grass_fade(b: &Builder) -> [f32; 2] {
    let all = b.bsp.entities.iter();
    let set = all
        .filter(|e| e.class() == "env_detail_controller")
        .map(|e| {
            [
                e.number("fademindist", 400.0),
                e.number("fademaxdist", 1200.0),
            ]
        })
        .next();
    set.unwrap_or([800.0, 1200.0]).map(|v| v * SCALE)
}

impl<'a> Builder<'a> {
    pub(super) fn overlays(&mut self) {
        for overlay in self.bsp.overlays() {
            self.lay(&overlay);
        }
    }

    fn lay(&mut self, o: &Overlay) {
        let Some((_, material)) = self.bsp.material_of(o.texinfo) else {
            return;
        };
        if let Some(look) = self.look(&material.name, false) {
            self.lay_look(o, look);
        }
    }

    fn lay_look(&mut self, o: &Overlay, look: usize) {
        let bsp = self.bsp;
        let l = &self.looks[look];
        if l.map.is_none() || l.sprite {
            return;
        }
        let want_normals = l.env.is_some();
        // Pictures stacked on each other are lifted by their order.
        let lift = 0.3 + 0.1 * f32::from(o.order);
        for &f in &o.faces {
            let Some(face) = bsp.faces.get(f).filter(|_| !self.full()) else {
                continue;
            };
            let Some((info, _)) = bsp.material_of(face.texinfo) else {
                continue;
            };
            let grid = face.disp.and_then(|_| bsp.grid(face));
            let polygon = bsp.polygon(face);
            let points = grid.as_ref().map_or(&polygon, |g| &g.points);
            let flat = grid.as_ref().map_or(&polygon, |g| &g.flat);
            // Every small part of sculpted ground is cut on its own.
            self.spend(1 + points.len() * if grid.is_some() { 16 } else { 1 });
            if points.len() < 3 || info.flags & SURF_HIDDEN != 0 {
                continue;
            }
            let (center, radius) = bounds(points);
            let room = self.room(center);
            if !self.ahead(room, center, radius) {
                continue;
            }
            let corners: Vec<[f32; 7]> = points
                .iter()
                .zip(flat)
                .enumerate()
                .map(|(i, (&p, &base))| {
                    let from = sub(base, o.origin);
                    let luv = match &grid {
                        Some(g) => {
                            let [a, b] = g.at(i);
                            [b, a]
                        }
                        None => [0, 1].map(|k| {
                            let r = info.light[k];
                            let at = dot([r[0], r[1], r[2]], base) + r[3] - face.light_mins[k];
                            at / (face.light_size[k] - 1).max(1) as f32
                        }),
                    };
                    let luv = [0, 1]
                        .map(|k| luv[k].clamp(0.0, 1.0) * (face.light_size[k] - 1) as f32 + 0.5);
                    let up = add(p, mul(o.normal, lift));
                    [
                        dot(from, o.right),
                        dot(from, o.up),
                        up[0],
                        up[1],
                        up[2],
                        luv[0],
                        luv[1],
                    ]
                })
                .collect();
            let polygons: Vec<Vec<[f32; 7]>> = match &grid {
                Some(g) => g
                    .triangles()
                    .iter()
                    .map(|t| t.iter().map(|&i| corners[i as usize]).collect())
                    .collect(),
                None => vec![corners],
            };
            let edge = |pick: fn(f32, f32) -> f32, from: f32, k: usize| {
                o.corners.iter().fold(from, |m, c| pick(m, c[k]))
            };
            let low = [0, 1].map(|k| edge(f32::min, f32::MAX, k));
            let high = [0, 1].map(|k| edge(f32::max, f32::MIN, k));
            let uv = [
                [o.u[0], o.v[0]],
                [o.u[0], o.v[1]],
                [o.u[1], o.v[1]],
                [o.u[1], o.v[0]],
            ];
            let mut patch = None;
            for polygon in &polygons {
                let misses = |k: usize| {
                    polygon.iter().all(|p| p[k] > high[k]) || polygon.iter().all(|p| p[k] < low[k])
                };
                if misses(0) || misses(1) {
                    continue;
                }
                for t in [[0, 1, 2], [0, 2, 3]] {
                    let corners = t.map(|i| o.corners[i]);
                    let Some(cut) = clip(polygon, corners) else {
                        continue;
                    };
                    if patch.is_none() {
                        patch = self.light.patch(bsp, face, false);
                    }
                    let Some(patch) = patch else { break };
                    let key = Key {
                        cube: self.cube(look, center),
                        ..Key::new(room, Kind::Over, look)
                    };
                    let world: Vec<V3> = cut.iter().map(|c| [c[2], c[3], c[4]]).collect();
                    let facing = cross(sub(world[1], world[0]), sub(world[2], world[0]));
                    let points: Vec<V3> = world.iter().map(|&p| self.scene(room, p)).collect();
                    let look = &self.looks[look];
                    let uvs: Vec<[f32; 2]> = cut
                        .iter()
                        .map(|c| {
                            let w = weights(corners, [c[0], c[1]]);
                            look.shifted(
                                [0, 1].map(|k| (0..3).map(|i| w[i] * uv[t[i]][k]).sum::<f32>()),
                            )
                        })
                        .collect();
                    let mesh = self.mesh(key);
                    let first = mesh.start();
                    let count = points.len() as u32;
                    mesh.points.extend(points);
                    mesh.uvs.extend(uvs);
                    mesh.second.extend(cut.iter().map(|c| [c[5], c[6]]));
                    mesh.patches
                        .extend(std::iter::repeat_n(patch, count as usize));
                    if want_normals {
                        mesh.normals
                            .extend(std::iter::repeat_n(turned(o.normal), count as usize));
                    }
                    for i in 2..count {
                        // Seen from the side the picture faces.
                        if dot(facing, o.normal) > 0.0 {
                            mesh.triangles.extend([first, first + i - 1, first + i]);
                        } else {
                            mesh.triangles.extend([first, first + i, first + i - 1]);
                        }
                    }
                    self.indices += (count as usize - 2) * 3;
                }
            }
        }
    }

    /// Marks the game itself puts on the nearest wall when a match starts.
    pub(super) fn decals(&mut self) {
        let bsp = self.bsp;
        for e in &bsp.entities {
            let named = e.text("targetname").is_some();
            if e.class() != "infodecal" || named || self.full() {
                continue;
            }
            let (Some(name), Some(at)) = (e.text("texture"), e.vector("origin")) else {
                continue;
            };
            let Some(look) = self.look(&name.to_lowercase(), false) else {
                continue;
            };
            let Some(map) = self.looks[look].map.clone() else {
                continue;
            };
            let Some(size) = self.size_of(&map) else {
                continue;
            };
            let scale = self.looks[look].decal_scale;
            let half = size.map(|s| (s * scale / 2.0).clamp(0.5, 512.0));
            let mut done: Vec<V3> = Vec::new();
            self.spend(bsp.faces_of(0).end);
            for (i, face) in bsp.faces.iter().enumerate().take(bsp.faces_of(0).end) {
                if face.disp.is_some() {
                    continue;
                }
                let normal = bsp.normal(face);
                let Some(plane) = bsp.planes.get(face.plane) else {
                    continue;
                };
                let off = dot(plane.normal, at) - plane.dist;
                if off.abs() > 4.0 {
                    continue;
                }
                self.spend(face.edges);
                let (center, radius) = bounds(&bsp.polygon(face));
                if length(sub(center, at)) > radius + half[0].max(half[1]) {
                    continue;
                }
                // Walls keep pictures upright; floors and ceilings follow the map's axes.
                let (right, down) = if normal[2].abs() > 0.707 {
                    let down = cross([1.0, 0.0, 0.0], normal);
                    (cross(normal, down), down)
                } else {
                    let right = cross(normal, [0.0, 0.0, -1.0]);
                    (right, cross(right, normal))
                };
                if done.len() > 4 {
                    break;
                }
                done.push(normal);
                self.lay_look(
                    &Overlay {
                        texinfo: 0,
                        faces: vec![i],
                        order: 0,
                        u: [0.0, 1.0],
                        v: [0.0, 1.0],
                        corners: [
                            [-half[0], -half[1]],
                            [-half[0], half[1]],
                            [half[0], half[1]],
                            [half[0], -half[1]],
                        ],
                        origin: at,
                        normal,
                        right: unit(right),
                        up: unit(down),
                    },
                    look,
                );
            }
        }
    }

    fn size_of(&mut self, path: &str) -> Option<[f32; 2]> {
        if let Some(&known) = self.sizes.get(path) {
            return known;
        }
        let size = self
            .read(path)
            .map(|head| [16, 18].map(|at| f32::from(u16_at(&head, at))))
            .filter(|s| s[0] > 0.0 && s[1] > 0.0);
        self.sizes.insert(path.to_string(), size);
        size
    }

    fn leaf_seen(&self, leaf: usize) -> bool {
        self.bsp
            .leaves
            .get(leaf)
            .is_some_and(|l| self.viewer.cluster(l.cluster))
    }

    /// Small models scattered over the ground.
    pub(super) fn rocks(&self) -> Vec<Placed<'a>> {
        let fade = grass_fade(self)[1] / SCALE;
        let bsp = self.bsp;
        bsp.details
            .iter()
            .filter(|d| d.model && self.leaf_seen(d.leaf))
            .filter_map(|d| {
                Some(Placed {
                    model: bsp.detail_models.get(d.which)?,
                    origin: d.origin,
                    angles: d.angles,
                    skin: 0,
                    scale: 1.0,
                    light_at: None,
                    baked: None,
                    fade: Some(fade),
                    even: Some(d.light),
                    cover: true,
                })
            })
            .collect()
    }

    pub(super) fn grass(&mut self) {
        let bsp = self.bsp;
        let name = bsp
            .entities
            .iter()
            .find(|e| e.class() == "worldspawn")
            .and_then(|e| e.text("detailmaterial"))
            .unwrap_or("detail/detailsprites")
            .to_lowercase();
        if bsp.details.iter().all(|d| d.model) {
            return;
        }
        let Some(look) = self.look(&name, false) else {
            return;
        };
        for d in bsp.details.iter().filter(|d| !d.model) {
            let Some(sprite) = bsp.detail_sprites.get(d.which) else {
                continue;
            };
            let far = length(sub(d.origin, self.viewer.eye)) * SCALE;
            if far > GRASS_FAR
                || self.full()
                || !self.leaf_seen(d.leaf)
                || !self.viewer.ahead(d.origin, 40.0)
            {
                continue;
            }
            let scale = if d.scale > 0.0 {
                d.scale.min(64.0)
            } else {
                1.0
            };
            let [left, top, right, bottom] = sprite.edges.map(|v| (v * scale).clamp(-512.0, 512.0));
            let [u0, v0, u1, v1] = sprite.uv;
            let corners = [
                ([left, top], [u0, v0]),
                ([right, top], [u1, v0]),
                ([right, bottom], [u1, v1]),
                ([left, bottom], [u0, v1]),
            ];
            let turn = match d.facing {
                0 => None,
                1 => Some("all"),
                _ => Some("up"),
            };
            let light = light_byte(d.light);
            let axes = rotation(d.angles);
            // The second axis points left, the third up.
            let across = [0, 1, 2].map(|i| -axes[i][1]);
            let up = [0, 1, 2].map(|i| axes[i][2]);
            let key = Key {
                turn,
                cover: true,
                ..Key::new(Room::World, Kind::Card, look)
            };
            let foot = self.scene(Room::World, d.origin);
            let placed = corners.map(|([x, y], _)| {
                let p = add(d.origin, add(mul(across, x), mul(up, y)));
                self.scene(Room::World, p)
            });
            let mesh = self.mesh(key);
            let tall = (top - bottom).max(1e-3);
            let cards = corners.iter().zip(placed);
            card(
                mesh,
                cards.map(|(&([x, y], uv), at)| Corner {
                    at: if turn.is_some() { foot } else { at },
                    off: match turn {
                        Some(_) => [x * SCALE, y * SCALE],
                        None => [0.0; 2],
                    },
                    uv,
                    color: [
                        light[0],
                        light[1],
                        light[2],
                        ((y - bottom) / tall * 255.0) as u8,
                    ],
                }),
            );
            self.indices += 6;
        }
    }

    /// Lamps that shine in the player's eyes, and the beams below them.
    pub(super) fn glows(&mut self) {
        let bsp = self.bsp;
        for e in &bsp.entities {
            let Some(at) = e.vector("origin") else {
                continue;
            };
            let flags = e.number("spawnflags", 0.0) as i32;
            let color = e
                .vector("rendercolor")
                .unwrap_or([255.0; 3])
                .map(|c| (c / 255.0).clamp(0.0, 1.0));
            let room = self.room(at);
            let far = length(sub(self.settle(room, at), self.viewer.eye));
            match e.class() {
                "env_sprite" | "env_glow" => {
                    let off = e.text("targetname").is_some() && flags & 1 == 0;
                    let Some(name) = e.text("model").filter(|_| !off && !super::hidden(e)) else {
                        continue;
                    };
                    let mode = e.number("rendermode", 0.0);
                    let mut scale = e.number("scale", 1.0);
                    if scale <= 0.0 {
                        scale = 1.0;
                    }
                    let mut strength = e.number("renderamt", 255.0) / 255.0;
                    if mode == 3.0 {
                        // This kind keeps its size on the screen and dims with distance.
                        scale *= far / 200.0;
                        strength *= (19_000.0 / (far * far).max(1.0)).clamp(0.05, 1.0);
                    }
                    let name = name.to_lowercase();
                    let name = name.trim_end_matches(".spr").trim_end_matches(".vmt");
                    self.glow(name, room, at, Size::Texture(scale), mul(color, strength));
                }
                "env_lightglow" => {
                    let size = [
                        e.number("horizontalglowsize", 0.0),
                        e.number("verticalglowsize", 0.0),
                    ];
                    let (near, full) = (e.number("mindist", 0.0), e.number("maxdist", 0.0));
                    let gone = e.number("outermaxdist", 0.0);
                    // Too close to matter below the first distance, gone past the last.
                    let mut strength = 1.0;
                    if far < full && full > near {
                        strength = ((far - near) / (full - near)).clamp(0.0, 1.0);
                    } else if gone > full && far > full {
                        strength = (1.0 - (far - full) / (gone - full)).clamp(0.0, 1.0);
                    }
                    if flags & 1 != 0 {
                        let axes = rotation(e.vector("angles").unwrap_or_default());
                        let ahead = [0, 1, 2].map(|i| axes[i][0]);
                        let to_eye = unit(sub(self.viewer.eye, at));
                        strength *= dot(ahead, to_eye).max(0.0);
                    }
                    self.glow(
                        "sprites/light_glow02_add_noz",
                        room,
                        at,
                        Size::Units(size),
                        mul(color, strength),
                    );
                }
                "point_spotlight" if flags & 1 != 0 => {
                    let axes = rotation(e.vector("angles").unwrap_or_default());
                    let ahead = [0, 1, 2].map(|i| axes[i][0]);
                    let long = e.number("spotlightlength", 500.0).clamp(1.0, 4096.0);
                    let wide = e.number("spotlightwidth", 50.0).clamp(1.0, 1024.0);
                    self.beam(room, at, add(at, mul(ahead, long)), wide, mul(color, 0.25));
                    let facing = dot(ahead, unit(sub(self.viewer.eye, at))).max(0.0);
                    self.glow(
                        "sprites/light_glow03",
                        room,
                        at,
                        Size::Units([60.0; 2]),
                        mul(color, 0.5 * facing),
                    );
                }
                _ => {}
            }
        }
    }

    fn glow_look(&mut self, name: &str) -> Option<usize> {
        let look = self.look(name, false)?;
        self.looks[look].tag = Some("glow");
        self.looks[look].additive = true;
        self.looks[look].map.is_some().then_some(look)
    }

    fn glow(&mut self, name: &str, room: Room, at: V3, size: Size, color: V3) {
        if color.iter().all(|&c| c < 0.01) || !self.glow_seen(room, at) {
            return;
        }
        let Some(look) = self.glow_look(name) else {
            return;
        };
        let half = match size {
            Size::Units(s) => s.map(|v| v / 2.0),
            Size::Texture(scale) => {
                let map = self.looks[look].map.clone().unwrap_or_default();
                let Some(size) = self.size_of(&map) else {
                    return;
                };
                size.map(|v| v * scale / 2.0)
            }
        };
        let grown = match (&self.sky, room) {
            (Some(s), Room::Sky) => s.scale,
            _ => 1.0,
        };
        let [w, h] = half.map(|v| (v * SCALE * grown).clamp(0.0, 200.0));
        let foot = self.scene(room, at);
        let [r, g, b] = light_byte(color);
        let key = Key {
            turn: Some("all"),
            ..Key::new(room, Kind::Card, look)
        };
        let corners = [
            ([-w, h], [0.0, 0.0]),
            ([w, h], [1.0, 0.0]),
            ([w, -h], [1.0, 1.0]),
            ([-w, -h], [0.0, 1.0]),
        ];
        card(
            self.mesh(key),
            corners.into_iter().map(|(off, uv)| Corner {
                at: foot,
                off,
                uv,
                color: [r, g, b, 255],
            }),
        );
        self.indices += 6;
    }

    fn glow_seen(&self, room: Room, at: V3) -> bool {
        if self.full() {
            return false;
        }
        self.spend(SIGHT_EFFORT);
        let cluster = || {
            // Lamps often sit just inside a wall.
            let near = self.bsp.cluster_at(mix(at, self.viewer.eye, 0.02));
            self.bsp.cluster_at(at).or(near)
        };
        self.ahead(room, at, 32.0)
            && (room == Room::Sky || cluster().is_some_and(|c| self.viewer.cluster(c as i32)))
    }

    fn beam(&mut self, room: Room, from: V3, to: V3, wide: f32, color: V3) {
        if !self.glow_seen(room, from) {
            return;
        }
        let Some(look) = self.glow_look("sprites/glow_test02") else {
            return;
        };
        let along = sub(to, from);
        let side = unit(cross(along, sub(self.settle(room, from), self.viewer.eye)));
        let side = mul(side, wide / 2.0);
        let [r, g, b] = light_byte(color);
        let key = Key::new(room, Kind::Card, look);
        let corners = [
            (sub(from, side), [0.0, 0.0], [r, g, b, 255]),
            (add(from, side), [1.0, 0.0], [r, g, b, 255]),
            (add(to, side), [1.0, 1.0], [0, 0, 0, 0]),
            (sub(to, side), [0.0, 1.0], [0, 0, 0, 0]),
        ]
        .map(|(p, uv, color)| Corner {
            at: self.scene(room, p),
            off: [0.0; 2],
            uv,
            color,
        });
        card(self.mesh(key), corners.into_iter());
        self.indices += 6;
    }

    /// Cables hang between named points, each naming the next.
    pub(super) fn ropes(&mut self) {
        let bsp = self.bsp;
        let mut named = HashMap::new();
        for e in &bsp.entities {
            if let Some(name) = e.text("targetname") {
                named.entry(name.to_ascii_lowercase()).or_insert(e);
            }
        }
        for e in &bsp.entities {
            if !matches!(e.class(), "move_rope" | "keyframe_rope") {
                continue;
            }
            let Some(next) = e.text("nextkey") else {
                continue;
            };
            let end = named.get(&next.to_ascii_lowercase());
            let (Some(a), Some(b)) = (e.vector("origin"), end.and_then(|n| n.vector("origin")))
            else {
                continue;
            };
            let room = self.room(a);
            let middle = mix(a, b, 0.5);
            let span = length(sub(b, a));
            if span < 1.0
                || room != self.room(b)
                || !self.ahead(room, middle, span / 2.0)
                || !(self.glow_seen(room, a)
                    || self.glow_seen(room, middle)
                    || self.glow_seen(room, b))
            {
                continue;
            }
            let name = e.text("ropematerial").unwrap_or("cable/cable.vmt");
            let name = name.to_lowercase();
            let Some(look) = self.look(name.trim_end_matches(".vmt"), false) else {
                continue;
            };
            self.looks[look].tag = Some("rope");
            self.looks[look].double = true;
            // The game shortens every cable by 100 units before it hangs.
            let long = (span + e.number("slack", 25.0) - 100.0).max(span * 1.001);
            let sag = (0.375 * span * (long - span)).sqrt().min(span);
            let wide = e.number("width", 2.0).clamp(0.1, 64.0) / 2.0;
            let light = {
                let cube = bsp.ambient(middle);
                let sum = cube.iter().fold([0.0; 3], |m, c| add(m, *c));
                light_byte(mul(sum, 1.0 / 6.0))
            };
            let along = unit(sub(b, a));
            let at = |i: usize| {
                let k = i as f32 / ROPE_PARTS as f32;
                let mut p = mix(a, b, k);
                p[2] -= sag * 4.0 * k * (1.0 - k);
                (p, k)
            };
            let mut points = Vec::new();
            for i in 0..=ROPE_PARTS {
                let (p, k) = at(i);
                let to = sub(self.settle(room, p), self.viewer.eye);
                let side = mul(unit(cross(along, to)), wide);
                let v = k * span / 64.0;
                points.push((self.scene(room, sub(p, side)), [0.0, v]));
                points.push((self.scene(room, add(p, side)), [1.0, v]));
            }
            let mesh = self.mesh(Key::new(room, Kind::Vertex, look));
            let first = mesh.start();
            for (p, uv) in points {
                mesh.points.push(p);
                mesh.uvs.push(uv);
                mesh.colors.push([light[0], light[1], light[2], 255]);
            }
            for i in 0..ROPE_PARTS as u32 {
                let a = first + i * 2;
                mesh.triangles
                    .extend([a, a + 1, a + 2, a + 1, a + 3, a + 2]);
            }
            self.indices += ROPE_PARTS * 6;
        }
    }

    pub(super) fn card_extras(&self, key: &Key, x: &mut Map<String, Value>) {
        if let Some(turn) = key.turn {
            x.insert("turn".into(), turn.into());
        }
        if key.cover {
            x.insert("tag".into(), "grass".into());
            x.insert("fade".into(), json!(grass_fade(self)));
        }
    }

    pub(super) fn flat_sky(&self, pack: &mut Pack) -> Vec<usize> {
        let name = self
            .bsp
            .entities
            .iter()
            .find_map(|e| e.text("skyname"))
            .unwrap_or("")
            .to_lowercase();
        // Seen from inside: top left, top right, bottom right, bottom left.
        let sides: [(&str, [V3; 4]); 5] = [
            (
                "ft",
                [
                    [1.0, 1.0, 1.0],
                    [1.0, -1.0, 1.0],
                    [1.0, -1.0, -1.0],
                    [1.0, 1.0, -1.0],
                ],
            ),
            (
                "lf",
                [
                    [1.0, -1.0, 1.0],
                    [-1.0, -1.0, 1.0],
                    [-1.0, -1.0, -1.0],
                    [1.0, -1.0, -1.0],
                ],
            ),
            (
                "bk",
                [
                    [-1.0, -1.0, 1.0],
                    [-1.0, 1.0, 1.0],
                    [-1.0, 1.0, -1.0],
                    [-1.0, -1.0, -1.0],
                ],
            ),
            (
                "rt",
                [
                    [-1.0, 1.0, 1.0],
                    [1.0, 1.0, 1.0],
                    [1.0, 1.0, -1.0],
                    [-1.0, 1.0, -1.0],
                ],
            ),
            (
                "up",
                [
                    [1.0, -1.0, 1.0],
                    [1.0, 1.0, 1.0],
                    [-1.0, 1.0, 1.0],
                    [-1.0, -1.0, 1.0],
                ],
            ),
        ];
        let mut out = Vec::new();
        for (side, corners) in sides {
            let Some(m) = material::read(&self.files, &format!("skybox/{name}{side}")) else {
                continue;
            };
            let read = |path: Option<String>| {
                let mut made = texture::read(&self.read(&path?)?, 1024, 0).ok()?;
                made.clamp = [true; 2];
                made.mips.truncate(1);
                Some(made)
            };
            let Some(picture) = read(m.texture("$basetexture")) else {
                continue;
            };
            let map = pack.texture(&picture);
            // Low skies store only their upper half and say so with a scale.
            let scale = m
                .text("$basetexturetransform")
                .and_then(|t| t.to_lowercase().split_once("scale").map(|s| numbers(s.1)))
                .filter(|n| n.len() >= 2)
                .map_or([1.0; 2], |n| [n[0], n[1]]);
            let uvs = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
                .map(|uv: [f32; 2]| [uv[0] * scale[0], uv[1] * scale[1]]);
            let points = corners.map(|c| turned(mul(c, 10.0)));
            let at = pack.floats(&points, Some(VERTICES));
            let uv = pack.floats(&uvs, Some(VERTICES));
            let indices = pack.indices(&[0, 2, 1, 0, 3, 2]);
            pack.materials.push(json!({
                "name": m.name,
                "extras": { "kind": "sky2d", "map": map },
            }));
            pack.meshes.push(json!({
                "name": m.name,
                "primitives": [{
                    "attributes": { "POSITION": at, "TEXCOORD_0": uv },
                    "indices": indices,
                    "material": pack.materials.len() - 1,
                }],
            }));
            pack.nodes
                .push(json!({ "name": m.name, "mesh": pack.meshes.len() - 1 }));
            out.push(pack.nodes.len() - 1);
        }
        out
    }
}

enum Size {
    Units([f32; 2]),
    /// Times the size of its picture.
    Texture(f32),
}

struct Corner {
    at: V3,
    off: [f32; 2],
    uv: [f32; 2],
    color: [u8; 4],
}

fn card(mesh: &mut Mesh, corners: impl Iterator<Item = Corner>) {
    let first = mesh.start();
    for c in corners {
        mesh.points.push(c.at);
        mesh.second.push(c.off);
        mesh.uvs.push(c.uv);
        mesh.colors.push(c.color);
    }
    mesh.fan(first, 4);
}

/// How much each corner of a triangle counts at a point.
fn weights(t: [[f32; 2]; 3], p: [f32; 2]) -> [f32; 3] {
    let turn = |a: [f32; 2], b: [f32; 2], c: [f32; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let area = turn(t[0], t[1], t[2]);
    let (a, b) = (turn(t[1], t[2], p) / area, turn(t[2], t[0], p) / area);
    [a, b, 1.0 - a - b]
}
