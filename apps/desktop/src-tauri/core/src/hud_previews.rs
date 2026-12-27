//! Catalog HUDs downloaded only to be looked at, kept in the data folder and
//! never in TF2's or a profile's. The longest unused go first.
//!
//! One HUD is `hud-previews/<id>-<version>/`: its record, and the HUD's folder
//! under the name an install gives it, so it is mounted in the same place.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::disk_space::ensure_space;
use crate::hash::{
    create_dir_all_within, metadata_is_link, move_dir_no_replace_within, random_token,
    read_small_file_bounded, remove_tree_within, sha256_hex, validate_dir_within,
};
use crate::hud::{
    hud_tree_from_dir, installed_hud_path, sanitize_hud_id, HudCatalogEntry, HudInstallKind,
    HudTree,
};
use crate::profile::ProfileError;

pub const PREVIEW_DIR: &str = "hud-previews";
const MAX_BYTES: u64 = 500 * 1024 * 1024;
const RECORD: &str = "preview.json";
const MAX_RECORD_BYTES: usize = 16 * 1024;
const UNFINISHED: &str = ".part-";
/// Follows the name when the folder that has it is in use.
const AGAIN: &str = "-again-";
/// How long files are reused when their link names no version.
const UNVERSIONED_FOR: Duration = Duration::from_secs(24 * 60 * 60);

static STORING: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudPreview {
    pub id: String,
    pub bytes: u64,
}

/// Which files a catalog entry stands for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HudVersion {
    key: String,
    /// Another host's file can change behind the same link.
    lasts: bool,
}

impl HudVersion {
    pub fn of(entry: &HudCatalogEntry) -> Self {
        let lasts = entry.install == HudInstallKind::Github && is_key(&entry.hash);
        let key = if lasts {
            entry.hash.clone()
        } else {
            sha256_hex(format!("{}\n{}", entry.repo, entry.hash).as_bytes())[..40].to_string()
        };
        Self { key, lasts }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    version: String,
    /// Of every file's path and contents, as they were unpacked.
    sha256: String,
    files: usize,
    bytes: u64,
    downloaded_at: u64,
}

struct Kept {
    record: Record,
    dir: PathBuf,
    used: SystemTime,
}

pub struct HudPreviews {
    data_dir: PathBuf,
    limit: u64,
    /// Folders that can't be moved, as Windows refuses while one is open.
    #[cfg(test)]
    in_use: Vec<PathBuf>,
}

fn io(error: impl std::fmt::Display) -> ProfileError {
    ProfileError::Io(error.to_string())
}

fn is_key(key: &str) -> bool {
    (1..=64).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn digest(tree: &HudTree) -> String {
    let files: BTreeMap<&str, String> = tree
        .files
        .iter()
        .map(|(path, bytes)| (path.as_str(), sha256_hex(bytes)))
        .collect();
    sha256_hex(&serde_json::to_vec(&files).unwrap_or_default())
}

/// How many files a folder has and their size; `None` when it holds anything
/// but folders and files.
fn measure(dir: &Path) -> Option<(usize, u64)> {
    let (mut files, mut bytes) = (0, 0);
    let mut queue = vec![dir.to_path_buf()];
    while let Some(dir) = queue.pop() {
        for entry in fs::read_dir(&dir).ok()? {
            let entry = entry.ok()?;
            let meta = fs::symlink_metadata(entry.path()).ok()?;
            if metadata_is_link(&meta) {
                return None;
            } else if meta.is_dir() {
                queue.push(entry.path());
            } else if meta.is_file() {
                files += 1;
                bytes += meta.len();
            } else {
                return None;
            }
        }
    }
    Some((files, bytes))
}

impl Kept {
    fn read(data_dir: &Path, dir: PathBuf) -> Option<Self> {
        validate_dir_within(data_dir, &dir).ok()?;
        let path = dir.join(RECORD);
        let record = read_small_file_bounded(&path, MAX_RECORD_BYTES).ok()?;
        let record: Record = serde_json::from_slice(&record).ok()?;
        let used = fs::metadata(&path).ok()?.modified().ok()?;
        let kept = Self { record, dir, used };
        let name = folder_name(&kept.record.id, &kept.record.version)?;
        let more = kept.name()?.strip_prefix(&name)?;
        (more.is_empty() || more.starts_with(AGAIN)).then_some(kept)
    }

    fn name(&self) -> Option<&str> {
        self.dir.file_name()?.to_str()
    }

    fn hud(&self) -> Option<PathBuf> {
        Some(self.dir.join(sanitize_hud_id(&self.record.id).ok()?))
    }

    fn preview(&self) -> HudPreview {
        HudPreview {
            id: self.record.id.clone(),
            bytes: self.record.bytes,
        }
    }

    fn is_of(&self, id: &str, version: &HudVersion) -> bool {
        self.record.id.eq_ignore_ascii_case(id)
            && self.record.version == version.key
            && (version.lasts || self.is_recent())
    }

    fn is_recent(&self) -> bool {
        let at = UNIX_EPOCH + Duration::from_secs(self.record.downloaded_at);
        // A clock set back must not keep old files around.
        SystemTime::now()
            .duration_since(at)
            .is_ok_and(|age| age < UNVERSIONED_FOR)
    }

    fn is_whole(&self) -> bool {
        self.hud().and_then(|hud| measure(&hud)) == Some((self.record.files, self.record.bytes))
    }

    /// The time the record was written doubles as the time of the last use.
    fn touch(&self) {
        let file = fs::File::options().append(true).open(self.dir.join(RECORD));
        let _ = file.and_then(|file| file.set_modified(SystemTime::now()));
    }
}

fn folder_name(id: &str, version: &str) -> Option<String> {
    let id = sanitize_hud_id(id).ok()?;
    is_key(version).then(|| format!("{id}-{version}"))
}

impl HudPreviews {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
            limit: MAX_BYTES,
            #[cfg(test)]
            in_use: Vec::new(),
        }
    }

