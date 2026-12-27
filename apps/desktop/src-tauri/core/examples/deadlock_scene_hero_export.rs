//! Dev tool: writes the packs of an installed Deadlock's heroes.
//! `deadlock_scene_hero_export <deadlock folder> <output folder> [hero id][=mod id] ...`
//! Mods are the lines of `mods.tsv` in the output folder: an id and a VPK's path.
//! Without ids it writes every hero.

use std::path::{Path, PathBuf};
use std::time::Instant;

use execs_core::deadlock::citadel_dir;
use execs_core::deadlock::scene::{files, hero, heroes};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, out, wanted @ ..] = &args[..] else {
        eprintln!(
            "usage: deadlock_scene_hero_export <deadlock folder> <output folder> [hero[=mod]] ..."
        );
        std::process::exit(2);
    };
    let out = Path::new(out);
    std::fs::create_dir_all(out.join("hero")).expect("output folder");
    let citadel = citadel_dir(Path::new(root));
    let list = std::fs::read_to_string(out.join("mods.tsv")).unwrap_or_default();
    let mods: Vec<(&str, PathBuf)> = list
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(id, path)| (id, PathBuf::from(path)))
        .collect();
    let game = files::game(&citadel, None);
    let heroes = heroes::list(&game);
    let jobs: Vec<(&str, Option<&str>)> = if wanted.is_empty() {
        heroes.iter().map(|h| (h.id.as_str(), None)).collect()
    } else {
        wanted
            .iter()
            .map(|w| match w.split_once('=') {
                Some((id, name)) => (id, Some(name)),
                None => (w.as_str(), None),
            })
            .collect()
    };
    for (id, name) in jobs {
        let Some(hero) = heroes.iter().find(|h| h.id == id) else {
            println!("{id}: no such hero");
            continue;
        };
        let used: Vec<PathBuf> = mods
            .iter()
            .filter(|(id, _)| Some(*id) == name)
            .map(|(_, path)| path.clone())
            .collect();
        let start = Instant::now();
        let files = files::with_mods(files::game(&citadel, None), &used);
        let look = name.map_or("stock".to_string(), |name| format!("mod-{name}"));
        match hero::build(&files, hero) {
            Ok(bytes) => {
                let path = out.join("hero").join(format!("{id}-{look}.glb"));
                println!(
                    "{id} {look}: {:.1} MB in {} ms",
                    bytes.len() as f64 / 1e6,
                    start.elapsed().as_millis()
                );
                std::fs::write(path, bytes).expect("write pack");
            }
            Err(error) => println!("{id} {look}: {error}"),
        }
    }
}
