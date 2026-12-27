//! Deadlock crosshair / reticle builder: profile configuration, validation,
//! safe in-place KV3 text patching for `remote/cfg/citadel_hero_settings.lst`,
//! `machine_convars.vcfg` hitmarker duration derivation, and pristine `.orig`
//! baseline backups for clean revert to Stock.
//!
//! Deadlock ignores `citadel_crosshair_*` ConVars set in `autoexec.cfg` or
//! `gameinfo.gi` because it loads the player's reticle from Steam Cloud's
//! `userdata/<account>/1422450/remote/cfg/citadel_hero_settings.lst` (KV3 text
//! under `base = { ... }`) and pushes those values over the ConVars at runtime.
//! Hitmarker duration (`citadel_crosshair_hit_marker_duration`) lives in
//! `machine_convars.vcfg`.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::hash::{
    create_dir_all_within, metadata_is_link, read_small_text_bounded, sha256_hex,
    validate_file_within, write_atomic_within,
};
use crate::launch::{pick_steam_account_for_app_from, DEADLOCK_APP};
use crate::profile::ProfileError;

use super::deadlock_data_dir;
use super::originals::{backup_file_name, ChangedFile, SavedOriginal, SavedOriginals};
use super::perf::resolve_deadlock_user_cfg_file;

pub const HERO_SETTINGS_FILE_NAME: &str = "citadel_hero_settings.lst";
const CROSSHAIR_BASELINE_STATE_FILE: &str = "crosshair-state.json";
const MAX_HERO_SETTINGS_BYTES: usize = 1024 * 1024;

pub const MIN_PIP_WIDTH: i32 = 0;
pub const MAX_PIP_WIDTH: i32 = 20;
pub const MIN_PIP_HEIGHT: i32 = 0;
pub const MAX_PIP_HEIGHT: i32 = 40;
pub const MIN_PIP_GAP: i32 = -10;
pub const MAX_PIP_GAP: i32 = 25;
pub const MAX_OUTLINE_BORDER: u8 = 10;
pub const MAX_OUTLINE_GAP: u8 = 10;
pub const MAX_DOT_SIZE: u8 = 20;
pub const MAX_OPACITY_PCT: u8 = 100;
pub const MAX_HITMARKER_MS: u16 = 500;
pub const DEFAULT_HITMARKER_MS: u16 = 100;

const CANONICAL_KV3_HEADER: &str = "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->";

fn default_pip_width() -> i32 {
    2
}

fn default_pip_height() -> i32 {
    16
}

fn default_pip_gap() -> i32 {
    4
}

fn default_pip_opacity_pct() -> u8 {
    50
}

fn default_pip_outline_border() -> u8 {
    1
}

fn default_outline_opacity_pct() -> u8 {
    70
}

fn default_dot_size() -> u8 {
    4
}

fn default_dot_opacity_pct() -> u8 {
    70
}

fn default_dot_outline_border() -> u8 {
    2
}

fn default_fill_color() -> String {
    "#FFFFFF".to_string()
}

fn default_outline_color() -> String {
    "#000000".to_string()
}

fn default_hit_marker_duration_ms() -> u16 {
    DEFAULT_HITMARKER_MS
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockCrosshairConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub themed: bool,
    #[serde(default)]
    pub pip_gap_static: bool,
    #[serde(default)]
    pub pip_gap_collapse: bool,
    #[serde(default = "default_pip_width")]
    pub pip_width: i32,
    #[serde(default = "default_pip_height")]
    pub pip_height: i32,
    #[serde(default = "default_pip_gap")]
    pub pip_gap: i32,
    #[serde(default = "default_pip_opacity_pct")]
    pub pip_opacity_pct: u8,
    #[serde(default = "default_pip_outline_border")]
    pub pip_outline_border: u8,
    #[serde(default)]
    pub pip_outline_gap: u8,
    #[serde(default = "default_outline_opacity_pct")]
    pub pip_outline_opacity_pct: u8,
    #[serde(default = "default_dot_size")]
    pub dot_size: u8,
    #[serde(default = "default_dot_opacity_pct")]
    pub dot_opacity_pct: u8,
    #[serde(default = "default_dot_outline_border")]
    pub dot_outline_border: u8,
    #[serde(default)]
    pub dot_outline_gap: u8,
    #[serde(default = "default_outline_opacity_pct")]
    pub dot_outline_opacity_pct: u8,
    #[serde(default = "default_fill_color")]
    pub color: String,
    #[serde(default = "default_outline_color")]
    pub outline_color: String,
    #[serde(default = "default_hit_marker_duration_ms")]
    pub hit_marker_duration_ms: u16,
}

impl Default for DeadlockCrosshairConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            themed: false,
            pip_gap_static: false,
            pip_gap_collapse: false,
            pip_width: default_pip_width(),
            pip_height: default_pip_height(),
            pip_gap: default_pip_gap(),
            pip_opacity_pct: default_pip_opacity_pct(),
            pip_outline_border: default_pip_outline_border(),
            pip_outline_gap: 0,
            pip_outline_opacity_pct: default_outline_opacity_pct(),
            dot_size: default_dot_size(),
            dot_opacity_pct: default_dot_opacity_pct(),
            dot_outline_border: default_dot_outline_border(),
            dot_outline_gap: 0,
            dot_outline_opacity_pct: default_outline_opacity_pct(),
            color: default_fill_color(),
            outline_color: default_outline_color(),
            hit_marker_duration_ms: default_hit_marker_duration_ms(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockCrosshairStatus {
    pub hero_settings_found: bool,
    pub machine_convars_found: bool,
    pub has_baseline_backup: bool,
}

fn validate_hex_color(label: &str, raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    let hex = trimmed
        .strip_prefix('#')
        .ok_or_else(|| ProfileError::Io(format!("{label} must be a #RRGGBB hex color.")))?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ProfileError::Io(format!(
            "{label} must be a 6-digit #RRGGBB hex color."
        )));
    }
    Ok(format!("#{}", hex.to_ascii_uppercase()))
}

fn hex_to_rgb(hex: &str) -> (u8, u8, u8) {
    let raw = hex.trim_start_matches('#');
    let r = u8::from_str_radix(&raw[0..2], 16).unwrap_or(255);
    let g = u8::from_str_radix(&raw[2..4], 16).unwrap_or(255);
    let b = u8::from_str_radix(&raw[4..6], 16).unwrap_or(255);
    (r, g, b)
}

fn format_pct_ratio(pct: u8) -> String {
    if pct == 0 {
        return "0".to_string();
    }
    if pct >= 100 {
        return "1".to_string();
    }
    if pct.is_multiple_of(10) {
        format!("0.{}", pct / 10)
    } else {
        format!("0.{pct:02}")
    }
}

fn format_ms_seconds(ms: u16) -> String {
    if ms == 0 {
        return "0".to_string();
    }
    let whole = ms / 1000;
    let frac = ms % 1000;
    if frac == 0 {
        return whole.to_string();
    }
    let frac_str = format!("{frac:03}");
    let trimmed = frac_str.trim_end_matches('0');
    format!("{whole}.{trimmed}")
}

