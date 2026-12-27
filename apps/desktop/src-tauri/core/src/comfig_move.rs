//! Move the active profile to mastercomfig and back, in place.
//!
//! mastercomfig runs from its own `autoexec.cfg` and class cfgs, which hide the
//! ones in `tf/cfg`, and then runs the player's from `tf/cfg/overrides`. So the
//! cfgs TF2 or execs start by name change folder, and every `exec` of a moved
//! file follows it. All other cfgs resolve the same either way and stay put.
//!
//! Each move saves a restore point first and is one profile transaction.
//! Whatever cannot keep its meaning is refused before anything is written.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};

use crate::absorb::{absorb_owned_to, AbsorbOptions};
use crate::apply::{
    detail_from_manifest, manifest_source_path, sync_config_cloud, ProfileDetail, CONFIG_CFG,
};
use crate::cfg_layer::{cfg_layer_from_manifest, is_comfig_loader};
use crate::comfig::{
    addon_from_rel_path, official_package_rel_paths, read_comfig_state_from, serialize_setup_hook,
    ComfigRelease, BASE_VPK, MODULES_CFG, SETUP_HOOK,
};
use crate::hash::{read_small_file_bounded, sha256_hex, validate_dir_within, validate_file_within};
use crate::managed_cfg::{commands, is_managed_cvar};
use crate::process_lock::refuse_if_running_among;
use crate::profile::{
    load_manifest, mutate_profile_files_checked_to, profile_mutation_status_to, FileSource,
    ProfileError, ProfileFile, ProfileLiveProjection, ProfileManifest,
    ProfileMutationRecoveryState,
};
use crate::profile_compare::{is_credential, tokens};
use crate::restore_points::{
    create_automatic_restore_point, list_restore_points, point_files, remove_point_files,
    replace_automatic_points, RestorePoint,
};
use crate::surface::CfgLayer;
use crate::wizard::ComfigPreset;

const BEFORE_MOVE: &str = "Before mastercomfig";
const BEFORE_LEAVE: &str = "Before leaving mastercomfig";
const MAX_CFG_BYTES: usize = 1024 * 1024;
const MAX_PACKAGE_CFG_BYTES: u64 = 32 * 1024 * 1024;
const MAX_CUSTOM_ENTRIES: usize = 40_000;

/// Cfgs TF2 runs by itself.
const STARTUP: [&str; 11] = [
    "autoexec",
    "scout",
    "soldier",
    "pyro",
    "demoman",
    "heavyweapons",
    "engineer",
    "medic",
    "sniper",
    "spy",
    "listenserver",
];
const CLASSES: &[&str] = STARTUP.split_at(1).1.split_at(9).0;
/// Cfgs only mastercomfig runs, from `overrides`.
const COMFIG_ONLY: [&str; 4] = ["setup_hook", "modules", "pre_init", "game_overrides"];

const PRESETS: [&str; 5] = ["destitute", "low", "medium", "high", "ultra"];
const MAX_COMMANDS: usize = 100_000;
const MAX_SCRIPT_DEPTH: usize = 32;

type Cfgs = BTreeMap<String, Vec<u8>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfigMove {
    pub detail: ProfileDetail,
    /// The profile as it was before this move.
    pub restore_point: RestorePoint,
    /// What `undo_comfig_move_to` compares to see whether the profile changed.
    pub revision: String,
}

/// Where the library, app data and game live, and what is running.
pub struct MoveContext<'a> {
    pub profiles_dir: &'a Path,
    pub data_dir: &'a Path,
    pub tf2_root: &'a Path,
    pub running: &'a [String],
    pub absorb: AbsorbOptions<'a>,
}

fn io(err: impl ToString) -> ProfileError {
    ProfileError::Io(err.to_string())
}

fn refused(message: impl Into<String>) -> ProfileError {
    ProfileError::ComfigMoveRefused(message.into())
}

fn stem(name: &str) -> Option<&str> {
    let at = name.len().checked_sub(4)?;
    name.get(at..)?
        .eq_ignore_ascii_case(".cfg")
        .then(|| &name[..at])
}

/// The known name this file stands for. Loose cfg names keep their case on Linux.
fn known<'a>(names: &[&'a str], file_stem: &str) -> Option<&'a str> {
    names.iter().copied().find(|name| {
        if cfg!(windows) {
            name.eq_ignore_ascii_case(file_stem)
        } else {
            *name == file_stem
        }
    })
}

fn is_managed_stem(stem: &str) -> bool {
    matches!(stem, "execs_binds" | "execs_gameplay" | "execs_preload")
        || stem.starts_with(crate::hud_apply::HUD_CFG_PREFIX)
}

