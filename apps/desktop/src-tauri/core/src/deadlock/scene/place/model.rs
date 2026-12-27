//! Reads single draw calls out of large map models. The table of contents says
//! where each one lies, so most of a map never has to be unpacked.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use crate::deadlock::hideout::kv::{arr, boolean, floats, num, text};
use crate::deadlock::hideout::meshopt;
use crate::deadlock::hideout::model::{decode_attribute, decode_normal};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Kv3Value};
use crate::deadlock::scene::files::compiled;
use crate::scene::bsp::V3;
use crate::scene::files::GameFiles;

const HEAD_BYTES: usize = 4096;
const MAX_BLOCKS: usize = 1024;
const MAX_COUNT: usize = 1 << 24;
const MAX_BUFFER_BYTES: usize = 512 << 20;
const MAX_MESHES: usize = 256;
const MAX_CALLS: usize = 1 << 16;
const MAX_BUFFERS: usize = 16;
const MAX_FIELDS: usize = 32;
const MAX_NAME: usize = 512;

/// How often a place may fill its memory over again.
const WORK: usize = 4;

/// What one place may unpack. Small files can ask for a lot.
pub struct Budget {
    /// The memory in use at one time, so that no file can fill the computer's.
    bytes: AtomicUsize,
    /// Everything read and unpacked so far, given back or not, so that no
    /// file can keep the app busy without end.
    work: AtomicUsize,
    calls: AtomicUsize,
    spent: AtomicBool,
}

impl Budget {
    pub fn new(bytes: usize, calls: usize) -> Self {
        Self {
            bytes: bytes.into(),
            work: bytes.saturating_mul(WORK).into(),
            calls: calls.into(),
            spent: false.into(),
        }
    }

    /// Whether something was left out because it was too much.
    pub fn spent(&self) -> bool {
        self.spent.load(Ordering::Relaxed)
    }

    fn take(&self, from: &AtomicUsize, n: usize) -> Option<()> {
        let order = Ordering::Relaxed;
        let mut left = from.load(order);
        loop {
            let Some(next) = left.checked_sub(n) else {
                self.spent.store(true, order);
                return None;
            };
            match from.compare_exchange_weak(left, next, order, order) {
                Ok(_) => return Some(()),
                Err(now) => left = now,
            }
        }
    }

    pub fn bytes(&self, n: usize) -> Option<()> {
        self.take(&self.work, n)?;
        self.take(&self.bytes, n)
    }

    /// Says that memory isn't used any more.
    pub fn back(&self, n: usize) {
        self.bytes.fetch_add(n, Ordering::Relaxed);
    }

    /// Reads one block of values. A few bytes can hold very many.
    pub fn values(&self, block: &[u8]) -> Option<Kv3Node> {
        if self.spent() {
            return None;
        }
        let root = decode_kv3(block).ok()?.root;
        self.bytes(count(&root).saturating_mul(size_of::<Kv3Node>()))?;
        Some(root)
    }
}

fn count(node: &Kv3Node) -> usize {
    1 + match &node.value {
        Kv3Value::Array(items) => items.iter().map(count).sum(),
        Kv3Value::Object(fields) => fields.iter().map(|(_, value)| count(value)).sum(),
        _ => 0,
    }
}

/// Where the blocks of a compiled file lie in it.
pub struct Contents {
    blocks: Vec<([u8; 4], Range<usize>)>,
    /// Pixels and other streamed data follow here.
    pub end: usize,
}

fn u32_at(raw: &[u8], at: usize) -> Option<usize> {
    let bytes = raw.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?) as usize)
}

