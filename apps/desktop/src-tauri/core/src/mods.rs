//! Mods the user brings in themselves: skins, effects, sound packs — anything
//! that lives as one top-level `tf/custom` pack.
//!
//! A mod's files are ordinary profile files, so switching, export/import and
//! absorb already carry them with no special case. What this module adds is the
//! way in (installing the packs a reviewed [`crate::mod_import`] hands over),
//! the record that names the pack, the way back out, and the list of particle
//! files a mod offers the preloader.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::absorb::pack_key;
use crate::apply::{detail_from_manifest, ProfileDetail};
use crate::archive::{
    hash_regular_file_bounded_within, inspect_regular_file_within,
    read_regular_file_bounded_within, validate_imported_cfg, ArchiveLimits,
};
use crate::content_index::normalize_virtual_path;
use crate::pcf::MAX_PCF_BYTES;
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::profile::{
    exclusive_file_path, is_profile_ownable_rel_path, load_library_from, load_manifest,
    mutate_profile_files_to, portable_path_key, profiles_dir, utc_rfc3339, FileSource,
    ProfileError, ProfileFile, ProfileLiveProjection, ProfileManifest,
};
use crate::switch::{live_path, prune_empty_parents};
use crate::vpk::{
    map_vpk_entries, read_vpk_dir_bytes_filtered, read_vpk_dir_file_filtered_bounded,
    validate_vpk_dir_bytes_with_paths, validate_vpk_file, validate_vpk_file_with_paths_hashed,
    VpkError,
};

/// One pack's ceiling, and the ceiling on a whole archive: TF2 mods are held in
/// memory while read and copied.
pub const MAX_MOD_BYTES: u64 = 1024 * 1024 * 1024;
/// Deadlock addons stream through disk and hit VPK v1/v2's 4 GiB offset ceiling
/// for a single archive. Multi-VPK archives may unpack up to 8 GiB combined.
pub const DEADLOCK_MAX_MOD_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const DEADLOCK_MAX_ARCHIVE_UNPACKED_BYTES: u64 = 8 * 1024 * 1024 * 1024;

pub fn max_mod_bytes_for(game: crate::GameId) -> u64 {
    match game {
        crate::GameId::Tf2 => MAX_MOD_BYTES,
        crate::GameId::Deadlock => DEADLOCK_MAX_MOD_BYTES,
    }
}

fn format_limit_size(bytes: u64) -> String {
    const GIB: u64 = 1024 * 1024 * 1024;
    if bytes >= GIB && bytes.is_multiple_of(GIB) {
        format!("{} GB", bytes / GIB)
    } else {
        format!("{} MB", bytes / (1024 * 1024))
    }
}

/// What to tell a player whose mod is over the game's mod ceiling: its size,
/// the limit, and the manual route that still works.
pub fn oversized_mod_message_for(game: crate::GameId, size: Option<u64>) -> String {
    let limit = format_limit_size(max_mod_bytes_for(game));
    let what = match size {
        Some(size) => format!("This file is {}", crate::disk_space::readable_size(size)),
        None => "This file is larger than that".to_string(),
    };
    match game {
        crate::GameId::Tf2 => format!(
            "{what}; execs installs mods up to {limit}. To use it anyway, close TF2, extract the mod into tf/custom yourself, then choose Update profile when execs asks."
        ),
        crate::GameId::Deadlock => format!(
            "{what}; execs installs mods up to {limit}. To use it anyway, close Deadlock and place the extracted .vpk in game/citadel/addons yourself."
        ),
    }
}

/// TF2 wording wrapper for [`oversized_mod_message_for`].
pub fn oversized_mod_message(size: Option<u64>) -> String {
    oversized_mod_message_for(crate::GameId::Tf2, size)
}

const MAX_MOD_ENTRIES: usize = 20_000;

const MOD_LIMITS: ArchiveLimits = ArchiveLimits::new(MAX_MOD_ENTRIES, MAX_MOD_BYTES, MAX_MOD_BYTES);

/// Longest `tf/custom` folder name this app will mint for a mod.
const MAX_MOD_ID: usize = 48;

/// Top-level folders that make a directory a TF2 content root. `cfg` and
/// `resource` are here too: a pack that is really a HUD or a config still
/// installs, it is just named after the archive rather than after its content.
/// `media` holds TF2's startup videos, which intro-replacement mods ship.
pub const MOD_CONTENT_ROOTS: [&str; 9] = [
    "materials",
    "models",
    "sound",
    "particles",
    "scripts",
    "resource",
    "cfg",
    "maps",
    "media",
];

/// Names this app owns for itself, plus mastercomfig's. A mod may never take
/// one, so a candidate id that starts with one gets a `mod-` prefix instead of
/// a numeric suffix — bumping `execs-preloader` to `execs-preloader-2` would
/// still be squatting in our namespace.
const RESERVED_PACK_PREFIXES: [&str; 2] = ["execs-", "mastercomfig"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ModSource {
    /// A file or folder the user picked on their own disk.
    Local,
    /// A pack found in tf/custom and accepted through profile absorb.
    External,
    /// Installed from GameBanana; `url` is the mod's profile page, so the UI
    /// can always send the user back to the author.
    Gamebanana { id: u64, url: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModRecord {
    /// Stable id, unique within the profile. Imports also use it as the pack name.
    pub id: String,
    /// What the user called it — the archive, folder or GameBanana title.
    pub name: String,
    pub source: ModSource,
    /// The top-level `tf/custom` entry: `"<id>"` for a folder pack,
    /// `"<id>.vpk"` for a packed one.
    pub pack: String,
    pub files: usize,
    pub bytes: u64,
    pub installed_at: String,
    /// Original mounted pack name while bytes live below an inactive container.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inactive_pack: Option<String>,
}

/// A mod's payload, already separated from whatever container it arrived in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModContent {
    /// A single VPK, installed as `tf/custom/<id>.vpk`.
    Vpk(Vec<u8>),
    /// Loose files relative to the pack root, forward-slashed.
    Tree(Vec<(String, Vec<u8>)>),
}

/// Incremental aggregate guard for a multi-select before the caller retains
/// another prepared pack in memory. Commands should call `add` immediately
/// after parsing each individually bounded selection and before pushing it
/// into their batch.
#[derive(Debug, Default, Clone, Copy)]
pub struct ModBatchBudget {
    files: usize,
    bytes: u64,
}

impl ModBatchBudget {
    pub fn add(&mut self, content: &ModContent) -> Result<(), ProfileError> {
        let files = content.file_count();
        if files == 0 {
            return Err(ProfileError::Io("That mod has no files.".into()));
        }
        self.files = self
            .files
            .checked_add(files)
            .ok_or_else(|| ProfileError::Io("Too many mod files were selected.".into()))?;
        if self.files > MAX_MOD_ENTRIES {
            return Err(ProfileError::Io(format!(
                "The selected mods contain more than {MAX_MOD_ENTRIES} files; refusing to install them."
            )));
        }
        let bytes = content.byte_len()?;
        self.bytes = self.bytes.checked_add(bytes).ok_or_else(|| {
            ProfileError::Io("The selected mods are too large to install.".into())
        })?;
        if self.bytes > MAX_MOD_BYTES {
            return Err(ProfileError::Io(format!(
                "The selected mods are larger than {} in total; refusing to install them.",
                format_limit_size(MAX_MOD_BYTES)
            )));
        }
        Ok(())
    }
}

impl ModContent {
    fn file_count(&self) -> usize {
        match self {
            Self::Vpk(_) => 1,
            Self::Tree(entries) => entries.len(),
        }
    }

    fn byte_len(&self) -> Result<u64, ProfileError> {
        match self {
            Self::Vpk(bytes) => Ok(bytes.len() as u64),
            Self::Tree(entries) => entries.iter().try_fold(0u64, |total, (_, bytes)| {
                total.checked_add(bytes.len() as u64).ok_or_else(|| {
                    ProfileError::Io("The selected mods are too large to install.".into())
                })
            }),
        }
    }
}

/// The particle files one installed mod offers the preloader.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticleSource {
    pub mod_id: String,
    pub name: String,
    /// Bare `*.pcf` file names at the pack's `particles/` root.
    pub pcf_files: Vec<String>,
    /// A read-only plan refused this source on the current TF2 install.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
}

// ---------------------------------------------------------------------------
// Naming a mod
// ---------------------------------------------------------------------------

fn has_extension(rel: &str, ext: &str) -> bool {
    rel.rsplit('.')
        .next()
        .is_some_and(|found| found.eq_ignore_ascii_case(ext))
        && rel.contains('.')
}

/// What the UI shows: the name the user already knows, minus the container
/// extension.
pub(crate) fn display_name(name: &str) -> String {
    let trimmed = name.trim();
    let lower = trimmed.to_ascii_lowercase();
    for ext in [".zip", ".7z", ".vpk", ".rar"] {
        let Some(stem) = lower.strip_suffix(ext) else {
            continue;
        };
        // `mymod_dir.vpk` is one half of a VPK's on-disk name, not part of
        // what the mod is called.
        let stem = if ext == ".vpk" {
            stem.strip_suffix("_dir").unwrap_or(stem)
        } else {
            stem
        };
        return trimmed[..stem.len()].trim().to_string();
    }
    trimmed.to_string()
}

/// A `tf/custom` folder name from a display name: lowercased, anything that is
/// not `a-z0-9_` folded to a dash, never empty, never longer than [`MAX_MOD_ID`].
pub fn mod_id_from_name(name: &str) -> String {
    let mut id = String::new();
    let mut last_dash = true;
    for ch in display_name(name).chars() {
        let ch = ch.to_ascii_lowercase();
        if ch.is_ascii_alphanumeric() || ch == '_' {
            id.push(ch);
            last_dash = false;
        } else if !last_dash {
            id.push('-');
            last_dash = true;
        }
    }
    let id = clamp_id(id.trim_matches('-'), MAX_MOD_ID);
    if id.is_empty() {
        "mod".to_string()
    } else {
        id
    }
}

fn clamp_id(id: &str, max: usize) -> String {
    let mut clamped: String = id.chars().take(max).collect();
    while clamped.ends_with('-') {
        clamped.pop();
    }
    clamped
}

/// The pack identity two names share when the game would treat them as the
/// same pack: case-folded, disable prefix off, `.vpk` off.
fn pack_identity(name: &str) -> String {
    let lower = name.trim().to_ascii_lowercase();
    let undashed = lower.strip_prefix('-').unwrap_or(&lower);
    undashed
        .strip_suffix(".vpk")
        .unwrap_or(undashed)
        .to_string()
}

/// Every pack name a new mod must not collide with: what the profile already
/// carries (the HUD folder, the viewmodel/crosshair/hitsound packs, the
/// mastercomfig VPKs, other mods) and what is sitting in the live folder.
fn taken_pack_identities(tf2_root: &Path, manifest: &ProfileManifest) -> BTreeSet<String> {
    let mut taken: BTreeSet<String> = manifest
        .files
        .iter()
        .filter_map(|file| pack_key(&file.path))
        .map(|pack| pack_identity(&pack))
        .collect();
    if let Some(hud) = &manifest.hud {
        taken.insert(pack_identity(&hud.id));
    }
    for record in &manifest.mods {
        taken.insert(pack_identity(&record.pack));
        taken.insert(pack_identity(&record.id));
    }
    if let Ok(entries) = fs::read_dir(tf2_root.join("tf").join("custom")) {
        for entry in entries.flatten() {
            taken.insert(pack_identity(&entry.file_name().to_string_lossy()));
        }
    }
    taken
}

fn unique_mod_id(base: &str, taken: &BTreeSet<String>) -> String {
    let base = if RESERVED_PACK_PREFIXES
        .iter()
        .any(|prefix| base.starts_with(prefix))
        || base == "execs"
    {
        clamp_id(&format!("mod-{base}"), MAX_MOD_ID)
    } else {
        base.to_string()
    };
    if !taken.contains(&pack_identity(&base)) {
        return base;
    }
    for suffix in 2..1000u32 {
        let tail = format!("-{suffix}");
        let candidate = format!("{}{tail}", clamp_id(&base, MAX_MOD_ID - tail.len()));
        if !taken.contains(&pack_identity(&candidate)) {
            return candidate;
        }
    }
    // 998 packs of the same name is not a real profile; fall back to something
    // that cannot collide rather than overwriting one of them.
    format!("{}-{}", clamp_id(&base, 30), uuid_tail())
}

fn uuid_tail() -> String {
    uuid::Uuid::new_v4().to_string()[..8].to_string()
}

// ---------------------------------------------------------------------------
// Install / remove
// ---------------------------------------------------------------------------

pub fn install_mod(
    tf2_root: &Path,
    profile_id: &str,
    name: &str,
    content: ModContent,
    source: ModSource,
) -> Result<ProfileDetail, ProfileError> {
    install_mods(
        tf2_root,
        profile_id,
        vec![(name.to_string(), content)],
        source,
    )
}

/// Install every pack selected in one operation. All VPKs, paths and aggregate
/// budgets are validated before the first profile or live file is written, so
/// a bad later pack cannot leave earlier selections half-installed.
pub fn install_mods(
    tf2_root: &Path,
    profile_id: &str,
    packs: Vec<(String, ModContent)>,
    source: ModSource,
) -> Result<ProfileDetail, ProfileError> {
    install_mods_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        packs,
        source,
        live_process_names(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn install_mod_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    name: &str,
    content: ModContent,
    source: ModSource,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    install_mods_to(
        profiles_dir,
        tf2_root,
        profile_id,
        vec![(name.to_string(), content)],
        source,
        running_names,
    )
}

#[derive(Debug)]
struct PlannedMod {
    record: ModRecord,
    files: Vec<(String, Vec<u8>)>,
}

fn active_crosshair_script_targets(manifest: &ProfileManifest) -> BTreeSet<String> {
    if manifest
        .crosshair
        .as_ref()
        .is_none_or(|record| record.inactive)
    {
        return BTreeSet::new();
    }
    manifest
        .files
        .iter()
        .filter_map(|file| {
            let key = normalize_virtual_path(&file.path);
            let member = key.strip_prefix("tf/custom/execs-crosshairs/")?;
            (member.starts_with("scripts/tf_weapon_") && member.ends_with(".txt"))
                .then(|| member.to_string())
        })
        .collect()
}

fn refuse_crosshair_script_collision(
    content: &ModContent,
    targets: &BTreeSet<String>,
) -> Result<(), ProfileError> {
    let mut check = |member: &str| refuse_crosshair_script(member, targets);
    match content {
        ModContent::Vpk(bytes) => validate_vpk_dir_bytes_with_paths(bytes, &mut check).map(|_| ()),
        ModContent::Tree(entries) => entries.iter().try_for_each(|(member, _)| check(member)),
    }
    .map_err(|err| ProfileError::Io(err.message()))
}

fn refuse_crosshair_script(member: &str, targets: &BTreeSet<String>) -> Result<(), VpkError> {
    let path = normalize_virtual_path(member);
    if targets.contains(&path) {
        return Err(VpkError(format!(
            "This mod supplies {path}, which is also in the active execs-crosshairs pack. Remove or deactivate that pack before importing this mod."
        )));
    }
    Ok(())
}

/// [`refuse_crosshair_script_collision`] for a saved mod. A packed one is read
/// once from disk, and what was checked must be what the profile saved.
fn refuse_saved_crosshair_script_collision(
    profiles: &Path,
    root: &str,
    files: &[SavedModFile],
    targets: &BTreeSet<String>,
) -> Result<(), ProfileError> {
    let mut check = |member: &str| refuse_crosshair_script(member, targets);
    if let [only] = files {
        if only.path == root {
            let found = inspect_regular_file_within(profiles, &only.source, |file| {
                validate_vpk_file_with_paths_hashed(file, &mut check)
                    .map_err(|err| ProfileError::Io(err.message()))
            })?;
            return if found.0 == only.len && found.1.eq_ignore_ascii_case(&only.sha256) {
                Ok(())
            } else {
                Err(saved_mod_changed())
            };
        }
    }
    files
        .iter()
        .try_for_each(|file| check(&file.path[root.len() + 1..]))
        .map_err(|err| ProfileError::Io(err.message()))
}

fn saved_mod_changed() -> ProfileError {
    ProfileError::Io("The saved mod changed. Refresh the profile before retrying.".into())
}

/// Testable/custom-library form of [`install_mods`]. The aggregate ceiling is
/// deliberately the same as one archive: the command holds all selected packs
/// in memory at once, so applying the limit independently to each file picker
/// would make a multi-select an easy memory-exhaustion path.
#[allow(clippy::too_many_arguments)]
pub fn install_mods_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    packs: Vec<(String, ModContent)>,
    source: ModSource,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|name| name.as_ref().to_string())
        .collect();
    refuse_if_running_among(&running).map_err(ProfileError::from)?;
    if packs.is_empty() {
        return Err(ProfileError::Io("No mods were selected.".into()));
    }
    if packs.len() > MAX_MOD_ENTRIES {
        return Err(ProfileError::Io(
            "Too many mod packs were selected at once.".into(),
        ));
    }

    let manifest = load_manifest(profiles_dir, profile_id)?;
    let crosshair_scripts = active_crosshair_script_targets(&manifest);
    let mut taken = taken_pack_identities(tf2_root, &manifest);
    let mut planned = Vec::with_capacity(packs.len());
    let mut selection_budget = ModBatchBudget::default();
    let mut aggregate_paths = BTreeSet::new();

    for (name, content) in packs {
        selection_budget.add(&content)?;
        refuse_hud_mod(&content)?;
        refuse_outdated_hud_mod(&content)?;
        refuse_crosshair_script_collision(&content, &crosshair_scripts)?;

        let display = display_name(&name);
        let mut base = mod_id_from_name(&display);
        if matches!(&content, ModContent::Tree(_))
            && crate::custom_folders::is_reserved_source_folder(&base)
        {
            base = format!("mod-{base}");
        }
        let id = unique_mod_id(&base, &taken);
        taken.insert(pack_identity(&id));

        let (pack, files) = match content {
            ModContent::Vpk(bytes) => {
                let cfgs = read_vpk_dir_bytes_filtered(&bytes, &|path| has_extension(path, "cfg"))
                    .map_err(|err| ProfileError::Io(err.message()))?;
                for (path, cfg) in cfgs.files {
                    validate_imported_cfg(&format!("tf/custom/{id}.vpk/{path}"), &cfg)?;
                }
                (
                    format!("{id}.vpk"),
                    vec![(format!("tf/custom/{id}.vpk"), bytes)],
                )
            }
            ModContent::Tree(entries) => (
                id.clone(),
                entries
                    .into_iter()
                    .map(|(rel, bytes)| (format!("tf/custom/{id}/{rel}"), bytes))
                    .collect::<Vec<_>>(),
            ),
        };

        let bytes_total = files.iter().try_fold(0u64, |total, (_, bytes)| {
            total.checked_add(bytes.len() as u64).ok_or_else(|| {
                ProfileError::Io("The selected mods are too large to install.".into())
            })
        })?;
        for (rel, _) in &files {
            if !is_profile_ownable_rel_path(rel) {
                return Err(ProfileError::ForbiddenPath(rel.clone()));
            }
            let key = portable_path_key(rel)?;
            if !aggregate_paths.insert(key) {
                return Err(ProfileError::Io(format!(
                    "The selected mods contain colliding file paths: {rel}"
                )));
            }
        }
        for (rel, bytes) in &files {
            if has_extension(rel, "cfg") {
                validate_imported_cfg(rel, bytes)?;
            }
        }

        planned.push(PlannedMod {
            record: ModRecord {
                name: if display.is_empty() {
                    id.clone()
                } else {
                    display
                },
                id,
                source: source.clone(),
                pack,
                files: files.len(),
                bytes: bytes_total,
                installed_at: utc_rfc3339(),
                inactive_pack: None,
            },
            files,
        });
    }

    // One recoverable transaction commits payload, records, and (for the
    // active profile) exact live bytes together. Because every plan above is
    // complete, this is the first write.
    let batch: Vec<(String, FileSource<'_>)> = planned
        .iter()
        .flat_map(|plan| plan.files.iter())
        .map(|(rel, bytes)| (rel.clone(), FileSource::Bytes(bytes.as_slice())))
        .collect();
    let records: Vec<ModRecord> = planned.iter().map(|plan| plan.record.clone()).collect();
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &batch,
        &[],
        ProfileLiveProjection::MirrorIfActive,
        &running,
        move |manifest| {
            manifest.mods.extend(records);
            Ok(())
        },
    )?;
    detail_from_manifest(profiles_dir, &manifest)
}

