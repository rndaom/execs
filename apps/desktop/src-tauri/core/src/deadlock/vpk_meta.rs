//! Read-only inspection of Deadlock addon VPKs (`modinfo.json`,
//! `addoninfo.txt`, `mods.txt`) and slot-priority conflict computation.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::mods::DEADLOCK_MAX_MOD_BYTES;
use crate::profile::ProfileError;
use crate::vpk::{
    inspect_single_vpk_file, read_vpk_dir_bytes_filtered, validate_vpk_dir_bytes_with_paths,
    VpkArchive,
};

const MAX_CONFLICT_SAMPLE_PATHS: usize = 25;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DeadlockVpkInfo {
    pub title: Option<String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub built_for_client: Option<String>,
    pub entry_paths: Vec<String>,
    pub entry_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockModConflict {
    pub winner_id: String,
    pub winner_name: String,
    pub winner_slot: u8,
    pub loser_id: String,
    pub loser_name: String,
    pub loser_slot: u8,
    pub shared_count: usize,
    pub sample_paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ModInfoJson {
    title: Option<String>,
    author: Option<String>,
    version: Option<String>,
}

fn is_meta_entry(path: &str) -> bool {
    path.eq_ignore_ascii_case("modinfo.json") || path.eq_ignore_ascii_case("addoninfo.txt")
}

const MAX_DEADLOCK_META_ENTRY_BYTES: u64 = 1024 * 1024;
const MAX_DEADLOCK_META_TOTAL_BYTES: u64 = 2 * 1024 * 1024;

/// Inspect a single-file Deadlock addon VPK from raw bytes, validating the
/// directory header, collecting normalized entry paths, and extracting
/// `modinfo.json` and `addoninfo.txt` if present.
pub fn inspect_vpk_bytes(bytes: &[u8]) -> Result<DeadlockVpkInfo, ProfileError> {
    let mut entry_paths = Vec::new();
    validate_vpk_dir_bytes_with_paths(bytes, &mut |rel| {
        if !is_meta_entry(rel) {
            entry_paths.push(rel.to_string());
        }
        Ok(())
    })
    .map_err(|err| ProfileError::Io(err.message()))?;

    let meta_archive = read_vpk_dir_bytes_filtered(bytes, &|rel| is_meta_entry(rel))
        .map_err(|err| ProfileError::Io(err.message()))?;

    Ok(parse_deadlock_meta(entry_paths, &meta_archive))
}

/// Inspect a single-file Deadlock addon VPK from disk in one pass without
/// loading its asset payload into memory.
pub fn inspect_vpk_file(path: &Path) -> Result<DeadlockVpkInfo, ProfileError> {
    let mut entry_paths = Vec::new();
    let (_, meta_archive) = inspect_single_vpk_file(
        path,
        DEADLOCK_MAX_MOD_BYTES,
        DEADLOCK_MAX_MOD_BYTES,
        &is_meta_entry,
        MAX_DEADLOCK_META_ENTRY_BYTES,
        MAX_DEADLOCK_META_TOTAL_BYTES,
        &mut |rel| {
            if !is_meta_entry(rel) {
                entry_paths.push(rel.to_string());
            }
            Ok(())
        },
    )
    .map_err(|err| ProfileError::Io(err.message()))?;

    Ok(parse_deadlock_meta(entry_paths, &meta_archive))
}

fn parse_deadlock_meta(entry_paths: Vec<String>, meta_archive: &VpkArchive) -> DeadlockVpkInfo {
    let mut info = DeadlockVpkInfo {
        entry_count: entry_paths.len(),
        entry_paths,
        ..Default::default()
    };

    if let Some((_, raw)) = meta_archive
        .files
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("addoninfo.txt"))
    {
        if let Ok(text) = std::str::from_utf8(raw) {
            parse_addoninfo(text, &mut info);
        }
    }

    if let Some((_, raw)) = meta_archive
        .files
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("modinfo.json"))
    {
        if let Ok(parsed) = serde_json::from_slice::<ModInfoJson>(raw) {
            if let Some(title) = parsed.title.filter(|s| !s.trim().is_empty()) {
                info.title = Some(title.trim().to_string());
            }
            if let Some(author) = parsed.author.filter(|s| !s.trim().is_empty()) {
                info.author = Some(author.trim().to_string());
            }
            if let Some(version) = parsed.version.filter(|s| !s.trim().is_empty()) {
                info.version = Some(version.trim().to_string());
            }
        }
    }

    info
}

