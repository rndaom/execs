use std::cell::Cell;
use std::time::{Duration, Instant};

use super::*;
use crate::deadlock::kv3::{
    encode_kv3_v5, Kv3Document, Kv3Node, Kv3Value, Source2Block, Source2Resource,
    KV3_FORMAT_GENERIC_GUID,
};
use crate::deadlock::scene::places::{Kind, Spot};

type Files = HashMap<String, Vec<u8>>;

const PLACE: Place = Place {
    id: "test",
    name: "Test",
    map: "m",
    kind: Kind::Hero,
    camera: Camera {
        pos: [0.0, 1.2, 5.0],
        target: [0.0, 1.0, 0.0],
        fov: 40.0,
    },
    hero: Spot {
        pos: [0.0; 3],
        yaw: 0.0,
    },
    duel: None,
};

fn object<const N: usize>(fields: [(&str, Kv3Node); N]) -> Kv3Node {
    let named = fields.into_iter().map(|(k, v)| (k.to_string(), v));
    Kv3Node::object(named.collect())
}
fn list(items: Vec<Kv3Node>) -> Kv3Node {
    Kv3Node::plain(Kv3Value::Array(items))
}
fn numbers(items: &[f32]) -> Kv3Node {
    list(items.iter().map(|&v| number(v)).collect())
}
fn number(v: f32) -> Kv3Node {
    Kv3Node::double(f64::from(v))
}
fn string(v: &str) -> Kv3Node {
    Kv3Node::string(v)
}
fn kv(root: Kv3Node) -> Vec<u8> {
    encode_kv3_v5(&Kv3Document {
        format_guid: KV3_FORMAT_GENERIC_GUID,
        root,
    })
}
fn resource(blocks: Vec<(&[u8; 4], Vec<u8>)>) -> Vec<u8> {
    let blocks = blocks.into_iter();
    Source2Resource {
        header_version: 12,
        resource_version: 1,
        blocks: blocks
            .map(|(kind, data)| Source2Block { kind: *kind, data })
            .collect(),
        streaming_tail: Vec::new(),
    }
    .serialize()
}

fn draw(material: &str, first: usize, count: usize) -> Kv3Node {
    let buffer = |i: f32| {
        object([
            ("m_hBuffer", number(i)),
            ("m_nBindOffsetBytes", number(0.0)),
        ])
    };
    object([
        ("m_nPrimitiveType", string("RENDER_PRIM_TRIANGLES")),
        ("m_nStartIndex", number(first as f32)),
        ("m_nIndexCount", number(count as f32)),
        ("m_nBaseVertex", number(0.0)),
        ("m_material", string(material)),
        ("m_vTintColor", numbers(&[1.0; 3])),
        ("m_bHasBakedLightingFromLightMap", Kv3Node::bool(true)),
        ("m_indexBuffer", buffer(0.0)),
        ("m_vertexBuffers", list(vec![buffer(0.0)])),
    ])
}

