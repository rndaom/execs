//! Minimal in-place KeyValues1 scanner and surgical editor for Deadlock files
//! (`gameinfo.gi`, `video.txt`, `machine_convars.vcfg`).
//!
//! Preserves comments, whitespace, indentation, line endings, and key ordering
//! so untouched bytes remain identical.

use std::collections::{BTreeMap, BTreeSet};

use crate::profile::ProfileError;

/// Deadlock's own files stay below ten. Without a limit, a file of nothing but
/// opening braces overflows the stack when its nodes are walked or dropped.
const MAX_DEPTH: usize = 64;

/// A parsed node with byte offsets into the original source text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KvSpan {
    pub key: String,
    pub key_start: usize,
    pub value: Option<String>,
    pub value_start: usize,
    pub value_end: usize,
    pub children: Option<Vec<KvSpan>>,
}

impl KvSpan {
    pub fn is_block(&self) -> bool {
        self.children.is_some()
    }

    pub fn find(&self, key: &str) -> Vec<&KvSpan> {
        self.children
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter(|child| child.key.eq_ignore_ascii_case(key))
            .collect()
    }

    pub fn path(&self, keys: &[&str]) -> Option<&KvSpan> {
        let mut node = self;
        for key in keys {
            let next = node.find(key).into_iter().find(|child| child.is_block())?;
            node = next;
        }
        Some(node)
    }

    pub fn single_root_key(&self) -> Result<&str, ProfileError> {
        let children = self.children.as_deref().unwrap_or(&[]);
        if children.len() != 1 || !children[0].is_block() {
            return Err(ProfileError::Io(
                "KeyValues file does not have a single root block.".into(),
            ));
        }
        Ok(&children[0].key)
    }

    /// Lower-cased direct leaf keys -> all values in file order.
    pub fn values_of(&self, block_path: &[&str]) -> BTreeMap<String, Vec<String>> {
        let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let Some(block) = self.path(block_path) else {
            return out;
        };
        for child in block.children.as_deref().unwrap_or(&[]) {
            if !child.is_block() {
                if let Some(val) = &child.value {
                    out.entry(child.key.to_ascii_lowercase())
                        .or_default()
                        .push(val.clone());
                }
            }
        }
        out
    }