pub fn validate_and_normalize_crosshair_config(
    config: &DeadlockCrosshairConfig,
) -> Result<DeadlockCrosshairConfig, ProfileError> {
    if !(MIN_PIP_WIDTH..=MAX_PIP_WIDTH).contains(&config.pip_width) {
        return Err(ProfileError::Io(format!(
            "Crosshair line width must be between {MIN_PIP_WIDTH} and {MAX_PIP_WIDTH}."
        )));
    }
    if !(MIN_PIP_HEIGHT..=MAX_PIP_HEIGHT).contains(&config.pip_height) {
        return Err(ProfileError::Io(format!(
            "Crosshair line height must be between {MIN_PIP_HEIGHT} and {MAX_PIP_HEIGHT}."
        )));
    }
    if !(MIN_PIP_GAP..=MAX_PIP_GAP).contains(&config.pip_gap) {
        return Err(ProfileError::Io(format!(
            "Crosshair line gap must be between {MIN_PIP_GAP} and {MAX_PIP_GAP}."
        )));
    }
    if config.pip_opacity_pct > MAX_OPACITY_PCT
        || config.pip_outline_opacity_pct > MAX_OPACITY_PCT
        || config.dot_opacity_pct > MAX_OPACITY_PCT
        || config.dot_outline_opacity_pct > MAX_OPACITY_PCT
    {
        return Err(ProfileError::Io(
            "Crosshair opacity values must be between 0% and 100%.".into(),
        ));
    }
    if config.pip_outline_border > MAX_OUTLINE_BORDER
        || config.dot_outline_border > MAX_OUTLINE_BORDER
    {
        return Err(ProfileError::Io(format!(
            "Crosshair border thickness must be between 0 and {MAX_OUTLINE_BORDER}."
        )));
    }
    if config.pip_outline_gap > MAX_OUTLINE_GAP || config.dot_outline_gap > MAX_OUTLINE_GAP {
        return Err(ProfileError::Io(format!(
            "Crosshair border gap must be between 0 and {MAX_OUTLINE_GAP}."
        )));
    }
    if config.dot_size > MAX_DOT_SIZE {
        return Err(ProfileError::Io(format!(
            "Crosshair dot size must be between 0 and {MAX_DOT_SIZE}."
        )));
    }
    if config.hit_marker_duration_ms > MAX_HITMARKER_MS {
        return Err(ProfileError::Io(format!(
            "Hitmarker duration must be between 0 and {MAX_HITMARKER_MS} ms."
        )));
    }

    Ok(DeadlockCrosshairConfig {
        enabled: config.enabled,
        themed: config.themed,
        pip_gap_static: config.pip_gap_static,
        pip_gap_collapse: config.pip_gap_collapse,
        pip_width: config.pip_width,
        pip_height: config.pip_height,
        pip_gap: config.pip_gap,
        pip_opacity_pct: config.pip_opacity_pct,
        pip_outline_border: config.pip_outline_border,
        pip_outline_gap: config.pip_outline_gap,
        pip_outline_opacity_pct: config.pip_outline_opacity_pct,
        dot_size: config.dot_size,
        dot_opacity_pct: config.dot_opacity_pct,
        dot_outline_border: config.dot_outline_border,
        dot_outline_gap: config.dot_outline_gap,
        dot_outline_opacity_pct: config.dot_outline_opacity_pct,
        color: validate_hex_color("Crosshair fill color", &config.color)?,
        outline_color: validate_hex_color("Crosshair border color", &config.outline_color)?,
        hit_marker_duration_ms: config.hit_marker_duration_ms,
    })
}

/// Ordered list of the 21 `crosshair_*` keys under `base = { ... }` in
/// Deadlock's `citadel_hero_settings.lst`.
pub const CROSSHAIR_HERO_SETTINGS_KEYS: &[&str] = &[
    "crosshair_themed",
    "crosshair_pip_gap_static",
    "crosshair_pip_gap_collapse",
    "crosshair_pip_width",
    "crosshair_pip_height",
    "crosshair_pip_gap",
    "crosshair_pip_opacity",
    "crosshair_pip_outline_border",
    "crosshair_pip_outline_gap",
    "crosshair_pip_outline_opacity",
    "crosshair_dot_size",
    "crosshair_dot_opacity",
    "crosshair_dot_outline_border",
    "crosshair_dot_outline_gap",
    "crosshair_dot_outline_opacity",
    "crosshair_color_r",
    "crosshair_color_g",
    "crosshair_color_b",
    "crosshair_outline_color_r",
    "crosshair_outline_color_g",
    "crosshair_outline_color_b",
];

/// Derive the 21 `crosshair_*` key/value pairs for `citadel_hero_settings.lst`
/// when custom crosshair management is enabled.
pub fn resolve_crosshair_hero_settings_entries(
    config: &DeadlockCrosshairConfig,
) -> Vec<(&'static str, String)> {
    if !config.enabled {
        return Vec::new();
    }
    let (r, g, b) = hex_to_rgb(&config.color);
    let (or, og, ob) = hex_to_rgb(&config.outline_color);
    vec![
        ("crosshair_themed", config.themed.to_string()),
        (
            "crosshair_pip_gap_static",
            config.pip_gap_static.to_string(),
        ),
        (
            "crosshair_pip_gap_collapse",
            config.pip_gap_collapse.to_string(),
        ),
        ("crosshair_pip_width", config.pip_width.to_string()),
        ("crosshair_pip_height", config.pip_height.to_string()),
        ("crosshair_pip_gap", config.pip_gap.to_string()),
        (
            "crosshair_pip_opacity",
            format_pct_ratio(config.pip_opacity_pct),
        ),
        (
            "crosshair_pip_outline_border",
            config.pip_outline_border.to_string(),
        ),
        (
            "crosshair_pip_outline_gap",
            config.pip_outline_gap.to_string(),
        ),
        (
            "crosshair_pip_outline_opacity",
            format_pct_ratio(config.pip_outline_opacity_pct),
        ),
        ("crosshair_dot_size", config.dot_size.to_string()),
        (
            "crosshair_dot_opacity",
            format_pct_ratio(config.dot_opacity_pct),
        ),
        (
            "crosshair_dot_outline_border",
            config.dot_outline_border.to_string(),
        ),
        (
            "crosshair_dot_outline_gap",
            config.dot_outline_gap.to_string(),
        ),
        (
            "crosshair_dot_outline_opacity",
            format_pct_ratio(config.dot_outline_opacity_pct),
        ),
        ("crosshair_color_r", r.to_string()),
        ("crosshair_color_g", g.to_string()),
        ("crosshair_color_b", b.to_string()),
        ("crosshair_outline_color_r", or.to_string()),
        ("crosshair_outline_color_g", og.to_string()),
        ("crosshair_outline_color_b", ob.to_string()),
    ]
}

/// Derive archive convars (`machine_convars.vcfg`) owned by the Crosshair
/// builder. Only emits `citadel_crosshair_hit_marker_duration` when enabled and
/// changed from Valve's 100 ms (`0.1`) default so Stock leaves the file intact.
pub fn resolve_crosshair_archive_convars(
    config: &DeadlockCrosshairConfig,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if !config.enabled || config.hit_marker_duration_ms == DEFAULT_HITMARKER_MS {
        return out;
    }
    out.insert(
        "citadel_crosshair_hit_marker_duration".to_string(),
        format_ms_seconds(config.hit_marker_duration_ms),
    );
    out
}

// ---------------------------------------------------------------------------
// Minimal in-place KV3 text scanner & patcher for `citadel_hero_settings.lst`
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Kv3EntrySpan {
    key: String,
    value: String,
    value_start: usize,
    value_end: usize,
    line_start: usize,
    line_end: usize,
}

#[derive(Debug, Clone)]
struct Kv3BaseBlock {
    open_brace: usize,
    close_brace: usize,
    entries: Vec<Kv3EntrySpan>,
}

fn detect_eol(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn skip_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    let n = bytes.len();
    while i < n {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // HTML-style KV3 header comment: <!-- ... -->
        if b == b'<' && i + 3 < n && &bytes[i..i + 4] == b"<!--" {
            i += 4;
            while i + 2 < n && &bytes[i..i + 3] != b"-->" {
                i += 1;
            }
            if i + 2 < n {
                i += 3;
            } else {
                i = n;
            }
            continue;
        }
        // Line comment //
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            i += 2;
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Block comment /* ... */
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < n {
                i += 2;
            } else {
                i = n;
            }
            continue;
        }
        break;
    }
    i
}

