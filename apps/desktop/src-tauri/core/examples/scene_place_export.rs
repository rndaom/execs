//! Writes the pack of one place, or of any camera in any installed map.
//!
//! `scene_place_export <tf2 folder> <out folder> <id>...`
//! `scene_place_export <tf2 folder> <out folder> <id> <map> <px,py,pz> <tx,ty,tz> <fov>`

use std::path::Path;
use std::time::Instant;

use execs_core::scene::files::GameFiles;
use execs_core::scene::place::build_place;
use execs_core::scene::places::{Camera, Kind, Place, PLACES};

fn point(text: &str) -> [f32; 3] {
    let parts: Vec<f32> = text.split(',').filter_map(|p| p.parse().ok()).collect();
    parts.try_into().expect("x,y,z")
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, out, rest @ ..] = &args[..] else {
        panic!("<tf2 folder> <out folder> <id>...");
    };
    let files = GameFiles::stock(Path::new(root));
    let places: Vec<Place> = match rest {
        [id, map, pos, target, fov] if pos.contains(',') => vec![Place {
            id: id.clone().leak(),
            name: id.clone().leak(),
            map: map.clone().leak(),
            kind: Kind::View,
            camera: Camera {
                pos: point(pos),
                target: point(target),
                fov: fov.parse().expect("fov"),
            },
            spots: &[],
        }],
        ids => PLACES
            .iter()
            .filter(|p| ids.is_empty() || ids.iter().any(|i| i == p.id))
            .copied()
            .collect(),
    };
    for place in &places {
        let start = Instant::now();
        match build_place(&files, place) {
            Ok(bytes) => {
                let took = start.elapsed().as_millis();
                let to = Path::new(out).join(format!("{}.pack", place.id));
                let part = to.with_extension("part");
                std::fs::write(&part, &bytes).expect("write");
                std::fs::rename(&part, &to).expect("rename");
                let size = bytes.len() as f64 / 1e6;
                println!("{}: {took} ms, {size:.1} MB, {}", place.id, to.display());
            }
            Err(error) => println!("{}: {error}", place.id),
        }
    }
}
