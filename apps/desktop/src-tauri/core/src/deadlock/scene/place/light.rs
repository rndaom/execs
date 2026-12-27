//! A map's baked light: the pieces of its one large light map that are needed,
//! and the probes that light everything without a place in it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::f32::consts::PI;
use std::sync::atomic::{AtomicI64, Ordering};

use super::picture::Picture;
use super::world::{turned, Affine, Entity};
use super::{bc6h, shrink};
use crate::deadlock::hideout::bc7;
use crate::scene::bsp::{add, cross, dot, length, mix, mul, rows, spread, sub, V3};
use crate::scene::files::GameFiles;
use crate::scene::texture::{decode, Format, Texture};

const MAX_SHEET: u32 = 1024;
/// Unpacked probe blocks kept, about 200 bytes each.
const MAX_KEPT: usize = 200_000;
/// Rectangles this far apart in order are not looked at as one.
const NEAR: usize = 48;
const PASSES: usize = 3;
/// Pixels looked at to see which part they belong to.
const MAX_PIXELS: i64 = 1 << 30;
/// A pixel of light may be this many screen pixels wide.
const SOFT: f32 = 20.0;
/// Triangles this many screen pixels wide show the light well enough at their corners.
const FINE: f32 = 14.0;
const MAX_SCALE: u32 = 16;

/// A part of the light map, in its own pixels, made `scale` times smaller.
/// The upper corner is not included.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Rect {
    pub scale: u32,
    pub low: [u32; 2],
    pub high: [u32; 2],
}

impl Rect {
    /// In blocks of the smaller picture.
    fn size(&self) -> [u32; 2] {
        [0, 1].map(|i| (self.high[i] - self.low[i]).div_ceil(self.scale * 4))
    }
    fn area(&self) -> u64 {
        let [w, h] = self.size();
        u64::from(w) * u64::from(h)
    }
    /// In the whole map.
    pub fn pixels(&self) -> u64 {
        let [w, h] = [0, 1].map(|i| u64::from(self.high[i] - self.low[i]));
        w * h
    }
    fn with(&self, o: &Self) -> Self {
        Self {
            scale: self.scale,
            low: [0, 1].map(|i| self.low[i].min(o.low[i])),
            high: [0, 1].map(|i| self.high[i].max(o.high[i])),
        }
    }
}

pub fn root(of: &mut [u32], mut i: u32) -> u32 {
    while of[i as usize] != i {
        of[i as usize] = of[of[i as usize] as usize];
        i = of[i as usize];
    }
    i
}

