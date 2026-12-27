//! Small pictures of a profile's custom packs, as the app last showed them.
//!
//! Each is the `data:` URL the page draws. They are only a convenience: one
//! that is missing or damaged is left out, and clearing downloads removes all.

use std::path::Path;
use std::time::SystemTime;

use crate::hash::{sha256_hex, write_atomic};

/// Inside the app's data directory.
pub const DIR: &str = "pack-pictures";
/// A picture of 120 by 120 is far below this.
const MAX_PICTURE_BYTES: usize = 128 * 1024;
/// Enough for several hundred packs.
const MAX_BYTES: u64 = 8 * 1024 * 1024;

fn is_picture(text: &str) -> bool {
    let body = ["data:image/png;base64,", "data:image/jpeg;base64,"]
        .iter()
        .find_map(|start| text.strip_prefix(start));
    text.len() <= MAX_PICTURE_BYTES
        && body.is_some_and(|body| {
            !body.is_empty()
                && body
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"+/=".contains(&byte))
        })
}

/// The kept picture for each key, in the same order.
pub fn load(data_dir: &Path, keys: &[String]) -> Vec<Option<String>> {
    let dir = data_dir.join(DIR);
    keys.iter()
        .map(|key| {
            let path = dir.join(sha256_hex(key.as_bytes()));
            if std::fs::metadata(&path).ok()?.len() > MAX_PICTURE_BYTES as u64 {
                return None;
            }
            let text = std::fs::read_to_string(&path)
                .ok()
                .filter(|t| is_picture(t))?;
            // The time a file was written doubles as the time it was last used.
            let file = std::fs::File::options().append(true).open(&path);
            let _ = file.and_then(|file| file.set_modified(SystemTime::now()));
            Some(text)
        })
        .collect()
}

pub fn save(data_dir: &Path, key: &str, picture: &str) -> Result<(), String> {
    save_within(data_dir, key, picture, MAX_BYTES)
}

fn save_within(data_dir: &Path, key: &str, picture: &str, limit: u64) -> Result<(), String> {
    if !is_picture(picture) {
        return Err("That is not a small picture.".into());
    }
    let dir = data_dir.join(DIR);
    let path = dir.join(sha256_hex(key.as_bytes()));
    write_atomic(&path, picture.as_bytes()).map_err(|err| err.to_string())?;
    trim(&dir, &path, limit);
    Ok(())
}

/// Removes the longest unused until the rest fits.
fn trim(dir: &Path, newest: &Path, limit: u64) {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let mut files: Vec<_> = entries
        .filter_map(|entry| {
            let meta = entry.metadata().ok().filter(|meta| meta.is_file())?;
            Some((meta.modified().ok()?, meta.len(), entry.path()))
        })
        .collect();
    files.sort();
    let mut total: u64 = files.iter().map(|file| file.1).sum();
    for (_, len, path) in files {
        if total <= limit {
            break;
        }
        if path != newest && std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const PNG: &str = "data:image/png;base64,";

    fn keys(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn a_kept_picture_is_read_back_by_its_key() {
        let dir = tempfile::tempdir().unwrap();
        let picture = format!("{PNG}aGk=");
        assert_eq!(load(dir.path(), &keys(&["a"])), [None]);
        save(dir.path(), "a", &picture).unwrap();
        assert_eq!(
            load(dir.path(), &keys(&["b", "a"])),
            [None, Some(picture.clone())]
        );
        let newer = "data:image/jpeg;base64,AAAA";
        save(dir.path(), "a", newer).unwrap();
        assert_eq!(load(dir.path(), &keys(&["a"])), [Some(newer.to_string())]);
    }

    #[test]
    fn only_small_pictures_are_kept_or_read() {
        let dir = tempfile::tempdir().unwrap();
        for bad in [
            "",
            PNG,
            "https://example.com/a.png",
            "data:image/svg+xml;base64,AAAA",
            "data:image/png;base64,\"><script>",
            &format!("{PNG}{}", "A".repeat(MAX_PICTURE_BYTES)),
        ] {
            assert!(save(dir.path(), "a", bad).is_err());
            assert!(!dir.path().join(DIR).exists());
        }
        save(dir.path(), "a", &format!("{PNG}AAAA")).unwrap();
        let path = dir.path().join(DIR).join(sha256_hex(b"a"));
        std::fs::write(&path, [0, 159, 146, 150]).unwrap();
        assert_eq!(load(dir.path(), &keys(&["a"])), [None]);
    }

    #[test]
    fn the_longest_unused_makes_room() {
        let dir = tempfile::tempdir().unwrap();
        let picture = format!("{PNG}{}", "A".repeat(1000));
        for (name, age) in [("old", 30), ("used", 20)] {
            save_within(dir.path(), name, &picture, 2500).unwrap();
            let path = dir.path().join(DIR).join(sha256_hex(name.as_bytes()));
            let file = std::fs::File::options().append(true).open(path).unwrap();
            file.set_modified(SystemTime::now() - Duration::from_secs(age))
                .unwrap();
        }
        // Reading the older one makes the other the longest unused.
        load(dir.path(), &keys(&["old"]));
        save_within(dir.path(), "new", &picture, 2500).unwrap();
        let kept: Vec<bool> = load(dir.path(), &keys(&["old", "used", "new"]))
            .iter()
            .map(Option::is_some)
            .collect();
        assert_eq!(kept, [true, false, true]);
    }
}