/// A model of squares, each given by three of its corners in game units.
fn squares(squares: &[[V3; 3]], draws: Vec<Kv3Node>) -> Vec<u8> {
    let (mut vertices, mut indices) = (Vec::new(), Vec::new());
    for (i, [a, b, c]) in squares.iter().enumerate() {
        let d = add(sub(*b, *a), *c);
        let normal = unit(cross(sub(*b, *a), sub(*c, *a)));
        for (corner, uv) in
            [*a, *b, d, *c]
                .iter()
                .zip([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]])
        {
            let all = [&corner[..], &normal, &uv].concat();
            vertices.extend(all.iter().flat_map(|v| v.to_le_bytes()));
            vertices.extend(uv.iter().flat_map(|v| v.to_le_bytes()));
        }
        for k in [0, 1, 2, 0, 2, 3] {
            indices.extend((i as u16 * 4 + k).to_le_bytes());
        }
    }
    let field = |name: &str, index: f32, format: f32, offset: f32| {
        object([
            ("m_pSemanticName", string(name)),
            ("m_nSemanticIndex", number(index)),
            ("m_Format", number(format)),
            ("m_nOffset", number(offset)),
        ])
    };
    let fields = list(vec![
        field("POSITION", 0.0, 6.0, 0.0),
        field("NORMAL", 0.0, 6.0, 12.0),
        field("TEXCOORD", 0.0, 16.0, 24.0),
        field("texcoord", 3.0, 16.0, 32.0),
    ]);
    let buffer = |block: f32, count: usize, size: f32, fields| {
        object([
            ("m_nBlockIndex", number(block)),
            ("m_nElementCount", number(count as f32)),
            ("m_nElementSizeInBytes", number(size)),
            ("m_inputLayoutFields", fields),
        ])
    };
    let mesh = object([
        ("m_nMeshIndex", number(0.0)),
        ("m_nDataBlock", number(2.0)),
        (
            "m_vertexBuffers",
            list(vec![buffer(3.0, squares.len() * 4, 40.0, fields)]),
        ),
        (
            "m_indexBuffers",
            list(vec![buffer(4.0, squares.len() * 6, 2.0, list(Vec::new()))]),
        ),
    ]);
    let bounds = object([
        ("m_vMinBounds", numbers(&[-800.0; 3])),
        ("m_vMaxBounds", numbers(&[800.0; 3])),
    ]);
    let scene = object([
        ("m_drawBounds", list(vec![bounds; draws.len()])),
        ("m_drawCalls", list(draws)),
    ]);
    resource(vec![
        (b"DATA", kv(object([("m_name", string("model"))]))),
        (b"CTRL", kv(object([("embedded_meshes", list(vec![mesh]))]))),
        (b"MDAT", kv(object([("m_sceneObjects", list(vec![scene]))]))),
        (b"MVTX", vertices),
        (b"MIDX", indices),
    ])
}

