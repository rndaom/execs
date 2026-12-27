//! Builds the HP bar preview scene from the player's installed Deadlock files.

pub(in crate::deadlock) mod bc7;
mod glb;
pub(in crate::deadlock) mod kv;
mod material;
pub(in crate::deadlock) mod meshopt;
pub(in crate::deadlock) mod model;
mod scene;
pub(in crate::deadlock) mod texture;
pub(in crate::deadlock) mod world;

pub use scene::build;

use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

/// Raise when the scene builder's output changes, so cached scenes are rebuilt.
const BUILDER_VERSION: u32 = 1;
const ARCHIVES: [&str; 2] = ["maps/dl_hideout.vpk", "pak01_dir.vpk"];
/// Larger cached files are ignored and rebuilt.
pub const MAX_SCENE_BYTES: usize = 96 * 1024 * 1024;

/// Identifies the game files a cached scene was built from.
fn cache_key(citadel: &Path) -> Option<String> {
    let mut key = format!("v{BUILDER_VERSION}");
    for rel in ARCHIVES {
        let meta = std::fs::metadata(citadel.join(rel)).ok()?;
        let modified = meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs();
        key.push_str(&format!(" {rel}:{}:{modified}", meta.len()));
    }
    Some(key)
}

/// Returns the preview scene for the Deadlock install's `game/citadel` folder, built
/// from the game's own files and cached as `hideout.glb` in `cache_dir`.
pub fn load_or_build(citadel: &Path, cache_dir: &Path) -> Result<Vec<u8>, String> {
    load_or_build_with(citadel, cache_dir, build)
}

fn load_or_build_with(
    citadel: &Path,
    cache_dir: &Path,
    build: impl FnOnce(&Path) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    static BUILDING: Mutex<()> = Mutex::new(());
    let _guard = BUILDING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let key = cache_key(citadel).ok_or("The Deadlock game files were not found.")?;
    let glb_path = cache_dir.join("hideout.glb");
    let key_path = cache_dir.join("hideout.key");
    if std::fs::read_to_string(&key_path).is_ok_and(|k| k == key) {
        if let Ok(bytes) = crate::hash::read_small_file_bounded(&glb_path, MAX_SCENE_BYTES) {
            return Ok(bytes);
        }
    }
    let bytes = build(citadel)?;
    // The key is written last, so an interrupted write is rebuilt next time.
    let _ = std::fs::remove_file(&key_path);
    // Without a cache the scene is only slower to open next time.
    let _ = crate::hash::write_atomic(&glb_path, &bytes)
        .and_then(|()| crate::hash::write_atomic(&key_path, key.as_bytes()));
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_install() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for rel in ARCHIVES {
            let path = dir.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"not a real archive").unwrap();
        }
        dir
    }

    #[test]
    fn missing_install_writes_nothing() {
        let game = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        assert!(load_or_build(game.path(), cache.path()).is_err());
        assert_eq!(std::fs::read_dir(cache.path()).unwrap().count(), 0);
    }

    #[test]
    fn reuses_a_scene_built_from_the_same_files() {
        let game = fake_install();
        let cache = tempfile::tempdir().unwrap();
        std::fs::write(cache.path().join("hideout.glb"), b"cached scene").unwrap();
        std::fs::write(
            cache.path().join("hideout.key"),
            cache_key(game.path()).unwrap(),
        )
        .unwrap();
        assert_eq!(
            load_or_build(game.path(), cache.path()).unwrap(),
            b"cached scene"
        );
    }

    #[test]
    fn shows_a_new_scene_that_cannot_be_cached() {
        let game = fake_install();
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        std::fs::write(&cache, b"not a folder").unwrap();
        assert_eq!(
            load_or_build_with(game.path(), &cache, |_| Ok(b"scene".to_vec())).unwrap(),
            b"scene"
        );
    }

    #[test]
    fn rebuilds_when_the_game_files_change() {
        let game = fake_install();
        let cache = tempfile::tempdir().unwrap();
        std::fs::write(cache.path().join("hideout.glb"), b"cached scene").unwrap();
        std::fs::write(cache.path().join("hideout.key"), "v0 stale").unwrap();
        // The stale scene is not served; the fake archives cannot be rebuilt from.
        assert!(load_or_build(game.path(), cache.path()).is_err());
    }
}