/// Finds which parts of the light map some triangles use, and which part each
/// corner is in. `uvs` are in pixels of a map `side` pixels wide and high.
/// `eyes` are the cameras, each with how many screen pixels a metre covers one
/// metre away from it.
/// No rectangle is given for parts made of triangles so small that light at
/// their corners is enough.
pub fn charts(
    points: &[V3],
    uvs: &[[f32; 2]],
    triangles: &[u32],
    side: [u32; 2],
    eyes: &[(V3, f32)],
) -> (Vec<Option<Rect>>, Vec<u32>) {
    let mut of: Vec<u32> = (0..uvs.len() as u32).collect();
    // Corners of flat surfaces are stored once per triangle.
    let mut same: HashMap<[i32; 2], u32> = HashMap::with_capacity(uvs.len());
    for (i, uv) in uvs.iter().enumerate() {
        let first = same.entry(uv.map(|v| (v * 16.0).round() as i32));
        of[i] = *first.or_insert(i as u32);
    }
    for t in rows::<3, _>(triangles) {
        let a = root(&mut of, t[0]);
        for &i in &t[1..] {
            let b = root(&mut of, i);
            of[b as usize] = a;
        }
    }
    struct Chart {
        low: [f32; 2],
        high: [f32; 2],
        near: f32,
        area: f32,
        flat: f32,
        count: f32,
    }
    let mut known: HashMap<u32, u32> = HashMap::new();
    let mut found: Vec<Chart> = Vec::new();
    let mut group = Vec::with_capacity(uvs.len());
    for (i, uv) in uvs.iter().enumerate() {
        let chart = *known.entry(root(&mut of, i as u32)).or_insert_with(|| {
            found.push(Chart {
                low: *uv,
                high: *uv,
                near: 0.0,
                area: 0.0,
                flat: 0.0,
                count: 0.0,
            });
            found.len() as u32 - 1
        });
        let c = &mut found[chart as usize];
        c.low = [0, 1].map(|k| c.low[k].min(uv[k]));
        c.high = [0, 1].map(|k| c.high[k].max(uv[k]));
        for (eye, pixels) in eyes {
            c.near = c.near.max(pixels / length(sub(points[i], *eye)).max(0.5));
        }
        group.push(chart);
    }
    for t in rows::<3, _>(triangles) {
        let [a, b, c] = t.map(|i| i as usize);
        let chart = &mut found[group[a] as usize];
        chart.area += length(cross(sub(points[b], points[a]), sub(points[c], points[a])));
        let (ab, ac) = (
            [uvs[b][0] - uvs[a][0], uvs[b][1] - uvs[a][1]],
            [uvs[c][0] - uvs[a][0], uvs[c][1] - uvs[a][1]],
        );
        chart.flat += (ab[0] * ac[1] - ab[1] * ac[0]).abs();
        chart.count += 1.0;
    }
    let rects = found.iter().map(|c| {
        let near = c.near;
        if near * (c.area / c.count.max(1.0)).sqrt() < FINE {
            return None;
        }
        let wide = near * (c.area / c.flat.max(1e-3)).sqrt();
        let mut scale = 1;
        while scale < MAX_SCALE && wide * (scale * 2) as f32 <= SOFT {
            scale *= 2;
        }
        // The next pixel on every side is read when the light is smoothed.
        let step = (scale * 4) as f32;
        let edge = |v: f32, k: usize| v.clamp(0.0, side[k] as f32 - 1.0);
        let more = scale as f32;
        Some(Rect {
            scale,
            low: [0, 1].map(|k| (edge(c.low[k] - more, k) / step) as u32 * scale * 4),
            high: [0, 1].map(|k| {
                let end = ((edge(c.high[k] + more, k) / step) as u32 + 1) * scale * 4;
                end.min(side[k])
            }),
        })
    });
    (rects.collect(), group)
}

/// Joins rectangles that are the same or fill each other's gaps.
/// Returns the ones left, and which of them each one became.
pub fn join(rects: &[Rect]) -> (Vec<Rect>, Vec<u32>) {
    let mut left: Vec<(Rect, Vec<u32>)> = Vec::new();
    let all = rects.iter().enumerate();
    left.extend(all.map(|(i, r)| (*r, vec![i as u32])));
    for pass in 0..PASSES {
        left.sort_by_key(|(r, _)| {
            let cell = r.low.map(|v| v >> (5 + pass));
            (r.scale, cell[pass % 2], cell[1 - pass % 2], r.low)
        });
        for i in 0..left.len() {
            for k in i + 1..left.len().min(i + NEAR) {
                let (a, b) = (left[i].0, left[k].0);
                if a.scale != b.scale || left[i].1.is_empty() {
                    break;
                }
                let both = a.with(&b);
                // What lies over each other would mix its light.
                let apart =
                    a == b || (0..2).any(|i| a.high[i] <= b.low[i] || b.high[i] <= a.low[i]);
                if apart && !left[k].1.is_empty() && both.area() <= a.area() + b.area() {
                    let from = std::mem::take(&mut left[k].1);
                    left[i].0 = both;
                    left[i].1.extend(from);
                }
            }
        }
        left.retain(|(_, from)| !from.is_empty());
    }
    let mut to = vec![0; rects.len()];
    for (i, (_, from)) in left.iter().enumerate() {
        for &f in from {
            to[f as usize] = i as u32;
        }
    }
    (left.into_iter().map(|(r, _)| r).collect(), to)
}

pub struct Layout {
    /// Where each rectangle went, in blocks.
    pub at: Vec<[u32; 2]>,
    pub size: [u32; 2],
}

/// `None` when they do not fit one picture.
/// Makes them all smaller until they fit.
pub fn arrange(rects: &mut [Rect]) -> Option<Layout> {
    for _ in 0..6 {
        let layout = lay(rects);
        if layout.is_some() {
            return layout;
        }
        rects.iter_mut().for_each(|r| r.scale *= 2);
    }
    None
}