fn parse_addoninfo(text: &str, info: &mut DeadlockVpkInfo) {
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") {
            continue;
        }
        let tokens = tokenize_kv_line(trimmed);
        if tokens.len() < 2 {
            continue;
        }
        let key = tokens[0].trim().to_ascii_lowercase();
        let val = tokens[1].trim().to_string();
        if val.is_empty() {
            continue;
        }
        match key.as_str() {
            "addontitle" | "title" => {
                if info.title.is_none() {
                    info.title = Some(val);
                }
            }
            "addonauthor" | "author" => {
                if info.author.is_none() {
                    info.author = Some(val);
                }
            }
            "addonversion" | "version" => {
                if info.version.is_none() {
                    info.version = Some(val);
                }
            }
            "builtforclient" if val.chars().all(|c| c.is_ascii_digit()) => {
                info.built_for_client = Some(val);
            }
            _ => {}
        }
    }
}

fn tokenize_kv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = line.char_indices().peekable();
    while let Some(&(_, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if ch == '/' && line[chars.peek().unwrap().0..].starts_with("//") {
            break;
        }
        if ch == '"' {
            chars.next();
            let mut val = String::new();
            for (_, c) in chars.by_ref() {
                if c == '"' {
                    break;
                }
                val.push(c);
            }
            out.push(val);
        } else {
            let mut val = String::new();
            while let Some(&(_, c)) = chars.peek() {
                if c.is_whitespace() {
                    break;
                }
                val.push(c);
                chars.next();
            }
            out.push(val);
        }
        if out.len() == 2 {
            break;
        }
    }
    out
}

/// Parse optional `addons/mods.txt` lines (e.g. `pak01_dir.vpk  HUD++  (hud.vpk)`)
/// as display titles keyed by lowercase VPK file name.
pub fn parse_mods_txt_titles(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let Some((pak, rest)) = trimmed.split_once(char::is_whitespace) else {
            continue;
        };
        let pak_lower = pak.trim().to_ascii_lowercase();
        if !(pak_lower.starts_with("pak") && pak_lower.ends_with("_dir.vpk")) {
            continue;
        }
        let rest = rest.trim().trim_start_matches(['-', ':', '=']).trim();
        if rest.is_empty() {
            continue;
        }
        let title = rest
            .rfind("  (")
            .or_else(|| rest.rfind(" ("))
            .map(|idx| rest[..idx].trim())
            .unwrap_or(rest);
        if !title.is_empty() {
            out.insert(pak_lower, title.to_string());
        }
    }
    out
}