/// The stem of a cfg directly in `folder` of `tf/cfg` that changes folder.
fn moving_stem<'a>(path: &'a str, folder: &str, only: &[&'a str]) -> Option<&'a str> {
    let stem = stem(path.strip_prefix("tf/cfg/")?.strip_prefix(folder)?)?;
    known(&STARTUP, stem)
        .or_else(|| known(only, stem))
        .or_else(|| is_managed_stem(stem).then_some(stem))
}

fn cfg_path(folder: &str, stem: &str) -> String {
    format!("tf/cfg/{folder}{stem}.cfg")
}

/// Rewrite the target of every `exec` that names a moved cfg, everywhere it can
/// stand: on its own, after `;`, or inside a bind or alias. Chat text, comments
/// and all other bytes stay as they are.
fn follow_execs(text: &[u8], moved: &[(String, String)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let (mut copied, mut at, mut quoted) = (0, 0, false);
    let (mut command, mut payload) = (0, 0);
    while at < text.len() {
        match text[at] {
            b'\n' | b'\r' | b';' => {
                quoted &= text[at] == b';';
                command = at + 1;
                payload = at + 1;
            }
            b'"' => {
                quoted = !quoted;
                payload = at + 1;
            }
            b'/' if !quoted && text.get(at + 1) == Some(&b'/') => {
                at += text[at..]
                    .iter()
                    .position(|byte| *byte == b'\n')
                    .unwrap_or(text.len() - at);
                continue;
            }
            _ if starts_word(text, at) && !is_spoken(text, command, payload, at) => {
                if let Some((start, end)) = exec_target(text, at) {
                    if let Some(next) = moved_target(&text[start..end], moved) {
                        out.extend_from_slice(&text[copied..start]);
                        out.extend_from_slice(next.as_bytes());
                        copied = end;
                    }
                }
            }
            _ => {}
        }
        at += 1;
    }
    out.extend_from_slice(&text[copied..]);
    out
}

/// `+exec` is how the launch options spell it.
fn starts_word(text: &[u8], at: usize) -> bool {
    at == 0 || matches!(text[at - 1], b';' | b'"' | b'+') || text[at - 1].is_ascii_whitespace()
}

fn is_spoken(text: &[u8], command: usize, payload: usize, at: usize) -> bool {
    [command, payload].into_iter().any(|start| {
        let words = text[start.min(at)..at].trim_ascii_start();
        let words = words.strip_prefix(b"\"").unwrap_or(words);
        ["say", "say_team", "say_party", "echo"].iter().any(|word| {
            words
                .split_at_checked(word.len())
                .is_some_and(|(head, rest)| {
                    head.eq_ignore_ascii_case(word.as_bytes())
                        && matches!(rest.first(), Some(b' ' | b'\t' | b'"'))
                })
        })
    })
}

fn exec_target(text: &[u8], at: usize) -> Option<(usize, usize)> {
    let mut after = ["execwithwhitelist", "execifexists", "exec"]
        .iter()
        .find_map(|word| {
            text.get(at..at + word.len())
                .filter(|head| head.eq_ignore_ascii_case(word.as_bytes()))
                .map(|_| at + word.len())
        })?;
    if !matches!(text.get(after), Some(b' ' | b'\t' | b'"')) {
        return None;
    }
    // The end of `"exec"`.
    if at > 0 && text[at - 1] == b'"' && text[after] == b'"' {
        after += 1;
    }
    let mut start = after;
    while matches!(text.get(start), Some(b' ' | b'\t')) {
        start += 1;
    }
    let quoted = text.get(start) == Some(&b'"');
    if quoted {
        start += 1;
    }
    let rest = &text[start..];
    let len = (0..rest.len())
        .find(|&at| {
            matches!(rest[at], b';' | b'"')
                || rest[at].is_ascii_whitespace()
                || (!quoted && rest[at..].starts_with(b"//"))
        })
        .unwrap_or(rest.len());
    (len > 0).then_some((start, start + len))
}

fn moved_target(target: &[u8], moved: &[(String, String)]) -> Option<String> {
    let target = std::str::from_utf8(target).ok()?.replace('\\', "/");
    let bare = stem(&target).unwrap_or(&target);
    let suffix = &target[bare.len()..];
    moved
        .iter()
        .find(|(from, _)| from.eq_ignore_ascii_case(bare))
        .map(|(_, to)| format!("{to}{suffix}"))
}

/// Each command of a cfg. The end of a line ends its command, even inside an
/// unclosed quote.
fn line_commands(text: &[u8]) -> impl Iterator<Item = &[u8]> {
    text.split(|byte| matches!(byte, b'\n' | b'\r'))
        .flat_map(commands)
}

/// Every command of a cfg with the ones its binds and aliases hold.
fn each_command(text: &[u8], visit: &mut dyn FnMut(&[String])) {
    fn walk(text: &[u8], depth: usize, visit: &mut dyn FnMut(&[String])) {
        for command in line_commands(text) {
            let parts = tokens(&String::from_utf8_lossy(command));
            let Some(name) = parts.first() else { continue };
            visit(&parts);
            let holds_commands =
                name.eq_ignore_ascii_case("bind") || name.eq_ignore_ascii_case("alias");
            if holds_commands && parts.len() > 2 && depth < 4 {
                walk(parts[2..].join(" ").as_bytes(), depth + 1, visit);
            }
        }
    }
    walk(text, 0, visit);
}

fn has_commands(text: &[u8]) -> bool {
    let mut any = false;
    each_command(text, &mut |_| any = true);
    any
}

/// What mastercomfig's packages define and set.
#[derive(Default)]
struct ComfigScripts {
    files: BTreeMap<String, Vec<u8>>,
    aliases: BTreeSet<String>,
}

impl ComfigScripts {
    fn add(&mut self, files: &BTreeMap<String, Vec<u8>>) {
        for (path, text) in files {
            self.files.insert(path.to_ascii_lowercase(), text.clone());
            each_command(text, &mut |parts| {
                let name = parts[0].to_ascii_lowercase();
                if name == "alias" {
                    let Some(alias) = parts.get(1).map(|alias| alias.to_ascii_lowercase()) else {
                        return;
                    };
                    // `alias spectate "cmd spectate"` only speeds up a TF2 command.
                    if parts[2..].join(" ").to_ascii_lowercase() != format!("cmd {alias}") {
                        self.aliases.insert(alias);
                    }
                }
            });
        }
    }

    /// What mastercomfig set the last time TF2 ran, judging by the `config.cfg`
    /// TF2 saved then. For profiles without a record of it.
    fn last_applied(&self, config: &[u8], hook: &[u8], modules: &[u8]) -> Applied {
        let saved = settings(config);
        let others = PRESETS.map(|preset| format!("preset={preset}").into_bytes());
        let mut best = (0, Applied::default());
        for hook in std::iter::once(hook).chain(others.iter().map(Vec::as_slice)) {
            let applied = self.applied(hook, modules);
            let matches = saved
                .iter()
                .filter(|(name, value)| applied.sets(name, value))
                .count();
            if matches > best.0 {
                best = (matches, applied);
            }
        }
        best.1
    }

    fn applied(&self, hook: &[u8], modules: &[u8]) -> Applied {
        let mut started = Run {
            scripts: self,
            hook,
            modules,
            aliases: BTreeMap::new(),
            values: BTreeMap::new(),
            left: MAX_COMMANDS,
        };
        started.text(b"exec autoexec", 0);
        let mut applied = Applied::default();
        applied.add(&started.values);
        // Some settings change once more when a class cfg runs.
        for class in CLASSES {
            let mut run = started.clone();
            run.text(format!("exec {class}").as_bytes(), 0);
            applied.add(&run.values);
        }
        applied
    }
}

/// The values mastercomfig gives each setting.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Applied(BTreeMap<String, BTreeSet<String>>);

impl Applied {
    fn add(&mut self, values: &BTreeMap<String, String>) {
        for (name, value) in values.iter().filter(|(name, _)| is_setting(name)) {
            let known = self.0.entry(name.clone()).or_default();
            known.insert(value.clone());
        }
    }

    fn sets(&self, name: &str, value: &str) -> bool {
        self.0.get(name).is_some_and(|values| {
            values.iter().any(|own| {
                own.eq_ignore_ascii_case(value)
                    || matches!(
                        (own.parse::<f64>(), value.parse::<f64>()),
                        (Ok(own), Ok(value)) if own == value
                    )
            })
        })
    }
}

/// Runs mastercomfig's cfgs like TF2 does, aliases first. The player's cfgs
/// are skipped, apart from the preset and modules they chose.
#[derive(Clone)]
struct Run<'a> {
    scripts: &'a ComfigScripts,
    hook: &'a [u8],
    modules: &'a [u8],
    aliases: BTreeMap<String, Vec<u8>>,
    values: BTreeMap<String, String>,
    left: usize,
}

impl Run<'_> {
    fn text(&mut self, text: &[u8], depth: usize) {
        if depth > MAX_SCRIPT_DEPTH {
            return;
        }
        for command in line_commands(text) {
            if self.left == 0 {
                return;
            }
            self.left -= 1;
            let parts = tokens(&String::from_utf8_lossy(command));
            let Some(name) = parts.first().map(|name| name.to_ascii_lowercase()) else {
                continue;
            };
            match (name.as_str(), parts.get(1)) {
                ("alias", Some(alias)) => {
                    self.aliases.insert(
                        alias.to_ascii_lowercase(),
                        parts[2..].join(" ").into_bytes(),
                    );
                }
                ("exec", Some(target)) => {
                    let target = target.replace('\\', "/").to_ascii_lowercase();
                    let scripts = self.scripts;
                    let file = match stem(&target).unwrap_or(&target) {
                        "overrides/setup_hook" => Some(self.hook),
                        "overrides/modules" => Some(self.modules),
                        cfg => scripts
                            .files
                            .get(&format!("cfg/{cfg}.cfg"))
                            .map(Vec::as_slice),
                    };
                    self.text(file.unwrap_or_default(), depth + 1);
                }
                (_, value) => {
                    if let Some(body) = self.aliases.get(&name).cloned() {
                        self.text(&body, depth + 1);
                    } else if let (Some(value), 2) = (value, parts.len()) {
                        self.values.insert(name, value.clone());
                    }
                }
            }
        }
    }
}

