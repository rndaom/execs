//! What a power cut can leave behind, tried at every point of a save.
//!
//! The file helpers note each step they take. From those notes the tests build
//! folders as a drive could have kept them: data that was never flushed can be
//! gone or cut short, and an entry whose folder was never flushed can be there
//! or not, whatever happened before or after it. Recovery then has to bring back
//! exactly the old state or exactly the new one.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use crate::hash::sha256_hex;
use crate::hud::{install_hud_pack_to, HudTree};
use crate::profile::{
    create_profile_record_to, mutate_profile_files_to, recover_all_profile_mutations_to,
    recover_profile_mutation_to, set_active_profile_to, with_profile_process_sampler, FileSource,
    HudRecord, HudSource, ProfileLiveProjection, ProfileMutationRecovery,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    Folder(PathBuf),
    File(PathBuf, Vec<u8>),
    /// Of a file or a folder.
    Rename(PathBuf, PathBuf),
    /// Of a file or an empty folder.
    Remove(PathBuf),
    FlushFile(PathBuf),
    FlushFolder(PathBuf),
}

thread_local! {
    static STEPS: RefCell<Option<Vec<Step>>> = const { RefCell::new(None) };
    static STEPS_LEFT: Cell<Option<usize>> = const { Cell::new(None) };
}

pub(crate) fn note(step: impl FnOnce() -> Step) {
    STEPS.with(|steps| {
        if let Some(steps) = steps.borrow_mut().as_mut() {
            steps.push(step());
        }
    });
    let left = STEPS_LEFT.with(|left| {
        let now = left.get().map(|left| left - 1);
        left.replace(now);
        now
    });
    if left == Some(0) {
        STEPS_LEFT.with(|left| left.set(None));
        std::panic::resume_unwind(Box::new(Killed));
    }
}

struct Killed;

/// Stops `work` right after its step number `at`, as when the program is killed.
/// Returns the result when it has fewer steps.
pub(crate) fn killed_at<R>(at: usize, work: impl FnOnce() -> R) -> Option<R> {
    STEPS_LEFT.with(|left| left.set(Some(at)));
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work));
    STEPS_LEFT.with(|left| left.set(None));
    match result {
        Ok(result) => Some(result),
        Err(stop) if stop.is::<Killed>() => None,
        Err(panic) => std::panic::resume_unwind(panic),
    }
}

fn record<R>(run: impl FnOnce() -> R) -> (R, Vec<Step>) {
    STEPS.with(|steps| steps.replace(Some(Vec::new())));
    let result = run();
    let steps = STEPS.with(|steps| steps.take()).unwrap();
    (result, steps)
}

type Id = usize;
type Files = BTreeMap<PathBuf, Vec<u8>>;

#[derive(Clone)]
enum Node {
    File {
        data: Rc<Vec<u8>>,
        flushed: bool,
    },
    Folder {
        /// What the program sees.
        now: BTreeMap<OsString, Id>,
        /// What the drive has for certain.
        kept: BTreeMap<OsString, Id>,
    },
}

/// One entry of one folder that now names something else, or nothing.
#[derive(Clone)]
struct Entry {
    folder: Id,
    name: OsString,
    to: Option<Id>,
}

/// What a drive guarantees beyond its flushes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Drive {
    /// Nothing. A folder nobody flushed can go missing with all that is in it.
    Bare,
    /// Nothing is kept in a folder that isn't kept itself (ext4, btrfs, xfs).
    /// Also what NTFS promises, and enough for a library on another drive than
    /// TF2, where neither drive knows what the other has kept.
    KeepsParents,
    /// Entries reach the drive in the order they were made, each file flush
    /// takes the earlier ones along, and folder flushes do nothing. How NTFS
    /// works, for when it refuses to flush a folder.
    InOrder,
}

#[derive(Clone)]
struct Disk {
    drive: Drive,
    base: PathBuf,
    nodes: Vec<Node>,
    /// Changed entries the drive may or may not have yet. The two of a rename
    /// go together, unless a flush of one folder has already kept its half.
    waiting: Vec<Vec<Entry>>,
}

const BASE: Id = 0;

impl Disk {
    fn read(drive: Drive, base: &Path) -> Self {
        let mut disk = Self {
            drive,
            base: base.to_path_buf(),
            nodes: Vec::new(),
            waiting: Vec::new(),
        };
        disk.add(base);
        disk
    }

    fn add(&mut self, path: &Path) -> Id {
        let id = self.nodes.len();
        if path.is_dir() {
            self.nodes.push(Node::Folder {
                now: BTreeMap::new(),
                kept: BTreeMap::new(),
            });
            for entry in fs::read_dir(path).unwrap() {
                let entry = entry.unwrap();
                let child = self.add(&entry.path());
                let Node::Folder { now, kept } = &mut self.nodes[id] else {
                    unreachable!()
                };
                now.insert(entry.file_name(), child);
                kept.insert(entry.file_name(), child);
            }
        } else {
            self.nodes.push(Node::File {
                data: Rc::new(fs::read(path).unwrap()),
                flushed: true,
            });
        }
        id
    }

    fn folder(&self, id: Id) -> &BTreeMap<OsString, Id> {
        match &self.nodes[id] {
            Node::Folder { now, .. } => now,
            Node::File { .. } => panic!("not a folder"),
        }
    }

    fn is_folder(&self, id: Id) -> bool {
        matches!(self.nodes[id], Node::Folder { .. })
    }

    /// The nodes from the base down to `path`.
    fn way(&self, path: &Path) -> Vec<Id> {
        let mut way = vec![BASE];
        for name in path.strip_prefix(&self.base).unwrap() {
            let next = self.folder(*way.last().unwrap()).get(name);
            way.push(*next.unwrap_or_else(|| panic!("{} was never made", path.display())));
        }
        way
    }

    fn set(&mut self, path: &Path, to: Option<Id>) -> Entry {
        let folder = *self.way(path.parent().unwrap()).last().unwrap();
        let name = path.file_name().unwrap().to_os_string();
        let Node::Folder { now, .. } = &mut self.nodes[folder] else {
            unreachable!()
        };
        match to {
            Some(id) => now.insert(name.clone(), id),
            None => now.remove(&name),
        };
        Entry { folder, name, to }
    }

    fn keep(&mut self, entry: &Entry) {
        let Node::Folder { kept, .. } = &mut self.nodes[entry.folder] else {
            unreachable!()
        };
        match entry.to {
            Some(id) => kept.insert(entry.name.clone(), id),
            None => kept.remove(&entry.name),
        };
    }