    fn root(&self) -> PathBuf {
        self.data_dir.join(PREVIEW_DIR)
    }

    /// Every finished preview, the last used first.
    fn kept(&self) -> Vec<Kept> {
        if validate_dir_within(&self.data_dir, &self.root()).is_err() {
            return Vec::new();
        }
        let dirs = fs::read_dir(self.root()).into_iter().flatten().flatten();
        let mut kept: Vec<Kept> = dirs
            .filter(|dir| !dir.file_name().to_string_lossy().starts_with(UNFINISHED))
            .filter_map(|dir| Kept::read(&self.data_dir, dir.path()))
            .collect();
        kept.sort_by_key(|kept| std::cmp::Reverse(kept.used));
        kept
    }

    fn of(&self, id: &str) -> Option<Kept> {
        let same = |kept: &Kept| kept.record.id.eq_ignore_ascii_case(id);
        self.kept().into_iter().find(same)
    }

    /// The previews that still are what the catalog offers, the last used first.
    pub fn current(&self, catalog: &[HudCatalogEntry]) -> Vec<HudPreview> {
        let offered = |kept: &Kept| {
            catalog
                .iter()
                .any(|entry| kept.is_of(&entry.id, &HudVersion::of(entry)))
        };
        let kept = self.kept().into_iter();
        kept.filter(offered).map(|kept| kept.preview()).collect()
    }

    fn find(&self, id: &str, version: &HudVersion) -> Option<Kept> {
        self.of(id)
            .filter(|kept| kept.is_of(id, version) && kept.is_whole())
    }

    /// The preview of this version when it is here whole.
    pub fn get(&self, id: &str, version: &HudVersion) -> Option<HudPreview> {
        let kept = self.find(id, version)?;
        kept.touch();
        Some(kept.preview())
    }

    /// The files of this version, checked as an imported folder is and only
    /// when they are byte for byte what was downloaded.
    pub fn tree(&self, id: &str, version: &HudVersion) -> Option<HudTree> {
        let kept = self.find(id, version)?;
        let tree = hud_tree_from_dir(&kept.hud()?).ok()?.tree;
        if digest(&tree) != kept.record.sha256 {
            return None;
        }
        kept.touch();
        Some(tree)
    }

    /// The folder to draw a HUD from.
    pub fn folder(&self, id: &str) -> Option<PathBuf> {
        self.of(id)?.hud().filter(|hud| hud.is_dir())
    }

    /// A name for what `folder` is now, for keeping pictures apart.
    pub fn name(&self, id: &str) -> Option<String> {
        self.of(id)?.name().map(str::to_string)
    }