/// Compute pairwise asset collisions across enabled Deadlock mods ordered by
/// slot ascending (`pak01` overrides `pak02`, so slot 1 wins over slot 2).
pub fn compute_mod_conflicts(
    enabled_mods: &[(String, String, u8, Vec<String>)],
) -> Vec<DeadlockModConflict> {
    let mut path_owners: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (idx, (_, _, _, paths)) in enabled_mods.iter().enumerate() {
        let unique: BTreeSet<String> = paths
            .iter()
            .filter(|p| !is_meta_entry(p))
            .map(|p| p.to_ascii_lowercase())
            .collect();
        for rel in unique {
            path_owners.entry(rel).or_default().push(idx);
        }
    }

    let mut pairs: BTreeMap<(usize, usize), Vec<String>> = BTreeMap::new();
    for (rel, mut owners) in path_owners {
        if owners.len() < 2 {
            continue;
        }
        owners.sort_by_key(|&idx| enabled_mods[idx].2);
        let winner = owners[0];
        for &loser in &owners[1..] {
            pairs.entry((winner, loser)).or_default().push(rel.clone());
        }
    }

    pairs
        .into_iter()
        .map(|((winner, loser), paths)| {
            let shared_count = paths.len();
            let sample_paths = paths.into_iter().take(MAX_CONFLICT_SAMPLE_PATHS).collect();
            DeadlockModConflict {
                winner_id: enabled_mods[winner].0.clone(),
                winner_name: enabled_mods[winner].1.clone(),
                winner_slot: enabled_mods[winner].2,
                loser_id: enabled_mods[loser].0.clone(),
                loser_name: enabled_mods[loser].1.clone(),
                loser_slot: enabled_mods[loser].2,
                shared_count,
                sample_paths,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vpk::write_vpk_v2;

    #[test]
    fn inspects_modinfo_and_addoninfo_excluding_meta_from_entries() {
        let mut files = BTreeMap::new();
        files.insert(
            "modinfo.json".into(),
            br#"{"title":"HUD++","author":"HoppCX","version":"1.2"}"#.to_vec(),
        );
        files.insert(
            "addoninfo.txt".into(),
            b"\"AddonInfo\"\n{\n\taddontitle \"Fallback\"\n\tbuiltforclient \"6895\"\n}\n".to_vec(),
        );
        files.insert("panorama/styles/hud.vcss_c".into(), b"css".to_vec());
        let bytes = write_vpk_v2(&files);

        let info = inspect_vpk_bytes(&bytes).unwrap();
        assert_eq!(info.title.as_deref(), Some("HUD++"));
        assert_eq!(info.author.as_deref(), Some("HoppCX"));
        assert_eq!(info.version.as_deref(), Some("1.2"));
        assert_eq!(info.built_for_client.as_deref(), Some("6895"));
        assert_eq!(info.entry_paths, vec!["panorama/styles/hud.vcss_c"]);
        assert_eq!(info.entry_count, 1);

        let dir = crate::test_temp_dir();
        let file_path = dir.join("addon.vpk");
        std::fs::write(&file_path, &bytes).unwrap();
        let file_info = inspect_vpk_file(&file_path).unwrap();
        assert_eq!(file_info, info);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn computes_slot_ordered_conflicts_without_counting_metadata() {
        let mods = vec![
            (
                "m1".into(),
                "HUD++".into(),
                1u8,
                vec![
                    "modinfo.json".into(),
                    "panorama/styles/top_bar.vcss_c".into(),
                    "models/hero.vmdl_c".into(),
                ],
            ),
            (
                "m2".into(),
                "Minimal Topbar".into(),
                2u8,
                vec![
                    "addoninfo.txt".into(),
                    "panorama/styles/top_bar.vcss_c".into(),
                    "sounds/ping.vsnd_c".into(),
                ],
            ),
        ];
        let conflicts = compute_mod_conflicts(&mods);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].winner_slot, 1);
        assert_eq!(conflicts[0].winner_name, "HUD++");
        assert_eq!(conflicts[0].loser_slot, 2);
        assert_eq!(conflicts[0].shared_count, 1);
        assert_eq!(
            conflicts[0].sample_paths,
            vec!["panorama/styles/top_bar.vcss_c"]
        );
    }

    #[test]
    fn parses_mods_txt_titles() {
        let map = parse_mods_txt_titles(
            "pak01_dir.vpk  HUD++  (hud.vpk)\npak06_dir.vpk  Low detail map  (low.vpk)\n",
        );
        assert_eq!(map.get("pak01_dir.vpk").map(String::as_str), Some("HUD++"));
        assert_eq!(
            map.get("pak06_dir.vpk").map(String::as_str),
            Some("Low detail map")
        );
    }
}
