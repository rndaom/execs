//! The archives a picture is read from, the player's mods first.

use std::path::{Path, PathBuf};

use crate::scene::files::GameFiles;

const GAME: &str = "pak01_dir.vpk";

/// The game as Valve ships it, with the archive of one map on top of the main one.
pub fn game(citadel: &Path, map: Option<&str>) -> GameFiles {
    let map = map.map(|map| citadel.join("maps").join(format!("{map}.vpk")));
    let paths: Vec<PathBuf> = map.into_iter().chain([citadel.join(GAME)]).collect();
    // Text such as the heroes' names lies beside the archives.
    GameFiles::archives(paths.iter().map(PathBuf::as_path)).or_in(citadel)
}

/// The name a resource has once built: `x.vmdl` is in the archives as `x.vmdl_c`.
pub fn compiled(path: &str) -> String {
    format!("{path}_c")
}

/// Puts mods above everything already there; the first of them wins.
pub fn with_mods(mut files: GameFiles, mods: &[PathBuf]) -> GameFiles {
    for path in mods.iter().rev() {
        files.put_first(path);
    }
    files
}