fn lay(rects: &[Rect]) -> Option<Layout> {
    let mut order: Vec<usize> = (0..rects.len()).collect();
    order.sort_by_key(|&i| {
        let [w, h] = rects[i].size();
        std::cmp::Reverse((h, w))
    });
    let widest = rects.iter().map(|r| r.size()[0]).max().unwrap_or(0);
    let area: u64 = rects.iter().map(Rect::area).sum();
    let mut wide = 64;
    while wide < widest || u64::from(wide) * u64::from(wide) < area {
        wide *= 2;
        if wide > MAX_SHEET {
            return None;
        }
    }
    let mut at = vec![[0; 2]; rects.len()];
    let (mut x, mut y, mut row) = (0, 0, 0);
    for i in order {
        let [w, h] = rects[i].size();
        if x + w > wide {
            (x, y, row) = (0, y + row, 0);
        }
        at[i] = [x, y];
        x += w;
        row = row.max(h);
    }
    let tall = y + row;
    (tall <= MAX_SHEET).then_some(Layout {
        at,
        size: [wide, tall],
    })
}

/// A picture as blocks of four by four pixels.
struct Blocks {
    bytes: Vec<u8>,
    across: usize,
    size: usize,
}

impl Blocks {
    fn read(files: &GameFiles, from: &Picture) -> Option<Self> {
        let size = from.format.size(4, 4);
        let across = from.width.div_ceil(4) as usize;
        let len = across * from.height.div_ceil(4) as usize * size;
        Some(Self {
            bytes: from.part(files, 0, len)?,
            across,
            size,
        })
    }
    fn at(&self, x: u32, y: u32) -> Option<&[u8]> {
        let at = (y as usize * self.across + x as usize) * self.size;
        self.bytes.get(at..at + self.size)
    }
}

/// One pixel of a map: its light, where that comes from, and its share of the sun.
#[derive(Clone, Copy, Default)]
struct Lit {
    light: V3,
    way: V3,
    sun: f32,
}

/// The whole light map as the game stores it.
pub struct Baked {
    pub side: [u32; 2],
    light: Blocks,
    way: Option<Blocks>,
    sun: Option<Blocks>,
    /// Which channel holds the sun's share.
    channel: usize,
}

pub struct Sheet {
    pub light: Texture,
    pub way: Option<Texture>,
    pub sun: Option<Texture>,
}

impl Baked {
    pub fn open(files: &GameFiles, map: &str, channel: Option<usize>) -> Option<Self> {
        let open = |name: &str| Picture::open(files, &format!("maps/{map}/lightmaps/{name}.vtex"));
        let light = open("directional_irradiance_sh2_dc").filter(|p| p.format == Format::Bc6h)?;
        let side = [light.width, light.height];
        let other = |name: &str, format: Format| {
            let picture = open(name)?;
            let fits = [picture.width, picture.height] == side && picture.format == format;
            fits.then(|| Blocks::read(files, &picture)).flatten()
        };
        Some(Self {
            side,
            light: Blocks::read(files, &light)?,
            way: other("directional_irradiance_sh2_lum", Format::Bc1),
            sun: channel.and_then(|_| other("direct_light_shadows", Format::Bc7)),
            channel: channel.unwrap_or(0).min(3),
        })
    }

    fn block(&self, x: u32, y: u32) -> [Lit; 16] {
        let mut out = [Lit::default(); 16];
        if let Some(block) = self.light.at(x, y).and_then(|b| b.try_into().ok()) {
            for (out, light) in out.iter_mut().zip(bc6h::decode_block(block)) {
                out.light = light;
            }
        }
        let block = self.way.as_ref().and_then(|w| w.at(x, y));
        if let Some(pixels) = block.and_then(|b| decode(Format::Bc1, 4, 4, b)) {
            for (out, p) in out.iter_mut().zip(rows::<4, _>(&pixels)) {
                out.way = [p[0], p[1], p[2]].map(|v| f32::from(v) / 127.5 - 1.0);
            }
        }
        if let Some(block) = self.sun.as_ref().and_then(|s| s.at(x, y)) {
            let mut pixels = [[0; 4]; 16];
            bc7::decode_block(block, &mut pixels);
            for (out, p) in out.iter_mut().zip(pixels) {
                out.sun = f32::from(p[self.channel]) / 255.0;
            }
        }
        out
    }