impl Contents {
    /// `head` is the start of the file, up to the end of its directory at least.
    pub fn read(head: &[u8]) -> Option<Self> {
        let from = u32_at(head, 8)?.checked_add(8)?;
        let count = u32_at(head, 12)?;
        if count > MAX_BLOCKS {
            return None;
        }
        let block = |i: usize| {
            let at = from.checked_add(i * 12)?;
            let kind = head.get(at..at + 4)?.try_into().ok()?;
            let start = (at + 4).checked_add(u32_at(head, at + 4)?)?;
            Some((kind, start..start.checked_add(u32_at(head, at + 8)?)?))
        };
        Some(Self {
            blocks: (0..count).map(block).collect::<Option<_>>()?,
            end: u32_at(head, 0)?,
        })
    }

    pub fn find(&self, kind: &[u8; 4]) -> Option<Range<usize>> {
        let found = self.blocks.iter().find(|b| b.0 == *kind)?;
        Some(found.1.clone())
    }
}

/// The main block of a small compiled file.
pub fn main_block(raw: &[u8]) -> Option<&[u8]> {
    raw.get(Contents::read(raw)?.find(b"DATA")?)
}

/// The main data of a small compiled file.
pub fn data(raw: &[u8]) -> Option<Kv3Node> {
    Some(decode_kv3(main_block(raw)?).ok()?.root)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Use {
    Point,
    Normal,
    Uv,
    SecondUv,
    LightUv,
    Paint,
    Blend,
}

struct Field {
    what: Use,
    format: u32,
    offset: usize,
}

struct Buffer {
    /// Where it lies in the file.
    range: Range<usize>,
    count: usize,
    stride: usize,
    packed: bool,
    fields: Vec<Field>,
}

pub struct Call {
    /// Bounds in the model's own space.
    pub low: V3,
    pub high: V3,
    pub material: String,
    pub tint: [f32; 4],
    /// Has a place in the light map.
    pub lit: bool,
    mesh: usize,
    indices: usize,
    range: Range<usize>,
    base: i64,
    /// Buffer and the bytes to skip in it.
    vertices: Vec<(usize, usize)>,
}

struct Mesh {
    vertices: Vec<Buffer>,
    indices: Vec<Buffer>,
}

pub struct Model {
    file: String,
    meshes: Vec<Mesh>,
    pub calls: Vec<Call>,
}

/// The triangles of one draw call, in the model's own space.
#[derive(Default, Clone)]
pub struct Part {
    pub points: Vec<V3>,
    pub normals: Vec<V3>,
    pub uvs: Vec<[f32; 2]>,
    pub second: Vec<[f32; 2]>,
    pub light: Vec<[f32; 2]>,
    pub paint: Vec<[f32; 4]>,
    pub blend: Vec<[f32; 4]>,
    pub triangles: Vec<u32>,
}

impl Part {
    /// What `shapes` counted for it.
    pub fn bytes(&self) -> usize {
        self.points.len() * POINT + self.triangles.len() * 4
    }
}

fn use_of(name: &str, index: usize) -> Option<Use> {
    Some(match (name.to_ascii_uppercase().as_str(), index) {
        ("POSITION", 0) => Use::Point,
        ("NORMAL", 0) => Use::Normal,
        ("TEXCOORD", 0) => Use::Uv,
        ("TEXCOORD", 1) => Use::SecondUv,
        ("TEXCOORD", 3) => Use::LightUv,
        ("TEXCOORD", 4) => Use::Blend,
        ("COLOR", 0) => Use::Paint,
        _ => return None,
    })
}

fn field(node: &Kv3Node) -> Option<Field> {
    let index = num(node, "m_nSemanticIndex") as usize;
    Some(Field {
        what: use_of(text(node, "m_pSemanticName"), index)?,
        format: num(node, "m_Format") as u32,
        offset: (num(node, "m_nOffset") as usize).min(MAX_BUFFER_BYTES),
    })
}

/// The vertex and index buffers of the older layout, where one block that
/// starts at `start` in the file holds them all.
fn old_buffers(raw: &[u8], start: usize) -> Option<[Vec<Buffer>; 2]> {
    let all = |at: usize| -> Option<Vec<Buffer>> {
        let first = at.checked_add(u32_at(raw, at)?)?;
        let count = u32_at(raw, at + 4).filter(|n| *n <= MAX_BUFFERS)?;
        let one = |i: usize| old_buffer(raw, start, first.checked_add(i * 24)?);
        (0..count).map(one).collect()
    };
    Some([all(0)?, all(8)?])
}

fn old_buffer(raw: &[u8], start: usize, at: usize) -> Option<Buffer> {
    let n = |i: usize| u32_at(raw, at.checked_add(i * 4)?);
    let (count, stride, size) = (n(0)?, n(1)?, n(5)?);
    let data = at.checked_add(16)?.checked_add(n(4)?)?;
    raw.get(data..data.checked_add(size)?)?;
    let first = at.checked_add(8)?.checked_add(n(2)?)?;
    let mut fields = Vec::new();
    for i in 0..n(3).filter(|n| *n <= MAX_FIELDS)? {
        let f = raw.get(first.checked_add(i * 56)?..)?.get(..56)?;
        let name = f[..32].split(|b| *b == 0).next()?;
        if let Some(what) = use_of(&String::from_utf8_lossy(name), u32_at(f, 32)?) {
            fields.push(Field {
                what,
                format: u32_at(f, 36)? as u32,
                offset: u32_at(f, 40)?.min(MAX_BUFFER_BYTES),
            });
        }
    }
    let full = count.checked_mul(stride)?;
    let begin = start.checked_add(data)?;
    (count <= MAX_COUNT && full <= MAX_BUFFER_BYTES).then_some(Buffer {
        range: begin..begin.checked_add(size)?,
        count,
        stride,
        packed: size < full,
        fields,
    })
}

fn buffer(node: &Kv3Node, contents: &Contents) -> Option<Buffer> {
    let fields = list(node, "m_inputLayoutFields");
    if fields.len() > MAX_FIELDS {
        return None;
    }
    let out = Buffer {
        range: contents
            .blocks
            .get(num(node, "m_nBlockIndex") as usize)?
            .1
            .clone(),
        count: num(node, "m_nElementCount") as usize,
        stride: num(node, "m_nElementSizeInBytes") as usize,
        packed: boolean(node, "m_bMeshoptCompressed"),
        fields: fields.iter().filter_map(field).collect(),
    };
    let fits = out.count <= MAX_COUNT && out.count.checked_mul(out.stride)? <= MAX_BUFFER_BYTES;
    (fits && !boolean(node, "m_bCompressedZSTD")).then_some(out)
}

pub fn list<'a>(node: &'a Kv3Node, key: &str) -> &'a [Kv3Node] {
    node.get(key).map(arr).unwrap_or_default()
}

