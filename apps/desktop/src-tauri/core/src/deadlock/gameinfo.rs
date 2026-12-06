//! Safe reading, patching, stock snapshotting, and `PGIVersion` checking for
//! Deadlock's `game/citadel/gameinfo.gi`.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::hash::{read_small_text_bounded, sha256_hex, validate_file_within, write_atomic_within};
use crate::profile::ProfileError;

pub const MAX_GAMEINFO_BYTES: usize = 2 * 1024 * 1024;
pub const PGI_MISMATCH_PREFIX: &str = "Deadlock updated gameinfo.gi (PGIVersion changed)";
pub const EXECS_PERF_MARKER: &str = "// execs:perf";
const EXECS_CONVARS_BEGIN: &str = "// >>> execs-convars";
const EXECS_CONVARS_END: &str = "// <<< execs-convars";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GameInfoMode {
    #[default]
    StockManaged,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfoCheck {
    pub mode: GameInfoMode,
    pub live_pgi_version: Option<String>,
    pub profile_pgi_version: Option<String>,
    pub pgi_mismatch: bool,
    pub addons_enabled: bool,
    pub live_is_custom: bool,
}

fn strip_line_comment(line: &str) -> &str {
    let mut in_quotes = false;
    let mut prev_slash = false;
    for (idx, ch) in line.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
            prev_slash = false;
            continue;
        }
        if !in_quotes && ch == '/' {
            if prev_slash {
                return &line[..idx - 1];
            }
            prev_slash = true;
        } else {
            prev_slash = false;
        }
    }
    line
}

fn split_kv_pair(code: &str) -> Option<(String, String)> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    let mut chars = trimmed.char_indices().peekable();
    while let Some(&(_, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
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
            parts.push(val);
        } else {
            let mut val = String::new();
            while let Some(&(_, c)) = chars.peek() {
                if c.is_whitespace() {
                    break;
                }
                val.push(c);
                chars.next();
            }
            parts.push(val);
        }
        if parts.len() == 2 {
            break;
        }
    }
    if parts.len() == 2 {
        Some((parts[0].clone(), parts[1].clone()))
    } else {
        None
    }
}

/// Extract `PGIVersion "<hash>"` outside line comments.
pub fn parse_pgi_version(text: &str) -> Option<String> {
    for line in text.lines() {
        let code = strip_line_comment(line);
        if let Some((k, v)) = split_kv_pair(code) {
            if k.eq_ignore_ascii_case("pgiversion") && !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn find_search_paths_span(text: &str) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut line_start = 0usize;
    let mut looking_for_open = false;
    let mut block_body_start = None;
    let mut depth = 0i32;

    for raw_line in text.split_inclusive('\n') {
        let line_len = raw_line.len();
        let line_no_nl = raw_line.trim_end_matches(['\r', '\n']);
        let code = strip_line_comment(line_no_nl);
        let trimmed = code.trim();

        if let Some(start) = block_body_start {
            for (rel_idx, ch) in code.char_indices() {
                match ch {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some((start, line_start + rel_idx));
                        }
                    }
                    _ => {}
                }
            }
        } else if looking_for_open {
            if let Some(open_rel) = code.find('{') {
                block_body_start = Some(line_start + open_rel + 1);
                depth = 1;
                for (rel_idx, ch) in code[open_rel + 1..].char_indices() {
                    match ch {
                        '{' => depth += 1,
                        '}' => {
                            depth -= 1;
                            if depth == 0 {
                                return Some((
                                    line_start + open_rel + 1,
                                    line_start + open_rel + 1 + rel_idx,
                                ));
                            }
                        }
                        _ => {}
                    }
                }
                looking_for_open = false;
            }
        } else if trimmed.eq_ignore_ascii_case("searchpaths")
            || trimmed.eq_ignore_ascii_case("\"searchpaths\"")
        {
            looking_for_open = true;
        } else if bytes[line_start..line_start + line_len]
            .windows(11)
            .any(|w| w.eq_ignore_ascii_case(b"searchpaths"))
            && trimmed.to_ascii_lowercase().starts_with("searchpaths")
            && code.contains('{')
        {
            if let Some(open_rel) = code.find('{') {
                block_body_start = Some(line_start + open_rel + 1);
                depth = 1;
            }
        }

        line_start += line_len;
    }

    None
}