fn read_kv3_string(text: &str, start: usize) -> Result<(String, usize), ProfileError> {
    let bytes = text.as_bytes();
    if bytes.get(start) != Some(&b'"') {
        return Err(ProfileError::Io(
            "Expected quoted string in citadel_hero_settings.lst.".into(),
        ));
    }
    let mut i = start + 1;
    let mut out = String::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            out.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            return Ok((out, i + 1));
        }
        let ch = text[i..]
            .chars()
            .next()
            .ok_or_else(|| ProfileError::Io("Unexpected EOF inside KV3 string.".into()))?;
        out.push(ch);
        i += ch.len_utf8();
    }
    Err(ProfileError::Io(
        "Unterminated string in citadel_hero_settings.lst.".into(),
    ))
}

fn read_kv3_key(text: &str, start: usize) -> Result<(String, usize), ProfileError> {
    let bytes = text.as_bytes();
    if bytes.get(start) == Some(&b'"') {
        return read_kv3_string(text, start);
    }
    let mut i = start;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.' {
            i += 1;
        } else {
            break;
        }
    }
    if i == start {
        return Err(ProfileError::Io(
            "Unexpected token while parsing citadel_hero_settings.lst.".into(),
        ));
    }
    Ok((text[start..i].to_string(), i))
}

fn skip_balanced_block(
    text: &str,
    start: usize,
    open: u8,
    close: u8,
) -> Result<usize, ProfileError> {
    let bytes = text.as_bytes();
    if bytes.get(start) != Some(&open) {
        return Err(ProfileError::Io(
            "Expected block delimiter in citadel_hero_settings.lst.".into(),
        ));
    }
    let mut depth = 0usize;
    let mut i = start;
    while i < bytes.len() {
        i = skip_ws_and_comments(bytes, i);
        if i >= bytes.len() {
            break;
        }
        let b = bytes[i];
        if b == b'"' {
            let (_, next) = read_kv3_string(text, i)?;
            i = next;
            continue;
        }
        if b == open {
            depth += 1;
            i += 1;
            continue;
        }
        if b == close {
            depth = depth.saturating_sub(1);
            i += 1;
            if depth == 0 {
                return Ok(i);
            }
            continue;
        }
        i += 1;
    }
    Err(ProfileError::Io(
        "Unclosed block in citadel_hero_settings.lst.".into(),
    ))
}

fn skip_kv3_value(text: &str, start: usize) -> Result<usize, ProfileError> {
    let bytes = text.as_bytes();
    let i = skip_ws_and_comments(bytes, start);
    let Some(&b) = bytes.get(i) else {
        return Err(ProfileError::Io(
            "Unexpected EOF reading value in citadel_hero_settings.lst.".into(),
        ));
    };
    match b {
        b'"' => Ok(read_kv3_string(text, i)?.1),
        b'{' => skip_balanced_block(text, i, b'{', b'}'),
        b'[' => skip_balanced_block(text, i, b'[', b']'),
        _ => {
            let mut end = i;
            while end < bytes.len()
                && !bytes[end].is_ascii_whitespace()
                && bytes[end] != b'}'
                && bytes[end] != b','
                && bytes[end] != b';'
            {
                end += 1;
            }
            Ok(end)
        }
    }
}

fn expand_line_bounds(text: &str, entry_start: usize, entry_end: usize) -> (usize, usize) {
    let bytes = text.as_bytes();
    let mut ls = entry_start;
    while ls > 0 && bytes[ls - 1] != b'\n' {
        ls -= 1;
    }
    let mut le = entry_end;
    while le < bytes.len() && (bytes[le] == b' ' || bytes[le] == b'\t' || bytes[le] == b'\r') {
        le += 1;
    }
    if le < bytes.len() && bytes[le] == b'\n' {
        le += 1;
    }
    (ls, le)
}

fn scan_hero_settings_base(text: &str) -> Result<Kv3BaseBlock, ProfileError> {
    let bytes = text.as_bytes();
    let root_open = skip_ws_and_comments(bytes, 0);
    if bytes.get(root_open) != Some(&b'{') {
        return Err(ProfileError::Io(
            "citadel_hero_settings.lst does not start with a KV3 root object.".into(),
        ));
    }
    let root_end = skip_balanced_block(text, root_open, b'{', b'}')?;
    let root_close = root_end - 1;

    let mut i = root_open + 1;
    while i < root_close {
        i = skip_ws_and_comments(bytes, i);
        if i >= root_close {
            break;
        }
        let (key, after_key) = read_kv3_key(text, i)?;
        let eq_pos = skip_ws_and_comments(bytes, after_key);
        if bytes.get(eq_pos) != Some(&b'=') {
            return Err(ProfileError::Io(format!(
                "Expected '=' after '{key}' in citadel_hero_settings.lst."
            )));
        }
        let val_start = skip_ws_and_comments(bytes, eq_pos + 1);
        if key == "base" {
            if bytes.get(val_start) != Some(&b'{') {
                return Err(ProfileError::Io(
                    "Expected object for 'base' in citadel_hero_settings.lst.".into(),
                ));
            }
            let base_end = skip_balanced_block(text, val_start, b'{', b'}')?;
            let base_close = base_end - 1;
            let mut entries = Vec::new();
            let mut j = val_start + 1;
            while j < base_close {
                j = skip_ws_and_comments(bytes, j);
                if j >= base_close {
                    break;
                }
                let entry_start = j;
                let (ekey, after_ekey) = read_kv3_key(text, j)?;
                let e_eq = skip_ws_and_comments(bytes, after_ekey);
                if bytes.get(e_eq) != Some(&b'=') {
                    return Err(ProfileError::Io(format!(
                        "Expected '=' after '{ekey}' in citadel_hero_settings.lst."
                    )));
                }
                let ev_start = skip_ws_and_comments(bytes, e_eq + 1);
                if bytes.get(ev_start) == Some(&b'"') {
                    let (val, ev_end) = read_kv3_string(text, ev_start)?;
                    let (line_start, line_end) = expand_line_bounds(text, entry_start, ev_end);
                    entries.push(Kv3EntrySpan {
                        key: ekey,
                        value: val,
                        value_start: ev_start,
                        value_end: ev_end,
                        line_start,
                        line_end,
                    });
                    j = ev_end;
                } else {
                    let ev_end = skip_kv3_value(text, ev_start)?;
                    let raw_val = text[ev_start..ev_end].trim().to_string();
                    let (line_start, line_end) = expand_line_bounds(text, entry_start, ev_end);
                    entries.push(Kv3EntrySpan {
                        key: ekey,
                        value: raw_val,
                        value_start: ev_start,
                        value_end: ev_end,
                        line_start,
                        line_end,
                    });
                    j = ev_end;
                }
            }
            return Ok(Kv3BaseBlock {
                open_brace: val_start,
                close_brace: base_close,
                entries,
            });
        }
        i = skip_kv3_value(text, val_start)?;
    }

    Err(ProfileError::Io(
        "citadel_hero_settings.lst does not contain a 'base' block.".into(),
    ))
}

