//! Collects triangles that can be drawn together, and packs their baked light
//! into shared pictures.

use std::collections::HashMap;

use super::super::bsp::{cross, length, light_of, rows, sub, Bsp, Face, V3};
use super::super::texture::{Format, Texture};
use super::cube::shared_exponent;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Room {
    World,
    /// The far scenery, a small room the game draws behind everything.
    Sky,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Light,
    Vertex,
    Over,
    Unlit,
    Card,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Light => "lm",
            Self::Vertex => "vl",
            Self::Over => "over",
            Self::Unlit => "unlit",
            Self::Card => "card",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Detail {
    Always,
    High,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Key {
    pub room: Room,
    pub kind: Kind,
    pub look: usize,
    pub cube: Option<usize>,
    pub detail: Detail,
    /// The game stops drawing these from far away.
    pub fades: bool,
    /// Uses the light that knows directions.
    pub bumped: bool,
    pub turn: Option<&'static str>,
    /// Grass and small rocks, which every setting can thin out.
    pub cover: bool,
    /// Surfaces of one body of water share a height.
    pub water: Option<usize>,
}

impl Key {
    pub fn new(room: Room, kind: Kind, look: usize) -> Self {
        Self {
            room,
            kind,
            look,
            cube: None,
            detail: Detail::Always,
            fades: false,
            bumped: false,
            turn: None,
            cover: false,
            water: None,
        }
    }
}

#[derive(Debug, Default)]
pub struct Mesh {
    pub points: Vec<V3>,
    pub uvs: Vec<[f32; 2]>,
    /// Pixels inside a light patch, or how far a card's corner is from its foot.
    pub second: Vec<[f32; 2]>,
    pub patches: Vec<u32>,
    pub colors: Vec<[u8; 4]>,
    pub normals: Vec<V3>,
    pub triangles: Vec<u32>,
    pub fade: Option<[f32; 2]>,
}

impl Mesh {
    pub fn start(&self) -> u32 {
        self.points.len() as u32
    }

    pub fn fan(&mut self, first: u32, corners: u32) {
        for i in 2..corners {
            self.triangles.extend([first, first + i, first + i - 1]);
        }
    }

    pub fn fades(&mut self, at: f32) {
        let now = self.fade.get_or_insert([at, at]);
        *now = [now[0].min(at), now[1].max(at)];
    }

    /// How many screen pixels one full width of the texture covers, when a
    /// metre at one metre covers `pixels`. A tenth of what is in sight may be
    /// stretched further, or a few odd triangles would decide for the rest.
    pub fn stretch(&self, seen: &[bool], eye: V3, pixels: f32, reach: f32) -> f32 {
        let mut all = Vec::new();
        for (t, _) in rows::<3, _>(&self.triangles).zip(seen).filter(|t| *t.1) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| i as usize);
            let (pa, pb, pc) = (self.points[a], self.points[b], self.points[c]);
            let (ua, ub, uc) = (self.uvs[a], self.uvs[b], self.uvs[c]);
            let wide = length(cross(sub(pb, pa), sub(pc, pa)));
            let flat =
                ((ub[0] - ua[0]) * (uc[1] - ua[1]) - (ub[1] - ua[1]) * (uc[0] - ua[0])).abs();
            if flat < 1e-9 || wide < 1e-7 {
                continue;
            }
            // The closest point of the triangle's box, less how far the camera may drift.
            let low = [0, 1, 2].map(|i| pa[i].min(pb[i]).min(pc[i]));
            let high = [0, 1, 2].map(|i| pa[i].max(pb[i]).max(pc[i]));
            let gap = [0, 1, 2].map(|i| (low[i] - eye[i]).max(eye[i] - high[i]).max(0.0));
            let far = (length(gap) - reach).max(0.7);
            all.push((pixels / far * (wide / flat).sqrt(), wide / (far * far)));
        }
        all.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut left = all.iter().map(|t| t.1).sum::<f32>() * 0.1;
        for (need, area) in &all {
            left -= area;
            if left <= 0.0 {
                return *need;
            }
        }
        0.0
    }
}

struct Patch {
    size: [usize; 2],
    face: Face,
    bumped: bool,
}

/// Light patches in use, each taken from the map once.
#[derive(Default)]
pub struct Light {
    patches: Vec<Patch>,
    known: HashMap<(usize, bool), u32>,
}

pub struct Sheet {
    pub texture: Texture,
    pub at: Vec<[f32; 2]>,
}

const MAX_SIDE: usize = 4096;

impl Light {
    /// `None` when the face has no light, or the map lies about it.
    pub fn patch(&mut self, bsp: &Bsp, face: &Face, bumped: bool) -> Option<u32> {
        let key = (face.light?, bumped);
        if let Some(&found) = self.known.get(&key) {
            return Some(found);
        }
        bsp.light_map(face, if bumped { 3 } else { 0 })?;
        self.patches.push(Patch {
            size: face.light_size,
            face: *face,
            bumped,
        });
        let made = self.patches.len() as u32 - 1;
        self.known.insert(key, made);
        Some(made)
    }