fn normalized_search_entry(code: &str) -> Option<(String, String)> {
    let (k, v) = split_kv_pair(code)?;
    Some((
        k.to_ascii_lowercase(),
        v.trim().replace('\\', "/").to_ascii_lowercase(),
    ))
}

/// Whether `SearchPaths { ... }` mounts `citadel/addons`.
pub fn has_addons_search_path(text: &str) -> bool {
    let Some((start, end)) = find_search_paths_span(text) else {
        return false;
    };
    for line in text[start..end].lines() {
        let code = strip_line_comment(line);
        if let Some((k, v)) = normalized_search_entry(code) {
            if k == "game" && v == "citadel/addons" {
                return true;
            }
        }
    }
    false
}

/// Best-effort heuristic (optionally refined by comparing against a saved stock
/// baseline) telling whether `gameinfo.gi` carries customizations beyond
/// mounting `citadel/addons`.
pub fn is_custom_gameinfo(text: &str) -> bool {
    is_custom_gameinfo_against(text, None)
}

pub fn has_execs_perf_marker(text: &str) -> bool {
    text.trim_start_matches('\u{feff}')
        .starts_with(EXECS_PERF_MARKER)
}

/// Remove the leading `// execs:perf` banner and any fenced
/// `// >>> execs-convars ... // <<< execs-convars` block added by execs.
pub fn strip_execs_perf_markers(text: &str) -> String {
    let (bom, body) = if let Some(rest) = text.strip_prefix('\u{feff}') {
        ("\u{feff}", rest)
    } else {
        ("", text)
    };
    let mut out = String::with_capacity(text.len());
    out.push_str(bom);
    let mut lines = body.split_inclusive('\n').peekable();
    if let Some(first) = lines.peek() {
        if first.starts_with(EXECS_PERF_MARKER) {
            lines.next();
        }
    }
    let mut in_fenced_convars = false;
    for raw_line in lines {
        let trimmed = raw_line.trim();
        if !in_fenced_convars && trimmed == EXECS_CONVARS_BEGIN {
            in_fenced_convars = true;
            continue;
        }
        if in_fenced_convars {
            if trimmed == EXECS_CONVARS_END {
                in_fenced_convars = false;
            }
            continue;
        }
        out.push_str(raw_line);
    }
    out
}

