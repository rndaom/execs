//! Reads the meshes of a compiled Source 2 model (`.vmdl_c`).

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::HashMap;

use super::kv::{arr, boolean, num, text};
use super::meshopt;
use crate::deadlock::kv3::{decode_kv3, zstd_decompress, Kv3Node, Kv3Value, Source2Resource};

/// More than the buffers of any real model need, so a damaged one cannot ask for
/// all memory.
const MAX_BUFFER_BYTES: usize = 256 * 1024 * 1024;
/// Vertices and indices of a model's draw calls together. Several draw calls may
/// name the same ones.
const MAX_CORNERS: usize = 6_000_000;
const MAX_STRIDE: usize = 256;
/// Meshes that are drawn, and the bytes that describe them.
const MAX_MESHES: usize = 256;
const MAX_MESH_DATA_BYTES: usize = 8 * 1024 * 1024;
const MAX_FIELDS: usize = 32;
const MAX_BINDINGS: usize = 16;

/// One draw call: vertices in model space (Source 2 units, Z up) and a triangle list.
#[derive(Debug, Clone, Default)]
pub struct Primitive {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    /// With the side of the third axis in the last number. Empty when the mesh has none.
    pub tangents: Vec<[f32; 4]>,
    pub uvs: Vec<[f32; 2]>,
    /// The second to fourth texture coordinates, each empty when the mesh has none.
    pub more_uvs: [Vec<[f32; 2]>; 3],
    /// Linear RGBA vertex colors, when the draw call has them.
    pub colors: Option<Vec<[f32; 4]>>,
    /// The four bones that move each vertex most, as numbers of the mesh's own bone
    /// list, and how much each does. Empty when the mesh does not bend.
    pub joints: Vec<[u16; 4]>,
    pub weights: Vec<[f32; 4]>,
    pub indices: Vec<u32>,
    /// Material path without the `_c` suffix.
    pub material: String,
    pub tint: [f32; 4],
}

#[derive(Debug, Clone)]
pub struct Mesh {
    pub name: String,
    /// The mesh's place in the model's lists.
    pub index: usize,
    /// Draw calls of all scene objects, in file order.
    pub primitives: Vec<Primitive>,
}

struct Field {
    semantic: String,
    index: u32,
    format: u32,
    offset: usize,
}

struct VertexBuffer {
    data: Vec<u8>,
    stride: usize,
    count: usize,
    fields: Vec<Field>,
}

/// The vertex and index buffers the draw calls of one mesh share.
pub struct Buffers {
    vertices: Vec<VertexBuffer>,
    indices: Vec<(Vec<u32>, usize)>,
    /// Vertices follow up to eight bones, packed in fields made for four.
    eight_bones: bool,
    /// How many vertices and indices draw calls may still take.
    corners: Cell<usize>,
}

fn mask(node: &Kv3Node) -> u64 {
    match node.value {
        Kv3Value::UInt64(v) => v,
        Kv3Value::Int64(v) => v as u64,
        _ => node.as_f64().unwrap_or(0.0) as u64,
    }
}

/// Meshes of the model's default body: the meshes in the default mesh group and the
/// most detailed LOD. Each mesh keeps its draw call order so world aggregates can
/// address draw calls by index.
pub fn read_model(raw: &[u8]) -> Result<Vec<Mesh>, String> {
    let res = Source2Resource::parse(raw).map_err(|e| format!("model: {e:?}"))?;
    let data = res
        .block(b"DATA")
        .ok_or("model has no DATA block")
        .and_then(|b| decode_kv3(b).map_err(|_| "model DATA is not readable"))?
        .root;
    read_meshes(&res, &data)
}

