//! Read-only Source 1 model mesh and material decoder (`.mdl`, `.vvd`,
//! `.dx90.vtx`, `.vmt`, `.vtf`) for in-app 3D previews.
//!
//! Layouts follow Source SDK 2013 (`studio.h`, `optimize.h`) for MDL v44-v49,
//! VVD v4 (`IDSV`), and VTX v7. All reads are strictly bounded and read-only;
//! this module never writes game files or touches Steam roots on its own.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::vtf_read::decode_vtf_frame0_with_max_dimension;

pub const MAX_MDL_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_VVD_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_VTX_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_VMT_BYTES: usize = 256 * 1024;
pub const MAX_VTF_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_TEXTURE_DIM: u32 = 512;

const MAX_VERTICES: usize = 200_000;
const MAX_INDICES: usize = 600_000;
const MAX_SUBMESHES: usize = 128;
const MAX_BODYPARTS: usize = 64;
const MAX_MATERIALS: usize = 128;
const MAX_CDTEXTURES: usize = 64;
const MAX_SKIN_FAMILIES: usize = 32;
const MAX_FIXUPS: usize = 4096;
const MAX_VMT_INCLUDE_DEPTH: usize = 4;

const MDL_HEADER_MIN: usize = 244;
const MDL_MIN_VERSION: i32 = 44;
const MDL_MAX_VERSION: i32 = 49;
const VVD_HEADER_MIN: usize = 64;
const VVD_VERTEX_STRIDE: usize = 48;
const VTX_HEADER_MIN: usize = 36;
const VTX_VERSION: i32 = 7;

const STRIP_IS_TRILIST: u8 = 0x01;
const STRIP_IS_TRISTRIP: u8 = 0x02;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelMeshError(pub String);

impl std::fmt::Display for ModelMeshError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ModelMeshError {}

/// Lookup source for Source virtual paths such as
/// `models/weapons/c_models/c_rocketlauncher/c_rocketlauncher.mdl` or
/// `materials/models/player/soldier/soldier_red.vtf`.
pub trait SourceAssetStore {
    fn read_asset(&self, virtual_path: &str, max_bytes: usize) -> Option<Vec<u8>>;
}

/// Decoded mesh, materials, and skin families ready for WebGL rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedSourceModel {
    pub model_path: String,
    pub name: String,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub bounds_min: [f32; 3],
    pub bounds_max: [f32; 3],
    /// Base64 little-endian `f32` triples (`vertex_count * 3` floats), Three.js Y-up.
    pub positions_b64: String,
    /// Base64 little-endian `f32` triples (`vertex_count * 3` floats), Three.js Y-up.
    pub normals_b64: String,
    /// Base64 little-endian `f32` pairs (`vertex_count * 2` floats).
    pub uvs_b64: String,
    /// Base64 little-endian `u32` triangle indices (`triangle_count * 3` indices), CCW.
    pub indices_b64: String,
    /// `skin_families[skin_index][material_slot] = material_index` in `materials`.
    pub skin_families: Vec<Vec<usize>>,
    pub submeshes: Vec<SourceSubmesh>,
    pub materials: Vec<SourceMaterial>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSubmesh {
    pub bodypart: String,
    pub material_slot: usize,
    pub index_offset: u32,
    pub index_count: u32,
    /// True when the submesh's primary material looks like viewmodel hands,
    /// arms, sleeves, gloves, or a Spy watch so the UI can preview Hands-only.
    pub is_hand: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMaterial {
    pub name: String,
    pub width: u32,
    pub height: u32,
    /// Base64 unpremultiplied RGBA8 pixels, or `None` if no VTF could be found.
    pub rgba_b64: Option<String>,
    pub color: [f32; 3],
    pub alpha_test: bool,
    pub translucent: bool,
    pub double_sided: bool,
}

#[derive(Debug, Clone, Default)]
struct ParsedVmt {
    base_texture: Option<String>,
    color: [f32; 3],
    has_color: bool,
    alpha_test: bool,
    translucent: bool,
    double_sided: bool,
    include: Option<String>,
}

/// Normalize a Source virtual path: lowercase, forward slashes, no leading slash.
pub fn normalize_virtual_asset_path(raw: &str) -> String {
    let replaced = raw.trim().replace('\\', "/").to_ascii_lowercase();
    let mut parts = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        parts.push(seg);
    }
    parts.join("/")
}

