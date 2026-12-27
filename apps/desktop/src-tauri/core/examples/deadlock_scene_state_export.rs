//! Dev tool: writes what the interface's preview shows of an installed Deadlock,
//! the list of heroes, mods and places and a picture for each hero.
//! `deadlock_scene_state_export <deadlock folder> <output folder>`
//! The mods are the lines of `mods.tsv` in the output folder: an id and a VPK's path.

use std::path::{Path, PathBuf};
use std::time::Instant;

use execs_core::deadlock::citadel_dir;
use execs_core::deadlock::scene::state::{ModState, State};
use execs_core::deadlock::scene::{files, heroes, touches};
use execs_core::deadlock::vpk_meta::compute_mod_conflicts;
use execs_core::vpk::map_vpk_entries;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, out] = &args[..] else {
        eprintln!("usage: deadlock_scene_state_export <deadlock folder> <output folder>");
        std::process::exit(2);
    };
    let out = Path::new(out);
    let files = files::game(&citadel_dir(Path::new(root)), None);
    let start = Instant::now();
    let heroes = heroes::list(&files);
    println!("{} heroes in {:?}", heroes.len(), start.elapsed());

    let portraits = out.join("portrait");
    std::fs::create_dir_all(&portraits).expect("output folder");
    let start = Instant::now();
    for hero in &heroes {
        println!("{} = {}, {}", hero.id, hero.name, hero.words.join(" "));
        match heroes::portrait(&files, hero) {
            Ok(bytes) => std::fs::write(portraits.join(format!("{}.png", hero.id)), bytes)
                .expect("write portrait"),
            Err(error) => println!("{}: {error}", hero.id),
        }
    }
    println!("portraits in {:?}", start.elapsed());

    let list = std::fs::read_to_string(out.join("mods.tsv")).unwrap_or_default();
    let mods: Vec<(&str, Vec<String>)> = list
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(id, path)| {
            let entries = map_vpk_entries(&PathBuf::from(path)).expect("readable mod");
            (id, entries.into_keys().collect())
        })
        .collect();
    let listed: Vec<(&str, &[String])> = mods.iter().map(|(id, p)| (*id, p.as_slice())).collect();
    let start = Instant::now();
    let shares = touches::shares(&listed, &heroes);
    let shown = listed
        .iter()
        .zip(shares)
        .map(|((id, paths), shares)| ModState {
            id: id.to_string(),
            name: id.to_string(),
            enabled: true,
            touches: touches::of(paths.iter().map(String::as_str), &heroes),
            shares,
        });
    let state = State {
        mods: shown.collect(),
        ..State::of_game(&heroes)
    };
    println!("{} mods in {:?}", state.mods.len(), start.elapsed());
    for own in &state.mods {
        println!("{}: {:?}, shares {}", own.id, own.touches, own.shares.len());
    }
    let write = |name: &str, text: Result<String, serde_json::Error>| {
        std::fs::write(out.join(name), text.expect("json")).expect("write list");
    };
    write("state.json", serde_json::to_string(&state));

    // Of every two mods, since the preview decides which of them are on.
    let input = |at: usize| {
        let (id, paths) = &mods[at];
        (id.to_string(), id.to_string(), 0, paths.clone())
    };
    let pairs = (0..mods.len()).flat_map(|a| (0..a).map(move |b| (b, a)));
    let conflicts = pairs.flat_map(|(a, b)| compute_mod_conflicts(&[input(a), input(b)]));
    let conflicts: Vec<_> = conflicts.collect();
    write("conflicts.json", serde_json::to_string(&conflicts));
}
