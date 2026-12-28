//! Reads Source map files: geometry, baked light, visibility, props, small
//! plants and the files a map carries inside itself. Maps come from strangers,
//! so every index and offset is checked and missing parts simply read as empty.

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};

use super::files::take;

pub type V3 = [f32; 3];

pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn mul(a: V3, k: f32) -> V3 {
    a.map(|v| v * k)
}
pub fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub fn length(a: V3) -> f32 {
    dot(a, a).sqrt()
}
pub fn unit(a: V3) -> V3 {
    let l = length(a);
    if l > 1e-9 {
        mul(a, 1.0 / l)
    } else {
        [0.0, 0.0, 1.0]
    }
}
pub fn mix(a: V3, b: V3, k: f32) -> V3 {
    add(a, mul(sub(b, a), k))
}

const MAX_UNPACKED: usize = 128 * 1024 * 1024;
/// Of all files packed inside a map together.
const MAX_PAK_BYTES: usize = 1024 * 1024 * 1024;
const MAX_ENTITY_BYTES: usize = 32 * 1024 * 1024;
const MAX_MATERIALS: usize = 1 << 16;
const MAX_CUBEMAPS: usize = 1024;
const MAX_NODE_STEPS: usize = 1024;
const MAX_TRACE_STEPS: usize = 20_000;

pub const SURF_SKY2D: i32 = 2;
pub const SURF_SKY: i32 = 4;
pub const SURF_BUMPLIGHT: i32 = 0x800;
/// Sky, trigger, nodraw, hint and skip surfaces are never drawn.
pub const SURF_HIDDEN: i32 = SURF_SKY2D | SURF_SKY | 0x40 | 0x80 | 0x100 | 0x200;

const DISP_BYTES: usize = 176;
const OVERLAY_BYTES: usize = 352;

/// These read 0 past the end, so callers only check what they index with.
pub(super) fn u8_at(b: &[u8], at: usize) -> u8 {
    b.get(at).copied().unwrap_or(0)
}
pub(super) fn u16_at(b: &[u8], at: usize) -> u16 {
    word(b, at).map_or(0, u16::from_le_bytes)
}
pub(super) fn i32_at(b: &[u8], at: usize) -> i32 {
    word(b, at).map_or(0, i32::from_le_bytes)
}
/// Absurd or non-finite numbers read as 0.
pub(super) fn f32_at(b: &[u8], at: usize) -> f32 {
    let v = word(b, at).map_or(0.0, f32::from_le_bytes);
    if v.is_finite() && v.abs() < 1e9 {
        v
    } else {
        0.0
    }
}
pub(super) fn v3_at(b: &[u8], at: usize) -> V3 {
    [0, 4, 8].map(|i| f32_at(b, at.saturating_add(i)))
}
fn word<const N: usize>(b: &[u8], at: usize) -> Option<[u8; N]> {
    b.get(at..at.checked_add(N)?)?.try_into().ok()
}
pub(super) fn text_at(b: &[u8], at: usize, max: usize) -> String {
    let tail = b.get(at..).unwrap_or_default();
    let tail = &tail[..tail.len().min(max)];
    let end = tail.iter().position(|&c| c == 0).unwrap_or(tail.len());
    String::from_utf8_lossy(&tail[..end])
        .to_lowercase()
        .replace('\\', "/")
}
/// Negative numbers become an index that matches nothing.
pub(super) fn index(v: i32) -> usize {
    usize::try_from(v).unwrap_or(usize::MAX / 1024)
}

/// Whole rows of `N`; a cut-off last one is left out.
pub(crate) fn rows<const N: usize, T>(list: &[T]) -> std::slice::Iter<'_, [T; N]> {
    list.as_chunks().0.iter()
}

thread_local! {
    static ALONE: Cell<bool> = const { Cell::new(false) };
}

/// Whether `spread` leaves all the work to the thread that calls it, for work
/// that nobody is waiting for. Holds for the calling thread only.
pub(crate) fn work_alone(alone: bool) {
    ALONE.set(alone);
}

/// Runs `work` on every item with a few threads and keeps the order.
pub(crate) fn spread<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map_or(4, usize::from)
        .min(8)
        .min(items.len());
    if threads < 2 || ALONE.get() {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(items.len()));
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                let mut mine = Vec::new();
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(i) else { break };
                    mine.push((i, work(item)));
                }
                done.lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .extend(mine);
            });
        }
    });
    let mut done = done.into_inner().unwrap_or_else(PoisonError::into_inner);
    done.sort_by_key(|(i, _)| *i);
    done.into_iter().map(|(_, r)| r).collect()
}

/// The only place compressed data is opened. `size` is what the file declares.
fn unpack(data: &[u8], size: usize, props: [u8; 5]) -> Option<Vec<u8>> {
    if size > MAX_UNPACKED || props[0] >= 9 * 5 * 5 {
        return None;
    }
    let dict = u32::from_le_bytes([props[1], props[2], props[3], props[4]]);
    let dict = dict.min(u32::try_from(size).ok()?).max(4096);
    let reader =
        lzma_rust2::LzmaReader::new_with_props(data, size as u64, props[0], dict, None).ok()?;
    // Starts small so a false size costs nothing until there is data behind it.
    let mut out = Vec::with_capacity(size.min(data.len().saturating_mul(8)));
    reader.take(size as u64).read_to_end(&mut out).ok()?;
    (out.len() == size).then_some(out)
}