    /// Keep the waiting entries that `chosen` picks, in the order they came. A
    /// folder is never in two places, so its two entries stay together.
    fn keep_where(&mut self, chosen: impl Fn(&Entry) -> bool) {
        let waiting = std::mem::take(&mut self.waiting);
        for change in waiting {
            let moved = change.len() == 2 && change[1].to.is_some_and(|to| self.is_folder(to));
            let together = moved && change.iter().any(&chosen);
            let mut left = Vec::new();
            for entry in change {
                if together || chosen(&entry) {
                    self.keep(&entry);
                    // What the name stood for before is over.
                    for earlier in &mut self.waiting {
                        earlier
                            .retain(|old| (old.folder, &old.name) != (entry.folder, &entry.name));
                    }
                } else {
                    left.push(entry);
                }
            }
            if !left.is_empty() {
                self.waiting.push(left);
            }
        }
        self.waiting.retain(|change| !change.is_empty());
    }

    fn keep_parents(&mut self, way: &[Id]) {
        let way: HashSet<Id> = way.iter().copied().collect();
        self.keep_where(|entry| {
            way.contains(&entry.folder) && entry.to.is_some_and(|to| way.contains(&to))
        });
    }

    fn take(&mut self, step: &Step) {
        match step {
            Step::Folder(path) => {
                self.nodes.push(Node::Folder {
                    now: BTreeMap::new(),
                    kept: BTreeMap::new(),
                });
                let entry = self.set(path, Some(self.nodes.len() - 1));
                self.waiting.push(vec![entry]);
            }
            Step::File(path, data) => {
                self.nodes.push(Node::File {
                    data: Rc::new(data.clone()),
                    flushed: false,
                });
                let entry = self.set(path, Some(self.nodes.len() - 1));
                self.waiting.push(vec![entry]);
            }
            Step::Rename(from, to) => {
                let node = *self.way(from).last().unwrap();
                let gone = self.set(from, None);
                let there = self.set(to, Some(node));
                self.waiting.push(vec![gone, there]);
            }
            Step::Remove(path) => {
                let entry = self.set(path, None);
                self.waiting.push(vec![entry]);
            }
            Step::FlushFile(path) => {
                let way = self.way(path);
                let Node::File { flushed, .. } = &mut self.nodes[*way.last().unwrap()] else {
                    panic!("{} is a folder", path.display())
                };
                *flushed = true;
                match self.drive {
                    Drive::Bare => {}
                    Drive::KeepsParents => self.keep_parents(&way),
                    Drive::InOrder => self.keep_where(|_| true),
                }
            }
            Step::FlushFolder(path) => {
                let way = self.way(path);
                let folder = *way.last().unwrap();
                if self.drive != Drive::InOrder {
                    self.keep_where(|entry| entry.folder == folder);
                }
                if self.drive == Drive::KeepsParents {
                    self.keep_parents(&way);
                }
            }
        }
    }

    /// The files a restart finds when `kept` says which waiting changes made it
    /// and `data` what is left of a file that was never flushed.
    fn after_a_cut(
        &self,
        kept: impl Fn(usize) -> bool,
        data: &dyn Fn(Id, &[u8]) -> Vec<u8>,
    ) -> Left {
        let mut disk = self.clone();
        let mut picked: Vec<bool> = (0..self.waiting.len()).map(kept).collect();
        if self.drive == Drive::KeepsParents {
            for at in (0..picked.len()).rev() {
                if picked[at] {
                    self.pick_parents(at, &mut picked);
                }
            }
        }
        for (change, picked) in self.waiting.iter().zip(picked) {
            if picked {
                for entry in change {
                    disk.keep(entry);
                }
            }
        }
        let mut left = Left::default();
        disk.collect(BASE, Path::new(""), false, data, &mut left);
        left
    }

    /// The folder that change `at` puts something in was made before it.
    fn pick_parents(&self, at: usize, picked: &mut [bool]) {
        for folder in self.waiting[at]
            .iter()
            .filter(|entry| entry.to.is_some())
            .map(|entry| entry.folder)
        {
            let made = self.waiting[..at]
                .iter()
                .rposition(|change| change.len() == 1 && change[0].to == Some(folder));
            if let Some(made) = made {
                picked[made] = true;
            }
        }
    }

    fn collect(
        &self,
        id: Id,
        path: &Path,
        seen: bool,
        data: &dyn Fn(Id, &[u8]) -> Vec<u8>,
        left: &mut Left,
    ) {
        match &self.nodes[id] {
            Node::File {
                data: whole,
                flushed,
            } => {
                let bytes = if *flushed || seen {
                    whole.to_vec()
                } else {
                    data(id, whole)
                };
                left.files.insert(path.to_path_buf(), bytes);
            }
            Node::Folder { now, kept } => {
                left.folders.insert(path.to_path_buf());
                for (name, child) in if seen { now } else { kept } {
                    self.collect(*child, &path.join(name), seen, data, left);
                }
            }
        }
    }

    /// What the program itself sees now.
    fn seen(&self) -> Left {
        let mut left = Left::default();
        self.collect(BASE, Path::new(""), true, &|_, _| unreachable!(), &mut left);
        left
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Left {
    folders: BTreeSet<PathBuf>,
    files: Files,
}

impl Left {
    fn read(base: &Path) -> Self {
        Disk::read(Drive::Bare, base).seen()
    }

    fn write(&self, base: &Path) {
        for entry in fs::read_dir(base).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                fs::remove_dir_all(path).unwrap();
            } else {
                fs::remove_file(path).unwrap();
            }
        }
        for folder in &self.folders {
            fs::create_dir_all(base.join(folder)).unwrap();
        }
        for (path, bytes) in &self.files {
            fs::write(base.join(path), bytes).unwrap();
        }
    }

    fn digest(&self) -> String {
        sha256_hex(format!("{self:?}").as_bytes())
    }
}