fn point(node: &Kv3Node, key: &str) -> Option<V3> {
    let p: V3 = floats(node, key).try_into().ok()?;
    p.iter().all(|v| v.is_finite()).then_some(p)
}

fn call(node: &Kv3Node, bounds: &Kv3Node, mesh: usize) -> Option<Call> {
    if text(node, "m_nPrimitiveType") != "RENDER_PRIM_TRIANGLES" {
        return Some(nothing(mesh));
    }
    let first = num(node, "m_nStartIndex") as usize;
    let count = num(node, "m_nIndexCount") as usize;
    let mut tint = [1.0; 4];
    for (to, from) in tint.iter_mut().zip(floats(node, "m_vTintColor")).take(3) {
        *to = from;
    }
    if let Some(alpha) = node.get("m_flAlpha").and_then(Kv3Node::as_f64) {
        tint[3] = alpha as f32;
    }
    let indices = node.get("m_indexBuffer")?;
    let bind = |b: &Kv3Node| {
        let skip = num(b, "m_nBindOffsetBytes") as usize;
        (skip <= MAX_BUFFER_BYTES).then_some((num(b, "m_hBuffer") as usize, skip))
    };
    let material = text(node, "m_material").trim_end_matches("_c");
    let vertices = list(node, "m_vertexBuffers");
    if count > MAX_COUNT || material.len() > MAX_NAME || vertices.len() > MAX_BUFFERS {
        return None;
    }
    Some(Call {
        low: point(bounds, "m_vMinBounds")?,
        high: point(bounds, "m_vMaxBounds")?,
        material: material.to_string(),
        tint,
        lit: boolean(node, "m_bHasBakedLightingFromLightMap"),
        mesh,
        indices: bind(indices)?.0,
        range: first..first.checked_add(count)?,
        base: num(node, "m_nBaseVertex") as i64,
        vertices: vertices.iter().map(bind).collect::<Option<_>>()?,
    })
}

