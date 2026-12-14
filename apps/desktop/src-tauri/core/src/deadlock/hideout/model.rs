//! Reads the meshes of a compiled Source 2 model (`.vmdl_c`).

use super::kv::{arr, boolean, num, text};
use super::meshopt;
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};

/// One draw call: vertices in model space (Source 2 units, Z up) and a triangle list.
#[derive(Debug, Clone, Default)]
pub struct Primitive {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    /// Linear RGBA vertex colors, when the draw call has them.
    pub colors: Option<Vec<[f32; 4]>>,
    pub indices: Vec<u32>,
    /// Material path without the `_c` suffix.
    pub material: String,
    pub tint: [f32; 4],
}

#[derive(Debug, Clone)]
pub struct Mesh {
    pub name: String,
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
    let ctrl = match res.block(b"CTRL") {
        Some(b) => {
            decode_kv3(b)
                .map_err(|_| "model CTRL is not readable")?
                .root
        }
        None => return Ok(Vec::new()),
    };
    let group_masks: Vec<u64> = data
        .get("m_refMeshGroupMasks")
        .map(|n| {
            arr(n)
                .iter()
                .filter_map(|v| v.as_f64())
                .map(|v| v as u64)
                .collect()
        })
        .unwrap_or_default();
    let lod_masks: Vec<u64> = data
        .get("m_refLODGroupMasks")
        .map(|n| {
            arr(n)
                .iter()
                .filter_map(|v| v.as_f64())
                .map(|v| v as u64)
                .collect()
        })
        .unwrap_or_default();
    let default_groups = data
        .get("m_nDefaultMeshGroupMask")
        .and_then(Kv3Node::as_f64)
        .map(|v| v as u64)
        .unwrap_or(u64::MAX);

    let mut meshes = Vec::new();
    for embedded in ctrl.get("embedded_meshes").map(arr).unwrap_or_default() {
        let index = num(embedded, "m_nMeshIndex") as usize;
        let group = group_masks.get(index).copied().unwrap_or(u64::MAX);
        let lod = lod_masks.get(index).copied().unwrap_or(1);
        if group & default_groups == 0 || lod & 1 == 0 {
            continue;
        }
        let name = text(embedded, "m_Name").to_string();
        let primitives = read_embedded(&res, embedded).map_err(|e| format!("{name}: {e}"))?;
        meshes.push(Mesh { name, primitives });
    }
    Ok(meshes)
}

fn block_bytes(res: &Source2Resource, index: f64) -> Result<&[u8], String> {
    res.blocks
        .get(index as usize)
        .map(|b| b.data.as_slice())
        .ok_or_else(|| format!("missing block {index}"))
}

fn read_embedded(res: &Source2Resource, embedded: &Kv3Node) -> Result<Vec<Primitive>, String> {
    let mut vertex_buffers = Vec::new();
    for vb in embedded.get("m_vertexBuffers").map(arr).unwrap_or_default() {
        let fields: Vec<Field> = vb
            .get("m_inputLayoutFields")
            .map(arr)
            .unwrap_or_default()
            .iter()
            .map(|f| Field {
                semantic: text(f, "m_pSemanticName").to_ascii_uppercase(),
                index: num(f, "m_nSemanticIndex") as u32,
                format: num(f, "m_Format") as u32,
                offset: num(f, "m_nOffset") as usize,
            })
            .collect();
        let count = num(vb, "m_nElementCount") as usize;
        let stride = num(vb, "m_nElementSizeInBytes") as usize;
        // Streams this preview never reads (some are zstd compressed) stay empty.
        let wanted = fields.iter().any(|f| {
            matches!(
                f.semantic.as_str(),
                "POSITION" | "NORMAL" | "TEXCOORD" | "COLOR"
            )
        });
        let data = if !wanted || boolean(vb, "m_bCompressedZSTD") {
            Vec::new()
        } else {
            let raw = block_bytes(res, num(vb, "m_nBlockIndex"))?;
            if boolean(vb, "m_bMeshoptCompressed") {
                meshopt::decode_vertex_buffer(count, stride, raw)?
            } else {
                raw.to_vec()
            }
        };
        if !data.is_empty() && data.len() < count * stride {
            return Err("vertex buffer is truncated".into());
        }
        vertex_buffers.push(VertexBuffer {
            data,
            stride,
            count,
            fields,
        });
    }
    let mut index_buffers = Vec::new();
    for ib in embedded.get("m_indexBuffers").map(arr).unwrap_or_default() {
        let count = num(ib, "m_nElementCount") as usize;
        let size = num(ib, "m_nElementSizeInBytes") as usize;
        let raw = block_bytes(res, num(ib, "m_nBlockIndex"))?;
        let indices = if boolean(ib, "m_bMeshoptCompressed") {
            meshopt::decode_index_buffer(count, raw)?
        } else if size == 2 {
            raw.as_chunks::<2>()
                .0
                .iter()
                .take(count)
                .map(|c| u32::from(u16::from_le_bytes([c[0], c[1]])))
                .collect()
        } else {
            raw.as_chunks::<4>()
                .0
                .iter()
                .take(count)
                .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                .collect()
        };
        index_buffers.push((indices, size));
    }

    let mdat = block_bytes(res, num(embedded, "m_nDataBlock"))?;
    let mdat = decode_kv3(mdat)
        .map_err(|_| "mesh data is not readable")?
        .root;
    let mut out = Vec::new();
    for object in mdat.get("m_sceneObjects").map(arr).unwrap_or_default() {
        for call in object.get("m_drawCalls").map(arr).unwrap_or_default() {
            out.push(read_draw_call(call, &vertex_buffers, &index_buffers)?);
        }
    }
    Ok(out)
}