    /// Lays out one picture. The bumpy one holds four of the same layout, two by two.
    pub fn sheet(&self, bsp: &Bsp, bumped: bool) -> Option<Sheet> {
        let mut order: Vec<usize> = (0..self.patches.len())
            .filter(|&i| self.patches[i].bumped == bumped)
            .collect();
        if order.is_empty() {
            return None;
        }
        order.sort_by_key(|&i| {
            let [w, h] = self.patches[i].size;
            std::cmp::Reverse((h, w))
        });
        let limit = if bumped { MAX_SIDE / 2 } else { MAX_SIDE };
        // One pixel around each patch keeps smoothing from reaching its neighbour.
        let area: usize = order
            .iter()
            .map(|&i| (self.patches[i].size[0] + 2) * (self.patches[i].size[1] + 2))
            .sum();
        let mut wide = 256;
        let (corners, tall) = loop {
            let (mut x, mut y, mut row) = (0, 0, 0);
            let mut corners = Vec::with_capacity(order.len());
            for &i in &order {
                let [w, h] = self.patches[i].size.map(|v| v + 2);
                if x + w > wide {
                    (x, y, row) = (0, y + row, 0);
                }
                corners.push([x + 1, y + 1]);
                x += w;
                row = row.max(h);
            }
            let tall = y + row;
            if wide >= limit || (tall <= wide && area <= wide * wide) {
                break (corners, tall);
            }
            wide *= 2;
        };
        // Whatever does not fit stays dark rather than failing the place.
        let tall = tall.min(limit).next_multiple_of(4);
        let copies = if bumped { 2 } else { 1 };
        let (full_w, full_h) = (wide * copies, tall * copies);
        let mut pixels = vec![0u8; full_w * full_h * 4];
        let mut at = vec![[0.0; 2]; self.patches.len()];
        for (&i, &[x, y]) in order.iter().zip(&corners) {
            let patch = &self.patches[i];
            let [w, h] = patch.size;
            at[i] = [x as f32 / full_w as f32, y as f32 / full_h as f32];
            if y + h + 1 > tall {
                continue;
            }
            for layer in 0..copies * copies {
                let Some(source) = bsp.light_map(&patch.face, layer) else {
                    continue;
                };
                let packed: Vec<[u8; 4]> = rows::<4, _>(source)
                    .map(|p| shared_exponent(light_of(p)))
                    .collect();
                let (left, top) = (x + layer % 2 * wide, y + layer / 2 * tall);
                for row in 0..h + 2 {
                    let from = row.saturating_sub(1).min(h - 1) * w;
                    let line = &packed[from..from + w];
                    let to = ((top + row - 1) * full_w + left - 1) * 4;
                    let out = &mut pixels[to..to + (w + 2) * 4];
                    out[..4].copy_from_slice(&line[0]);
                    out[4..4 + w * 4].copy_from_slice(line.as_flattened());
                    out[4 + w * 4..].copy_from_slice(&line[w - 1]);
                }
            }
        }
        Some(Sheet {
            texture: Texture {
                width: full_w as u32,
                height: full_h as u32,
                format: Format::Rgb9e5,
                mips: vec![pixels],
                clamp: [true; 2],
                alpha: false,
            },
            at,
        })
    }
}

/// Cuts a polygon to a triangle. The first two numbers of each corner are its
/// position; the rest are carried along.
pub fn clip<const N: usize>(
    polygon: &[[f32; N]],
    triangle: [[f32; 2]; 3],
) -> Option<Vec<[f32; N]>> {
    let turn = |a: [f32; 2], b: [f32; 2], p: [f32; 2]| {
        (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    };
    let mut t = triangle;
    let area = turn(t[0], t[1], t[2]);
    if area.abs() < 1e-6 {
        return None;
    }
    if area < 0.0 {
        t.reverse();
    }
    let mut now = polygon.to_vec();
    for i in 0..3 {
        let side: Vec<f32> = now
            .iter()
            .map(|p| turn(t[i], t[(i + 1) % 3], [p[0], p[1]]))
            .collect();
        let mut next = Vec::with_capacity(now.len() + 2);
        for k in 0..now.len() {
            let j = (k + 1) % now.len();
            let (x, y) = (side[k], side[j]);
            if x >= 0.0 {
                next.push(now[k]);
            }
            if (x > 0.0 && y < 0.0) || (x < 0.0 && y > 0.0) {
                let f = x / (x - y);
                next.push(std::array::from_fn(|n| {
                    now[k][n] + (now[j][n] - now[k][n]) * f
                }));
            }
        }
        if next.len() < 3 {
            return None;
        }
        now = next;
    }
    Some(now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipping_keeps_the_inside_and_blends_the_rest() {
        let square = [
            [0.0, 0.0, 0.0],
            [2.0, 0.0, 2.0],
            [2.0, 2.0, 2.0],
            [0.0, 2.0, 0.0],
        ];
        let half = clip(&square, [[0.0, 0.0], [2.0, 0.0], [0.0, 2.0]]).unwrap();
        assert_eq!(half.len(), 3);
        assert!(half.iter().all(|p| p[0] + p[1] <= 2.0 && p[0] == p[2]));
        assert!(clip(&square, [[5.0, 5.0], [6.0, 5.0], [5.0, 6.0]]).is_none());
        assert!(clip(&square, [[0.0, 0.0], [1.0, 1.0], [2.0, 2.0]]).is_none());
    }
}