pub fn is_custom_gameinfo_against(text: &str, stock_baseline: Option<&str>) -> bool {
    let cleaned = if has_execs_perf_marker(text) {
        std::borrow::Cow::Owned(strip_execs_perf_markers(text))
    } else {
        std::borrow::Cow::Borrowed(text)
    };
    let text = cleaned.as_ref();
    if let Some(stock) = stock_baseline {
        if let (Ok(norm_live), Ok(norm_stock)) = (
            patch_addons_search_path(text, false),
            patch_addons_search_path(stock, false),
        ) {
            return canonical_whitespace(&norm_live) != canonical_whitespace(&norm_stock);
        }
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("deadlockconfig")
        || lower.contains("complock")
        || lower.contains("deadlock mod manager")
    {
        return true;
    }
    if let Some((start, end)) = find_search_paths_span(text) {
        for line in text[start..end].lines() {
            let code = strip_line_comment(line);
            if let Some((k, v)) = normalized_search_entry(code) {
                let allowed = matches!(
                    (k.as_str(), v.as_str()),
                    ("game_uilanguage", "citadel_*language*")
                        | ("game_lowviolence", "citadel_lv")
                        | ("mod", "citadel")
                        | ("write", "citadel")
                        | ("game", "citadel/addons")
                        | ("game", "citadel")
                        | ("game", "core")
                );
                if !allowed {
                    return true;
                }
            }
        }
    }
    false
}

fn canonical_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Enable or disable `citadel/addons` inside `FileSystem { SearchPaths { ... } }`,
/// preserving the rest of `gameinfo.gi` byte-for-byte.
pub fn patch_addons_search_path(text: &str, enable: bool) -> Result<String, ProfileError> {
    let Some((start, end)) = find_search_paths_span(text) else {
        return Err(ProfileError::Io(
            "Deadlock's gameinfo.gi has no SearchPaths block.".into(),
        ));
    };

    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let block = &text[start..end];
    let mut lines: Vec<String> = Vec::new();
    let mut has_mod_citadel = false;
    let mut has_write_citadel = false;
    let mut has_addons = false;
    let mut game_citadel_idx: Option<usize> = None;

    for raw_line in block.split_inclusive('\n') {
        let stripped = raw_line.trim_end_matches(['\r', '\n']);
        let code = strip_line_comment(stripped);
        let entry = normalized_search_entry(code);

        if enable {
            if let Some((ref k, ref v)) = entry {
                match (k.as_str(), v.as_str()) {
                    ("mod", "citadel") => has_mod_citadel = true,
                    ("write", "citadel") => has_write_citadel = true,
                    ("game", "citadel/addons") => has_addons = true,
                    ("game", "citadel") if game_citadel_idx.is_none() => {
                        game_citadel_idx = Some(lines.len());
                    }
                    _ => {}
                }
            }
            lines.push(raw_line.to_string());
        } else {
            let remove = matches!(
                entry.as_ref().map(|(k, v)| (k.as_str(), v.as_str())),
                Some(("mod", "citadel") | ("write", "citadel") | ("game", "citadel/addons"))
            );
            if !remove {
                lines.push(raw_line.to_string());
            }
        }
    }

    if enable && !has_addons {
        let idx = game_citadel_idx.ok_or_else(|| {
            ProfileError::Io(
                "Deadlock's gameinfo.gi SearchPaths block has no Game citadel entry.".into(),
            )
        })?;
        let indent: String = lines[idx]
            .chars()
            .take_while(|ch| ch.is_whitespace() && *ch != '\r' && *ch != '\n')
            .collect();
        let mut insert = Vec::new();
        if !has_mod_citadel {
            insert.push(format!("{indent}Mod\t\t\t\tcitadel{nl}"));
        }
        if !has_write_citadel {
            insert.push(format!("{indent}Write\t\t\t\tcitadel{nl}"));
        }
        insert.push(format!("{indent}Game\t\t\t\tcitadel/addons{nl}"));
        for (offset, item) in insert.into_iter().enumerate() {
            lines.insert(idx + offset, item);
        }
    } else if !enable
        && !block.split_inclusive('\n').any(|l| {
            let code = strip_line_comment(l.trim_end_matches(['\r', '\n']));
            matches!(
                normalized_search_entry(code)
                    .as_ref()
                    .map(|(k, v)| (k.as_str(), v.as_str())),
                Some(("game", "citadel"))
            )
        })
    {
        return Err(ProfileError::Io(
            "Deadlock's gameinfo.gi SearchPaths block has no Game citadel entry.".into(),
        ));
    }

    let mut out = String::with_capacity(text.len() + 64);
    out.push_str(&text[..start]);
    for line in lines {
        out.push_str(&line);
    }
    out.push_str(&text[end..]);
    Ok(out)
}

/// Patch verified keys inside `GameInfo { ConVars { ... } }` while leaving
/// every matchmaking-checked section and `SearchPaths` untouched.
pub fn patch_gameinfo_convars(
    base: &str,
    convars: &[(String, String)],
) -> Result<String, ProfileError> {
    if convars.is_empty() {
        return Ok(base.to_string());
    }
    for (k, v) in convars {
        super::perf::validate_gameinfo_convar_entry(k, v)?;
    }

    let (bom, body) = if let Some(rest) = base.strip_prefix('\u{feff}') {
        ("\u{feff}", rest)
    } else {
        ("", base)
    };
    let nl = super::kv::newline_of(body);
    let already_marked = body.starts_with(EXECS_PERF_MARKER);

    let before_root = super::kv::scan_kv(body)?;
    let before_pgi_sections: Vec<Vec<(String, String)>> = super::perf::PGI_CHECKED_SECTIONS
        .iter()
        .map(|sec| {
            before_root
                .path(&["GameInfo", sec])
                .map(|node| node.flatten_block(""))
                .unwrap_or_default()
        })
        .collect();

    let pairs: Vec<(&str, &str)> = convars
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let edits = super::kv::set_block_values(
        body,
        &["GameInfo", "ConVars"],
        &pairs,
        Some("default"),
        Some((EXECS_CONVARS_BEGIN, EXECS_CONVARS_END)),
    )?;
    let patched_body = super::kv::apply_edits(body, edits)?;
    let out = if already_marked {
        format!("{bom}{patched_body}")
    } else {
        format!("{bom}{EXECS_PERF_MARKER} (managed by execs){nl}{patched_body}")
    };

    let after_root = super::kv::scan_kv(&out)?;
    for (idx, sec) in super::perf::PGI_CHECKED_SECTIONS.iter().enumerate() {
        let after_sec = after_root
            .path(&["GameInfo", sec])
            .map(|node| node.flatten_block(""))
            .unwrap_or_default();
        if after_sec != before_pgi_sections[idx] {
            return Err(ProfileError::Io(format!(
                "Refusing gameinfo.gi patch: matchmaking-checked section '{sec}' changed."
            )));
        }
    }

    Ok(out)
}

/// Snapshot a clean stock copy (addons SearchPath stripped) under
/// `<stock_dir>/<pgi>.gi` when `text` appears stock.
pub fn snapshot_stock_gameinfo(
    stock_dir: &Path,
    text: &str,
) -> Result<Option<String>, ProfileError> {
    let Some(pgi) = parse_pgi_version(text) else {
        return Ok(None);
    };
    if has_execs_perf_marker(text) || is_custom_gameinfo(text) {
        return Ok(None);
    }
    if !pgi
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Ok(None);
    }
    let clean = patch_addons_search_path(text, false)?;
    let dest = stock_dir.join(format!("{pgi}.gi"));
    if !dest.exists() {
        write_atomic_within(stock_dir, &dest, clean.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    Ok(Some(pgi))
}

pub fn load_stock_snapshot(stock_dir: &Path, pgi: &str) -> Option<String> {
    if !pgi
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let path = stock_dir.join(format!("{pgi}.gi"));
    validate_file_within(stock_dir, &path).ok()?;
    read_small_text_bounded(&path, MAX_GAMEINFO_BYTES).ok()
}

pub fn verify_custom_gameinfo_pgi(live_text: &str, profile_text: &str) -> Result<(), ProfileError> {
    if let (Some(live_pgi), Some(profile_pgi)) = (
        parse_pgi_version(live_text),
        parse_pgi_version(profile_text),
    ) {
        if live_pgi != profile_pgi {
            return Err(ProfileError::Io(format!(
                "{PGI_MISMATCH_PREFIX}: installed is {live_pgi}, profile expects {profile_pgi}. Update gameinfo.gi to match the new Deadlock patch or switch this profile back to stock SearchPaths."
            )));
        }
    }
    Ok(())
}

pub fn text_digest(text: &str) -> String {
    sha256_hex(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn sample_stock_gi(nl: &str, pgi: &str) -> String {
        [
            "\"GameInfo\"",
            "{",
            "\tgame\t\t\"citadel\"",
            &format!("\tPGIVersion \"{pgi}\""),
            "\tFileSystem",
            "\t{",
            "\t\tSearchPaths",
            "\t\t{",
            "\t\t\tGame_UILanguage\t\tcitadel_*LANGUAGE*",
            "\t\t\tGame_LowViolence\tcitadel_lv",
            "",
            "\t\t\tGame\t\t\t\tcitadel",
            "\t\t\tGame\t\t\t\tcore",
            "\t\t}",
            "\t}",
            "\tConVars",
            "\t{",
            "\t\t\"fps_max\" \"400\"",
            "\t}",
            "}",
            "",
        ]
        .join(nl)
    }

    #[test]
    fn parses_pgi_version_and_ignores_comments() {
        let text = "// PGIVersion \"OLD\"\n\"GameInfo\" {\n\tPGIVersion \"48C04ECA\"\n}";
        assert_eq!(parse_pgi_version(text).as_deref(), Some("48C04ECA"));
    }

    #[test]
    fn patches_addons_round_trip_preserving_line_endings() {
        for nl in ["\n", "\r\n"] {
            let stock = sample_stock_gi(nl, "48C04ECA");
            assert!(!has_addons_search_path(&stock));
            assert!(!is_custom_gameinfo(&stock));

            let enabled = patch_addons_search_path(&stock, true).unwrap();
            assert!(has_addons_search_path(&enabled));
            assert!(enabled.contains(nl));
            assert!(enabled.contains(&format!("\t\t\tGame\t\t\t\tcitadel/addons{nl}")));

            let disabled = patch_addons_search_path(&enabled, false).unwrap();
            assert_eq!(disabled, stock);
        }
    }

    #[test]
    fn detects_custom_complock_gameinfo_and_refuses_pgi_mismatch() {
        let custom = format!(
            "// deadlockconfig.com - by jcStani and HoppCX\n{}",
            sample_stock_gi("\n", "OLDHASH")
        );
        let custom_enabled = patch_addons_search_path(&custom, true).unwrap();
        assert!(is_custom_gameinfo(&custom_enabled));

        let live_patched = sample_stock_gi("\n", "NEWHASH");
        let err = verify_custom_gameinfo_pgi(&live_patched, &custom_enabled).unwrap_err();
        assert!(err.message().contains(PGI_MISMATCH_PREFIX));

        let live_same = sample_stock_gi("\n", "OLDHASH");
        verify_custom_gameinfo_pgi(&live_same, &custom_enabled).unwrap();
    }

    #[test]
    fn patches_convars_alongside_addons_without_touching_pgi_sections() {
        let stock = sample_stock_gi("\r\n", "HASH2").replace(
            "\tConVars",
            "\tSceneSystem\r\n\t{\r\n\t\tCSMCascadeResolution\t2048\r\n\t}\r\n\tConVars",
        );
        let with_addons = patch_addons_search_path(&stock, true).unwrap();
        let patched = patch_gameinfo_convars(
            &with_addons,
            &[
                ("cloth_update".into(), "false".into()),
                ("r_aspectratio".into(), "2.15".into()),
            ],
        )
        .unwrap();

        assert!(has_execs_perf_marker(&patched));
        assert!(has_addons_search_path(&patched));
        assert!(!is_custom_gameinfo(&patched));
        assert!(patched.contains("CSMCascadeResolution\t2048"));
        let vals = super::super::kv::scan_kv(&patched)
            .unwrap()
            .values_of(&["GameInfo", "ConVars"]);
        assert_eq!(vals.get("cloth_update"), Some(&vec!["false".into()]));
        assert_eq!(vals.get("r_aspectratio"), Some(&vec!["2.15".into()]));

        // Blocked convar is refused.
        assert!(patch_gameinfo_convars(&with_addons, &[("r_shadows".into(), "0".into())]).is_err());
    }

    #[test]
    fn snapshots_and_reloads_stock_baseline() {
        let dir = crate::test_temp_dir();
        let enabled = patch_addons_search_path(&sample_stock_gi("\n", "HASH1"), true).unwrap();
        let saved_pgi = snapshot_stock_gameinfo(&dir, &enabled).unwrap();
        assert_eq!(saved_pgi.as_deref(), Some("HASH1"));
        let loaded = load_stock_snapshot(&dir, "HASH1").unwrap();
        assert!(!has_addons_search_path(&loaded));
        assert!(!is_custom_gameinfo_against(&enabled, Some(&loaded)));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn custom_gameinfo_stays_custom_after_execs_perf_patch_and_strips_cleanly() {
        let stock = sample_stock_gi("\n", "HASH3");
        let custom = stock.replace(
            "\t\tGame\t\t\t\tcitadel",
            "\t\tGame\t\t\t\tcitadel/custom_pack\n\t\tGame\t\t\t\tcitadel",
        );
        let patched_stock =
            patch_gameinfo_convars(&stock, &[("cloth_update".into(), "false".into())]).unwrap();
        let patched_custom =
            patch_gameinfo_convars(&custom, &[("cloth_update".into(), "false".into())]).unwrap();

        assert!(!is_custom_gameinfo_against(&patched_stock, Some(&stock)));
        assert!(is_custom_gameinfo_against(&patched_custom, Some(&stock)));
        assert!(is_custom_gameinfo(&patched_custom));
        assert_eq!(strip_execs_perf_markers(&patched_stock), stock);
    }
}
