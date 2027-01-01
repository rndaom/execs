//! Finished packs kept on disk, the longest unused removed first.
//!
//! Beside the packs of one picture lies the list of paths its builds asked
//! for. A pack is still good while every one of them leads to the same file.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;

use super::files::{GameFiles, Lookups};
use crate::hash::{sha256_hex, write_atomic};

/// Enough for every class with a good number of weapons and the places.
const MAX_BYTES: u64 = 400 * 1024 * 1024;
/// Mods bring materials of their own, so each can ask for other paths.
const MAX_LISTS: usize = 16;
const MAX_LISTS_BYTES: u64 = 16 * 1024 * 1024;

/// For each build of one picture that asked for other paths, those paths.
type Lists = Vec<Vec<String>>;

pub struct Cache {
    dir: PathBuf,
    limit: u64,
}

/// Requests for the same pack wait for the first one to build it.
fn turn(path: &Path) -> Arc<Mutex<()>> {
    static BUSY: Mutex<Option<HashMap<PathBuf, Arc<Mutex<()>>>>> = Mutex::new(None);
    let mut busy = BUSY.lock().unwrap_or_else(PoisonError::into_inner);
    let busy = busy.get_or_insert_default();
    busy.retain(|_, waiting| Arc::strong_count(waiting) > 1);
    busy.entry(path.to_path_buf()).or_default().clone()
}

/// The time a file was written doubles as the time it was last used.
fn touch(path: &Path) {
    let file = std::fs::File::options().append(true).open(path);
    let _ = file.and_then(|file| file.set_modified(SystemTime::now()));
}

/// Whether a file here is a finished pack and all of it: a disk that filled up or a
/// lost write leaves one that is shorter or blank.
fn is_whole(pack: &[u8]) -> bool {
    let len = pack.get(8..12).and_then(|len| len.try_into().ok());
    pack.starts_with(b"glTF")
        && len.is_some_and(|len| u32::from_le_bytes(len) as usize == pack.len())
}

fn read_lists(path: &Path) -> Option<Lists> {
    let bytes = std::fs::read(path).ok()?;
    let mut lists: Lists =
        serde_json::from_reader(ZlibDecoder::new(&bytes[..]).take(MAX_LISTS_BYTES)).ok()?;
    lists.truncate(MAX_LISTS);
    Some(lists)
}

fn write_lists(path: &Path, lists: &Lists) -> Option<()> {
    let mut out = ZlibEncoder::new(Vec::new(), Compression::fast());
    out.write_all(&serde_json::to_vec(lists).ok()?).ok()?;
    write_atomic(path, &out.finish().ok()?).ok()
}

impl Cache {
    pub fn new(dir: PathBuf) -> Self {
        let limit = MAX_BYTES;
        Self { dir, limit }
    }

    /// The last picture's inputs as they are now, without reading the pack.
    /// An unknown list leaves the caller to ask for the picture as usual.
    pub(crate) fn revision(&self, name: &str, files: impl FnOnce() -> GameFiles) -> Option<String> {
        let lists = read_lists(&self.list(name))?;
        let paths = lists.first()?;
        let files = files();
        let marks = paths.iter().map(|path| (path.as_str(), files.mark(path)));
        Some(Self::key(name, marks))
    }

    /// The picture called `name` as these files draw it, built when none here
    /// was drawn from the same ones. One that cannot be stored is still returned.
    pub fn get_or(
        &self,
        name: &str,
        files: &GameFiles,
        build: impl FnOnce(&GameFiles) -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        self.find_or(name, files, false, |files| {
            let bytes = build(files)?;
            // Kept under the marks of the files that were listed, so it has to
            // be of those.
            let same = files.unchanged(&files.lookups(), false);
            same.then_some(bytes)
                .ok_or_else(|| "The files changed while they were read.".to_string())
        })
    }

    /// As `get_or`, for files a save may be replacing: only what was drawn
    /// before, and nothing when a file of it was edited since they were listed.
    pub(super) fn kept(&self, name: &str, files: &GameFiles) -> Option<Vec<u8>> {
        self.find_or(name, files, true, |_| Err(String::new())).ok()
    }