    /// Keep an unpacked HUD in place of any other version of it. It appears
    /// only once every file is written.
    pub fn store(
        &self,
        id: &str,
        version: &HudVersion,
        tree: &HudTree,
    ) -> Result<HudPreview, ProfileError> {
        let _one = STORING.lock().unwrap_or_else(PoisonError::into_inner);
        let folder = sanitize_hud_id(id)?;
        let name = folder_name(id, &version.key).ok_or(ProfileError::InvalidPath)?;
        for path in tree.files.keys() {
            installed_hud_path(&folder, path)?;
        }
        let bytes = tree.files.values().map(|file| file.len() as u64).sum();
        let root = self.root();
        create_dir_all_within(&self.data_dir, &root).map_err(io)?;
        self.sweep();
        ensure_space(&root, bytes)?;

        let record = Record {
            id: id.to_string(),
            version: version.key.clone(),
            sha256: digest(tree),
            files: tree.files.len(),
            bytes,
            downloaded_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| since.as_secs()),
        };
        let part = root.join(format!("{UNFINISHED}{}", random_token()));
        let written = self
            .write(&part, &folder, tree, &record)
            .and_then(|()| {
                let mut target = root.join(&name);
                // Also one whose record is damaged, which is not listed.
                if self.remove(&target).is_err() {
                    let again = &random_token()[..8];
                    target = root.join(format!("{name}{AGAIN}{again}"));
                }
                move_dir_no_replace_within(&self.data_dir, &part, &target)?;
                Ok(target)
            })
            .map_err(io);
        if written.is_err() {
            let _ = remove_tree_within(&self.data_dir, &part);
        }
        let newest = written?;
        for old in self.kept() {
            if old.record.id.eq_ignore_ascii_case(id) && old.dir != newest {
                let _ = self.remove(&old.dir);
            }
        }
        self.trim(&newest);
        Ok(HudPreview {
            id: id.to_string(),
            bytes,
        })
    }

    fn write(
        &self,
        part: &Path,
        folder: &str,
        tree: &HudTree,
        record: &Record,
    ) -> std::io::Result<()> {
        let hud = part.join(folder);
        let files = tree.files.iter();
        let files: Vec<_> = files.map(|(rel, data)| (hud.join(rel), data)).collect();
        let dirs: BTreeSet<&Path> = files.iter().filter_map(|(path, _)| path.parent()).collect();
        for dir in dirs {
            create_dir_all_within(&self.data_dir, dir)?;
        }
        for (path, data) in &files {
            fs::write(path, data)?;
        }
        fs::write(part.join(RECORD), serde_json::to_vec_pretty(record)?)
    }

    /// Taken out of the list first, so a removal cut short leaves no half HUD.
    fn remove(&self, dir: &Path) -> std::io::Result<()> {
        if fs::symlink_metadata(dir).is_err() {
            return Ok(());
        }
        #[cfg(test)]
        if self.in_use.iter().any(|open| open == dir) {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        let gone = self.root().join(format!("{UNFINISHED}{}", random_token()));
        move_dir_no_replace_within(&self.data_dir, dir, &gone)?;
        let _ = remove_tree_within(&self.data_dir, &gone);
        Ok(())
    }

    /// Clears away unfinished folders and every version but the last of a HUD.
    /// One that is open somewhere stays until the next time.
    fn sweep(&self) {
        let mut seen = BTreeSet::new();
        for kept in self.kept() {
            if !seen.insert(kept.record.id.to_ascii_lowercase()) {
                let _ = self.remove(&kept.dir);
            }
        }
        for entry in fs::read_dir(self.root()).into_iter().flatten().flatten() {
            if entry.file_name().to_string_lossy().starts_with(UNFINISHED) {
                let _ = remove_tree_within(&self.data_dir, &entry.path());
            }
        }
    }

    fn trim(&self, newest: &Path) {
        let kept = self.kept();
        let mut total: u64 = kept.iter().map(|kept| kept.record.bytes).sum();
        for old in kept.iter().rev().filter(|kept| kept.dir != newest) {
            if total <= self.limit {
                break;
            }
            if self.remove(&old.dir).is_ok() {
                total -= old.record.bytes;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, hash: &str) -> HudCatalogEntry {
        let repo = format!("https://github.com/someone/{id}");
        let json = format!(r#"{{"name":"{id}","author":"a","repo":"{repo}","hash":"{hash}"}}"#);
        let mut entry = crate::catalog_entry_from_json(id, &json, &"a".repeat(40)).unwrap();
        entry.install = HudInstallKind::Github;
        entry
    }

    fn tree(payload: &[u8]) -> HudTree {
        let info = b"\"HUD\" { \"ui_version\" \"3\" }\n".to_vec();
        HudTree {
            files: BTreeMap::from([
                ("info.vdf".into(), info),
                ("resource/ui/Layout.res".into(), payload.to_vec()),
            ]),
        }
    }

    fn previews() -> HudPreviews {
        HudPreviews::new(&crate::test_temp_dir())
    }

    fn ids(previews: &HudPreviews) -> Vec<String> {
        previews.kept().into_iter().map(|k| k.record.id).collect()
    }

    fn use_again_at(previews: &HudPreviews, id: &str, seconds_ago: u64) {
        let path = previews.of(id).unwrap().dir.join(RECORD);
        let file = fs::File::options().append(true).open(path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(seconds_ago))
            .unwrap();
    }

    #[test]
    fn a_preview_comes_back_as_it_was_and_only_for_its_version() {
        let previews = previews();
        let (old, new) = (entry("budhud", "1"), entry("budhud", "2"));
        let (was, is) = (HudVersion::of(&old), HudVersion::of(&new));
        assert_eq!(previews.get("budhud", &was), None);
        let stored = previews.store("budhud", &was, &tree(b"one")).unwrap();
        assert_eq!(previews.get("budhud", &was), Some(stored.clone()));
        assert_eq!(previews.tree("budhud", &was), Some(tree(b"one")));
        assert_eq!(previews.get("budhud", &is), None);
        assert_eq!(previews.tree("budhud", &is), None);
        assert_eq!(previews.current(std::slice::from_ref(&old)), vec![stored]);
        assert_eq!(previews.current(std::slice::from_ref(&new)), vec![]);
        let hud = previews.folder("budhud").unwrap();
        assert!(hud.ends_with("hud-previews/budhud-1/budhud"));

        // A new version takes the place of the old one.
        previews.store("budhud", &is, &tree(b"two")).unwrap();
        assert_eq!(previews.get("budhud", &was), None);
        assert_eq!(previews.tree("budhud", &is), Some(tree(b"two")));
        assert_eq!(previews.name("budhud").as_deref(), Some("budhud-2"));
        assert!(!hud.exists());
    }

    #[test]
    fn an_older_folder_that_is_open_does_not_cost_the_new_download() {
        let mut previews = previews();
        let (one, two) = (entry("budhud", "1"), entry("budhud", "2"));
        let (one, two) = (HudVersion::of(&one), HudVersion::of(&two));
        previews.store("budhud", &one, &tree(b"one")).unwrap();
        use_again_at(&previews, "budhud", 60);
        let old = previews.of("budhud").unwrap().dir;
        previews.in_use = vec![old.clone()];
        previews.store("budhud", &two, &tree(b"two")).unwrap();
        assert!(old.is_dir());
        assert_eq!(previews.tree("budhud", &two), Some(tree(b"two")));
        assert_eq!(previews.get("budhud", &one), None);

        // The same version again, while its own damaged folder is open.
        let same = previews.of("budhud").unwrap().dir;
        fs::write(same.join("budhud/info.vdf"), b"").unwrap();
        use_again_at(&previews, "budhud", 30);
        previews.in_use.push(same.clone());
        previews.store("budhud", &two, &tree(b"two")).unwrap();
        assert_eq!(previews.tree("budhud", &two), Some(tree(b"two")));
        assert_ne!(previews.of("budhud").unwrap().dir, same);

        // Both go with the next download once nothing has them open.
        previews.in_use.clear();
        let other = HudVersion::of(&entry("m0rehud", "1"));
        previews.store("m0rehud", &other, &tree(b"three")).unwrap();
        assert!(!old.exists() && !same.exists());
        assert_eq!(previews.tree("budhud", &two), Some(tree(b"two")));
        assert_eq!(fs::read_dir(previews.root()).unwrap().count(), 2);
    }

    #[test]
    fn files_that_changed_on_disk_are_not_handed_to_an_install() {
        let previews = previews();
        let version = HudVersion::of(&entry("budhud", "1"));
        previews.store("budhud", &version, &tree(b"one")).unwrap();
        let file = previews
            .folder("budhud")
            .unwrap()
            .join("resource/ui/Layout.res");
        fs::write(&file, b"two").unwrap();
        assert_eq!(previews.tree("budhud", &version), None);
        fs::remove_file(&file).unwrap();
        assert_eq!(previews.get("budhud", &version), None);
    }

    #[test]
    fn a_link_without_a_version_is_only_trusted_for_a_day() {
        let previews = previews();
        let mut dropbox = entry("m0re", "1");
        dropbox.repo = "https://www.dropbox.com/s/x/m0re.7z?dl=0".into();
        dropbox.install = HudInstallKind::Direct;
        let version = HudVersion::of(&dropbox);
        previews.store("m0re", &version, &tree(b"one")).unwrap();
        assert!(previews.tree("m0re", &version).is_some());
        let kept = previews.of("m0re").unwrap();
        for at in [1, u64::from(u32::MAX)] {
            let record = Record {
                downloaded_at: at,
                ..kept.record.clone()
            };
            fs::write(kept.dir.join(RECORD), serde_json::to_vec(&record).unwrap()).unwrap();
            assert_eq!(previews.get("m0re", &version), None);
            assert_eq!(previews.current(&[dropbox.clone()]), vec![]);
        }
        previews.store("m0re", &version, &tree(b"two")).unwrap();
        assert_eq!(previews.tree("m0re", &version), Some(tree(b"two")));
    }

    #[test]
    fn a_half_written_preview_is_never_seen_and_is_cleared_away() {
        let previews = previews();
        let version = HudVersion::of(&entry("budhud", "1"));
        let part = previews.root().join(".part-0123");
        let record = Record {
            id: "budhud".into(),
            version: "1".into(),
            sha256: digest(&tree(b"one")),
            files: 2,
            bytes: 1,
            downloaded_at: 0,
        };
        previews
            .write(&part, "budhud", &tree(b"one"), &record)
            .unwrap();
        // Published, but the record or a file never reached the disk.
        let cut = previews.root().join("budhud-1");
        fs::create_dir_all(cut.join("budhud")).unwrap();
        fs::write(cut.join("budhud/info.vdf"), b"").unwrap();
        assert_eq!(ids(&previews), Vec::<String>::new());
        assert_eq!(previews.folder("budhud"), None);
        fs::write(cut.join(RECORD), serde_json::to_vec(&record).unwrap()).unwrap();
        assert_eq!(previews.get("budhud", &version), None);

        previews.store("budhud", &version, &tree(b"one")).unwrap();
        assert!(!part.exists());
        assert_eq!(previews.tree("budhud", &version), Some(tree(b"one")));
    }

    #[test]
    fn a_failed_store_leaves_nothing_behind() {
        let previews = previews();
        let version = HudVersion::of(&entry("budhud", "1"));
        crate::disk_space::set_available_override(Some(1));
        let full = previews.store("budhud", &version, &tree(b"one"));
        crate::disk_space::set_available_override(None);
        assert!(full.is_err());
        let mut outside = tree(b"one");
        outside.insert("../../../outside.res", b"x".to_vec());
        assert!(previews.store("budhud", &version, &outside).is_err());
        assert_eq!(fs::read_dir(previews.root()).unwrap().count(), 0);
    }

    #[test]
    fn the_longest_unused_hud_goes_first() {
        let mut previews = previews();
        previews.limit = 2500;
        let version = |id| HudVersion::of(&entry(id, "1"));
        let store = |id| previews.store(id, &version(id), &tree(&[7; 1000])).unwrap();
        store("old");
        store("used");
        use_again_at(&previews, "old", 30);
        use_again_at(&previews, "used", 20);
        // Looking at the older one makes the other the longest unused.
        previews.get("old", &version("old")).unwrap();
        use_again_at(&previews, "old", 10);
        store("new");
        assert_eq!(ids(&previews), ["new", "old"]);
        // One larger than the limit still shows.
        previews
            .store("huge", &version("huge"), &tree(&[7; 5000]))
            .unwrap();
        assert_eq!(ids(&previews), ["huge"]);
    }
}