/// The cfgs of the mastercomfig packages in a profile, and whether they load it.
fn installed_scripts(
    profiles_dir: &Path,
    manifest: &ProfileManifest,
) -> Result<(ComfigScripts, bool), ProfileError> {
    let mut scripts = ComfigScripts::default();
    let mut loader = false;
    for file in manifest.files.iter().filter(|file| is_package(&file.path)) {
        let source = manifest_source_path(profiles_dir, &manifest.id, file)?;
        let files = scripts_in_file(&source)?;
        loader |= file.path == BASE_VPK && is_comfig_loader(&files);
        scripts.add(&files);
    }
    Ok((scripts, loader))
}

fn is_package_cfg(path: &str) -> bool {
    path.starts_with("cfg/") && path.ends_with(".cfg")
}

fn scripts_in_bytes(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    crate::vpk::read_vpk_dir_bytes_filtered(bytes, &is_package_cfg)
        .map(|archive| archive.files)
        .map_err(|err| io(err.message()))
}

fn scripts_in_file(path: &Path) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    crate::vpk::read_vpk_dir_file_filtered_bounded(
        path,
        &is_package_cfg,
        MAX_CFG_BYTES as u64,
        MAX_PACKAGE_CFG_BYTES,
    )
    .map(|archive| archive.files)
    .map_err(|err| io(err.message()))
}

/// `name "value"` lines of a `config.cfg`.
fn config_value(line: &str) -> Option<(String, String)> {
    let parts = tokens(line);
    let [name, value] = parts.as_slice() else {
        return None;
    };
    Some((name.to_ascii_lowercase(), value.clone()))
}

/// Whether this names a setting that may be remembered. Commands such as
/// `exec name` look the same in a cfg, and passwords stay out of the record.
fn is_setting(name: &str) -> bool {
    const COMMANDS: [&str; 12] = [
        "alias",
        "bind",
        "connect",
        "echo",
        "exec",
        "execifexists",
        "execwithwhitelist",
        "incrementvar",
        "toggle",
        "unbind",
        "unbindall",
        "wait",
    ];
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        && !COMMANDS.contains(&name.to_ascii_lowercase().as_str())
        && !is_credential(name)
}

/// Every setting of a `config.cfg`, without passwords.
fn settings(config: &[u8]) -> BTreeMap<String, String> {
    String::from_utf8_lossy(config)
        .lines()
        .filter_map(config_value)
        .filter(|(name, _)| is_setting(name))
        .collect()
}

/// What a profile keeps from the move to mastercomfig, to undo mastercomfig's
/// settings when it leaves.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeforeComfig {
    /// The settings `config.cfg` held then. TF2 leaves out those at its default.
    settings: BTreeMap<String, String>,
    /// What mastercomfig set last, up to the `config.cfg` in `seen`.
    applied: Applied,
    /// Digest of the settings `config.cfg` had when `applied` was last updated.
    seen: String,
}

impl BeforeComfig {
    fn new(config: &[u8]) -> Self {
        let settings = settings(config);
        Self {
            seen: Self::digest(&settings),
            settings,
            applied: Applied::default(),
        }
    }

    fn digest(settings: &BTreeMap<String, String>) -> String {
        sha256_hex(format!("{settings:?}").as_bytes())
    }

    /// TF2 saves `config.cfg` when it quits, so a changed one means that
    /// mastercomfig ran with this preset and these modules. What it set in an
    /// earlier session stays in `config.cfg` until something else sets it.
    fn update(&mut self, config: &[u8], applied: impl FnOnce() -> Applied) {
        let seen = Self::digest(&settings(config));
        if self.seen != seen {
            self.applied.0.extend(applied().0);
            self.seen = seen;
        }
    }

    /// `config.cfg` without mastercomfig's values: back to what the profile had,
    /// or without the line, which is TF2's default. A line that is gone comes
    /// back too. Any other value was changed since, so it stays.
    fn restore(&self, config: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(config.len());
        let end = if config.windows(2).any(|pair| pair == b"\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        for line in config.split_inclusive(|byte| *byte == b'\n') {
            let ours = config_value(&String::from_utf8_lossy(line))
                .filter(|(name, value)| self.applied.sets(name, value));
            match ours.map(|(name, value)| (self.settings.get(&name), name, value)) {
                Some((Some(own), name, value)) if *own != value => {
                    out.extend_from_slice(format!("{name} \"{own}\"{end}").as_bytes());
                }
                Some((None, ..)) => {}
                _ => out.extend_from_slice(line),
            }
        }
        let held = settings(config);
        for (name, own) in &self.settings {
            if self.applied.0.contains_key(name) && !held.contains_key(name) {
                if !out.is_empty() && !out.ends_with(b"\n") {
                    out.extend_from_slice(end.as_bytes());
                }
                out.extend_from_slice(format!("{name} \"{own}\"{end}").as_bytes());
            }
        }
        out
    }