/// A draw call that is never drawn, so that the ones after it keep their numbers.
fn nothing(mesh: usize) -> Call {
    Call {
        low: [0.0; 3],
        high: [0.0; 3],
        material: String::new(),
        tint: [1.0; 4],
        lit: false,
        mesh,
        indices: 0,
        range: 0..0,
        base: 0,
        vertices: Vec::new(),
    }
}

impl Model {
    /// `path` ends in `.vmdl`. Only the most detailed meshes of the default body.
    pub fn open(files: &GameFiles, path: &str, budget: &Budget) -> Option<Self> {
        let file = compiled(path);
        let contents = Contents::read(&files.read_part(&file, 0, HEAD_BYTES)?)?;
        let read = |range: Range<usize>| {
            budget.bytes(range.len())?;
            let raw = files.read_part(&file, range.start, range.len())?;
            budget.values(&raw)
        };
        let data = read(contents.find(b"DATA")?)?;
        let control = read(contents.find(b"CTRL")?)?;
        let masks = |key: &str| -> Vec<u64> {
            let all = list(&data, key).iter();
            all.map(|v| v.as_f64().unwrap_or(0.0) as u64).collect()
        };
        let (groups, levels) = (masks("m_refMeshGroupMasks"), masks("m_refLODGroupMasks"));
        let default = data
            .get("m_nDefaultMeshGroupMask")
            .and_then(Kv3Node::as_f64);
        let default = default.map_or(u64::MAX, |v| v as u64);
        let (mut meshes, mut calls) = (Vec::new(), Vec::new());
        let embedded = list(&control, "embedded_meshes");
        if embedded.len() > MAX_MESHES {
            return None;
        }
        for node in embedded {
            // The older layout has other names.
            let number = |key: &str, old: &str| {
                let found = node.get(key).or_else(|| node.get(old));
                found.and_then(Kv3Node::as_f64).unwrap_or(0.0) as usize
            };
            let index = number("m_nMeshIndex", "mesh_index");
            let of = |masks: &[u64], or: u64| masks.get(index).copied().unwrap_or(or);
            if of(&groups, u64::MAX) & default == 0 || of(&levels, 1) & 1 == 0 {
                continue;
            }
            let block = contents.blocks.get(number("m_nDataBlock", "data_block"))?;
            let mesh = read(block.1.clone())?;
            for object in list(&mesh, "m_sceneObjects") {
                let bounds = list(object, "m_drawBounds");
                let all = list(object, "m_drawCalls");
                if calls.len() + all.len() > MAX_CALLS {
                    return None;
                }
                budget.take(&budget.calls, all.len())?;
                for (i, node) in all.iter().enumerate() {
                    calls.push(call(node, bounds.get(i).unwrap_or(object), meshes.len())?);
                }
            }
            let buffers = |key: &str| {
                let empty = || Buffer {
                    range: 0..0,
                    count: 0,
                    stride: 0,
                    packed: false,
                    fields: Vec::new(),
                };
                let all = list(node, key);
                let read = |b| buffer(b, &contents).unwrap_or_else(empty);
                (all.len() <= MAX_CALLS).then(|| all.iter().map(read).collect())
            };
            if let Some(at) = node.get("vbib_block").and_then(Kv3Node::as_f64) {
                let range = contents.blocks.get(at as usize)?.1.clone();
                budget.bytes(range.len())?;
                let raw = files.read_part(&file, range.start, range.len())?;
                let [vertices, indices] = old_buffers(&raw, range.start)?;
                meshes.push(Mesh { vertices, indices });
                continue;
            }
            meshes.push(Mesh {
                vertices: buffers("m_vertexBuffers")?,
                indices: buffers("m_indexBuffers")?,
            });
        }
        Some(Self {
            file,
            meshes,
            calls,
        })
    }