    fn find_or(
        &self,
        name: &str,
        files: &GameFiles,
        may_be_gone: bool,
        build: impl FnOnce(&GameFiles) -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        let list = self.list(name);
        let turn = turn(&list);
        let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
        let mut lists = read_lists(&list).unwrap_or_default();
        for (at, paths) in lists.iter().enumerate() {
            let marks = paths.iter().map(|path| (path.clone(), files.mark(path)));
            let marks: Lookups = marks.collect();
            let pack = self.pack(
                name,
                marks.iter().map(|(path, mark)| (path.as_str(), *mark)),
            );
            let Some(bytes) = std::fs::read(&pack).ok().filter(|b| is_whole(b)) else {
                continue;
            };
            if !files.unchanged(&marks, may_be_gone) {
                continue;
            }
            touch(&pack);
            if at == 0 {
                touch(&list);
            } else {
                let used = lists.remove(at);
                lists.insert(0, used);
                let _ = write_lists(&list, &lists);
            }
            return Ok(bytes);
        }

        let files = files.recording();
        let bytes = build(&files)?;
        let lookups = files.lookups();
        let marks = lookups.iter().map(|(path, mark)| (path.as_str(), *mark));
        let pack = self.pack(name, marks);
        let paths: Vec<String> = lookups.into_keys().collect();
        lists.retain(|known| *known != paths);
        lists.insert(0, paths);
        lists.truncate(MAX_LISTS);
        if write_atomic(&pack, &bytes).is_ok() && write_lists(&list, &lists).is_some() {
            self.trim(&pack);
        }
        super::return_scattered_memory();
        Ok(bytes)
    }

    fn list(&self, name: &str) -> PathBuf {
        self.dir.join(sha256_hex(name.as_bytes()) + ".paths")
    }