fn quote_kv3_value(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

/// Patch `citadel_hero_settings.lst` `base = { ... }` keys in place, setting
/// `sets` and removing `removes`, while preserving every untouched key, comment,
/// formatting, and `heroes = { ... }`.
pub fn patch_hero_settings_base(
    text: &str,
    sets: &[(&str, String)],
    removes: &[&str],
) -> Result<String, ProfileError> {
    let base = scan_hero_settings_base(text)?;
    let eol = detect_eol(text);

    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut handled_sets: BTreeMap<String, bool> = BTreeMap::new();

    for entry in &base.entries {
        let lower = entry.key.to_ascii_lowercase();
        if removes.iter().any(|r| r.eq_ignore_ascii_case(&entry.key)) {
            edits.push((entry.line_start, entry.line_end, String::new()));
            continue;
        }
        if let Some((_, next_val)) = sets
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(&entry.key))
        {
            handled_sets.insert(lower, true);
            if entry.value != *next_val {
                edits.push((
                    entry.value_start,
                    entry.value_end,
                    quote_kv3_value(next_val),
                ));
            }
        }
    }

    // Determine indentation of existing entries inside `base = { ... }`.
    let indent = base
        .entries
        .first()
        .map(|first| {
            let line = &text[first.line_start..first.value_start];
            let ws_len = line
                .bytes()
                .take_while(|b| *b == b'\t' || *b == b' ')
                .count();
            line[..ws_len].to_string()
        })
        .unwrap_or_else(|| "\t\t".to_string());

    let mut inserts = String::new();
    for (k, v) in sets {
        if !handled_sets.contains_key(&k.to_ascii_lowercase()) {
            inserts.push_str(&format!("{indent}{k} = {}{eol}", quote_kv3_value(v)));
        }
    }
    if !inserts.is_empty() {
        // Insert neatly on a fresh line right before the closing brace's line.
        let mut close_line_start = base.close_brace;
        let bytes = text.as_bytes();
        while close_line_start > base.open_brace + 1 && bytes[close_line_start - 1] != b'\n' {
            close_line_start -= 1;
        }
        let needs_leading_eol =
            close_line_start > 0 && bytes[close_line_start.saturating_sub(1)] != b'\n';
        let payload = if needs_leading_eol {
            format!("{eol}{inserts}")
        } else {
            inserts
        };
        edits.push((close_line_start, close_line_start, payload));
    }

    if edits.is_empty() {
        return Ok(text.to_string());
    }

    // Apply edits from end to start so byte offsets remain valid.
    edits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let mut out = text.to_string();
    for (start, end, replacement) in edits {
        out.replace_range(start..end, &replacement);
    }

    // Verify output re-parses cleanly.
    scan_hero_settings_base(&out)?;
    Ok(out)
}

fn build_fresh_hero_settings_file(entries: &[(&str, String)]) -> String {
    let mut out = format!("{CANONICAL_KV3_HEADER}\n{{\n\tbase = \n\t{{\n");
    for (k, v) in entries {
        out.push_str(&format!("\t\t{k} = {}\n", quote_kv3_value(v)));
    }
    out.push_str("\t}\n\theroes = \n\t{\n\t}\n}\n");
    out
}

// ---------------------------------------------------------------------------
// Steam Cloud `citadel_hero_settings.lst` location & baseline backup state
// ---------------------------------------------------------------------------