    fn bytes(
        &self,
        files: &GameFiles,
        buffer: &Buffer,
        budget: &Budget,
        used: &Cell<usize>,
    ) -> Option<Vec<u8>> {
        let range = &buffer.range;
        // An unpacked index takes at least four bytes.
        let full = buffer.count * buffer.stride.max(4);
        let both = full.checked_add(range.len())?;
        budget.bytes(both)?;
        used.set(used.get() + both);
        files.read_part(&self.file, range.start, range.len())
    }

    /// Unpacks only where the corners of these draw calls are. Damaged ones are
    /// missing from the result.
    pub fn shapes(
        &self,
        files: &GameFiles,
        wanted: &[usize],
        budget: &Budget,
    ) -> HashMap<usize, Part> {
        let wanted: Vec<(usize, Option<&[bool]>)> = wanted.iter().map(|&i| (i, None)).collect();
        self.unpack(files, &wanted, budget)
    }

    /// Unpacks some corners of draw calls: those marked, counted as in `shapes`.
    /// The result has no triangles.
    pub fn corners(
        &self,
        files: &GameFiles,
        wanted: &BTreeMap<usize, Vec<bool>>,
        budget: &Budget,
    ) -> HashMap<usize, Part> {
        let wanted: Vec<_> = wanted.iter().map(|(&i, c)| (i, Some(&c[..]))).collect();
        self.unpack(files, &wanted, budget)
    }

    fn unpack(
        &self,
        files: &GameFiles,
        wanted: &[(usize, Option<&[bool]>)],
        budget: &Budget,
    ) -> HashMap<usize, Part> {
        let mut out = HashMap::new();
        for (m, mesh) in self.meshes.iter().enumerate() {
            let mine = || {
                let all = wanted.iter();
                let all = all.filter_map(|&(i, some)| Some((i, some, self.calls.get(i)?)));
                all.filter(|(_, _, call)| call.mesh == m)
            };
            let used: HashSet<usize> = mine()
                .flat_map(|(_, _, c)| c.vertices.iter().map(|v| v.0))
                .collect();
            let indexed: HashSet<usize> = mine().map(|(_, _, c)| c.indices).collect();
            let all = mine().any(|(_, some, _)| some.is_some());
            let taken = Cell::new(0);
            let vertices: Vec<Vec<u8>> = mesh
                .vertices
                .iter()
                .enumerate()
                .map(|(i, buffer)| {
                    let mut fields = buffer.fields.iter();
                    if !fields.any(|f| all || f.what == Use::Point) || !used.contains(&i) {
                        return Vec::new();
                    }
                    let raw = self
                        .bytes(files, buffer, budget, &taken)
                        .unwrap_or_default();
                    if buffer.packed {
                        meshopt::decode_vertex_buffer(buffer.count, buffer.stride, &raw)
                            .unwrap_or_default()
                    } else {
                        raw
                    }
                })
                .collect();
            let indices: Vec<Vec<u32>> = mesh
                .indices
                .iter()
                .enumerate()
                .map(|(i, buffer)| {
                    if !indexed.contains(&i) {
                        return Vec::new();
                    }
                    let raw = self
                        .bytes(files, buffer, budget, &taken)
                        .unwrap_or_default();
                    if buffer.packed {
                        meshopt::decode_index_buffer(buffer.count, &raw).unwrap_or_default()
                    } else if buffer.stride == 2 {
                        let all = raw.as_chunks::<2>().0.iter();
                        all.map(|&c| u16::from_le_bytes(c).into()).collect()
                    } else {
                        let all = raw.as_chunks::<4>().0.iter();
                        all.map(|&c| u32::from_le_bytes(c)).collect()
                    }
                })
                .collect();
            for (i, some, call) in mine() {
                if let Some(part) = read_call(call, mesh, &vertices, &indices, some, budget) {
                    out.insert(i, part);
                }
            }
            drop((vertices, indices));
            budget.back(taken.get());
        }
        out
    }
}