fn unpack_lump(data: &[u8]) -> Option<Cow<'_, [u8]>> {
    if data.get(..4) != Some(b"LZMA") {
        return Some(Cow::Borrowed(data));
    }
    let size = usize::try_from(i32_at(data, 4)).ok()?;
    let packed = usize::try_from(i32_at(data, 8)).ok()?;
    let props = word::<5>(data, 12)?;
    let body = data.get(17..)?;
    unpack(&body[..packed.min(body.len())], size, props).map(Cow::Owned)
}

#[derive(Debug, Clone, Default)]
pub struct Entity {
    pub pairs: Vec<(String, String)>,
}

impl Entity {
    /// Blank values count as missing.
    pub fn text(&self, key: &str) -> Option<&str> {
        let found = self.pairs.iter().find(|(k, _)| k == key)?;
        Some(found.1.trim()).filter(|v| !v.is_empty())
    }
    pub fn numbers(&self, key: &str) -> Vec<f32> {
        self.text(key)
            .map(super::keyvalues::numbers)
            .unwrap_or_default()
    }
    pub fn number(&self, key: &str, or: f32) -> f32 {
        self.numbers(key).first().copied().unwrap_or(or)
    }
    pub fn vector(&self, key: &str) -> Option<V3> {
        match self.numbers(key)[..] {
            [x, y, z, ..] => Some([x, y, z]),
            _ => None,
        }
    }
    pub fn class(&self) -> &str {
        self.text("classname").unwrap_or("")
    }
}

fn entities(text: &[u8]) -> Vec<Entity> {
    let mut out = Vec::new();
    let mut now = Entity::default();
    let mut key: Option<String> = None;
    let mut at = 0;
    while let Some(&c) = text.get(at) {
        at += 1;
        match c {
            b'{' => (now, key) = (Entity::default(), None),
            b'}' => out.push(std::mem::take(&mut now)),
            b'"' => {
                let rest = &text[at..];
                let end = rest.iter().position(|&c| c == b'"').unwrap_or(rest.len());
                let word = String::from_utf8_lossy(&rest[..end]).into_owned();
                at += end + 1;
                match key.take() {
                    None => key = Some(word.to_lowercase()),
                    Some(k) => now.pairs.push((k, word)),
                }
            }
            _ => {}
        }
    }
    out
}

#[derive(Debug, Clone, Copy)]
pub struct Plane {
    pub normal: V3,
    pub dist: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct Node {
    pub plane: usize,
    pub children: [i32; 2],
}

#[derive(Debug, Clone, Copy)]
pub struct Leaf {
    pub solid: bool,
    pub cluster: i32,
    pub area: u16,
    pub mins: V3,
    pub maxs: V3,
    pub first_face: usize,
    pub faces: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct Face {
    pub plane: usize,
    pub back: bool,
    pub first_edge: usize,
    pub edges: usize,
    pub texinfo: usize,
    /// Index of the sculpted surface that replaces this face.
    pub disp: Option<usize>,
    /// First pixel of baked light.
    pub light: Option<usize>,
    pub light_mins: [f32; 2],
    /// Pixels of baked light across and down.
    pub light_size: [usize; 2],
}

#[derive(Debug, Clone, Copy)]
pub struct TexInfo {
    pub texture: [[f32; 4]; 2],
    pub light: [[f32; 4]; 2],
    pub flags: i32,
    pub material: usize,
}

#[derive(Debug, Clone)]
pub struct MapMaterial {
    pub name: String,
    pub size: [f32; 2],
}

#[derive(Debug, Clone, Copy)]
pub struct BrushModel {
    pub first_face: usize,
    pub faces: usize,
}

#[derive(Debug, Clone)]
pub struct Prop {
    /// Names the prop's baked light, `sp_<index>.vhv`.
    pub index: usize,
    pub model: usize,
    pub origin: V3,
    pub angles: V3,
    pub first_leaf: usize,
    pub leaves: usize,
    pub flags: i32,
    pub skin: usize,
    pub fade: [f32; 2],
    pub fade_scale: f32,
    pub light_origin: V3,
}

/// One tuft of grass or small rock.
#[derive(Debug, Clone, Copy)]
pub struct Detail {
    pub origin: V3,
    pub angles: V3,
    pub which: usize,
    pub leaf: usize,
    pub light: V3,
    pub sway: u8,
    /// 0 stands as placed, 1 faces the camera, 2 turns to it around the vertical.
    pub facing: u8,
    pub model: bool,
    pub scale: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct DetailSprite {
    /// Left, top, right and bottom around the origin.
    pub edges: [f32; 4],
    pub uv: [f32; 4],
}

/// A sculpted surface: a square grid of points.
#[derive(Debug, Clone)]
pub struct Grid {
    pub side: usize,
    pub points: Vec<V3>,
    /// The same points before they were moved off the flat face.
    pub flat: Vec<V3>,
    pub alpha: Vec<f32>,
}

impl Grid {
    pub fn triangles(&self) -> Vec<[u32; 3]> {
        let n = self.side as u32;
        let mut out = Vec::with_capacity(self.side * self.side * 2);
        for i in 0..n.saturating_sub(1) {
            for j in 0..n - 1 {
                let a = i * n + j;
                let (b, c, d) = (a + 1, a + n, a + n + 1);
                if a % 2 == 1 {
                    out.extend([[b, c, a], [d, c, b]]);
                } else {
                    out.extend([[d, c, a], [b, d, a]]);
                }
            }
        }
        out
    }