/// Every `info.vdf` a pack carries: any depth in loose files, the root of a VPK.
fn hud_info_files(content: &ModContent) -> Result<Vec<Vec<u8>>, ProfileError> {
    Ok(match content {
        ModContent::Tree(entries) => entries
            .iter()
            .filter(|(path, _)| {
                path.rsplit('/')
                    .next()
                    .is_some_and(|name| name.eq_ignore_ascii_case("info.vdf"))
            })
            .map(|(_, bytes)| bytes.clone())
            .collect(),
        ModContent::Vpk(bytes) => {
            read_vpk_dir_bytes_filtered(bytes, &|path| path.eq_ignore_ascii_case("info.vdf"))
                .map_err(|err| ProfileError::Io(err.message()))?
                .files
                .into_values()
                .collect()
        }
    })
}

/// Whether a pack is a HUD: it carries an `info.vdf` declaring the current UI
/// version. Detection requires real compatibility data.
pub fn is_hud_content(content: &ModContent) -> Result<bool, ProfileError> {
    Ok(hud_info_files(content)?
        .iter()
        .any(|info| crate::hud::is_current_hud_info(info)))
}

/// Why a pack is a HUD TF2 no longer loads: an `info.vdf` declares an older or
/// newer UI version and none declares the current one. `None` for a current
/// HUD, and for a pack whose `info.vdf` is missing or declares no UI version,
/// which is an ordinary mod.
pub fn outdated_hud_reason(content: &ModContent) -> Result<Option<String>, ProfileError> {
    let infos = hud_info_files(content)?;
    if infos
        .iter()
        .any(|info| crate::hud::is_current_hud_info(info))
    {
        return Ok(None);
    }
    Ok(infos
        .iter()
        .find_map(|info| crate::hud::other_ui_version_reason(info)))
}

/// An outdated HUD would install as a pack TF2 ignores, so it is refused with
/// the reason the HUD importer gives.
fn refuse_outdated_hud_mod(content: &ModContent) -> Result<(), ProfileError> {
    match outdated_hud_reason(content)? {
        Some(reason) => Err(ProfileError::OutdatedHud(format!(
            "{reason} No selected files were installed."
        ))),
        None => Ok(()),
    }
}

/// HUDs need the one-HUD replacement review, including when a mod picker or
/// GameBanana supplied their bytes.
fn refuse_hud_mod(content: &ModContent) -> Result<(), ProfileError> {
    if !is_hud_content(content)? {
        return Ok(());
    }
    let instruction = if matches!(content, ModContent::Vpk(_)) {
        "Extract this HUD VPK, then choose its extracted folder in HUD → Import HUD. The HUD importer accepts ZIP, 7z, and folders; it cannot import a VPK directly."
    } else {
        "Choose this archive or folder again in HUD → Import HUD to review replacing the current HUD."
    };
    Err(ProfileError::HudImportRequired(format!(
        "This selection contains a HUD. No selected files were installed. {instruction}"
    )))
}

pub fn remove_mod(
    tf2_root: &Path,
    profile_id: &str,
    id: &str,
) -> Result<ProfileDetail, ProfileError> {
    remove_mod_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        id,
        live_process_names(),
    )
}

pub fn remove_mod_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    id: &str,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|name| name.as_ref().to_string())
        .collect();
    refuse_if_running_among(&running).map_err(ProfileError::from)?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let record = manifest
        .mods
        .iter()
        .find(|record| record.id == id)
        .cloned()
        .ok_or_else(|| ProfileError::Io("That mod is not installed on this profile.".into()))?;

    let selected = crate::preloader::selected_profile_particle_mod_ids(profiles_dir, profile_id)?;
    if selected.iter().any(|selected| selected == &record.id) {
        return Err(ProfileError::ParticleSourceSelected(record.name));
    }

    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    let paths: Vec<String> = pack_files(&manifest, &record.pack)
        .into_iter()
        .map(|file| file.path)
        .collect();
    let removes_selected_hud = crate::hud::selected_hud_pack(&manifest)
        .is_some_and(|pack| pack.eq_ignore_ascii_case(&record.pack));
    let needs_hud_review = removes_selected_hud
        && crate::hud::manifest_hud_packs(&manifest)
            .iter()
            .any(|pack| !pack.eq_ignore_ascii_case(&record.pack));
    let id = id.to_string();
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &[],
        &paths,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        move |manifest| {
            manifest.mods.retain(|entry| entry.id != id);
            if removes_selected_hud {
                manifest.hud = None;
                manifest.hud_selected_root = None;
                // A retained original must not become the sole-root fallback
                // and silently mount after the selected HUD is removed.
                manifest.hud_review_pending = needs_hud_review;
            }
            Ok(())
        },
    )?;
    if library.active_profile_id.as_deref() == Some(profile_id) {
        for path in &paths {
            prune_empty_parents(&live_path(tf2_root, path), tf2_root);
        }
    }
    detail_from_manifest(profiles_dir, &manifest)
}

fn pack_files(manifest: &ProfileManifest, pack: &str) -> Vec<crate::profile::ProfileFile> {
    let exact = format!("tf/custom/{pack}");
    let prefix = format!("tf/custom/{pack}/");
    manifest
        .files
        .iter()
        .filter(|file| file.path == exact || file.path.starts_with(&prefix))
        .cloned()
        .collect()
}

/// The mods of `from` whose files `to` holds too, byte for byte.
pub(crate) fn records_of_same_packs(
    from: &ProfileManifest,
    to: &ProfileManifest,
) -> Vec<ModRecord> {
    let files = |manifest: &ProfileManifest, pack: &str| -> BTreeSet<(String, String)> {
        pack_files(manifest, pack)
            .into_iter()
            .map(|file| (file.path, file.sha256.to_ascii_lowercase()))
            .collect()
    };
    from.mods
        .iter()
        .filter(|record| {
            let recorded = files(from, &record.pack);
            !recorded.is_empty() && recorded == files(to, &record.pack)
        })
        .cloned()
        .collect()
}

/// The id of a pack that came from outside this app, from its [`pack_key`].
pub(crate) fn external_mod_id(key: &str, records: &[ModRecord]) -> Option<String> {
    let digest = crate::hash::sha256_hex(key.as_bytes());
    [24, 32, 64]
        .into_iter()
        .map(|len| format!("external-{}", &digest[..len]))
        .find(|id| records.iter().all(|record| record.id != *id))
}