    /// Read from a manifest, where one of another shape counts as none.
    pub(crate) fn read<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Self>, D::Error> {
        let value = serde_json::Value::deserialize(from)?;
        Ok(serde_json::from_value(value).ok())
    }

    /// Whether everything it can write is a plain setting, for a record that
    /// came with someone else's profile.
    pub(crate) fn is_plain(&self) -> bool {
        self.applied.0.keys().all(|name| is_setting(name))
            && self.settings.iter().all(|(name, value)| {
                let line = format!("{name} \"{value}\"");
                is_setting(name)
                    && !line.contains(['\n', '\r'])
                    && config_value(&line).as_ref() == Some(&(name.clone(), value.clone()))
                    && crate::archive::validate_imported_cfg(CONFIG_CFG, line.as_bytes()).is_ok()
            })
    }
}

/// What the profile keeps for leaving mastercomfig, up to now. Whatever changes
/// the preset, the modules or the packages saves it along, because the next
/// `config.cfg` is the work of the new ones. A damaged package or `config.cfg`
/// leaves the record as it was, so the save that replaces it still works.
pub(crate) fn before_comfig_now(
    profiles_dir: &Path,
    tf2_root: &Path,
    manifest: &ProfileManifest,
    active: bool,
) -> Option<BeforeComfig> {
    updated_record(profiles_dir, tf2_root, manifest, active)
        .unwrap_or_else(|_| manifest.before_comfig.clone())
}

/// Whether what TF2 runs with mastercomfig changes along with this file.
pub(crate) fn decides_settings(path: &str) -> bool {
    is_package(path)
        || [SETUP_HOOK, MODULES_CFG]
            .iter()
            .any(|cfg| path.eq_ignore_ascii_case(cfg))
}

fn updated_record(
    profiles_dir: &Path,
    tf2_root: &Path,
    manifest: &ProfileManifest,
    active: bool,
) -> Result<Option<BeforeComfig>, ProfileError> {
    let Some(mut before) = manifest.before_comfig.clone() else {
        return Ok(None);
    };
    let read_saved = |path: &str| -> Result<Vec<u8>, ProfileError> {
        let Some(file) = manifest.files.iter().find(|file| file.path == path) else {
            return Ok(Vec::new());
        };
        let source = manifest_source_path(profiles_dir, &manifest.id, file)?;
        read_small_file_bounded(&source, MAX_CFG_BYTES).map_err(io)
    };
    let read_live = |path: &str| -> Result<Vec<u8>, ProfileError> {
        let live = tf2_root.join(path);
        if fs::symlink_metadata(&live).is_err() {
            return Ok(Vec::new());
        }
        validate_file_within(tf2_root, &live).map_err(io)?;
        read_small_file_bounded(&live, MAX_CFG_BYTES).map_err(io)
    };
    // TF2 may have written it since the profile was last saved.
    let config = if active && fs::symlink_metadata(tf2_root.join(CONFIG_CFG)).is_ok() {
        read_live(CONFIG_CFG)?
    } else {
        read_saved(CONFIG_CFG)?
    };
    if before.seen == BeforeComfig::digest(&settings(&config)) {
        return Ok(Some(before));
    }
    let (scripts, _) = installed_scripts(profiles_dir, manifest)?;
    let mut applied = scripts.applied(&read_saved(SETUP_HOOK)?, &read_saved(MODULES_CFG)?);
    if active {
        // A file changed outside execs: TF2 may have run before that, after it
        // or both, so the values of either count. A package that can't be read
        // is left out.
        let mut scripts = ComfigScripts::default();
        for file in manifest.files.iter().filter(|file| is_package(&file.path)) {
            let live = tf2_root.join(&file.path);
            if validate_file_within(tf2_root, &live).is_ok() {
                if let Ok(files) = scripts_in_file(&live) {
                    scripts.add(&files);
                }
            }
        }
        let live = scripts.applied(&read_live(SETUP_HOOK)?, &read_live(MODULES_CFG)?);
        for (name, values) in live.0 {
            applied.0.entry(name).or_default().extend(values);
        }
    }
    before.update(&config, || applied);
    Ok(Some(before))
}

