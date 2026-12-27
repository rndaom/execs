//! The originals execs saves before it first changes one of the player's
//! Deadlock settings files. Steam keeps these files per account, so each
//! ledger holds one original per path instead of only the latest one.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::SystemTime;

use serde::{Deserialize, Deserializer, Serialize};

use super::kv::canonical_kv_value;
use crate::hash::sha256_hex;

pub(super) trait SavedOriginal {
    fn path(&self) -> &str;
}

#[derive(Debug, Clone, Serialize)]
#[serde(transparent)]
pub(super) struct SavedOriginals<T>(Vec<T>);

impl<T> Default for SavedOriginals<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> SavedOriginals<T> {
    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(super) fn put(&mut self, original: Option<T>) {
        self.0.extend(original);
    }
}

impl<T: SavedOriginal> SavedOriginals<T> {
    pub(super) fn take(&mut self, path: &str) -> Option<T> {
        let index = self.0.iter().position(|saved| saved.path() == path)?;
        Some(self.0.remove(index))
    }
}

// Ledgers written before originals were kept per account hold a single one.
impl<'de, T: Deserialize<'de>> Deserialize<'de> for SavedOriginals<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored<T> {
            PerAccount(Vec<T>),
            Single(T),
        }
        Ok(Self(
            match Option::<Stored<T>>::deserialize(deserializer)? {
                Some(Stored::PerAccount(saved)) => saved,
                Some(Stored::Single(saved)) => vec![saved],
                None => Vec::new(),
            },
        ))
    }
}

/// A settings file with other values than execs last wrote there.
pub(super) struct ChangedFile {
    pub name: &'static str,
    pub modified: Option<SystemTime>,
    pub values: BTreeMap<String, String>,
}

impl ChangedFile {
    /// `written` has the keys and values execs wrote, `now` finds what a key in lower case has.
    pub(super) fn new<'a>(
        name: &'static str,
        path: &Path,
        written: impl Iterator<Item = (&'a str, &'a str)>,
        now: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let changed = written.filter_map(|(key, written)| {
            let key = key.to_ascii_lowercase();
            let now = now(&key)?;
            // Convars can have a version: `rate$2`.
            let name = key.split_once('$').map_or(key.as_str(), |(name, _)| name);
            (!is_same_value(&now, written)).then(|| (name.to_string(), now))
        });
        Self {
            name,
            modified: fs::metadata(path).and_then(|meta| meta.modified()).ok(),
            values: changed.collect(),
        }
    }
}

/// Deadlock writes numbers back in its own way, such as 0.699999988 for 0.7.
pub(super) fn is_same_value(a: &str, b: &str) -> bool {
    let (a, b) = (canonical_kv_value(a), canonical_kv_value(b));
    a == b || {
        let numbers = a.parse::<f64>().ok().zip(b.parse::<f64>().ok());
        numbers.is_some_and(|(a, b)| (a - b).abs() <= 1e-6 * a.abs().max(1.0))
    }
}

/// Backup file name for `file_name` as found at `path`.
pub(super) fn backup_file_name(file_name: &str, path: &str) -> String {
    let id = &sha256_hex(path.as_bytes())[..16];
    format!("{file_name}.{id}.orig")
}
