//! Looks files up the way the game does: the player's packs first, in the
//! order the game mounts them, then the game's own archives, then loose files.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use crate::vpk::{map_vpk_entries, read_vpk_entry, VpkEntryLocation};

const STOCK: [&str; 4] = [
    "tf/tf2_textures_dir.vpk",
    "tf/tf2_misc_dir.vpk",
    "hl2/hl2_textures_dir.vpk",
    "hl2/hl2_misc_dir.vpk",
];
/// Deadlock loads up to 99 mods at once, over the archives of the game itself.
const MAX_LISTED: usize = 128;
const MAX_FOLDER_FILES: usize = 60_000;
const MAX_FILE_BYTES: u64 = 128 * 1024 * 1024;
/// For one picture. Every read is limited, but a mod may name thousands of large files.
const MAX_PICTURE_BYTES: usize = 3 * 1024 * 1024 * 1024;

type Entries = Arc<BTreeMap<String, VpkEntryLocation>>;

/// An archive's files, and its size and time when they were listed.
#[derive(Clone)]
struct Listed {
    entries: Entries,
    stamp: (u64, SystemTime),
}

/// A file in a folder, and its size and time when the folder was listed.
struct Placed {
    path: PathBuf,
    stamp: Option<(u64, SystemTime)>,
}

/// Every path a build asked for, with a mark of what was found there. A path
/// asked of the game alone starts with a slash.
pub type Lookups = BTreeMap<String, u64>;

#[derive(Clone)]
enum Kind {
    Folder(Arc<HashMap<String, Placed>>),
    Vpk(PathBuf, Listed),
    Memory(Arc<HashMap<String, Vec<u8>>>),
    /// The game's `tf` and `hl2` folders, looked up without listing them.
    Loose(PathBuf),
}

#[derive(Clone)]
struct Mount {
    /// The pack's name in `tf/custom`; `None` for the game's own files.
    pack: Option<Arc<str>>,
    kind: Kind,
}

#[derive(Clone, Default)]
pub struct GameFiles {
    mounts: Vec<Mount>,
    /// Without packs, for telling its lookups from those that ask them too.
    game_only: bool,
    /// Shared by every copy made from a recording one.
    lookups: Option<Arc<Mutex<Lookups>>>,
    /// Bytes that may still be read, shared in the same way.
    left: Option<Arc<AtomicUsize>>,
}

/// Lowercase, forward slashes, no empty or `.` parts. `None` when it would leave the
/// root. Windows reads a colon as a drive or another stream of a file, and drops
/// dots and spaces at the end of a name.
pub fn normalize(path: &str) -> Option<String> {
    let mut out = String::with_capacity(path.len());
    for part in path.split(['/', '\\']) {
        match part {
            "" | "." => continue,
            _ if part.contains(':') || part.trim_end_matches(['.', ' ']).is_empty() => return None,
            _ => {
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(&part.to_lowercase());
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Listing the game's archives takes about 100 ms, so they are kept until they change.
fn entries_of(path: &Path) -> Option<Listed> {
    type Cached = (PathBuf, u64, SystemTime, Entries);
    static CACHE: Mutex<Vec<Cached>> = Mutex::new(Vec::new());
    let meta = std::fs::metadata(path).ok()?;
    let (len, time) = (meta.len(), meta.modified().ok()?);
    let stamp = (len, time);
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(at) = cache
        .iter()
        .position(|c| c.0 == path && c.1 == len && c.2 == time)
    {
        let hit = cache.remove(at);
        let entries = hit.3.clone();
        cache.push(hit);
        return Some(Listed { entries, stamp });
    }
    let entries = Arc::new(map_vpk_entries(path).ok()?);
    cache.retain(|c| c.0 != path);
    if cache.len() >= MAX_LISTED {
        cache.remove(0);
    }
    cache.push((path.to_path_buf(), len, time, entries.clone()));
    Some(Listed { entries, stamp })
}

fn list_folder(root: &Path) -> HashMap<String, Placed> {
    let mut out = HashMap::new();
    let mut queue = vec![root.to_path_buf()];
    while let Some(dir) = queue.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                queue.push(path);
            } else if kind.is_file() {
                if out.len() >= MAX_FOLDER_FILES {
                    return out;
                }
                let rel = path.strip_prefix(root).ok().and_then(Path::to_str);
                if let Some(key) = rel.and_then(normalize) {
                    let stamp = stamp_of(&path);
                    out.insert(key, Placed { path, stamp });
                }
            }
        }
    }
    out
}

/// Takes `n` out of a limit that threads share, or nothing when less is left.
pub(super) fn take(left: &AtomicUsize, n: usize) -> bool {
    let mut now = left.load(Ordering::Relaxed);
    while let Some(rest) = now.checked_sub(n) {
        match left.compare_exchange_weak(now, rest, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return true,
            Err(other) => now = other,
        }
    }
    false
}

fn read_bounded(path: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    std::fs::read(path).ok()
}

fn read_entry(path: &Path, entry: &VpkEntryLocation) -> Option<Vec<u8>> {
    if u64::from(entry.preload_len) + u64::from(entry.length) > MAX_FILE_BYTES {
        return None;
    }
    if entry.preload_len == 0 {
        return read_vpk_entry(path, entry).ok();
    }
    // Community packs may keep the start of a file in the directory itself,
    // right after its 18-byte record.
    let mut head = vec![0; usize::from(entry.preload_len)];
    let mut file = std::fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(entry.crc_pos.checked_add(18)?))
        .ok()?;
    file.read_exact(&mut head).ok()?;
    if entry.length > 0 {
        let rest = VpkEntryLocation {
            preload_len: 0,
            ..entry.clone()
        };
        head.extend(read_vpk_entry(path, &rest).ok()?);
    }
    Some(head)
}