/// Settings that decide the picture, for a profile that never had other values.
fn is_graphics(name: &str) -> bool {
    [
        "mat_",
        "r_",
        "lod_",
        "props_",
        "pyro_",
        "cl_ragdoll",
        "cl_detail",
        "cl_phys_props",
        "cl_burninggibs",
        "violence_",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
        || matches!(
            name,
            "mp_decals"
                | "muzzleflash_light"
                | "glow_outline_effect_enable"
                | "tf_particles_disable_weather"
        )
}

/// `config.cfg` without mastercomfig's graphics, for a profile that doesn't know
/// what it had before.
fn without_comfig_graphics(config: &[u8], applied: &Applied) -> Vec<u8> {
    config
        .split_inclusive(|byte| *byte == b'\n')
        .filter(|line| {
            config_value(&String::from_utf8_lossy(line)).is_none_or(|(name, value)| {
                !is_graphics(&name) || is_managed_cvar(&name) || !applied.sets(&name, &value)
            })
        })
        .flatten()
        .copied()
        .collect()
}

struct MovedCfgs {
    cfgs: Cfgs,
    /// Old and new `exec` targets.
    moved: Vec<(String, String)>,
}

/// Every cfg of the profile after its startup and managed cfgs moved from one
/// folder of `tf/cfg` to the other. What already sat at a destination ran
/// nothing, so it goes to `unused/` there instead of waking up.
fn move_cfgs(cfgs: &Cfgs, to_comfig: bool) -> Result<MovedCfgs, ProfileError> {
    let (from, to) = if to_comfig {
        ("", "overrides/")
    } else {
        ("overrides/", "")
    };
    let only: &[&str] = if to_comfig { &COMFIG_ONLY } else { &[] };
    let unused = format!("{to}unused/");
    let mut places: BTreeMap<String, String> = BTreeMap::new();
    let mut same = BTreeSet::new();
    let mut moved = Vec::new();
    for (path, bytes) in cfgs {
        if let Some(stem) = moving_stem(path, from, &[]) {
            places.insert(path.clone(), cfg_path(to, stem));
            moved.push((format!("{from}{stem}"), format!("{to}{stem}")));
        } else if let Some(stem) = moving_stem(path, to, only) {
            if cfgs.get(&cfg_path(from, stem)) == Some(bytes) {
                same.insert(path.clone());
                continue;
            }
            places.insert(path.clone(), cfg_path(&unused, stem));
            // Under mastercomfig, `exec scout` runs its own scout.cfg.
            if to_comfig || known(&STARTUP, stem).is_none() {
                moved.push((format!("{to}{stem}"), format!("{unused}{stem}")));
            }
        }
    }
    if !to_comfig {
        for path in [SETUP_HOOK, MODULES_CFG] {
            same.insert(path.to_string());
        }
        for path in cfgs.keys() {
            let Some(stem) = moving_stem(path, "overrides/unused/", &COMFIG_ONLY) else {
                continue;
            };
            let home = cfg_path("overrides/", stem);
            if !cfgs.contains_key(&home) || places.contains_key(&home) || same.contains(&home) {
                places.insert(path.clone(), home);
                moved.push((
                    format!("overrides/unused/{stem}"),
                    format!("overrides/{stem}"),
                ));
            }
        }
    }
    let mut next = Cfgs::new();
    for (path, bytes) in cfgs {
        if same.contains(path) {
            continue;
        }
        let place = places.get(path).unwrap_or(path);
        let taken = next.insert(place.clone(), follow_execs(bytes, &moved));
        if taken.is_some() {
            return Err(refused(format!(
                "{place} is in the way. Move or delete it in Files first."
            )));
        }
    }
    Ok(MovedCfgs { cfgs: next, moved })
}

fn short(path: &str) -> &str {
    path.strip_prefix("tf/cfg/").unwrap_or(path)
}

/// Commands that stop working or change without mastercomfig.
fn refuse_comfig_only_settings(cfgs: &Cfgs, scripts: &ComfigScripts) -> Result<(), ProfileError> {
    for name in COMFIG_ONLY {
        let path = cfg_path("overrides/", name);
        let Some(text) = cfgs.get(&path) else {
            continue;
        };
        let mut own = false;
        each_command(text, &mut |parts| {
            let choice = parts.len() == 1 && parts[0].contains('=');
            own |= match name {
                "setup_hook" => !(choice && parts[0].starts_with("preset=")),
                "modules" => !choice,
                _ => true,
            };
        });
        if own {
            return Err(refused(format!(
                "{} has your own commands, and only mastercomfig runs that file. Move them to overrides/autoexec.cfg in Files first.",
                short(&path)
            )));
        }
    }
    let read = cfgs.iter().filter(|(path, _)| {
        !path.contains("/unused/")
            && moving_stem(path, "overrides/", &COMFIG_ONLY)
                .is_none_or(|stem| !COMFIG_ONLY.contains(&stem))
            // Hidden by mastercomfig's own.
            && moving_stem(path, "", &[]).is_none()
    });
    let mut used: BTreeMap<String, &str> = BTreeMap::new();
    let mut defined: BTreeMap<String, &str> = BTreeMap::new();
    for (path, text) in read {
        each_command(text, &mut |parts| {
            let name = parts[0].to_ascii_lowercase();
            if name == "alias" {
                if let Some(alias) = parts.get(1) {
                    defined.entry(alias.to_ascii_lowercase()).or_insert(path);
                }
            } else {
                used.entry(name).or_insert(path);
            }
        });
    }
    // An alias of the player's own that they also run is theirs, whatever its name.
    let missing =
        scripts
            .aliases
            .iter()
            .find_map(|alias| match (used.get(alias), defined.get(alias)) {
                (Some(path), None) | (None, Some(path)) => Some((alias, short(path))),
                _ => None,
            });
    match missing {
        Some((alias, "config.cfg")) => Err(refused(format!(
            "One of your binds runs “{alias}”, which only mastercomfig has. Change it in Binds first."
        ))),
        Some((alias, path)) => Err(refused(format!(
            "{path} uses “{alias}”, which only mastercomfig has. Take it out in Files first."
        ))),
        None => Ok(()),
    }
}

/// Cfgs of installed packs that would start, stop or hide others with the move.
fn refuse_pack_cfgs(tf2_root: &Path, to_comfig: bool) -> Result<(), ProfileError> {
    let startup = STARTUP.map(|name| format!("cfg/{name}.cfg"));
    let mut comfig_runs = Vec::new();
    for name in STARTUP.iter().chain(&COMFIG_ONLY) {
        comfig_runs.push(format!("cfg/overrides/{name}.cfg"));
        comfig_runs.push(format!("cfg/app/{name}.cfg"));
    }
    let watched: Vec<&String> = startup.iter().chain(&comfig_runs).collect();
    for path in comfig_runs
        .iter()
        .filter(|path| path.starts_with("cfg/app/"))
    {
        let file = tf2_root.join("tf").join(path);
        if read_small_file_bounded(&file, MAX_CFG_BYTES).is_ok_and(|text| has_commands(&text)) {
            return Err(refused(format!(
                "tf/{path} in TF2's folder only runs with mastercomfig. Delete it or move it away first."
            )));
        }
    }
    for (pack, file) in pack_cfgs(tf2_root, &watched)? {
        if comfig_runs.contains(&file) {
            return Err(refused(format!(
                "“{pack}” has its own {file}, which only runs with mastercomfig. Remove that pack first."
            )));
        }
        let after_base = pack.to_ascii_lowercase().as_str() > "mastercomfig-base.vpk";
        if after_base || file == startup[0] {
            return Err(refused(format!(
                "“{pack}” has its own {file}, which {} mastercomfig. Remove that pack first.",
                if to_comfig {
                    "would clash with"
                } else {
                    "would take over without"
                }
            )));
        }
    }
    Ok(())
}

/// Which of the watched cfgs each mounted pack holds, except mastercomfig's.
fn pack_cfgs(tf2_root: &Path, watched: &[&String]) -> Result<Vec<(String, String)>, ProfileError> {
    let custom = tf2_root.join("tf/custom");
    match fs::symlink_metadata(&custom) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        _ => validate_dir_within(tf2_root, &custom).map_err(io)?,
    }
    let mut found = Vec::new();
    for (count, entry) in fs::read_dir(&custom).map_err(io)?.enumerate() {
        if count >= MAX_CUSTOM_ENTRIES {
            return Err(io("Too many custom entries to inspect."));
        }
        let entry = entry.map_err(io)?;
        let pack = entry
            .file_name()
            .into_string()
            .map_err(|_| ProfileError::InvalidPath)?;
        let rel = format!("tf/custom/{pack}");
        if pack.starts_with('.')
            || rel.eq_ignore_ascii_case(BASE_VPK)
            || addon_from_rel_path(&rel).is_some()
            || crate::surface::is_stock_custom_entry(&rel)
            || crate::surface::is_global_custom_file(&rel)
        {
            continue;
        }
        let path = entry.path();
        let kind = entry.file_type().map_err(io)?;
        if kind.is_dir() {
            validate_dir_within(tf2_root, &path).map_err(io)?;
            for file in watched {
                if path.join(file).exists() {
                    found.push((pack.clone(), file.to_string()));
                }
            }
        } else if pack.to_ascii_lowercase().ends_with(".vpk") && is_vpk(tf2_root, &path)? {
            let members = crate::vpk::list_vpk_member_paths_filtered(
                &path,
                &|member| watched.iter().any(|file| member.eq_ignore_ascii_case(file)),
                watched.len(),
            )
            .map_err(|err| io(err.message()))?;
            found.extend(
                members
                    .into_iter()
                    .map(|member| (pack.clone(), member.to_ascii_lowercase())),
            );
        }
    }
    found.sort();
    Ok(found)
}