fn placed(model: &str) -> Kv3Node {
    object([
        ("m_renderableModel", string(model)),
        ("m_vTintColor", numbers(&[1.0; 4])),
        (
            "m_vTransform",
            numbers(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
        ),
    ])
}

fn node(objects: Vec<Kv3Node>) -> Vec<u8> {
    let root = object([("m_sceneObjects", list(objects))]);
    resource(vec![(b"DATA", kv(root))])
}

fn texture(format: u8, side: u16, pixels: &[u8]) -> Vec<u8> {
    let mut head = vec![0; 40];
    for v in [0.5f32, 0.25, 0.125, 1.0].iter().enumerate() {
        head[4 + v.0 * 4..][..4].copy_from_slice(&v.1.to_le_bytes());
    }
    for at in [20, 22] {
        head[at..at + 2].copy_from_slice(&side.to_le_bytes());
    }
    head[24] = 1;
    head[26] = format;
    head[27] = 1;
    let mut raw = resource(vec![(b"DATA", head)]);
    let size = (raw.len() as u32).to_le_bytes();
    raw[..4].copy_from_slice(&size);
    raw.extend_from_slice(pixels);
    raw
}

fn material() -> Vec<u8> {
    let param = object([
        ("m_name", string("g_tColor")),
        ("m_pValue", string("a.vtex")),
    ]);
    let root = object([
        ("m_shaderName", string("pbr.vfx")),
        ("m_textureParams", list(vec![param])),
    ]);
    resource(vec![(b"DATA", kv(root))])
}

/// Floor, back wall, a sign between the camera and the hero, and a wall behind
/// the camera, in game units: forward is z, left is x, up is y.
fn room() -> Files {
    let all = [
        [
            [-200.0, -200.0, 8.0],
            [200.0, -200.0, 8.0],
            [-200.0, 200.0, 8.0],
        ],
        [
            [-150.0, -200.0, 0.0],
            [-150.0, 200.0, 0.0],
            [-150.0, -200.0, 200.0],
        ],
        [[80.0, -10.0, 8.0], [80.0, 10.0, 8.0], [80.0, -10.0, 70.0]],
        [
            [600.0, 200.0, 0.0],
            [600.0, -200.0, 0.0],
            [600.0, 200.0, 200.0],
        ],
    ];
    let draws = (0..all.len()).map(|i| draw("a.vmat", i * 6, 6));
    let model = squares(&all, draws.collect());
    let light = object([
        ("classname", string("light_environment")),
        ("angles", numbers(&[45.0, 0.0, 0.0])),
        ("color", numbers(&[255.0, 128.0, 0.0])),
        ("brightness", string("0.5")),
    ]);
    let volume = || object([("classname", string("env_combined_light_probe_volume"))]);
    let entity = |values| object([("keyValues3Data", object([("values", values)]))]);
    let entities = [light, volume(), volume()].map(entity).to_vec();
    let entities = object([("m_entityKeyValues", list(entities))]);
    let block = shrink::bc6h(&[[0.5, 0.25, 0.125]; 16]);
    Files::from([
        (
            "maps/m/worldnodes/n0.vwnod_c".into(),
            node(vec![placed("a.vmdl")]),
        ),
        (
            "maps/m/entities/default_ents.vents_c".into(),
            resource(vec![(b"DATA", kv(entities))]),
        ),
        (
            "maps/m/lightmaps/directional_irradiance_sh2_dc.vtex_c".into(),
            texture(19, 64, &block.repeat(256)),
        ),
        ("a.vmdl_c".into(), model),
        ("a.vmat_c".into(), material()),
        ("a.vtex_c".into(), texture(4, 4, &[200; 64])),
    ])
}

fn made_at(files: Files, place: &Place) -> Result<Vec<u8>, String> {
    let mut game = GameFiles::default();
    game.put_memory_first(files);
    build_place(&game.recording(), place, true)
}

fn made(files: Files) -> Result<Vec<u8>, String> {
    made_at(files, &PLACE)
}

fn json(pack: &[u8]) -> Value {
    let len = u32::from_le_bytes(pack[12..16].try_into().unwrap()) as usize;
    serde_json::from_slice(&pack[20..20 + len]).unwrap()
}

#[test]
fn builds_what_the_camera_sees() {
    let pack = json(&made(room()).unwrap());
    let extras = &pack["scenes"][0]["extras"];
    // The floor is eight units higher than the spot says.
    let height = extras["meta"]["hero"]["pos"][1].as_f64().unwrap();
    assert!((height - 0.2032).abs() < 1e-3, "{height}");
    assert!(extras["lightmap"].is_number() && extras["lightdir"].is_null());
    assert!(extras["meta"]["sun"]["color"][0].as_f64().unwrap() > 0.4);
    assert_eq!(pack["materials"][0]["extras"]["kind"], "lm");
    // The floor and the back wall; not the sign, nor what is behind the camera.
    let indices = &pack["meshes"][0]["primitives"][0]["indices"];
    let count = &pack["accessors"][indices.as_u64().unwrap() as usize]["count"];
    assert_eq!(count, 12);
}

#[test]
fn a_wall_before_the_hero_is_an_error() {
    let mut files = room();
    let all = [
        [
            [-200.0, -200.0, 0.0],
            [200.0, -200.0, 0.0],
            [-200.0, 200.0, 0.0],
        ],
        [
            [80.0, -300.0, 0.0],
            [80.0, 300.0, 0.0],
            [80.0, -300.0, 170.0],
        ],
    ];
    files.insert(
        "a.vmdl_c".into(),
        squares(&all, vec![draw("a.vmat", 0, 12)]),
    );
    assert!(made(files).unwrap_err().contains("in front of the hero"));
}

#[test]
fn two_heroes_stand_where_they_see_each_other() {
    let meta = |hero: V3, enemy: V3| {
        let duel = Some(Duel { hero, enemy });
        let pack = json(&made_at(room(), &Place { duel, ..PLACE }).unwrap());
        pack["scenes"][0]["extras"]["meta"].clone()
    };
    let free = meta([2.0, 0.0, 3.0], [2.0, 0.0, -2.0]);
    for who in ["hero", "enemy"] {
        let height = free["duel"][who]["pos"][1].as_f64().unwrap();
        assert!((height - 0.2032).abs() < 1e-3, "{height}");
    }
    let turn = |who: &str| free["duel"][who]["yaw"].as_f64().unwrap();
    assert!((turn("enemy") - turn("hero")).abs() > 3.1);
    // The back wall stands between these.
    assert!(meta([2.0, 0.0, -2.0], [2.0, 0.0, -4.8])["duel"].is_null());
}

#[test]
fn damaged_files_never_panic() {
    let files = room();
    for (name, whole) in &files {
        let step = (whole.len() / 120).max(1);
        for at in (0..whole.len()).step_by(step) {
            let mut cut = files.clone();
            cut.insert(name.clone(), whole[..at].to_vec());
            let _ = made(cut);
            for value in [0, 0x7f, 0xff] {
                let mut bad = files.clone();
                bad.get_mut(name).unwrap()[at] = value;
                if let Ok(pack) = made(bad) {
                    json(&pack);
                }
            }
        }
    }
}

/// Small files that ask for far more than any map does.
fn soon(files: Files) -> Result<Vec<u8>, String> {
    let start = Instant::now();
    let out = made(files);
    assert!(start.elapsed() < Duration::from_secs(20));
    out
}

#[test]
fn past_a_limit_there_is_no_place() {
    let within = |change: fn(&mut Limits)| {
        let mut game = GameFiles::default();
        game.put_memory_first(room());
        let mut limits = LIMITS;
        change(&mut limits);
        build_within(&game.recording(), &PLACE, true, &limits, &|| Pace::Full)
    };
    assert!(within(|_| ()).is_ok());
    let changes: [fn(&mut Limits); 7] = [
        |l| l.items = 1,
        |l| l.corners = 5,
        |l| l.triangles = 3,
        |l| l.texture_bytes = 60,
        |l| l.model_bytes = 1000,
        |l| l.calls = 1,
        |l| l.volumes = 1,
    ];
    for change in changes {
        assert_eq!(within(change), Err(TOO_LARGE.to_string()));
    }
}

#[test]
fn a_model_that_cannot_be_read_is_an_error() {
    let mut files = room();
    files.insert("a.vmdl_c".into(), vec![1; 2000]);
    assert_eq!(made(files), Err(DAMAGED.to_string()));
}

/// The model of `squares` in the older layout: one block with all buffers.
fn old_squares(all: &[[V3; 3]], draws: Vec<Kv3Node>) -> Vec<u8> {
    let new = Source2Resource::parse(&squares(all, draws)).unwrap();
    let block = |i: usize| new.blocks[i].data.clone();
    let (vertices, indices) = (block(3), block(4));
    let fields = [("POSITION", 6, 0), ("NORMAL", 6, 12), ("TEXCOORD", 16, 24)];
    let data = 64 + fields.len() * 56;
    let words =
        |all: &[usize]| -> Vec<u8> { all.iter().flat_map(|n| (*n as u32).to_le_bytes()).collect() };
    let (count, size) = (all.len() * 4, vertices.len());
    // Two lists, then one entry of each; offsets count from where they stand.
    let mut raw = words(&[16, 1, 32, 1, count, 40, 40, 3, data - 32, size]);
    raw.extend(words(&[
        all.len() * 6,
        2,
        0,
        0,
        data + size - 56,
        indices.len(),
    ]));
    for (name, format, offset) in fields {
        let mut one = name.as_bytes().to_vec();
        one.resize(32, 0);
        one.extend(words(&[0, format, offset, 0, 0, 0]));
        raw.extend(one);
    }
    raw.extend(vertices);
    raw.extend(indices);
    let mesh = [
        ("mesh_index", 0.0),
        ("data_block", 2.0),
        ("vbib_block", 3.0),
    ];
    let mesh = object(mesh.map(|(key, n)| (key, number(n))));
    resource(vec![
        (b"DATA", block(0)),
        (b"CTRL", kv(object([("embedded_meshes", list(vec![mesh]))]))),
        (b"MDAT", block(2)),
        (b"MBUF", raw),
    ])
}

#[test]
fn older_models_look_the_same() {
    let squares_of = [[[-9.0, -9.0, 0.0], [9.0, -9.0, 0.0], [-9.0, 9.0, 0.0]]];
    let read = |raw: Vec<u8>| {
        let mut files = GameFiles::default();
        files.put_memory_first([("a.vmdl_c".to_string(), raw)].into());
        let budget = Budget::new(1 << 20, 100);
        let model = Model::open(&files, "a.vmdl", &budget)?;
        let shape = model.shapes(&files, &[0], &budget).remove(&0)?;
        let all = [(0, vec![true; shape.points.len()])].into();
        let part = model.corners(&files, &all, &budget).remove(&0)?;
        assert_eq!(part.points, shape.points);
        Some((part.points, part.normals, part.uvs, shape.triangles))
    };
    let draws = || vec![draw("a.vmat", 0, 6)];
    let old = old_squares(&squares_of, draws());
    assert!(read(old.clone()).is_some());
    assert_eq!(read(old.clone()), read(squares(&squares_of, draws())));
    for at in 0..old.len() {
        for value in [0, 0x7f, 0xff] {
            let mut bad = old.clone();
            bad[at] = value;
            read(bad);
        }
        read(old[..at].to_vec());
    }
}

#[test]
fn only_trifles_that_cannot_be_read_are_left_out() {
    let with = |scale: f32, times: usize| {
        let mut files = room();
        let floor = [[-9.0, -9.0, 0.0], [9.0, -9.0, 0.0], [-9.0, 9.0, 0.0]];
        let model = squares(&[floor], vec![draw("a.vmat", 999, 6)]);
        files.insert("b.vmdl_c".into(), model);
        let mut other = placed("b.vmdl");
        let mut rows = [0.0; 12];
        [rows[0], rows[5], rows[10]] = [scale; 3];
        other.set_field("m_vTransform", numbers(&rows));
        let mut all = vec![other; times];
        all.push(placed("a.vmdl"));
        let raw = node(all);
        files.insert("maps/m/worldnodes/n0.vwnod_c".into(), raw);
        made(files)
    };
    let pack = json(&with(0.005, 1).unwrap());
    let missing = &pack["scenes"][0]["extras"]["missing"];
    assert_eq!(*missing, serde_json::json!(["b.vmdl"]));
    assert_eq!(with(0.005, MAX_MISSING + 1), Err(DAMAGED.to_string()));
    assert_eq!(with(1.0, 1), Err(DAMAGED.to_string()));
}

#[test]
fn a_picture_that_cannot_be_read_becomes_plain() {
    let mut files = room();
    files.insert("a.vtex_c".into(), vec![1; 2000]);
    let pack = json(&made(files).unwrap());
    assert_eq!(pack["materials"][0]["extras"]["kind"], "lm");
}

#[test]
fn materials_that_cannot_be_read_become_plain() {
    // The sign, or the whole room.
    let without = |name: &'static str, small: bool| {
        let mut files = room();
        let all = [
            [
                [-200.0, -200.0, 8.0],
                [200.0, -200.0, 8.0],
                [-200.0, 200.0, 8.0],
            ],
            [
                [-150.0, -200.0, 0.0],
                [-150.0, 200.0, 0.0],
                [-150.0, -200.0, 200.0],
            ],
            [
                [-100.0, -30.0, 9.0],
                [-100.0, -20.0, 9.0],
                [-100.0, -30.0, 19.0],
            ],
        ];
        let names = if small {
            ["a.vmat", "a.vmat", name]
        } else {
            [name, name, "a.vmat"]
        };
        let draws = names
            .iter()
            .enumerate()
            .map(|(i, name)| draw(name, i * 6, 6));
        files.insert("a.vmdl_c".into(), squares(&all, draws.collect()));
        files.insert("bad.vmat_c".into(), vec![1; 2000]);
        made(files).map(|pack| json(&pack))
    };
    for name in ["bad.vmat", "nowhere.vmat"] {
        let pack = without(name, true).unwrap();
        assert_eq!(
            pack["scenes"][0]["extras"]["missing"],
            serde_json::json!([name])
        );
        assert_eq!(pack["materials"].as_array().unwrap().len(), 2);
        assert_eq!(without(name, false), Err(DAMAGED.to_string()));
    }
    let pack = without("materials/editor/clear.vmat", true).unwrap();
    assert_eq!(
        pack["scenes"][0]["extras"]["missing"],
        serde_json::json!([])
    );
    assert_eq!(pack["materials"].as_array().unwrap().len(), 1);
}