    /// Where a grid point sits on the face, 0 to 1 along both sides.
    pub fn at(&self, index: usize) -> [f32; 2] {
        let n = self.side.max(2);
        let last = (n - 1) as f32;
        [(index / n) as f32 / last, (index % n) as f32 / last]
    }
}

struct Stored {
    start: usize,
    packed: usize,
    size: usize,
    method: u16,
}

/// The files packed inside a map, opened one at a time.
pub struct Pak<'a> {
    bytes: &'a [u8],
    entries: HashMap<String, Stored>,
    left: AtomicUsize,
}

impl<'a> Pak<'a> {
    fn open(bytes: &'a [u8]) -> Self {
        let mut entries = HashMap::new();
        if let Ok(mut zip) = zip::ZipArchive::new(Cursor::new(bytes)) {
            for i in 0..zip.len().min(60_000) {
                let Ok(file) = zip.by_index_raw(i) else {
                    continue;
                };
                #[allow(deprecated)]
                let method = file.compression().to_u16();
                let (Some(start), Ok(packed), Ok(size)) = (
                    file.data_start().and_then(|s| usize::try_from(s).ok()),
                    usize::try_from(file.compressed_size()),
                    usize::try_from(file.size()),
                ) else {
                    continue;
                };
                let name = file.name().ok();
                if let Some(name) = name.and_then(|n| super::files::normalize(&n)) {
                    entries.insert(
                        name,
                        Stored {
                            start,
                            packed,
                            size,
                            method,
                        },
                    );
                }
            }
        }
        Self {
            bytes,
            entries,
            left: AtomicUsize::new(MAX_PAK_BYTES),
        }
    }

    /// Every file's name and size.
    pub fn names(&self) -> impl Iterator<Item = (&str, usize)> {
        self.entries.iter().map(|(n, s)| (n.as_str(), s.size))
    }

    pub fn has(&self, name: &str) -> bool {
        self.entries.contains_key(name)
    }

    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        let found = self.entries.get(name)?;
        let to = found.start.checked_add(found.packed)?;
        let data = self.bytes.get(found.start..to)?;
        if !take(&self.left, found.size.max(1)) {
            return None;
        }
        match found.method {
            0 if data.len() == found.size => Some(data.to_vec()),
            8 => {
                if found.size > MAX_UNPACKED {
                    return None;
                }
                let mut out = Vec::new();
                flate2::read::DeflateDecoder::new(data)
                    .take(found.size as u64)
                    .read_to_end(&mut out)
                    .ok()?;
                (out.len() == found.size).then_some(out)
            }
            // Two bytes of version, two of header length, then the header.
            14 if u16_at(data, 2) == 5 => unpack(data.get(9..)?, found.size, word::<5>(data, 4)?),
            _ => None,
        }
    }
}

struct Sky {
    plane: Plane,
    mins: V3,
    maxs: V3,
}

pub struct Bsp<'a> {
    pub entities: Vec<Entity>,
    pub planes: Vec<Plane>,
    pub nodes: Vec<Node>,
    pub leaves: Vec<Leaf>,
    pub leaf_faces: Vec<u16>,
    pub faces: Vec<Face>,
    pub texinfo: Vec<TexInfo>,
    pub materials: Vec<MapMaterial>,
    pub models: Vec<BrushModel>,
    pub props: Vec<Prop>,
    pub prop_models: Vec<String>,
    pub prop_leaves: Vec<u16>,
    pub details: Vec<Detail>,
    pub detail_sprites: Vec<DetailSprite>,
    pub detail_models: Vec<String>,
    /// Where the map's surroundings were captured for reflections.
    pub cubemaps: Vec<[i32; 3]>,
    /// Surface and bed heights of each body of water.
    pub water: Vec<[f32; 2]>,
    pub pak: Pak<'a>,
    verts: Vec<V3>,
    edges: Vec<[u16; 2]>,
    surf_edges: Vec<i32>,
    disp_info: Cow<'a, [u8]>,
    disp_verts: Cow<'a, [u8]>,
    light: Cow<'a, [u8]>,
    vis: Cow<'a, [u8]>,
    ambient_index: Cow<'a, [u8]>,
    ambient: Cow<'a, [u8]>,
    overlays: Cow<'a, [u8]>,
    sky: OnceLock<Vec<Sky>>,
}

/// Shared-exponent colour to linear light, where 1 is a fully lit surface.
pub fn light_of(p: &[u8]) -> V3 {
    let scale = f32::from(u8_at(p, 3) as i8).exp2() / 255.0;
    [0, 1, 2].map(|i| (f32::from(u8_at(p, i)) * scale).min(1e6))
}

fn game_lump(raw: &[u8], start: usize, len: usize, id: i32) -> Option<Cow<'_, [u8]>> {
    let count = usize::try_from(i32_at(raw, start)).ok()?.min(64);
    let entry = |i: usize| start + 4 + 16 * i;
    let i = (0..count).find(|&i| i32_at(raw, entry(i)) == id)?;
    let from = usize::try_from(i32_at(raw, entry(i) + 8)).ok()?;
    if u16_at(raw, entry(i) + 4) & 1 == 0 {
        let len = usize::try_from(i32_at(raw, entry(i) + 12)).ok()?;
        return raw.get(from..from.checked_add(len)?).map(Cow::Borrowed);
    }
    // A compressed one ends where the next begins; its own size is the unpacked one.
    let next = (i + 1 < count)
        .then(|| i32_at(raw, entry(i + 1) + 8))
        .and_then(|n| usize::try_from(n).ok())
        .filter(|&n| n > from);
    raw.get(from..next.unwrap_or(start.checked_add(len)?))
        .and_then(unpack_lump)
}