fn deadlock_user_baselines_dir(data_dir: &Path) -> PathBuf {
    deadlock_data_dir(data_dir).join("user-baselines")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedCrosshairKey {
    original_value: Option<String>,
    written_value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CrosshairBaselineState {
    path: String,
    backup_file: Option<String>,
    created_by_execs: bool,
    last_written_sha256: Option<String>,
    managed_keys: BTreeMap<String, ManagedCrosshairKey>,
}

impl SavedOriginal for CrosshairBaselineState {
    fn path(&self) -> &str {
        &self.path
    }
}

fn load_crosshair_baseline_state(
    baselines_dir: &Path,
) -> Result<SavedOriginals<CrosshairBaselineState>, ProfileError> {
    let path = baselines_dir.join(CROSSHAIR_BASELINE_STATE_FILE);
    if !path.exists() {
        return Ok(SavedOriginals::default());
    }
    let text = read_small_text_bounded(&path, MAX_HERO_SETTINGS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    serde_json::from_str(&text)
        .map_err(|err| ProfileError::Io(format!("Failed to parse crosshair baseline state: {err}")))
}

fn save_crosshair_baseline_state(
    baselines_dir: &Path,
    originals: &SavedOriginals<CrosshairBaselineState>,
) -> Result<(), ProfileError> {
    let path = baselines_dir.join(CROSSHAIR_BASELINE_STATE_FILE);
    if originals.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        return Ok(());
    }
    create_dir_all_within(baselines_dir, baselines_dir)
        .or_else(|_| fs::create_dir_all(baselines_dir))
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes =
        serde_json::to_vec_pretty(originals).map_err(|err| ProfileError::Io(err.to_string()))?;
    write_atomic_within(baselines_dir, &path, &bytes)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

/// Locate Deadlock's Steam Cloud `citadel_hero_settings.lst` for the active
/// Steam account. Returns `(steam_root, file_path, exists_now)`.
pub fn resolve_deadlock_hero_settings_file(
    steam_roots: &[PathBuf],
) -> Option<(PathBuf, PathBuf, bool)> {
    let account = pick_steam_account_for_app_from(steam_roots, DEADLOCK_APP)?;
    let app_dir = account
        .steam_root
        .join("userdata")
        .join(&account.account_id)
        .join(DEADLOCK_APP);
    if !app_dir.is_dir() {
        return None;
    }
    let candidate = app_dir
        .join("remote")
        .join("cfg")
        .join(HERO_SETTINGS_FILE_NAME);
    if candidate.exists() {
        let meta = fs::symlink_metadata(&candidate).ok()?;
        if metadata_is_link(&meta) {
            return None;
        }
        validate_file_within(&account.steam_root, &candidate).ok()?;
        Some((account.steam_root, candidate, true))
    } else {
        Some((account.steam_root, candidate, false))
    }
}

/// Read all key/value pairs currently inside `base = { ... }` of Deadlock's
/// `citadel_hero_settings.lst`, lowercasing keys for case-insensitive lookup.
pub fn read_hero_settings_base_values(steam_roots: &[PathBuf]) -> Option<BTreeMap<String, String>> {
    let (base, path, exists_now) = resolve_deadlock_hero_settings_file(steam_roots)?;
    if !exists_now {
        return None;
    }
    validate_file_within(&base, &path).ok()?;
    let text = read_small_text_bounded(&path, MAX_HERO_SETTINGS_BYTES).ok()?;
    parse_hero_settings_base_map(&text).ok()
}

/// Parse all key/value pairs inside `base = { ... }` of a `citadel_hero_settings.lst`
/// document, lowercasing keys for case-insensitive lookup.
pub(crate) fn parse_hero_settings_base_map(
    text: &str,
) -> Result<BTreeMap<String, String>, ProfileError> {
    let parsed = scan_hero_settings_base(text)?;
    Ok(parsed
        .entries
        .into_iter()
        .map(|e| (e.key.to_ascii_lowercase(), e.value))
        .collect())
}

/// Parse a `DeadlockCrosshairConfig` from either `citadel_hero_settings.lst`
/// keys (`crosshair_*`) or Source 2 convar names (`citadel_crosshair_*`).
/// Returns `None` when no recognized crosshair keys are present.
pub(crate) fn parse_crosshair_from_map(
    values: &BTreeMap<String, String>,
) -> Option<DeadlockCrosshairConfig> {
    let norm: BTreeMap<String, &str> = values
        .iter()
        .map(|(k, v)| {
            let lower = k.trim().to_ascii_lowercase();
            let stripped = lower.strip_prefix("citadel_").unwrap_or(&lower).to_string();
            (stripped, v.trim())
        })
        .collect();

    let mut cfg = DeadlockCrosshairConfig {
        enabled: true,
        ..DeadlockCrosshairConfig::default()
    };
    let mut matched = false;

    let parse_bool = |key: &str| -> Option<bool> {
        let raw = *norm.get(key)?;
        match raw.to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" => Some(true),
            "0" | "false" | "no" => Some(false),
            _ => None,
        }
    };
    let parse_i32 = |key: &str| -> Option<i32> {
        let raw = *norm.get(key)?;
        raw.parse::<f32>()
            .ok()
            .filter(|v| v.is_finite())
            .map(|v| v.round() as i32)
    };
    let parse_opacity_pct = |key: &str| -> Option<u8> {
        let raw = *norm.get(key)?;
        let val = raw.parse::<f32>().ok().filter(|v| v.is_finite())?;
        let pct = if (0.0..=1.0).contains(&val) {
            (val * 100.0).round()
        } else {
            val.round()
        };
        Some(pct.clamp(0.0, f32::from(MAX_OPACITY_PCT)) as u8)
    };
    let parse_u8 = |key: &str, max: u8| -> Option<u8> {
        let raw = *norm.get(key)?;
        let val = raw.parse::<f32>().ok().filter(|v| v.is_finite())?;
        Some(val.round().clamp(0.0, f32::from(max)) as u8)
    };

    if let Some(v) = parse_bool("crosshair_themed") {
        cfg.themed = v;
        matched = true;
    }
    if let Some(v) = parse_bool("crosshair_pip_gap_static") {
        cfg.pip_gap_static = v;
        matched = true;
    }
    if let Some(v) = parse_bool("crosshair_pip_gap_collapse") {
        cfg.pip_gap_collapse = v;
        matched = true;
    }
    if let Some(v) = parse_i32("crosshair_pip_width") {
        cfg.pip_width = v.clamp(MIN_PIP_WIDTH, MAX_PIP_WIDTH);
        matched = true;
    }
    if let Some(v) = parse_i32("crosshair_pip_height") {
        cfg.pip_height = v.clamp(MIN_PIP_HEIGHT, MAX_PIP_HEIGHT);
        matched = true;
    }
    if let Some(v) = parse_i32("crosshair_pip_gap") {
        cfg.pip_gap = v.clamp(MIN_PIP_GAP, MAX_PIP_GAP);
        matched = true;
    }
    if let Some(v) = parse_opacity_pct("crosshair_pip_opacity") {
        cfg.pip_opacity_pct = v;
        matched = true;
    }
    if let Some(v) = parse_u8("crosshair_pip_outline_border", MAX_OUTLINE_BORDER) {
        cfg.pip_outline_border = v;
        matched = true;
    } else if let Some(b) = parse_bool("crosshair_pip_border") {
        cfg.pip_outline_border = u8::from(b);
        matched = true;
    }
    if let Some(v) = parse_u8("crosshair_pip_outline_gap", MAX_OUTLINE_GAP) {
        cfg.pip_outline_gap = v;
        matched = true;
    }
    if let Some(v) = parse_opacity_pct("crosshair_pip_outline_opacity") {
        cfg.pip_outline_opacity_pct = v;
        matched = true;
    }
    if let Some(v) = parse_u8("crosshair_dot_size", MAX_DOT_SIZE) {
        cfg.dot_size = v;
        matched = true;
    }
    if let Some(v) = parse_opacity_pct("crosshair_dot_opacity") {
        cfg.dot_opacity_pct = v;
        matched = true;
    }
    if let Some(v) = parse_u8("crosshair_dot_outline_border", MAX_OUTLINE_BORDER) {
        cfg.dot_outline_border = v;
        matched = true;
    }
    if let Some(v) = parse_u8("crosshair_dot_outline_gap", MAX_OUTLINE_GAP) {
        cfg.dot_outline_gap = v;
        matched = true;
    }
    if let Some(v) = parse_opacity_pct("crosshair_dot_outline_opacity") {
        cfg.dot_outline_opacity_pct = v;
        matched = true;
    }

    let r = parse_u8("crosshair_color_r", 255);
    let g = parse_u8("crosshair_color_g", 255);
    let b = parse_u8("crosshair_color_b", 255);
    if r.is_some() || g.is_some() || b.is_some() {
        cfg.color = format!(
            "#{:02X}{:02X}{:02X}",
            r.unwrap_or(255),
            g.unwrap_or(255),
            b.unwrap_or(255)
        );
        matched = true;
    }

    let or = parse_u8("crosshair_outline_color_r", 255);
    let og = parse_u8("crosshair_outline_color_g", 255);
    let ob = parse_u8("crosshair_outline_color_b", 255);
    if or.is_some() || og.is_some() || ob.is_some() {
        cfg.outline_color = format!(
            "#{:02X}{:02X}{:02X}",
            or.unwrap_or(0),
            og.unwrap_or(0),
            ob.unwrap_or(0)
        );
        matched = true;
    }

    if let Some(raw) = norm.get("crosshair_hit_marker_duration") {
        if let Ok(secs) = raw.parse::<f32>() {
            if secs.is_finite() {
                let ms = if secs <= 5.0 {
                    (secs * 1000.0).round()
                } else {
                    secs.round()
                };
                cfg.hit_marker_duration_ms = ms.clamp(0.0, f32::from(MAX_HITMARKER_MS)) as u16;
                matched = true;
            }
        }
    }

    if !matched {
        return None;
    }
    validate_and_normalize_crosshair_config(&cfg).ok()
}

/// Inspect whether Deadlock's crosshair target files are present on disk.
pub fn inspect_crosshair_status(
    data_dir: &Path,
    root: &Path,
    steam_roots: &[PathBuf],
) -> DeadlockCrosshairStatus {
    let hero_settings_found = resolve_deadlock_hero_settings_file(steam_roots).is_some();
    let machine_convars_found =
        resolve_deadlock_user_cfg_file(root, steam_roots, "machine_convars.vcfg").is_some();
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let has_baseline_backup =
        load_crosshair_baseline_state(&baselines_dir).is_ok_and(|originals| !originals.is_empty());
    DeadlockCrosshairStatus {
        hero_settings_found,
        machine_convars_found,
        has_baseline_backup,
    }
}

/// The hero settings with other values than execs wrote.
pub(super) fn changed_hero_settings(
    data_dir: &Path,
    steam_roots: &[PathBuf],
) -> Option<ChangedFile> {
    let mut originals =
        load_crosshair_baseline_state(&deadlock_user_baselines_dir(data_dir)).ok()?;
    let (_, path, _) = resolve_deadlock_hero_settings_file(steam_roots)?;
    let record = originals.take(&path.to_string_lossy())?;
    let live = read_hero_settings_base_values(steam_roots)?;
    let written = record.managed_keys.iter();
    Some(ChangedFile::new(
        HERO_SETTINGS_FILE_NAME,
        &path,
        written.map(|(key, r)| (key.as_str(), r.written_value.as_str())),
        |key| live.get(key).cloned(),
    ))
}

/// Apply or revert the profile's crosshair settings to
/// `userdata/<account>/1422450/remote/cfg/citadel_hero_settings.lst`.
pub fn apply_crosshair_hero_settings(
    data_dir: &Path,
    steam_roots: &[PathBuf],
    config: &DeadlockCrosshairConfig,
) -> Result<bool, ProfileError> {
    let wanted = resolve_crosshair_hero_settings_entries(config);
    apply_hero_settings_entries(data_dir, steam_roots, &wanted)
}

/// Apply or revert an ordered set of `base = { ... }` entries (shared by
/// Crosshair and Gameplay) to `userdata/<account>/1422450/remote/cfg/citadel_hero_settings.lst`.
pub fn apply_hero_settings_entries(
    data_dir: &Path,
    steam_roots: &[PathBuf],
    wanted: &[(&str, String)],
) -> Result<bool, ProfileError> {
    let baselines_dir = deadlock_user_baselines_dir(data_dir);
    let mut originals = load_crosshair_baseline_state(&baselines_dir)?;

    let Some((base, path, exists_now)) = resolve_deadlock_hero_settings_file(steam_roots) else {
        return Ok(false);
    };
    let path_str = path.to_string_lossy().to_string();
    let mut state = originals.take(&path_str);
    if wanted.is_empty() && state.is_none() {
        return Ok(true);
    }

    // Reverting all managed hero-settings keys to Stock.
    if wanted.is_empty() {
        let Some(baseline) = state.as_ref() else {
            return Ok(true);
        };
        if !exists_now {
            if let Some(bf) = &baseline.backup_file {
                let _ = fs::remove_file(baselines_dir.join(bf));
            }
            save_crosshair_baseline_state(&baselines_dir, &originals)?;
            return Ok(true);
        }

        validate_file_within(&base, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
        let current = read_small_text_bounded(&path, MAX_HERO_SETTINGS_BYTES)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let current_sha = sha256_hex(current.as_bytes());

        // Fast byte-exact restore if Deadlock hasn't changed the file since our write.
        if baseline.last_written_sha256.as_deref() == Some(current_sha.as_str()) {
            if let Some(bf) = &baseline.backup_file {
                let backup_path = baselines_dir.join(bf);
                if backup_path.exists()
                    && validate_file_within(&baselines_dir, &backup_path).is_ok()
                {
                    let orig =
                        fs::read(&backup_path).map_err(|err| ProfileError::Io(err.to_string()))?;
                    write_atomic_within(&base, &path, &orig)
                        .map_err(|err| ProfileError::Io(err.to_string()))?;
                    let _ = fs::remove_file(&backup_path);
                    save_crosshair_baseline_state(&baselines_dir, &originals)?;
                    return Ok(true);
                }
            } else if baseline.created_by_execs {
                let _ = fs::remove_file(&path);
                save_crosshair_baseline_state(&baselines_dir, &originals)?;
                return Ok(true);
            }
        }

        // Surgical restore: preserve newer in-game changes and restore only untouched managed keys.
        let parsed = scan_hero_settings_base(&current)?;
        let live_vals: BTreeMap<String, String> = parsed
            .entries
            .into_iter()
            .map(|e| (e.key.to_ascii_lowercase(), e.value))
            .collect();
        let mut restore_sets: Vec<(String, String)> = Vec::new();
        let mut restore_removes: Vec<String> = Vec::new();
        for (k, rec) in &baseline.managed_keys {
            let still_ours = live_vals
                .get(&k.to_ascii_lowercase())
                .is_some_and(|v| v == &rec.written_value);
            if !still_ours {
                continue;
            }
            if let Some(orig) = &rec.original_value {
                restore_sets.push((k.clone(), orig.clone()));
            } else {
                restore_removes.push(k.clone());
            }
        }
        let set_refs: Vec<(&str, String)> = restore_sets
            .iter()
            .map(|(k, v)| (k.as_str(), v.clone()))
            .collect();
        let remove_refs: Vec<&str> = restore_removes.iter().map(String::as_str).collect();
        let next = patch_hero_settings_base(&current, &set_refs, &remove_refs)?;
        if next != current {
            write_atomic_within(&base, &path, next.as_bytes())
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        if let Some(bf) = &baseline.backup_file {
            let _ = fs::remove_file(baselines_dir.join(bf));
        }
        save_crosshair_baseline_state(&baselines_dir, &originals)?;
        return Ok(true);
    }

    // Applying custom hero-settings entries.
    if !exists_now {
        if let Some(parent) = path.parent() {
            create_dir_all_within(&base, parent)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
        let fresh = build_fresh_hero_settings_file(wanted);
        scan_hero_settings_base(&fresh)?;
        write_atomic_within(&base, &path, fresh.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let mut managed_keys = BTreeMap::new();
        for (k, v) in wanted {
            managed_keys.insert(
                (*k).to_string(),
                ManagedCrosshairKey {
                    original_value: None,
                    written_value: v.clone(),
                },
            );
        }
        originals.put(Some(CrosshairBaselineState {
            path: path_str,
            backup_file: None,
            created_by_execs: true,
            last_written_sha256: Some(sha256_hex(fresh.as_bytes())),
            managed_keys,
        }));
        save_crosshair_baseline_state(&baselines_dir, &originals)?;
        return Ok(true);
    }

    validate_file_within(&base, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let current = read_small_text_bounded(&path, MAX_HERO_SETTINGS_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let parsed = scan_hero_settings_base(&current)?;
    let existing_vals: BTreeMap<String, String> = parsed
        .entries
        .into_iter()
        .map(|e| (e.key.to_ascii_lowercase(), e.value))
        .collect();

    let current_sha = sha256_hex(current.as_bytes());
    // Once the file holds edits from outside execs, only a per-key restore is safe.
    let untouched = state
        .as_ref()
        .is_none_or(|b| b.last_written_sha256.as_deref() == Some(current_sha.as_str()));

    // Snapshot pristine `.orig` before our first write.
    if state.is_none() {
        create_dir_all_within(&baselines_dir, &baselines_dir)
            .or_else(|_| fs::create_dir_all(&baselines_dir))
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        let backup_file = backup_file_name(HERO_SETTINGS_FILE_NAME, &path_str);
        let backup_path = baselines_dir.join(&backup_file);
        write_atomic_within(&baselines_dir, &backup_path, current.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
        state = Some(CrosshairBaselineState {
            path: path_str,
            backup_file: Some(backup_file),
            created_by_execs: false,
            last_written_sha256: None,
            managed_keys: BTreeMap::new(),
        });
    }

    let baseline = state.as_mut().expect("baseline initialized above");
    let wanted_lower: BTreeMap<String, (&str, String)> = wanted
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), (*k, v.clone())))
        .collect();

    // Release any previously managed key no longer requested (e.g. Gameplay
    // reverted while Crosshair remains active, or vice versa).
    let mut final_sets: Vec<(String, String)> = Vec::new();
    let mut final_removes: Vec<String> = Vec::new();
    let prev_keys: Vec<String> = baseline.managed_keys.keys().cloned().collect();
    for prev_key in prev_keys {
        let lower = prev_key.to_ascii_lowercase();
        if wanted_lower.contains_key(&lower) {
            continue;
        }
        let rec = baseline.managed_keys.remove(&prev_key).unwrap();
        let still_ours = existing_vals
            .get(&lower)
            .is_some_and(|v| v == &rec.written_value);
        if !still_ours {
            continue;
        }
        if let Some(orig) = rec.original_value {
            final_sets.push((prev_key, orig));
        } else {
            final_removes.push(prev_key);
        }
    }

    for (k, v) in wanted {
        let existing = existing_vals.get(&k.to_ascii_lowercase()).cloned();
        let entry = baseline
            .managed_keys
            .entry((*k).to_string())
            .or_insert_with(|| ManagedCrosshairKey {
                original_value: existing,
                written_value: String::new(),
            });
        entry.written_value = v.clone();
        final_sets.push(((*k).to_string(), v.clone()));
    }

    let set_refs: Vec<(&str, String)> = final_sets
        .iter()
        .map(|(k, v)| (k.as_str(), v.clone()))
        .collect();
    let remove_refs: Vec<&str> = final_removes.iter().map(String::as_str).collect();

    let next = patch_hero_settings_base(&current, &set_refs, &remove_refs)?;
    if next != current {
        write_atomic_within(&base, &path, next.as_bytes())
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    baseline.last_written_sha256 = untouched.then(|| sha256_hex(next.as_bytes()));
    originals.put(state);
    save_crosshair_baseline_state(&baselines_dir, &originals)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    const SAMPLE_HERO_SETTINGS: &str = "\
<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->
{
\tbase = 
\t{
\t\tcrosshair_themed = \"false\"
\t\tcrosshair_pip_gap_static = \"false\"
\t\tcrosshair_pip_gap_collapse = \"false\"
\t\tcrosshair_pip_width = \"2\"
\t\tcrosshair_pip_height = \"16\"
\t\tcrosshair_pip_gap = \"4\"
\t\tcrosshair_pip_opacity = \"0.5\"
\t\tcrosshair_pip_outline_border = \"1\"
\t\tcrosshair_pip_outline_gap = \"0\"
\t\tcrosshair_pip_outline_opacity = \"0.7\"
\t\tcrosshair_dot_size = \"4\"
\t\tcrosshair_dot_opacity = \"0.7\"
\t\tcrosshair_dot_outline_border = \"2\"
\t\tcrosshair_dot_outline_gap = \"0\"
\t\tcrosshair_dot_outline_opacity = \"0.7\"
\t\tcrosshair_color_r = \"255\"
\t\tcrosshair_color_g = \"255\"
\t\tcrosshair_color_b = \"255\"
\t\tcrosshair_outline_color_r = \"0\"
\t\tcrosshair_outline_color_g = \"0\"
\t\tcrosshair_outline_color_b = \"0\"
\t\tcancel_with_ability_key = \"false\"
\t\tmouse_sensitivity = \"1.25\"
\t\tmouse_sensitivity_y_scale = \"1\"
\t\tmouse_zoom_sensitivity_ratio = \"1\"
\t}
\theroes = 
\t{
\t\thero_haze = 
\t\t{
\t\t\tmouse_sensitivity = \"1.4\"
\t\t}
\t}
}
";

    fn setup_fake_steam(tmp: &TempDir) -> (PathBuf, PathBuf) {
        let steam_root = tmp.path().join("steam");
        let cfg_dir = steam_root
            .join("userdata")
            .join("123456")
            .join(DEADLOCK_APP)
            .join("remote")
            .join("cfg");
        fs::create_dir_all(&cfg_dir).unwrap();
        let vdf_dir = steam_root.join("userdata").join("123456").join("config");
        fs::create_dir_all(&vdf_dir).unwrap();
        fs::write(
            vdf_dir.join("localconfig.vdf"),
            "\"UserLocalConfigStore\" { \"Software\" { \"Valve\" { \"Steam\" { \"apps\" { \"1422450\" { \"LaunchOptions\" \"\" } } } } } }\n",
        )
        .unwrap();
        let file = cfg_dir.join(HERO_SETTINGS_FILE_NAME);
        fs::write(&file, SAMPLE_HERO_SETTINGS).unwrap();
        (steam_root, file)
    }

    #[test]
    fn validates_and_formats_crosshair_values() {
        let cfg = DeadlockCrosshairConfig {
            enabled: true,
            pip_gap_static: true,
            pip_width: 3,
            pip_height: 10,
            pip_gap: -2,
            pip_opacity_pct: 100,
            dot_size: 2,
            dot_opacity_pct: 85,
            color: "#00ff9c".to_string(),
            outline_color: "#112233".to_string(),
            hit_marker_duration_ms: 0,
            ..DeadlockCrosshairConfig::default()
        };
        let norm = validate_and_normalize_crosshair_config(&cfg).unwrap();
        assert_eq!(norm.color, "#00FF9C");
        assert_eq!(norm.outline_color, "#112233");

        let entries: BTreeMap<&str, String> = resolve_crosshair_hero_settings_entries(&norm)
            .into_iter()
            .collect();
        assert_eq!(entries.get("crosshair_pip_gap_static").unwrap(), "true");
        assert_eq!(entries.get("crosshair_pip_gap").unwrap(), "-2");
        assert_eq!(entries.get("crosshair_pip_opacity").unwrap(), "1");
        assert_eq!(entries.get("crosshair_dot_opacity").unwrap(), "0.85");
        assert_eq!(entries.get("crosshair_color_r").unwrap(), "0");
        assert_eq!(entries.get("crosshair_color_g").unwrap(), "255");
        assert_eq!(entries.get("crosshair_color_b").unwrap(), "156");

        let archive = resolve_crosshair_archive_convars(&norm);
        assert_eq!(
            archive
                .get("citadel_crosshair_hit_marker_duration")
                .unwrap(),
            "0"
        );
    }

    #[test]
    fn rejects_out_of_range_crosshair_values() {
        let bad_hex = DeadlockCrosshairConfig {
            color: "cyan".to_string(),
            ..DeadlockCrosshairConfig::default()
        };
        assert!(validate_and_normalize_crosshair_config(&bad_hex).is_err());

        let bad_gap = DeadlockCrosshairConfig {
            pip_gap: 99,
            ..DeadlockCrosshairConfig::default()
        };
        assert!(validate_and_normalize_crosshair_config(&bad_gap).is_err());

        let bad_hit = DeadlockCrosshairConfig {
            hit_marker_duration_ms: 900,
            ..DeadlockCrosshairConfig::default()
        };
        assert!(validate_and_normalize_crosshair_config(&bad_hit).is_err());
    }

    #[test]
    fn patches_in_place_preserving_sensitivity_and_heroes_and_reverts_byte_exact() {
        let tmp = TempDir::new().unwrap();
        let data_dir = tmp.path().join("data");
        let (steam_root, file) = setup_fake_steam(&tmp);

        let custom = DeadlockCrosshairConfig {
            enabled: true,
            pip_gap_static: true,
            pip_gap_collapse: true,
            pip_width: 2,
            pip_height: 8,
            pip_gap: 2,
            pip_opacity_pct: 100,
            dot_size: 0,
            dot_opacity_pct: 0,
            color: "#38FF9C".to_string(),
            outline_color: "#000000".to_string(),
            ..DeadlockCrosshairConfig::default()
        };
        assert!(apply_crosshair_hero_settings(
            &data_dir,
            std::slice::from_ref(&steam_root),
            &custom
        )
        .unwrap());

        let patched = fs::read_to_string(&file).unwrap();
        assert!(patched.contains("crosshair_pip_gap_static = \"true\""));
        assert!(patched.contains("crosshair_pip_height = \"8\""));
        assert!(patched.contains("crosshair_color_r = \"56\""));
        assert!(patched.contains("crosshair_color_g = \"255\""));
        assert!(patched.contains("crosshair_color_b = \"156\""));
        // Sensitivity and hero overrides stay intact!
        assert!(patched.contains("mouse_sensitivity = \"1.25\""));
        assert!(patched.contains("hero_haze"));
        assert!(patched.contains("mouse_sensitivity = \"1.4\""));

        // Revert to Stock -> byte-exact original restored!
        let stock = DeadlockCrosshairConfig::default();
        assert!(apply_crosshair_hero_settings(&data_dir, &[steam_root], &stock).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), SAMPLE_HERO_SETTINGS);
    }

    #[test]
    fn surgical_revert_preserves_newer_sensitivity_changes() {
        let tmp = TempDir::new().unwrap();
        let data_dir = tmp.path().join("data");
        let (steam_root, file) = setup_fake_steam(&tmp);

        let custom = DeadlockCrosshairConfig {
            enabled: true,
            pip_width: 4,
            color: "#00FF00".to_string(),
            ..DeadlockCrosshairConfig::default()
        };
        apply_crosshair_hero_settings(&data_dir, std::slice::from_ref(&steam_root), &custom)
            .unwrap();

        // Simulate Deadlock updating mouse_sensitivity in-game later.
        let after_game = fs::read_to_string(&file).unwrap().replace(
            "mouse_sensitivity = \"1.25\"",
            "mouse_sensitivity = \"2.1\"",
        );
        fs::write(&file, after_game).unwrap();

        // Revert to Stock surgically restores crosshair_* while keeping 2.1 sensitivity!
        apply_crosshair_hero_settings(
            &data_dir,
            &[steam_root],
            &DeadlockCrosshairConfig::default(),
        )
        .unwrap();
        let reverted = fs::read_to_string(&file).unwrap();
        assert!(reverted.contains("crosshair_pip_width = \"2\""));
        assert!(reverted.contains("crosshair_color_r = \"255\""));
        assert!(reverted.contains("mouse_sensitivity = \"2.1\""));
    }
    #[test]
    fn stock_removes_settings_the_file_did_not_have() {
        let tmp = TempDir::new().unwrap();
        let data_dir = tmp.path().join("data");
        let (steam_root, file) = setup_fake_steam(&tmp);
        let without: String = SAMPLE_HERO_SETTINGS
            .split_inclusive('\n')
            .filter(|line| !line.contains("crosshair_pip_width"))
            .collect();
        fs::write(&file, &without).unwrap();
        let steam_roots = [steam_root];
        let custom = DeadlockCrosshairConfig {
            enabled: true,
            pip_width: 4,
            ..DeadlockCrosshairConfig::default()
        };
        apply_crosshair_hero_settings(&data_dir, &steam_roots, &custom).unwrap();
        let written = fs::read_to_string(&file).unwrap();
        assert!(written.contains("crosshair_pip_width = \"4\""));

        // The game saves something of its own, so the original can't simply be put back.
        let played = |text: &str| {
            text.replace(
                "mouse_sensitivity = \"1.25\"",
                "mouse_sensitivity = \"2.1\"",
            )
        };
        fs::write(&file, played(&written)).unwrap();
        apply_crosshair_hero_settings(&data_dir, &steam_roots, &DeadlockCrosshairConfig::default())
            .unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), played(&without));
    }

    #[test]
    fn stock_keeps_in_game_changes_made_before_a_later_apply() {
        let tmp = TempDir::new().unwrap();
        let data_dir = tmp.path().join("data");
        let (steam_root, file) = setup_fake_steam(&tmp);
        let steam_roots = [steam_root];
        let mut custom = DeadlockCrosshairConfig {
            enabled: true,
            pip_width: 4,
            ..DeadlockCrosshairConfig::default()
        };
        apply_crosshair_hero_settings(&data_dir, &steam_roots, &custom).unwrap();

        let after_game = fs::read_to_string(&file).unwrap().replace(
            "mouse_sensitivity = \"1.25\"",
            "mouse_sensitivity = \"2.1\"",
        );
        fs::write(&file, after_game).unwrap();
        for width in [5, 6] {
            custom.pip_width = width;
            apply_crosshair_hero_settings(&data_dir, &steam_roots, &custom).unwrap();
        }

        apply_crosshair_hero_settings(&data_dir, &steam_roots, &DeadlockCrosshairConfig::default())
            .unwrap();
        let reverted = fs::read_to_string(&file).unwrap();
        assert!(reverted.contains("crosshair_pip_width = \"2\""));
        assert!(reverted.contains("mouse_sensitivity = \"2.1\""));
    }

    #[test]
    fn stock_deletes_a_file_execs_created_only_while_nothing_else_was_added() {
        let custom = |pip_width| DeadlockCrosshairConfig {
            enabled: true,
            pip_width,
            ..DeadlockCrosshairConfig::default()
        };
        for edited_in_game in [false, true] {
            let tmp = TempDir::new().unwrap();
            let data_dir = tmp.path().join("data");
            let (steam_root, file) = setup_fake_steam(&tmp);
            let steam_roots = [steam_root];
            fs::remove_file(&file).unwrap();

            apply_crosshair_hero_settings(&data_dir, &steam_roots, &custom(4)).unwrap();
            if edited_in_game {
                let text = fs::read_to_string(&file).unwrap();
                let added =
                    patch_hero_settings_base(&text, &[("mouse_sensitivity", "2.1".into())], &[])
                        .unwrap();
                fs::write(&file, added).unwrap();
            }
            apply_crosshair_hero_settings(&data_dir, &steam_roots, &custom(5)).unwrap();
            apply_crosshair_hero_settings(
                &data_dir,
                &steam_roots,
                &DeadlockCrosshairConfig::default(),
            )
            .unwrap();

            assert_eq!(file.exists(), edited_in_game);
            if edited_in_game {
                let reverted = fs::read_to_string(&file).unwrap();
                assert!(reverted.contains("mouse_sensitivity = \"2.1\""));
                assert!(!reverted.contains("crosshair_pip_width"));
            }
        }
    }

    #[test]
    fn each_account_goes_back_to_its_own_original() {
        let (data, one, two) = (
            TempDir::new().unwrap(),
            TempDir::new().unwrap(),
            TempDir::new().unwrap(),
        );
        let (root_one, file_one) = setup_fake_steam(&one);
        let (root_two, file_two) = setup_fake_steam(&two);
        let original_two = SAMPLE_HERO_SETTINGS.replace("\"1.25\"", "\"2.5\"");
        fs::write(&file_two, &original_two).unwrap();
        let apply = |steam_root: &PathBuf, pip_width: Option<i32>| {
            let config = DeadlockCrosshairConfig {
                enabled: pip_width.is_some(),
                pip_width: pip_width.unwrap_or(2),
                ..DeadlockCrosshairConfig::default()
            };
            apply_crosshair_hero_settings(data.path(), std::slice::from_ref(steam_root), &config)
                .unwrap();
        };

        apply(&root_one, Some(4));
        apply(&root_two, Some(5));
        apply(&root_one, Some(6));
        apply(&root_one, None);
        apply(&root_two, None);

        assert_eq!(fs::read_to_string(&file_one).unwrap(), SAMPLE_HERO_SETTINGS);
        assert_eq!(fs::read_to_string(&file_two).unwrap(), original_two);
        let leftovers = fs::read_dir(deadlock_user_baselines_dir(data.path())).unwrap();
        assert_eq!(leftovers.count(), 0);
    }

    #[test]
    fn an_original_saved_before_accounts_were_told_apart_still_restores() {
        let (data, one, two) = (
            TempDir::new().unwrap(),
            TempDir::new().unwrap(),
            TempDir::new().unwrap(),
        );
        let (root_one, file_one) = setup_fake_steam(&one);
        let (root_two, _) = setup_fake_steam(&two);
        let written = SAMPLE_HERO_SETTINGS
            .replace("crosshair_pip_width = \"2\"", "crosshair_pip_width = \"4\"");
        fs::write(&file_one, &written).unwrap();
        let baselines_dir = deadlock_user_baselines_dir(data.path());
        fs::create_dir_all(&baselines_dir).unwrap();
        fs::write(
            baselines_dir.join("citadel_hero_settings.lst.orig"),
            SAMPLE_HERO_SETTINGS,
        )
        .unwrap();
        fs::write(
            baselines_dir.join("crosshair-state.json"),
            serde_json::json!({
                "path": file_one,
                "backupFile": "citadel_hero_settings.lst.orig",
                "createdByExecs": false,
                "lastWrittenSha256": sha256_hex(written.as_bytes()),
                "managedKeys": {
                    "crosshair_pip_width": { "originalValue": "2", "writtenValue": "4" }
                }
            })
            .to_string(),
        )
        .unwrap();
        let custom = DeadlockCrosshairConfig {
            enabled: true,
            pip_width: 5,
            ..DeadlockCrosshairConfig::default()
        };

        apply_crosshair_hero_settings(data.path(), &[root_two], &custom).unwrap();
        apply_crosshair_hero_settings(
            data.path(),
            &[root_one],
            &DeadlockCrosshairConfig::default(),
        )
        .unwrap();

        assert_eq!(fs::read_to_string(&file_one).unwrap(), SAMPLE_HERO_SETTINGS);
    }
}