/// `read_model` for a model whose DATA block is already decoded.
pub fn read_meshes(res: &Source2Resource, data: &Kv3Node) -> Result<Vec<Mesh>, String> {
    let ctrl = match res.block(b"CTRL") {
        Some(b) => {
            decode_kv3(b)
                .map_err(|_| "model CTRL is not readable")?
                .root
        }
        None => return Ok(Vec::new()),
    };
    let masks = |key: &str| -> Vec<u64> {
        let list = data.get(key).map(arr).unwrap_or_default();
        list.iter().map(mask).collect()
    };
    let group_masks = masks("m_refMeshGroupMasks");
    let lod_masks = masks("m_refLODGroupMasks");
    let default_groups = data.get("m_nDefaultMeshGroupMask").map_or(u64::MAX, mask);

    let mut meshes = Vec::new();
    let (mut bytes, mut corners) = (MAX_BUFFER_BYTES, MAX_CORNERS);
    let mut described = 0;
    for embedded in ctrl.get("embedded_meshes").map(arr).unwrap_or_default() {
        let index = num(embedded, "m_nMeshIndex") as usize;
        let group = group_masks.get(index).copied().unwrap_or(u64::MAX);
        let lod = lod_masks.get(index).copied().unwrap_or(1);
        if group & default_groups == 0 || lod & 1 == 0 {
            continue;
        }
        let name = text(embedded, "m_Name").to_string();
        // Several may name the same block.
        described += block_bytes(res, num(embedded, "m_nDataBlock"))?.len();
        if meshes.len() >= MAX_MESHES || described > MAX_MESH_DATA_BYTES {
            return Err("the model has too many meshes".into());
        }
        let primitives = read_embedded(res, embedded, &mut bytes, &mut corners)
            .map_err(|e| format!("{name}: {e}"))?;
        meshes.push(Mesh {
            name,
            index,
            primitives,
        });
    }
    Ok(meshes)
}

fn block_bytes(res: &Source2Resource, index: f64) -> Result<&[u8], String> {
    res.blocks
        .get(index as usize)
        .map(|b| b.data.as_slice())
        .ok_or_else(|| format!("missing block {index}"))
}

fn read_embedded(
    res: &Source2Resource,
    embedded: &Kv3Node,
    bytes: &mut usize,
    corners: &mut usize,
) -> Result<Vec<Primitive>, String> {
    let mut buffers = buffers(res, embedded, bytes)?;
    buffers.corners.set(*corners);
    let mdat = block_bytes(res, num(embedded, "m_nDataBlock"))?;
    let mdat = decode_kv3(mdat)
        .map_err(|_| "mesh data is not readable")?
        .root;
    buffers.eight_bones = mdat
        .get("m_skeleton")
        .is_some_and(|s| num(s, "m_nBoneWeightCount") > 4.0);
    let mut out = Vec::new();
    for object in mdat.get("m_sceneObjects").map(arr).unwrap_or_default() {
        for call in object.get("m_drawCalls").map(arr).unwrap_or_default() {
            out.push(read_draw_call(call, &buffers)?);
        }
    }
    *corners = buffers.corners.get();
    Ok(out)
}

/// The bytes of a vertex or index buffer, still packed when the mesh packer made them.
/// `len` is the size of one that it did not.
fn stored<'a>(
    res: &'a Source2Resource,
    buffer: &Kv3Node,
    len: usize,
    left: &mut usize,
) -> Result<Cow<'a, [u8]>, String> {
    let raw = block_bytes(res, num(buffer, "m_nBlockIndex"))?;
    if !boolean(buffer, "m_bCompressedZSTD") {
        return Ok(raw.into());
    }
    let len = if boolean(buffer, "m_bMeshoptCompressed") {
        zstd_len(raw).ok_or("buffer has no size")?
    } else {
        len
    };
    *left = left.checked_sub(len).ok_or("buffer is too large")?;
    let whole = zstd_decompress(raw, len).map_err(|_| "buffer is damaged")?;
    Ok(whole.into())
}