/// Packs the profile holds without a record were in TF2's folder before this
/// app, so nothing says they are mods. Records the ones that can be handled as
/// one; `source_of` says where a file is now. Returns whether any were added.
pub(crate) fn record_unlisted_packs(
    manifest: &mut ProfileManifest,
    source_of: impl Fn(&ProfileFile) -> Result<PathBuf, ProfileError>,
) -> bool {
    let ignored: BTreeSet<String> = manifest
        .ignored_packs
        .iter()
        .filter_map(|pack| pack_key(&format!("tf/custom/{pack}")))
        .collect();
    let mut packs: BTreeMap<String, BTreeMap<&str, Vec<&ProfileFile>>> = BTreeMap::new();
    for file in manifest
        .files
        .iter()
        .filter(|f| pack_key(&f.path).is_some_and(|key| !ignored.contains(&key)))
    {
        let mut parts = file.path["tf/custom/".len()..].splitn(2, '/');
        let name = parts.next().unwrap_or_default();
        // A single file is only a pack when TF2 can open it.
        if parts.next().is_some() || is_whole_vpk(name) {
            let spellings = packs.entry(name.to_lowercase()).or_default();
            spellings.entry(name).or_default().push(file);
        }
    }
    let huds = [
        crate::hud::manifest_hud_packs(manifest),
        crate::hud::hud_packs(&manifest.files),
    ]
    .concat();
    let mut added: Vec<ModRecord> = Vec::new();
    for (key, spellings) in &packs {
        let mut spellings = spellings.iter();
        let (Some((name, files)), None) = (spellings.next(), spellings.next()) else {
            continue;
        };
        let listed = manifest
            .mods
            .iter()
            .any(|record| record.pack.to_lowercase() == *key);
        if listed
            || is_reserved_pack(key)
            || key == "comfig-custom"
            || huds.iter().any(|hud| hud.to_lowercase() == *key)
            || !is_profile_ownable_rel_path(&format!("tf/custom/{name}"))
        {
            continue;
        }
        let mut sources = Vec::with_capacity(files.len());
        let size = files.iter().try_fold(0u64, |total, file| {
            let source = source_of(file)?;
            let len = crate::profile::source_file_len(&source)?;
            sources.push(source);
            total.checked_add(len).ok_or(ProfileError::InvalidPath)
        });
        let Ok(bytes) = size else {
            continue;
        };
        // One that can't be read is listed, so that it can be removed.
        if files[0].path == format!("tf/custom/{name}")
            && matches!(
                crate::hud::refuse_hud_vpk(&sources[0], &files[0].path, None),
                Err(ProfileError::HudImportRequired(_))
            )
        {
            continue;
        }
        let Some(id) = pack_key(&files[0].path).and_then(|k| external_mod_id(&k, &manifest.mods))
        else {
            continue;
        };
        // A profile with control characters in a mod's name can't be imported.
        let shown = display_name(name).replace(char::is_control, "");
        let shown = shown.trim();
        added.push(ModRecord {
            name: if shown.is_empty() { &id } else { shown }.to_string(),
            id,
            source: ModSource::External,
            pack: name.to_string(),
            files: files.len(),
            bytes,
            installed_at: utc_rfc3339(),
            inactive_pack: None,
        });
    }
    let any = !added.is_empty();
    manifest.mods.extend(added);
    any
}

/// A VPK that is complete on its own, not a part of a numbered set.
pub(crate) fn is_whole_vpk(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".vpk").is_some_and(|stem| {
        let part = stem.rsplit_once('_').map(|(_, part)| part);
        !part.is_some_and(|part| {
            part == "dir" || (part.len() == 3 && part.bytes().all(|b| b.is_ascii_digit()))
        })
    })
}

/// [`record_unlisted_packs`] for a saved profile. Only its list of mods
/// changes, never a file.
pub(crate) fn record_unlisted_packs_to(
    profiles: &Path,
    root: &Path,
    profile_id: &str,
    running: &[String],
) -> Result<(), ProfileError> {
    let mut manifest = load_manifest(profiles, profile_id)?;
    let id = manifest.id.clone();
    let source_of = |file: &ProfileFile| crate::apply::manifest_source_path(profiles, &id, file);
    if record_unlisted_packs(&mut manifest, source_of) {
        crate::profile::save_manifest(profiles, root, &manifest, running)?;
    }
    Ok(())
}

/// Whether a pack belongs to this app or to mastercomfig.
pub(crate) fn is_reserved_pack(pack: &str) -> bool {
    let pack = pack.to_ascii_lowercase();
    RESERVED_PACK_PREFIXES
        .iter()
        .any(|prefix| pack.starts_with(prefix))
}

/// Whether [`set_mod_enabled`] can move this mod, as far as its record says.
pub(crate) fn can_switch_mod(manifest: &ProfileManifest, record: &ModRecord) -> bool {
    let files = pack_files(manifest, &record.pack).len();
    let is_hud = crate::hud::manifest_hud_packs(manifest)
        .iter()
        .any(|pack| pack.eq_ignore_ascii_case(&record.pack));
    !is_hud
        && (1..=MAX_MOD_ENTRIES).contains(&files)
        && record.bytes <= MAX_MOD_BYTES
        && mod_payload_root(record).is_ok()
}

pub(crate) fn inactive_container(id: &str) -> String {
    format!("execs-inactive-{id}")
}

/// Missing/malformed dates stay unknown. Site metadata edits are deliberately
/// not considered releases; the caller supplies only `_tsDateUpdated`.
pub fn mod_update_available(installed: &str, updated: i64) -> Option<bool> {
    if updated <= 0 || updated > 253_402_300_799 {
        return None;
    }
    let b = installed.as_bytes();
    if b.len() != 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'Z'
        || b.iter()
            .enumerate()
            .any(|(i, c)| ![4, 7, 10, 13, 16, 19].contains(&i) && !c.is_ascii_digit())
    {
        return None;
    }
    let year = installed[0..4].parse::<u32>().ok()?;
    let month = installed[5..7].parse::<usize>().ok()?;
    let day = installed[8..10].parse::<u32>().ok()?;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year < 1970
        || !(1..=12).contains(&month)
        || day == 0
        || day > days[month - 1]
        || installed[11..13].parse::<u32>().ok()? > 23
        || installed[14..16].parse::<u32>().ok()? > 59
        || installed[17..19].parse::<u32>().ok()? > 59
    {
        return None;
    }
    let (y, m, d, h, min, s) = crate::profile::unix_to_ymd_hms(updated as u64);
    Some(format!("{y:04}-{m:02}-{d:02}T{h:02}:{min:02}:{s:02}Z").as_str() > installed)
}

/// Validate the complete shape so imported metadata cannot turn an arbitrary
/// nested path into a mounted file when a pack is enabled.
pub(crate) fn mod_payload_root(record: &ModRecord) -> Result<String, ProfileError> {
    let original = record.inactive_pack.as_deref().unwrap_or(&record.pack);
    if original.is_empty()
        || original.contains(['/', '\\'])
        || portable_path_key(original).is_err()
        || !is_profile_ownable_rel_path(&format!("tf/custom/{original}"))
        || RESERVED_PACK_PREFIXES
            .iter()
            .any(|prefix| original.to_ascii_lowercase().starts_with(prefix))
    {
        return Err(ProfileError::InvalidPath);
    }
    if record.inactive_pack.is_some() {
        if record.pack != inactive_container(&record.id) {
            return Err(ProfileError::InvalidPath);
        }
        Ok(format!("tf/custom/{}/content/{original}", record.pack))
    } else {
        Ok(format!("tf/custom/{original}"))
    }
}

/// One stored file of a mod, with the digest its profile saved.
struct SavedModFile {
    path: String,
    source: PathBuf,
    len: u64,
    sha256: String,
}

/// Which files a saved mod has and how large they are. Their bytes are read
/// when they are used; [`saved_mod_files`] reads them now.
fn list_saved_mod_files(
    profiles: &Path,
    manifest: &ProfileManifest,
    record: &ModRecord,
) -> Result<Vec<SavedModFile>, ProfileError> {
    let root = mod_payload_root(record)?;
    let prefix = format!("{root}/");
    let files = pack_files(manifest, &record.pack);
    if files.is_empty() || files.len() > MAX_MOD_ENTRIES {
        return Err(ProfileError::Io(
            "The saved mod has no files or exceeds the file limit.".into(),
        ));
    }
    let mut total = 0u64;
    let original = record.inactive_pack.as_deref().unwrap_or(&record.pack);
    let vpk = original.to_ascii_lowercase().ends_with(".vpk");
    if vpk && files.len() != 1 {
        return Err(ProfileError::InvalidPath);
    }
    files
        .into_iter()
        .map(|file| {
            if (vpk && file.path != root) || (!vpk && !file.path.starts_with(&prefix)) {
                return Err(ProfileError::InvalidPath);
            }
            let source = crate::apply::manifest_source_path(profiles, &manifest.id, &file)?;
            let len = crate::profile::source_file_len(&source)?;
            total = total.checked_add(len).ok_or(ProfileError::InvalidPath)?;
            if total > MAX_MOD_BYTES {
                return Err(ProfileError::Io(
                    "The saved mod exceeds the size limit.".into(),
                ));
            }
            Ok(SavedModFile {
                path: file.path,
                source,
                len,
                sha256: file.sha256,
            })
        })
        .collect()
}

/// The same list, after reading every file and finding what the profile saved.
fn saved_mod_files(
    profiles: &Path,
    manifest: &ProfileManifest,
    record: &ModRecord,
) -> Result<Vec<SavedModFile>, ProfileError> {
    let files = list_saved_mod_files(profiles, manifest, record)?;
    for file in &files {
        let same = hash_regular_file_bounded_within(profiles, &file.source, MAX_MOD_BYTES)?
            .is_some_and(|(len, sha256)| {
                len == file.len && sha256.eq_ignore_ascii_case(&file.sha256)
            });
        if !same {
            return Err(ProfileError::Io("The saved mod changed or exceeds the size limit. Refresh the profile before retrying.".into()));
        }
    }
    Ok(files)
}

/// A saved mod's bytes as an install would hand them over, for the checks that
/// look inside it. `root` is where its files are stored.
fn saved_mod_content(
    profiles: &Path,
    root: &str,
    files: &[SavedModFile],
) -> Result<ModContent, ProfileError> {
    let read = |file: &SavedModFile| {
        read_regular_file_bounded_within(profiles, &file.source, file.len)?
            .filter(|bytes| crate::hash::sha256_hex(bytes).eq_ignore_ascii_case(&file.sha256))
            .ok_or_else(saved_mod_changed)
    };
    if let [only] = files {
        if only.path == root {
            return Ok(ModContent::Vpk(read(only)?));
        }
    }
    let entries = files
        .iter()
        .map(|file| Ok((file.path[root.len() + 1..].to_string(), read(file)?)));
    Ok(ModContent::Tree(
        entries.collect::<Result<_, ProfileError>>()?,
    ))
}

/// The same files below another root. Staging copies them from the library in
/// pieces, so [`refuse_changed_copy`] has to check what arrived.
fn moved_mod_files<'a>(
    files: &'a [SavedModFile],
    from: &str,
    to: &str,
) -> Vec<(String, FileSource<'a>)> {
    files
        .iter()
        .map(|file| {
            let source = FileSource::Saved {
                path: &file.source,
                expected_len: file.len,
                sha256: &file.sha256,
            };
            (format!("{to}{}", &file.path[from.len()..]), source)
        })
        .collect()
}

fn refuse_changed_copy(
    staged: &ProfileManifest,
    files: &[SavedModFile],
    from: &str,
    to: &str,
) -> Result<(), ProfileError> {
    let hashes: BTreeMap<&str, &str> = staged
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.sha256.as_str()))
        .collect();
    let same = files.iter().all(|file| {
        let path = format!("{to}{}", &file.path[from.len()..]);
        hashes
            .get(path.as_str())
            .is_some_and(|hash| hash.eq_ignore_ascii_case(&file.sha256))
    });
    if same {
        Ok(())
    } else {
        Err(ProfileError::Io(
            "The saved mod changed while it was copied. Refresh the profile before retrying."
                .into(),
        ))
    }
}

/// Refuse to move a mod whose saved or live copy is not what the profile says.
/// `read` compares the bytes as well: staging a large mod first and reading
/// both copies once, right before the save is published, finds the same drift
/// as reading them at the start too.
#[allow(clippy::too_many_arguments)]
fn refuse_mod_move_drift(
    profiles: &Path,
    root: &Path,
    manifest: &ProfileManifest,
    record: &ModRecord,
    destination_pack: &str,
    active: bool,
    read: bool,
) -> Result<(), ProfileError> {
    if load_manifest(profiles, &manifest.id)? != *manifest {
        return Err(ProfileError::Io(
            "The profile changed while this action was prepared. Refresh and retry.".into(),
        ));
    }
    let live_files = || -> Result<(), ProfileError> {
        if !active {
            return Ok(());
        }
        for file in pack_files(manifest, &record.pack) {
            let live = live_path(root, &file.path);
            crate::hash::validate_file_within(root, &live)
                .map_err(|e| ProfileError::Io(e.to_string()))?;
            if read
                && !crate::hash::sha256_file(&live)
                    .map_err(|e| ProfileError::Io(e.to_string()))?
                    .eq_ignore_ascii_case(&file.sha256)
            {
                return Err(ProfileError::Io(
                    "This pack changed in TF2. Update the profile before turning it on or off."
                        .into(),
                ));
            }
        }
        Ok(())
    };
    if read {
        // The two copies usually sit on two drives; read them side by side.
        let (saved, live) = std::thread::scope(|scope| {
            let saved = scope.spawn(|| saved_mod_files(profiles, manifest, record).map(|_| ()));
            let live = live_files();
            let saved = saved
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic));
            (saved, live)
        });
        saved?;
        live?;
    } else {
        list_saved_mod_files(profiles, manifest, record)?;
        live_files()?;
    }
    if !active {
        return Ok(());
    }
    if !record.pack.to_ascii_lowercase().ends_with(".vpk") {
        let entries = crate::archive::read_dir_entries(
            &root.join("tf/custom").join(&record.pack),
            MOD_LIMITS,
        )?;
        if entries.len() != pack_files(manifest, &record.pack).len() {
            return Err(ProfileError::Io(
                "This pack has new files in TF2. Update the profile before turning it on or off."
                    .into(),
            ));
        }
    }
    for entry in
        fs::read_dir(root.join("tf/custom")).map_err(|e| ProfileError::Io(e.to_string()))?
    {
        let entry = entry.map_err(|e| ProfileError::Io(e.to_string()))?;
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case(destination_pack)
        {
            return Err(ProfileError::Io(
                "The destination pack already exists in TF2; it was left unchanged.".into(),
            ));
        }
    }
    Ok(())
}

pub fn set_mod_enabled(
    root: &Path,
    profile_id: &str,
    id: &str,
    enabled: bool,
) -> Result<ProfileDetail, ProfileError> {
    set_mod_enabled_to(
        &profiles_dir(),
        root,
        profile_id,
        id,
        enabled,
        live_process_names(),
    )
}