#[test]
fn a_model_placed_too_often_ends_soon() {
    let mut files = room();
    let floor = [
        [-200.0, -200.0, 0.0],
        [200.0, -200.0, 0.0],
        [-200.0, 200.0, 0.0],
    ];
    let model = squares(&[floor], vec![draw("a.vmat", 0, 6); 60]);
    files.insert("a.vmdl_c".into(), model);
    let raw = node(vec![placed("a.vmdl"); 20_000]);
    files.insert("maps/m/worldnodes/n0.vwnod_c".into(), raw);
    assert!(soon(files).is_err());
}

#[test]
fn many_names_of_crowded_files_end_soon() {
    let crowded = |key: &'static str| {
        let values = list(vec![number(0.0); 300_000]);
        resource(vec![(b"DATA", kv(object([(key, values)])))])
    };
    let mut files = room();
    let (names, raw): (Vec<String>, _) = (
        (0..200).map(|i| format!("m{i}.vmdl")).collect(),
        crowded("m_refMeshGroupMasks"),
    );
    for name in &names {
        files.insert(format!("{name}_c"), raw.clone());
    }
    let raw = node(names.iter().map(|name| placed(name)).collect());
    files.insert("maps/m/worldnodes/n0.vwnod_c".into(), raw);
    assert_eq!(soon(files), Err(TOO_LARGE.to_string()));

    let mut files = room();
    let floor = [
        [-200.0, -200.0, 0.0],
        [200.0, -200.0, 0.0],
        [-200.0, 200.0, 0.0],
    ];
    let names: Vec<String> = (0..200).map(|i| format!("m{i}.vmat")).collect();
    let raw = crowded("m_floatParams");
    for name in &names {
        files.insert(format!("{name}_c"), raw.clone());
    }
    let draws = names.iter().map(|name| draw(name, 0, 6)).collect();
    files.insert("a.vmdl_c".into(), squares(&[floor], draws));
    assert_eq!(soon(files), Err(TOO_LARGE.to_string()));
}