    /// Flatten every leaf descendant into `("A/B/key", value)` in file order.
    pub fn flatten_block(&self, prefix: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for child in self.children.as_deref().unwrap_or(&[]) {
            let path = if prefix.is_empty() {
                child.key.clone()
            } else {
                format!("{prefix}/{}", child.key)
            };
            if child.is_block() {
                out.extend(child.flatten_block(&path));
            } else if let Some(val) = &child.value {
                out.push((path, val.clone()));
            }
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextEdit {
    pub start: usize,
    pub end: usize,
    pub replacement: String,
}

pub fn newline_of(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

pub fn quote_kv(value: &str) -> Result<String, ProfileError> {
    if value.contains('"') || value.bytes().any(|b| b < 32) || value.ends_with('\\') {
        return Err(ProfileError::Io(format!(
            "Invalid KeyValues value '{value}': quotes, control characters, and trailing backslashes are not allowed."
        )));
    }
    Ok(format!("\"{value}\""))
}

/// Canonical representation for comparing KeyValues booleans and floats
/// (for example `"false"` == `"0"`, `"1.000000"` == `"1"`).
pub fn canonical_kv_value(value: &str) -> String {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    let normalized = match lower.as_str() {
        "true" => "1",
        "false" => "0",
        other => other,
    };
    if let Ok(num) = normalized.parse::<f64>() {
        if num.is_finite() {
            let clean = if num == 0.0 { 0.0 } else { num };
            if clean.fract() == 0.0 && clean.abs() <= (i64::MAX as f64) {
                return format!("{}", clean as i64);
            }
            return format!("{clean}");
        }
    }
    lower
}

enum TokenKind {
    Open,
    Close,
    Str(String),
    Cond,
}

struct Token {
    kind: TokenKind,
    start: usize,
    end: usize,
}

fn next_token(
    bytes: &[u8],
    text: &str,
    mut pos: usize,
    line: &mut usize,
) -> Result<Option<Token>, ProfileError> {
    while pos < bytes.len() {
        let b = bytes[pos];
        if b.is_ascii_whitespace() {
            if b == b'\n' {
                *line += 1;
            }
            pos += 1;
            continue;
        }
        if b == b'/' && pos + 1 < bytes.len() && bytes[pos + 1] == b'/' {
            pos += 2;
            while pos < bytes.len() && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        if b == b'{' {
            return Ok(Some(Token {
                kind: TokenKind::Open,
                start: pos,
                end: pos + 1,
            }));
        }
        if b == b'}' {
            return Ok(Some(Token {
                kind: TokenKind::Close,
                start: pos,
                end: pos + 1,
            }));
        }
        if b == b'"' {
            let start = pos;
            let start_line = *line;
            pos += 1;
            let content_start = pos;
            while pos < bytes.len() {
                let c = bytes[pos];
                if c == b'\n' || c == b'\r' {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {start_line}: unterminated quoted string."
                    )));
                }
                if c == b'\\'
                    && pos + 1 < bytes.len()
                    && bytes[pos + 1] != b'\n'
                    && bytes[pos + 1] != b'\r'
                {
                    pos += 2;
                    continue;
                }
                if c == b'"' {
                    let content_end = pos;
                    pos += 1;
                    return Ok(Some(Token {
                        kind: TokenKind::Str(text[content_start..content_end].to_string()),
                        start,
                        end: pos,
                    }));
                }
                pos += 1;
            }
            return Err(ProfileError::Io(format!(
                "KeyValues line {start_line}: unterminated quoted string."
            )));
        }
        if b == b'[' {
            let start = pos;
            let start_line = *line;
            pos += 1;
            while pos < bytes.len() {
                let c = bytes[pos];
                if c == b'\n' || c == b'\r' {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {start_line}: unterminated conditional."
                    )));
                }
                if c == b']' {
                    pos += 1;
                    return Ok(Some(Token {
                        kind: TokenKind::Cond,
                        start,
                        end: pos,
                    }));
                }
                pos += 1;
            }
            return Err(ProfileError::Io(format!(
                "KeyValues line {start_line}: unterminated conditional."
            )));
        }
        // Bare token.
        let start = pos;
        while pos < bytes.len() {
            let c = bytes[pos];
            if c.is_ascii_whitespace()
                || c == b'{'
                || c == b'}'
                || c == b'"'
                || (c == b'/' && pos + 1 < bytes.len() && bytes[pos + 1] == b'/')
            {
                break;
            }
            pos += 1;
        }
        if start == pos {
            return Err(ProfileError::Io(format!(
                "KeyValues line {line}: unexpected character."
            )));
        }
        return Ok(Some(Token {
            kind: TokenKind::Str(text[start..pos].to_string()),
            start,
            end: pos,
        }));
    }
    Ok(None)
}