pub fn set_mod_enabled_to<I, S>(
    profiles: &Path,
    root: &Path,
    profile_id: &str,
    id: &str,
    enabled: bool,
    running: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    refuse_if_running_among(&running)?;
    let manifest = load_manifest(profiles, profile_id)?;
    let record = manifest
        .mods
        .iter()
        .find(|r| r.id == id)
        .cloned()
        .ok_or(ProfileError::InvalidPath)?;
    if enabled == record.inactive_pack.is_none() {
        return detail_from_manifest(profiles, &manifest);
    }
    if crate::preloader::selected_profile_particle_mod_ids(profiles, profile_id)?
        .contains(&record.id)
    {
        return Err(ProfileError::ParticleSourceSelected(record.name));
    }
    if crate::hud::manifest_hud_packs(&manifest)
        .iter()
        .any(|p| p.eq_ignore_ascii_case(&record.pack))
    {
        return Err(ProfileError::Io(
            "Change this HUD in the HUD panel on Home.".into(),
        ));
    }
    let files = list_saved_mod_files(profiles, &manifest, &record)?;
    let mut next = record.clone();
    // Turning it on again would refuse it, so it would stay off for good.
    if !enabled
        && has_extension(&record.pack, "vpk")
        && files
            .iter()
            .any(|file| validate_vpk_file(&file.source).is_err())
    {
        return Err(ProfileError::Io(format!(
            "execs can't switch {} off, only remove it.",
            record.pack
        )));
    }
    if enabled {
        next.pack = next.inactive_pack.take().ok_or(ProfileError::InvalidPath)?;
    } else {
        next.inactive_pack = Some(next.pack.clone());
        next.pack = inactive_container(id);
    }
    if manifest
        .files
        .iter()
        .any(|f| pack_key(&f.path).is_some_and(|p| p.eq_ignore_ascii_case(&next.pack)))
    {
        return Err(ProfileError::Io(
            "This profile already owns the destination pack.".into(),
        ));
    }
    let old_root = mod_payload_root(&record)?;
    let new_root = mod_payload_root(&next)?;
    let active = load_library_from(profiles, Some(root))?
        .active_profile_id
        .as_deref()
        == Some(profile_id);
    let refuse_drift =
        |read| refuse_mod_move_drift(profiles, root, &manifest, &record, &next.pack, active, read);
    refuse_drift(false)?;
    if enabled {
        let targets = active_crosshair_script_targets(&manifest);
        refuse_saved_crosshair_script_collision(profiles, &old_root, &files, &targets)?;
    }
    let preflight = || refuse_drift(true);
    let puts = moved_mod_files(&files, &old_root, &new_root);
    let removes: Vec<_> = files.iter().map(|file| file.path.clone()).collect();
    let new_record = next.clone();
    let result = crate::profile::mutate_profile_files_checked_to(
        profiles,
        root,
        profile_id,
        &puts,
        &removes,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |m| {
            refuse_changed_copy(m, &files, &old_root, &new_root)?;
            *m.mods
                .iter_mut()
                .find(|r| r.id == id)
                .ok_or(ProfileError::InvalidPath)? = new_record;
            Ok(())
        },
        Some(&preflight),
    )?;
    if active {
        for p in &removes {
            prune_empty_parents(&live_path(root, p), root);
        }
    }
    detail_from_manifest(profiles, &result)
}

pub fn copy_mod_to_profile(
    root: &Path,
    source_id: &str,
    id: &str,
    target_id: &str,
) -> Result<ProfileDetail, ProfileError> {
    copy_mod_to_profile_to(
        &profiles_dir(),
        root,
        source_id,
        id,
        target_id,
        live_process_names(),
    )
}

pub fn copy_mod_to_profile_to<I, S>(
    profiles: &Path,
    root: &Path,
    source_id: &str,
    id: &str,
    target_id: &str,
    running: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running
        .into_iter()
        .map(|s| s.as_ref().to_string())
        .collect();
    refuse_if_running_among(&running)?;
    let library = load_library_from(profiles, Some(root))?;
    if source_id == target_id || library.active_profile_id.as_deref() == Some(target_id) {
        return Err(ProfileError::Io(
            "Choose a different, inactive profile.".into(),
        ));
    }
    let source = load_manifest(profiles, source_id)?;
    let target = load_manifest(profiles, target_id)?;
    let record = source
        .mods
        .iter()
        .find(|r| r.id == id)
        .ok_or(ProfileError::InvalidPath)?;
    if crate::hud::manifest_hud_packs(&source)
        .iter()
        .any(|p| p.eq_ignore_ascii_case(&record.pack))
    {
        return Err(ProfileError::Io(
            "Change this HUD in the HUD panel on Home.".into(),
        ));
    }
    let files = saved_mod_files(profiles, &source, record)?;
    let mut next = record.clone();
    let original = record.inactive_pack.as_deref().unwrap_or(&record.pack);
    let is_vpk = original.to_ascii_lowercase().ends_with(".vpk");
    let mut base = mod_id_from_name(&record.name);
    if !is_vpk && crate::custom_folders::is_reserved_source_folder(&base) {
        base = format!("mod-{base}");
    }
    next.id = unique_mod_id(&base, &taken_pack_identities(root, &target));
    let target_pack = if is_vpk {
        format!("{}.vpk", next.id)
    } else {
        next.id.clone()
    };
    next.pack = if record.inactive_pack.is_some() {
        inactive_container(&next.id)
    } else {
        target_pack.clone()
    };
    next.inactive_pack = record.inactive_pack.as_ref().map(|_| target_pack);
    let from = mod_payload_root(record)?;
    let to = mod_payload_root(&next)?;
    if target
        .files
        .iter()
        .any(|f| pack_key(&f.path).is_some_and(|p| p.eq_ignore_ascii_case(&next.pack)))
    {
        return Err(ProfileError::Io(
            "The destination profile already owns that inactive container.".into(),
        ));
    }
    let content = saved_mod_content(profiles, &from, &files)?;
    refuse_hud_mod(&content)?;
    if next.inactive_pack.is_none() {
        refuse_crosshair_script_collision(&content, &active_crosshair_script_targets(&target))?;
    }
    drop(content);
    let puts = moved_mod_files(&files, &from, &to);
    let preflight = || {
        if load_manifest(profiles, source_id)? != source
            || load_manifest(profiles, target_id)? != target
        {
            return Err(ProfileError::Io(
                "A profile changed while the copy was prepared. Refresh and retry.".into(),
            ));
        }
        saved_mod_files(profiles, &source, record)?;
        Ok(())
    };
    let result = crate::profile::mutate_profile_files_checked_to(
        profiles,
        root,
        target_id,
        &puts,
        &[],
        ProfileLiveProjection::LibraryOnly,
        &running,
        |m| {
            refuse_changed_copy(m, &files, &from, &to)?;
            m.mods.push(next);
            Ok(())
        },
        Some(&preflight),
    )?;
    detail_from_manifest(profiles, &result)
}

// ---------------------------------------------------------------------------
// Particles a profile's mods can lend the preloader
// ---------------------------------------------------------------------------

pub fn profile_particle_sources(
    tf2_root: &Path,
    profile_id: &str,
) -> Result<Vec<ParticleSource>, ProfileError> {
    let _ = load_library_from(&profiles_dir(), Some(tf2_root))?;
    profile_particle_sources_from(&profiles_dir(), profile_id)
}

/// Mods on the profile whose pack carries `particles/*.pcf` at its root.
///
/// The bytes are read from the profile's own copy rather than the live folder:
/// they are the same bytes (drift absorbs back into the profile), and this way
/// the list is correct for a profile that is not the active one.
///
/// A pack that can't be read is left out, unless Casual setup uses it: leaving
/// that one out would report a chosen mod as unknown.
pub fn profile_particle_sources_from(
    profiles_dir: &Path,
    profile_id: &str,
) -> Result<Vec<ParticleSource>, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let mut sources = Vec::new();
    for record in &manifest.mods {
        let pcf_files = match pack_pcf_files(profiles_dir, &manifest, record) {
            Ok(files) => files,
            Err(err) => {
                if crate::preloader::selected_profile_particle_mod_ids(profiles_dir, profile_id)?
                    .contains(&record.id)
                {
                    return Err(err);
                }
                continue;
            }
        };
        if pcf_files.is_empty() {
            continue;
        }
        sources.push(ParticleSource {
            mod_id: record.id.clone(),
            name: record.name.clone(),
            pcf_files,
            unavailable_reason: None,
        });
    }
    Ok(sources)
}

fn pack_pcf_files(
    profiles_dir: &Path,
    manifest: &ProfileManifest,
    record: &ModRecord,
) -> Result<Vec<String>, ProfileError> {
    if !record.pack.to_ascii_lowercase().ends_with(".vpk") {
        let prefix = format!("tf/custom/{}/particles/", record.pack);
        let mut names: Vec<String> = manifest
            .files
            .iter()
            .filter_map(|file| file.path.strip_prefix(&prefix))
            .filter(|rest| !rest.contains('/') && is_pcf(rest))
            .map(str::to_string)
            .collect();
        names.sort();
        names.dedup();
        return Ok(names);
    }
    let rel = format!("tf/custom/{}", record.pack);
    let source = exclusive_file_path(profiles_dir, &manifest.id, &rel);
    if !source.is_file() {
        return Ok(Vec::new());
    }
    crate::hash::validate_file_within(profiles_dir, &source)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let entries = map_vpk_entries(&source).map_err(|err| ProfileError::Io(err.message()))?;
    let mut names: Vec<String> = entries
        .keys()
        .filter(|entry| is_root_particle(entry))
        .filter_map(|entry| entry.strip_prefix("particles/"))
        .map(str::to_string)
        .collect();
    names.sort();
    Ok(names)
}

fn is_root_particle(entry: &str) -> bool {
    entry
        .strip_prefix("particles/")
        .is_some_and(|rest| !rest.contains('/') && is_pcf(rest))
}

fn is_pcf(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".pcf")
}