/// The unpacked size a Zstandard frame states in its header.
fn zstd_len(raw: &[u8]) -> Option<usize> {
    if raw.get(..4)? != [0x28, 0xb5, 0x2f, 0xfd] {
        return None;
    }
    let flags = *raw.get(4)?;
    let single = flags & 0x20 != 0;
    let at = 5 + usize::from(!single) + [0, 1, 2, 4][usize::from(flags & 3)];
    let field = |n: usize| -> Option<u64> {
        let bytes = raw.get(at..at + n)?;
        Some(bytes.iter().rev().fold(0, |v, &b| (v << 8) | u64::from(b)))
    };
    let len = match flags >> 6 {
        0 if single => field(1)?,
        0 => return None,
        1 => field(2)? + 256,
        2 => field(4)?,
        _ => field(8)?,
    };
    usize::try_from(len).ok()
}

/// Takes the size of `count` rows out of what may still be unpacked.
fn take(left: &mut usize, count: usize, size: usize) -> Option<usize> {
    let len = count.checked_mul(size)?;
    *left = left.checked_sub(len)?;
    Some(len)
}

/// Without this a mesh would be drawn wrong, not just plainer.
fn essential(field: &Field) -> bool {
    match field.semantic.as_str() {
        "POSITION" | "NORMAL" | "TEXCOORD" => field.index == 0,
        name => name.starts_with("BLEND"),
    }
}

fn vertex_bytes(
    res: &Source2Resource,
    buffer: &Kv3Node,
    [count, stride, len]: [usize; 3],
    left: &mut usize,
) -> Result<Vec<u8>, String> {
    let raw = stored(res, buffer, len, left)?;
    if boolean(buffer, "m_bMeshoptCompressed") {
        return meshopt::decode_vertex_buffer(count, stride, &raw);
    }
    let whole = raw.get(..len).ok_or("vertex buffer is truncated")?;
    Ok(whole.to_vec())
}

/// Reads the vertex and index buffers of one of a model's `embedded_meshes`.
/// `left` is how many bytes may still be unpacked.
fn buffers(res: &Source2Resource, embedded: &Kv3Node, left: &mut usize) -> Result<Buffers, String> {
    let mut vertices = Vec::new();
    for vb in embedded.get("m_vertexBuffers").map(arr).unwrap_or_default() {
        let fields: Vec<Field> = vb
            .get("m_inputLayoutFields")
            .map(arr)
            .unwrap_or_default()
            .iter()
            .take(MAX_FIELDS)
            .map(|f| Field {
                semantic: text(f, "m_pSemanticName").to_ascii_uppercase(),
                index: num(f, "m_nSemanticIndex") as u32,
                format: num(f, "m_Format") as u32,
                offset: num(f, "m_nOffset") as usize,
            })
            .collect();
        let count = num(vb, "m_nElementCount") as usize;
        let stride = num(vb, "m_nElementSizeInBytes") as usize;
        if stride == 0 || stride > MAX_STRIDE {
            return Err("vertex buffer has an impossible size".into());
        }
        let len = take(left, count, stride).ok_or("vertex buffer is too large")?;
        let data = vertex_bytes(res, vb, [count, stride, len], left);
        let (data, fields) = match data {
            // What only makes a mesh plainer may be missing, but keeps its place.
            Err(_) if !fields.iter().any(essential) => (Vec::new(), Vec::new()),
            data => (data?, fields),
        };
        vertices.push(VertexBuffer {
            data,
            stride,
            count,
            fields,
        });
    }
    let mut indices = Vec::new();
    for ib in embedded.get("m_indexBuffers").map(arr).unwrap_or_default() {
        let count = num(ib, "m_nElementCount") as usize;
        let size = num(ib, "m_nElementSizeInBytes") as usize;
        take(left, count, 4).ok_or("index buffer is too large")?;
        let raw = stored(res, ib, count.saturating_mul(size.min(4)), left)?;
        let list = if boolean(ib, "m_bMeshoptCompressed") {
            meshopt::decode_index_buffer(count, &raw)?
        } else if size == 2 {
            let all = raw.as_chunks::<2>().0.iter().take(count);
            all.map(|c| u32::from(u16::from_le_bytes(*c))).collect()
        } else {
            let all = raw.as_chunks::<4>().0.iter().take(count);
            all.map(|c| u32::from_le_bytes(*c)).collect()
        };
        indices.push((list, size));
    }
    Ok(Buffers {
        vertices,
        indices,
        eight_bones: false,
        corners: Cell::new(MAX_CORNERS),
    })
}