    /// The light at a corner, and its share of the sun. The normal is in the
    /// game's own axes.
    pub fn at(&self, uv: [f32; 2], n: V3) -> (V3, f32) {
        let [x, y] = [0, 1].map(|k| uv[k].clamp(0.0, self.side[k] as f32 - 1.0) as u32);
        let (dx, dy) = (x as usize % 4, y as usize % 4);
        let (mut sum, mut count) = (Lit::default(), 0.0);
        for (i, lit) in self.block(x / 4, y / 4).iter().enumerate() {
            let near = (i % 4).abs_diff(dx) <= 1 && (i / 4).abs_diff(dy) <= 1;
            if near && lit.light.iter().sum::<f32>() > 0.0 {
                sum.light = add(sum.light, lit.light);
                sum.way = add(sum.way, lit.way);
                sum.sun += lit.sun;
                count += 1.0;
            }
        }
        if count == 0.0 {
            return ([0.0; 3], 0.0);
        }
        let k = 1.0 / count;
        (toward(mul(sum.light, k), mul(sum.way, k), n), sum.sun * k)
    }

    /// The parts the rectangles name, in the places `to` gives them.
    /// `corners` are those of the triangles in each, in pixels of the whole map.
    pub fn cut(&self, rects: &[Rect], to: &Layout, corners: &[Vec<[f32; 2]>]) -> Sheet {
        let work: Vec<(&Rect, &Vec<[f32; 2]>)> = rects.iter().zip(corners).collect();
        let left = AtomicI64::new(MAX_PIXELS);
        let made = spread(&work, |(r, corners)| self.smaller(r, corners, &left));
        let [w, h] = to.size.map(|v| v as usize);
        let mut sheets = [vec![0; w * h * 16], vec![0; w * h * 8], vec![0; w * h * 8]];
        for ((r, at), blocks) in rects.iter().zip(&to.at).zip(&made) {
            let wide = r.size()[0] as usize;
            for (i, (light, way, sun)) in blocks.iter().enumerate() {
                let at = (at[1] as usize + i / wide) * w + at[0] as usize + i % wide;
                sheets[0][at * 16..][..16].copy_from_slice(light);
                sheets[1][at * 8..][..8].copy_from_slice(way);
                sheets[2][at * 8..][..8].copy_from_slice(sun);
            }
        }
        let texture = |bytes, format| Texture {
            width: to.size[0] * 4,
            height: to.size[1] * 4,
            format,
            mips: vec![bytes],
            clamp: [true; 2],
            alpha: false,
        };
        let [a, b, c] = sheets;
        Sheet {
            light: texture(a, Format::Bc6h),
            way: self.way.is_some().then(|| texture(b, Format::Bc1)),
            sun: self.sun.is_some().then(|| texture(c, Format::Bc4)),
        }
    }

    /// The blocks of a part, made smaller. Only pixels its own triangles touch
    /// count, or light from the parts around it would show at its edges.
    fn smaller(&self, r: &Rect, corners: &[[f32; 2]], left: &AtomicI64) -> Vec<Packed> {
        let [w, h] = r.size().map(|v| v as usize);
        let own = Own::new(r, corners, left);
        let (wide, tall) = (w * 4, h * 4);
        let mut cells = vec![(Lit::default(), 0.0f32); wide * tall];
        let mut weights = vec![0.0f32; wide * tall];
        let from = r.low.map(|v| v / 4);
        let [across, down] = [0, 1].map(|k| (r.high[k] - r.low[k]).div_ceil(4));
        for by in 0..down {
            for bx in 0..across {
                if !own.block(bx, by) {
                    continue;
                }
                for (i, lit) in self.block(from[0] + bx, from[1] + by).iter().enumerate() {
                    let (x, y) = (bx * 4 + i as u32 % 4, by * 4 + i as u32 / 4);
                    let bright = lit.light[0] + lit.light[1] + lit.light[2];
                    if bright <= 0.0 || !own.has(x, y) {
                        continue;
                    }
                    let at = (y / r.scale) as usize * wide + (x / r.scale) as usize;
                    let (sum, count) = &mut cells[at];
                    sum.light = add(sum.light, lit.light);
                    sum.way = add(sum.way, mul(lit.way, bright));
                    sum.sun += lit.sun;
                    *count += 1.0;
                    weights[at] += bright;
                }
            }
        }
        for ((sum, count), weight) in cells.iter_mut().zip(weights) {
            if *count > 0.0 {
                sum.light = mul(sum.light, 1.0 / *count);
                sum.way = mul(sum.way, 1.0 / weight.max(1e-9));
                sum.sun /= *count;
            }
        }
        fill(&mut cells, wide);
        let blocks = (0..w * h).map(|i| {
            let (x, y) = (i % w * 4, i / w * 4);
            let pixels: [Lit; 16] =
                std::array::from_fn(|i| cells[(y + i / 4) * wide + x + i % 4].0);
            pack(&pixels)
        });
        blocks.collect()
    }
}

