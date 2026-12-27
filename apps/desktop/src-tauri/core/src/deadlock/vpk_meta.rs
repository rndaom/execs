//! Read-only inspection of Deadlock addon VPKs (`modinfo.json`,
//! `addoninfo.txt`, `mods.txt`) and slot-priority conflict computation.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::mods::DEADLOCK_MAX_MOD_BYTES;
use crate::profile::ProfileError;
use crate::vpk::{
    inspect_single_vpk_file, read_vpk_dir_bytes_filtered, read_vpk_dir_file_filtered_bounded,
    validate_vpk_dir_bytes_with_paths, VpkArchive,
};

use super::citadel_dir;
use super::kv3::{decode_kv3, Kv3Node, Kv3Value, Source2Resource};

const MAX_CONFLICT_SAMPLE_PATHS: usize = 25;
const MAX_LAYOUT_ENTRY_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LAYOUT_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
const MAX_MISSING_IDS_PER_LAYOUT: usize = 16;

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockLayoutIssue {
    pub layout_path: String,
    pub missing_ids: Vec<String>,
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

/// The game keeps nothing beside its folders, so a readme there is not read, and
/// neither is what the mod's own tool left.
fn is_game_file(path: &str) -> bool {
    path.split_once('/')
        .is_some_and(|(top, _)| !top.eq_ignore_ascii_case("deadlockforge"))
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
            .filter(|p| is_game_file(p))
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

pub fn is_panorama_layout_path(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    low.starts_with("panorama/layout/") && low.ends_with(".vxml_c")
}

fn collect_vxml_panel_ids(node: &Kv3Node, ids: &mut BTreeSet<String>, depth: usize) {
    if depth > 64 {
        return;
    }
    if node.get("eType").and_then(Kv3Node::as_str) == Some("PANEL_ATTRIBUTE")
        && node.get("name").and_then(Kv3Node::as_str) == Some("id")
    {
        if let Some(id_val) = node
            .get("child")
            .and_then(|c| c.get("name"))
            .and_then(Kv3Node::as_str)
            .filter(|s| !s.is_empty())
        {
            ids.insert(id_val.to_string());
        }
    }
    if let Some(child) = node.get("child") {
        collect_vxml_panel_ids(child, ids, depth + 1);
    }
    if let Some(Kv3Value::Array(children)) = node.get("vecChildren").map(|n| &n.value) {
        for child in children {
            collect_vxml_panel_ids(child, ids, depth + 1);
        }
    }
}

/// Extract all declared Panorama panel `id` attributes from a compiled `.vxml_c`
/// resource's `LaCo` KV3 AST.
pub fn extract_vxml_panel_ids(raw: &[u8]) -> Result<BTreeSet<String>, ProfileError> {
    let res = Source2Resource::parse(raw)?;
    let laco = res.block(b"LaCo").ok_or_else(|| {
        ProfileError::Io("Panorama layout resource is missing LaCo block.".into())
    })?;
    let doc = decode_kv3(laco)?;
    let root = doc
        .root
        .get("m_AST")
        .and_then(|ast| ast.get("m_pRoot"))
        .ok_or_else(|| ProfileError::Io("Panorama layout AST is missing m_pRoot.".into()))?;
    let mut ids = BTreeSet::new();
    collect_vxml_panel_ids(root, &mut ids, 0);
    Ok(ids)
}

/// Compare overridden `panorama/layout/*.vxml_c` files in installed Deadlock
/// mod blobs against live stock `game/citadel/pak01_dir.vpk` and report any
/// stock panel IDs missing from a mod's copy (which cause Source 2 fatal errors
/// on load after game updates).
pub fn check_mods_stock_layout_compatibility(
    deadlock_root: &Path,
    mod_blobs: &[(String, PathBuf, Vec<String>)],
) -> BTreeMap<String, Vec<DeadlockLayoutIssue>> {
    let mut needed_layouts: BTreeSet<String> = BTreeSet::new();
    let mut mod_layouts: Vec<(&str, &Path, BTreeSet<String>)> = Vec::new();
    for (mod_id, blob_path, paths) in mod_blobs {
        let layouts: BTreeSet<String> = paths
            .iter()
            .filter(|p| is_panorama_layout_path(p))
            .map(|p| p.to_ascii_lowercase())
            .collect();
        if !layouts.is_empty() && blob_path.is_file() {
            needed_layouts.extend(layouts.iter().cloned());
            mod_layouts.push((mod_id.as_str(), blob_path.as_path(), layouts));
        }
    }
    if needed_layouts.is_empty() {
        return BTreeMap::new();
    }

    let stock_pak = citadel_dir(deadlock_root).join("pak01_dir.vpk");
    if !stock_pak.is_file() {
        return BTreeMap::new();
    }

    let Ok(stock_archive) = read_vpk_dir_file_filtered_bounded(
        &stock_pak,
        &|rel| needed_layouts.contains(&rel.to_ascii_lowercase()),
        MAX_LAYOUT_ENTRY_BYTES,
        MAX_LAYOUT_TOTAL_BYTES,
    ) else {
        return BTreeMap::new();
    };

    let mut stock_ids_by_layout: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (rel, bytes) in &stock_archive.files {
        if let Ok(ids) = extract_vxml_panel_ids(bytes) {
            if !ids.is_empty() {
                stock_ids_by_layout.insert(rel.to_ascii_lowercase(), ids);
            }
        }
    }
    if stock_ids_by_layout.is_empty() {
        return BTreeMap::new();
    }

    let mut results: BTreeMap<String, Vec<DeadlockLayoutIssue>> = BTreeMap::new();
    for (mod_id, blob_path, layouts) in mod_layouts {
        let stock_overridden: BTreeSet<String> = layouts
            .into_iter()
            .filter(|l| stock_ids_by_layout.contains_key(l))
            .collect();
        if stock_overridden.is_empty() {
            continue;
        }
        let Ok(mod_archive) = read_vpk_dir_file_filtered_bounded(
            blob_path,
            &|rel| stock_overridden.contains(&rel.to_ascii_lowercase()),
            MAX_LAYOUT_ENTRY_BYTES,
            MAX_LAYOUT_TOTAL_BYTES,
        ) else {
            continue;
        };

        let mut mod_issues = Vec::new();
        for (rel, mod_bytes) in &mod_archive.files {
            let key = rel.to_ascii_lowercase();
            let Some(stock_ids) = stock_ids_by_layout.get(&key) else {
                continue;
            };
            let Ok(mod_ids) = extract_vxml_panel_ids(mod_bytes) else {
                continue;
            };
            let missing_ids: Vec<String> = stock_ids
                .difference(&mod_ids)
                .take(MAX_MISSING_IDS_PER_LAYOUT)
                .cloned()
                .collect();
            if !missing_ids.is_empty() {
                mod_issues.push(DeadlockLayoutIssue {
                    layout_path: key,
                    missing_ids,
                });
            }
        }
        if !mod_issues.is_empty() {
            mod_issues.sort_by(|a, b| a.layout_path.cmp(&b.layout_path));
            results.insert(mod_id.to_string(), mod_issues);
        }
    }

    results
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::deadlock::kv3::{
        encode_kv3_v5, Kv3Document, Kv3Node, Kv3Value, Source2Block, Source2Resource,
        KV3_FORMAT_GENERIC_GUID,
    };
    use crate::vpk::write_vpk_v2;

    pub(in crate::deadlock) fn sample_vxml_with_ids(ids: &[&str]) -> Vec<u8> {
        let children: Vec<Kv3Node> = ids
            .iter()
            .map(|id| {
                Kv3Node::object(vec![
                    ("eType".into(), Kv3Node::string("PANEL")),
                    ("name".into(), Kv3Node::string("Panel")),
                    (
                        "child".into(),
                        Kv3Node::object(vec![
                            ("eType".into(), Kv3Node::string("PANEL_ATTRIBUTE")),
                            ("name".into(), Kv3Node::string("id")),
                            (
                                "child".into(),
                                Kv3Node::object(vec![
                                    ("eType".into(), Kv3Node::string("PANEL_ATTRIBUTE_VALUE")),
                                    ("name".into(), Kv3Node::string(*id)),
                                ]),
                            ),
                        ]),
                    ),
                ])
            })
            .collect();
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![(
                "m_AST".into(),
                Kv3Node::object(vec![(
                    "m_pRoot".into(),
                    Kv3Node::object(vec![
                        ("eType".into(), Kv3Node::string("ROOT")),
                        (
                            "vecChildren".into(),
                            Kv3Node::plain(Kv3Value::Array(children)),
                        ),
                    ]),
                )]),
            )]),
        };
        Source2Resource {
            header_version: 12,
            resource_version: 3,
            blocks: vec![
                Source2Block {
                    kind: *b"DATA",
                    data: vec![0; 6],
                },
                Source2Block {
                    kind: *b"LaCo",
                    data: encode_kv3_v5(&doc),
                },
            ],
            streaming_tail: Vec::new(),
        }
        .serialize()
    }

    #[test]
    fn detects_missing_stock_layout_panel_ids_and_ignores_matching_or_custom_layouts() {
        let dir = crate::test_temp_dir();
        let citadel = dir.join("game").join("citadel");
        std::fs::create_dir_all(&citadel).unwrap();

        let stock_vpk = write_vpk_v2(&BTreeMap::from([(
            "panorama/layout/citadel_hud_top_bar_player.vxml_c".into(),
            sample_vxml_with_ids(&["HeroBadge", "PlayerModsContainer", "mod_christmas_broker"]),
        )]));
        std::fs::write(citadel.join("pak01_dir.vpk"), &stock_vpk).unwrap();

        let outdated_mod_path = dir.join("outdated.vpk");
        std::fs::write(
            &outdated_mod_path,
            write_vpk_v2(&BTreeMap::from([
                (
                    "panorama/layout/citadel_hud_top_bar_player.vxml_c".into(),
                    sample_vxml_with_ids(&["HeroBadge", "PlayerModsContainer"]),
                ),
                (
                    "panorama/layout/custom_only_overlay.vxml_c".into(),
                    sample_vxml_with_ids(&["CustomPanel"]),
                ),
            ])),
        )
        .unwrap();

        let compatible_mod_path = dir.join("compatible.vpk");
        std::fs::write(
            &compatible_mod_path,
            write_vpk_v2(&BTreeMap::from([(
                "panorama/layout/citadel_hud_top_bar_player.vxml_c".into(),
                sample_vxml_with_ids(&[
                    "HeroBadge",
                    "PlayerModsContainer",
                    "mod_christmas_broker",
                    "ExtraModPanel",
                ]),
            )])),
        )
        .unwrap();

        let issues = check_mods_stock_layout_compatibility(
            &dir,
            &[
                (
                    "outdated".into(),
                    outdated_mod_path,
                    vec![
                        "panorama/layout/citadel_hud_top_bar_player.vxml_c".into(),
                        "panorama/layout/custom_only_overlay.vxml_c".into(),
                    ],
                ),
                (
                    "compatible".into(),
                    compatible_mod_path,
                    vec!["panorama/layout/citadel_hud_top_bar_player.vxml_c".into()],
                ),
            ],
        );

        assert_eq!(issues.len(), 1);
        let mod_issues = issues.get("outdated").expect("outdated mod flagged");
        assert_eq!(mod_issues.len(), 1);
        assert_eq!(
            mod_issues[0].layout_path,
            "panorama/layout/citadel_hud_top_bar_player.vxml_c"
        );
        assert_eq!(mod_issues[0].missing_ids, vec!["mod_christmas_broker"]);

        let _ = std::fs::remove_dir_all(dir);
    }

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
    fn files_the_game_never_reads_are_no_conflict() {
        let paths = |last: &str| {
            let all = ["readme.txt", "README.md", "deadlockforge/mod.json", last];
            all.map(str::to_string).to_vec()
        };
        let mods = |a: &str, b: &str| {
            [
                ("m1".into(), "One".into(), 1, paths(a)),
                ("m2".into(), "Two".into(), 2, paths(b)),
            ]
        };
        assert!(compute_mod_conflicts(&mods("sounds/a.vsnd_c", "sounds/b.vsnd_c")).is_empty());
        let text = "resource/localization/citadel_heroes/citadel_heroes_english.txt";
        let conflicts = compute_mod_conflicts(&mods(text, text));
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].shared_count, 1);
        assert_eq!(conflicts[0].sample_paths, [text]);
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