/// A list of fixed-size names, and where the data after it starts.
fn names(d: &[u8], at: usize) -> (Vec<String>, usize) {
    let count = usize::try_from(i32_at(d, at)).unwrap_or(0);
    if count > d.len().saturating_sub(at + 4) / 128 {
        return (Vec::new(), d.len());
    }
    let list = (0..count)
        .map(|i| text_at(d, at + 4 + 128 * i, 128))
        .collect();
    (list, at + 4 + 128 * count)
}

fn props(d: &[u8]) -> (Vec<Prop>, Vec<String>, Vec<u16>) {
    let (models, at) = names(d, 0);
    let count = usize::try_from(i32_at(d, at)).unwrap_or(0);
    let rest = d.get(at + 4..).unwrap_or_default();
    if count > rest.len() / 2 {
        return (Vec::new(), models, Vec::new());
    }
    let (leaves, rest) = rest.split_at(count * 2);
    let leaves = shorts(leaves);
    let count = usize::try_from(i32_at(rest, 0)).unwrap_or(0);
    let body = rest.get(4..).unwrap_or_default();
    let step = body.len() / count.max(1);
    if count == 0 || step < 56 {
        return (Vec::new(), models, leaves);
    }
    let list = body
        .chunks_exact(step)
        .take(count)
        .enumerate()
        .map(|(index, p)| Prop {
            index,
            origin: v3_at(p, 0),
            angles: v3_at(p, 12),
            model: usize::from(u16_at(p, 24)),
            first_leaf: usize::from(u16_at(p, 26)),
            leaves: usize::from(u16_at(p, 28)),
            // Longer rows keep these at the end and leave noise in the old place.
            flags: if step >= 72 {
                i32_at(p, 64)
            } else {
                i32::from(u8_at(p, 31))
            },
            skin: usize::try_from(i32_at(p, 32)).unwrap_or(0),
            fade: [f32_at(p, 36), f32_at(p, 40)],
            light_origin: v3_at(p, 44),
            fade_scale: if step >= 60 { f32_at(p, 56) } else { 1.0 },
        })
        .collect();
    (list, models, leaves)
}

fn details(d: &[u8]) -> (Vec<Detail>, Vec<DetailSprite>, Vec<String>) {
    let (models, at) = names(d, 0);
    let count = usize::try_from(i32_at(d, at)).unwrap_or(0);
    let body = d.get(at + 4..).unwrap_or_default();
    if count > body.len() / 32 {
        return (Vec::new(), Vec::new(), models);
    }
    let four = |b: &[u8], at: usize| [0, 4, 8, 12].map(|i| f32_at(b, at + i));
    let (sprites, body) = body.split_at(count * 32);
    let sprites = rows::<32, _>(sprites)
        .map(|s| DetailSprite {
            edges: four(s, 0),
            uv: four(s, 16),
        })
        .collect();
    let count = usize::try_from(i32_at(body, 0)).unwrap_or(0);
    let list = rows::<52, _>(body.get(4..).unwrap_or_default())
        .take(count)
        .map(|o| Detail {
            origin: v3_at(o, 0),
            angles: v3_at(o, 12),
            which: usize::from(u16_at(o, 24)),
            leaf: usize::from(u16_at(o, 26)),
            light: light_of(&o[28..32]),
            sway: o[37],
            facing: o[40],
            model: o[44] == 0,
            scale: f32_at(o, 48),
        })
        .collect();
    (list, sprites, models)
}

fn shorts(b: &[u8]) -> Vec<u16> {
    rows::<2, _>(b).map(|c| u16_at(c, 0)).collect()
}

impl<'a> Bsp<'a> {
    pub fn parse(raw: &'a [u8]) -> Result<Self, String> {
        let version = i32_at(raw, 4);
        if raw.get(..4) != Some(b"VBSP") || !(19..=21).contains(&version) {
            return Err("This map file could not be read.".into());
        }
        let place = |i: usize| {
            let at = 8 + i * 16;
            let from = usize::try_from(i32_at(raw, at)).unwrap_or(0);
            let len = usize::try_from(i32_at(raw, at + 4)).unwrap_or(0);
            (from, len)
        };
        let bytes = |i: usize| -> &'a [u8] {
            let (from, len) = place(i);
            from.checked_add(len)
                .and_then(|to| raw.get(from..to))
                .unwrap_or_default()
        };
        // Maps lit only for high dynamic range keep their light in other lumps.
        let hdr = bytes(8).is_empty();
        let pick = |plain, high| {
            if hdr && !bytes(high).is_empty() {
                high
            } else {
                plain
            }
        };
        let wanted = [
            [0, 1, 2, 3, 4].as_slice(),
            &[5, 6, pick(7, 58), pick(8, 53), 10],
            &[12, 13, 14, 16],
            &[26, 33, 36, 42],
            &[43, 44, 45],
            &[pick(52, 51), pick(56, 55)],
        ]
        .concat();
        let mut lumps = spread(&wanted, |&i| unpack_lump(bytes(i)).unwrap_or_default()).into_iter();
        let mut next = || lumps.next().unwrap_or_default();
        let (ents, planes, texdata, verts, vis) = (next(), next(), next(), next(), next());
        let (nodes, texinfo, faces, light, leaves) = (next(), next(), next(), next(), next());
        let (edges, surf_edges, models, leaf_faces) = (next(), next(), next(), next());
        let (disp_info, disp_verts, water, cubemaps) = (next(), next(), next(), next());
        let (strings, table, overlays) = (next(), next(), next());
        let (ambient_index, ambient) = (next(), next());

