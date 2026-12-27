//! Writes the pack of one place, or of any camera in any installed map.
//!
//! `deadlock_scene_place_export <citadel folder> <out folder> <id>...`
//! `deadlock_scene_place_export <citadel folder> <out folder> <id> <map> <px,py,pz> <tx,ty,tz> <fov>`

use std::path::Path;
use std::time::Instant;

use execs_core::deadlock::scene::files::game;
use execs_core::deadlock::scene::place::build_place;
use execs_core::deadlock::scene::places::{Camera, Kind, Place, Spot, PLACES};

fn point(text: &str) -> [f32; 3] {
    let parts: Vec<f32> = text.split(',').filter_map(|p| p.parse().ok()).collect();
    parts.try_into().expect("x,y,z")
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [citadel, out, rest @ ..] = &args[..] else {
        panic!("<citadel folder> <out folder> <id>...");
    };
    let places: Vec<Place> = match rest {
        [id, map, pos, target, fov] if pos.contains(',') => vec![Place {
            id: id.clone().leak(),
            name: id.clone().leak(),
            map: map.clone().leak(),
            kind: Kind::Hero,
            camera: Camera {
                pos: point(pos),
                target: point(target),
                fov: fov.parse().expect("fov"),
            },
            hero: Spot {
                pos: point(target),
                yaw: 0.0,
            },
            duel: None,
        }],
        ids => PLACES
            .iter()
            .filter(|p| ids.is_empty() || ids.iter().any(|i| i == p.id))
            .copied()
            .collect(),
    };
    let free = rest.len() == 5 && rest[2].contains(',');
    for place in &places {
        let files = game(Path::new(citadel), Some(place.map));
        let start = Instant::now();
        match build_place(&files, place, !free) {
            Ok(bytes) => {
                let took = start.elapsed().as_millis();
                let to = Path::new(out).join(format!("{}.glb", place.id));
                let part = to.with_extension("part");
                std::fs::write(&part, &bytes).expect("write");
                std::fs::rename(&part, &to).expect("rename");
                let size = bytes.len() as f64 / 1e6;
                println!("{}: {took} ms, {size:.1} MB, {}", place.id, to.display());
                for name in missing(&bytes) {
                    println!("{}: can't read {name}", place.id);
                }
            }
            Err(error) => println!("{}: {error}", place.id),
        }
    }
}

/// The models and materials the pack says it lacks.
fn missing(pack: &[u8]) -> Vec<String> {
    let len = u32::from_le_bytes(pack[12..16].try_into().expect("a pack")) as usize;
    let json: serde_json::Value = serde_json::from_slice(&pack[20..20 + len]).expect("a pack");
    let names = &json["scenes"][0]["extras"]["missing"];
    serde_json::from_value(names.clone()).expect("a list")
}