fn stamp_of(path: &Path) -> Option<(u64, SystemTime)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

fn mark_of(key: &str, mount: Option<&Mount>) -> u64 {
    let Some(mount) = mount else { return 0 };
    let mut hasher = DefaultHasher::new();
    mount.pack.hash(&mut hasher);
    match &mount.kind {
        Kind::Folder(files) => files.get(key).and_then(|f| f.stamp).hash(&mut hasher),
        Kind::Vpk(_, list) => {
            let place = |e: &VpkEntryLocation| (e.crc, e.archive_index, e.offset, e.length);
            (list.stamp, list.entries.get(key).map(place)).hash(&mut hasher);
        }
        Kind::Memory(files) => files.get(key).hash(&mut hasher),
        Kind::Loose(root) => stamp_of(&root.join(key)).hash(&mut hasher),
    }
    hasher.finish().max(1)
}

impl GameFiles {
    /// The game exactly as Valve ships it.
    pub fn stock(tf2_root: &Path) -> Self {
        let mut mounts = Vec::new();
        for rel in STOCK {
            let path = tf2_root.join(rel);
            if let Some(entries) = entries_of(&path) {
                mounts.push(Mount {
                    pack: None,
                    kind: Kind::Vpk(path, entries),
                });
            }
        }
        for dir in ["tf", "hl2"] {
            mounts.push(Mount {
                pack: None,
                kind: Kind::Loose(tf2_root.join(dir)),
            });
        }
        Self {
            mounts,
            ..Self::default()
        }
    }

