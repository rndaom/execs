//! The originals execs saves before it first changes one of the player's
//! Deadlock settings files. Steam keeps these files per account, so each
//! ledger holds one original per path instead of only the latest one.

use serde::{Deserialize, Deserializer, Serialize};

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

/// Backup file name for `file_name` as found at `path`.
pub(super) fn backup_file_name(file_name: &str, path: &str) -> String {
    let id = &sha256_hex(path.as_bytes())[..16];
    format!("{file_name}.{id}.orig")
}