/// Old profiles can hold `.vpk` files that aren't VPKs; TF2 ignores those.
fn is_vpk(tf2_root: &Path, path: &Path) -> Result<bool, ProfileError> {
    validate_file_within(tf2_root, path).map_err(io)?;
    let mut signature = [0; 4];
    let read = fs::File::open(path)
        .and_then(|mut file| file.read(&mut signature))
        .map_err(io)?;
    Ok(read == 4 && signature == [0x34, 0x12, 0xaa, 0x55])
}

fn is_own_cfg(path: &str) -> bool {
    path.starts_with("tf/cfg/")
        && stem(path).is_some()
        && !crate::surface::is_protected_stock_cfg_path(path)
}

fn is_package(path: &str) -> bool {
    path == BASE_VPK || addon_from_rel_path(path).is_some()
}

fn read_cfgs(profiles_dir: &Path, manifest: &ProfileManifest) -> Result<Cfgs, ProfileError> {
    manifest
        .files
        .iter()
        .filter(|file| is_own_cfg(&file.path))
        .map(|file| {
            let source = manifest_source_path(profiles_dir, &manifest.id, file)?;
            let bytes = read_small_file_bounded(&source, MAX_CFG_BYTES).map_err(io)?;
            Ok((file.path.clone(), bytes))
        })
        .collect()
}

/// The active profile, holding what is installed right now.
fn current_profile(context: &MoveContext<'_>) -> Result<ProfileManifest, ProfileError> {
    refuse_if_running_among(context.running)?;
    let absorbed = absorb_owned_to(
        context.profiles_dir,
        context.tf2_root,
        context.running,
        context.absorb.clone(),
    )?;
    if !absorbed.delta.cfgs_missing.is_empty() {
        return Err(refused(
            "Some of this profile's cfgs are missing in TF2's folder. Answer that question first.",
        ));
    }
    let id = absorbed
        .library
        .active_profile_id
        .ok_or_else(|| refused("Save or switch to a profile first."))?;
    load_manifest(context.profiles_dir, &id)
}

/// The cfgs and launch options a move changes, and nothing it doesn't. The
/// files only mastercomfig uses are left out: changing a preset or a module
/// must not take Undo away. Neither must a setting that was changed and undone,
/// so the cfgs the panels write count by what they do.
fn revision(profiles_dir: &Path, manifest: &ProfileManifest) -> String {
    let mut own = BTreeMap::new();
    let mut written = BTreeMap::new();
    let mut idle = Vec::new();
    for file in &manifest.files {
        if !is_own_cfg(&file.path) || [SETUP_HOOK, MODULES_CFG].contains(&&*file.path) {
            continue;
        }
        let name = stem(&file.path).and_then(|path| path.rsplit('/').next());
        let text = match name {
            Some("execs_binds" | "execs_gameplay" | "autoexec") => {
                cfg_text(profiles_dir, manifest, file)
            }
            _ => None,
        };
        match text {
            Some(text) if name == Some("autoexec") => {
                own.insert(&*file.path, text);
            }
            Some(text) => {
                let effect = CfgEffect::of(&text);
                if effect == CfgEffect::default() {
                    idle.extend(name.map(str::to_string));
                } else {
                    written.insert(&*file.path, effect);
                }
            }
            None => {
                own.insert(&*file.path, file.sha256.clone());
            }
        }
    }
    // The line that runs an empty file comes with the file and stays after an
    // undo. An autoexec with nothing else is one the app made for it.
    own.retain(|path, text| {
        if !path.ends_with("/autoexec.cfg") {
            return true;
        }
        let kept: Vec<&str> = text
            .lines()
            .map(str::trim_end)
            .filter(|line| !runs_an_idle_cfg(line, &manifest.files, &idle))
            .collect();
        *text = kept.join("\n");
        !text.trim().is_empty()
    });
    sha256_hex(format!("{own:?}{written:?}{:?}", manifest.launch_options).as_bytes())
}

fn cfg_text(profiles_dir: &Path, manifest: &ProfileManifest, file: &ProfileFile) -> Option<String> {
    let source = manifest_source_path(profiles_dir, &manifest.id, file).ok()?;
    String::from_utf8(read_small_file_bounded(&source, MAX_CFG_BYTES).ok()?).ok()
}

fn runs_an_idle_cfg(line: &str, files: &[ProfileFile], idle: &[String]) -> bool {
    let words = tokens(line);
    let [exec, target] = &words[..] else {
        return false;
    };
    let target = target.strip_suffix(".cfg").unwrap_or(target);
    let name = target.rsplit('/').next().unwrap_or(target);
    let missing = || {
        let path = format!("tf/cfg/{target}.cfg");
        !files.iter().any(|file| file.path == path)
    };
    exec == "exec"
        && line.ends_with("// execs:managed")
        && matches!(name, "execs_binds" | "execs_gameplay")
        && (idle.iter().any(|idle| idle == name) || missing())
}

/// What a cfg written by the panels does. The last line for a setting or a key
/// counts, wherever it is; whatever else is in the file is the player's own and
/// counts as it is.
#[derive(Debug, Default, PartialEq, Eq)]
struct CfgEffect {
    settings: BTreeMap<String, String>,
    own_lines: Vec<String>,
}

impl CfgEffect {
    fn of(text: &str) -> Self {
        let mut effect = Self::default();
        for line in text.lines().map(str::trim) {
            let is_header =
                line.starts_with("// execs binds") || line.starts_with("// execs gameplay");
            if line.is_empty() || is_header {
                continue;
            }
            match managed_line(line) {
                Some((name, value)) => {
                    effect.settings.insert(name, value);
                }
                None => effect.own_lines.push(line.to_string()),
            }
        }
        effect
    }
}