fn read_draw_call(
    call: &Kv3Node,
    vertex_buffers: &[VertexBuffer],
    index_buffers: &[(Vec<u32>, usize)],
) -> Result<Primitive, String> {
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
    let (indices, size) = index_buffers
        .get(num(ib, "m_hBuffer") as usize)
        .ok_or("draw call names a missing index buffer")?;
    let first = start + num(ib, "m_nBindOffsetBytes") as usize / (*size).max(1);
    let used = indices
        .get(first..first + count)
        .ok_or("draw call indices are out of range")?;

    // Keep only the vertices this draw call uses.
    let mut remap = std::collections::HashMap::new();
    let mut order: Vec<usize> = Vec::new();
    prim.indices.reserve(used.len());
    for &i in used {
        let v = (i64::from(i) + base) as usize;
        let next = order.len() as u32;
        let slot = *remap.entry(v).or_insert_with(|| {
            order.push(v);
            next
        });
        prim.indices.push(slot);
    }

    let mut have_uv = false;
    for binding in call.get("m_vertexBuffers").map(arr).unwrap_or_default() {
        let vb = vertex_buffers
            .get(num(binding, "m_hBuffer") as usize)
            .ok_or("draw call names a missing vertex buffer")?;
        if vb.data.is_empty() {
            continue;
        }
        let bind = num(binding, "m_nBindOffsetBytes") as usize;
        for field in &vb.fields {
            let read = |v: usize| -> Result<[f32; 4], String> {
                if v >= vb.count {
                    return Err("vertex index is out of range".into());
                }
                let at = bind + v * vb.stride + field.offset;
                decode_attribute(&vb.data, at, field.format)
                    .ok_or_else(|| format!("unsupported vertex format {}", field.format))
            };
            match (field.semantic.as_str(), field.index) {
                ("POSITION", 0) if prim.positions.is_empty() => {
                    for &v in &order {
                        let p = read(v)?;
                        prim.positions.push([p[0], p[1], p[2]]);
                    }
                }
                ("NORMAL", 0) if prim.normals.is_empty() => {
                    for &v in &order {
                        prim.normals.push(
                            decode_normal(
                                &vb.data,
                                bind + v * vb.stride + field.offset,
                                field.format,
                            )
                            .ok_or_else(|| format!("unsupported normal format {}", field.format))?,
                        );
                    }
                }
                ("TEXCOORD", 0) if !have_uv => {
                    have_uv = true;
                    for &v in &order {
                        let t = read(v)?;
                        prim.uvs.push([t[0], t[1]]);
                    }
                }
                ("COLOR", 0) if prim.colors.is_none() => {
                    let mut colors = Vec::with_capacity(order.len());
                    for &v in &order {
                        colors.push(read(v)?);
                    }
                    prim.colors = Some(colors);
                }
                _ => {}
            }
        }
    }
    if prim.positions.len() != order.len() {
        return Err("draw call has no positions".into());
    }
    Ok(prim)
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
fn decode_attribute(data: &[u8], at: usize, format: u32) -> Option<[f32; 4]> {
    let bytes = |n: usize| data.get(at..at + n);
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

fn decode_normal(data: &[u8], at: usize, format: u32) -> Option<[f32; 3]> {
    match format {
        // Packed octahedral normal and tangent angle in one 32-bit word.
        42 => {
            let b = data.get(at..at + 4)?;
            let p = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            let mut x = ((p >> 12) & 0x3ff) as f32 / 1023.0 * 2.0 - 1.0;
            let mut y = ((p >> 22) & 0x3ff) as f32 / 1023.0 * 2.0 - 1.0;
            let z = 1.0 - x.abs() - y.abs();
            let n = (-z).clamp(0.0, 1.0);
            x += if x >= 0.0 { -n } else { n };
            y += if y >= 0.0 { -n } else { n };
            Some(normalize([x, y, z]))
        }
        // Older packed normal: two octahedral bytes per vector.
        28 => {
            let b = data.get(at..at + 2)?;
            let sign = |bit: f32| 1.0 - 2.0 * bit;
            let mut x = f32::from(b[0]) - 128.0;
            let mut y = f32::from(b[1]) - 128.0;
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
            Some([n[0] * sign(x_bit), n[1] * sign(y_bit), n[2] * sign(z_bit)])
        }
        _ => decode_attribute(data, at, format).map(|v| normalize([v[0], v[1], v[2]])),
    }
}