/// Standard RFC 4648 base64 encoder without adding a new crate dependency.
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = u32::from(rem[0]) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = (u32::from(rem[0]) << 16) | (u32::from(rem[1]) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

fn err(msg: impl Into<String>) -> ModelMeshError {
    ModelMeshError(msg.into())
}

fn read_u8(bytes: &[u8], at: usize) -> Result<u8, ModelMeshError> {
    bytes
        .get(at)
        .copied()
        .ok_or_else(|| err("Model binary ended unexpectedly."))
}

fn read_u16(bytes: &[u8], at: usize) -> Result<u16, ModelMeshError> {
    let slice = bytes
        .get(at..at.saturating_add(2))
        .ok_or_else(|| err("Model binary ended unexpectedly."))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_i16(bytes: &[u8], at: usize) -> Result<i16, ModelMeshError> {
    let slice = bytes
        .get(at..at.saturating_add(2))
        .ok_or_else(|| err("Model binary ended unexpectedly."))?;
    Ok(i16::from_le_bytes([slice[0], slice[1]]))
}

fn read_i32(bytes: &[u8], at: usize) -> Result<i32, ModelMeshError> {
    let slice = bytes
        .get(at..at.saturating_add(4))
        .ok_or_else(|| err("Model binary ended unexpectedly."))?;
    Ok(i32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_f32(bytes: &[u8], at: usize) -> Result<f32, ModelMeshError> {
    let slice = bytes
        .get(at..at.saturating_add(4))
        .ok_or_else(|| err("Model binary ended unexpectedly."))?;
    let val = f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]);
    Ok(if val.is_finite() { val } else { 0.0 })
}

fn read_cstr(bytes: &[u8], at: usize, max_len: usize) -> Result<String, ModelMeshError> {
    if at >= bytes.len() {
        return Err(err("String offset extends past the end of the model file."));
    }
    let limit = at.saturating_add(max_len).min(bytes.len());
    let slice = &bytes[at..limit];
    let len = slice.iter().position(|b| *b == 0).unwrap_or(slice.len());
    Ok(String::from_utf8_lossy(&slice[..len]).into_owned())
}

fn checked_offset(base: usize, delta: i32, len: usize) -> Result<usize, ModelMeshError> {
    let out = if delta >= 0 {
        base.checked_add(delta as usize)
    } else {
        base.checked_sub(delta.unsigned_abs() as usize)
    }
    .ok_or_else(|| err("Model section offset overflowed."))?;
    if out > len {
        return Err(err("Model section offset points past the end of the file."));
    }
    Ok(out)
}

#[derive(Clone, Copy)]
struct RawVertex {
    pos: [f32; 3],
    norm: [f32; 3],
    uv: [f32; 2],
}

fn parse_vvd_lod0(vvd: &[u8]) -> Result<Vec<RawVertex>, ModelMeshError> {
    if vvd.len() < VVD_HEADER_MIN || &vvd[0..4] != b"IDSV" {
        return Err(err("Companion .vvd vertex file is missing or invalid."));
    }
    if vvd.len() > MAX_VVD_BYTES {
        return Err(err("Model vertex file exceeds the 32 MB preview limit."));
    }
    let version = read_i32(vvd, 4)?;
    if version != 4 {
        return Err(err(format!("Unsupported VVD version {version}.")));
    }
    let lod0_verts =
        usize::try_from(read_i32(vvd, 16)?).map_err(|_| err("Invalid VVD LOD 0 vertex count."))?;
    if lod0_verts == 0 || lod0_verts > MAX_VERTICES {
        return Err(err(format!(
            "Model has {lod0_verts} vertices, which is outside the preview limit."
        )));
    }
    let num_fixups =
        usize::try_from(read_i32(vvd, 48)?).map_err(|_| err("Invalid VVD fixup count."))?;
    if num_fixups > MAX_FIXUPS {
        return Err(err("Model VVD fixup table exceeds the preview limit."));
    }
    let fixup_start =
        usize::try_from(read_i32(vvd, 52)?).map_err(|_| err("Invalid VVD fixup offset."))?;
    let vertex_start =
        usize::try_from(read_i32(vvd, 56)?).map_err(|_| err("Invalid VVD vertex offset."))?;

    let read_vertex = |index: usize| -> Result<RawVertex, ModelMeshError> {
        let off = vertex_start
            .checked_add(
                index
                    .checked_mul(VVD_VERTEX_STRIDE)
                    .ok_or_else(|| err("VVD overflow."))?,
            )
            .ok_or_else(|| err("VVD overflow."))?;
        if off.saturating_add(VVD_VERTEX_STRIDE) > vvd.len() {
            return Err(err("VVD vertex data is truncated."));
        }
        Ok(RawVertex {
            pos: [
                read_f32(vvd, off + 16)?,
                read_f32(vvd, off + 20)?,
                read_f32(vvd, off + 24)?,
            ],
            norm: [
                read_f32(vvd, off + 28)?,
                read_f32(vvd, off + 32)?,
                read_f32(vvd, off + 36)?,
            ],
            uv: [read_f32(vvd, off + 40)?, read_f32(vvd, off + 44)?],
        })
    };

    if num_fixups == 0 {
        let mut verts = Vec::with_capacity(lod0_verts);
        for i in 0..lod0_verts {
            verts.push(read_vertex(i)?);
        }
        return Ok(verts);
    }

    let mut verts = Vec::with_capacity(lod0_verts);
    for f in 0..num_fixups {
        let fo = fixup_start + f * 12;
        let lod = read_i32(vvd, fo)?;
        let src_id = usize::try_from(read_i32(vvd, fo + 4)?)
            .map_err(|_| err("Invalid VVD fixup vertex index."))?;
        let count =
            usize::try_from(read_i32(vvd, fo + 8)?).map_err(|_| err("Invalid VVD fixup count."))?;
        if lod >= 0 {
            if verts.len().saturating_add(count) > MAX_VERTICES {
                return Err(err("Model vertex count exceeds the preview limit."));
            }
            for i in 0..count {
                verts.push(read_vertex(src_id + i)?);
            }
        }
    }
    if verts.is_empty() {
        return Err(err("Model has no LOD 0 vertices."));
    }
    Ok(verts)
}

/// Detect whether raw VVD vertices are Maya Y-up (common for TF2 mercs and
/// weapons) versus Source Z-up (common for props) by comparing raw VVD extents
/// against `studiohdr_t`'s Source Z-up `hull_min..hull_max`.
fn vvd_is_y_up(verts: &[RawVertex], hull_min: [f32; 3], hull_max: [f32; 3]) -> bool {
    let hx = (hull_max[0] - hull_min[0]).abs();
    let hy = (hull_max[1] - hull_min[1]).abs();
    let hz = (hull_max[2] - hull_min[2]).abs();
    if hx + hy + hz < 0.01 {
        return false;
    }
    let (mut min_x, mut max_x) = (f32::INFINITY, f32::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f32::INFINITY, f32::NEG_INFINITY);
    let (mut min_z, mut max_z) = (f32::INFINITY, f32::NEG_INFINITY);
    for v in verts {
        min_x = min_x.min(v.pos[0]);
        max_x = max_x.max(v.pos[0]);
        min_y = min_y.min(v.pos[1]);
        max_y = max_y.max(v.pos[1]);
        min_z = min_z.min(v.pos[2]);
        max_z = max_z.max(v.pos[2]);
    }
    let dx = (max_x - min_x).abs();
    let dy = (max_y - min_y).abs();
    let dz = (max_z - min_z).abs();

    // Z-up match: (dx, dy, dz) ≈ (hx, hy, hz)
    let z_up_err = (dx - hx).abs() + (dy - hy).abs() + (dz - hz).abs();
    // Y-up match: VVD (x, y, z) maps to Source hull (z, x, y) so (dx, dy, dz) ≈ (hy, hz, hx)
    // or (hx, hz, hy). Take the smaller of the two Maya Y-up axis conventions.
    let y_up_err_a = (dx - hy).abs() + (dy - hz).abs() + (dz - hx).abs();
    let y_up_err_b = (dx - hx).abs() + (dy - hz).abs() + (dz - hy).abs();
    let y_up_err = y_up_err_a.min(y_up_err_b);

    y_up_err + 1.0 < z_up_err
}

fn is_hand_material(material_name: &str) -> bool {
    let lower = material_name.to_ascii_lowercase();
    lower.contains("hand")
        || lower.contains("arm")
        || lower.contains("sleeve")
        || lower.contains("glove")
        || lower.contains("watch")
        || lower.contains("c_engineer_gunslinger")
}

/// Decode a complete Source 1 model (`.mdl` + `.vvd` + `.dx90.vtx` + `.vmt`/`.vtf`)
/// from any asset store (stock TF2 VPKs, a custom mod overlay over stock TF2, or
/// synthetic test bytes).
pub fn decode_source_model<S: SourceAssetStore>(
    store: &S,
    model_path: &str,
) -> Result<DecodedSourceModel, ModelMeshError> {
    let normalized = normalize_virtual_asset_path(model_path);
    let stem = normalized
        .strip_suffix(".mdl")
        .ok_or_else(|| err("Model path must end with .mdl."))?;

    let mdl = store
        .read_asset(&normalized, MAX_MDL_BYTES)
        .ok_or_else(|| err(format!("Could not read model file {normalized}.")))?;
    let vvd = store
        .read_asset(&format!("{stem}.vvd"), MAX_VVD_BYTES)
        .ok_or_else(|| {
            err(format!(
                "Model {normalized} is missing its .vvd vertex file."
            ))
        })?;
    let vtx = store
        .read_asset(&format!("{stem}.dx90.vtx"), MAX_VTX_BYTES)
        .or_else(|| store.read_asset(&format!("{stem}.dx80.vtx"), MAX_VTX_BYTES))
        .or_else(|| store.read_asset(&format!("{stem}.sw.vtx"), MAX_VTX_BYTES))
        .ok_or_else(|| {
            err(format!(
                "Model {normalized} is missing its .dx90.vtx strip file."
            ))
        })?;

    decode_source_model_bytes(store, &normalized, &mdl, &vvd, &vtx)
}

/// Core decoder operating directly on in-memory `.mdl`, `.vvd`, and `.vtx` bytes
/// while pulling `.vmt`/`.vtf` materials through `store`.
pub fn decode_source_model_bytes<S: SourceAssetStore>(
    store: &S,
    model_path: &str,
    mdl: &[u8],
    vvd: &[u8],
    vtx: &[u8],
) -> Result<DecodedSourceModel, ModelMeshError> {
    if mdl.len() < MDL_HEADER_MIN || &mdl[0..4] != b"IDST" {
        return Err(err("Not a valid Source IDST .mdl file."));
    }
    if mdl.len() > MAX_MDL_BYTES {
        return Err(err("Model .mdl file exceeds the 16 MB preview limit."));
    }
    let version = read_i32(mdl, 4)?;
    if !(MDL_MIN_VERSION..=MDL_MAX_VERSION).contains(&version) {
        return Err(err(format!("Unsupported MDL version {version}.")));
    }

    let name = read_cstr(mdl, 12, 64)?;
    let hull_min = [
        read_f32(mdl, 104)?,
        read_f32(mdl, 108)?,
        read_f32(mdl, 112)?,
    ];
    let hull_max = [
        read_f32(mdl, 116)?,
        read_f32(mdl, 120)?,
        read_f32(mdl, 124)?,
    ];

    let num_textures = usize::try_from(read_i32(mdl, 204)?)
        .ok()
        .filter(|n| *n <= MAX_MATERIALS)
        .ok_or_else(|| err("Model material count exceeds the preview limit."))?;
    let texture_index = usize::try_from(read_i32(mdl, 208)?)
        .map_err(|_| err("Invalid model material table offset."))?;

    let num_cdtextures = usize::try_from(read_i32(mdl, 212)?)
        .ok()
        .filter(|n| *n <= MAX_CDTEXTURES)
        .ok_or_else(|| err("Model material directory count exceeds the preview limit."))?;
    let cdtexture_index = usize::try_from(read_i32(mdl, 216)?)
        .map_err(|_| err("Invalid model material directory offset."))?;

    let num_skinref = usize::try_from(read_i32(mdl, 220)?)
        .ok()
        .filter(|n| *n <= MAX_MATERIALS)
        .ok_or_else(|| err("Model skin reference count exceeds the preview limit."))?;
    let num_skinfamilies = usize::try_from(read_i32(mdl, 224)?)
        .ok()
        .filter(|n| *n <= MAX_SKIN_FAMILIES)
        .ok_or_else(|| err("Model skin family count exceeds the preview limit."))?;
    let skin_index = usize::try_from(read_i32(mdl, 228)?)
        .map_err(|_| err("Invalid model skin table offset."))?;

    let num_bodyparts = usize::try_from(read_i32(mdl, 232)?)
        .ok()
        .filter(|n| *n <= MAX_BODYPARTS)
        .ok_or_else(|| err("Model bodypart count exceeds the preview limit."))?;
    let bodypart_index =
        usize::try_from(read_i32(mdl, 236)?).map_err(|_| err("Invalid model bodypart offset."))?;

    // Read cdtextures search dirs.
    let mut cdtextures = Vec::with_capacity(num_cdtextures);
    for i in 0..num_cdtextures {
        let str_off = read_i32(mdl, cdtexture_index + i * 4)?;
        if str_off > 0 {
            cdtextures.push(normalize_virtual_asset_path(&read_cstr(
                mdl,
                str_off as usize,
                256,
            )?));
        }
    }

    // Read material names.
    let mut material_names = Vec::with_capacity(num_textures);
    for i in 0..num_textures {
        let base = texture_index + i * 64;
        let name_rel = read_i32(mdl, base)?;
        let name_at = checked_offset(base, name_rel, mdl.len())?;
        material_names.push(normalize_virtual_asset_path(&read_cstr(mdl, name_at, 256)?));
    }

    // Read skin families matrix.
    let mut skin_families = Vec::with_capacity(num_skinfamilies.max(1));
    if num_skinfamilies > 0 && num_skinref > 0 && skin_index > 0 {
        for f in 0..num_skinfamilies {
            let mut row = Vec::with_capacity(num_skinref);
            for s in 0..num_skinref {
                let raw_idx = read_i16(mdl, skin_index + (f * num_skinref + s) * 2)?;
                let mat_idx = usize::try_from(raw_idx)
                    .ok()
                    .filter(|idx| *idx < material_names.len())
                    .unwrap_or(0);
                row.push(mat_idx);
            }
            skin_families.push(row);
        }
    } else if !material_names.is_empty() {
        skin_families.push((0..material_names.len()).collect());
    }

    // Parse LOD 0 vertices from VVD.
    let raw_verts = parse_vvd_lod0(vvd)?;

    // Parse VTX header and assemble triangle indices per submesh.
    if vtx.len() < VTX_HEADER_MIN {
        return Err(err("Companion .dx90.vtx file is truncated."));
    }
    if vtx.len() > MAX_VTX_BYTES {
        return Err(err("Model .dx90.vtx file exceeds the 16 MB preview limit."));
    }
    let vtx_version = read_i32(vtx, 0)?;
    if vtx_version != VTX_VERSION {
        return Err(err(format!("Unsupported VTX version {vtx_version}.")));
    }
    let vtx_num_bodyparts =
        usize::try_from(read_i32(vtx, 28)?).map_err(|_| err("Invalid VTX bodypart count."))?;
    let vtx_bodypart_off =
        usize::try_from(read_i32(vtx, 32)?).map_err(|_| err("Invalid VTX bodypart offset."))?;

    let mut indices = Vec::<u32>::new();
    let mut submeshes = Vec::<SourceSubmesh>::new();
    let bp_count = num_bodyparts.min(vtx_num_bodyparts);

    for bp in 0..bp_count {
        let mdl_bp = bodypart_index + bp * 16;
        let bp_name_rel = read_i32(mdl, mdl_bp)?;
        let bp_name = read_cstr(mdl, checked_offset(mdl_bp, bp_name_rel, mdl.len())?, 128)?;
        let bp_num_models = usize::try_from(read_i32(mdl, mdl_bp + 4)?)
            .map_err(|_| err("Invalid bodypart model count."))?;
        let bp_model_rel = read_i32(mdl, mdl_bp + 12)?;

        let vtx_bp = vtx_bodypart_off + bp * 8;
        let vtx_num_models =
            usize::try_from(read_i32(vtx, vtx_bp)?).map_err(|_| err("Invalid VTX model count."))?;
        let vtx_model_rel = read_i32(vtx, vtx_bp + 4)?;

        if bp_num_models == 0 || vtx_num_models == 0 {
            continue;
        }

        // Render each bodypart's default model (slot 0). Skip empty placeholder models.
        let mdl_model = checked_offset(mdl_bp, bp_model_rel, mdl.len())?;
        let m_num_meshes = usize::try_from(read_i32(mdl, mdl_model + 72)?)
            .map_err(|_| err("Invalid model mesh count."))?;
        let m_mesh_rel = read_i32(mdl, mdl_model + 76)?;
        let m_vert_byte_off = usize::try_from(read_i32(mdl, mdl_model + 84)?)
            .map_err(|_| err("Invalid model vertex byte offset."))?;
        let m_vert_base = m_vert_byte_off / VVD_VERTEX_STRIDE;

        let vtx_model = checked_offset(vtx_bp, vtx_model_rel, vtx.len())?;
        let vtx_num_lods = usize::try_from(read_i32(vtx, vtx_model)?)
            .map_err(|_| err("Invalid VTX LOD count."))?;
        if vtx_num_lods == 0 || m_num_meshes == 0 {
            continue;
        }
        let vtx_lod_rel = read_i32(vtx, vtx_model + 4)?;
        let vtx_lod0 = checked_offset(vtx_model, vtx_lod_rel, vtx.len())?;
        let vtx_num_meshes = usize::try_from(read_i32(vtx, vtx_lod0)?)
            .map_err(|_| err("Invalid VTX mesh count."))?;
        let vtx_mesh_rel = read_i32(vtx, vtx_lod0 + 4)?;

        let mesh_count = m_num_meshes.min(vtx_num_meshes);
        for mi in 0..mesh_count {
            if submeshes.len() >= MAX_SUBMESHES {
                break;
            }
            let mdl_mesh = checked_offset(mdl_model, m_mesh_rel, mdl.len())? + mi * 116;
            let material_slot = usize::try_from(read_i32(mdl, mdl_mesh)?).ok().unwrap_or(0);
            let mesh_vert_off = usize::try_from(read_i32(mdl, mdl_mesh + 12)?)
                .map_err(|_| err("Invalid mesh vertex offset."))?;

            let vtx_mesh = checked_offset(vtx_lod0, vtx_mesh_rel, vtx.len())? + mi * 9;
            let num_sg = usize::try_from(read_i32(vtx, vtx_mesh)?)
                .map_err(|_| err("Invalid VTX strip group count."))?;
            let sg_rel = read_i32(vtx, vtx_mesh + 4)?;

            let index_offset = indices.len() as u32;
            for sgi in 0..num_sg {
                let sg = checked_offset(vtx_mesh, sg_rel, vtx.len())? + sgi * 25;
                let sg_num_verts = usize::try_from(read_i32(vtx, sg)?)
                    .map_err(|_| err("Invalid strip group vertex count."))?;
                let sg_vert_rel = read_i32(vtx, sg + 4)?;
                let sg_num_indices = usize::try_from(read_i32(vtx, sg + 8)?)
                    .map_err(|_| err("Invalid strip group index count."))?;
                let sg_idx_rel = read_i32(vtx, sg + 12)?;
                let sg_num_strips = usize::try_from(read_i32(vtx, sg + 16)?)
                    .map_err(|_| err("Invalid strip count."))?;
                let sg_strip_rel = read_i32(vtx, sg + 20)?;

                if sg_num_verts == 0 || sg_num_indices == 0 {
                    continue;
                }
                let sg_verts_base = checked_offset(sg, sg_vert_rel, vtx.len())?;
                let sg_idx_base = checked_offset(sg, sg_idx_rel, vtx.len())?;

                let resolve_vvd = |sg_index_pos: usize| -> Result<u32, ModelMeshError> {
                    if sg_index_pos >= sg_num_indices {
                        return Err(err("VTX index out of strip group bounds."));
                    }
                    let idx_in_sg = usize::from(read_u16(vtx, sg_idx_base + sg_index_pos * 2)?);
                    if idx_in_sg >= sg_num_verts {
                        return Err(err("VTX vertex lookup out of strip group bounds."));
                    }
                    let orig_mesh_v =
                        usize::from(read_u16(vtx, sg_verts_base + idx_in_sg * 9 + 4)?);
                    let vvd_idx = m_vert_base
                        .checked_add(mesh_vert_off)
                        .and_then(|v| v.checked_add(orig_mesh_v))
                        .ok_or_else(|| err("Vertex index overflow."))?;
                    if vvd_idx >= raw_verts.len() {
                        return Err(err("Model index references a vertex outside the VVD file."));
                    }
                    Ok(vvd_idx as u32)
                };

                let mut emit_tri = |a: u32, b: u32, c: u32| -> Result<(), ModelMeshError> {
                    if indices.len() + 3 > MAX_INDICES {
                        return Err(err("Model triangle count exceeds the preview limit."));
                    }
                    // Source DX9 uses clockwise front faces; flip (a, b, c) -> (a, c, b)
                    // for WebGL/Three.js counter-clockwise front-face culling.
                    indices.push(a);
                    indices.push(c);
                    indices.push(b);
                    Ok(())
                };

                if sg_num_strips > 0 {
                    let strips_base = checked_offset(sg, sg_strip_rel, vtx.len())?;
                    for sti in 0..sg_num_strips {
                        let st = strips_base + sti * 27;
                        let st_num_indices = usize::try_from(read_i32(vtx, st)?)
                            .map_err(|_| err("Invalid strip index count."))?;
                        let st_idx_off = usize::try_from(read_i32(vtx, st + 4)?)
                            .map_err(|_| err("Invalid strip index offset."))?;
                        let st_flags = read_u8(vtx, st + 18)?;

                        if (st_flags & STRIP_IS_TRISTRIP) != 0 && (st_flags & STRIP_IS_TRILIST) == 0
                        {
                            if st_num_indices >= 3 {
                                for k in 0..(st_num_indices - 2) {
                                    let i0 = resolve_vvd(st_idx_off + k)?;
                                    let i1 = resolve_vvd(st_idx_off + k + 1)?;
                                    let i2 = resolve_vvd(st_idx_off + k + 2)?;
                                    if i0 == i1 || i1 == i2 || i0 == i2 {
                                        continue;
                                    }
                                    if k % 2 == 0 {
                                        emit_tri(i0, i1, i2)?;
                                    } else {
                                        emit_tri(i0, i2, i1)?;
                                    }
                                }
                            }
                        } else {
                            let mut k = 0;
                            while k + 2 < st_num_indices {
                                let i0 = resolve_vvd(st_idx_off + k)?;
                                let i1 = resolve_vvd(st_idx_off + k + 1)?;
                                let i2 = resolve_vvd(st_idx_off + k + 2)?;
                                emit_tri(i0, i1, i2)?;
                                k += 3;
                            }
                        }
                    }
                } else {
                    let mut k = 0;
                    while k + 2 < sg_num_indices {
                        let i0 = resolve_vvd(k)?;
                        let i1 = resolve_vvd(k + 1)?;
                        let i2 = resolve_vvd(k + 2)?;
                        emit_tri(i0, i1, i2)?;
                        k += 3;
                    }
                }
            }

            let index_count = (indices.len() as u32).saturating_sub(index_offset);
            if index_count > 0 {
                let mat_name = skin_families
                    .first()
                    .and_then(|row| row.get(material_slot))
                    .and_then(|&idx| material_names.get(idx))
                    .map(String::as_str)
                    .unwrap_or("");
                submeshes.push(SourceSubmesh {
                    bodypart: bp_name.clone(),
                    material_slot,
                    index_offset,
                    index_count,
                    is_hand: is_hand_material(mat_name),
                });
            }
        }
    }

    if indices.is_empty() {
        return Err(err("Model contains no renderable triangles."));
    }

    // Transform vertices into Three.js Y-up space and compute tight bounds.
    let y_up = vvd_is_y_up(&raw_verts, hull_min, hull_max);
    let mut pos_bytes = Vec::with_capacity(raw_verts.len() * 12);
    let mut norm_bytes = Vec::with_capacity(raw_verts.len() * 12);
    let mut uv_bytes = Vec::with_capacity(raw_verts.len() * 8);
    let mut bounds_min = [f32::INFINITY; 3];
    let mut bounds_max = [f32::NEG_INFINITY; 3];

    for v in &raw_verts {
        let p = if y_up {
            v.pos
        } else {
            // Rotate -90 deg around X: Source (X, Y, Z_up) -> Three.js (X, Z_up, -Y)
            [v.pos[0], v.pos[2], -v.pos[1]]
        };
        let n = if y_up {
            v.norm
        } else {
            [v.norm[0], v.norm[2], -v.norm[1]]
        };
        for axis in 0..3 {
            bounds_min[axis] = bounds_min[axis].min(p[axis]);
            bounds_max[axis] = bounds_max[axis].max(p[axis]);
            pos_bytes.extend_from_slice(&p[axis].to_le_bytes());
            norm_bytes.extend_from_slice(&n[axis].to_le_bytes());
        }
        uv_bytes.extend_from_slice(&v.uv[0].to_le_bytes());
        uv_bytes.extend_from_slice(&v.uv[1].to_le_bytes());
    }

    let mut idx_bytes = Vec::with_capacity(indices.len() * 4);
    for idx in &indices {
        idx_bytes.extend_from_slice(&idx.to_le_bytes());
    }

    // Resolve VMT + VTF materials (caching decoded VTFs so shared textures decode once).
    let mut vtf_cache: BTreeMap<String, Option<(u32, u32, String)>> = BTreeMap::new();
    let mut materials = Vec::with_capacity(material_names.len());
    for mat_name in &material_names {
        let vmt = resolve_vmt(store, mat_name, &cdtextures);
        let tex_key = vmt
            .as_ref()
            .and_then(|m| m.base_texture.clone())
            .unwrap_or_else(|| mat_name.clone());
        let decoded_vtf = resolve_vtf_cached(store, &tex_key, &cdtextures, &mut vtf_cache);
        let (width, height, rgba_b64) = match decoded_vtf {
            Some((w, h, b64)) => (w, h, Some(b64)),
            None => (0, 0, None),
        };
        let vmt_ref = vmt.unwrap_or_default();
        materials.push(SourceMaterial {
            name: mat_name.clone(),
            width,
            height,
            rgba_b64,
            color: if vmt_ref.has_color {
                vmt_ref.color
            } else {
                [1.0, 1.0, 1.0]
            },
            alpha_test: vmt_ref.alpha_test,
            translucent: vmt_ref.translucent,
            double_sided: vmt_ref.double_sided,
        });
    }

    Ok(DecodedSourceModel {
        model_path: model_path.to_string(),
        name,
        vertex_count: raw_verts.len(),
        triangle_count: indices.len() / 3,
        bounds_min,
        bounds_max,
        positions_b64: encode_base64(&pos_bytes),
        normals_b64: encode_base64(&norm_bytes),
        uvs_b64: encode_base64(&uv_bytes),
        indices_b64: encode_base64(&idx_bytes),
        skin_families,
        submeshes,
        materials,
    })
}

fn candidate_material_paths(name: &str, cdtextures: &[String], ext: &str) -> Vec<String> {
    let clean = normalize_virtual_asset_path(name);
    let clean = clean.strip_suffix(&format!(".{ext}")).unwrap_or(&clean);
    let clean = clean.strip_prefix("materials/").unwrap_or(clean);
    let mut out = Vec::new();
    let mut push_unique = |p: String| {
        if !out.contains(&p) {
            out.push(p);
        }
    };
    // Direct path first if the name already carries folders (common in TF2 v_models/c_models).
    if clean.contains('/') {
        push_unique(format!("materials/{clean}.{ext}"));
    }
    for dir in cdtextures {
        let d = dir.trim_matches('/');
        let d = d.strip_prefix("materials/").unwrap_or(d);
        if d.is_empty() {
            push_unique(format!("materials/{clean}.{ext}"));
        } else {
            push_unique(format!("materials/{d}/{clean}.{ext}"));
        }
    }
    push_unique(format!("materials/{clean}.{ext}"));
    out
}

fn resolve_vmt<S: SourceAssetStore>(
    store: &S,
    mat_name: &str,
    cdtextures: &[String],
) -> Option<ParsedVmt> {
    for path in candidate_material_paths(mat_name, cdtextures, "vmt") {
        if let Some(bytes) = store.read_asset(&path, MAX_VMT_BYTES) {
            return Some(resolve_vmt_recursive(store, &bytes, 0));
        }
    }
    None
}

fn resolve_vmt_recursive<S: SourceAssetStore>(store: &S, bytes: &[u8], depth: usize) -> ParsedVmt {
    let text = String::from_utf8_lossy(bytes);
    let mut parsed = parse_vmt_text(&text);
    if depth < MAX_VMT_INCLUDE_DEPTH {
        if let Some(inc) = parsed.include.clone() {
            let inc_path = normalize_virtual_asset_path(&inc);
            let inc_path = if inc_path.starts_with("materials/") {
                inc_path
            } else {
                format!("materials/{inc_path}")
            };
            let inc_path = if inc_path.ends_with(".vmt") {
                inc_path
            } else {
                format!("{inc_path}.vmt")
            };
            if let Some(base_bytes) = store.read_asset(&inc_path, MAX_VMT_BYTES) {
                let mut base = resolve_vmt_recursive(store, &base_bytes, depth + 1);
                // Overlay patch values on top of included VMT.
                if parsed.base_texture.is_some() {
                    base.base_texture = parsed.base_texture;
                }
                if parsed.has_color {
                    base.color = parsed.color;
                    base.has_color = true;
                }
                if parsed.alpha_test {
                    base.alpha_test = true;
                }
                if parsed.translucent {
                    base.translucent = true;
                }
                if parsed.double_sided {
                    base.double_sided = true;
                }
                parsed = base;
            }
        }
    }
    parsed
}

fn resolve_vtf_cached<S: SourceAssetStore>(
    store: &S,
    tex_name: &str,
    cdtextures: &[String],
    cache: &mut BTreeMap<String, Option<(u32, u32, String)>>,
) -> Option<(u32, u32, String)> {
    let key = normalize_virtual_asset_path(tex_name);
    if let Some(cached) = cache.get(&key) {
        return cached.clone();
    }
    let mut result = None;
    for path in candidate_material_paths(&key, cdtextures, "vtf") {
        if let Some(bytes) = store.read_asset(&path, MAX_VTF_BYTES) {
            if let Ok(decoded) = decode_vtf_frame0_with_max_dimension(&bytes, MAX_TEXTURE_DIM) {
                result = Some((decoded.width, decoded.height, encode_base64(&decoded.rgba)));
                break;
            }
        }
    }
    cache.insert(key, result.clone());
    result
}

/// Minimal Valve KeyValues scanner for VMT material parameters.
fn parse_vmt_text(text: &str) -> ParsedVmt {
    let mut out = ParsedVmt {
        color: [1.0, 1.0, 1.0],
        ..Default::default()
    };
    let mut tokens = Vec::<String>::new();
    for raw_line in text.lines() {
        // Strip `//` line comments outside quotes.
        let line = strip_vmt_comment(raw_line);
        let mut chars = line.chars().peekable();
        while let Some(&ch) = chars.peek() {
            if ch.is_whitespace() {
                chars.next();
                continue;
            }
            if ch == '{' || ch == '}' {
                tokens.push(ch.to_string());
                chars.next();
                continue;
            }
            if ch == '"' {
                chars.next();
                let mut s = String::new();
                for c in chars.by_ref() {
                    if c == '"' {
                        break;
                    }
                    s.push(c);
                }
                tokens.push(s);
            } else {
                let mut s = String::new();
                while let Some(&c) = chars.peek() {
                    if c.is_whitespace() || c == '{' || c == '}' || c == '"' {
                        break;
                    }
                    s.push(c);
                    chars.next();
                }
                tokens.push(s);
            }
        }
    }

    let mut i = 0;
    while i + 1 < tokens.len() {
        let key = tokens[i].to_ascii_lowercase();
        let val = &tokens[i + 1];
        if val == "{" || val == "}" {
            i += 1;
            continue;
        }
        match key.as_str() {
            "include" => {
                out.include = Some(val.clone());
                i += 2;
            }
            "$basetexture" => {
                out.base_texture = Some(val.clone());
                i += 2;
            }
            "$basetexture2" if out.base_texture.is_none() => {
                out.base_texture = Some(val.clone());
                i += 2;
            }
            "$alphatest" => {
                out.alpha_test = parse_vmt_bool(val);
                i += 2;
            }
            "$translucent" => {
                out.translucent = parse_vmt_bool(val);
                i += 2;
            }
            "$nocull" => {
                out.double_sided = parse_vmt_bool(val);
                i += 2;
            }
            "$color2" | "$color" => {
                if let Some(rgb) = parse_vmt_color(val) {
                    out.color = rgb;
                    out.has_color = true;
                }
                i += 2;
            }
            _ => {
                i += 1;
            }
        }
    }
    out
}

fn strip_vmt_comment(line: &str) -> &str {
    let mut in_quotes = false;
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
            return &line[..i];
        }
        i += 1;
    }
    line
}