/// Every way to cut the power that is tried at one moment.
fn cuts(disk: &Disk, dice: &mut Dice) -> Vec<Left> {
    let waiting = disk.waiting.len();
    let gone = |_: Id, _: &[u8]| Vec::new();
    let half = |_: Id, whole: &[u8]| whole[..whole.len() / 2].to_vec();
    let whole = |_: Id, whole: &[u8]| whole.to_vec();
    let mut left = Vec::new();
    if disk.drive == Drive::InOrder {
        // Some of what came last is missing.
        for _ in 0..3 {
            let kept = dice.roll(waiting + 1);
            left.push(disk.after_a_cut(|at| at < kept, &gone));
            left.push(disk.after_a_cut(|at| at < kept, &half));
        }
        left.push(disk.after_a_cut(|_| true, &gone));
        return left;
    }
    left.push(disk.after_a_cut(|_| false, &gone));
    left.push(disk.after_a_cut(|_| true, &gone));
    left.push(disk.after_a_cut(|_| true, &half));
    if waiting > 1 {
        left.push(disk.after_a_cut(|at| at + 1 == waiting, &whole));
        left.push(disk.after_a_cut(|at| at + 1 < waiting, &whole));
        for _ in 0..3 {
            let picks: Vec<bool> = (0..waiting).map(|_| dice.roll(2) == 0).collect();
            let torn = dice.roll(3);
            left.push(
                disk.after_a_cut(|at| picks[at], &|id, data| match (id + torn) % 3 {
                    0 => Vec::new(),
                    1 => half(id, data),
                    _ => data.to_vec(),
                }),
            );
            let one = dice.roll(waiting);
            left.push(disk.after_a_cut(|at| at == one, &gone));
            left.push(disk.after_a_cut(|at| at != one, &gone));
        }
    }
    left
}

struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }
}

/// A profile that is on in a made-up TF2 folder.
struct Game {
    base: PathBuf,
    profiles: PathBuf,
    root: PathBuf,
    id: String,
}

/// A path as a profile writes it.
fn slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

const NOT_RUNNING: [&str; 1] = ["not-running"];

fn hud(files: &[(&str, &str)]) -> HudTree {
    let mut tree = HudTree::default();
    tree.insert(
        "info.vdf",
        b"\"hud\"\n{\n\t\"ui_version\"\t\"3\"\n}\n".to_vec(),
    );
    for (path, text) in files {
        tree.insert(*path, text.as_bytes().to_vec());
    }
    tree
}

fn hud_record(id: &str) -> HudRecord {
    HudRecord {
        id: id.into(),
        hash: Some("1".into()),
        source: HudSource::HudDb,
        options: BTreeMap::new(),
        files_sha256: None,
    }
}

impl Game {
    fn new() -> Self {
        // As execs names it: the temp folder can have a short name on Windows.
        let base = crate::finder::existing_canonical(&crate::test_temp_dir()).unwrap();
        let profiles = base.join("profiles");
        let root = base.join("Team Fortress 2");
        fs::create_dir_all(root.join("tf/cfg")).unwrap();
        fs::create_dir_all(root.join("tf/custom/mine")).unwrap();
        fs::write(root.join("tf/steam.inf"), "appID=440\n").unwrap();
        fs::write(root.join("tf/custom/mine/notes.txt"), "not in a profile\n").unwrap();
        let library = create_profile_record_to(&profiles, &root, "Main", NOT_RUNNING).unwrap();
        let id = library.profiles[0].id.clone();
        set_active_profile_to(&profiles, &root, &id, NOT_RUNNING).unwrap();
        Self {
            base,
            profiles,
            root,
            id,
        }
    }

    fn install(&self, id: &str, files: &[(&str, &str)]) {
        let (tree, record) = (hud(files), hud_record(id));
        let (profiles, root) = (&self.profiles, &self.root);
        install_hud_pack_to(profiles, root, &self.id, &tree, record, NOT_RUNNING).unwrap();
    }

    fn save(&self, puts: &[(&str, &str)], removes: &[&str]) {
        let puts: Vec<(String, FileSource<'_>)> = puts
            .iter()
            .map(|(path, text)| (path.to_string(), FileSource::Bytes(text.as_bytes())))
            .collect();
        let removes: Vec<String> = removes.iter().map(|path| path.to_string()).collect();
        mutate_profile_files_to(
            &self.profiles,
            &self.root,
            &self.id,
            &puts,
            &removes,
            ProfileLiveProjection::MirrorIfActive,
            NOT_RUNNING,
            |_| Ok(()),
        )
        .unwrap();
    }

    /// The start of the app, and then what the next save does first.
    fn recover(&self) -> Result<(), String> {
        recover_all_profile_mutations_to(&self.profiles, &self.root, NOT_RUNNING)
            .and_then(|()| recover_profile_mutation_to(&self.profiles, &self.root, &self.id))
            .map_err(|err| err.message().to_string())
            .and_then(|again| match again {
                ProfileMutationRecovery::Clean => Ok(()),
                _ => Err("recovery had to run twice".into()),
            })
    }

    /// Every file but what an interrupted write left beside a library record,
    /// and the copies of replaced HUDs. Also the empty folders in TF2 that are
    /// not in `known`.
    fn files(&self, known: &BTreeSet<PathBuf>) -> Files {
        let Left { folders, mut files } = Left::read(&self.base);
        let is_empty = |folder: &PathBuf| {
            let next = folders.range(folder.clone()..).nth(1);
            !files.keys().any(|file| file.starts_with(folder))
                && !next.is_some_and(|next| next.starts_with(folder))
        };
        let empty: Vec<_> = folders
            .iter()
            .filter(|dir| is_empty(dir))
            .cloned()
            .collect();
        files.extend(
            empty
                .into_iter()
                .filter(|dir| dir.starts_with("Team Fortress 2") && !known.contains(dir))
                .map(|dir| (dir, b"empty folder".to_vec())),
        );
        files.retain(|path, _| {
            let name = slashes(path);
            let record = name.starts_with("profiles") && name.ends_with(".execs-part");
            !record && !name.contains("/hud-backups/")
        });
        files
    }
}

impl Game {
    fn hud_copies(&self) -> Files {
        let mut files = Left::read(&self.base).files;
        files.retain(|path, _| {
            let name = slashes(path);
            name.contains("/hud-backups/") && !name.ends_with(".execs-part")
        });
        files
    }
}

impl Drop for Game {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

/// Flushes that are taken as not done, to see what they are for.
type Skipped<'a> = &'a dyn Fn(usize) -> bool;

struct Trial<'a> {
    game: &'a Game,
    old_folders: &'a BTreeSet<PathBuf>,
    old: &'a Files,
    copies: &'a Files,
    drive: Drive,
    dice: Dice,
    tried: HashSet<String>,
}

impl Trial<'_> {
    /// Cut the power after each of `steps` and start again. `Err` tells what
    /// was left the first time that brought back none of `allowed`. Without
    /// any, that moment is not tried.
    fn run<'f>(
        &mut self,
        before: &Left,
        steps: &[Step],
        allowed: &dyn Fn(usize) -> Option<[&'f Files; 2]>,
        skipped: Skipped<'_>,
        deeper: bool,
    ) -> Result<(), String> {
        before.write(&self.game.base);
        let mut disk = Disk::read(self.drive, &self.game.base);
        for (at, step) in steps.iter().enumerate() {
            if skipped(at) {
                continue;
            }
            disk.take(step);
            let Some(allowed) = allowed(at) else {
                continue;
            };
            for left in cuts(&disk, &mut self.dice) {
                if self.tried.insert(left.digest()) {
                    self.come_back(&left, allowed, deeper)
                        .map_err(|what| format!("cut after step {at} {}: {what}", short(step)))?;
                }
            }
        }
        Ok(())
    }