/// The new numbers of vertices by their old ones, `u32::MAX` for those without.
enum Slots {
    List(Vec<u32>),
    /// For a few vertices far apart.
    Sparse(HashMap<usize, u32>),
}

impl Slots {
    fn new(span: usize, used: usize) -> Self {
        if span / 8 > used {
            Self::Sparse(HashMap::new())
        } else {
            Self::List(vec![u32::MAX; span])
        }
    }

    fn of(&mut self, at: usize) -> &mut u32 {
        match self {
            Self::List(all) => &mut all[at],
            Self::Sparse(some) => some.entry(at).or_insert(u32::MAX),
        }
    }
}

/// One attribute of the vertices in `order`.
fn column<T>(
    order: &[usize],
    format: u32,
    read: impl Fn(usize) -> Option<T>,
) -> Result<Vec<T>, String> {
    let all = order.iter().map(|&v| read(v)).collect::<Option<Vec<T>>>();
    all.ok_or_else(|| format!("unsupported vertex format {format}"))
}

/// Reads one entry of a mesh's `m_drawCalls`.
pub fn read_draw_call(call: &Kv3Node, buffers: &Buffers) -> Result<Primitive, String> {
    let mut prim = Primitive {
        material: text(call, "m_material").trim_end_matches("_c").to_string(),
        tint: [1.0; 4],
        ..Primitive::default()
    };
    if let Some(t) = call.get("m_vTintColor") {
        for (i, v) in arr(t).iter().take(3).enumerate() {
            prim.tint[i] = v.as_f64().unwrap_or(1.0) as f32;
        }
    }
    if let Some(a) = call.get("m_flAlpha").and_then(Kv3Node::as_f64) {
        prim.tint[3] = a as f32;
    }
    if text(call, "m_nPrimitiveType") != "RENDER_PRIM_TRIANGLES" {
        return Ok(prim);
    }
    let base = num(call, "m_nBaseVertex") as i64;
    let start = num(call, "m_nStartIndex") as usize;
    let count = num(call, "m_nIndexCount") as usize;
    let ib = call
        .get("m_indexBuffer")
        .ok_or("draw call has no index buffer")?;
    let (indices, size) = buffers
        .indices
        .get(num(ib, "m_hBuffer") as usize)
        .ok_or("draw call names a missing index buffer")?;
    let first = start.saturating_add(num(ib, "m_nBindOffsetBytes") as usize / (*size).max(1));
    let used = indices
        .get(first..first.saturating_add(count))
        .ok_or("draw call indices are out of range")?;
    if used.is_empty() {
        return Ok(prim);
    }

    let left = buffers.corners.get().checked_sub(used.len());
    // Keep only the vertices this draw call uses.
    let most = buffers.vertices.iter().map(|b| b.count).max().unwrap_or(0);
    let low = used.iter().copied().min().unwrap_or(0);
    let high = used.iter().copied().max().unwrap_or(0);
    let lowest = usize::try_from(i64::from(low).saturating_add(base)).unwrap_or(usize::MAX);
    let span = (high - low) as usize;
    if lowest.saturating_add(span) >= most {
        return Err("vertex index is out of range".into());
    }
    let mut slots = Slots::new(span + 1, used.len());
    let mut order: Vec<usize> = Vec::new();
    prim.indices.reserve(used.len());
    for &i in used {
        let local = (i - low) as usize;
        let slot = slots.of(local);
        if *slot == u32::MAX {
            *slot = order.len() as u32;
            order.push(lowest + local);
        }
        prim.indices.push(*slot);
    }
    let left = left.and_then(|left| left.checked_sub(order.len()));
    buffers
        .corners
        .set(left.ok_or("the model has too much shape")?);

    let eight = buffers.eight_bones;
    let (mut have_uv, mut own_tangents) = (false, false);
    let mut joints: Vec<[u16; 8]> = Vec::new();
    let mut weights: Vec<[f32; 8]> = Vec::new();
    let bindings = call.get("m_vertexBuffers").map(arr).unwrap_or_default();
    for binding in bindings.iter().take(MAX_BINDINGS) {
        let vb = buffers
            .vertices
            .get(num(binding, "m_hBuffer") as usize)
            .ok_or("draw call names a missing vertex buffer")?;
        if order.iter().any(|&v| v >= vb.count) {
            return Err("vertex index is out of range".into());
        }
        let bind = num(binding, "m_nBindOffsetBytes") as usize;
        for field in &vb.fields {
            let format = field.format;
            let from = bind.saturating_add(field.offset);
            // Whatever lies past the end is refused when it is read.
            let at = |v: usize| from.saturating_add(v * vb.stride);
            let read = |v: usize| decode_attribute(&vb.data, at(v), format);
            let uv = |v: usize| read(v).map(|t| [t[0], t[1]]);
            match (field.semantic.as_str(), field.index) {
                ("POSITION", 0) if prim.positions.is_empty() => {
                    let read = |v: usize| read(v).map(|p| [p[0], p[1], p[2]]);
                    prim.positions = column(&order, format, read)?;
                }
                ("NORMAL", 0) if prim.normals.is_empty() => {
                    let read = |v: usize| decode_frame(&vb.data, at(v), format);
                    let both = column(&order, format, read)?;
                    prim.normals = both.iter().map(|(normal, _)| *normal).collect();
                    if prim.tangents.is_empty() {
                        prim.tangents = both.iter().filter_map(|(_, t)| *t).collect();
                    }
                }
                ("TANGENT", 0) if format == 2 && !own_tangents => {
                    own_tangents = true;
                    prim.tangents = column(&order, format, read)?;
                }
                ("TEXCOORD", 0) if !have_uv => {
                    have_uv = true;
                    prim.uvs = column(&order, format, uv)?;
                }
                ("TEXCOORD", n @ 1..=3) if prim.more_uvs[n as usize - 1].is_empty() => {
                    // Nothing is lost when one of these is of an unknown kind.
                    prim.more_uvs[n as usize - 1] = column(&order, format, uv).unwrap_or_default();
                }
                ("COLOR", 0) if prim.colors.is_none() => {
                    prim.colors = Some(column(&order, format, read)?);
                }
                ("BLENDINDICES", 0) if joints.is_empty() => {
                    let read = |v: usize| decode_joints(&vb.data, at(v), format, eight);
                    joints = column(&order, format, read)?;
                }
                ("BLENDWEIGHT" | "BLENDWEIGHTS", 0) if weights.is_empty() => {
                    let read = |v: usize| decode_weights(&vb.data, at(v), format, eight);
                    weights = column(&order, format, read)?;
                }
                _ => {}
            }
        }
    }
    if prim.positions.len() != order.len() {
        return Err("draw call has no positions".into());
    }
    for (v, joints) in joints.iter().enumerate() {
        // Without weights a vertex follows its first bone alone.
        let weights = weights.get(v).copied().unwrap_or_default();
        let (joints, weights) = heaviest(joints, &weights);
        prim.joints.push(joints);
        prim.weights.push(weights);
    }
    Ok(prim)
}