type Packed = ([u8; 16], [u8; 8], [u8; 8]);

fn pack(pixels: &[Lit; 16]) -> Packed {
    (
        shrink::bc6h(&pixels.map(|p| p.light)),
        shrink::bc1(&pixels.map(|p| p.way.map(|v| v * 0.5 + 0.5))),
        shrink::bc4(&pixels.map(|p| p.sun)),
    )
}

/// Gives cells without light that of the nearest one that has some.
fn fill(cells: &mut [(Lit, f32)], wide: usize) {
    let mut edge: Vec<usize> = (0..cells.len()).filter(|&i| cells[i].1 > 0.0).collect();
    while !edge.is_empty() {
        let mut next = Vec::new();
        for i in edge {
            let around = [
                (i % wide > 0).then(|| i - 1),
                (i % wide + 1 < wide).then(|| i + 1),
                i.checked_sub(wide),
                (i + wide < cells.len()).then(|| i + wide),
            ];
            for k in around.into_iter().flatten() {
                if cells[k].1 == 0.0 {
                    cells[k] = (cells[i].0, 1.0);
                    next.push(k);
                }
            }
        }
        edge = next;
    }
}

/// Which pixels of a part its own triangles touch.
struct Own {
    /// Sixteen pixels each. Empty when all of them count.
    blocks: Vec<u16>,
    across: usize,
}

impl Own {
    fn new(r: &Rect, corners: &[[f32; 2]], left: &AtomicI64) -> Self {
        let size = [0, 1].map(|k| r.high[k] - r.low[k]);
        let across = size[0].div_ceil(4) as usize;
        let mut own = Self {
            blocks: vec![0; across * size[1].div_ceil(4) as usize],
            across,
        };
        for t in rows::<3, _>(corners) {
            let t = t.map(|p| [0, 1].map(|k| p[k] - r.low[k] as f32));
            let ends = |k: usize| {
                let (low, high) = (
                    t[0][k].min(t[1][k]).min(t[2][k]),
                    t[0][k].max(t[1][k]).max(t[2][k]),
                );
                let last = size[k] as f32 - 1.0;
                (
                    low.floor().clamp(0.0, last) as u32,
                    high.floor().clamp(0.0, last) as u32,
                )
            };
            let ((x0, x1), (y0, y1)) = (ends(0), ends(1));
            let cost = i64::from(x1 - x0 + 1) * i64::from(y1 - y0 + 1);
            if left.fetch_sub(cost, Ordering::Relaxed) < cost {
                own.blocks.clear();
                return own;
            }
            let way = (t[1][0] - t[0][0]) * (t[2][1] - t[0][1])
                - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
            let turn = if way < 0.0 { -1.0 } else { 1.0 };
            // Each side's distance, plus how far a pixel reaches towards it.
            let sides = [(0, 1), (1, 2), (2, 0)].map(|(a, b)| {
                let (dx, dy) = ((t[b][0] - t[a][0]) * turn, (t[b][1] - t[a][1]) * turn);
                let reach = (dx.abs() + dy.abs()) / 2.0;
                (-dy, dx, dy * t[a][0] - dx * t[a][1] + reach)
            });
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
                    if sides.iter().all(|(a, b, c)| a * px + b * py + c >= 0.0) {
                        let at = (y / 4) as usize * across + (x / 4) as usize;
                        own.blocks[at] |= 1 << (y % 4 * 4 + x % 4);
                    }
                }
            }
        }
        own
    }

    fn block(&self, x: u32, y: u32) -> bool {
        self.blocks.is_empty() || self.blocks[y as usize * self.across + x as usize] != 0
    }

    fn has(&self, x: u32, y: u32) -> bool {
        let block = (y / 4) as usize * self.across + (x / 4) as usize;
        self.blocks.is_empty() || self.blocks[block] >> (y % 4 * 4 + x % 4) & 1 != 0
    }
}