#[test]
fn one_model_cannot_unpack_without_end() {
    let floor = [
        [-200.0, -200.0, 0.0],
        [200.0, -200.0, 0.0],
        [-200.0, 200.0, 0.0],
    ];
    let draws = vec![draw("a.vmat", 0, 6); MAX_CALLS_TESTED];
    let mut files = GameFiles::default();
    files.put_memory_first([("a.vmdl_c".to_string(), squares(&[floor], draws))].into());
    let model = Model::open(&files, "a.vmdl", &Budget::new(1 << 24, MAX_CALLS_TESTED)).unwrap();
    let budget = Budget::new(1 << 20, MAX_CALLS_TESTED);
    let all: Vec<usize> = (0..model.calls.len()).collect();
    let some = all.iter().map(|&i| (i, vec![true; 4])).collect();
    // Each takes 400 bytes at least.
    assert!(model.corners(&files, &some, &budget).len() < (1 << 20) / 400);
    assert!(budget.spent());
    assert!(Model::open(&files, "a.vmdl", &budget).is_none());
}

const MAX_CALLS_TESTED: usize = 4000;

#[test]
fn draw_calls_that_do_not_exist_are_left_out() {
    let mut files = room();
    let part = |call: f32| object([("m_nDrawCallIndex", number(call))]);
    let aggregate = object([
        ("m_renderableModel", string("a.vmdl")),
        (
            "m_aggregateMeshes",
            list([1e30, -1.0, 99.0].map(part).to_vec()),
        ),
    ]);
    let root = object([
        ("m_sceneObjects", list(vec![placed("a.vmdl")])),
        ("m_aggregateSceneObjects", list(vec![aggregate])),
    ]);
    let raw = resource(vec![(b"DATA", kv(root))]);
    files.insert("maps/m/worldnodes/n0.vwnod_c".into(), raw);
    made(files).unwrap();
}

