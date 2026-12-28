//! What a change to the live Deadlock setup replaced, so that one that stops partway can be undone.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::binds::{resolve_deadlock_keybinds_file, resolve_deadlock_user_keys_files};
use super::crosshair::resolve_deadlock_hero_settings_file;
use super::deadlock_blobs_dir;
use super::gameplay::resolve_deadlock_user_convars_files;
use super::perf::{deadlock_user_baselines_dir, resolve_deadlock_user_cfg_file};
use crate::hash::{
    copy_verified_atomic_within, part_path, read_small_file_bounded, remove_file_force_within,
    sha256_file, validate_file_within, write_atomic_within,
};

/// More than any file kept here may hold: cfgs, settings files, saved originals and records.
const MAX_SMALL_FILE_BYTES: usize = 16 * 1024 * 1024;

struct SmallFile {
    base: PathBuf,
    path: PathBuf,
    /// `None` when there was no file.
    before: Option<Vec<u8>>,
}

impl SmallFile {
    fn read(base: &Path, path: PathBuf) -> io::Result<Self> {
        let read = || -> io::Result<Option<Vec<u8>>> {
            if !exists(&path)? {
                return Ok(None);
            }
            validate_file_within(base, &path)?;
            read_small_file_bounded(&path, MAX_SMALL_FILE_BYTES).map(Some)
        };
        let before = read().map_err(|err| {
            io::Error::new(
                err.kind(),
                format!("Could not read {}: {err}", path.display()),
            )
        })?;
        Ok(Self {
            base: base.to_path_buf(),
            path,
            before,
        })
    }

    fn put_back(&self) -> io::Result<()> {
        match &self.before {
            Some(bytes) if fs::read(&self.path).is_ok_and(|now| now == *bytes) => Ok(()),
            Some(bytes) => write_atomic_within(&self.base, &self.path, bytes),
            None if exists(&self.path)? => remove_file_force_within(&self.base, &self.path),
            None => Ok(()),
        }
    }
}

fn exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

pub(super) struct LiveUndo {
    root: PathBuf,
    blobs_dir: PathBuf,
    originals_dir: PathBuf,
    added_mods: Vec<PathBuf>,
    /// Path and hash of each mod file that was replaced or removed.
    lost_mods: Vec<(PathBuf, String)>,
    files: Vec<SmallFile>,
    originals: Vec<SmallFile>,
    records: Vec<SmallFile>,
    /// The note about a change that isn't finished.
    note: Option<SmallFile>,
}

impl LiveUndo {
    pub(super) fn new(data_dir: &Path, root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            blobs_dir: deadlock_blobs_dir(data_dir),
            originals_dir: deadlock_user_baselines_dir(data_dir),
            added_mods: Vec::new(),
            lost_mods: Vec::new(),
            files: Vec::new(),
            originals: Vec::new(),
            records: Vec::new(),
            note: None,
        }
    }

    pub(super) fn added_mod(&mut self, path: PathBuf) {
        self.added_mods.push(path);
    }

    pub(super) fn lost_mod(&mut self, path: PathBuf, sha: String) {
        self.lost_mods.push((path, sha));
    }

    pub(super) fn keep_record(&mut self, dir: &Path, path: PathBuf) -> io::Result<()> {
        self.records.push(SmallFile::read(dir, path)?);
        Ok(())
    }

    pub(super) fn keep_note(&mut self, dir: &Path, path: PathBuf) -> io::Result<()> {
        self.note = Some(SmallFile::read(dir, path)?);
        Ok(())
    }

    pub(super) fn keep_live_file(&mut self, path: PathBuf) -> io::Result<()> {
        self.files.push(SmallFile::read(&self.root, path)?);
        Ok(())
    }

    /// Keeps the player's settings files and the originals saved for them.
    pub(super) fn keep_settings_files(&mut self, steam_roots: &[PathBuf]) -> io::Result<()> {
        let root = &self.root;
        let (local_convars, cloud_convars) = resolve_deadlock_user_convars_files(root, steam_roots);
        let (local_keys, cloud_keys) = resolve_deadlock_user_keys_files(root, steam_roots);
        let found = [
            resolve_deadlock_user_cfg_file(root, steam_roots, "video.txt"),
            resolve_deadlock_user_cfg_file(root, steam_roots, "machine_convars.vcfg"),
            resolve_deadlock_hero_settings_file(steam_roots).map(|(base, path, _)| (base, path)),
            local_convars,
            cloud_convars,
            resolve_deadlock_keybinds_file(steam_roots),
            local_keys,
            cloud_keys,
        ];
        for (base, path) in found.into_iter().flatten() {
            self.files.push(SmallFile::read(&base, path)?);
        }
        for path in files_in(&self.originals_dir)? {
            self.originals
                .push(SmallFile::read(&self.originals_dir, path)?);
        }
        Ok(())
    }

    /// Removes what a write that was cut off left beside the files kept here.
    pub(super) fn remove_leftovers(&self) {
        for file in &self.files {
            let part = part_path(&file.path);
            if part.is_file() {
                let _ = remove_file_force_within(&file.base, &part);
            }
        }
    }

    /// Puts back all it can, then reports the first failure.
    pub(super) fn put_back(&self) -> io::Result<()> {
        let mut result = Ok(());
        for path in &self.added_mods {
            if exists(path).unwrap_or(true) {
                result = result.and(remove_file_force_within(&self.root, path));
            }
        }
        for (path, sha) in &self.lost_mods {
            if sha256_file(path).is_ok_and(|now| now == *sha) {
                continue;
            }
            let blob = self.blobs_dir.join(format!("{sha}.vpk"));
            let copied = copy_verified_atomic_within(&self.root, &blob, path, sha);
            result = result.and(copied.map(|_| ()));
        }
        for file in &self.files {
            result = result.and(file.put_back());
        }
        // A settings file still holding execs' values needs its saved original, and files still
        // from the other profile need the records, so both wait until everything else is back.
        result?;
        for file in &self.originals {
            file.put_back()?;
        }
        if !self.files.is_empty() {
            for path in files_in(&self.originals_dir)? {
                if !self.originals.iter().any(|file| file.path == path) {
                    remove_file_force_within(&self.originals_dir, &path)?;
                }
            }
        }
        self.records.iter().try_for_each(SmallFile::put_back)?;
        self.note.iter().try_for_each(SmallFile::put_back)
    }
}

fn files_in(dir: &Path) -> io::Result<Vec<PathBuf>> {
    if !exists(dir)? {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            files.push(entry.path());
        }
    }
    Ok(files)
}
