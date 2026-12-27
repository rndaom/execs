//! Reads what stands where in a map: the placed models and the entities.

use std::collections::HashMap;

use super::model::{data, list};
use crate::deadlock::hideout::kv::{arr, boolean, floats, num, text};
use crate::deadlock::kv3::{Kv3Node, Kv3Value};
use crate::scene::bsp::V3;
use crate::scene::SCALE;

/// Rows of a 3x4 matrix, in game units.
pub type Affine = [[f32; 4]; 3];

pub const STILL: Affine = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
];

pub fn turned(m: &Affine, v: V3) -> V3 {
    m.map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
}

pub fn moved(m: &Affine, p: V3) -> V3 {
    let v = turned(m, p);
    [v[0] + m[0][3], v[1] + m[1][3], v[2] + m[2][3]]
}

/// Forward, left, up in inches to right-handed metres with y up.
pub fn metres(p: V3) -> V3 {
    axes(p).map(|v| v * SCALE)
}

pub fn axes(v: V3) -> V3 {
    [v[1], v[2], v[0]]
}

pub struct Placed {
    pub model: String,
    /// One draw call, or the whole model.
    pub call: Option<usize>,
    pub at: Affine,
    /// Gamma space.
    pub tint: [f32; 4],
    pub materials: HashMap<usize, String>,
}

fn rows(node: &Kv3Node) -> Option<Affine> {
    let flat: Vec<f32> = match arr(node) {
        rows if rows.len() == 3 => rows.iter().flat_map(arr).filter_map(number).collect(),
        numbers => numbers.iter().filter_map(number).collect(),
    };
    let rows = flat.as_chunks::<4>().0;
    (flat.len() == 12 && flat.iter().all(|v| v.is_finite())).then(|| [rows[0], rows[1], rows[2]])
}

fn number(node: &Kv3Node) -> Option<f32> {
    Some(node.as_f64()? as f32)
}

/// Longer names and more objects than any map has.
const MAX_NAME: usize = 512;
const MAX_PLACED: usize = 200_000;

fn name(node: &Kv3Node, key: &str) -> String {
    let name = text(node, key);
    if name.len() > MAX_NAME {
        return String::new();
    }
    name.to_string()
}

pub fn read_node(raw: &[u8]) -> Option<Vec<Placed>> {
    let data = data(raw)?;
    let mut out = Vec::new();
    let objects = list(&data, "m_sceneObjects");
    if objects.len() > MAX_PLACED {
        return None;
    }
    // Overrides name objects by number, so none may be skipped before they are applied.
    for object in objects {
        let mut tint = [1.0; 4];
        for (to, from) in tint.iter_mut().zip(floats(object, "m_vTintColor")) {
            *to = from;
        }
        out.push(Placed {
            model: name(object, "m_renderableModel"),
            call: None,
            at: object.get("m_vTransform").and_then(rows).unwrap_or(STILL),
            tint,
            materials: HashMap::new(),
        });
    }
    for o in list(&data, "m_materialOverrides") {
        if let Some(object) = out.get_mut(num(o, "m_nSceneObjectIndex") as usize) {
            let material = name(o, "m_pMaterial");
            let call = num(o, "m_nDrawCallIndex") as usize;
            object.materials.insert(call, material);
        }
    }
    for aggregate in list(&data, "m_aggregateSceneObjects") {
        let model = name(aggregate, "m_renderableModel");
        let meshes = list(aggregate, "m_aggregateMeshes");
        let mut places = list(aggregate, "m_fragmentTransforms").iter();
        // Detail levels count within a setup; its most detailed one is the lowest bit.
        let mut levels: HashMap<i64, u64> = HashMap::new();
        let setup = |m: &Kv3Node| num(m, "m_nLODSetupIndex") as i64;
        let mask = |m: &Kv3Node| num(m, "m_nLODGroupMask") as u64;
        for m in meshes {
            *levels.entry(setup(m)).or_default() |= mask(m);
        }
        for m in meshes {
            let at = if boolean(m, "m_bHasTransform") {
                places.next().and_then(rows)
            } else {
                Some(STILL)
            };
            if out.len() == MAX_PLACED {
                return None;
            }
            let all = levels[&setup(m)];
            if mask(m) != 0 && mask(m) & all & all.wrapping_neg() == 0 {
                continue;
            }
            let (Some(at), Some(call)) = (at, m.get("m_nDrawCallIndex").and_then(number)) else {
                continue;
            };
            let mut tint = [1.0; 4];
            for (to, from) in tint.iter_mut().zip(floats(m, "m_vTintColor")).take(3) {
                *to = from / 255.0;
            }
            out.push(Placed {
                model: model.clone(),
                call: Some(call as usize),
                at,
                tint,
                materials: HashMap::new(),
            });
        }
    }
    out.retain(|p| !p.model.is_empty());
    Some(out)
}

pub struct Entity(Kv3Node);

impl Entity {
    pub fn class(&self) -> &str {
        self.text("classname")
    }
    pub fn text(&self, key: &str) -> &str {
        text(&self.0, key)
    }
    /// Numbers may be written as text.
    pub fn number(&self, key: &str) -> Option<f32> {
        let node = self.0.get(key)?;
        let found = match &node.value {
            Kv3Value::Bool(b) => f32::from(u8::from(*b)),
            _ => number(node).or_else(|| node.as_str()?.trim().parse().ok())?,
        };
        found.is_finite().then_some(found)
    }
    pub fn vector(&self, key: &str) -> Option<V3> {
        let list = floats(&self.0, key);
        let v: V3 = list.get(..3)?.try_into().ok()?;
        v.iter().all(|v| v.is_finite()).then_some(v)
    }
    pub fn is(&self, key: &str) -> bool {
        self.number(key).is_some_and(|v| v != 0.0)
    }
}

/// Pitch, yaw and roll in degrees. The columns are forward, left and up.
pub fn basis(angles: V3) -> Affine {
    let [(sp, cp), (sy, cy), (sr, cr)] = angles.map(|a| a.to_radians().sin_cos());
    [
        [cp * cy, sp * sr * cy - cr * sy, sp * cr * cy + sr * sy, 0.0],
        [cp * sy, sp * sr * sy + cr * cy, sp * cr * sy - sr * cy, 0.0],
        [-sp, sr * cp, cr * cp, 0.0],
    ]
}

pub fn read_entities(raw: &[u8]) -> Option<Vec<Entity>> {
    let data = data(raw)?;
    let all = list(&data, "m_entityKeyValues").iter();
    let values = |e: &Kv3Node| e.get("keyValues3Data")?.get("values").cloned();
    Some(all.filter_map(values).map(Entity).collect())
}