/// The light on a surface from its sum over all sides and the way most of it
/// comes, which also says how much it is spread.
fn toward(light: V3, way: V3, n: V3) -> V3 {
    let way = mul([-way[2], -way[0], way[1]], 3f32.sqrt());
    let r = length(way);
    let lean = dot(way, n);
    let c = if r > 1e-4 { lean / r } else { 0.0 };
    let zonal = r * (0.08 + 0.6 * r) * 0.25 * (5.0 / (16.0 * PI)).sqrt();
    let k = (0.886_227 + 1.023_328 * lean) / PI + zonal * (3.0 * c * c - 1.0);
    mul(light, k.max(0.0))
}

/// Moves a corner's place in the whole map, in pixels, to the cut one, from 0 to 1.
pub fn follow(uv: [f32; 2], rect: &Rect, at: [u32; 2], size: [u32; 2]) -> [f32; 2] {
    [0, 1].map(|k| {
        let inside = (uv[k] - rect.low[k] as f32) / rect.scale as f32;
        (inside + at[k] as f32 * 4.0) / (size[k] as f32 * 4.0)
    })
}

struct Volume {
    /// Turns directions from the world into the box.
    turn: Affine,
    origin: V3,
    low: V3,
    high: V3,
    probes: V3,
    at: V3,
    inner: f32,
    size: f32,
}

pub struct Probes {
    volumes: Vec<Volume>,
    bytes: Vec<u8>,
    size: [usize; 3],
    blocks: RefCell<HashMap<usize, [V3; 16]>>,
}

/// Light from +x, +y, +z, -x, -y and -z, in the game's own axes.
pub type Cube = [V3; 6];

pub fn from_cube(cube: &Cube, normal: V3) -> V3 {
    let mut out = [0.0; 3];
    for (i, n) in normal.iter().enumerate() {
        let side = if *n > 0.0 { i } else { i + 3 };
        out = add(out, mul(cube[side], n * n));
    }
    out
}

pub fn is_volume(entity: &Entity) -> bool {
    entity.class() == "env_combined_light_probe_volume"
}

impl Probes {
    pub fn open(files: &GameFiles, map: &str, entities: &[Entity]) -> Option<Self> {
        let path = format!("maps/{map}/lightmaps/env_light_probe_volume_atlas.vtex");
        let atlas = Picture::open(files, &path)?;
        if atlas.format != Format::Bc6h {
            return None;
        }
        let volume = |e: &Entity| {
            let turn = super::world::basis(e.vector("angles")?);
            let axis = |i: usize| [turn[0][i], turn[1][i], turn[2][i], 0.0];
            let (low, high) = (e.vector("box_mins")?, e.vector("box_maxs")?);
            let size = [0, 1, 2].map(|i| high[i] - low[i]);
            let probes = ["x", "y", "z"].map(|k| e.number(&format!("light_probe_size_{k}")));
            let at = ["x", "Y", "Z"].map(|k| e.number(&format!("light_probe_atlas_{k}")));
            let [Some(a), Some(b), Some(c)] = probes else {
                return None;
            };
            let [Some(x), Some(y), Some(z)] = at else {
                return None;
            };
            let sane = [a, b, c, x, y, z]
                .iter()
                .all(|v| (0.0..65536.0).contains(v));
            (sane && size.iter().all(|v| *v > 0.0)).then(|| Volume {
                turn: [axis(0), axis(1), axis(2)],
                origin: e.vector("origin").unwrap_or_default(),
                low,
                high,
                probes: [a, b, c],
                at: [x, y, z],
                inner: e.number("indoor_outdoor_level").unwrap_or(0.0),
                size: size.iter().product(),
            })
        };
        let mut volumes: Vec<Volume> = entities
            .iter()
            .filter(|e| is_volume(e))
            .filter(|e| !e.is("StartDisabled"))
            .filter_map(volume)
            .collect();
        volumes.sort_by(|a, b| b.inner.total_cmp(&a.inner).then(a.size.total_cmp(&b.size)));
        Some(Self {
            volumes,
            bytes: atlas.level(files, 0)?,
            size: [atlas.width, atlas.height, atlas.depth].map(|v| v as usize),
            blocks: RefCell::default(),
        })
    }