    fn pack<'a>(&self, name: &str, marks: impl Iterator<Item = (&'a str, u64)>) -> PathBuf {
        self.dir.join(Self::key(name, marks))
    }

    fn key<'a>(name: &str, marks: impl Iterator<Item = (&'a str, u64)>) -> String {
        let mut key = name.as_bytes().to_vec();
        for (path, mark) in marks {
            key.extend(path.len().to_le_bytes());
            key.extend(path.as_bytes());
            key.extend(mark.to_le_bytes());
        }
        sha256_hex(&key)
    }

    fn trim(&self, newest: &Path) {
        let entries = std::fs::read_dir(&self.dir).into_iter().flatten().flatten();
        let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
            .filter_map(|entry| {
                let meta = entry.metadata().ok().filter(|meta| meta.is_file())?;
                Some((meta.modified().ok()?, meta.len(), entry.path()))
            })
            .collect();
        files.sort();
        let mut total: u64 = files.iter().map(|file| file.1).sum();
        for (_, len, path) in files {
            if total <= self.limit {
                break;
            }
            if path != newest && std::fs::remove_file(&path).is_ok() {
                total -= len;
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::time::Duration;

    /// These bytes behind the header of a pack.
    pub fn pack_of(body: &[u8]) -> Vec<u8> {
        let len = (12 + body.len()) as u32;
        [&b"glTF\x02\0\0\0"[..], &len.to_le_bytes(), body].concat()
    }

    fn again(_: &GameFiles) -> Result<Vec<u8>, String> {
        Err("again".into())
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn a_pack_is_built_once() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Cache::new(dir.path().join("scene"));
        let files = GameFiles::default();
        let (one, two) = (|| Ok(pack_of(&[1])), || Ok(pack_of(&[2])));
        assert_eq!(cache.get_or("a", &files, |_| one()), one());
        assert_eq!(cache.get_or("a", &files, again), one());
        assert_eq!(cache.get_or("b", &files, again), Err("again".into()));
        assert_eq!(cache.get_or("b", &files, |_| two()), two());
    }

    #[test]
    fn a_damaged_pack_is_built_again() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Cache::new(dir.path().to_path_buf());
        let files = GameFiles::default();
        let good = pack_of(&[7; 40]);
        let build = |_: &GameFiles| Ok(good.clone());
        cache.get_or("a", &files, build).unwrap();
        let path = cache.pack("a", std::iter::empty());
        assert_eq!(std::fs::read(&path).unwrap(), good);
        for bad in [
            Vec::new(),
            good[..11].to_vec(),
            good[..30].to_vec(),
            vec![0; good.len()],
            [&good[..], &[0]].concat(),
        ] {
            std::fs::write(&path, bad).unwrap();
            assert!(cache.kept("a", &files).is_none());
            assert_eq!(cache.get_or("a", &files, build), Ok(good.clone()));
            assert_eq!(cache.get_or("a", &files, again), Ok(good.clone()));
        }
    }

    #[test]
    fn a_mod_rebuilds_only_what_asked_for_its_files() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path().join("game");
        let cache = Cache::new(dir.path().join("scene"));
        write(&game, "tf/scout.mdl", "scout");
        write(&game, "tf/heavy.mdl", "heavy");
        let open = || GameFiles::with_custom(&game, &game.join("tf/custom"));
        // Draws a model and, when there is one, the skin named after it.
        let draw = |name: &str| {
            let mut built = false;
            let bytes = cache.get_or(name, &open(), |files| {
                built = true;
                let mut out = files.read(&format!("{name}.mdl")).unwrap();
                out.extend(files.read(&format!("{name}.vmt")).unwrap_or_default());
                Ok(pack_of(&out))
            });
            let text = bytes.unwrap().split_off(12);
            (String::from_utf8(text).unwrap(), built)
        };
        let got = |text: &str, built: bool| (text.to_string(), built);
        assert_eq!(cache.revision("scout", open), None);
        assert_eq!(draw("scout"), got("scout", true));
        assert_eq!(draw("heavy"), got("heavy", true));
        assert_eq!(draw("scout"), got("scout", false));
        let scout = cache.revision("scout", open).unwrap();
        let heavy = cache.revision("heavy", open).unwrap();

        // The skin was missing before; adding it still counts as a change.
        write(&game, "tf/custom/mod/scout.vmt", "+skin");
        assert_ne!(cache.revision("scout", open).unwrap(), scout);
        assert_eq!(cache.revision("heavy", open).unwrap(), heavy);
        assert_eq!(draw("scout"), got("scout+skin", true));
        assert_eq!(draw("heavy"), got("heavy", false));
        write(&game, "tf/custom/mod/scout.mdl", "bunny");
        assert_eq!(draw("scout"), got("bunny+skin", true));
        assert_eq!(draw("scout"), got("bunny+skin", false));

        // Turned off again, the first pack still fits.
        std::fs::remove_dir_all(game.join("tf/custom/mod")).unwrap();
        assert_eq!(cache.revision("scout", open).unwrap(), scout);
        assert_eq!(draw("scout"), got("scout", false));
        assert_eq!(draw("heavy"), got("heavy", false));
    }

    #[test]
    fn looks_that_ask_for_other_paths_keep_their_packs() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Cache::new(dir.path().join("scene"));
        let looks: Vec<GameFiles> = (0..=MAX_LISTS)
            .map(|n| {
                let mut files = GameFiles::default();
                let pack = dir.path().join(format!("pack{n}"));
                write(&pack, "a.mdl", &n.to_string());
                files.put_first(&pack);
                files
            })
            .collect();
        let draw = |n: usize| {
            let mut built = false;
            let bytes = cache.get_or("a", &looks[n], |files| {
                built = true;
                files.exists(&format!("own{n}.vmt"));
                Ok(pack_of(&files.read("a.mdl").unwrap()))
            });
            assert_eq!(bytes.unwrap(), pack_of(n.to_string().as_bytes()));
            built
        };
        assert!((0..MAX_LISTS).all(draw));
        assert!(!(0..MAX_LISTS).any(draw));
        assert!(draw(MAX_LISTS));
        // Only the one unused the longest gave way.
        assert!(!draw(1));
        assert!(draw(0));
    }

    #[test]
    fn a_damaged_list_only_builds_again() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Cache::new(dir.path().to_path_buf());
        let files = GameFiles::default();
        let list = cache.list("a");
        let build = |files: &GameFiles| {
            files.exists("x.mdl");
            Ok(pack_of(&[1]))
        };
        cache.get_or("a", &files, build).unwrap();
        let good = std::fs::read(&list).unwrap();
        for len in 0..good.len() {
            std::fs::write(&list, &good[..len]).unwrap();
            assert_eq!(cache.get_or("a", &files, build), Ok(pack_of(&[1])));
        }
        for at in 0..good.len() {
            let mut bad = good.clone();
            bad[at] ^= 0x55;
            std::fs::write(&list, bad).unwrap();
            assert_eq!(cache.get_or("a", &files, build), Ok(pack_of(&[1])));
        }
        assert_eq!(cache.get_or("a", &files, again), Ok(pack_of(&[1])));
    }

    #[test]
    fn the_longest_unused_goes_first() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Cache {
            dir: dir.path().to_path_buf(),
            limit: 2500,
        };
        let files = GameFiles::default();
        let pack = |_: &GameFiles| Ok(pack_of(&[0; 1000]));
        for (name, age) in [("old", 30), ("used", 20)] {
            cache.get_or(name, &files, pack).unwrap();
            for entry in std::fs::read_dir(dir.path()).unwrap().flatten() {
                let then = SystemTime::now() - Duration::from_secs(age);
                let file = std::fs::File::options().append(true).open(entry.path());
                let file = file.unwrap();
                if file.metadata().unwrap().modified().unwrap() > then {
                    file.set_modified(then).unwrap();
                }
            }
        }
        // Reading the older one makes the other the longest unused.
        cache.get_or("old", &files, again).unwrap();
        cache.get_or("new", &files, pack).unwrap();
        assert!(cache.get_or("old", &files, again).is_ok());
        assert!(cache.get_or("new", &files, again).is_ok());
        assert!(cache.get_or("used", &files, again).is_err());
    }

    #[test]
    fn a_folder_that_cannot_be_written_still_serves() {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("file");
        std::fs::write(&blocked, "x").unwrap();
        let cache = Cache::new(blocked);
        let files = GameFiles::default();
        let pack = Ok(pack_of(&[1]));
        assert_eq!(cache.get_or("a", &files, |_| pack.clone()), pack);
    }
}