    fn come_back(&mut self, left: &Left, allowed: [&Files; 2], deeper: bool) -> Result<(), String> {
        left.write(&self.game.base);
        let (recovered, steps) = record(|| self.game.recover());
        recovered?;
        let files = self.game.files(self.old_folders);
        let copies = self.game.hud_copies();
        for (path, copy) in &copies {
            if self.copies.get(path) != Some(copy) {
                return Err(format!("damaged HUD copy: {}", path.display()));
            }
        }
        // Where the old HUD is gone, its copy has to be there.
        if files != *self.old && copies.len() != self.copies.len() {
            return Err("no whole HUD copy".into());
        }
        if !allowed.contains(&&files) {
            let off = allowed.map(|from| {
                let all: BTreeSet<_> = files.keys().chain(from.keys()).collect();
                all.into_iter()
                    .filter(|path| files.get(*path) != from.get(*path))
                    .cloned()
                    .collect::<Vec<_>>()
            });
            return Err(format!(
                "not whole: {:?}",
                off.iter().min_by_key(|off| off.len())
            ));
        }
        // The power can go again while the first cut is being repaired.
        if deeper && !steps.is_empty() && self.dice.roll(24) == 0 {
            self.run(left, &steps, &|_| Some(allowed), &|_| false, false)
                .map_err(|what| format!("again while recovering, {what}"))?;
        }
        Ok(())
    }
}

fn short(step: &Step) -> String {
    let name = |path: &Path| {
        let parts: Vec<_> = path.iter().rev().take(5).collect();
        parts
            .iter()
            .rev()
            .map(|part| part.to_string_lossy())
            .collect::<Vec<_>>()
            .join("/")
    };
    match step {
        Step::File(path, _) => format!("File({})", name(path)),
        Step::Folder(path) => format!("Folder({})", name(path)),
        Step::Rename(from, to) => format!("Rename({}, {})", name(from), name(to)),
        Step::Remove(path) => format!("Remove({})", name(path)),
        Step::FlushFile(path) => format!("FlushFile({})", name(path)),
        Step::FlushFolder(path) => format!("FlushFolder({})", name(path)),
    }
}

/// A save with its notes, and what was there before and after it. In the end
/// the player edits one of the files in TF2.
struct Save {
    game: Game,
    before: Left,
    old: Files,
    new: Files,
    /// The copies it keeps of replaced HUDs.
    copies: Files,
    edited: Files,
    steps: Vec<Step>,
    /// How many of the steps belong to the save.
    finished: usize,
}

impl Save {
    fn note(setup: impl FnOnce(&Game), change: impl FnOnce(&Game), edit: &str) -> Self {
        without_a_game(|| {
            let game = Game::new();
            setup(&game);
            let before = Left::read(&game.base);
            let old = game.files(&before.folders);
            let ((), mut steps) = record(|| change(&game));
            let real = Left::read(&game.base);
            let new = game.files(&before.folders);
            let copies = game.hud_copies();
            assert_ne!(old, new);
            before.write(&game.base);
            let mut disk = Disk::read(Drive::Bare, &game.base);
            steps.iter().for_each(|step| disk.take(step));
            assert_eq!(disk.seen().files, real.files, "a write was not noted");
            let finished = steps.len();
            let file = game.root.join(edit);
            let mut edited = new.clone();
            let place = file.strip_prefix(&game.base).unwrap().to_path_buf();
            assert!(edited.insert(place, b"edited\n".to_vec()).is_some());
            steps.extend([
                Step::Remove(file.clone()),
                Step::File(file.clone(), b"edited\n".to_vec()),
                Step::FlushFile(file.clone()),
                Step::FlushFolder(file.parent().unwrap().to_path_buf()),
            ]);
            Self {
                game,
                before,
                old,
                new,
                copies,
                edited,
                steps,
                finished,
            }
        })
    }

    fn cut(&self, drive: Drive, skipped: Skipped<'_>, deeper: bool) -> Result<(), String> {
        let last = self.steps.len() - 1;
        let allowed = |at| {
            if at == last {
                Some([&self.edited; 2])
            } else if at >= self.finished {
                None
            } else if at + 1 == self.finished && drive != Drive::InOrder {
                // What the app calls saved stays saved.
                Some([&self.new; 2])
            } else {
                Some([&self.old, &self.new])
            }
        };
        without_a_game(|| {
            Trial {
                game: &self.game,
                old_folders: &self.before.folders,
                old: &self.old,
                copies: &self.copies,
                drive,
                dice: Dice(0x9e37_79b9_7f4a_7c15),
                tried: HashSet::new(),
            }
            .run(&self.before, &self.steps, &allowed, skipped, deeper)
        })
    }
}

fn without_a_game<R>(run: impl FnOnce() -> R) -> R {
    with_profile_process_sampler(Vec::new, run)
}

const FIRST: &[(&str, &str)] = &[
    ("resource/clientscheme.res", "first scheme\n"),
    ("resource/ui/hudlayout.res", "first layout\n"),
    ("scripts/hudanimations.txt", "first animations\n"),
];
const SECOND: &[(&str, &str)] = &[
    ("resource/clientscheme.res", "second scheme\n"),
    ("resource/ui/hudammo.res", "second ammo\n"),
    ("materials/hud/one.vmt", "second material\n"),
];

fn another_hud() -> Save {
    Save::note(
        |game| game.install("firsthud", FIRST),
        |game| game.install("secondhud", SECOND),
        "tf/custom/secondhud/resource/ui/hudammo.res",
    )
}

/// Only TF2 has the player's version of the file that is replaced.
fn over_an_edited_file() -> Save {
    let pack = "tf/custom/execs-crosshair/scripts";
    let path = format!("{pack}/a.txt");
    Save::note(
        |game| {
            game.save(&[(&path, "a\n"), (&format!("{pack}/b.txt"), "b\n")], &[]);
            fs::write(game.root.join(&path), "edited by the player\n").unwrap();
        },
        |game| game.save(&[(&path, "a changed\n")], &[]),
        &path,
    )
}