/// The four bones with the most weight, whose weights then add up to one.
fn heaviest(joints: &[u16; 8], weights: &[f32; 8]) -> ([u16; 4], [f32; 4]) {
    let mut most = [(0u16, 0f32); 4];
    for (&joint, &weight) in joints.iter().zip(weights) {
        let least = (0..4).fold(0, |a, b| if most[b].1 < most[a].1 { b } else { a });
        if weight > most[least].1 {
            most[least] = (joint, weight);
        }
    }
    let sum: f32 = most.iter().map(|m| m.1).sum();
    if sum > 0.0 && sum.is_finite() {
        (most.map(|m| m.0), most.map(|m| m.1 / sum))
    } else {
        ([joints[0], 0, 0, 0], [1.0, 0.0, 0.0, 0.0])
    }
}

fn decode_joints(data: &[u8], at: usize, format: u32, eight: bool) -> Option<[u16; 8]> {
    let mut out = [0; 8];
    let bytes = |n: usize| data.get(at..at.checked_add(n)?);
    let short = |b: &[u8; 2]| u16::from_le_bytes(*b);
    match (format, eight) {
        (28 | 30, _) => {
            let from = bytes(4)?.iter();
            out.iter_mut().zip(from).for_each(|(o, &b)| *o = b.into());
        }
        (12 | 14, true) => {
            let from = bytes(8)?.iter();
            out.iter_mut().zip(from).for_each(|(o, &b)| *o = b.into());
        }
        (12 | 14, false) => {
            let from = bytes(8)?.as_chunks::<2>().0.iter();
            out.iter_mut().zip(from).for_each(|(o, b)| *o = short(b));
        }
        (3 | 4, true) => {
            let from = bytes(16)?.as_chunks::<2>().0.iter();
            out.iter_mut().zip(from).for_each(|(o, b)| *o = short(b));
        }
        (3 | 4, false) => {
            let from = bytes(16)?.as_chunks::<2>().0.iter().step_by(2);
            out.iter_mut().zip(from).for_each(|(o, b)| *o = short(b));
        }
        _ => return None,
    }
    Some(out)
}