/// One setting or one bind, alone on its line.
fn managed_line(line: &str) -> Option<(String, String)> {
    let command = commands(line.as_bytes()).next()?;
    let comment = line.get(command.len()..)?.trim();
    match &tokens(line)[..] {
        [bind, key, does] if bind == "bind" && matches!(comment, "" | "// execs:custom-bind") => {
            Some((
                format!("bind {}", key.to_ascii_lowercase()),
                format!("{does}{comment}"),
            ))
        }
        [name, value] if comment.is_empty() && is_managed_cvar(name) => {
            Some((name.to_ascii_lowercase(), value.clone()))
        }
        _ => None,
    }
}

struct Plan {
    puts: Vec<(String, Vec<u8>)>,
    removes: Vec<String>,
    launch_options: String,
    release: Option<ComfigRelease>,
    before: Option<BeforeComfig>,
}

impl Plan {
    fn new(old: &Cfgs, new: Cfgs, launch_options: String) -> Self {
        Self {
            removes: old
                .keys()
                .filter(|path| !new.contains_key(*path))
                .cloned()
                .collect(),
            puts: new
                .into_iter()
                .filter(|(path, bytes)| old.get(path) != Some(bytes))
                .collect(),
            launch_options,
            release: None,
            before: None,
        }
    }
}

/// The live cfgs still are the ones the plan was made from, and nothing
/// unknown sits where one is about to go.
fn refuse_live_changes(
    tf2_root: &Path,
    manifest: &ProfileManifest,
    plan: &Plan,
) -> Result<(), ProfileError> {
    let changed = || refused("TF2's cfgs changed just now. Try again.");
    let touched: BTreeSet<&str> = plan
        .puts
        .iter()
        .map(|(path, _)| path.as_str())
        .chain(plan.removes.iter().map(String::as_str))
        .collect();
    for path in touched {
        let live = tf2_root.join(path);
        let saved = manifest.files.iter().find(|file| file.path == path);
        match (fs::symlink_metadata(&live), saved) {
            (Err(err), None) if err.kind() == std::io::ErrorKind::NotFound => {}
            // Steam Cloud can hold the only copy.
            (Err(err), Some(_))
                if err.kind() == std::io::ErrorKind::NotFound && path == CONFIG_CFG => {}
            (Ok(_), Some(saved)) => {
                validate_file_within(tf2_root, &live).map_err(io)?;
                if crate::hash::sha256_file(&live).map_err(io)? != saved.sha256 {
                    return Err(changed());
                }
            }
            (Ok(_), None) if path == BASE_VPK => {}
            _ => return Err(changed()),
        }
    }
    Ok(())
}

