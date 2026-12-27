//! A small hero built in code, with a file of every kind a real one has.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::files::compiled;
use super::heroes::Hero;
use super::texture::testing::vtex;
use crate::deadlock::kv3::{encode_kv3_v5, Kv3Document, Kv3Node, Kv3Value};
use crate::deadlock::kv3::{Source2Block, Source2Resource};
use crate::scene::files::GameFiles;

pub const MODEL: &str = "models/heroes/ann/ann.vmdl";

pub fn kv(value: &Value) -> Kv3Node {
    match value {
        Value::Null => Kv3Node::plain(Kv3Value::Null),
        Value::Bool(v) => Kv3Node::bool(*v),
        Value::Number(v) => Kv3Node::double(v.as_f64().unwrap()),
        Value::String(v) => match v.strip_prefix("words:") {
            Some(words) => {
                let words = words.split(' ').map(|w| w.parse::<u16>().unwrap());
                Kv3Node::blob(words.flat_map(u16::to_le_bytes).collect())
            }
            None => Kv3Node::string(v),
        },
        Value::Array(list) => Kv3Node::plain(Kv3Value::Array(list.iter().map(kv).collect())),
        Value::Object(map) => {
            Kv3Node::object(map.iter().map(|(k, v)| (k.clone(), kv(v))).collect())
        }
    }
}

fn block(kind: &[u8; 4], data: &Value) -> Source2Block {
    let document = Kv3Document {
        format_guid: [0; 16],
        root: kv(data),
    };
    Source2Block {
        kind: *kind,
        data: encode_kv3_v5(&document),
    }
}

fn resource(blocks: Vec<Source2Block>) -> Vec<u8> {
    Source2Resource {
        header_version: 12,
        resource_version: 0,
        blocks,
        streaming_tail: Vec::new(),
    }
    .serialize()
}

pub fn file(data: &Value) -> Vec<u8> {
    resource(vec![block(b"DATA", data)])
}

pub struct Parts {
    pub data: Value,
    pub mesh: Value,
    pub ctrl: Value,
    pub vertices: Vec<u8>,
    pub indices: Vec<u8>,
}

impl Parts {
    pub fn file(&self) -> Vec<u8> {
        let raw = |kind: &[u8; 4], data: &[u8]| Source2Block {
            kind: *kind,
            data: data.to_vec(),
        };
        resource(vec![
            block(b"MDAT", &self.mesh),
            raw(b"MVTX", &self.vertices),
            raw(b"MIDX", &self.indices),
            block(b"CTRL", &self.ctrl),
            block(b"DATA", &self.data),
        ])
    }
}

const BONES: [&str; 4] = ["pelvis", "head", "ankle_L", "ankle_R"];

/// A pelvis with a head above and two feet below, and a triangle between them.
pub fn model() -> Parts {
    let mut vertices = Vec::new();
    for (at, bone) in [
        ([0.0, 0.0, 60.0], 1u8),
        ([0.0, 5.0, 0.0], 2),
        ([0.0, -5.0, 0.0], 0),
    ] {
        for v in [
            &at[..],
            &[1.0, 0.0, 0.0],
            &[0.0, 1.0, 0.0, 1.0],
            &[0.5, 0.5],
        ]
        .concat()
        {
            vertices.extend(f32::to_le_bytes(v));
        }
        vertices.extend([bone, 0, 0, 0, 255, 0, 0, 0]);
    }
    let field = |name: &str, format: u32, offset: u32| {
        json!({ "m_pSemanticName": name, "m_nSemanticIndex": 0,
                "m_Format": format, "m_nOffset": offset })
    };
    Parts {
        data: json!({
            "m_modelSkeleton": {
                "m_boneName": BONES,
                "m_nParent": [-1, 0, 0, 0],
                "m_bonePosParent": [[0, 0, 36], [0, 0, 20], [0, 5, -33], [0, -5, -33]],
                "m_boneRotParent": [[0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1]],
                "m_boneScaleParent": [1, 1, 1, 1],
            },
            // The mesh counts its bones from the feet.
            "m_remappingTable": [3, 1, 2],
            "m_remappingTableStarts": [0],
            "m_refMeshGroupMasks": [1],
            "m_refLODGroupMasks": [1],
            "m_nDefaultMeshGroupMask": 1,
            "m_materialGroups": [
                { "m_name": "default", "m_materials": ["materials/ann.vmat"] },
                { "m_name": "other", "m_materials": ["materials/other.vmat"] },
            ],
            "m_animGraph2Refs": [{ "m_sIdentifier": "", "m_hGraph": "graphs/ann.vnmgraph" }],
        }),
        mesh: json!({
            "m_skeleton": { "m_nBoneWeightCount": 4 },
            "m_sceneObjects": [{ "m_drawCalls": [{
                "m_material": "materials/ann.vmat",
                "m_nPrimitiveType": "RENDER_PRIM_TRIANGLES",
                "m_nBaseVertex": 0, "m_nStartIndex": 0, "m_nIndexCount": 3,
                "m_indexBuffer": { "m_hBuffer": 0, "m_nBindOffsetBytes": 0 },
                "m_vertexBuffers": [{ "m_hBuffer": 0, "m_nBindOffsetBytes": 0 }],
            }] }],
        }),
        ctrl: json!({ "embedded_meshes": [{
            "m_Name": "body", "m_nMeshIndex": 0, "m_nDataBlock": 0,
            "m_vertexBuffers": [{
                "m_nBlockIndex": 1, "m_nElementCount": 3, "m_nElementSizeInBytes": 56,
                "m_bMeshoptCompressed": false, "m_bCompressedZSTD": false,
                "m_inputLayoutFields": [
                    field("POSITION", 6, 0), field("NORMAL", 6, 12), field("TANGENT", 2, 24),
                    field("TEXCOORD", 16, 40), field("BLENDINDICES", 30, 48),
                    field("BLENDWEIGHT", 28, 52),
                ],
            }],
            "m_indexBuffers": [{
                "m_nBlockIndex": 2, "m_nElementCount": 3, "m_nElementSizeInBytes": 2,
                "m_bMeshoptCompressed": false, "m_bCompressedZSTD": false,
            }],
        }] }),
        vertices,
        indices: [0u16, 1, 2].iter().flat_map(|i| i.to_le_bytes()).collect(),
    }
}