/// One file and one folder keep their name, but not its case.
fn names_in_another_case() -> Save {
    Save::note(
        |game| game.save(LOWER, &[]),
        |game| game.save(UPPER, &[]),
        "tf/custom/pack/A0.txt",
    )
}

const LOWER: &[(&str, &str)] = &[
    ("tf/custom/pack/a0.txt", "a\n"),
    ("tf/custom/pack/a1.txt", "same\n"),
    ("tf/custom/pack/dir/b.txt", "b\n"),
    ("tf/custom/pack/c.txt", "c\n"),
];
const UPPER: &[(&str, &str)] = &[
    ("tf/custom/pack/A0.txt", "a changed\n"),
    ("tf/custom/pack/A1.txt", "same\n"),
    ("tf/custom/pack/Dir/b.txt", "b\n"),
];

fn a_newer_version_of_the_hud() -> Save {
    Save::note(
        |game| game.install("firsthud", FIRST),
        |game| game.install("firsthud", SECOND),
        "tf/custom/firsthud/resource/clientscheme.res",
    )
}

/// The old folder holds a file no profile has, so it moves aside.
fn another_hud_over_an_edited_one() -> Save {
    Save::note(
        |game| {
            game.install("firsthud", FIRST);
            fs::write(game.root.join("tf/custom/firsthud/mine.txt"), "mine\n").unwrap();
        },
        |game| game.install("secondhud", SECOND),
        "tf/custom/secondhud/resource/ui/hudammo.res",
    )
}

fn a_few_files() -> Save {
    Save::note(
        |game| {
            game.save(
                &[
                    ("tf/custom/execs-crosshair/scripts/a.txt", "a\n"),
                    ("tf/custom/execs-crosshair/scripts/b.txt", "b\n"),
                    ("tf/cfg/overrides/one.cfg", "bind a b\n"),
                ],
                &[],
            )
        },
        |game| {
            game.save(
                &[
                    ("tf/custom/execs-crosshair/scripts/a.txt", "a changed\n"),
                    ("tf/custom/execs-crosshair/materials/c.vmt", "c\n"),
                ],
                &["tf/custom/execs-crosshair/scripts/b.txt"],
            )
        },
        "tf/custom/execs-crosshair/scripts/a.txt",
    )
}

/// The power goes at every point of a switch. TF2 never finds a damaged file,
/// and the next switch, to either profile, leaves exactly that profile.
#[test]
fn a_switch_survives_a_power_cut() {
    without_a_game(|| {
        let game = Game::new();
        game.install("firsthud", FIRST);
        let shared = "tf/custom/execs-crosshair/scripts/a.txt";
        game.save(&[(shared, "a of main\n")], &[]);
        let library =
            create_profile_record_to(&game.profiles, &game.root, "Other", NOT_RUNNING).unwrap();
        let other = library.profiles.last().unwrap().id.clone();
        let files: Vec<(String, &str)> = SECOND
            .iter()
            .map(|(path, text)| (format!("tf/custom/secondhud/{path}"), *text))
            .chain([(shared.to_string(), "a of other\n")])
            .collect();
        let puts: Vec<_> = files
            .iter()
            .map(|(path, text)| (path.clone(), FileSource::Bytes(text.as_bytes())))
            .collect();
        mutate_profile_files_to(
            &game.profiles,
            &game.root,
            &other,
            &puts,
            &[],
            ProfileLiveProjection::MirrorIfActive,
            NOT_RUNNING,
            |_| Ok(()),
        )
        .unwrap();
        let switch = |id: &str| {
            let options = crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            };
            let (profiles, root) = (&game.profiles, &game.root);
            crate::switch::switch_profile_to(profiles, root, id, NOT_RUNNING, options, |_| {})
        };
        // Folders as well, so that an empty one counts.
        let live = || {
            let Left { folders, files } = Left::read(&game.base);
            let of_tf2 = |path: &PathBuf| path.starts_with("Team Fortress 2");
            let folders: Vec<_> = folders.into_iter().filter(of_tf2).collect();
            let files: Files = files.into_iter().filter(|(path, _)| of_tf2(path)).collect();
            (folders, files)
        };
        let before = Left::read(&game.base);
        let old = live();
        let (switched, steps) = record(|| switch(&other));
        switched.unwrap();
        let new = live();
        assert_ne!(old, new);

        let mut tried = HashSet::new();
        for drive in [Drive::KeepsParents, Drive::InOrder] {
            before.write(&game.base);
            let mut disk = Disk::read(drive, &game.base);
            let mut dice = Dice(0x9e37_79b9_7f4a_7c15);
            for (at, step) in steps.iter().enumerate() {
                disk.take(step);
                for left in cuts(&disk, &mut dice) {
                    if !tried.insert(left.digest()) {
                        continue;
                    }
                    let cut = format!("{drive:?}, cut after step {at} {}", short(step));
                    left.write(&game.base);
                    for (path, bytes) in live().1 {
                        let whole = [&old.1, &new.1]
                            .iter()
                            .any(|files| files.get(&path) == Some(&bytes));
                        let is_part = path.to_string_lossy().ends_with(".execs-part");
                        assert!(whole || is_part, "{cut}: damaged {}", path.display());
                    }
                    for (id, wanted) in [(&other, &new), (&game.id, &old)] {
                        left.write(&game.base);
                        switch(id).unwrap_or_else(|err| panic!("{cut}: {}", err.message()));
                        assert_eq!(&live(), wanted, "{cut}");
                    }
                }
            }
        }
    });
}

/// What a flush is for: the folder it is in, and which one of its kind.
fn flushes(save: &Save) -> Vec<(String, std::ops::Range<usize>)> {
    let place = |step: &Step| {
        let (kind, path) = match step {
            Step::FlushFile(path) => ("data", path),
            Step::FlushFolder(path) => ("names", path),
            _ => return None,
        };
        let path = path.strip_prefix(&save.game.base).unwrap();
        let profile = Path::new("profiles").join(&save.game.id);
        let place = match path.strip_prefix(&profile) {
            Ok(inside) if inside.starts_with(".mutation-data") => {
                let part = inside.iter().nth(2).unwrap();
                format!("transaction/{}", part.to_string_lossy())
            }
            Ok(inside) if inside.starts_with("files") => "library".into(),
            Ok(inside) if inside.starts_with("hud-backups") => "hud backup".into(),
            Ok(inside) if inside.as_os_str().is_empty() => "profile folder".into(),
            Ok(inside) => inside.to_string_lossy().into_owned(),
            Err(_) if path.starts_with("profiles") => "library index".into(),
            Err(_) => "TF2".into(),
        };
        Some(format!("{kind} of {place}"))
    };
    let mut runs: Vec<(String, std::ops::Range<usize>)> = Vec::new();
    for (at, step) in save.steps[..save.finished].iter().enumerate() {
        let Some(place) = place(step) else { continue };
        match runs.last_mut() {
            Some((last, range)) if *last == place && range.end == at => range.end += 1,
            _ => runs.push((place, at..at + 1)),
        }
    }
    let mut seen = BTreeMap::new();
    for (place, _) in &mut runs {
        let count = seen.entry(place.clone()).or_insert(0);
        *count += 1;
        *place = format!("{place}, {count}");
    }
    runs
}

