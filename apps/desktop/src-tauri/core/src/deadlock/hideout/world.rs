//! Reads the placed objects of a compiled world node (`.vwnod_c`).

use super::kv::{arr, boolean, floats, num, text};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};

/// Row-major 3x4 affine transform in Source 2 units.
pub type Affine = [[f32; 4]; 3];

pub const IDENTITY: Affine = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
];

/// A whole model placed in the world.
pub struct Placed {
    pub model: String,
    pub transform: Affine,
    /// Gamma-space RGBA tint.
    pub tint: [f32; 4],
    /// (draw call index, material) replacements.
    pub material_overrides: Vec<(usize, String)>,
}

/// One draw call of an aggregate model placed in the world.
pub struct Fragment {
    pub model: String,
    pub draw_call: usize,
    pub transform: Affine,
    /// Gamma-space RGB tint.
    pub tint: [f32; 4],
}

pub struct World {
    pub objects: Vec<Placed>,
    pub fragments: Vec<Fragment>,
}

fn model_path(node: &Kv3Node) -> String {
    text(node, "m_renderableModel").to_string()
}

fn affine(rows: &[Kv3Node]) -> Option<Affine> {
    let mut m = IDENTITY;
    for (r, row) in rows.iter().take(3).enumerate() {
        let values: Vec<f32> = arr(row)
            .iter()
            .filter_map(Kv3Node::as_f64)
            .map(|v| v as f32)
            .collect();
        if values.len() != 4 {
            return None;
        }
        m[r].copy_from_slice(&values);
    }
    Some(m)
}

/// Fragment transforms are stored either as a list of 3x4 rows or as 12 flat floats.
fn flat_affine(node: &Kv3Node) -> Option<Affine> {
    let items = arr(node);
    if items.len() == 3 {
        return affine(items);
    }
    let values: Vec<f32> = items
        .iter()
        .filter_map(Kv3Node::as_f64)
        .map(|v| v as f32)
        .collect();
    if values.len() != 12 {
        return None;
    }
    let mut m = IDENTITY;
    for r in 0..3 {
        m[r].copy_from_slice(&values[r * 4..r * 4 + 4]);
    }
    Some(m)
}

pub fn determinant(m: &Affine) -> f32 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

pub fn read_world(raw: &[u8]) -> Result<World, String> {
    let res = Source2Resource::parse(raw).map_err(|e| format!("world: {e:?}"))?;
    let data = res
        .block(b"DATA")
        .ok_or("world has no DATA block")
        .and_then(|b| decode_kv3(b).map_err(|_| "world DATA is not readable"))?
        .root;

    let mut objects = Vec::new();
    for object in data.get("m_sceneObjects").map(arr).unwrap_or_default() {
        let model = model_path(object);
        if model.is_empty() {
            continue;
        }
        let transform = object
            .get("m_vTransform")
            .map(arr)
            .and_then(affine)
            .unwrap_or(IDENTITY);
        let mut tint = [1.0; 4];
        for (i, v) in floats(object, "m_vTintColor")
            .into_iter()
            .take(4)
            .enumerate()
        {
            tint[i] = v;
        }
        objects.push(Placed {
            model,
            transform,
            tint,
            material_overrides: Vec::new(),
        });
    }
    for o in data.get("m_materialOverrides").map(arr).unwrap_or_default() {
        let index = num(o, "m_nSceneObjectIndex") as usize;
        if num(o, "m_nSubSceneObject") != 0.0 {
            continue;
        }
        if let Some(object) = objects.get_mut(index) {
            object.material_overrides.push((
                num(o, "m_nDrawCallIndex") as usize,
                text(o, "m_pMaterial").to_string(),
            ));
        }
    }

    let mut fragments = Vec::new();
    for aggregate in data
        .get("m_aggregateSceneObjects")
        .map(arr)
        .unwrap_or_default()
    {
        let model = model_path(aggregate);
        let meshes = aggregate
            .get("m_aggregateMeshes")
            .map(arr)
            .unwrap_or_default();
        if model.is_empty() || meshes.iter().any(|m| m.get("m_nDrawCallIndex").is_none()) {
            continue;
        }
        let transforms = aggregate
            .get("m_fragmentTransforms")
            .map(arr)
            .unwrap_or_default();
        // LOD levels count within each LOD setup: keep each setup's most detailed level.
        let mut combined = std::collections::HashMap::<i64, u64>::new();
        for m in meshes {
            *combined
                .entry(num(m, "m_nLODSetupIndex") as i64)
                .or_default() |= num(m, "m_nLODGroupMask") as u64;
        }
        let mut next_transform = 0;
        for m in meshes {
            let mut transform = IDENTITY;
            if boolean(m, "m_bHasTransform") {
                transform = transforms
                    .get(next_transform)
                    .and_then(flat_affine)
                    .ok_or("aggregate transform is missing")?;
                next_transform += 1;
                if determinant(&transform) == 0.0 {
                    continue;
                }
            }
            let mask = num(m, "m_nLODGroupMask") as u64;
            let all = combined[&(num(m, "m_nLODSetupIndex") as i64)];
            if mask != 0 && all != 0 && mask & (1 << all.trailing_zeros()) == 0 {
                continue;
            }
            let mut tint = [1.0; 4];
            let t = floats(m, "m_vTintColor");
            if t.len() >= 3 {
                for i in 0..3 {
                    tint[i] = t[i] / 255.0;
                }
            }
            fragments.push(Fragment {
                model: model.clone(),
                draw_call: num(m, "m_nDrawCallIndex") as usize,
                transform,
                tint,
            });
        }
    }
    Ok(World { objects, fragments })
}