fn decode_weights(data: &[u8], at: usize, format: u32, eight: bool) -> Option<[f32; 8]> {
    let mut out = [0.0; 8];
    if eight && format == 11 {
        let bytes = data.get(at..at.checked_add(8)?)?;
        for (o, b) in out.iter_mut().zip(bytes) {
            *o = f32::from(*b) / 255.0;
        }
    } else {
        out[..4].copy_from_slice(&decode_attribute(data, at, format)?);
    }
    Some(out)
}

fn f16(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
    let exp = i32::from((bits >> 10) & 0x1f);
    let frac = f32::from(bits & 0x3ff);
    sign * match exp {
        0 => frac * 2f32.powi(-24),
        31 => f32::INFINITY,
        _ => (1.0 + frac / 1024.0) * 2f32.powi(exp - 15),
    }
}

/// Reads one attribute as up to four floats. `None` for formats this reader skips.
pub fn decode_attribute(data: &[u8], at: usize, format: u32) -> Option<[f32; 4]> {
    let bytes = |n: usize| data.get(at..at.checked_add(n)?);
    let f32s = |n: usize| -> Option<[f32; 4]> {
        let b = bytes(n * 4)?;
        let mut out = [0.0, 0.0, 0.0, 1.0];
        for (i, c) in b.as_chunks::<4>().0.iter().enumerate() {
            out[i] = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        }
        Some(out)
    };
    let u16s = |n: usize, f: &dyn Fn(u16) -> f32| -> Option<[f32; 4]> {
        let b = bytes(n * 2)?;
        let mut out = [0.0, 0.0, 0.0, 1.0];
        for (i, c) in b.as_chunks::<2>().0.iter().enumerate() {
            out[i] = f(u16::from_le_bytes([c[0], c[1]]));
        }
        Some(out)
    };
    let u8s = |f: &dyn Fn(u8) -> f32| -> Option<[f32; 4]> {
        let b = bytes(4)?;
        Some([f(b[0]), f(b[1]), f(b[2]), f(b[3])])
    };
    match format {
        2 => f32s(4),
        6 => f32s(3),
        16 => f32s(2),
        41 => f32s(1),
        10 => u16s(4, &f16),
        34 => u16s(2, &f16),
        11 => u16s(4, &|v| f32::from(v) / 65535.0),
        35 => u16s(2, &|v| f32::from(v) / 65535.0),
        13 => u16s(4, &|v| (f32::from(v as i16) / 32767.0).max(-1.0)),
        37 => u16s(2, &|v| (f32::from(v as i16) / 32767.0).max(-1.0)),
        28 => u8s(&|v| f32::from(v) / 255.0),
        31 => u8s(&|v| (f32::from(v as i8) / 127.0).max(-1.0)),
        87 => u8s(&|v| f32::from(v) / 255.0).map(|c| [c[2], c[1], c[0], c[3]]),
        _ => None,
    }
}