fn parse_vmt_bool(val: &str) -> bool {
    matches!(val.trim(), "1" | "true" | "TRUE")
}

fn parse_vmt_color(val: &str) -> Option<[f32; 3]> {
    let trimmed = val.trim();
    let is_byte = trimmed.starts_with('{') && trimmed.ends_with('}');
    let inner = trimmed.trim_matches(|c| matches!(c, '[' | ']' | '{' | '}'));
    let nums: Vec<f32> = inner
        .split_whitespace()
        .filter_map(|part| part.parse::<f32>().ok())
        .collect();
    if nums.len() < 3 {
        return None;
    }
    let scale = if is_byte || nums.iter().take(3).any(|&n| n > 1.5) {
        1.0 / 255.0
    } else {
        1.0
    };
    Some([
        (nums[0] * scale).clamp(0.0, 1.0),
        (nums[1] * scale).clamp(0.0, 1.0),
        (nums[2] * scale).clamp(0.0, 1.0),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MemoryStore(BTreeMap<String, Vec<u8>>);

    impl SourceAssetStore for MemoryStore {
        fn read_asset(&self, virtual_path: &str, max_bytes: usize) -> Option<Vec<u8>> {
            let key = normalize_virtual_asset_path(virtual_path);
            let bytes = self.0.get(&key)?;
            (bytes.len() <= max_bytes).then(|| bytes.clone())
        }
    }

    fn push_i32(buf: &mut Vec<u8>, v: i32) {
        buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_i16(buf: &mut Vec<u8>, v: i16) {
        buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_u16(buf: &mut Vec<u8>, v: u16) {
        buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_f32(buf: &mut Vec<u8>, v: f32) {
        buf.extend_from_slice(&v.to_le_bytes());
    }

    fn put_i32(buf: &mut [u8], at: usize, v: i32) {
        buf[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }

    fn put_f32(buf: &mut [u8], at: usize, v: f32) {
        buf[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }

    /// Minimal valid VTF 7.2 RGBA8888 2x2 texture.
    fn synthetic_vtf_2x2() -> Vec<u8> {
        let mut out = vec![0u8; 80];
        out[0..4].copy_from_slice(b"VTF\0");
        put_i32(&mut out, 4, 7);
        put_i32(&mut out, 8, 2);
        put_i32(&mut out, 12, 80);
        out[16..18].copy_from_slice(&2u16.to_le_bytes());
        out[18..20].copy_from_slice(&2u16.to_le_bytes());
        out[24..26].copy_from_slice(&1u16.to_le_bytes());
        put_i32(&mut out, 52, 0); // RGBA8888
        out[56] = 1; // 1 mip
        put_i32(&mut out, 57, -1); // no low-res
        out[63..65].copy_from_slice(&1u16.to_le_bytes()); // depth
                                                          // 4 RGBA pixels
        out.extend_from_slice(&[
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ]);
        out
    }

    /// Build a minimal valid synthetic MDL v48 + VVD v4 + DX90 VTX v7 quad (2 tris).
    fn synthetic_quad_files(tristrip: bool) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        // 1. MDL
        let mut mdl = vec![0u8; 256];
        mdl[0..4].copy_from_slice(b"IDST");
        put_i32(&mut mdl, 4, 48);
        mdl[12..25].copy_from_slice(b"test_quad.mdl");
        // Hull Z-up matches raw VVD Z-up (10x2x4)
        put_f32(&mut mdl, 104, 0.0);
        put_f32(&mut mdl, 108, 0.0);
        put_f32(&mut mdl, 112, 0.0);
        put_f32(&mut mdl, 116, 10.0);
        put_f32(&mut mdl, 120, 2.0);
        put_f32(&mut mdl, 124, 4.0);

        // Textures (2: red + blue for skin switching)
        let tex_table = mdl.len();
        mdl.resize(tex_table + 128, 0);
        let red_str = mdl.len();
        mdl.extend_from_slice(b"quad_red\0");
        let blue_str = mdl.len();
        mdl.extend_from_slice(b"quad_blue\0");
        put_i32(&mut mdl, tex_table, (red_str - tex_table) as i32);
        put_i32(
            &mut mdl,
            tex_table + 64,
            (blue_str - (tex_table + 64)) as i32,
        );
        put_i32(&mut mdl, 204, 2);
        put_i32(&mut mdl, 208, tex_table as i32);

        // cdtextures
        while !mdl.len().is_multiple_of(4) {
            mdl.push(0);
        }
        let cd_str = mdl.len();
        mdl.extend_from_slice(b"models/test/\0");
        while !mdl.len().is_multiple_of(4) {
            mdl.push(0);
        }
        let cd_table = mdl.len();
        push_i32(&mut mdl, cd_str as i32);
        put_i32(&mut mdl, 212, 1);
        put_i32(&mut mdl, 216, cd_table as i32);

        // Skin families (2 families x 1 skinref)
        let skin_table = mdl.len();
        push_i16(&mut mdl, 0);
        push_i16(&mut mdl, 1);
        put_i32(&mut mdl, 220, 1);
        put_i32(&mut mdl, 224, 2);
        put_i32(&mut mdl, 228, skin_table as i32);

        // Bodypart -> Model -> Mesh
        while !mdl.len().is_multiple_of(4) {
            mdl.push(0);
        }
        let bp_off = mdl.len();
        mdl.resize(bp_off + 16, 0);
        let bp_name_off = mdl.len();
        mdl.extend_from_slice(b"body\0");
        while !mdl.len().is_multiple_of(4) {
            mdl.push(0);
        }
        let model_off = mdl.len();
        mdl.resize(model_off + 148, 0);
        let mesh_off = mdl.len();
        mdl.resize(mesh_off + 116, 0);

        put_i32(&mut mdl, bp_off, (bp_name_off - bp_off) as i32);
        put_i32(&mut mdl, bp_off + 4, 1);
        put_i32(&mut mdl, bp_off + 12, (model_off - bp_off) as i32);

        put_i32(&mut mdl, model_off + 72, 1);
        put_i32(&mut mdl, model_off + 76, (mesh_off - model_off) as i32);
        put_i32(&mut mdl, model_off + 80, 4);
        put_i32(&mut mdl, model_off + 84, 0);

        put_i32(&mut mdl, mesh_off, 0); // material slot 0
        put_i32(&mut mdl, mesh_off + 8, 4);
        put_i32(&mut mdl, mesh_off + 12, 0);

        put_i32(&mut mdl, 232, 1);
        put_i32(&mut mdl, 236, bp_off as i32);
        let mdl_len = mdl.len() as i32;
        put_i32(&mut mdl, 76, mdl_len);

        // 2. VVD (4 verts forming a quad)
        let mut vvd = vec![0u8; 64];
        vvd[0..4].copy_from_slice(b"IDSV");
        put_i32(&mut vvd, 4, 4);
        put_i32(&mut vvd, 12, 1);
        put_i32(&mut vvd, 16, 4);
        put_i32(&mut vvd, 48, 0);
        put_i32(&mut vvd, 52, 64);
        put_i32(&mut vvd, 56, 64);
        let verts = [
            ([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0]),
            ([10.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0]),
            ([0.0, 2.0, 4.0], [0.0, 1.0, 0.0], [0.0, 1.0]),
            ([10.0, 2.0, 4.0], [0.0, 1.0, 0.0], [1.0, 1.0]),
        ];
        for (p, n, uv) in verts {
            vvd.extend_from_slice(&[0u8; 16]); // bone weights
            for c in p {
                push_f32(&mut vvd, c);
            }
            for c in n {
                push_f32(&mut vvd, c);
            }
            for c in uv {
                push_f32(&mut vvd, c);
            }
        }

        // 3. VTX (v7 packed)
        let mut vtx = Vec::new();
        push_i32(&mut vtx, 7); // version
        push_i32(&mut vtx, 0); // vertCacheSize
        push_u16(&mut vtx, 0); // maxBonesPerStrip
        push_u16(&mut vtx, 0); // maxBonesPerTri
        push_i32(&mut vtx, 3); // maxBonesPerVert
        push_i32(&mut vtx, 0); // checkSum
        push_i32(&mut vtx, 1); // numLODs
        push_i32(&mut vtx, 0); // materialReplacementListOffset
        push_i32(&mut vtx, 1); // numBodyParts
        push_i32(&mut vtx, 36); // bodyPartOffset
                                // BodyPartHeader_t @ 36 (8 bytes)
        push_i32(&mut vtx, 1);
        push_i32(&mut vtx, 8);
        // ModelHeader_t @ 44 (8 bytes)
        push_i32(&mut vtx, 1);
        push_i32(&mut vtx, 8);
        // ModelLODHeader_t @ 52 (12 bytes)
        push_i32(&mut vtx, 1);
        push_i32(&mut vtx, 12);
        push_f32(&mut vtx, 0.0);
        // MeshHeader_t @ 64 (9 bytes)
        push_i32(&mut vtx, 1);
        push_i32(&mut vtx, 9);
        vtx.push(0);
        // StripGroupHeader_t @ 73 (25 bytes)
        let sg_start = vtx.len();
        let sg_verts_off = 25;
        let sg_indices_off = sg_verts_off + 4 * 9;
        let raw_indices: Vec<u16> = if tristrip {
            vec![0, 1, 2, 3]
        } else {
            vec![0, 1, 2, 2, 1, 3]
        };
        let sg_strips_off = sg_indices_off + raw_indices.len() * 2;
        push_i32(&mut vtx, 4); // numVerts
        push_i32(&mut vtx, sg_verts_off as i32);
        push_i32(&mut vtx, raw_indices.len() as i32);
        push_i32(&mut vtx, sg_indices_off as i32);
        push_i32(&mut vtx, 1); // numStrips
        push_i32(&mut vtx, sg_strips_off as i32);
        vtx.push(0);
        assert_eq!(vtx.len() - sg_start, 25);
        // 4 Vertex_t (9 bytes each)
        for v_id in 0u16..4 {
            vtx.extend_from_slice(&[0, 0, 0, 0]);
            push_u16(&mut vtx, v_id);
            vtx.extend_from_slice(&[0, 0, 0]);
        }
        // indices
        for idx in &raw_indices {
            push_u16(&mut vtx, *idx);
        }
        // StripHeader_t (27 bytes)
        push_i32(&mut vtx, raw_indices.len() as i32);
        push_i32(&mut vtx, 0);
        push_i32(&mut vtx, 4);
        push_i32(&mut vtx, 0);
        push_i16(&mut vtx, 0);
        vtx.push(if tristrip {
            STRIP_IS_TRISTRIP
        } else {
            STRIP_IS_TRILIST
        });
        push_i32(&mut vtx, 0);
        push_i32(&mut vtx, 0);

        (mdl, vvd, vtx)
    }

    #[test]
    fn decodes_synthetic_trilist_and_patch_vmt_with_vtf() {
        let (mdl, vvd, vtx) = synthetic_quad_files(false);
        let mut files = BTreeMap::new();
        files.insert("models/test/quad.mdl".into(), mdl);
        files.insert("models/test/quad.vvd".into(), vvd);
        files.insert("models/test/quad.dx90.vtx".into(), vtx);
        files.insert(
            "materials/models/test/quad_red.vmt".into(),
            br#""VertexLitGeneric" { "$basetexture" "models/test/quad_tex" "$nocull" "1" }"#
                .to_vec(),
        );
        files.insert(
            "materials/models/test/quad_blue.vmt".into(),
            br#"patch { include "materials/models/test/quad_red.vmt" insert { "$color2" "{64 128 255}" } }"#.to_vec(),
        );
        files.insert(
            "materials/models/test/quad_tex.vtf".into(),
            synthetic_vtf_2x2(),
        );
        let store = MemoryStore(files);

        let decoded = decode_source_model(&store, "models/test/quad.mdl").expect("decode model");
        assert_eq!(decoded.vertex_count, 4);
        assert_eq!(decoded.triangle_count, 2);
        assert_eq!(decoded.skin_families, vec![vec![0], vec![1]]);
        assert_eq!(decoded.submeshes.len(), 1);
        assert_eq!(decoded.materials.len(), 2);
        assert_eq!(decoded.materials[0].width, 2);
        assert!(decoded.materials[0].rgba_b64.is_some());
        assert!(decoded.materials[0].double_sided);
        // Patch inherited $basetexture and $nocull, and applied $color2
        assert!(decoded.materials[1].rgba_b64.is_some());
        assert!(decoded.materials[1].double_sided);
        assert!((decoded.materials[1].color[2] - 1.0).abs() < 0.01);
        // Z-up -> Three.js Y-up rotated Z=4 into Y=4 and Y=2 into Z=-2
        assert_eq!(decoded.bounds_max[1], 4.0);
        assert_eq!(decoded.bounds_min[2], -2.0);
    }

    #[test]
    fn decodes_synthetic_tristrip_topology() {
        let (mdl, vvd, vtx) = synthetic_quad_files(true);
        let mut files = BTreeMap::new();
        files.insert("models/test/strip.mdl".into(), mdl);
        files.insert("models/test/strip.vvd".into(), vvd);
        files.insert("models/test/strip.dx90.vtx".into(), vtx);
        let store = MemoryStore(files);

        let decoded = decode_source_model(&store, "models/test/strip.mdl").expect("decode strip");
        assert_eq!(decoded.triangle_count, 2);
        assert_eq!(decoded.submeshes[0].index_count, 6);
    }

    #[test]
    fn rejects_invalid_mdl_header() {
        let store = MemoryStore(BTreeMap::from([
            ("models/bad.mdl".into(), b"NOTMDL".to_vec()),
            ("models/bad.vvd".into(), b"IDSV".to_vec()),
            ("models/bad.dx90.vtx".into(), vec![0; 40]),
        ]));
        assert!(decode_source_model(&store, "models/bad.mdl").is_err());
    }

    #[test]
    fn encodes_base64_rfc4648() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }
}