fn whole_after_every_cut(save: &Save) {
    for drive in [Drive::KeepsParents, Drive::InOrder] {
        let result = save.cut(drive, &|_| false, true);
        assert_eq!(result, Ok(()), "{drive:?}");
    }
}

#[test]
fn a_newer_version_survives_a_power_cut() {
    whole_after_every_cut(&a_newer_version_of_the_hud());
}

#[test]
fn an_edited_hud_survives_a_power_cut() {
    whole_after_every_cut(&another_hud_over_an_edited_one());
}

#[test]
fn an_edited_file_survives_a_power_cut() {
    whole_after_every_cut(&over_an_edited_file());
}

#[test]
fn names_in_another_case_survive_a_power_cut() {
    let folder = crate::test_temp_dir();
    fs::write(folder.join("a"), "").unwrap();
    let folds = crate::hash::folds_case(&folder);
    fs::remove_dir_all(folder).unwrap();
    if folds {
        // The drives above don't. The next test covers these.
        return;
    }
    whole_after_every_cut(&names_in_another_case());
}

#[test]
fn a_few_files_survive_a_power_cut() {
    whole_after_every_cut(&a_few_files());
}

#[test]
fn every_flush_is_there_for_a_reason() {
    // Leaving these out breaks nothing here. The first two are about the names
    // of flushed new files, which the drives above keep but don't have to; the
    // third is one record, written the way every record is.
    const SPARE: [&str; 3] = ["transaction/new", "transaction/live-old", "library index"];
    let mut needed = BTreeMap::new();
    for save in [
        a_few_files(),
        over_an_edited_file(),
        another_hud_over_an_edited_one(),
        another_hud(),
    ] {
        for (flush, range) in flushes(&save) {
            let is_spare = |place: &&str| flush.starts_with(&format!("names of {place}"));
            if needed.get(&flush) == Some(&true) || SPARE.iter().any(is_spare) {
                continue;
            }
            let result = save.cut(Drive::KeepsParents, &|at| range.contains(&at), false);
            needed.insert(flush, result.is_err());
        }
    }
    assert_eq!(needed.len(), 19, "{needed:?}");
    assert!(needed.values().all(|needed| *needed), "{needed:?}");
}

/// Earlier versions flushed the folder a file left before the one it went to.
#[test]
fn a_library_file_that_a_cut_lost_comes_back_from_any_copy() {
    let save = a_few_files();
    let is_backup = |path: &Path| slashes(path).contains("/old/tf/");
    let moved = |step: &Step| matches!(step, Step::Rename(_, to) if is_backup(to));
    let last = save.steps.iter().rposition(moved).unwrap();
    without_a_game(|| {
        save.before.write(&save.game.base);
        let mut disk = Disk::read(Drive::Bare, &save.game.base);
        save.steps[..=last].iter().for_each(|step| disk.take(step));
        let mut left = disk.seen();
        let files = left.files.len();
        left.files
            .retain(|path, _| !is_backup(path) || !path.ends_with("scripts/a.txt"));
        assert_eq!(left.files.len(), files - 1);
        left.write(&save.game.base);
        save.game.recover().unwrap();
        assert_eq!(save.game.files(&save.before.folders), save.old);

        // TF2 has the new file already, so nothing holds the old one.
        let live = Path::new("Team Fortress 2/tf/custom/execs-crosshair/scripts/a.txt");
        left.files.insert(live.into(), b"a changed\n".to_vec());
        left.write(&save.game.base);
        let lost = save.game.recover().unwrap_err();
        let place = crate::profile::exclusive_file_path(
            &save.game.profiles,
            &save.game.id,
            "tf/custom/execs-crosshair/scripts/a.txt",
        );
        assert!(lost.contains(&*place.to_string_lossy()), "{lost}");
        assert_eq!(Left::read(&save.game.base).files, left.files);

        // The message says how to get out.
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, "a\n").unwrap();
        save.game.recover().unwrap();
        assert_eq!(save.game.files(&save.before.folders), save.old);
    });
}

#[test]
fn only_a_whole_pack_moves_as_one_folder() {
    let moves = |setup: &dyn Fn(&Path)| {
        let save = Save::note(
            |game| {
                game.install("firsthud", FIRST);
                setup(&game.profiles.join(&game.id).join("files/tf/custom"));
            },
            |game| game.install("secondhud", SECOND),
            "tf/custom/secondhud/resource/ui/hudammo.res",
        );
        whole_after_every_cut(&save);
        let is_kept = |path: &Path| slashes(path).contains("/files/tf/custom/");
        let count = |of: &dyn Fn(&Path, &Path) -> bool| {
            let is_move = |step: &&Step| matches!(step, Step::Rename(from, to) if of(from, to));
            save.steps.iter().filter(is_move).count()
        };
        let out = count(&|from, to| is_kept(from) && !is_kept(to));
        let back = count(&|from, to| !is_kept(from) && is_kept(to));
        (out, back)
    };
    let files = FIRST.len() + 1;
    assert_eq!(moves(&|_| {}), (1, 1));
    let stray = |library: &Path| fs::write(library.join("firsthud/stray.txt"), "stray\n").unwrap();
    assert_eq!(moves(&stray), (files, 1));
    let husk = |library: &Path| fs::create_dir_all(library.join("secondhud/resource")).unwrap();
    assert_eq!(moves(&husk), (1, files));
}

/// The names below `folder` and what is in them, in lower case where the drive
/// ignores it.
fn names(folder: &Path) -> Named {
    let folds = crate::hash::folds_case(folder);
    let left = Left::read(folder).files;
    let mut names: Vec<_> = left
        .into_iter()
        .map(|(path, bytes)| {
            let name = slashes(&path);
            (if folds { name.to_lowercase() } else { name }, bytes)
        })
        .collect();
    names.sort();
    names
}