fn normalize(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 0.0 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [0.0, 0.0, 1.0]
    }
}

pub fn decode_normal(data: &[u8], at: usize, format: u32) -> Option<[f32; 3]> {
    decode_frame(data, at, format).map(|(normal, _)| normal)
}

/// The normal, and the tangent when both are packed together.
fn decode_frame(data: &[u8], at: usize, format: u32) -> Option<([f32; 3], Option<[f32; 4]>)> {
    match format {
        // The side in the lowest bit, 11 bits of angle around the normal, then an
        // octahedral normal.
        42 => {
            let b = data.get(at..at.checked_add(4)?)?;
            let p = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            let mut x = ((p >> 12) & 0x3ff) as f32 / 1023.0 * 2.0 - 1.0;
            let mut y = ((p >> 22) & 0x3ff) as f32 / 1023.0 * 2.0 - 1.0;
            let z = 1.0 - x.abs() - y.abs();
            let n = (-z).clamp(0.0, 1.0);
            x += if x >= 0.0 { -n } else { n };
            y += if y >= 0.0 { -n } else { n };
            let n = normalize([x, y, z]);
            let side = if n[2] >= 0.0 { 1.0 } else { -1.0 };
            let k = side / (side + n[2]);
            let along = [1.0 - n[0] * n[0] * k, -n[0] * n[1] * k, -side * n[0]];
            let across = [
                n[1] * along[2] - n[2] * along[1],
                n[2] * along[0] - n[0] * along[2],
                n[0] * along[1] - n[1] * along[0],
            ];
            let angle = ((p >> 1) & 0x7ff) as f32 / 2047.0 * std::f32::consts::TAU;
            let (sin, cos) = angle.sin_cos();
            let t: [f32; 3] = std::array::from_fn(|i| along[i] * cos + across[i] * sin);
            let hand = if p & 1 == 0 { -1.0 } else { 1.0 };
            Some((n, Some([t[0], t[1], t[2], hand])))
        }
        // Older: two octahedral bytes for the normal, two for the tangent.
        28 => {
            let b = data.get(at..at.checked_add(4)?)?;
            let n = octahedral_bytes(b[0], b[1]);
            let t = octahedral_bytes(b[2], b[3]);
            let hand = if b[3] < 128 { -1.0 } else { 1.0 };
            Some((n, Some([t[0], t[1], t[2], hand])))
        }
        _ => decode_attribute(data, at, format).map(|v| (normalize([v[0], v[1], v[2]]), None)),
    }
}

fn octahedral_bytes(a: u8, b: u8) -> [f32; 3] {
    let sign = |bit: f32| 1.0 - 2.0 * bit;
    let mut x = f32::from(a) - 128.0;
    let mut y = f32::from(b) - 128.0;
    let z_bit = if x < 0.0 { 1.0 } else { 0.0 };
    let t_bit = if y < 0.0 { 1.0 } else { 0.0 };
    x = x * sign(z_bit) - z_bit - 64.0;
    y = y * sign(t_bit) - t_bit - 64.0;
    let x_bit = if x < 0.0 { 1.0 } else { 0.0 };
    let y_bit = if y < 0.0 { 1.0 } else { 0.0 };
    let nx = (x * sign(x_bit) - x_bit) / 63.0;
    let ny = (y * sign(y_bit) - y_bit) / 63.0;
    let nz = 1.0 - nx - ny;
    let n = normalize([nx, ny, nz]);
    [n[0] * sign(x_bit), n[1] * sign(y_bit), n[2] * sign(z_bit)]
}