        let ents = Some(ents).filter(|e| e.len() <= MAX_ENTITY_BYTES);
        let materials = rows::<32, _>(&texdata)
            .take(MAX_MATERIALS)
            .map(|t| {
                let at = index(i32_at(t, 12)).saturating_mul(4);
                let size = |at| i32_at(t, at).clamp(1, 1 << 16) as f32;
                MapMaterial {
                    name: match table.get(at..) {
                        Some(row) if row.len() >= 4 => {
                            text_at(&strings, index(i32_at(row, 0)), 260)
                        }
                        _ => String::new(),
                    },
                    size: [size(24), size(28)],
                }
            })
            .collect();
        let faces = rows::<56, _>(&faces)
            .map(|f| {
                let side = |at| i32_at(f, at).clamp(0, 255) as usize + 1;
                let light = i32_at(f, 20);
                Face {
                    plane: usize::from(u16_at(f, 0)),
                    back: f[2] != 0,
                    first_edge: index(i32_at(f, 4)),
                    edges: usize::from(u16_at(f, 8)).min(256),
                    texinfo: usize::from(u16_at(f, 10)),
                    disp: Some(usize::from(u16_at(f, 12))).filter(|&d| d < 0x8000),
                    light: (light >= 0 && f[16] != 255).then_some(light as usize / 4),
                    light_mins: [i32_at(f, 28) as f32, i32_at(f, 32) as f32],
                    light_size: [side(36), side(40)],
                }
            })
            .collect();
        let texinfo = rows::<72, _>(&texinfo)
            .map(|t| {
                let rows =
                    |at: usize| [0, 16].map(|r| [0, 4, 8, 12].map(|c| f32_at(t, at + r + c)));
                TexInfo {
                    texture: rows(0),
                    light: rows(32),
                    flags: i32_at(t, 64),
                    material: index(i32_at(t, 68)),
                }
            })
            .collect();
        let short3 = |b: &[u8], at: usize| [0, 2, 4].map(|i| f32::from(u16_at(b, at + i) as i16));
        let (game_at, game_len) = place(35);
        let detail = game_lump(raw, game_at, game_len, 0x6470_7270).unwrap_or_default();
        let (details, detail_sprites, detail_models) = details(&detail);
        let placed = game_lump(raw, game_at, game_len, 0x7370_7270).unwrap_or_default();
        let (props, prop_models, prop_leaves) = props(&placed);
        Ok(Self {
            entities: entities(&ents.unwrap_or_default()),
            planes: rows::<20, _>(&planes)
                .map(|p| Plane {
                    normal: v3_at(p, 0),
                    dist: f32_at(p, 12),
                })
                .collect(),
            nodes: rows::<32, _>(&nodes)
                .map(|n| Node {
                    plane: index(i32_at(n, 0)),
                    children: [i32_at(n, 4), i32_at(n, 8)],
                })
                .collect(),
            leaves: leaves
                .chunks_exact(if version < 20 { 56 } else { 32 })
                .map(|l| Leaf {
                    solid: i32_at(l, 0) & 1 != 0,
                    cluster: i32::from(u16_at(l, 4) as i16),
                    area: u16_at(l, 6) & 0x1ff,
                    mins: short3(l, 8),
                    maxs: short3(l, 14),
                    first_face: usize::from(u16_at(l, 20)),
                    faces: usize::from(u16_at(l, 22)),
                })
                .collect(),
            leaf_faces: shorts(&leaf_faces),
            faces,
            texinfo,
            materials,
            models: rows::<48, _>(&models)
                .map(|m| BrushModel {
                    first_face: index(i32_at(m, 40)),
                    faces: usize::try_from(i32_at(m, 44)).unwrap_or(0),
                })
                .collect(),
            props,
            prop_models,
            prop_leaves,
            details,
            detail_sprites,
            detail_models,
            cubemaps: rows::<16, _>(&cubemaps)
                .take(MAX_CUBEMAPS)
                .map(|c| [i32_at(c, 0), i32_at(c, 4), i32_at(c, 8)])
                .collect(),
            water: rows::<12, _>(&water)
                .map(|w| [f32_at(w, 0), f32_at(w, 4)])
                .collect(),
            pak: Pak::open(bytes(40)),
            verts: rows::<12, _>(&verts).map(|v| v3_at(v, 0)).collect(),
            edges: rows::<4, _>(&edges)
                .map(|e| [u16_at(e, 0), u16_at(e, 2)])
                .collect(),
            surf_edges: rows::<4, _>(&surf_edges).map(|e| i32_at(e, 0)).collect(),
            disp_info,
            disp_verts,
            light,
            vis,
            ambient_index,
            ambient,
            overlays,
            sky: OnceLock::new(),
        })
    }

    pub fn material_of(&self, texinfo: usize) -> Option<(&TexInfo, &MapMaterial)> {
        let info = self.texinfo.get(texinfo)?;
        Some((info, self.materials.get(info.material)?))
    }

    pub fn faces_of(&self, model: usize) -> std::ops::Range<usize> {
        self.models.get(model).map_or(0..0, |m| {
            let from = m.first_face.min(self.faces.len());
            from..from.saturating_add(m.faces).min(self.faces.len())
        })
    }

    pub fn normal(&self, face: &Face) -> V3 {
        let normal = self
            .planes
            .get(face.plane)
            .map_or([0.0, 0.0, 1.0], |p| p.normal);
        if face.back {
            mul(normal, -1.0)
        } else {
            normal
        }
    }

    pub fn polygon(&self, face: &Face) -> Vec<V3> {
        let to = face.first_edge.saturating_add(face.edges);
        let edges = self.surf_edges.get(face.first_edge..to);
        edges
            .unwrap_or_default()
            .iter()
            .filter_map(|&e| {
                let edge = self.edges.get(e.unsigned_abs() as usize)?;
                self.verts
                    .get(usize::from(edge[usize::from(e < 0)]))
                    .copied()
            })
            .collect()
    }

    pub fn grid(&self, face: &Face) -> Option<Grid> {
        let at = face.disp?.checked_mul(DISP_BYTES)?;
        let info = self.disp_info.get(at..at + DISP_BYTES)?;
        let start = v3_at(info, 0);
        let first = index(i32_at(info, 12));
        let cells = 1usize << i32_at(info, 20).clamp(1, 4);
        let mut corners: [V3; 4] = self.polygon(face).try_into().ok()?;
        let near = (0..4).min_by(|&a, &b| {
            let far = |i: usize| length(sub(corners[i], start));
            far(a).total_cmp(&far(b))
        })?;
        corners.rotate_left(near);
        let side = cells + 1;
        let from = first.checked_mul(20)?;
        let to = from.checked_add(side * side * 20)?;
        let verts = self.disp_verts.get(from..to)?;
        let mut grid = Grid {
            side,
            points: Vec::with_capacity(side * side),
            flat: Vec::with_capacity(side * side),
            alpha: Vec::with_capacity(side * side),
        };
        for (i, v) in rows::<20, _>(verts).enumerate() {
            let a = (i / side) as f32 / cells as f32;
            let b = (i % side) as f32 / cells as f32;
            let flat = mix(
                mix(corners[0], corners[1], a),
                mix(corners[3], corners[2], a),
                b,
            );
            grid.flat.push(flat);
            grid.points.push(add(flat, mul(v3_at(v, 0), f32_at(v, 12))));
            grid.alpha.push((f32_at(v, 16) / 255.0).clamp(0.0, 1.0));
        }
        Some(grid)
    }

    /// `layer` 0 is the even light; bumpy surfaces have three more, one per direction.
    pub fn light_map(&self, face: &Face, layer: usize) -> Option<&[u8]> {
        let pixels = face.light_size[0] * face.light_size[1];
        let from = face.light?.checked_add(layer * pixels)?.checked_mul(4)?;
        self.light.get(from..from.checked_add(pixels * 4)?)
    }

    pub fn leaf_at(&self, p: V3) -> Option<usize> {
        let mut at = 0i32;
        for _ in 0..MAX_NODE_STEPS {
            if at < 0 {
                return Some((-1 - at) as usize).filter(|&l| l < self.leaves.len());
            }
            let node = self.nodes.get(at as usize)?;
            let plane = self.planes.get(node.plane)?;
            at = node.children[usize::from(dot(plane.normal, p) - plane.dist < 0.0)];
        }
        None
    }

    pub fn cluster_at(&self, p: V3) -> Option<usize> {
        let leaf = self.leaves.get(self.leaf_at(p)?)?;
        if leaf.solid {
            return None;
        }
        usize::try_from(leaf.cluster).ok()
    }

    pub fn clusters(&self) -> usize {
        usize::try_from(i32_at(&self.vis, 0))
            .unwrap_or(0)
            .min(65_536)
    }

    /// Marks every cluster that can be seen from `cluster`.
    pub fn mark_visible(&self, cluster: usize, seen: &mut [bool]) {
        if cluster >= self.clusters() {
            return;
        }
        let mut at = index(i32_at(&self.vis, 4 + cluster * 8));
        let mut i = 0;
        while i < seen.len() {
            let Some(&bits) = self.vis.get(at) else {
                return;
            };
            if bits == 0 {
                let skip = usize::from(u8_at(&self.vis, at + 1));
                if skip == 0 {
                    return;
                }
                i += skip * 8;
                at += 2;
            } else {
                for (bit, s) in seen[i..].iter_mut().take(8).enumerate() {
                    *s |= bits >> bit & 1 != 0;
                }
                i += 8;
                at += 1;
            }
        }
    }

    /// First point where the line meets solid world geometry. Props and
    /// sculpted ground are not part of it.
    pub fn trace(&self, from: V3, to: V3) -> Option<V3> {
        let mut stack = vec![(0i32, from, to)];
        for _ in 0..MAX_TRACE_STEPS {
            let (at, a, b) = stack.pop()?;
            if at < 0 {
                if self.leaves.get((-1 - at) as usize)?.solid {
                    return Some(a);
                }
                continue;
            }
            let node = self.nodes.get(at as usize)?;
            let plane = self.planes.get(node.plane)?;
            let x = dot(plane.normal, a) - plane.dist;
            let y = dot(plane.normal, b) - plane.dist;
            let near = usize::from(x < 0.0);
            if (x >= 0.0) == (y >= 0.0) {
                stack.push((node.children[near], a, b));
            } else {
                let m = mix(a, b, (x / (x - y)).clamp(0.0, 1.0));
                stack.push((node.children[1 - near], m, b));
                stack.push((node.children[near], a, m));
            }
        }
        None
    }

    /// Whether a line from `p` along `dir` reaches the sky before anything solid.
    pub fn sees_sky(&self, p: V3, dir: V3) -> bool {
        let Some(hit) = self.trace(p, add(p, mul(dir, 30_000.0))) else {
            return true;
        };
        let sky = self.sky.get_or_init(|| {
            self.faces
                .iter()
                .filter(|f| {
                    self.texinfo
                        .get(f.texinfo)
                        .is_some_and(|t| t.flags & (SURF_SKY | SURF_SKY2D) != 0)
                })
                .filter_map(|f| {
                    let points = self.polygon(f);
                    let edge = |pick: fn(f32, f32) -> f32, from: f32| {
                        [0, 1, 2].map(|i| points.iter().fold(from, |m, p| pick(m, p[i])))
                    };
                    Some(Sky {
                        plane: *self.planes.get(f.plane)?,
                        mins: edge(f32::min, f32::MAX),
                        maxs: edge(f32::max, f32::MIN),
                    })
                })
                .collect()
        });
        sky.iter().any(|s| {
            (dot(s.plane.normal, hit) - s.plane.dist).abs() < 2.0
                && (0..3).all(|i| hit[i] >= s.mins[i] - 2.0 && hit[i] <= s.maxs[i] + 2.0)
        })
    }

    /// Light arriving from +x, -x, +y, -y, +z and -z, in map axes.
    pub fn ambient(&self, p: V3) -> [V3; 6] {
        let mut out = [[0.0; 3]; 6];
        let Some(leaf_index) = self.leaf_at(p) else {
            return out;
        };
        let leaf = &self.leaves[leaf_index];
        let count = usize::from(u16_at(&self.ambient_index, leaf_index * 4)).min(64);
        let first = usize::from(u16_at(&self.ambient_index, leaf_index * 4 + 2));
        let mut total = 0.0;
        for i in first..first + count {
            let Some(s) = self.ambient.get(i * 28..i * 28 + 28) else {
                break;
            };
            let at = [0, 1, 2].map(|k| {
                leaf.mins[k] + f32::from(s[24 + k]) / 255.0 * (leaf.maxs[k] - leaf.mins[k])
            });
            let d = sub(at, p);
            let weight = 1.0 / (dot(d, d) + 1.0);
            total += weight;
            for (side, sum) in out.iter_mut().enumerate() {
                // These are kept in 0-1 units while light maps count to 255.
                *sum = add(*sum, mul(light_of(&s[side * 4..]), weight * 255.0));
            }
        }
        if total > 0.0 {
            out = out.map(|c| mul(c, 1.0 / total));
        }
        out
    }

    pub fn overlays(&self) -> impl Iterator<Item = Overlay> + '_ {
        rows::<OVERLAY_BYTES, _>(&self.overlays).map(|r| {
            let count = usize::from(u16_at(r, 6) & 0x3fff).min(64);
            let corners = [0, 1, 2, 3].map(|i| v3_at(r, 280 + i * 12));
            let normal = v3_at(r, 340);
            // The third numbers of the corners spell out the picture's own axes.
            let right = [corners[0][2], corners[1][2], corners[2][2]];
            let up = cross(normal, right);
            Overlay {
                texinfo: usize::from(u16_at(r, 4)),
                faces: (0..count).map(|i| index(i32_at(r, 8 + i * 4))).collect(),
                order: u16_at(r, 6) >> 14,
                u: [f32_at(r, 264), f32_at(r, 268)],
                v: [f32_at(r, 272), f32_at(r, 276)],
                corners: corners.map(|c| [c[0], c[1]]),
                origin: v3_at(r, 328),
                normal,
                right,
                up: if corners[3][2] == 1.0 {
                    mul(up, -1.0)
                } else {
                    up
                },
            }
        })
    }
}