/// Parse KeyValues1 text into a synthetic root `KvSpan` carrying exact byte offsets.
pub fn scan_kv(text: &str) -> Result<KvSpan, ProfileError> {
    let bytes = text.as_bytes();
    let mut pos = if text.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    let mut line = 1usize;
    let mut stack = vec![KvSpan {
        key: String::new(),
        key_start: 0,
        value: None,
        value_start: 0,
        value_end: text.len(),
        children: Some(Vec::new()),
    }];
    let mut pending: Option<(String, usize, usize)> = None;

    while let Some(tok) = next_token(bytes, text, pos, &mut line)? {
        pos = tok.end;
        match tok.kind {
            TokenKind::Cond => {}
            TokenKind::Str(s) => {
                if let Some((key, key_start, _)) = pending.take() {
                    let top = stack.last_mut().expect("root stays on stack");
                    top.children
                        .as_mut()
                        .expect("stack nodes are blocks")
                        .push(KvSpan {
                            key,
                            key_start,
                            value: Some(s),
                            value_start: tok.start,
                            value_end: tok.end,
                            children: None,
                        });
                } else {
                    pending = Some((s, tok.start, line));
                }
            }
            TokenKind::Open => {
                let Some((key, key_start, _)) = pending.take() else {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {line}: '{{' without a key."
                    )));
                };
                if stack.len() > MAX_DEPTH {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {line}: too many blocks inside each other."
                    )));
                }
                stack.push(KvSpan {
                    key,
                    key_start,
                    value: None,
                    value_start: tok.start,
                    value_end: tok.end,
                    children: Some(Vec::new()),
                });
            }
            TokenKind::Close => {
                if let Some((key, _, key_line)) = pending.take() {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {key_line}: key '{key}' has no value."
                    )));
                }
                if stack.len() == 1 {
                    return Err(ProfileError::Io(format!(
                        "KeyValues line {line}: unbalanced '}}'."
                    )));
                }
                let mut finished = stack.pop().expect("checked len > 1");
                finished.value_end = tok.end;
                let parent = stack.last_mut().expect("root stays on stack");
                parent
                    .children
                    .as_mut()
                    .expect("stack nodes are blocks")
                    .push(finished);
            }
        }
    }

    if let Some((key, _, key_line)) = pending {
        return Err(ProfileError::Io(format!(
            "KeyValues line {key_line}: key '{key}' has no value."
        )));
    }
    if stack.len() != 1 {
        return Err(ProfileError::Io(
            "KeyValues unexpected end of file: unclosed '{'.".into(),
        ));
    }

    Ok(stack.pop().expect("root"))
}

fn leading_ws(slice: &str) -> &str {
    let end = slice
        .char_indices()
        .find(|(_, ch)| *ch != ' ' && *ch != '\t')
        .map(|(idx, _)| idx)
        .unwrap_or(slice.len());
    &slice[..end]
}

pub(super) fn line_start_of(text: &str, offset: usize) -> usize {
    text[..offset].rfind('\n').map(|idx| idx + 1).unwrap_or(0)
}

pub(super) fn child_indent(text: &str, block: &KvSpan) -> String {
    let children = block.children.as_deref().unwrap_or(&[]);
    if let Some(first) = children.first() {
        let ls = line_start_of(text, first.key_start);
        if ls <= block.value_start {
            let brace_ls = line_start_of(text, block.value_start);
            return format!("{}\t", leading_ws(&text[brace_ls..block.value_start]));
        }
        return text[ls..first.key_start].to_string();
    }
    let brace_ls = line_start_of(text, block.value_start);
    format!("{}\t", leading_ws(&text[brace_ls..block.value_start]))
}

pub(super) fn closing_insert_point(text: &str, block: &KvSpan) -> usize {
    let close = block.value_end.saturating_sub(1);
    line_start_of(text, close)
}