/// Run `change`, but close the app at its `at`-th look for the game. Whether it
/// came that far.
fn closed_at(at: usize, change: impl FnOnce()) -> bool {
    let looks = std::cell::Cell::new(0);
    let look = move || {
        looks.set(looks.get() + 1);
        assert!(looks.get() != at, "the app closed");
        Vec::new()
    };
    let run = std::panic::AssertUnwindSafe(|| with_profile_process_sampler(look, change));
    std::panic::catch_unwind(run).is_err()
}

fn journal(game: &Game) -> PathBuf {
    let profile = game.profiles.join(&game.id);
    profile.join(".mutation-journal.json")
}

/// On every kind of drive, unlike the tests above.
#[test]
fn names_in_another_case_survive_a_closed_app() {
    let state = |game: &Game| {
        let library = game.profiles.join(&game.id).join("files/tf/custom");
        (names(&library), names(&game.root.join("tf/custom")))
    };
    // Up to 0.3.0 a journal had the removal and the write apart on every drive.
    for apart in [false, true] {
        for at in 1.. {
            let game = Game::new();
            without_a_game(|| game.save(LOWER, &[]));
            let old = state(&game);
            let closed = closed_at(at, || game.save(UPPER, &[]));
            if apart && crate::hash::folds_case(&game.root) && journal(&game).is_file() {
                let text = fs::read_to_string(journal(&game)).unwrap();
                let mut journal_now: serde_json::Value = serde_json::from_str(&text).unwrap();
                let changes = journal_now["liveChanges"].as_array_mut().unwrap();
                for change in std::mem::take(changes) {
                    let name = change["path"].as_str().unwrap().to_string();
                    let lower = name.replace("/A", "/a").replace("/D", "/d");
                    if lower != name {
                        changes.push(serde_json::json!({
                            "path": lower, "oldSha256": change["oldSha256"], "newSha256": null,
                        }));
                    }
                    changes.push(change);
                }
                fs::write(journal(&game), journal_now.to_string()).unwrap();
            }
            without_a_game(|| game.recover()).unwrap();
            let left = state(&game);
            without_a_game(|| game.save(UPPER, &[]));
            let new = state(&game);
            assert!(left == old || left == new, "{at}: {left:?}");
            assert_eq!(new.0.len(), LOWER.len());
            assert_eq!(new.0.len() + 1, new.1.len());
            if !closed {
                assert!(at > 10);
                break;
            }
        }
    }
}

/// On a drive that ignores case both files are in one folder, which has the
/// first spelling.
#[test]
fn a_folder_spelled_two_ways_keeps_only_its_own_files() {
    let (first, second) = ("tf/custom/pack/Dir/a.txt", "tf/custom/pack/dir/b.txt");
    let other = ("tf/custom/pack/c.txt", "c\n");
    let game = Game::new();
    without_a_game(|| game.save(&[("tf/custom/other/d.txt", "d\n")], &[]));
    // Alone, the two are a whole pack. With `other` they move one by one.
    for with in [&[][..], &[other]] {
        without_a_game(|| {
            game.save(with, &[]);
            let before = versions(&game);
            for text in ["one\n", "two\n", "three\n"] {
                game.save(&[(first, text), (second, text)], &[]);
                let (live, library, record) = versions(&game);
                assert_eq!(library.len(), before.1.len() + 2, "{library:?}");
                assert_eq!(live.len(), before.0.len() + 2, "{live:?}");
                assert_eq!(record.len(), before.2.len() + 2, "{record:?}");
            }
            game.save(&[], &[first, second]);
            assert_eq!(versions(&game), before);
            game.save(&[(first, "four\n"), (second, "four\n")], &[]);
            game.save(&[], &[first, second]);
            assert_eq!(versions(&game), before);
        });
    }
}

#[test]
fn a_journal_with_two_versions_of_a_live_file_is_refused() {
    for (second, version) in [("A0.txt", "again"), ("a0.txt", "another")] {
        let game = Game::new();
        without_a_game(|| game.save(LOWER, &[]));
        let mut at = 1;
        while !journal(&game).is_file() {
            assert!(closed_at(at, || game.save(UPPER, &[])));
            at += 1;
        }
        let text = fs::read_to_string(journal(&game)).unwrap();
        let mut changed: serde_json::Value = serde_json::from_str(&text).unwrap();
        let changes = changed["liveChanges"].as_array_mut().unwrap();
        changes.retain(|change| change["path"] == "tf/custom/pack/A0.txt");
        let mut double = changes[0].clone();
        double["path"] = format!("tf/custom/pack/{second}").into();
        changes.push(double);
        fs::write(journal(&game), changed.to_string()).unwrap();
        let refused = without_a_game(|| game.recover()).unwrap_err();
        assert!(
            refused.contains("duplicate live paths"),
            "{version}: {refused}"
        );
    }
}

/// A file and a link that turn up in the library while its pack moves aside.
#[test]
fn a_pack_takes_nothing_along_that_is_not_its_own() {
    for at in (1..).step_by(3) {
        let game = Game::new();
        without_a_game(|| game.install("firsthud", FIRST));
        let pack = game
            .profiles
            .join(&game.id)
            .join("files/tf/custom/firsthud");
        let target = game.base.join("target.txt");
        fs::write(&target, "not in the library\n").unwrap();
        let added = std::rc::Rc::new(std::cell::Cell::new(0));
        let look = {
            let (added, pack, target) = (added.clone(), pack.clone(), target.clone());
            let journal = journal(&game);
            move || {
                if added.get() > 0 || (journal.is_file() && pack.is_dir()) {
                    added.set(added.get() + 1);
                }
                if added.get() == 1 {
                    fs::write(pack.join("mine.txt"), "mine\n").unwrap();
                    #[cfg(unix)]
                    std::os::unix::fs::symlink(&target, pack.join("link.txt")).unwrap();
                    let _ = &target;
                }
                assert!(added.get() != at + 1, "the app closed");
                Vec::new()
            }
        };
        let install = std::panic::AssertUnwindSafe(|| {
            with_profile_process_sampler(look, || game.install("secondhud", SECOND))
        });
        let closed = std::panic::catch_unwind(install).is_err();
        assert!(added.get() > 0);
        without_a_game(|| game.recover()).unwrap();
        assert_eq!(fs::read(pack.join("mine.txt")).unwrap(), b"mine\n");
        #[cfg(unix)]
        assert_eq!(fs::read_link(pack.join("link.txt")).unwrap(), target);
        assert_eq!(fs::read(&target).unwrap(), b"not in the library\n");
        assert!(!journal(&game).exists());
        let data = game.profiles.join(&game.id).join(".mutation-data");
        assert!(!data.exists() || fs::read_dir(data).unwrap().next().is_none());
        if !closed {
            break;
        }
    }
}