/// The bytes of one `particles/<file>` inside a profile mod's pack, for the
/// preloader to patch into the official archive.
pub fn read_mod_pcf(
    profiles_dir: &Path,
    profile_id: &str,
    mod_id: &str,
    pcf: &str,
) -> Result<Option<Vec<u8>>, ProfileError> {
    if pcf.contains(['/', '\\']) || !is_pcf(pcf) {
        return Ok(None);
    }
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let Some(record) = manifest.mods.iter().find(|record| record.id == mod_id) else {
        return Ok(None);
    };
    if !record.pack.to_ascii_lowercase().ends_with(".vpk") {
        let rel = format!("tf/custom/{}/particles/{pcf}", record.pack);
        if !manifest.files.iter().any(|file| file.path == rel) {
            return Ok(None);
        }
        let source = exclusive_file_path(profiles_dir, profile_id, &rel);
        match fs::symlink_metadata(&source) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(ProfileError::Io(err.to_string())),
            Ok(_) => {}
        }
        return read_regular_file_bounded_within(profiles_dir, &source, MAX_PCF_BYTES as u64)?
            .map_or_else(
                || {
                    Err(ProfileError::Io(format!(
                        "{rel} is larger than {} MiB and cannot be used as a particle source.",
                        MAX_PCF_BYTES / (1024 * 1024)
                    )))
                },
                |bytes| Ok(Some(bytes)),
            );
    }
    let source = exclusive_file_path(
        profiles_dir,
        profile_id,
        &format!("tf/custom/{}", record.pack),
    );
    if !source.is_file() {
        return Ok(None);
    }
    crate::hash::validate_file_within(profiles_dir, &source)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let wanted = format!("particles/{pcf}");
    let archive = read_vpk_dir_file_filtered_bounded(
        &source,
        &|entry| entry == wanted,
        MAX_PCF_BYTES as u64,
        MAX_PCF_BYTES as u64,
    )
    .map_err(|err| ProfileError::Io(err.message()))?;
    Ok(archive.files.into_values().next())
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_outdated_hud_is_named_and_an_ordinary_or_current_pack_is_not() {
        let pack = |info: Option<&[u8]>| {
            let mut files = vec![("resource/ui/hudlayout.res".to_string(), vec![1])];
            files.extend(info.map(|bytes| ("info.vdf".to_string(), bytes.to_vec())));
            ModContent::Tree(files)
        };
        let old = pack(Some(b"\"hud\" { \"ui_version\" \"2\" }"));
        let reason = outdated_hud_reason(&old).unwrap().unwrap();
        assert!(reason.contains("UI version 2; TF2 requires 3"), "{reason}");
        let error = refuse_outdated_hud_mod(&old).unwrap_err();
        assert_eq!(error.code(), "OutdatedHud");
        assert!(error.message().contains("Get an updated copy"));
        // An `info.vdf` that declares no UI version is not HUD metadata.
        let addon = pack(Some(b"\"Addon\" { \"version\" \"3\" }"));
        assert_eq!(outdated_hud_reason(&addon).unwrap(), None);
        assert_eq!(outdated_hud_reason(&pack(None)).unwrap(), None);
        let current = pack(Some(b"\"hud\" { \"ui_version\" \"3\" }"));
        assert_eq!(outdated_hud_reason(&current).unwrap(), None);
        assert!(refuse_outdated_hud_mod(&current).is_ok());
    }

    #[test]
    fn a_saved_mod_that_changes_while_it_is_copied_is_refused() {
        let file = |path: &str, sha256: &str| -> crate::profile::ProfileFile {
            serde_json::from_value(serde_json::json!({
                "path": path, "sha256": sha256, "storage": "exclusive",
            }))
            .unwrap()
        };
        let mut staged: ProfileManifest = serde_json::from_value(serde_json::json!({
            "schema": 1, "id": "p", "name": "p", "tf2Root": "", "launchOptions": "",
            "files": [],
        }))
        .unwrap();
        let saved = [SavedModFile {
            path: "tf/custom/a/x.txt".into(),
            source: PathBuf::new(),
            len: 1,
            sha256: "aa".into(),
        }];
        let check = |staged: &ProfileManifest| {
            refuse_changed_copy(staged, &saved, "tf/custom/a", "tf/custom/b")
        };
        assert!(check(&staged).is_err());
        staged.files = vec![file("tf/custom/b/x.txt", "AA")];
        assert!(check(&staged).is_ok());
        staged.files = vec![file("tf/custom/b/x.txt", "bb")];
        assert!(check(&staged).is_err());
    }

    #[test]
    fn a_saved_mod_is_read_whichever_case_its_digests_are_in() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("x.txt");
        fs::write(&source, b"saved").unwrap();
        let digest = crate::hash::sha256_hex(b"saved");
        let read = |sha256: String| {
            let path = "tf/custom/a/x.txt".into();
            let source = source.clone();
            let len = 5;
            let file = SavedModFile {
                path,
                source,
                len,
                sha256,
            };
            saved_mod_content(dir.path(), "tf/custom/a", &[file])
        };
        for digest in [digest.clone(), digest.to_ascii_uppercase()] {
            let content = read(digest).unwrap();
            assert!(matches!(content, ModContent::Tree(files) if files[0].1 == b"saved"));
        }
        assert!(read(digest.replace(digest.as_bytes()[0] as char, "g")).is_err());
    }

    #[test]
    fn oversized_mods_name_their_size_the_limit_and_the_manual_route() {
        let message = oversized_mod_message(Some(1_503_238_554));
        assert!(message.starts_with("This file is 1.4 GB; execs installs mods up to 1 GB."));
        assert!(message.contains("extract the mod into tf/custom"));
        assert!(oversized_mod_message(Some(600 * 1024 * 1024)).contains("600 MB"));
        assert!(oversized_mod_message(None).contains("larger than that"));

        let deadlock =
            oversized_mod_message_for(crate::GameId::Deadlock, Some(5 * 1024 * 1024 * 1024));
        assert!(deadlock.contains("5.0 GB; execs installs mods up to 4 GB."));
        assert!(deadlock.contains("Deadlock"));
        assert!(deadlock.contains("game/citadel/addons"));
        assert!(!deadlock.contains("TF2"));
        assert!(!deadlock.contains("tf/custom"));
        assert_eq!(max_mod_bytes_for(crate::GameId::Tf2), MAX_MOD_BYTES);
        assert_eq!(
            max_mod_bytes_for(crate::GameId::Deadlock),
            DEADLOCK_MAX_MOD_BYTES
        );
    }

    use super::*;
    use crate::profile::{create_profile_record_to, set_active_profile_to};
    use crate::test_temp_dir;
    use crate::vpk::write_vpk_v1;
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    fn unlocked() -> Vec<String> {
        Vec::new()
    }

    fn setup() -> (PathBuf, PathBuf, PathBuf, String) {
        let root = test_temp_dir();
        let tf2 = root.join("tf2");
        fs::create_dir_all(tf2.join("tf/cfg")).unwrap();
        fs::create_dir_all(tf2.join("tf/custom")).unwrap();
        fs::write(tf2.join("tf/steam.inf"), "appID=440\n").unwrap();
        let profiles = root.join("profiles");
        create_profile_record_to(&profiles, &tf2, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&tf2)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
        (root, profiles, tf2, id)
    }

    fn put_by_hand(tf2: &Path) {
        let custom = tf2.join("tf/custom");
        for (path, bytes) in [
            ("My Skins/materials/a.vmt", "a"),
            ("My Skins/materials/b.vmt", "bb"),
            ("broken.vpk", "vpk"),
            ("split_dir.vpk", "part"),
            ("split_000.vpk", "part"),
            ("notes.txt", "text"),
            ("comfig-custom/cfg/user.cfg", "echo 1"),
            ("execs-crosshairs/scripts/a.txt", "a"),
            ("mastercomfig-base.vpk", "comfig"),
            ("rayshud/info.vdf", "\"hud\" { \"ui_version\" \"3\" }"),
            ("oldhud/info.vdf", "\"hud\" { \"ui_version\" \"2\" }"),
        ] {
            fs::create_dir_all(custom.join(path).parent().unwrap()).unwrap();
            fs::write(custom.join(path), bytes).unwrap();
        }
        fs::write(custom.join("Loose.vpk"), loose_vpk()).unwrap();
    }

    fn loose_vpk() -> Vec<u8> {
        let file = ("materials/c.vmt".to_string(), b"c".to_vec());
        crate::vpk::write_vpk_v2(&[file].into_iter().collect())
    }

    fn listed(manifest: &ProfileManifest) -> Vec<(&str, &str, usize, u64)> {
        let mut listed: Vec<_> = manifest
            .mods
            .iter()
            .inspect(|record| assert_eq!(record.source, ModSource::External))
            .map(|r| (r.name.as_str(), r.pack.as_str(), r.files, r.bytes))
            .collect();
        listed.sort();
        listed
    }

    fn listed_packs(records: &[ModRecord]) -> Vec<&str> {
        assert!(records.iter().all(|r| r.source == ModSource::External));
        records.iter().map(|record| record.pack.as_str()).collect()
    }

    fn by_hand() -> [(&'static str, &'static str, usize, u64); 3] {
        let len = loose_vpk().len() as u64;
        [
            ("Loose", "Loose.vpk", 1, len),
            ("My Skins", "My Skins", 2, 3),
            ("broken", "broken.vpk", 1, 3),
        ]
    }

    /// [`by_hand`] without the folder that a test took away.
    fn without_skins() -> [(&'static str, &'static str, usize, u64); 2] {
        let [loose, _, broken] = by_hand();
        [loose, broken]
    }

    #[test]
    fn the_first_save_lists_mods_added_by_hand_and_they_turn_off_and_on() {
        let (root, profiles, tf2, _) = setup();
        put_by_hand(&tf2);
        let options = crate::profile::SaveCurrentOptions {
            launch_options: Some(""),
            cloud_config: None,
        };
        let library =
            crate::profile::save_current_as_to(&profiles, &tf2, "Mine", unlocked(), options)
                .unwrap();
        let id = library.profiles.last().unwrap().id.clone();
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(listed(&manifest), by_hand());

        set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
        let skins = tf2.join("tf/custom/My Skins");
        fs::create_dir_all(skins.join("sound")).unwrap();
        fs::write(skins.join("sound/sound.cache"), b"cache").unwrap();
        for record in manifest.mods {
            let live = tf2.join("tf/custom").join(&record.pack);
            if record.pack == "broken.vpk" {
                let refused =
                    set_mod_enabled_to(&profiles, &tf2, &id, &record.id, false, unlocked());
                assert!(refused.unwrap_err().message().contains("only remove it"));
                assert!(live.is_file());
                let left = remove_mod_to(&profiles, &tf2, &id, &record.id, unlocked()).unwrap();
                assert!(left.mods.iter().all(|other| other.id != record.id));
                assert!(!live.exists());
                continue;
            }
            set_mod_enabled_to(&profiles, &tf2, &id, &record.id, false, unlocked()).unwrap();
            assert!(!live.exists(), "{}", record.pack);
            set_mod_enabled_to(&profiles, &tf2, &id, &record.id, true, unlocked()).unwrap();
            assert!(live.exists(), "{}", record.pack);
        }
        assert_eq!(fs::read(skins.join("materials/b.vmt")).unwrap(), b"bb");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_automatic_save_lists_mods_an_older_profile_only_holds_as_files() {
        let (root, profiles, tf2, _) = setup();
        put_by_hand(&tf2);
        let save = |name: &str| {
            let options = crate::profile::SaveCurrentOptions {
                launch_options: Some(""),
                cloud_config: None,
            };
            crate::profile::save_current_as_to(&profiles, &tf2, name, unlocked(), options).unwrap()
        };
        let id = save("Mine").profiles.last().unwrap().id.clone();
        set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
        let mut old = load_manifest(&profiles, &id).unwrap();
        let ids: Vec<_> = old.mods.drain(..).map(|record| record.id).collect();
        crate::profile::save_manifest(&profiles, &tf2, &old, unlocked()).unwrap();

        let absorb = |names: &[&str]| {
            let options = crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            };
            crate::absorb::absorb_owned_to(&profiles, &tf2, names.iter().copied(), options)
        };
        assert!(absorb(&[&crate::process_lock::tf2_process()]).is_err());
        assert!(load_manifest(&profiles, &id).unwrap().mods.is_empty());
        absorb(&[]).unwrap();
        let first = load_manifest(&profiles, &id).unwrap();
        assert_eq!(listed(&first), by_hand());
        assert!(first.mods.iter().all(|record| ids.contains(&record.id)));
        assert_eq!(first.files, old.files);
        absorb(&[]).unwrap();
        assert_eq!(load_manifest(&profiles, &id).unwrap(), first);
        let _ = fs::remove_dir_all(root);
    }

    /// A saved and active profile with the packs of [`put_by_hand`], none of
    /// them listed, as an older version left it.
    fn unlisted_setup() -> (PathBuf, PathBuf, PathBuf, String) {
        let (root, profiles, tf2, _) = setup();
        put_by_hand(&tf2);
        let options = crate::profile::SaveCurrentOptions {
            launch_options: Some(""),
            cloud_config: None,
        };
        let library =
            crate::profile::save_current_as_to(&profiles, &tf2, "Mine", unlocked(), options)
                .unwrap();
        let id = library.profiles.last().unwrap().id.clone();
        set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
        let mut old = load_manifest(&profiles, &id).unwrap();
        old.mods.clear();
        crate::profile::save_manifest(&profiles, &tf2, &old, unlocked()).unwrap();
        (root, profiles, tf2, id)
    }

    #[test]
    fn a_mod_with_a_missing_saved_file_does_not_stop_the_automatic_save() {
        let (root, profiles, tf2, id) = unlisted_setup();
        let missing = "tf/custom/My Skins/materials/a.vmt";
        fs::remove_file(exclusive_file_path(&profiles, &id, missing)).unwrap();
        fs::write(tf2.join("tf/cfg/config.cfg"), b"bind q quit\n").unwrap();
        let steam = root.join("steam");
        let account = steam.join("userdata/111");
        fs::create_dir_all(account.join("440")).unwrap();
        fs::create_dir_all(account.join("config")).unwrap();
        fs::write(account.join("config/localconfig.vdf"), b"").unwrap();

        let options = crate::absorb::AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(std::slice::from_ref(&steam)),
        };
        let saved = crate::absorb::absorb_owned_to(&profiles, &tf2, unlocked(), options).unwrap();
        assert!(saved.config_cfg_absorbed);
        assert_eq!(
            fs::read(account.join("440/remote/cfg/config.cfg")).unwrap(),
            b"bind q quit\n"
        );
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(!manifest.cloud_sync_pending);
        assert_eq!(listed(&manifest), without_skins());
        cleanup(&root);
    }

    #[test]
    fn a_deleted_pack_answered_with_keep_is_not_listed() {
        let (root, profiles, tf2, id) = unlisted_setup();
        fs::remove_dir_all(tf2.join("tf/custom/My Skins")).unwrap();
        let options = || crate::absorb::AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(&[]),
        };
        let keep = crate::absorb::PackChoice::Keep;
        crate::absorb::absorb_packs_to(&profiles, &tf2, keep, unlocked(), options()).unwrap();
        crate::absorb::absorb_owned_to(&profiles, &tf2, unlocked(), options()).unwrap();
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest
            .files
            .iter()
            .any(|file| file.path.contains("/My Skins/")));
        assert_eq!(listed(&manifest), without_skins());
        cleanup(&root);
    }

    #[test]
    fn a_hud_in_a_vpk_is_not_listed_and_one_that_cannot_be_read_is() {
        let (root, _, tf2, _) = setup();
        let custom = tf2.join("tf/custom");
        fs::write(custom.join("good.vpk"), loose_vpk()).unwrap();
        // Its one entry says its bytes are in archive 0 instead of this file.
        let mut split = loose_vpk();
        let own = split
            .windows(2)
            .position(|pair| pair == [0xff, 0x7f])
            .unwrap();
        split[own..own + 2].fill(0);
        fs::write(custom.join("part.vpk"), split).unwrap();
        let info = b"\"hud\" { \"ui_version\" \"3\" }".to_vec();
        let hud = write_vpk_v1(&BTreeMap::from([("info.vdf".to_string(), info)]));
        fs::write(custom.join("hud.vpk"), hud).unwrap();

        let files: Vec<_> = ["good.vpk", "part.vpk", "hud.vpk"]
            .iter()
            .map(|name| {
                serde_json::json!({
                    "path": format!("tf/custom/{name}"), "sha256": "", "storage": "exclusive",
                })
            })
            .collect();
        let mut manifest: ProfileManifest = serde_json::from_value(serde_json::json!({
            "schema": 1, "id": "p", "name": "p", "tf2Root": "", "launchOptions": "",
            "files": files,
        }))
        .unwrap();
        assert!(record_unlisted_packs(&mut manifest, |file| {
            Ok(tf2.join(&file.path))
        }));
        assert_eq!(listed_packs(&manifest.mods), ["good.vpk", "part.vpk"]);
        cleanup(&root);
    }

    #[test]
    fn a_pack_that_cannot_be_read_only_hides_its_own_particles() {
        let (root, profiles, tf2, id) = setup();
        install_particle_mod(&profiles, &tf2, &id, "Fine", "explosion.pcf");
        let vpk = write_vpk_v1(&BTreeMap::from([(
            "particles/burningplayer.pcf".to_string(),
            b"pcf".to_vec(),
        )]));
        let content = ModContent::Vpk(vpk);
        let source = ModSource::Local;
        install_mod_to(&profiles, &tf2, &id, "Bad", content, source, unlocked()).unwrap();
        let saved = exclusive_file_path(&profiles, &id, "tf/custom/bad.vpk");
        fs::write(saved, b"not a vpk").unwrap();
        let sources = profile_particle_sources_from(&profiles, &id).unwrap();
        let ids: Vec<_> = sources.iter().map(|s| s.mod_id.as_str()).collect();
        assert_eq!(ids, ["fine"]);

        save_selected_profile_mods(&profiles, &tf2, &id, &["fine"]);
        assert!(profile_particle_sources_from(&profiles, &id).is_ok());
        save_selected_profile_mods(&profiles, &tf2, &id, &["bad"]);
        assert!(profile_particle_sources_from(&profiles, &id).is_err());
        cleanup(&root);
    }

    #[test]
    fn importing_a_weapon_script_cannot_collide_with_active_crosshair_pack() {
        let (root, profiles, tf2, id) = setup();
        let crosshair_path = "tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt";
        mutate_profile_files_to(
            &profiles,
            &tf2,
            &id,
            &[(
                crosshair_path.into(),
                FileSource::Bytes(b"generated script"),
            )],
            &[],
            ProfileLiveProjection::MirrorIfActive,
            unlocked(),
            |manifest| {
                manifest.crosshair = Some(crate::profile::CrosshairRecord {
                    id: "execs-crosshairs".into(),
                    inactive: false,
                    source_changed: false,
                    source_scripts_sha256: None,
                    scale: None,
                    stock: None,
                    shape: "cross".into(),
                    assignments: BTreeMap::new(),
                    color: None,
                    library: BTreeMap::new(),
                    design: None,
                });
                Ok(())
            },
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let member = "SCRIPTS/TF_WEAPON_SCATTERGUN.TXT";
        for (name, content) in [
            (
                "loose",
                ModContent::Tree(vec![(member.into(), b"other script".to_vec())]),
            ),
            (
                "packed",
                ModContent::Vpk(write_vpk_v1(&BTreeMap::from([(
                    member.into(),
                    b"other script".to_vec(),
                )]))),
            ),
        ] {
            let err = install_mod_to(
                &profiles,
                &tf2,
                &id,
                name,
                content,
                ModSource::Local,
                unlocked(),
            )
            .unwrap_err();
            assert!(err.message().contains("scripts/tf_weapon_scattergun.txt"));
            assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
            assert!(!tf2.join(format!("tf/custom/{name}")).exists());
            assert!(!tf2.join(format!("tf/custom/{name}.vpk")).exists());
            assert_eq!(
                fs::read(tf2.join(crosshair_path)).unwrap(),
                b"generated script"
            );
        }
        let _ = fs::remove_dir_all(root);
    }

    fn save_selected_profile_mods(profiles: &Path, tf2: &Path, profile_id: &str, ids: &[&str]) {
        mutate_profile_files_to(
            profiles,
            tf2,
            profile_id,
            &[],
            &[],
            ProfileLiveProjection::LibraryOnly,
            unlocked(),
            |manifest| {
                manifest.preloader = Some(crate::preloader::PreloaderSelection {
                    profile_particle_mods: ids.iter().map(|id| (*id).to_string()).collect(),
                    ..crate::preloader::PreloaderSelection::default()
                });
                Ok(())
            },
        )
        .unwrap();
    }

    fn save_legacy_selected_profile_mods(data_dir: &Path, profile_id: &str, ids: &[&str]) {
        let state = crate::preloader::PreloaderState {
            profile_particle_mods: ids.iter().map(|id| (*id).to_string()).collect(),
            selection_profile: Some(profile_id.to_string()),
            ..crate::preloader::PreloaderState::default()
        };
        fs::create_dir_all(data_dir.join("preloader")).unwrap();
        fs::write(
            data_dir.join("preloader/state.json"),
            serde_json::to_vec_pretty(&state).unwrap(),
        )
        .unwrap();
    }

    fn install_particle_mod(
        profiles: &Path,
        tf2: &Path,
        profile_id: &str,
        name: &str,
        pcf: &str,
    ) -> ModRecord {
        install_mod_to(
            profiles,
            tf2,
            profile_id,
            name,
            ModContent::Tree(vec![(format!("particles/{pcf}"), b"pcf".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap()
        .mods
        .into_iter()
        .find(|record| record.name == name)
        .unwrap()
    }

    fn cleanup(root: &Path) {
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn disabled_tree_and_vpk_roundtrip_through_absorb_export_switch_and_copy() {
        for packed in [false, true] {
            let (area, profiles, root, id) = setup();
            let content = if packed {
                ModContent::Vpk(write_vpk_v1(&BTreeMap::from([(
                    "materials/test.vmt".into(),
                    b"exact payload".to_vec(),
                )])))
            } else {
                ModContent::Tree(vec![
                    ("materials/test.vmt".into(), b"exact payload".to_vec()),
                    ("cfg/test.cfg".into(), b"echo hello\r\n".to_vec()),
                ])
            };
            let installed = install_mod_to(
                &profiles,
                &root,
                &id,
                "My pack",
                content,
                ModSource::Gamebanana {
                    id: 123,
                    url: "https://gamebanana.com/mods/123".into(),
                },
                unlocked(),
            )
            .unwrap();
            let record = installed.mods[0].clone();
            let before = load_manifest(&profiles, &id).unwrap();
            let original: Vec<(String, Vec<u8>)> = saved_mod_files(&profiles, &before, &record)
                .unwrap()
                .into_iter()
                .map(|file| (file.path, fs::read(file.source).unwrap()))
                .collect();
            let disabled =
                set_mod_enabled_to(&profiles, &root, &id, &record.id, false, unlocked()).unwrap();
            let off = disabled.mods[0].clone();
            assert_eq!(off.inactive_pack.as_deref(), Some(record.pack.as_str()));
            assert_eq!(off.installed_at, record.installed_at);
            assert!(!root.join(format!("tf/custom/{}", record.pack)).exists());
            assert!(profile_particle_sources_from(&profiles, &id)
                .unwrap()
                .is_empty());
            let after = load_manifest(&profiles, &id).unwrap();
            let moved = saved_mod_files(&profiles, &after, &off).unwrap();
            assert_eq!(moved.len(), original.len());
            for (file, (_, bytes)) in moved.iter().zip(&original) {
                let prefix = format!("tf/custom/{}/content/", off.pack);
                assert!(file.path.starts_with(&prefix));
                assert_eq!(fs::read(root.join(&file.path)).unwrap(), *bytes);
                assert_eq!(file.len, bytes.len() as u64);
            }
            let opts = || crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            };
            let absorbed =
                crate::absorb::absorb_owned_to(&profiles, &root, unlocked(), opts()).unwrap();
            assert!(absorbed.delta.packs_added.is_empty());
            assert!(absorbed.delta.packs_removed.is_empty());
            assert_eq!(load_manifest(&profiles, &id).unwrap().mods[0], off);
            let export = area.join("disabled.zip");
            crate::zip::export_profile_to(&profiles, &root, &id, &export).unwrap();
            let library =
                crate::zip::import_profile_from(&profiles, &root, &export, unlocked()).unwrap();
            let imported = library
                .profiles
                .iter()
                .find(|p| p.id != id)
                .unwrap()
                .id
                .clone();
            assert_eq!(load_manifest(&profiles, &imported).unwrap().mods[0], off);
            crate::switch::switch_profile_to(
                &profiles,
                &root,
                &imported,
                unlocked(),
                opts(),
                |_| {},
            )
            .unwrap();
            assert!(!root.join(format!("tf/custom/{}", record.pack)).exists());
            assert_eq!(load_manifest(&profiles, &imported).unwrap().mods[0], off);
            set_mod_enabled_to(&profiles, &root, &imported, &record.id, true, unlocked()).unwrap();
            for (path, bytes) in &original {
                assert_eq!(fs::read(root.join(path)).unwrap(), *bytes);
            }
            // The original profile remains disabled and is a safe library-only target.
            let copied =
                copy_mod_to_profile_to(&profiles, &root, &imported, &record.id, &id, unlocked())
                    .unwrap();
            assert_eq!(copied.mods.len(), 2);
            let copy = copied.mods.iter().find(|r| r.id != record.id).unwrap();
            assert_eq!(copy.source, record.source);
            assert_eq!(copy.installed_at, record.installed_at);
            assert!(!root.join(format!("tf/custom/{}", copy.pack)).exists());
            // Copy a disabled source too; its destination remains disabled.
            let library =
                crate::profile::create_profile_record_to(&profiles, &root, "Third", unlocked())
                    .unwrap();
            let third = library
                .profiles
                .iter()
                .find(|p| p.id != id && p.id != imported)
                .unwrap()
                .id
                .clone();
            let copied =
                copy_mod_to_profile_to(&profiles, &root, &id, &record.id, &third, unlocked())
                    .unwrap();
            assert!(copied.mods[0].inactive_pack.is_some());
            assert_eq!(copied.mods[0].source, record.source);
            cleanup(&area);
        }
    }

    #[test]
    fn mod_toggle_refuses_particle_selection_drift_and_collisions_without_changes() {
        let (area, profiles, root, id) = setup();
        let record = install_particle_mod(&profiles, &root, &id, "Particles", "water.pcf");
        save_selected_profile_mods(&profiles, &root, &id, &[&record.id]);
        let selected = load_manifest(&profiles, &id).unwrap();
        assert!(matches!(
            set_mod_enabled_to(&profiles, &root, &id, &record.id, false, unlocked()),
            Err(ProfileError::ParticleSourceSelected(_))
        ));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), selected);
        save_selected_profile_mods(&profiles, &root, &id, &[]);
        let before = load_manifest(&profiles, &id).unwrap();
        let live = root.join(format!("tf/custom/{}/particles/water.pcf", record.pack));
        fs::write(&live, b"external edit").unwrap();
        assert!(set_mod_enabled_to(&profiles, &root, &id, &record.id, false, unlocked()).is_err());
        assert_eq!(fs::read(&live).unwrap(), b"external edit");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        fs::write(&live, b"pcf").unwrap();
        let collision = root.join(format!("tf/custom/{}", inactive_container(&record.id)));
        fs::create_dir_all(&collision).unwrap();
        fs::write(collision.join("keep"), b"unowned").unwrap();
        assert!(set_mod_enabled_to(&profiles, &root, &id, &record.id, false, unlocked()).is_err());
        assert_eq!(fs::read(collision.join("keep")).unwrap(), b"unowned");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(set_mod_enabled_to(&profiles, &root, &id, &record.id, false, ["tf.exe"]).is_err());
        cleanup(&area);
    }

    /// Both copies are read again after staging, so an edit that keeps the
    /// size is found before anything moves, whichever way the mod is switched.
    #[test]
    fn mod_toggle_refuses_same_size_edits_and_leaves_no_staged_copy() {
        let (area, profiles, root, id) = setup();
        let vpk = crate::vpk::write_vpk_v2(&BTreeMap::from([(
            "materials/a.vmt".to_string(),
            b"\"UnlitGeneric\"{}".to_vec(),
        )]));
        let installed = install_mod_to(
            &profiles,
            &root,
            &id,
            "Pack.vpk",
            ModContent::Vpk(vpk.clone()),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        let record = installed.mods[0].clone();
        let mut edited = vpk.clone();
        *edited.last_mut().unwrap() ^= 1;
        for enabled in [false, true] {
            let before = load_manifest(&profiles, &id).unwrap();
            let path = mod_payload_root(&before.mods[0]).unwrap();
            let saved = exclusive_file_path(&profiles, &id, &path);
            for file in [&saved, &root.join(&path)] {
                fs::write(file, &edited).unwrap();
                assert!(
                    set_mod_enabled_to(&profiles, &root, &id, &record.id, enabled, unlocked())
                        .is_err()
                );
                assert_eq!(fs::read(file).unwrap(), edited);
                assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
                let staged = profiles.join(&id).join(".mutation-data");
                assert!(fs::read_dir(staged).map_or(true, |mut left| left.next().is_none()));
                fs::write(file, &vpk).unwrap();
            }
            set_mod_enabled_to(&profiles, &root, &id, &record.id, enabled, unlocked()).unwrap();
        }
        cleanup(&area);
    }

    #[test]
    fn mod_copy_refuses_corrupt_saved_bytes_and_active_destination() {
        let (area, profiles, root, id) = setup();
        let record = install_particle_mod(&profiles, &root, &id, "Particles", "water.pcf");
        let library = create_profile_record_to(&profiles, &root, "Other", unlocked()).unwrap();
        let target = library
            .profiles
            .iter()
            .find(|p| p.id != id)
            .unwrap()
            .id
            .clone();
        assert!(
            copy_mod_to_profile_to(&profiles, &root, &id, &record.id, &id, unlocked()).is_err()
        );
        let before = load_manifest(&profiles, &target).unwrap();
        let path = format!("tf/custom/{}/particles/water.pcf", record.pack);
        fs::write(exclusive_file_path(&profiles, &id, &path), b"corrupt").unwrap();
        assert!(
            copy_mod_to_profile_to(&profiles, &root, &id, &record.id, &target, unlocked()).is_err()
        );
        assert_eq!(load_manifest(&profiles, &target).unwrap(), before);
        assert_eq!(fs::read(root.join(path)).unwrap(), b"pcf");
        cleanup(&area);
    }

    #[test]
    fn mod_updates_compare_only_valid_known_install_and_update_dates() {
        assert_eq!(mod_update_available("1970-01-01T00:00:01Z", 2), Some(true));
        assert_eq!(mod_update_available("1970-01-01T00:00:02Z", 2), Some(false));
        for date in [
            "",
            "not a date",
            "2026-02-30T00:00:00Z",
            "2026-13-01T00:00:00Z",
        ] {
            assert_eq!(mod_update_available(date, 1_800_000_000), None);
        }
        assert_eq!(mod_update_available("2026-09-28T00:00:00Z", 0), None);
    }

    #[test]
    fn copied_loose_mods_avoid_source_reserved_names() {
        let (area, profiles, root, id) = setup();
        let installed = install_mod_to(
            &profiles,
            &root,
            &id,
            "Sound.zip",
            ModContent::Tree(vec![("sound/a.wav".into(), b"wav".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        let record = installed.mods[0].clone();
        for (name, enabled) in [("On", true), ("Off", false)] {
            set_mod_enabled_to(&profiles, &root, &id, &record.id, enabled, unlocked()).unwrap();
            let library =
                crate::profile::create_profile_record_to(&profiles, &root, name, unlocked())
                    .unwrap();
            let target = library
                .profiles
                .iter()
                .find(|profile| profile.name == name)
                .unwrap()
                .id
                .clone();
            let copied =
                copy_mod_to_profile_to(&profiles, &root, &id, &record.id, &target, unlocked())
                    .unwrap();
            let copy = &copied.mods[0];
            let pack = copy.inactive_pack.as_deref().unwrap_or(&copy.pack);
            assert!(pack.starts_with("mod-sound"), "{pack}");
            assert_eq!(copy.name, record.name);
        }
        cleanup(&area);
    }

    #[test]
    fn loose_mods_avoid_source_reserved_names_and_collisions_but_vpks_keep_their_name() {
        let (area, profiles, root, id) = setup();
        fs::create_dir_all(root.join("tf/custom/mod-materials")).unwrap();
        fs::write(root.join("tf/custom/mod-materials/keep.txt"), b"keep").unwrap();
        for name in [
            "MATERIALS",
            "Maps",
            "resource",
            "Scripts",
            "SOUND",
            "models",
        ] {
            let detail = install_mod_to(
                &profiles,
                &root,
                &id,
                &format!("{name}.zip"),
                ModContent::Tree(vec![(
                    "materials/audit/sample.vmt".into(),
                    b"dummy".to_vec(),
                )]),
                ModSource::Local,
                unlocked(),
            )
            .unwrap();
            let record = detail.mods.last().unwrap();
            assert!(!crate::custom_folders::is_reserved_source_folder(
                &record.pack
            ));
            assert!(!root.join("tf/custom").join(name).exists());
            assert_eq!(
                fs::read(root.join(format!(
                    "tf/custom/{}/materials/audit/sample.vmt",
                    record.pack
                )))
                .unwrap(),
                b"dummy"
            );
        }
        assert_eq!(
            fs::read(root.join("tf/custom/mod-materials/keep.txt")).unwrap(),
            b"keep"
        );
        assert!(root
            .join("tf/custom/mod-materials-2/materials/audit/sample.vmt")
            .exists());
        let vpk = write_vpk_v1(&BTreeMap::from([(
            "materials/a.vmt".into(),
            b"vmt".to_vec(),
        )]));
        let detail = install_mod_to(
            &profiles,
            &root,
            &id,
            "materials.vpk",
            ModContent::Vpk(vpk),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        assert!(detail
            .mods
            .iter()
            .any(|record| record.pack == "materials.vpk"));
        cleanup(&area);
    }

    /// Install validation walks the directory tree without copying a body, so
    /// a crafted VPK whose entries overlap into gigabytes is refused with a
    /// message instead of aborting the process on allocation.
    #[test]
    fn a_vpk_whose_entries_overlap_into_gigabytes_is_refused_on_install() {
        let body = vec![0x11u8; 256 * 1024];
        let mut tree = Vec::new();
        let cstr = |tree: &mut Vec<u8>, s: &str| {
            tree.extend_from_slice(s.as_bytes());
            tree.push(0);
        };
        cstr(&mut tree, "vtf");
        cstr(&mut tree, "materials");
        for index in 0..64 {
            cstr(&mut tree, &format!("t{index}"));
            tree.extend_from_slice(&crate::vpk::crc32(&body).to_le_bytes());
            tree.extend_from_slice(&0u16.to_le_bytes());
            tree.extend_from_slice(&0x7fffu16.to_le_bytes());
            tree.extend_from_slice(&0u32.to_le_bytes());
            tree.extend_from_slice(&(body.len() as u32).to_le_bytes());
            tree.extend_from_slice(&0xffffu16.to_le_bytes());
        }
        tree.extend_from_slice(&[0, 0, 0]);
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&0x55aa_1234u32.to_le_bytes());
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&(tree.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&tree);
        bytes.extend_from_slice(&body);

        let (profile_root, profiles, tf2, id) = setup();
        let err = install_mod_to(
            &profiles,
            &tf2,
            &id,
            "crafted.vpk",
            ModContent::Vpk(bytes),
            ModSource::Local,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("overlap"), "{}", err.message());
        assert!(!tf2.join("tf/custom/crafted.vpk").exists());
        cleanup(&profile_root);
    }

    #[test]
    fn ids_avoid_our_own_packs_and_bump_on_collision() {
        let mut taken = BTreeSet::new();
        taken.insert("rayshud".to_string());
        assert_eq!(mod_id_from_name("My Mod (v2).zip"), "my-mod-v2");
        assert_eq!(mod_id_from_name("!!!"), "mod");
        assert_eq!(mod_id_from_name(&"x".repeat(80)).len(), MAX_MOD_ID);

        assert_eq!(unique_mod_id("rayshud", &taken), "rayshud-2");
        taken.insert("rayshud-2".to_string());
        assert_eq!(unique_mod_id("rayshud", &taken), "rayshud-3");
        // Our own namespace and mastercomfig's are never taken over.
        assert_eq!(
            unique_mod_id("execs-preloader", &BTreeSet::new()),
            "mod-execs-preloader"
        );
        assert_eq!(
            unique_mod_id("mastercomfig-base", &BTreeSet::new()),
            "mod-mastercomfig-base"
        );
    }

    #[test]
    fn saving_the_current_setup_keeps_the_records_of_unchanged_mods() {
        let (root, profiles, tf2, id) = setup();
        let vmt = |bytes: &[u8]| ModContent::Tree(vec![("materials/a.vmt".into(), bytes.into())]);
        let packs = vec![
            ("Kept".to_string(), vmt(b"kept")),
            ("Off".to_string(), vmt(b"off")),
            ("Edited".to_string(), vmt(b"edited")),
            ("Gone".to_string(), vmt(b"gone")),
        ];
        let source = ModSource::Gamebanana {
            id: 7,
            url: "https://gamebanana.com/mods/7".into(),
        };
        install_mods_to(&profiles, &tf2, &id, packs, source, unlocked()).unwrap();
        set_mod_enabled_to(&profiles, &tf2, &id, "off", false, unlocked()).unwrap();
        let custom = tf2.join("tf/custom");
        fs::write(custom.join("edited/materials/a.vmt"), b"by hand").unwrap();
        fs::remove_dir_all(custom.join("gone")).unwrap();
        fs::create_dir_all(custom.join("by-hand/materials")).unwrap();
        fs::write(custom.join("by-hand/materials/b.vmt"), b"loose").unwrap();
        let recorded = load_manifest(&profiles, &id).unwrap().mods;

        let library = crate::profile::save_current_as_to(
            &profiles,
            &tf2,
            "Copy",
            unlocked(),
            crate::profile::SaveCurrentOptions {
                launch_options: Some(""),
                cloud_config: None,
            },
        )
        .unwrap();
        let copy = library.profiles.last().unwrap().id.clone();
        assert_ne!(copy, id);
        let saved = load_manifest(&profiles, &copy).unwrap();
        let same: Vec<_> = recorded
            .iter()
            .filter(|record| ["kept", "off"].contains(&record.id.as_str()))
            .cloned()
            .collect();
        assert_eq!(same.len(), 2);
        assert_eq!(saved.mods[..2], same);
        // What was added or changed by hand no longer claims a download.
        assert_eq!(listed_packs(&saved.mods[2..]), ["by-hand", "edited"]);

        // They work in the new profile like in the first.
        crate::profile::set_active_profile_to(&profiles, &tf2, &copy, unlocked()).unwrap();
        set_mod_enabled_to(&profiles, &tf2, &copy, "off", true, unlocked()).unwrap();
        assert!(custom.join("off/materials/a.vmt").is_file());
        let detail = remove_mod_to(&profiles, &tf2, &copy, "kept", unlocked()).unwrap();
        let left: Vec<_> = detail.mods.iter().map(|r| r.pack.as_str()).collect();
        assert_eq!(left, ["off", "by-hand", "edited"]);
        assert!(!custom.join("kept").exists());
        cleanup(&root);
    }

    #[test]
    fn installing_a_folder_pack_lands_in_the_profile_and_the_live_tree() {
        let (root, profiles, tf2, id) = setup();
        let content = ModContent::Tree(vec![
            ("materials/models/a.vmt".into(), b"vmt".to_vec()),
            ("particles/explosion.pcf".into(), b"pcf".to_vec()),
        ]);
        let detail = install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Cool Effects.zip",
            content,
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 1);
        let record = &detail.mods[0];
        assert_eq!(record.id, "cool-effects");
        assert_eq!(record.name, "Cool Effects");
        assert_eq!(record.pack, "cool-effects");
        assert_eq!(record.files, 2);
        assert_eq!(record.source, ModSource::Local);
        assert!(tf2
            .join("tf/custom/cool-effects/materials/models/a.vmt")
            .is_file());

        // The particles are offered to the preloader.
        let sources = profile_particle_sources_from(&profiles, &id).unwrap();
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].mod_id, "cool-effects");
        assert_eq!(sources[0].pcf_files, vec!["explosion.pcf".to_string()]);
        assert_eq!(
            read_mod_pcf(&profiles, &id, "cool-effects", "explosion.pcf")
                .unwrap()
                .as_deref(),
            Some(b"pcf".as_slice())
        );

        let detail = remove_mod_to(&profiles, &tf2, &id, "cool-effects", unlocked()).unwrap();
        assert!(detail.mods.is_empty());
        assert!(detail
            .files
            .iter()
            .all(|file| !file.path.starts_with("tf/custom/cool-effects")));
        assert!(!tf2.join("tf/custom/cool-effects").exists());
        cleanup(&root);
    }

    #[test]
    fn legacy_hud_mod_removal_clears_its_record_without_promoting_an_inactive_original() {
        const INFO: &[u8] = b"\"HUD\" { \"ui_version\" \"3\" }\n";
        for keep_original in [false, true] {
            let (root, profiles, tf2, id) = setup();
            let hud_record = crate::profile::HudRecord {
                id: "legacy-hud".into(),
                hash: None,
                source: crate::profile::HudSource::Local,
                options: BTreeMap::new(),
                files_sha256: None,
            };
            mutate_profile_files_to(
                &profiles,
                &tf2,
                &id,
                &[(
                    "tf/custom/legacy-hud/info.vdf".into(),
                    FileSource::Bytes(INFO),
                )],
                &[],
                ProfileLiveProjection::MirrorIfActive,
                unlocked(),
                |manifest| {
                    manifest.hud = Some(hud_record);
                    manifest.hud_selected_root = Some("legacy-hud".into());
                    manifest.mods.push(ModRecord {
                        id: "legacy-hud".into(),
                        name: "Legacy HUD".into(),
                        source: ModSource::Local,
                        pack: "legacy-hud".into(),
                        files: 1,
                        bytes: INFO.len() as u64,
                        installed_at: String::new(),
                        inactive_pack: None,
                    });
                    Ok(())
                },
            )
            .unwrap();
            if keep_original {
                mutate_profile_files_to(
                    &profiles,
                    &tf2,
                    &id,
                    &[(
                        "tf/custom/original-hud/info.vdf".into(),
                        FileSource::Bytes(INFO),
                    )],
                    &[],
                    ProfileLiveProjection::LibraryOnly,
                    unlocked(),
                    |_| Ok(()),
                )
                .unwrap();
            }
            let before = load_manifest(&profiles, &id).unwrap();
            assert_eq!(
                remove_mod_to(&profiles, &tf2, &id, "legacy-hud", ["tf_win64.exe"]).unwrap_err(),
                ProfileError::GameRunning
            );
            assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
            remove_mod_to(&profiles, &tf2, &id, "legacy-hud", unlocked()).unwrap();
            let after = load_manifest(&profiles, &id).unwrap();
            assert!(after.hud.is_none());
            assert!(after.hud_selected_root.is_none());
            assert!(after.mods.is_empty());
            assert_eq!(after.hud_review_pending, keep_original);
            assert!(!tf2.join("tf/custom/legacy-hud/info.vdf").exists());
            assert!(!tf2.join("tf/custom/original-hud/info.vdf").exists());
            if keep_original {
                assert_eq!(
                    fs::read(exclusive_file_path(
                        &profiles,
                        &id,
                        "tf/custom/original-hud/info.vdf"
                    ))
                    .unwrap(),
                    INFO
                );
                assert_eq!(
                    crate::hud::require_resolved_hud(&after).unwrap_err(),
                    ProfileError::HudReviewRequired
                );
            } else {
                crate::hud::require_resolved_hud(&after).unwrap();
            }
            cleanup(&root);
        }
    }

    #[test]
    fn selected_active_particle_source_is_not_removed_until_selection_changes() {
        let (root, profiles, tf2, id) = setup();
        let first = install_particle_mod(&profiles, &tf2, &id, "Particle source A", "a.pcf");
        let second = install_particle_mod(&profiles, &tf2, &id, "Particle source B", "b.pcf");
        save_selected_profile_mods(&profiles, &tf2, &id, &[&first.id, &second.id]);
        let snapshot = root.join("preloader/originals/sentinel");
        fs::create_dir_all(snapshot.parent().unwrap()).unwrap();
        fs::write(&snapshot, b"pristine snapshot").unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let first_live = tf2.join("tf/custom").join(&first.pack);
        let second_live = tf2.join("tf/custom").join(&second.pack);

        let err = remove_mod_to(&profiles, &tf2, &id, &first.id, unlocked()).unwrap_err();
        assert!(matches!(
            &err,
            ProfileError::ParticleSourceSelected(name) if name == "Particle source A"
        ));
        assert_eq!(err.code(), "ParticleSourceSelected");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(fs::read(&snapshot).unwrap(), b"pristine snapshot");
        assert!(first_live.exists());
        assert!(second_live.exists());

        save_selected_profile_mods(&profiles, &tf2, &id, &[&second.id]);
        let detail = remove_mod_to(&profiles, &tf2, &id, &first.id, unlocked()).unwrap();
        assert_eq!(detail.mods.len(), 1);
        assert_eq!(detail.mods[0].id, second.id);
        assert!(!first_live.exists());
        assert!(second_live.exists());
        assert_eq!(
            load_manifest(&profiles, &id)
                .unwrap()
                .preloader
                .unwrap()
                .profile_particle_mods,
            vec![second.id]
        );
        assert_eq!(fs::read(&snapshot).unwrap(), b"pristine snapshot");
        cleanup(&root);
    }

    #[test]
    fn running_game_precedes_selected_particle_source_removal_guard() {
        let (root, profiles, tf2, id) = setup();
        let record =
            install_particle_mod(&profiles, &tf2, &id, "Locked particle source", "lock.pcf");
        save_selected_profile_mods(&profiles, &tf2, &id, &[&record.id]);
        let before = load_manifest(&profiles, &id).unwrap();

        let err = remove_mod_to(&profiles, &tf2, &id, &record.id, ["tf_win64.exe"]).unwrap_err();
        assert!(matches!(err, ProfileError::GameRunning));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(tf2.join("tf/custom").join(record.pack).exists());
        cleanup(&root);
    }

    #[test]
    fn legacy_owner_marker_is_guarded_until_the_profile_selection_migrates() {
        let (root, profiles, tf2, id) = setup();
        let record =
            install_particle_mod(&profiles, &tf2, &id, "Legacy particle source", "legacy.pcf");
        assert!(load_manifest(&profiles, &id).unwrap().preloader.is_none());
        save_legacy_selected_profile_mods(&root, &id, &[&record.id]);
        let before = load_manifest(&profiles, &id).unwrap();

        let err = remove_mod_to(&profiles, &tf2, &id, &record.id, unlocked()).unwrap_err();
        assert!(matches!(
            err,
            ProfileError::ParticleSourceSelected(name) if name == "Legacy particle source"
        ));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(tf2.join("tf/custom").join(record.pack).exists());
        cleanup(&root);
    }

    #[test]
    fn installed_owner_selection_is_guarded_when_manifest_capture_is_stale() {
        let (root, profiles, tf2, id) = setup();
        let record = install_particle_mod(
            &profiles,
            &tf2,
            &id,
            "Interrupted capture source",
            "interrupted.pcf",
        );
        // The installed transaction committed the new selection and owner,
        // but its following profile-manifest capture did not.
        save_selected_profile_mods(&profiles, &tf2, &id, &[]);
        save_legacy_selected_profile_mods(&root, &id, &[&record.id]);
        let before = load_manifest(&profiles, &id).unwrap();
        assert!(before
            .preloader
            .as_ref()
            .unwrap()
            .profile_particle_mods
            .is_empty());

        let err = remove_mod_to(&profiles, &tf2, &id, &record.id, unlocked()).unwrap_err();
        assert!(matches!(
            err,
            ProfileError::ParticleSourceSelected(name) if name == "Interrupted capture source"
        ));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(tf2.join("tf/custom").join(record.pack).exists());
        cleanup(&root);
    }

    #[test]
    fn another_profiles_selected_particle_source_id_does_not_block_inactive_removal() {
        let (root, profiles, tf2, active_id) = setup();
        let inactive_id = create_profile_record_to(&profiles, &tf2, "Inactive", unlocked())
            .unwrap()
            .profiles
            .into_iter()
            .find(|profile| profile.id != active_id)
            .unwrap()
            .id;
        let inactive = install_particle_mod(
            &profiles,
            &tf2,
            &inactive_id,
            "Shared particle source",
            "inactive.pcf",
        );
        let active = install_particle_mod(
            &profiles,
            &tf2,
            &active_id,
            "Shared particle source",
            "active.pcf",
        );
        assert_eq!(inactive.id, active.id);
        save_selected_profile_mods(&profiles, &tf2, &active_id, &[&active.id]);
        let active_live = tf2.join("tf/custom").join(&active.pack);

        let detail =
            remove_mod_to(&profiles, &tf2, &inactive_id, &inactive.id, unlocked()).unwrap();
        assert!(detail.mods.is_empty());
        assert!(load_manifest(&profiles, &inactive_id)
            .unwrap()
            .mods
            .is_empty());
        assert_eq!(
            load_manifest(&profiles, &active_id).unwrap().mods,
            vec![active.clone()]
        );
        assert!(active_live.exists());
        assert_eq!(
            load_manifest(&profiles, &active_id)
                .unwrap()
                .preloader
                .unwrap()
                .profile_particle_mods,
            vec![active.id]
        );
        cleanup(&root);
    }

    #[test]
    fn inactive_profiles_own_selected_particle_source_is_not_removed() {
        let (root, profiles, tf2, active_id) = setup();
        let inactive_id = create_profile_record_to(&profiles, &tf2, "Inactive", unlocked())
            .unwrap()
            .profiles
            .into_iter()
            .find(|profile| profile.id != active_id)
            .unwrap()
            .id;
        let inactive = install_particle_mod(
            &profiles,
            &tf2,
            &inactive_id,
            "Inactive particle source",
            "inactive.pcf",
        );
        save_selected_profile_mods(&profiles, &tf2, &inactive_id, &[&inactive.id]);
        let before = load_manifest(&profiles, &inactive_id).unwrap();

        let err =
            remove_mod_to(&profiles, &tf2, &inactive_id, &inactive.id, unlocked()).unwrap_err();
        assert!(matches!(
            err,
            ProfileError::ParticleSourceSelected(name) if name == "Inactive particle source"
        ));
        assert_eq!(load_manifest(&profiles, &inactive_id).unwrap(), before);
        cleanup(&root);
    }

    #[test]
    fn loose_particle_sources_stop_at_the_pcf_limit() {
        let (root, profiles, tf2, id) = setup();
        install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Bounded particles",
            ModContent::Tree(vec![("particles/test.pcf".into(), b"pcf".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        let source = exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/bounded-particles/particles/test.pcf",
        );
        let file = fs::OpenOptions::new().write(true).open(&source).unwrap();
        file.set_len(MAX_PCF_BYTES as u64).unwrap();
        drop(file);
        assert_eq!(
            read_mod_pcf(&profiles, &id, "bounded-particles", "test.pcf")
                .unwrap()
                .unwrap()
                .len(),
            MAX_PCF_BYTES
        );

        let file = fs::OpenOptions::new().write(true).open(&source).unwrap();
        file.set_len(MAX_PCF_BYTES as u64 + 1).unwrap();
        drop(file);
        let err = read_mod_pcf(&profiles, &id, "bounded-particles", "test.pcf").unwrap_err();
        assert!(err.message().contains("larger"), "{}", err.message());
        cleanup(&root);
    }

    #[test]
    fn a_multi_pack_selection_is_prevalidated_before_any_write() {
        let (root, profiles, tf2, id) = setup();
        let packs = vec![
            (
                "Good".into(),
                ModContent::Tree(vec![("materials/a.vmt".into(), b"vmt".to_vec())]),
            ),
            (
                "Hostile".into(),
                ModContent::Tree(vec![(
                    "cfg/autoexec.cfg".into(),
                    b"bind mouse1 \"connect bad.example\"\n".to_vec(),
                )]),
            ),
        ];
        let err =
            install_mods_to(&profiles, &tf2, &id, packs, ModSource::Local, unlocked()).unwrap_err();
        assert!(err.message().contains("connect"), "{}", err.message());
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest.mods.is_empty());
        assert!(manifest.files.is_empty());
        assert!(!tf2.join("tf/custom/good").exists());
        cleanup(&root);
    }

    #[test]
    fn a_valid_multi_pack_selection_is_recorded_together() {
        let (root, profiles, tf2, id) = setup();
        let detail = install_mods_to(
            &profiles,
            &tf2,
            &id,
            vec![
                (
                    "Same".into(),
                    ModContent::Tree(vec![("materials/a.vmt".into(), b"a".to_vec())]),
                ),
                (
                    "Same".into(),
                    ModContent::Tree(vec![("models/b.mdl".into(), b"b".to_vec())]),
                ),
            ],
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert_eq!(detail.mods[0].pack, "same");
        assert_eq!(detail.mods[1].pack, "same-2");
        assert!(tf2.join("tf/custom/same/materials/a.vmt").is_file());
        assert!(tf2.join("tf/custom/same-2/models/b.mdl").is_file());
        cleanup(&root);
    }

    #[test]
    fn a_vpk_pack_installs_as_one_file_and_lists_its_particles() {
        let (root, profiles, tf2, id) = setup();
        let mut files = BTreeMap::new();
        files.insert("particles/burningplayer.pcf".to_string(), b"pcf".to_vec());
        files.insert("materials/a.vmt".to_string(), b"vmt".to_vec());
        let detail = install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Flames_dir.vpk",
            ModContent::Vpk(write_vpk_v1(&files)),
            ModSource::Gamebanana {
                id: 12345,
                url: "https://gamebanana.com/mods/12345".into(),
            },
            unlocked(),
        )
        .unwrap();
        let record = &detail.mods[0];
        assert_eq!(record.pack, "flames.vpk");
        assert_eq!(record.id, "flames");
        assert!(tf2.join("tf/custom/flames.vpk").is_file());
        let sources = profile_particle_sources_from(&profiles, &id).unwrap();
        assert_eq!(sources[0].pcf_files, vec!["burningplayer.pcf".to_string()]);
        assert_eq!(
            read_mod_pcf(&profiles, &id, "flames", "burningplayer.pcf")
                .unwrap()
                .as_deref(),
            Some(b"pcf".as_slice())
        );

        let cache = tf2.join("tf/custom/flames.vpk.sound.cache");
        fs::write(&cache, b"game cache").unwrap();
        remove_mod_to(&profiles, &tf2, &id, "flames", unlocked()).unwrap();
        assert!(!tf2.join("tf/custom/flames.vpk").exists());
        assert!(!cache.exists());
        cleanup(&root);
    }

    /// A file the user edited by hand is theirs, not ours to delete.
    #[test]
    fn remove_leaves_a_drifted_live_file_alone() {
        let (root, profiles, tf2, id) = setup();
        install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Drifty",
            ModContent::Tree(vec![("materials/a.vmt".into(), b"vmt".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        let live = tf2.join("tf/custom/drifty/materials/a.vmt");
        fs::write(&live, b"user drift").unwrap();
        remove_mod_to(&profiles, &tf2, &id, "drifty", unlocked()).unwrap();
        assert_eq!(fs::read(&live).unwrap(), b"user drift");
        cleanup(&root);
    }

    #[cfg(unix)]
    #[test]
    fn live_mod_writes_and_removals_refuse_linked_parents() {
        use std::os::unix::fs::symlink;

        let (root, profiles, tf2, id) = setup();
        let before_install = load_manifest(&profiles, &id).unwrap();
        let custom = tf2.join("tf/custom");
        let outside_write = root.join("outside-write");
        fs::create_dir_all(&outside_write).unwrap();
        fs::remove_dir(&custom).unwrap();
        symlink(&outside_write, &custom).unwrap();

        let err = install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Linked",
            ModContent::Tree(vec![("materials/a.vmt".into(), b"new".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("link"), "{err:?}");
        assert!(!outside_write.join("linked/materials/a.vmt").exists());
        let after_install = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after_install.files, before_install.files);
        assert_eq!(after_install.mods, before_install.mods);

        fs::remove_file(&custom).unwrap();
        fs::create_dir_all(&custom).unwrap();
        install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Linked removal",
            ModContent::Tree(vec![("materials/a.vmt".into(), b"owned".to_vec())]),
            ModSource::Local,
            unlocked(),
        )
        .unwrap();
        let live_pack = custom.join("linked-removal");
        fs::remove_dir_all(&live_pack).unwrap();
        let outside_remove = root.join("outside-remove");
        fs::create_dir_all(outside_remove.join("materials")).unwrap();
        fs::write(outside_remove.join("materials/a.vmt"), b"owned").unwrap();
        symlink(&outside_remove, &live_pack).unwrap();

        let before_remove = load_manifest(&profiles, &id).unwrap();
        let err = remove_mod_to(&profiles, &tf2, &id, "linked-removal", unlocked()).unwrap_err();
        assert!(err.message().contains("link"), "{err:?}");
        assert_eq!(
            fs::read(outside_remove.join("materials/a.vmt")).unwrap(),
            b"owned"
        );
        let after_remove = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after_remove.files, before_remove.files);
        assert_eq!(after_remove.mods, before_remove.mods);
        cleanup(&root);
    }

    #[test]
    fn a_second_mod_of_the_same_name_gets_its_own_pack() {
        let (root, profiles, tf2, id) = setup();
        for _ in 0..2 {
            install_mod_to(
                &profiles,
                &tf2,
                &id,
                "Twins",
                ModContent::Tree(vec![("materials/a.vmt".into(), b"vmt".to_vec())]),
                ModSource::Local,
                unlocked(),
            )
            .unwrap();
        }
        let manifest = load_manifest(&profiles, &id).unwrap();
        let packs: Vec<&str> = manifest
            .mods
            .iter()
            .map(|record| record.pack.as_str())
            .collect();
        assert_eq!(packs, vec!["twins", "twins-2"]);
        cleanup(&root);
    }

    #[test]
    fn install_refuses_while_tf2_is_running() {
        let (root, profiles, tf2, id) = setup();
        let running = if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        };
        let err = install_mod_to(
            &profiles,
            &tf2,
            &id,
            "Nope",
            ModContent::Tree(vec![("materials/a.vmt".into(), b"vmt".to_vec())]),
            ModSource::Local,
            [running],
        )
        .unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);
        cleanup(&root);
    }

    #[test]
    fn the_source_is_tagged_json_the_frontend_can_switch_on() {
        let json = serde_json::to_value(ModSource::Local).unwrap();
        assert_eq!(json["kind"], "local");
        let json = serde_json::to_value(ModSource::Gamebanana {
            id: 7,
            url: "https://gamebanana.com/mods/7".into(),
        })
        .unwrap();
        assert_eq!(json["kind"], "gamebanana");
        assert_eq!(json["id"], 7);
        assert_eq!(json["url"], "https://gamebanana.com/mods/7");

        let record = ModRecord {
            id: "a".into(),
            name: "A".into(),
            source: ModSource::Local,
            pack: "a".into(),
            files: 1,
            bytes: 2,
            installed_at: "2026-09-02T00:00:00Z".into(),
            inactive_pack: None,
        };
        let json = serde_json::to_value(&record).unwrap();
        assert_eq!(json["installedAt"], "2026-09-02T00:00:00Z");
    }
}