/// Plan in-place edits that set each `(key, value)` directly inside `block_path`.
///
/// Existing leaf entries (including duplicates) have their value tokens rewritten
/// in place. When `block_form_key` is `Some("default")`, existing sub-blocks such
/// as `"rate" { "min" ... "default" ... }` update their `"default"` child instead.
/// Missing keys are appended cleanly before the closing brace.
pub fn set_block_values(
    text: &str,
    block_path: &[&str],
    values: &[(&str, &str)],
    block_form_key: Option<&str>,
    marker_block: Option<(&str, &str)>,
) -> Result<Vec<TextEdit>, ProfileError> {
    let root = scan_kv(text)?;
    let block = root.path(block_path).ok_or_else(|| {
        ProfileError::Io(format!(
            "KeyValues block '{}' was not found.",
            block_path.join("/")
        ))
    })?;
    let nl = newline_of(text);
    let indent = child_indent(text, block);
    let mut edits = Vec::new();
    let mut appended = Vec::new();
    let mut seen = BTreeSet::new();

    for &(key, value) in values {
        let lower = key.to_ascii_lowercase();
        if !seen.insert(lower) {
            return Err(ProfileError::Io(format!(
                "KeyValues edit sets '{key}' more than once."
            )));
        }
        let quoted_val = quote_kv(value)?;
        let hits = block.find(key);
        if hits.is_empty() {
            let quoted_key = quote_kv(key)?;
            appended.push(format!("{indent}{quoted_key}\t\t{quoted_val}"));
            continue;
        }
        for hit in hits {
            if hit.is_block() {
                let Some(bfk) = block_form_key else {
                    return Err(ProfileError::Io(format!(
                        "KeyValues key '{key}' is a block and cannot be set as a plain value."
                    )));
                };
                let inner = hit.find(bfk);
                if inner.is_empty() || inner.iter().any(|child| child.is_block()) {
                    return Err(ProfileError::Io(format!(
                        "KeyValues block '{key}' has no plain '{bfk}' entry to update."
                    )));
                }
                for sub in inner {
                    if sub.value.as_deref() != Some(value) {
                        edits.push(TextEdit {
                            start: sub.value_start,
                            end: sub.value_end,
                            replacement: quoted_val.clone(),
                        });
                    }
                }
            } else if hit.value.as_deref() != Some(value) {
                edits.push(TextEdit {
                    start: hit.value_start,
                    end: hit.value_end,
                    replacement: quoted_val.clone(),
                });
            }
        }
    }

    if !appended.is_empty() {
        let body = format!("{}{}", appended.join(nl), nl);
        let existing_end_offset = marker_block.and_then(|(_, end)| {
            let slice = &text[block.value_start..block.value_end];
            slice
                .find(end)
                .map(|rel| line_start_of(text, block.value_start + rel))
        });
        if let Some(at) = existing_end_offset {
            edits.push(TextEdit {
                start: at,
                end: at,
                replacement: body,
            });
        } else {
            let mut at = closing_insert_point(text, block);
            let mut lead = "";
            if at <= block.value_start {
                at = block.value_end.saturating_sub(1);
                lead = nl;
            }
            let replacement = match marker_block {
                Some((begin, end)) => format!("{lead}{indent}{begin}{nl}{body}{indent}{end}{nl}"),
                None => format!("{lead}{body}"),
            };
            edits.push(TextEdit {
                start: at,
                end: at,
                replacement,
            });
        }
    }

    Ok(edits)
}

/// Plan line deletions for every direct leaf child matching one of `keys`
/// (case-insensitive, including duplicates). Refuses if a key shares its line
/// with other tokens.
pub fn remove_block_keys(
    text: &str,
    block_path: &[&str],
    keys: &[&str],
) -> Result<Vec<TextEdit>, ProfileError> {
    let root = scan_kv(text)?;
    let block = root.path(block_path).ok_or_else(|| {
        ProfileError::Io(format!(
            "KeyValues block '{}' was not found.",
            block_path.join("/")
        ))
    })?;
    let mut edits = Vec::new();
    for key in keys {
        let hits: Vec<&KvSpan> = block
            .find(key)
            .into_iter()
            .filter(|child| !child.is_block())
            .collect();
        for hit in hits {
            let ls = line_start_of(text, hit.key_start);
            let line_end = text[hit.value_end..]
                .find('\n')
                .map(|rel| hit.value_end + rel + 1)
                .unwrap_or(text.len());
            if !text[ls..hit.key_start].trim().is_empty()
                || !text[hit.value_end..line_end]
                    .trim_matches([' ', '\t', '\r', '\n'])
                    .is_empty()
            {
                return Err(ProfileError::Io(format!(
                    "KeyValues key '{key}' shares its line with other content and cannot be removed safely."
                )));
            }
            edits.push(TextEdit {
                start: ls,
                end: line_end,
                replacement: String::new(),
            });
        }
    }
    Ok(edits)
}

pub fn apply_edits(text: &str, mut edits: Vec<TextEdit>) -> Result<String, ProfileError> {
    edits.sort_by_key(|edit| (edit.start, edit.end));
    for pair in edits.windows(2) {
        if pair[1].start < pair[0].end {
            return Err(ProfileError::Io(
                "Overlapping KeyValues edits detected.".into(),
            ));
        }
    }
    let mut out = text.to_string();
    for edit in edits.into_iter().rev() {
        out.replace_range(edit.start..edit.end, &edit.replacement);
    }
    Ok(out)
}