#[cfg(unix)]
#[test]
fn an_unfinished_copy_that_cannot_go_yet_is_tried_again() {
    use std::os::unix::fs::PermissionsExt;
    let game = Game::new();
    let path = "tf/custom/pack/a.txt";
    without_a_game(|| game.save(&[(path, "a\n")], &[]));
    let part = game.root.join("tf/custom/pack/a.txt.execs-part");
    let mut at = 1;
    loop {
        assert!(closed_at(at, || game.save(&[(path, "a changed\n")], &[])));
        if part.is_file() {
            break;
        }
        without_a_game(|| game.recover()).unwrap();
        at += 1;
    }
    let may_write = |mode| {
        let pack = part.parent().unwrap();
        fs::set_permissions(pack, fs::Permissions::from_mode(mode)).unwrap();
    };
    may_write(0o555);
    let stuck = without_a_game(|| game.recover());
    may_write(0o755);
    assert!(stuck.unwrap_err().contains("a.txt.execs-part"));
    assert!(part.is_file() && journal(&game).is_file());
    without_a_game(|| game.recover()).unwrap();
    assert!(!part.exists() && !journal(&game).exists());
    assert_eq!(fs::read(game.root.join(path)).unwrap(), b"a\n");
}

type Named = Vec<(String, Vec<u8>)>;

/// The live files, the library's and what its record says about them.
fn versions(game: &Game) -> (Named, Named, Vec<String>) {
    let library = game.profiles.join(&game.id).join("files/tf/custom");
    let manifest = crate::profile::load_manifest(&game.profiles, &game.id).unwrap();
    let mut record: Vec<_> = manifest
        .files
        .iter()
        .map(|file| format!("{} {}", file.path, file.sha256))
        .collect();
    record.sort();
    (names(&game.root.join("tf/custom")), names(&library), record)
}

/// The app writes with several threads, which the tests above don't. It closes,
/// or TF2 starts for a moment or for good.
#[test]
fn several_writers_leave_one_whole_version() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    #[derive(Clone, Copy)]
    enum Stop {
        Closed,
        Started,
        StartedForGood,
    }
    type Step = fn(&Game);
    let changes: [(Step, Step); 2] = [
        (|game| game.save(LOWER, &[]), |game| game.save(UPPER, &[])),
        (
            |game| game.install("firsthud", FIRST),
            |game| game.install("secondhud", SECOND),
        ),
    ];
    for (before, change) in changes {
        for stop in [Stop::Closed, Stop::Started, Stop::StartedForGood] {
            for at in (1..).step_by(3) {
                let game = Game::new();
                without_a_game(|| before(&game));
                let old = versions(&game);
                let looks = Arc::new(AtomicUsize::new(0));
                let counted = looks.clone();
                let look: crate::profile::SharedLook = Arc::new(move || {
                    let look = counted.fetch_add(1, Ordering::SeqCst) + 1;
                    match stop {
                        Stop::Closed => assert!(look < at, "the app closed"),
                        Stop::Started if look == at => {
                            return vec![crate::process_lock::tf2_process()]
                        }
                        Stop::StartedForGood if look >= at => {
                            return vec![crate::process_lock::tf2_process()]
                        }
                        _ => {}
                    }
                    Vec::new()
                });
                let run = std::panic::AssertUnwindSafe(|| {
                    crate::profile::with_shared_look(&look, || change(&game))
                });
                let stopped = std::panic::catch_unwind(run).is_err();
                let nobody: crate::profile::SharedLook = Arc::new(Vec::new);
                let (left, new) = crate::profile::with_shared_look(&nobody, || {
                    game.recover().unwrap();
                    let left = versions(&game);
                    change(&game);
                    (left, versions(&game))
                });
                assert!(left == old || left == new, "{at}: {left:?}");
                if looks.load(Ordering::SeqCst) < at {
                    assert!(!stopped && at > 10);
                    break;
                }
            }
        }
    }
}

/// The player edits a file while it is being saved.
#[test]
fn an_edit_during_a_save_is_kept_and_named() {
    edited_during_a_save(|game| game.root.clone());
    // Or the library's copy of it.
    edited_during_a_save(|game| game.profiles.join(&game.id).join("files"));
}

fn edited_during_a_save(place: fn(&Game) -> PathBuf) {
    let path = "tf/custom/pack/a.txt";
    let (mut stuck, mut lost) = (0, 0);
    for at in 1.. {
        let game = Game::new();
        without_a_game(|| game.save(&[(path, "a\n"), ("tf/custom/pack/b.txt", "b\n")], &[]));
        let old = versions(&game);
        let file = path
            .split('/')
            .fold(place(&game), |file, part| file.join(part));
        let edited = std::rc::Rc::new(std::cell::Cell::new(false));
        let looks = std::rc::Rc::new(std::cell::Cell::new(0));
        let look = {
            let (looks, edited) = (looks.clone(), edited.clone());
            let (file, journal) = (file.clone(), journal(&game));
            move || {
                if looks.get() > 0 || journal.is_file() {
                    looks.set(looks.get() + 1);
                }
                if looks.get() == at && file.is_file() {
                    fs::write(&file, "edited by the player\n").unwrap();
                    edited.set(true);
                }
                Vec::new()
            }
        };
        let changed = [
            (path, "a changed\n"),
            ("tf/custom/pack/b.txt", "b changed\n"),
        ];
        let run = std::panic::AssertUnwindSafe(|| {
            with_profile_process_sampler(look, || game.save(&changed, &[]))
        });
        let _ = std::panic::catch_unwind(run);
        if looks.get() < at {
            break;
        }
        if !edited.get() {
            continue;
        }
        if fs::read(&file).unwrap() != b"edited by the player\n" {
            // Between the last look at the file and its replacement.
            lost += 1;
            continue;
        }
        if let Err(message) = without_a_game(|| game.recover()) {
            stuck += 1;
            assert!(message.contains(&file.display().to_string()), "{message}");
            assert!(message.contains("Move that file"), "{message}");
            fs::rename(&file, game.base.join("a.txt")).unwrap();
            without_a_game(|| game.recover()).unwrap();
            let left = versions(&game);
            without_a_game(|| game.save(&changed, &[]));
            assert!(left == old || left == versions(&game), "{at}: {left:?}");
        }
        assert!(!journal(&game).exists());
    }
    assert!(stuck > 0 && lost <= 1, "{stuck} {lost}");
}