    fn texel(&self, x: usize, y: usize, z: usize) -> V3 {
        let [w, h, d] = self.size;
        let (x, y, z) = (x.min(w - 1), y.min(h - 1), z.min(d - 1));
        let across = w.div_ceil(4);
        let index = (z * h.div_ceil(4) + y / 4) * across + x / 4;
        let mut blocks = self.blocks.borrow_mut();
        if blocks.len() > MAX_KEPT {
            blocks.clear();
        }
        let block = blocks.entry(index).or_insert_with(|| {
            let bytes = self.bytes.get(index * 16..index * 16 + 16);
            let bytes = bytes.and_then(|b| b.try_into().ok());
            bytes.map_or([[0.0; 3]; 16], bc6h::decode_block)
        });
        block[y % 4 * 4 + x % 4]
    }

    /// The light at a point, both in the game's own axes. Black outside of every box.
    pub fn at(&self, p: V3) -> Cube {
        for v in &self.volumes {
            let local = turned(&v.turn, [0, 1, 2].map(|i| p[i] - v.origin[i]));
            if (0..3).any(|i| local[i] < v.low[i] || local[i] > v.high[i]) {
                continue;
            }
            // Probes sit in the middle of their cell.
            let cell = [0, 1, 2].map(|i| {
                let part = (local[i] - v.low[i]) / (v.high[i] - v.low[i]);
                (part * v.probes[i] - 0.5).clamp(0.0, (v.probes[i] - 1.0).max(0.0))
            });
            let (from, k) = (cell.map(f32::floor), cell.map(|c| c - c.floor()));
            let slab = self.size[2] / 6;
            return std::array::from_fn(|face| {
                let read = |x: f32, y: f32, z: f32| {
                    let on = |i: usize, by: f32| {
                        (v.at[i] + (from[i] + by).min(v.probes[i] - 1.0)).max(0.0) as usize
                    };
                    let z = on(2, z).min(slab.saturating_sub(1)) + face * slab;
                    self.texel(on(0, x), on(1, y), z)
                };
                let line = |y: f32, z: f32| mix(read(0.0, y, z), read(1.0, y, z), k[0]);
                let sheet = |z: f32| mix(line(0.0, z), line(1.0, z), k[1]);
                mix(sheet(0.0), sheet(1.0), k[2])
            });
        }
        [[0.0; 3]; 6]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PART: Rect = Rect {
        scale: 2,
        low: [16, 16],
        high: [32, 32],
    };

    #[test]
    fn only_touched_pixels_count() {
        let strip = [[20.2, 16.0], [20.8, 16.0], [20.2, 31.9]];
        let own = Own::new(&PART, &strip, &AtomicI64::new(1000));
        assert!((0..15).all(|y| own.has(4, y)));
        assert!((0..16).all(|y| !own.has(3, y) && !own.has(6, y)));
        assert!(own.block(1, 0) && !own.block(3, 0));
        // Numbers from a file may lie anywhere.
        for far in [f32::MAX, f32::MIN, f32::NAN, f32::INFINITY] {
            Own::new(
                &PART,
                &[[far; 2], [0.0, far], [20.0; 2]],
                &AtomicI64::new(1000),
            );
        }
        // Past the limit all of them count.
        let own = Own::new(&PART, &strip, &AtomicI64::new(3));
        assert!(own.block(3, 3) && own.has(15, 15));
    }

    #[test]
    fn empty_cells_take_the_nearest_light() {
        let mut cells = vec![(Lit::default(), 0.0); 24];
        for (i, light) in [(0, 1.0), (7, 2.0)] {
            cells[i] = (
                Lit {
                    light: [light; 3],
                    ..Lit::default()
                },
                1.0,
            );
        }
        fill(&mut cells, 8);
        let row = |y: usize| [0, 1, 2, 3, 4, 5, 6, 7].map(|x| cells[y * 8 + x].0.light[0]);
        assert_eq!(row(0), [1.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 2.0]);
        assert_eq!(row(2), row(0));
        fill(&mut [(Lit::default(), 0.0)], 1);
    }

    #[test]
    fn parts_that_lie_over_each_other_stay_apart() {
        let at = |x: u32| Rect {
            low: [x, 16],
            high: [x + 16, 32],
            ..PART
        };
        assert_eq!(join(&[at(16), at(16)]).0.len(), 1);
        assert_eq!(join(&[at(16), at(32)]).0.len(), 1);
        assert_eq!(join(&[at(16), at(24)]).0.len(), 2);
    }
}