/// Resolve the saved key spelling in `machine_convars.vcfg` (`name$N` when
/// Valve versioned the convar, or `name` otherwise).
pub fn resolve_versioned_key(
    text: &str,
    block_path: &[&str],
    name: &str,
) -> Result<String, ProfileError> {
    let root = scan_kv(text)?;
    let Some(block) = root.path(block_path) else {
        return Ok(name.to_string());
    };
    let lower_name = name.to_ascii_lowercase();
    let matches: Vec<&str> = block
        .children
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|child| !child.is_block())
        .filter(|child| {
            let base = child
                .key
                .split_once('$')
                .map(|(b, _)| b)
                .unwrap_or(&child.key);
            base.eq_ignore_ascii_case(&lower_name)
        })
        .map(|child| child.key.as_str())
        .collect();

    if matches.len() > 1 {
        return Err(ProfileError::Io(format!(
            "Convar '{name}' appears under multiple versioned keys: {}",
            matches.join(", ")
        )));
    }
    Ok(matches
        .first()
        .map(|k| (*k).to_string())
        .unwrap_or_else(|| name.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINI_GAMEINFO: &str = concat!(
        "\"GameInfo\"\r\n",
        "{\r\n",
        "\tgame \t\t\"citadel\"\r\n",
        "\tFileSystem\r\n",
        "\t{\r\n",
        "\t\tSearchPaths\r\n",
        "\t\t{\r\n",
        "\t\t\tGame\t\t\t\tcitadel\r\n",
        "\t\t\tGame\t\t\t\tcore\r\n",
        "\t\t}\r\n",
        "\t}\r\n",
        "\tConVars\r\n",
        "\t{\r\n",
        "\t\t\"rate\"\r\n",
        "\t\t{\r\n",
        "\t\t\t\"min\"\t\t\"98304\"\r\n",
        "\t\t\t\"default\"\t\"786432\"\r\n",
        "\t\t}\r\n",
        "\t\t\"fps_max\"\t\t\"400\" // stock cap\r\n",
        "\t\t\"dup\"\t\"0\"\r\n",
        "\t\t\"dup\"\t\"0\"\r\n",
        "\t}\r\n",
        "}\r\n",
    );

    #[test]
    fn scans_and_patches_gameinfo_preserving_comments_duplicates_and_crlf() {
        let edits = set_block_values(
            MINI_GAMEINFO,
            &["GameInfo", "ConVars"],
            &[
                ("fps_max", "0"),
                ("rate", "1000000"),
                ("dup", "1"),
                ("cloth_update", "false"),
            ],
            Some("default"),
            Some(("// >>> execs-convars", "// <<< execs-convars")),
        )
        .unwrap();
        let out = apply_edits(MINI_GAMEINFO, edits).unwrap();
        assert!(out.contains("\"fps_max\"\t\t\"0\" // stock cap\r\n"));
        assert!(!out.replace("\r\n", "").contains('\n'));
        let parsed = scan_kv(&out).unwrap();
        let vals = parsed.values_of(&["GameInfo", "ConVars"]);
        assert_eq!(vals.get("fps_max").unwrap(), &vec!["0"]);
        assert_eq!(vals.get("dup").unwrap(), &vec!["1", "1"]);
        assert_eq!(vals.get("cloth_update").unwrap(), &vec!["false"]);
        let rate = parsed
            .path(&["GameInfo", "ConVars", "rate"])
            .unwrap()
            .find("default");
        assert_eq!(rate[0].value.as_deref(), Some("1000000"));
    }

    #[test]
    fn removes_last_key_while_appending_in_same_pass() {
        let video = concat!(
            "\"video.cfg\"\r\n",
            "{\r\n",
            "\t\"Version\"\t\t\"20\"\r\n",
            "\t\"setting.dead\"\t\t\"1\"\r\n",
            "\t\"setting.dead\"\t\t\"2\"\r\n",
            "}\r\n",
        );
        let mut edits = set_block_values(
            video,
            &["video.cfg"],
            &[("setting.r_post_bloom", "false")],
            None,
            None,
        )
        .unwrap();
        edits.extend(remove_block_keys(video, &["video.cfg"], &["setting.dead"]).unwrap());
        let out = apply_edits(video, edits).unwrap();
        assert!(!out.replace("\r\n", "").contains('\n'));
        let vals = scan_kv(&out).unwrap().values_of(&["video.cfg"]);
        assert!(!vals.contains_key("setting.dead"));
        assert_eq!(vals.get("version").unwrap(), &vec!["20"]);
        assert_eq!(vals.get("setting.r_post_bloom").unwrap(), &vec!["false"]);
    }

    #[test]
    fn resolves_versioned_machine_convars_and_refuses_ambiguous_versions() {
        let machine = concat!(
            "\"config\"\n{\n\t\"convars\"\n\t{\n",
            "\t\t\"fps_max\"\t\t\"400\"\n",
            "\t\t\"voice_always_sample_mic$2\"\t\t\"false\"\n",
            "\t}\n}\n",
        );
        assert_eq!(
            resolve_versioned_key(machine, &["config", "convars"], "voice_always_sample_mic")
                .unwrap(),
            "voice_always_sample_mic$2"
        );
        assert_eq!(
            resolve_versioned_key(machine, &["config", "convars"], "rate").unwrap(),
            "rate"
        );

        let ambiguous = machine.replace(
            "\t\t\"fps_max\"",
            "\t\t\"voice_always_sample_mic$1\"\t\t\"true\"\n\t\t\"fps_max\"",
        );
        assert!(resolve_versioned_key(
            &ambiguous,
            &["config", "convars"],
            "voice_always_sample_mic"
        )
        .is_err());
    }

    #[test]
    fn refuses_quotes_and_shared_line_removals() {
        assert!(quote_kv("bad\"val").is_err());
        assert!(quote_kv("bad\\").is_err());
        let shared = "\"video.cfg\"\n{\n\t\"a\"\t\"1\"\t\"b\"\t\"2\"\n}\n";
        assert!(remove_block_keys(shared, &["video.cfg"], &["a"]).is_err());
    }

    #[test]
    fn canonical_kv_value_normalizes_booleans_and_floats() {
        assert_eq!(canonical_kv_value("false"), "0");
        assert_eq!(canonical_kv_value("TRUE"), "1");
        assert_eq!(canonical_kv_value("1.000000"), "1");
        assert_eq!(canonical_kv_value("0.500000"), "0.5");
        assert_eq!(canonical_kv_value("0.25"), "0.25");
    }

    #[test]
    fn bare_token_stops_before_line_comment_and_reuses_existing_marker_block() {
        let src = "\"GameInfo\"\n{\n\t\"ConVars\"\n\t{\n\t\tfps_max 400//cap\n\t}\n}\n";
        let root = scan_kv(src).unwrap();
        let vals = root.values_of(&["GameInfo", "ConVars"]);
        assert_eq!(vals.get("fps_max"), Some(&vec!["400".into()]));

        let first_edits = set_block_values(
            src,
            &["GameInfo", "ConVars"],
            &[("cloth_update", "false")],
            Some("default"),
            Some(("// >>> execs-convars", "// <<< execs-convars")),
        )
        .unwrap();
        let after_first = apply_edits(src, first_edits).unwrap();
        let second_edits = set_block_values(
            &after_first,
            &["GameInfo", "ConVars"],
            &[("r_aspectratio", "2.15")],
            Some("default"),
            Some(("// >>> execs-convars", "// <<< execs-convars")),
        )
        .unwrap();
        let after_second = apply_edits(&after_first, second_edits).unwrap();
        assert_eq!(after_second.matches("// >>> execs-convars").count(), 1);
        assert_eq!(after_second.matches("// <<< execs-convars").count(), 1);
        let vals2 = scan_kv(&after_second)
            .unwrap()
            .values_of(&["GameInfo", "ConVars"]);
        assert_eq!(vals2.get("cloth_update"), Some(&vec!["false".into()]));
        assert_eq!(vals2.get("r_aspectratio"), Some(&vec!["2.15".into()]));
    }
}