    /// A game that keeps its files in these archives, the first found first.
    /// Those that cannot be listed are left out.
    pub fn archives<'a>(paths: impl IntoIterator<Item = &'a Path>) -> Self {
        let mounts = paths.into_iter().filter_map(|path| {
            let kind = Kind::Vpk(path.to_path_buf(), entries_of(path)?);
            Some(Mount { pack: None, kind })
        });
        Self {
            mounts: mounts.collect(),
            ..Self::default()
        }
    }

    /// Looks in this folder for what no archive has.
    pub fn or_in(mut self, folder: &Path) -> Self {
        self.mounts.push(Mount {
            pack: None,
            kind: Kind::Loose(folder.to_path_buf()),
        });
        self
    }

    /// The game with every pack of a `tf/custom` folder on top, in mount order.
    pub fn with_custom(tf2_root: &Path, custom: &Path) -> Self {
        let mut packs: Vec<PathBuf> = std::fs::read_dir(custom)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .collect();
        packs.sort_by_key(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()));
        let mut files = Self::stock(tf2_root);
        for path in packs.iter().rev() {
            files.put_first(path);
        }
        files
    }

    /// Mounts one pack, a folder or a `.vpk`, above everything already here.
    pub fn put_first(&mut self, path: &Path) -> bool {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        let kind = if path.is_dir() {
            Kind::Folder(Arc::new(list_folder(path)))
        } else if name.to_lowercase().ends_with(".vpk") {
            match entries_of(path) {
                Some(entries) => Kind::Vpk(path.to_path_buf(), entries),
                None => return false,
            }
        } else {
            return false;
        };
        self.mounts.insert(
            0,
            Mount {
                pack: Some(name.into()),
                kind,
            },
        );
        true
    }

    /// Mounts the packs of `other`, as they were when it mounted them, above
    /// everything already here.
    pub fn put_first_from(&mut self, other: &Self) {
        let packs = other.mounts.iter().filter(|mount| mount.pack.is_some());
        self.mounts.splice(0..0, packs.cloned());
    }

    /// Whether the files these paths led to are still the ones listed.
    /// `or_gone` also allows for files that have been moved away since.
    pub(super) fn unchanged(&self, lookups: &Lookups, or_gone: bool) -> bool {
        let mut archives: HashMap<&Path, bool> = HashMap::new();
        let same = |path: &Path, listed: Option<(u64, SystemTime)>| {
            let now = stamp_of(path);
            now == listed || (or_gone && now.is_none())
        };
        lookups.iter().all(|(path, mark)| {
            let (key, game_only) = match path.strip_prefix('/') {
                Some(key) => (key, true),
                None => (path.as_str(), false),
            };
            let mount = self.first(key, game_only);
            let there = match mount.map(|mount| &mount.kind) {
                Some(Kind::Folder(files)) => {
                    let file = files.get(key);
                    file.is_some_and(|file| same(&file.path, file.stamp))
                }
                Some(Kind::Vpk(path, list)) => *archives
                    .entry(path)
                    .or_insert_with(|| same(path, Some(list.stamp))),
                _ => true,
            };
            there && mark_of(key, mount) == *mark
        })
    }

    /// The game's own files, without any pack on top.
    pub fn without_packs(&self) -> Self {
        Self {
            mounts: self
                .mounts
                .iter()
                .filter(|m| m.pack.is_none())
                .cloned()
                .collect(),
            game_only: true,
            lookups: self.lookups.clone(),
            left: self.left.clone(),
        }
    }

    /// Mounts files that exist only in memory, such as those packed in a map.
    pub fn put_memory_first(&mut self, files: HashMap<String, Vec<u8>>) {
        self.mounts.insert(
            0,
            Mount {
                pack: None,
                kind: Kind::Memory(Arc::new(files)),
            },
        );
    }

    /// The same files for drawing one picture: every path asked for from here on is
    /// noted, and once it has read far more than any needs, the rest is missing.
    /// Listing the packs with `from_packs` is not noted.
    pub fn recording(&self) -> Self {
        Self {
            lookups: Some(Arc::default()),
            left: Some(Arc::new(MAX_PICTURE_BYTES.into())),
            ..self.clone()
        }
    }

    /// What was asked for since `recording`, found or not.
    pub fn lookups(&self) -> Lookups {
        let noted = self.lookups.as_ref();
        noted.map_or_else(Lookups::new, |noted| {
            noted.lock().unwrap_or_else(PoisonError::into_inner).clone()
        })
    }

    /// Changes when a path of `Lookups` would now lead to another file.
    pub fn mark(&self, path: &str) -> u64 {
        match path.strip_prefix('/') {
            Some(key) => mark_of(key, self.first(key, true)),
            None => mark_of(path, self.first(path, false)),
        }
    }

    fn find(&self, key: &str) -> Option<&Mount> {
        let found = self.first(key, false);
        // What sits in memory was itself made from files asked for earlier.
        let made = found.is_some_and(|m| matches!(m.kind, Kind::Memory(_)));
        if let (Some(noted), false) = (&self.lookups, made) {
            let path = if self.game_only {
                format!("/{key}")
            } else {
                key.to_string()
            };
            let lock = || noted.lock().unwrap_or_else(PoisonError::into_inner);
            let known = lock().contains_key(&path);
            if !known {
                // Marked before it is read, so a change after that is noticed.
                let mark = mark_of(key, found);
                lock().entry(path).or_insert(mark);
            }
        }
        found
    }

    fn first(&self, key: &str, game_only: bool) -> Option<&Mount> {
        let mut mounts = self.mounts.iter();
        mounts.find(|m| {
            !(game_only && m.pack.is_some())
                && match &m.kind {
                    Kind::Folder(files) => files.contains_key(key),
                    Kind::Vpk(_, list) => list.entries.contains_key(key),
                    Kind::Memory(files) => files.contains_key(key),
                    Kind::Loose(root) => root.join(key).is_file(),
                }
        })
    }

    pub fn exists(&self, path: &str) -> bool {
        normalize(path).is_some_and(|key| self.find(&key).is_some())
    }

    /// The pack that supplies a file; `None` when it is the game's own or missing.
    pub fn pack_of(&self, path: &str) -> Option<&str> {
        self.find(&normalize(path)?)?.pack.as_deref()
    }

    pub fn read(&self, path: &str) -> Option<Vec<u8>> {
        let key = normalize(path)?;
        let left = self.left.as_deref();
        if left.is_some_and(|left| left.load(Ordering::Relaxed) == 0) {
            return None;
        }
        let bytes = self.read_whole(&key)?;
        if let Some(left) = left.filter(|left| !take(left, bytes.len())) {
            left.store(0, Ordering::Relaxed);
        }
        Some(bytes)
    }

    /// Up to `len` bytes from `start`, for large files of which little is needed.
    pub fn read_part(&self, path: &str, start: usize, len: usize) -> Option<Vec<u8>> {
        let key = normalize(path)?;
        if let Kind::Vpk(path, list) = &self.find(&key)?.kind {
            let entry = list.entries.get(&key)?;
            let (from, part) = (u32::try_from(start).ok()?, u32::try_from(len).ok()?);
            if entry.preload_len == 0 {
                let part = VpkEntryLocation {
                    offset: entry.offset.checked_add(from)?,
                    length: part.min(entry.length.checked_sub(from)?),
                    ..entry.clone()
                };
                if self.left.as_deref().is_some_and(|left| {
                    !take(left, part.length as usize) && {
                        left.store(0, Ordering::Relaxed);
                        true
                    }
                }) {
                    return None;
                }
                return read_entry(path, &part);
            }
        }
        let whole = self.read(path)?;
        let end = start.checked_add(len)?.min(whole.len());
        whole.get(start..end).map(<[u8]>::to_vec)
    }

    fn read_whole(&self, key: &str) -> Option<Vec<u8>> {
        match &self.find(key)?.kind {
            Kind::Folder(files) => read_bounded(&files.get(key)?.path),
            Kind::Vpk(path, list) => read_entry(path, list.entries.get(key)?),
            Kind::Memory(files) => files.get(key).cloned(),
            Kind::Loose(root) => read_bounded(&root.join(key)),
        }
    }

    /// Every path the packs (not the game) supply, with the pack that wins it.
    pub fn from_packs(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        for mount in &self.mounts {
            let Some(pack) = &mount.pack else { continue };
            let mut add = |key: &String| {
                out.entry(key.clone()).or_insert_with(|| pack.to_string());
            };
            match &mount.kind {
                Kind::Folder(files) => files.keys().for_each(&mut add),
                Kind::Vpk(_, list) => list.entries.keys().for_each(&mut add),
                Kind::Memory(_) | Kind::Loose(_) => {}
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_win_in_mount_order() {
        let game = tempfile::tempdir().unwrap();
        let custom = game.path().join("tf/custom");
        for (rel, text) in [
            ("tf/a.txt", "game"),
            ("tf/custom/b_mod/A.TXT", "b"),
            ("tf/custom/a_mod/a.txt", "a"),
            ("tf/custom/b_mod/models/x.mdl", "x"),
        ] {
            let path = game.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let vpk = BTreeMap::from([("models/x.mdl".to_string(), b"packed".to_vec())]);
        std::fs::write(custom.join("a_pack.vpk"), crate::vpk::write_vpk_v1(&vpk)).unwrap();
        let files = GameFiles::with_custom(game.path(), &custom);
        assert_eq!(files.read("A.txt").unwrap(), b"a");
        assert_eq!(files.pack_of("a.txt"), Some("a_mod"));
        assert_eq!(files.read("models\\X.mdl").unwrap(), b"packed");
        assert_eq!(files.pack_of("models/x.mdl"), Some("a_pack.vpk"));
        assert_eq!(files.from_packs().len(), 2);
        assert_eq!(files.without_packs().read("a.txt").unwrap(), b"game");
        let stock = GameFiles::stock(game.path());
        assert_eq!(stock.read("a.txt").unwrap(), b"game");
        assert_eq!(stock.pack_of("a.txt"), None);
        assert!(stock.read("../a.txt").is_none());
    }

    #[test]
    fn a_name_cannot_leave_the_folder_it_is_looked_up_in() {
        assert_eq!(normalize("A\\.\\b//C.txt").unwrap(), "a/b/c.txt");
        assert_eq!(normalize("a.b/..c").unwrap(), "a.b/..c");
        for path in [
            "",
            "../a",
            "a/../../b",
            "a/.. /b",
            "a/... /b",
            "c:/windows/a",
            "a/c:b",
            "a.txt:other",
            "a.txt::$data",
        ] {
            assert_eq!(normalize(path), None, "{path}");
        }
    }

    #[test]
    fn an_archive_file_over_the_limit_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.vpk");
        let list = BTreeMap::from([("a.txt".to_string(), b"small".to_vec())]);
        let mut bytes = crate::vpk::write_vpk_v1(&list);
        std::fs::write(&path, &bytes).unwrap();
        let mut files = GameFiles::default();
        assert!(files.put_first(&path));
        assert_eq!(files.read("a.txt").unwrap(), b"small");

        // The archive really holds that much, as a hole on disk.
        let long = MAX_FILE_BYTES as u32 + 1;
        let at = bytes.windows(4).position(|w| w == 5u32.to_le_bytes());
        let at = at.unwrap();
        bytes[at..at + 4].copy_from_slice(&long.to_le_bytes());
        let path = dir.path().join("bigger.vpk");
        std::fs::write(&path, &bytes).unwrap();
        let file = std::fs::File::options().append(true).open(&path).unwrap();
        file.set_len(u64::from(long) + 4096).unwrap();
        let mut files = GameFiles::default();
        assert!(files.put_first(&path) && files.exists("a.txt"));
        assert_eq!(files.read("a.txt"), None);
    }

    #[test]
    fn a_picture_reads_a_limited_amount() {
        let mut files = GameFiles::default();
        files.put_memory_first([("a.txt".to_string(), vec![0; 100])].into());
        let mut one = files.recording();
        one.left = Some(Arc::new(250.into()));
        let game = one.without_packs();
        assert!(one.read("a.txt").is_some() && game.read("a.txt").is_some());
        assert!(one.read("a.txt").is_some());
        assert!(one.read("a.txt").is_none() && game.read("a.txt").is_none());
        assert!(files.read("a.txt").is_some() && files.recording().read("a.txt").is_some());
    }

    #[test]
    fn lookups_change_only_with_what_they_found() {
        let game = tempfile::tempdir().unwrap();
        let custom = game.path().join("tf/custom");
        let write = |rel: &str, text: &str| {
            let path = game.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write("tf/a.txt", "game");
        write("tf/custom/mod/b.txt", "b");
        let open = || GameFiles::with_custom(game.path(), &custom);
        let files = open();
        assert!(files.lookups().is_empty());

        let noted = files.recording();
        let mut inner = noted.clone();
        inner.put_memory_first([("made.txt".to_string(), b"x".to_vec())].into());
        assert!(inner.read("made.txt").is_some());
        assert!(noted.read("a.txt").is_some() && noted.exists("b.txt"));
        assert!(noted.without_packs().read("b.txt").is_none());
        assert!(noted.pack_of("missing.txt").is_none());
        let lookups = noted.lookups();
        let paths: Vec<&str> = lookups.keys().map(String::as_str).collect();
        assert_eq!(paths, ["/b.txt", "a.txt", "b.txt", "missing.txt"]);

        let changed = || -> Vec<String> {
            let now = open();
            let other = lookups
                .iter()
                .filter(|(path, mark)| now.mark(path) != **mark);
            other.map(|(path, _)| path.clone()).collect()
        };
        assert!(changed().is_empty());
        write("tf/custom/mod/unrelated.txt", "x");
        assert!(changed().is_empty());
        write("tf/custom/mod/a.txt", "mod");
        assert_eq!(changed(), ["a.txt"]);
        write("tf/custom/mod/missing.txt", "new");
        write("tf/custom/mod/b.txt", "longer");
        assert_eq!(changed(), ["a.txt", "b.txt", "missing.txt"]);
        write("tf/b.txt", "game");
        assert_eq!(changed(), ["/b.txt", "a.txt", "b.txt", "missing.txt"]);
    }
}