/// A picture laid over other surfaces.
pub struct Overlay {
    pub texinfo: usize,
    pub faces: Vec<usize>,
    pub order: u16,
    pub u: [f32; 2],
    pub v: [f32; 2],
    pub corners: [[f32; 2]; 4],
    pub origin: V3,
    pub normal: V3,
    pub right: V3,
    pub up: V3,
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    fn words(list: &[i32]) -> Vec<u8> {
        list.iter().flat_map(|v| v.to_le_bytes()).collect()
    }
    fn floats(list: &[f32]) -> Vec<u8> {
        list.iter().flat_map(|v| v.to_le_bytes()).collect()
    }
    fn halves(list: &[u16]) -> Vec<u8> {
        list.iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    /// Entity text eight times over, packed the way map lumps are.
    fn packed_entities() -> Vec<u8> {
        let body = [
            0u8, 61, 130, 128, 69, 34, 16, 241, 116, 219, 212, 251, 155, 212, 128, 128, 169, 159,
            130, 58, 130, 45, 119, 229, 241, 83, 231, 43, 9, 39, 236, 231, 255, 255, 213, 209, 0,
            0,
        ];
        let mut out = b"LZMA".to_vec();
        out.extend(words(&[192, body.len() as i32]));
        out.extend([93, 0, 16, 0, 0]);
        out.extend(body);
        out
    }

    /// A square floor with solid ground under it, lit by a two by two light map.
    pub fn tiny_map() -> Vec<u8> {
        let mut face = halves(&[0, 0]);
        face.extend(words(&[0]));
        face.extend(halves(&[4, 0, 0xffff, 0]));
        face.extend([0, 255, 255, 255]);
        face.extend(words(&[0]));
        face.extend(floats(&[40_000.0]));
        face.extend(words(&[0, 0, 1, 1, 0]));
        face.extend([0; 12]);
        let mut info = floats(&[0.01, 0.0, 0.0, 0.0, 0.0, 0.01, 0.0, 0.0]);
        info.extend(floats(&[0.005, 0.0, 0.0, 0.5, 0.0, 0.005, 0.0, 0.5]));
        info.extend(words(&[0, 0]));
        let mut air = words(&[0]);
        air.extend(halves(&[0, 0]));
        air.extend(halves(&[-100i16 as u16, -100i16 as u16, 0, 100, 100, 200]));
        air.extend(halves(&[0, 1, 0, 0, 0, 0]));
        let mut ground = words(&[1]);
        ground.extend(halves(&[0xffff, 0]));
        ground.extend([0; 24]);
        let mut model = floats(&[0.0; 9]);
        model.extend(words(&[0, 0, 1]));
        let mut texdata = floats(&[0.5; 3]);
        texdata.extend(words(&[0, 64, 64, 64, 64]));
        let mut ambient = [128, 0, 0, 0].repeat(6);
        ambient.extend([128, 128, 128, 0]);
        let lumps: [(usize, Vec<u8>); 17] = [
            (0, packed_entities()),
            (1, [floats(&[0.0, 0.0, 1.0, 0.0]), words(&[2])].concat()),
            (2, texdata),
            (
                3,
                floats(&[
                    -100.0, -100.0, 0.0, -100.0, 100.0, 0.0, 100.0, 100.0, 0.0, 100.0, -100.0, 0.0,
                ]),
            ),
            (4, [words(&[1, 12, 12]), vec![1]].concat()),
            (5, [words(&[0, -1, -2]), vec![0; 20]].concat()),
            (6, info),
            (7, face),
            (8, [255, 255, 255, 0].repeat(4)),
            (10, [air, ground].concat()),
            (12, halves(&[0, 1, 1, 2, 2, 3, 3, 0])),
            (13, words(&[0, 1, 2, 3])),
            (14, model),
            (16, halves(&[0])),
            (43, b"Test/Floor\0".to_vec()),
            (44, words(&[0])),
            (52, halves(&[1, 0, 0, 0])),
        ];
        let mut out = b"VBSP".to_vec();
        out.extend(words(&[20]));
        out.resize(8 + 64 * 16 + 4, 0);
        for (i, lump) in lumps.into_iter().chain([(56, ambient)]) {
            let row = words(&[out.len() as i32, lump.len() as i32]);
            out[8 + i * 16..][..8].copy_from_slice(&row);
            out.extend(lump);
        }
        out
    }

    #[test]
    fn reads_a_small_map() {
        let raw = tiny_map();
        let map = Bsp::parse(&raw).unwrap();
        assert_eq!(map.entities.len(), 8);
        assert_eq!(map.entities[7].class(), "light");
        let face = &map.faces[0];
        assert_eq!(map.material_of(face.texinfo).unwrap().1.name, "test/floor");
        assert_eq!(map.polygon(face)[2], [100.0, 100.0, 0.0]);
        assert_eq!(light_of(map.light_map(face, 0).unwrap()), [1.0; 3]);
        assert!(map.light_map(face, 1).is_none());
        let above = [10.0, 10.0, 50.0];
        assert_eq!(map.cluster_at(above), Some(0));
        assert_eq!(map.cluster_at([0.0, 0.0, -5.0]), None);
        assert_eq!(
            map.trace(above, [10.0, 10.0, -50.0]),
            Some([10.0, 10.0, 0.0])
        );
        assert_eq!(map.trace(above, [90.0, 0.0, 50.0]), None);
        assert!((map.ambient(above)[3][0] - 128.0).abs() < 0.01);
        let mut seen = [false; 1];
        map.mark_visible(0, &mut seen);
        assert!(seen[0]);
    }

    #[test]
    fn long_prop_rows_keep_their_flags_at_the_end() {
        for (step, at) in [(64, 31), (72, 64)] {
            let mut row = vec![0u8; step];
            row[31] = 0xff;
            row[at] = 2;
            let mut lump = words(&[1]);
            lump.extend([b'a'; 128]);
            lump.extend(words(&[0, 1]));
            lump.extend(row);
            assert_eq!(props(&lump).0[0].flags, 2);
        }
    }

    #[test]
    fn packed_files_share_one_limit() {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in ["a.vmt", "b.vmt"] {
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            zip.start_file(name, options).unwrap();
            std::io::Write::write_all(&mut zip, &[7; 100]).unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let mut pak = Pak::open(&bytes);
        assert_eq!(pak.read("a.vmt").unwrap(), [7; 100]);
        pak.left = AtomicUsize::new(150);
        assert!(pak.read("a.vmt").is_some());
        assert!(pak.read("b.vmt").is_none());
    }

    #[test]
    fn packed_data_never_outgrows_what_it_declares() {
        let packed = packed_entities();
        assert_eq!(unpack_lump(&packed).unwrap().len(), 192);
        for size in [100, 193, MAX_UNPACKED as i32, i32::MAX, -1] {
            let mut wrong = packed.clone();
            wrong[4..8].copy_from_slice(&size.to_le_bytes());
            if let Some(out) = unpack_lump(&wrong) {
                assert_eq!(out.len() as i32, size);
            }
        }
        for end in 4..packed.len() {
            if let Some(out) = unpack_lump(&packed[..end]) {
                assert_eq!(out.len(), 192);
            }
        }
    }
}