/// The bytes that say where a corner is.
const POINT: usize = 12;

fn read_call(
    call: &Call,
    mesh: &Mesh,
    vertices: &[Vec<u8>],
    indices: &[Vec<u32>],
    some: Option<&[bool]>,
    budget: &Budget,
) -> Option<Part> {
    let used = indices.get(call.indices)?.get(call.range.clone())?;
    budget.bytes(used.len().saturating_mul(4))?;
    let mut order: Vec<usize> = Vec::new();
    let mut known: HashMap<u32, u32> = HashMap::new();
    let mut part = Part::default();
    for &i in used {
        let next = order.len() as u32;
        let slot = *known.entry(i).or_insert(next);
        if slot == next {
            order.push(usize::try_from(i64::from(i).checked_add(call.base)?).ok()?);
        }
        part.triangles.push(slot);
    }
    if let Some(some) = some {
        let mut some = some.iter();
        order.retain(|_| some.next() == Some(&true));
        part.triangles.clear();
    }
    // Everything a corner may have, or only where it is.
    let each = if some.is_some() { 100 } else { POINT };
    budget.bytes(order.len().saturating_mul(each))?;
    let mut read: Vec<Use> = Vec::new();
    for &(b, skip) in call.vertices.iter().rev() {
        let (buffer, bytes) = (mesh.vertices.get(b)?, vertices.get(b)?);
        for field in buffer.fields.iter().rev() {
            // The last one counts.
            if read.contains(&field.what) || some.is_none() && field.what != Use::Point {
                continue;
            }
            read.push(field.what);
            let at = |v: usize| {
                let row = v.checked_mul(buffer.stride)?;
                skip.checked_add(row)?.checked_add(field.offset)
            };
            let four = |v: &usize| {
                decode_attribute(bytes, at(*v)?, field.format)
                    .map(|p| p.map(|n| if n.is_finite() { n } else { 0.0 }))
            };
            let two = |v: &usize| four(v).map(|p| [p[0], p[1]]);
            match field.what {
                Use::Point => {
                    let all = order.iter().map(|v| four(v).map(|p| [p[0], p[1], p[2]]));
                    part.points = all.collect::<Option<_>>()?;
                }
                Use::Normal => {
                    let all = order.iter();
                    let all = all.map(|&v| {
                        let n = decode_normal(bytes, at(v)?, field.format)?;
                        let fine = n.iter().all(|v| v.is_finite());
                        Some(if fine { n } else { [0.0, 0.0, 1.0] })
                    });
                    part.normals = all.collect::<Option<_>>()?;
                }
                Use::Uv => part.uvs = order.iter().map(two).collect::<Option<_>>()?,
                Use::SecondUv => part.second = order.iter().map(two).collect::<Option<_>>()?,
                Use::LightUv => part.light = order.iter().map(two).collect::<Option<_>>()?,
                Use::Paint => part.paint = order.iter().map(four).collect::<Option<_>>()?,
                Use::Blend => part.blend = order.iter().map(four).collect::<Option<_>>()?,
            }
        }
    }
    let count = order.len();
    if part.points.len() != count || !part.triangles.len().is_multiple_of(3) {
        return None;
    }
    if some.is_some() {
        part.normals.resize(count, [0.0, 0.0, 1.0]);
        part.uvs.resize(count, [0.0; 2]);
    }
    Some(part)
}