/// Lifts the pelvis from 36 to 38 while everything else rests.
pub fn clip() -> Value {
    let range =
        |from: f64, length: f64| json!({ "m_flRangeStart": from, "m_flRangeLength": length });
    let track = |at: [f64; 3], moves: bool| {
        json!({
            "m_translationRangeX": range(at[0], 0.0),
            "m_translationRangeY": range(at[1], 0.0),
            "m_translationRangeZ": range(at[2], if moves { 2.0 } else { 0.0 }),
            "m_scaleRange": range(1.0, 0.0),
            "m_constantRotation": [0, 0, 0, 1],
            "m_bIsRotationStatic": true,
            "m_bIsTranslationStatic": !moves,
            "m_bIsScaleStatic": true,
            "m_nTrackReadOffset": 0,
        })
    };
    json!({
        "m_skeleton": "models/heroes/ann/ann.vnmskel",
        "m_nNumFrames": 2,
        "m_flDuration": 0.5,
        "m_bIsAdditive": false,
        "m_compressedPoseData": "words:0 0 0 0 0 65535",
        "m_compressedPoseOffsets": [0, 3],
        "m_trackCompressionSettings": [
            track([0.0, 0.0, 36.0], true), track([0.0, 0.0, 20.0], false),
            track([0.0, 5.0, -33.0], false), track([0.0, -5.0, -33.0], false),
        ],
    })
}

pub fn material(color: &str) -> Value {
    json!({
        "m_shaderName": "pbr.vfx",
        "m_intParams": [{ "m_name": "F_SELF_ILLUM", "m_nValue": 1 },
                        { "m_name": "F_RENDER_BACKFACES", "m_nValue": 1 }],
        "m_floatParams": [{ "m_name": "g_flSelfIllumScale1", "m_flValue": 2 }],
        "m_vectorParams": [{ "m_name": "g_vColorTint1", "m_value": [1, 0.5, 0, 0] }],
        "m_textureParams": [
            { "m_name": "g_tColor", "m_pValue": color },
            { "m_name": "g_tNormalRoughness", "m_pValue": "materials/flat.vtex" },
        ],
    })
}

pub fn hero() -> Hero {
    Hero {
        id: "hero_ann".into(),
        model: MODEL.into(),
        ..Hero::default()
    }
}

/// Everything of the hero by path, for tests to change.
pub fn all() -> HashMap<String, Vec<u8>> {
    let pose = |at: [f64; 3]| json!([at[0], at[1], at[2], 1, 0, 0, 0, 1]);
    [
        (MODEL, model().file()),
        (
            "models/heroes/ann/ann.vnmskel",
            file(&json!({
                "m_boneIDs": BONES,
                "m_parentIndices": [-1, 0, 0, 0],
                "m_parentSpaceReferencePose": [
                    pose([0.0, 0.0, 36.0]), pose([0.0, 0.0, 20.0]),
                    pose([0.0, 5.0, -33.0]), pose([0.0, -5.0, -33.0]),
                ],
            })),
        ),
        (
            "graphs/ann.vnmgraph",
            file(&json!({ "m_resources": ["graphs/ann.vnmgraph", "graphs/idle.vnmgraph"] })),
        ),
        (
            "graphs/idle.vnmgraph",
            file(&json!({ "m_resources": ["clips/weapon_stand_idle.vnmclip"] })),
        ),
        ("clips/weapon_stand_idle.vnmclip", file(&clip())),
        ("materials/ann.vmat", file(&material("materials/red.vtex"))),
        (
            "materials/other.vmat",
            file(&material("materials/flat.vtex")),
        ),
        ("materials/red.vtex", vtex(20, 8, 8, 1, &[7; 64])),
        ("materials/flat.vtex", vtex(4, 1, 1, 1, &[255, 0, 51, 255])),
    ]
    .into_iter()
    .map(|(path, bytes)| (compiled(path), bytes))
    .collect()
}

pub fn files(all: HashMap<String, Vec<u8>>) -> GameFiles {
    let mut files = GameFiles::default();
    files.put_memory_first(all);
    files
}