#[test]
fn numbers_out_of_range_are_left_out() {
    let mut files = room();
    let mut far = placed("a.vmdl");
    far.set_field("m_vTransform", numbers(&[1e38; 12]));
    let raw = node(vec![placed("a.vmdl"), far]);
    files.insert("maps/m/worldnodes/n0.vwnod_c".into(), raw);
    let pack = json(&made(files).unwrap());
    for accessor in pack["accessors"].as_array().unwrap() {
        if let Some(high) = accessor["max"].as_array() {
            assert!(high.iter().all(|v| v.as_f64().unwrap().abs() < 1e4));
        }
    }
}

#[test]
fn pictures_have_a_largest_size() {
    let open = |side: u16| {
        let mut files = GameFiles::default();
        let pixels = vec![0; usize::from(side) * usize::from(side)];
        files.put_memory_first([("a.vtex_c".to_string(), texture(33, side, &pixels))].into());
        let picture = Picture::open(&files, "a.vtex").unwrap();
        picture.texture(&files, 64, true).map(|t| t.mips[0].len())
    };
    assert_eq!(open(64), Some(64 * 64 * 4));
    assert_eq!(open(4096), None);
}

#[test]
fn pictures_without_smaller_levels_get_them() {
    let mut files = GameFiles::default();
    let block = shrink::bc4(&std::array::from_fn(|i| if i % 4 < 2 { 0.2 } else { 0.6 }));
    let raw = texture(27, 256, &block.repeat(64 * 64));
    files.put_memory_first([("a.vtex_c".to_string(), raw)].into());
    let picture = Picture::open(&files, "a.vtex").unwrap();
    let made = picture.texture(&files, 64, true).unwrap();
    assert_eq!((made.width, made.height, made.mips.len()), (64, 64, 7));
    assert!(made.mips[0][0].abs_diff(102) < 3);
}

#[test]
fn memory_can_be_used_again_but_not_forever() {
    let budget = Budget::new(100, 1);
    let mut times = 0;
    while budget.bytes(60).is_some() {
        budget.back(60);
        times += 1;
    }
    assert_eq!(times, 6);
    assert!(budget.spent());
    let budget = Budget::new(100, 1);
    assert!(budget.bytes(60).is_some() && budget.bytes(60).is_none());
}

#[test]
fn a_build_can_be_quiet_or_stopped() {
    let paced = |pace: &dyn Fn() -> Pace| {
        let mut game = GameFiles::default();
        game.put_memory_first(room());
        build_within(&game.recording(), &PLACE, true, &LIMITS, pace)
    };
    let asked = Cell::new(0);
    let quiet = paced(&|| {
        asked.set(asked.get() + 1);
        Pace::Quiet
    });
    assert_eq!(paced(&|| Pace::Full), quiet);
    for stop in 0..asked.get() {
        asked.set(0);
        let stopped = paced(&|| {
            asked.set(asked.get() + 1);
            if asked.get() > stop {
                Pace::Stop
            } else {
                Pace::Full
            }
        });
        assert_eq!(stopped, Err(STOPPED.into()));
        assert_eq!(asked.get(), stop + 1);
    }
}