fn commit(
    context: &MoveContext<'_>,
    manifest: &ProfileManifest,
    plan: Plan,
) -> Result<ProfileManifest, ProfileError> {
    let puts: Vec<(String, FileSource<'_>)> = plan
        .puts
        .iter()
        .map(|(path, bytes)| (path.clone(), FileSource::Bytes(bytes)))
        .collect();
    let config = plan
        .puts
        .iter()
        .find(|(path, _)| path == CONFIG_CFG)
        .map(|(_, bytes)| bytes);
    let committed = mutate_profile_files_checked_to(
        context.profiles_dir,
        context.tf2_root,
        &manifest.id,
        &puts,
        &plan.removes,
        ProfileLiveProjection::MirrorIfActive,
        context.running,
        |next| {
            if next.launch_options != plan.launch_options {
                next.launch_options.clone_from(&plan.launch_options);
                next.launch_sync_pending = true;
            }
            if let Some(release) = &plan.release {
                if !release.matches_files(&next.files) {
                    return Err(io(
                        "The mastercomfig release does not match the downloaded packages.",
                    ));
                }
            }
            next.comfig_release.clone_from(&plan.release);
            next.before_comfig.clone_from(&plan.before);
            next.cloud_sync_pending |= config.is_some();
            Ok(())
        },
        Some(&|| refuse_live_changes(context.tf2_root, manifest, &plan)),
    )?;
    let Some(config) = config else {
        return Ok(committed);
    };
    sync_config_cloud(
        context.profiles_dir,
        context.tf2_root,
        &manifest.id,
        config,
        context.absorb.steam_roots,
    );
    // TF2 may have started since. That doesn't take the move back.
    Ok(load_manifest(context.profiles_dir, &manifest.id).unwrap_or(committed))
}

/// Save the restore point, then commit. A move that did not happen takes its
/// restore point with it, and one that did replaces the point of the last time.
fn save_and_commit(
    context: &MoveContext<'_>,
    manifest: &ProfileManifest,
    label: &str,
    plan: Plan,
) -> Result<ComfigMove, ProfileError> {
    let restore_point = create_automatic_restore_point(
        context.profiles_dir,
        context.data_dir,
        context.tf2_root,
        &manifest.id,
        label,
    )?;
    match commit(context, manifest, plan) {
        Ok(next) => {
            replace_automatic_points(context.data_dir, &restore_point);
            Ok(ComfigMove {
                revision: revision(context.profiles_dir, &next),
                detail: detail_from_manifest(context.profiles_dir, &next)?,
                restore_point,
            })
        }
        Err(err) => {
            if profile_mutation_status_to(context.profiles_dir, context.tf2_root)
                == Ok(ProfileMutationRecoveryState::Clean)
            {
                let _ = remove_point_files(context.data_dir, &restore_point.id);
            }
            Err(err)
        }
    }
}

/// The cfgs an unknown mastercomfig runs can't be told from leftovers.
fn refuse_unknown_comfig(files: &[ProfileFile]) -> Result<(), ProfileError> {
    if files.iter().any(|file| file.path == BASE_VPK) {
        return Err(refused(
            "execs doesn't know this profile's version of mastercomfig, so it can't move its cfgs.",
        ));
    }
    Ok(())
}

/// The packages a move needs: the base, and the addons the profile already holds.
pub fn packages_to_move(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<Vec<String>, ProfileError> {
    let state = read_comfig_state_from(profiles_dir, tf2_root, profile_id)?;
    if state.supported_loader {
        return Err(refused("This profile already uses mastercomfig."));
    }
    refuse_unknown_comfig(&load_manifest(profiles_dir, profile_id)?.files)?;
    Ok(official_package_rel_paths(&state.addons))
}

pub fn move_to_comfig_to(
    context: &MoveContext<'_>,
    preset: ComfigPreset,
    packages: &[(String, Vec<u8>)],
    release: &ComfigRelease,
) -> Result<ComfigMove, ProfileError> {
    let manifest = current_profile(context)?;
    if cfg_layer_from_manifest(context.profiles_dir, &manifest)? == CfgLayer::Comfig {
        return Err(refused("This profile already uses mastercomfig."));
    }
    refuse_unknown_comfig(&manifest.files)?;
    let mut scripts = ComfigScripts::default();
    let mut loader = false;
    for (path, bytes) in packages {
        let files = scripts_in_bytes(bytes)?;
        loader |= path == BASE_VPK && is_comfig_loader(&files);
        scripts.add(&files);
    }
    if !loader {
        return Err(io("This mastercomfig release can't be used."));
    }
    refuse_pack_cfgs(context.tf2_root, true)?;

    let cfgs = read_cfgs(context.profiles_dir, &manifest)?;
    let MovedCfgs {
        cfgs: mut next,
        moved,
    } = move_cfgs(&cfgs, true)?;
    if let Some(path) = next.keys().find(|path| {
        path.strip_prefix("tf/")
            .is_some_and(|path| scripts.files.contains_key(&path.to_ascii_lowercase()))
    }) {
        return Err(refused(format!(
            "mastercomfig has its own {}, which would run instead of yours. Rename yours in Files first.",
            short(path)
        )));
    }
    next.insert(
        SETUP_HOOK.to_string(),
        serialize_setup_hook(preset, None).into_bytes(),
    );
    let before = cfgs.get(CONFIG_CFG).map(Vec::as_slice).unwrap_or_default();
    let launch = follow_execs(manifest.launch_options.as_bytes(), &moved);
    let mut plan = Plan::new(&cfgs, next, String::from_utf8(launch).map_err(io)?);
    plan.puts.extend(
        packages
            .iter()
            .filter(|(path, bytes)| {
                let hash = sha256_hex(bytes);
                !manifest
                    .files
                    .iter()
                    .any(|file| file.path == *path && file.sha256 == hash)
            })
            .cloned(),
    );
    plan.release = Some(release.clone());
    plan.before = Some(BeforeComfig::new(before));
    save_and_commit(context, &manifest, BEFORE_MOVE, plan)
}

pub fn leave_comfig_to(context: &MoveContext<'_>) -> Result<ComfigMove, ProfileError> {
    let manifest = current_profile(context)?;
    leave(context, &manifest).map_err(|err| match err {
        // The setup from before may still be there, whole.
        ProfileError::ComfigMoveRefused(message)
            if has_point(context.data_dir, &manifest.id, BEFORE_MOVE) =>
        {
            refused(format!(
                "{message} Or restore “{BEFORE_MOVE}” from the restore points."
            ))
        }
        err => err,
    })
}

fn has_point(data_dir: &Path, profile_id: &str, label: &str) -> bool {
    list_restore_points(data_dir).is_ok_and(|list| {
        list.points
            .iter()
            .any(|point| point.profile_id == profile_id && point.label.as_deref() == Some(label))
    })
}

fn leave(
    context: &MoveContext<'_>,
    manifest: &ProfileManifest,
) -> Result<ComfigMove, ProfileError> {
    if cfg_layer_from_manifest(context.profiles_dir, manifest)? != CfgLayer::Comfig {
        refuse_unknown_comfig(&manifest.files)?;
        return Err(refused("This profile doesn't use mastercomfig."));
    }
    let (scripts, loader) = installed_scripts(context.profiles_dir, manifest)?;
    if !loader {
        return Err(refused(
            "Another pack in this profile loads mastercomfig. Remove that pack instead.",
        ));
    }
    refuse_pack_cfgs(context.tf2_root, false)?;

    let cfgs = read_cfgs(context.profiles_dir, manifest)?;
    refuse_comfig_only_settings(&cfgs, &scripts)?;
    let MovedCfgs {
        cfgs: mut next,
        moved,
    } = move_cfgs(&cfgs, false)?;
    if let Some(config) = next.get_mut(CONFIG_CFG) {
        let chosen = |path: &str| cfgs.get(path).map(Vec::as_slice).unwrap_or_default();
        let (hook, modules) = (chosen(SETUP_HOOK), chosen(MODULES_CFG));
        *config = match manifest.before_comfig.clone() {
            Some(mut before) => {
                before.update(config, || scripts.applied(hook, modules));
                before.restore(config)
            }
            None => without_comfig_graphics(config, &scripts.last_applied(config, hook, modules)),
        };
    }
    let launch = follow_execs(manifest.launch_options.as_bytes(), &moved);
    let mut plan = Plan::new(&cfgs, next, String::from_utf8(launch).map_err(io)?);
    let packages = manifest.files.iter().filter(|file| is_package(&file.path));
    plan.removes.extend(packages.map(|file| file.path.clone()));
    save_and_commit(context, manifest, BEFORE_LEAVE, plan)
}

/// Put the active profile's cfgs, launch options and mastercomfig packages back
/// byte for byte as its restore point has them. Everything a move leaves alone,
/// such as a HUD chosen since, stays.
pub fn undo_comfig_move_to(
    context: &MoveContext<'_>,
    restore_point_id: &str,
    expected_revision: &str,
) -> Result<ProfileDetail, ProfileError> {
    let manifest = current_profile(context)?;
    let restores = |path: &str| is_own_cfg(path) || is_package(path);
    let (point, saved) = point_files(context.data_dir, restore_point_id, &|file| {
        restores(&file.path)
            && !manifest
                .files
                .iter()
                .any(|current| current.path == file.path && current.sha256 == file.sha256)
    })?;
    if point.profile_id != manifest.id
        || revision(context.profiles_dir, &manifest) != expected_revision
    {
        return Err(ProfileError::ComfigMoveChanged(format!(
            "This profile changed since. It's still in the restore points as “{}”.",
            point.label.as_deref().unwrap_or(&point.profile_name)
        )));
    }
    refuse_pack_cfgs(context.tf2_root, saved.paths.contains(BASE_VPK))?;
    let plan = Plan {
        removes: manifest
            .files
            .iter()
            .filter(|file| restores(&file.path) && !saved.paths.contains(&file.path))
            .map(|file| file.path.clone())
            .collect(),
        puts: saved.files,
        launch_options: saved.launch_options,
        release: saved.comfig_release,
        before: saved.before_comfig,
    };
    let next = commit(context, &manifest, plan)?;
    detail_from_manifest(context.profiles_dir, &next)
}

/// The Steam folders and Cloud copy a real move works with.
pub struct SteamPlaces {
    cloud_config: Option<PathBuf>,
}

impl SteamPlaces {
    pub fn discover() -> Self {
        Self {
            cloud_config: crate::launch::find_cloud_config(),
        }
    }

    pub fn options(&self) -> AbsorbOptions<'_> {
        AbsorbOptions {
            cloud_config: self.cloud_config.as_deref(),
            steam_roots: None,
        }
    }
}

#[cfg(test)]
#[path = "comfig_move_tests.rs"]
mod tests;
