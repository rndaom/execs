//! Dev tool: pack HUDs the way the app does and print how long it took.
//! `cargo run --release --features probes --example scene_hud_export -- <tf2 root> <out folder> [name=<pack>[+<pack on top>]]...`

use std::path::Path;
use std::time::Instant;

use execs_core::scene::files::GameFiles;
use execs_core::scene::hud;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, out, huds @ ..] = &args[..] else {
        eprintln!(
            "usage: scene_hud_export <tf2 root> <out folder> [name=<folder or .vpk>[+...]]..."
        );
        return;
    };
    let stock = GameFiles::stock(Path::new(root));
    let mut looks = vec![("stock".to_string(), stock.clone())];
    for hud in huds {
        let (name, path) = hud.split_once('=').unwrap_or(("hud", hud));
        let mut files = stock.clone();
        for layer in path.split('+') {
            if !files.put_first(Path::new(layer)) {
                println!("{name}: {layer} is not a folder or .vpk");
            }
        }
        looks.push((name.to_string(), files));
    }
    for (name, files) in looks {
        let mut best = f64::MAX;
        let mut pack = Err(String::new());
        for _ in 0..5 {
            let start = Instant::now();
            pack = hud::build(&files);
            best = best.min(start.elapsed().as_secs_f64() * 1000.0);
        }
        match pack {
            Ok(bytes) => {
                let target = Path::new(out).join(format!("{name}.pack"));
                let part = target.with_extension("part");
                let saved =
                    std::fs::write(&part, &bytes).and_then(|()| std::fs::rename(&part, &target));
                println!("{name}: {best:.1} ms, {} KB, {saved:?}", bytes.len() / 1024);
            }
            Err(error) => println!("{name}: {error}"),
        }
    }
}
