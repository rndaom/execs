//! The apply / revert path: restore what we patched, rebuild the pack, patch
//! the particles back in, and report what was skipped.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read, Seek};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::hash::{remove_file_force_within, sha256_hex, write_atomic_within};
use crate::pcf::{
    check_parents, decode_pcf, encode_pcf, extract_elements, find_root_systems,
    get_parent_elements, remove_duplicate_elements, update_materials, PcfFile,
};
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::vpk::{
    map_vpk_entries, patch_vpk_entry_if_unchanged, write_vpk_v2, VpkEntryLocation, VpkError,
};

use super::gameinfo::{
    gameinfo_bypass_state, preflight_gameinfo_bypass, set_gameinfo_bypass_with_sampler,
};
use super::pack::{
    is_excluded_addon_file, relocate_model_materials, scrub_ignorez, stock_entry_tables,
    stock_shadowing_paths, synthesize_missing_vmts,
};
use super::profiles::ProfileContext;
use super::state::{
    adopt_orphaned_snapshots, discover_orphaned_snapshots_readonly, is_stock,
    live_file_exists_within, load_state, load_state_for_snapshot_recovery, misc_vpk_path,
    read_particle_entry_bounded, read_snapshot_bounded, restore_patched_entries, save_state,
    sidecar_path, tidy_originals_dir, untracked_modified_particles, vpk_fingerprint,
    write_snapshot, PatchedEntry, PreloaderState, SkipNotice, UNTRACKED_REASON,
};
use super::transaction::{
    recover_preloader_transaction as recover_transaction, PreloaderTransaction,
};
use super::{
    catalog::read_mods_catalog, DUPLICATE_EFFECT_FILES, DX8_TWIN_STEMS, MISC_VPK, PRELOADER_VPK,
};
use super::{developer_textures, flat_textures, square_overlays};
use crate::mods::{profile_particle_sources_from, read_mod_pcf, ParticleSource};
use crate::profile::{load_library_from, profiles_dir};

trait ModLibraryReader: Read + Seek {}
impl<T: Read + Seek> ModLibraryReader for T {}

type SourceZip = zip::ZipArchive<Box<dyn ModLibraryReader>>;

enum SourceEntry {
    Cueki(usize, String),
    FlatTextures(usize, String),
    DeveloperTextures(String),
    SquareOverlay(String),
}

struct SelectionArchive {
    cueki: SourceZip,
    flat_textures: Option<SourceZip>,
    developer_textures: Option<BTreeMap<String, Vec<u8>>>,
    square_overlays: Option<BTreeMap<String, Vec<u8>>>,
    entries: Vec<SourceEntry>,
}

struct SelectionEntry<'a> {
    inner: SelectionEntryInner<'a>,
    virtual_name: String,
    size: u64,
    is_dir: bool,
}

enum SelectionEntryInner<'a> {
    Zip(Box<zip::read::ZipFile<'a, Box<dyn ModLibraryReader>>>),
    Content(Cursor<&'a [u8]>),
}

impl SelectionEntry<'_> {
    fn name(&self) -> &str {
        &self.virtual_name
    }

    fn size(&self) -> u64 {
        self.size
    }

    fn is_dir(&self) -> bool {
        self.is_dir
    }
}

impl Read for SelectionEntry<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match &mut self.inner {
            SelectionEntryInner::Zip(entry) => entry.read(buf),
            SelectionEntryInner::Content(entry) => entry.read(buf),
        }
    }
}

impl SelectionArchive {
    fn len(&self) -> usize {
        self.entries.len()
    }

    fn by_index(&mut self, index: usize) -> Result<SelectionEntry<'_>, String> {
        match self
            .entries
            .get(index)
            .ok_or("Invalid mod library entry index.")?
        {
            SourceEntry::Cueki(source_index, name) => {
                let entry = self
                    .cueki
                    .by_index(*source_index)
                    .map_err(|err| err.to_string())?;
                Ok(SelectionEntry {
                    size: entry.size(),
                    is_dir: entry.is_dir(),
                    inner: SelectionEntryInner::Zip(Box::new(entry)),
                    virtual_name: name.clone(),
                })
            }
            SourceEntry::FlatTextures(source_index, name) => {
                let entry = self
                    .flat_textures
                    .as_mut()
                    .ok_or("The Flat Textures author archive is unavailable.")?
                    .by_index(*source_index)
                    .map_err(|err| err.to_string())?;
                Ok(SelectionEntry {
                    size: entry.size(),
                    is_dir: entry.is_dir(),
                    inner: SelectionEntryInner::Zip(Box::new(entry)),
                    virtual_name: name.clone(),
                })
            }
            SourceEntry::DeveloperTextures(name) => {
                let content = self
                    .developer_textures
                    .as_ref()
                    .and_then(|files| files.get(name))
                    .ok_or("The Developer Textures author payload is unavailable.")?;
                Ok(SelectionEntry {
                    size: content.len() as u64,
                    is_dir: false,
                    inner: SelectionEntryInner::Content(Cursor::new(content.as_slice())),
                    virtual_name: name.clone(),
                })
            }
            SourceEntry::SquareOverlay(name) => {
                let content = self
                    .square_overlays
                    .as_ref()
                    .and_then(|files| files.get(name))
                    .ok_or("The Square Series overlay author payload is unavailable.")?;
                Ok(SelectionEntry {
                    size: content.len() as u64,
                    is_dir: false,
                    inner: SelectionEntryInner::Content(Cursor::new(content.as_slice())),
                    virtual_name: name.clone(),
                })
            }
        }
    }
}

/// Empty/profile-only selections need no default-library download. An empty
/// archive lets the same preflight and rollback path restore old patches.
fn selection_archive(
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
) -> Result<SelectionArchive, String> {
    let reader: Box<dyn ModLibraryReader> = if !selection.needs_cueki_library() {
        let cursor = zip::ZipWriter::new(Cursor::new(Vec::new()))
            .finish()
            .map_err(|err| format!("Could not prepare an empty mod selection: {err}"))?;
        Box::new(cursor)
    } else {
        Box::new(
            std::fs::File::open(zip_path)
                .map_err(|err| format!("Could not open the mod library: {err}"))?,
        )
    };
    let mut cueki: SourceZip = zip::ZipArchive::new(reader)
        .map_err(|err| format!("Could not read the mod library: {err}"))?;
    let mut entries = Vec::with_capacity(cueki.len());
    for index in 0..cueki.len() {
        let entry = cueki
            .by_index(index)
            .map_err(|err| format!("Could not read the mod library: {err}"))?;
        let name = entry
            .name()
            .map_err(|err| format!("Could not read the mod library: {err}"))?
            .replace('\\', "/");
        // Once this selection uses the direct author file, no copy from
        // cueki's bundled version can replace it, including on a mixed pick.
        if selection.uses_flat_textures()
            && name.starts_with(&format!("mods/addons/{}/", flat_textures::ID))
        {
            continue;
        }
        if selection.uses_developer_textures()
            && name.starts_with(&format!("mods/addons/{}/", developer_textures::ID))
        {
            continue;
        }
        if selection.addons.iter().any(|id| {
            square_overlays::is_overlay(id) && name.starts_with(&format!("mods/addons/{id}/"))
        }) {
            continue;
        }
        entries.push(SourceEntry::Cueki(index, name));
    }
    let flat_textures = if selection.uses_flat_textures() {
        let verified = flat_textures::read_verified(data_dir)?;
        entries.extend(
            verified
                .entries
                .into_iter()
                .map(|(index, name)| SourceEntry::FlatTextures(index, name)),
        );
        let reader: Box<dyn ModLibraryReader> = Box::new(Cursor::new(verified.bytes));
        Some(
            zip::ZipArchive::new(reader)
                .map_err(|err| format!("Could not read the Flat Textures author archive: {err}"))?,
        )
    } else {
        None
    };
    let developer_textures = if selection.uses_developer_textures() {
        let files = developer_textures::read_verified(data_dir)?;
        entries.extend(files.keys().cloned().map(SourceEntry::DeveloperTextures));
        Some(files)
    } else {
        None
    };
    let square_overlays = if selection.uses_square_overlays() {
        let files = square_overlays::read_verified(data_dir)?;
        entries.extend(
            files
                .keys()
                .filter(|name| {
                    selection.addons.iter().any(|id| {
                        square_overlays::is_overlay(id)
                            && name.starts_with(&format!("mods/addons/{id}/"))
                    })
                })
                .cloned()
                .map(SourceEntry::SquareOverlay),
        );
        Some(files)
    } else {
        None
    };
    Ok(SelectionArchive {
        cueki,
        flat_textures,
        developer_textures,
        square_overlays,
        entries,
    })
}

/// The addons and particle mods a selection may name. Direct author files are
/// verified once, by `selection_archive`, before this runs.
fn selection_catalog(
    zip_path: &Path,
    selection: &PreloaderSelection,
) -> Result<super::ModsCatalog, String> {
    let mut catalog = if !selection.needs_cueki_library() {
        super::ModsCatalog::default()
    } else {
        read_mods_catalog(zip_path)?
    };
    if selection.uses_flat_textures() {
        catalog.addons.retain(|addon| addon.id != flat_textures::ID);
        catalog.addons.push(flat_textures::catalog_addon());
    }
    if selection.uses_developer_textures() {
        catalog
            .addons
            .retain(|addon| addon.id != developer_textures::ID);
        catalog.addons.push(developer_textures::catalog_addon());
    }
    if selection.uses_square_overlays() {
        catalog
            .addons
            .retain(|addon| !square_overlays::is_overlay(&addon.id));
        catalog.addons.extend(square_overlays::catalog_addons());
    }
    Ok(catalog)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PreloaderSelection {
    #[serde(default)]
    pub addons: Vec<String>,
    #[serde(default)]
    pub particle_mods: Vec<String>,
    /// Ids of mods on the active profile whose own `particles/*.pcf` files are
    /// patched in alongside the library's.
    #[serde(default)]
    pub profile_particle_mods: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PreloaderReport {
    pub patched_files: Vec<String>,
    pub skipped: Vec<SkipNotice>,
    pub addons_installed: Vec<String>,
    pub particle_mods_installed: Vec<String>,
    pub custom_vpk_written: bool,
    pub gameinfo_bypassed: bool,
    pub baseline_reset: bool,
    /// Materials generated for textures a mod shipped without one.
    #[serde(default)]
    pub synthesized_vmts: usize,
    /// Model materials moved under the console/ root to survive Casual.
    #[serde(default)]
    pub relocated_model_materials: usize,
}

pub(crate) struct WorkItem {
    target: String,
    mod_name: String,
    bytes: Vec<u8>,
    profile_source: bool,
}

fn format_unresolved(summary: &str, details: &[String]) -> String {
    if details.is_empty() {
        summary.to_string()
    } else {
        format!("{summary}: {}", details.join("; "))
    }
}

fn live_file_exists(tf2_root: &Path, path: &Path, name: &str) -> Result<bool, String> {
    match live_file_exists_within(tf2_root, path) {
        Ok(exists) => Ok(exists),
        Err(err) => Err(format!("Could not safely inspect {name}: {err}")),
    }
}

/// Ceiling on a mod's raw particle file before it is decoded at all: the
/// largest `particles/*.pcf` the stock archive holds. Decoding amplifies a
/// crafted file many times over (a boolean array is a byte per item on disk
/// and ~72 in memory), and the mod library and profile packs accept files up
/// to 512 MiB; nothing bigger than every stock slot could fit one, shrink or
/// no shrink.
fn largest_stock_particle(entries: &BTreeMap<String, VpkEntryLocation>) -> usize {
    entries
        .iter()
        .filter(|(rel, _)| rel.starts_with("particles/") && rel.ends_with(".pcf"))
        .map(|(_, entry)| entry.length as usize)
        .max()
        .unwrap_or(0)
}

/// Root systems each rebuild file may keep: roots whose only home is that
/// file. A root shared with a non-rebuild file lives on there; one shared
/// only among rebuild files stays with the alphabetically first so it can't
/// end up in two rebuilt files at once.
pub fn rebuild_keep_lists(
    roots_by_file: &BTreeMap<String, Vec<String>>,
) -> BTreeMap<String, Vec<String>> {
    let mut homes: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
    for (file, roots) in roots_by_file {
        for root in roots {
            homes.entry(root).or_default().push(file);
        }
    }
    let mut keep_lists = BTreeMap::new();
    for target in DUPLICATE_EFFECT_FILES {
        let target = target.to_string();
        let Some(roots) = roots_by_file.get(&target) else {
            continue;
        };
        let kept: Vec<String> = roots
            .iter()
            .filter(|root| {
                let owners = &homes[*root];
                owners.len() == 1
                    || (owners
                        .iter()
                        .all(|owner| DUPLICATE_EFFECT_FILES.contains(&owner.as_str()))
                        && owners.iter().min() == Some(&&target))
            })
            .cloned()
            .collect();
        keep_lists.insert(target, kept);
    }
    keep_lists
}

fn baseline_entry_bytes(
    tf2_root: &Path,
    data_dir: &Path,
    state: &PreloaderState,
    entries: &BTreeMap<String, VpkEntryLocation>,
    rel: &str,
) -> Result<Vec<u8>, String> {
    let entry = entries
        .get(rel)
        .ok_or_else(|| format!("{rel} is missing from {MISC_VPK}"))?;
    let live = read_particle_entry_bounded(&misc_vpk_path(tf2_root), entry)?;
    // Stock bytes in place are the baseline even for a tracked entry: a game
    // update replaced the patch, and the snapshot describes the old file.
    if is_stock(&live, entry) {
        return Ok(live);
    }
    let Some(patched) = state.patched.get(rel) else {
        return Err(format!(
            "{rel} is not stock. Repair TF2 through Steam before applying mods."
        ));
    };

    let original = read_snapshot_bounded(data_dir, rel)
        .map_err(|err| format!("Could not prepare {rel}: {err}"))?;
    if original.len() != entry.length as usize
        || (!patched.original_sha256.is_empty() && sha256_hex(&original) != patched.original_sha256)
        || !is_stock(&original, entry)
    {
        return Err(format!(
            "Could not prepare {rel}: its recovery snapshot no longer matches TF2's stock entry."
        ));
    }
    if !patched.patched_sha256.is_empty() && sha256_hex(&live) != patched.patched_sha256 {
        return Err(format!(
            "Could not prepare {rel}: the installed selection changed outside execs."
        ));
    }
    Ok(original)
}

fn decode_baseline(
    tf2_root: &Path,
    data_dir: &Path,
    state: &PreloaderState,
    entries: &BTreeMap<String, VpkEntryLocation>,
    rel: &str,
) -> Result<PcfFile, String> {
    let bytes = baseline_entry_bytes(tf2_root, data_dir, state, entries, rel)?;
    decode_pcf(&bytes).map_err(|err| format!("{rel}: {}", err.0))
}

/// One particle entry the plan writes, already shrunk and padded to its stock
/// slot. A DX8 twin gets its own entry carrying the same bytes.
pub(crate) struct PlannedPatch {
    rel: String,
    owner: String,
    padded: Vec<u8>,
}

/// Selection B, fully read, decoded, transformed and packed while selection A
/// is still byte-for-byte live. The write phase executes this plan after the
/// restore pass instead of deriving it again, so every deterministic
/// archive/CRC/decode failure is discovered before A's restore begins and the
/// expensive work runs once per apply.
///
/// A plan is bound to the exact preloader state and `tf2_misc` directory it
/// was derived from. The write phase re-derives it when either has changed.
pub(crate) struct PreloaderPlan {
    selection: PreloaderSelection,
    profile_id: Option<String>,
    state: PreloaderState,
    entries: BTreeMap<String, VpkEntryLocation>,
    /// Entries the write phase may patch; the recovery transaction snapshots
    /// them before the first write.
    touched: BTreeSet<String>,
    patches: Vec<PlannedPatch>,
    /// The complete `execs-preloader.vpk`, or `None` when nothing is packed.
    custom_vpk: Option<Vec<u8>>,
    skipped: Vec<SkipNotice>,
    synthesized_vmts: usize,
    relocated_model_materials: usize,
}

impl PreloaderPlan {
    /// Whether this plan was derived from exactly these inputs. Anything else
    /// (a recovered transaction, adopted snapshots, a game update, another
    /// selection or owner) re-derives the plan under the same write gate.
    fn derived_from(
        &self,
        selection: &PreloaderSelection,
        profile: Option<&ProfileContext>,
        state: &PreloaderState,
        entries: &BTreeMap<String, VpkEntryLocation>,
    ) -> bool {
        &self.selection == selection
            && self.profile_id.as_deref() == profile.map(|p| p.id.as_str())
            && &self.state == state
            && &self.entries == entries
    }
}

#[cfg(test)]
thread_local! {
    /// How many plans this thread derived; tests pin one derivation per apply.
    pub(crate) static PLAN_DERIVATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Read, decode, transform, and pack selection B while selection A is still
/// byte-for-byte live. Baseline particle bytes come from execs' verified
/// snapshots for entries A patched and from the live archive otherwise, so the
/// result is the same one the old apply derived after its restore pass.
pub(super) fn plan_preloader_selection(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    state: &PreloaderState,
    entries: &BTreeMap<String, VpkEntryLocation>,
    profile: Option<&ProfileContext>,
) -> Result<PreloaderPlan, String> {
    plan_with_particle_baseline(
        tf2_root, data_dir, zip_path, selection, state, entries, profile, None,
    )
}

struct ParticleBaseline {
    untracked: Vec<String>,
    roots_by_file: BTreeMap<String, Vec<String>>,
}

fn stock_particle_roots(
    tf2_root: &Path,
    data_dir: &Path,
    state: &PreloaderState,
    entries: &BTreeMap<String, VpkEntryLocation>,
) -> BTreeMap<String, Vec<String>> {
    let mut roots_by_file = BTreeMap::new();
    for rel in entries.keys() {
        let Some(name) = rel.strip_prefix("particles/") else {
            continue;
        };
        if name.contains('/') || !name.ends_with(".pcf") || name.ends_with("_dx80.pcf") {
            continue;
        }
        if let Ok(vanilla) = decode_baseline(tf2_root, data_dir, state, entries, rel) {
            roots_by_file.insert(name.to_string(), find_root_systems(&vanilla));
        }
    }
    roots_by_file
}

#[allow(clippy::too_many_arguments)]
fn plan_with_particle_baseline(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    state: &PreloaderState,
    entries: &BTreeMap<String, VpkEntryLocation>,
    profile: Option<&ProfileContext>,
    baseline: Option<&ParticleBaseline>,
) -> Result<PreloaderPlan, String> {
    #[cfg(test)]
    PLAN_DERIVATIONS.with(|count| count.set(count.get() + 1));
    // Opening the selection verifies every direct author file exactly once.
    let mut archive = selection_archive(data_dir, zip_path, selection)?;
    let catalog = selection_catalog(zip_path, selection)?;
    for name in &selection.addons {
        if !catalog.addons.iter().any(|addon| &addon.id == name) {
            return Err(format!("Unknown addon: {name}"));
        }
    }
    for name in &selection.particle_mods {
        if !catalog
            .particle_mods
            .iter()
            .any(|particle| &particle.name == name)
        {
            return Err(format!("Unknown particle mod: {name}"));
        }
    }
    let profile_mods =
        resolve_profile_particle_mods(tf2_root, &selection.profile_particle_mods, profile)?;
    let checked_untracked;
    let untracked = if let Some(baseline) = baseline {
        &baseline.untracked
    } else {
        checked_untracked = untracked_modified_particles(&misc_vpk_path(tf2_root), entries, state)?;
        &checked_untracked
    };
    if !untracked.is_empty() {
        return Err(format_unresolved(
            "TF2 contains particle files execs cannot restore; repair the game through Steam before applying mods",
            untracked,
        ));
    }

    let mut skipped = Vec::new();
    // Particle worklist: selection order, later mods win a contested file.
    let mut work: BTreeMap<String, WorkItem> = BTreeMap::new();
    for mod_name in &selection.particle_mods {
        let prefix = format!("mods/particles/{mod_name}/actual_particles/");
        for index in 0..archive.len() {
            let mut entry = archive
                .by_index(index)
                .map_err(|err| format!("Could not read the mod library: {err}"))?;
            let path = entry.name().replace('\\', "/");
            let Some(file) = path.strip_prefix(&prefix) else {
                continue;
            };
            // The engine looks paths up lowercased; so does every slot below.
            let file = file.to_ascii_lowercase();
            if file.contains('/') || !file.ends_with(".pcf") || entry.is_dir() {
                continue;
            }
            let mut bytes = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut bytes)
                .map_err(|err| format!("Could not read {path}: {err}"))?;
            let target = if file == "blood_trail.pcf" {
                // blood_trail's own slot is too small for any mod; the same
                // systems also load from npc_fx, which has room.
                "npc_fx.pcf".to_string()
            } else {
                file
            };
            if let Some(previous) = work.get(&target) {
                skipped.push(SkipNotice {
                    file: target.clone(),
                    mod_name: previous.mod_name.clone(),
                    reason: format!("overridden by {mod_name}"),
                });
            }
            work.insert(
                target.clone(),
                WorkItem {
                    target,
                    mod_name: mod_name.clone(),
                    bytes,
                    profile_source: false,
                },
            );
        }
    }
    // The profile's own mods are queued after the library's, so a mod the user
    // brought in wins a file the library also supplies.
    if let Some((profile_id, sources)) = &profile_mods {
        let profiles = profile
            .map(|p| p.profiles.clone())
            .unwrap_or_else(profiles_dir);
        for source in sources {
            for pcf in &source.pcf_files {
                let bytes = read_mod_pcf(&profiles, profile_id, &source.mod_id, pcf)
                    .map_err(|err| err.message())?
                    .ok_or_else(|| {
                        format!("{} is no longer installed on this profile.", source.name)
                    })?;
                let file = pcf.to_ascii_lowercase();
                let target = if file == "blood_trail.pcf" {
                    // Same rule as the library's mods: blood_trail's own slot
                    // is too small, and npc_fx loads the same systems.
                    "npc_fx.pcf".to_string()
                } else {
                    file
                };
                if let Some(previous) = work.get(&target) {
                    skipped.push(SkipNotice {
                        file: target.clone(),
                        mod_name: previous.mod_name.clone(),
                        reason: format!("overridden by {}", source.name),
                    });
                }
                work.insert(
                    target.clone(),
                    WorkItem {
                        target,
                        mod_name: source.name.clone(),
                        bytes,
                        profile_source: true,
                    },
                );
            }
        }
    }

    // Rebuild the duplicate-carrier files whenever particle mods are in play
    // and a mod did not already replace them outright.
    if !selection.particle_mods.is_empty() || profile_mods.is_some() {
        let checked_roots;
        let roots_by_file = if let Some(baseline) = baseline {
            &baseline.roots_by_file
        } else {
            checked_roots = stock_particle_roots(tf2_root, data_dir, state, entries);
            &checked_roots
        };
        for (target, keep) in rebuild_keep_lists(roots_by_file) {
            if work.contains_key(&target) {
                continue;
            }
            let rel = format!("particles/{target}");
            let vanilla = decode_baseline(tf2_root, data_dir, state, entries, &rel)?;
            let rebuilt = extract_elements(&vanilla, &keep).map_err(|err| err.0)?;
            let bytes = encode_pcf(&rebuilt).map_err(|err| err.0)?;
            work.insert(
                target.clone(),
                WorkItem {
                    target,
                    mod_name: "stock rebuild".into(),
                    bytes,
                    profile_source: false,
                },
            );
        }
    }

    // Disguise ground truth for the parent-collision rule.
    let disguise = if work.is_empty() {
        None
    } else {
        Some(decode_baseline(
            tf2_root,
            data_dir,
            state,
            entries,
            "particles/disguise.pcf",
        )?)
    };
    let disguise_parents = disguise
        .as_ref()
        .map(get_parent_elements)
        .unwrap_or_default();
    let stock_ceiling = largest_stock_particle(entries);
    let mut touched = BTreeSet::new();
    let mut patches = Vec::new();
    let mut refused_profile_sources = Vec::new();
    for item in work.values() {
        let mut skip = |reason: String, skipped: &mut Vec<SkipNotice>| {
            if item.profile_source {
                refused_profile_sources
                    .push(format!("{} ({}): {reason}", item.mod_name, item.target));
            }
            skipped.push(SkipNotice {
                file: item.target.clone(),
                mod_name: item.mod_name.clone(),
                reason,
            });
        };
        if !entries.contains_key(&format!("particles/{}", item.target)) {
            skip(
                "is a new particle file, not a replacement for one of TF2's own, so it can't load on Casual servers. The pack's own particles_manifest.txt doesn't change that".into(),
                &mut skipped,
            );
            continue;
        }
        if item.bytes.len() > stock_ceiling {
            skip(
                format!(
                    "is {} bytes, larger than any stock particle file ({} bytes); not decoded",
                    item.bytes.len(),
                    stock_ceiling
                ),
                &mut skipped,
            );
            continue;
        }
        let decoded = match decode_pcf(&item.bytes) {
            Ok(decoded) => decoded,
            Err(err) => {
                skip(format!("could not parse: {}", err.0), &mut skipped);
                continue;
            }
        };
        let mut processed = if item.target == "disguise.pcf" {
            update_materials(
                disguise
                    .as_ref()
                    .ok_or("particles/disguise.pcf was not decoded")?,
                &decoded,
            )
        } else if check_parents(&decoded, &disguise_parents) {
            skip(
                "redefines spy disguise systems, which must stay stock".into(),
                &mut skipped,
            );
            continue;
        } else {
            decoded
        };
        if let Err(err) = remove_duplicate_elements(&mut processed) {
            skip(format!("could not shrink: {}", err.0), &mut skipped);
            continue;
        }
        let encoded = match encode_pcf(&processed) {
            Ok(encoded) => encoded,
            Err(err) => {
                skip(format!("could not re-encode: {}", err.0), &mut skipped);
                continue;
            }
        };
        let mut targets = vec![format!("particles/{}", item.target)];
        let stem = item.target.trim_end_matches(".pcf");
        if DX8_TWIN_STEMS.contains(&stem) {
            let twin = format!("{stem}_dx80.pcf");
            let rel = format!("particles/{twin}");
            // A mod's own DX8 file wins over the copy made here.
            if entries.contains_key(&rel) && !work.contains_key(&twin) {
                targets.push(rel);
            }
        }
        for target in targets {
            let Some(entry) = entries.get(&target) else {
                skip(
                    format!("{target} is not part of the stock game"),
                    &mut skipped,
                );
                continue;
            };
            if entry.preload_len != 0 {
                skip(format!("{target} uses an unsupported layout"), &mut skipped);
                continue;
            }
            if encoded.len() > entry.length as usize {
                skip(
                    format!(
                        "{} is {} bytes over the stock budget even after shrinking",
                        target,
                        encoded.len() - entry.length as usize
                    ),
                    &mut skipped,
                );
                continue;
            }
            baseline_entry_bytes(tf2_root, data_dir, state, entries, &target)?;
            let mut padded = encoded.clone();
            padded.resize(entry.length as usize, b' ');
            touched.insert(target.clone());
            patches.push(PlannedPatch {
                rel: target,
                owner: item.mod_name.clone(),
                padded,
            });
        }
    }

    // A profile source is offered as one complete choice. Never save it as
    // installed when any of its effective files cannot actually be patched.
    // This is also the authoritative check for clients bypassing the UI.
    if !refused_profile_sources.is_empty() {
        return Err(format_unresolved(
            "These profile particles cannot be applied; the installed selection was kept",
            &refused_profile_sources,
        ));
    }

    // Custom content: particle-mod support files plus the selected addons.
    // Inner paths keep their game-relative shape (materials/…, scripts/…).
    let mut custom: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let copy_zip_tree = |archive: &mut SelectionArchive,
                         prefix: &str,
                         custom: &mut BTreeMap<String, Vec<u8>>,
                         allow: &dyn Fn(&str) -> bool|
     -> Result<(), String> {
        for index in 0..archive.len() {
            let mut entry = archive
                .by_index(index)
                .map_err(|err| format!("Could not read the mod library: {err}"))?;
            if entry.is_dir() {
                continue;
            }
            let path = entry.name().replace('\\', "/");
            let Some(inner) = path.strip_prefix(prefix) else {
                continue;
            };
            // Lowercased once here: the engine looks paths up that way, the
            // pack writer stores them that way, and every check below (stock
            // shadowing, relocation, synthesis) compares against lowercase
            // stock paths.
            let inner = inner.to_ascii_lowercase();
            if inner.is_empty() || inner.contains("..") || !allow(&inner) {
                continue;
            }
            let mut bytes = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut bytes)
                .map_err(|err| format!("Could not read {path}: {err}"))?;
            scrub_ignorez(&inner, &mut bytes);
            custom.insert(inner, bytes);
        }
        Ok(())
    };
    for mod_name in &selection.particle_mods {
        copy_zip_tree(
            &mut archive,
            &format!("mods/particles/{mod_name}/"),
            &mut custom,
            &|inner| {
                (inner.starts_with("materials/") || inner.starts_with("scripts/"))
                    && !is_excluded_addon_file(inner)
            },
        )?;
    }
    let mut addon_owner: BTreeMap<String, String> = BTreeMap::new();
    for mod_name in &selection.addons {
        let before: BTreeSet<String> = custom.keys().cloned().collect();
        copy_zip_tree(
            &mut archive,
            &format!("mods/addons/{mod_name}/"),
            &mut custom,
            &|inner| !is_excluded_addon_file(inner),
        )?;
        for rel in custom.keys() {
            if !before.contains(rel) {
                addon_owner.insert(rel.clone(), mod_name.clone());
            }
        }
    }

    // Files that duplicate an asset handled by another route (particles are
    // patched in place; sound has no relocation path) would be dead weight or
    // actively conflict, so drop those and say so. Materials and models stay:
    // the preloader exists to carry exactly those into Casual.
    let mut dropped: BTreeMap<String, usize> = BTreeMap::new();
    // The three official trees are parsed once per plan and shared, instead
    // of each helper re-reading them.
    let stock_tables = stock_entry_tables(tf2_root);
    for rel in stock_shadowing_paths(&stock_tables, &custom) {
        custom.remove(&rel);
        let owner = addon_owner.get(&rel).cloned().unwrap_or_default();
        *dropped.entry(owner).or_default() += 1;
    }
    for (mod_name, count) in dropped {
        skipped.push(SkipNotice {
            file: format!("{count} file{}", if count == 1 { "" } else { "s" }),
            mod_name,
            reason: "duplicates a stock asset execs handles outside tf/custom".into(),
        });
    }
    // A texture with no material beside it is a checkerboard in game, so give
    // every orphan one. This runs before relocation: the stock material it
    // borrows lives at the texture's original path, and a synthesized one
    // picks its shader from that path too.
    let synthesized_vmts = synthesize_missing_vmts(&stock_tables, &mut custom);
    // Model materials cannot serve from their stock paths, so move them under
    // the console/ root and repoint the models that reference them.
    let relocated_model_materials = relocate_model_materials(&mut custom);
    let custom_vpk = (!custom.is_empty()).then(|| write_vpk_v2(&custom));
    if custom_vpk.is_some() || !touched.is_empty() {
        preflight_gameinfo_bypass(tf2_root, data_dir, true)?;
    }
    Ok(PreloaderPlan {
        selection: selection.clone(),
        profile_id: profile.map(|p| p.id.clone()),
        state: state.clone(),
        entries: entries.clone(),
        touched,
        patches,
        custom_vpk,
        skipped,
        synthesized_vmts,
        relocated_model_materials,
    })
}

pub fn apply_preloader_selection(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    running_names: &[String],
) -> Result<PreloaderReport, String> {
    apply_preloader_selection_with_sampler(
        tf2_root,
        data_dir,
        zip_path,
        selection,
        running_names,
        &live_process_names,
    )
}

/// Build the smallest replacement selection that removes particle sources
/// unavailable on the active profile. Pass no IDs before switching profiles:
/// 0.1.3 stores patches globally and cannot carry those source choices across
/// a switch. Library addons and particles remain selected and are rebuilt so
/// a profile mod that overrode a library particle cannot leave its bytes live.
/// This is read-only; the caller applies the plan under the existing write gate.
pub fn profile_particle_cleanup_selection(
    data_dir: &Path,
    available_mod_ids: &[String],
) -> Result<Option<PreloaderSelection>, String> {
    let state = load_state(data_dir)?;
    let retained: Vec<_> = state
        .profile_particle_mods
        .iter()
        .filter(|id| available_mod_ids.contains(id))
        .cloned()
        .collect();
    if retained.len() == state.profile_particle_mods.len() {
        return Ok(None);
    }
    Ok(Some(PreloaderSelection {
        addons: state.addons,
        particle_mods: state.particle_mods,
        profile_particle_mods: retained,
    }))
}

pub fn apply_preloader_selection_with_sampler(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
) -> Result<PreloaderReport, String> {
    apply_preloader_selection_transactional(
        tf2_root,
        data_dir,
        zip_path,
        selection,
        running_names,
        process_sampler,
        &|| Ok(()),
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_preloader_selection_transactional(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
    before_final_state_save: &dyn Fn() -> Result<(), String>,
    profile: Option<&ProfileContext>,
    prepared: Option<&PreloaderPlan>,
) -> Result<PreloaderReport, String> {
    crate::vpk::with_directory_memo(|| {
        apply_selection_transactional_in_memo(
            tf2_root,
            data_dir,
            zip_path,
            selection,
            running_names,
            process_sampler,
            before_final_state_save,
            profile,
            prepared,
        )
    })
}

#[allow(clippy::too_many_arguments)]
fn apply_selection_transactional_in_memo(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
    before_final_state_save: &dyn Fn() -> Result<(), String>,
    profile: Option<&ProfileContext>,
    prepared: Option<&PreloaderPlan>,
) -> Result<PreloaderReport, String> {
    refuse_if_running_among(running_names).map_err(|err| err.message().to_string())?;
    recover_transaction(tf2_root, data_dir, running_names, process_sampler)?;
    let vpk_path = misc_vpk_path(tf2_root);
    if !live_file_exists(tf2_root, &vpk_path, MISC_VPK)? {
        return Err(format!(
            "{MISC_VPK} was not found — is the TF2 folder right?"
        ));
    }
    let entries = map_vpk_entries(&vpk_path).map_err(|err| err.message())?;
    let mut existing_state = load_state(data_dir)?;
    discover_orphaned_snapshots_readonly(data_dir, &mut existing_state, Some(&entries));

    // Every fallible read/decode and the complete custom VPK build happens
    // while selection A is still installed. A corrupt payload in B therefore
    // cannot uninstall A; the journal below covers only races/I/O failures in
    // the subsequent write phase. A caller's earlier plan is reused only when
    // it was derived from exactly this state and archive directory.
    let derived;
    let plan = match prepared {
        Some(plan) if plan.derived_from(selection, profile, &existing_state, &entries) => plan,
        _ => {
            derived = plan_preloader_selection(
                tf2_root,
                data_dir,
                zip_path,
                selection,
                &existing_state,
                &entries,
                profile,
            )?;
            &derived
        }
    };
    let mut touched_entries = plan.touched.clone();
    // An entry the game removed has no live bytes to put back.
    touched_entries.extend(
        existing_state
            .patched
            .keys()
            .filter(|rel| entries.contains_key(*rel))
            .cloned(),
    );

    let mut transaction =
        PreloaderTransaction::begin(tf2_root, data_dir, &entries, &touched_entries)?;
    let applied = apply_preloader_selection_inner(
        tf2_root,
        data_dir,
        plan,
        running_names,
        process_sampler,
        before_final_state_save,
        profile,
    );
    match applied {
        Ok(report) => {
            if let Err(commit_error) = transaction.commit() {
                if !commit_error.rollback_safe {
                    return Err(format!(
                        "The new preloader selection was applied, but its durable commit could not be confirmed; recovery remains pending: {}",
                        commit_error.message()
                    ));
                }
                return match transaction.rollback(running_names, process_sampler) {
                    Ok(()) => Err(format!(
                        "Could not commit the preloader selection; the previous selection was restored: {commit_error}"
                    )),
                    Err(rollback_error) => Err(format!(
                        "Could not commit the preloader selection ({commit_error}); recovery is still pending: {rollback_error}"
                    )),
                };
            }
            Ok(report)
        }
        Err(error) => match transaction.rollback(running_names, process_sampler) {
            Ok(()) => Err(error),
            Err(rollback_error) => Err(format!(
                "{error}; the previous selection could not yet be restored and recovery remains pending: {rollback_error}"
            )),
        },
    }
}

/// The write phase: restore selection A, then write the plan for B. Nothing
/// here reads the mod sources or decodes a particle file again.
fn apply_preloader_selection_inner(
    tf2_root: &Path,
    data_dir: &Path,
    plan: &PreloaderPlan,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
    before_final_state_save: &dyn Fn() -> Result<(), String>,
    profile: Option<&ProfileContext>,
) -> Result<PreloaderReport, String> {
    refuse_if_running_among(running_names).map_err(|err| err.message().to_string())?;
    let vpk_path = misc_vpk_path(tf2_root);
    if !live_file_exists(tf2_root, &vpk_path, MISC_VPK)? {
        return Err(format!(
            "{MISC_VPK} was not found — is the TF2 folder right?"
        ));
    }

    let mut report = PreloaderReport::default();
    let mut state = load_state(data_dir)?;

    // A resized VPK usually means a game update, but it is also what a change
    // in how the fingerprint is measured looks like — and tracking is the only
    // record of which entries we patched, so discarding it on that signal
    // strands patched files with no stock bytes left anywhere. The signal only
    // raises `baseline_reset`: the restore pass below judges every entry
    // against the directory's own stock CRC, which is right whatever resized
    // the archive. Mtime drift is not even a signal — our own patches and a
    // partially-failed restore both touch it.
    let fingerprint = vpk_fingerprint(&vpk_path)?;
    if !state.patched.is_empty() && state.vpk_len != 0 && state.vpk_len != fingerprint {
        report.baseline_reset = true;
    }

    let entries = map_vpk_entries(&vpk_path).map_err(|err| err.message())?;
    // The plan's slot sizes and padding came from one exact directory. A
    // different one now (Steam updating underneath) fails before anything is
    // restored, leaving selection A installed.
    if entries != plan.entries {
        return Err(format!(
            "{MISC_VPK} changed while the selection was being prepared. Wait for Steam to finish and try again."
        ));
    }

    // Record the current length now, after validation so a refused selection
    // leaves the "game updated" hint alone, and before the first write so
    // state saved mid-install already carries the right baseline for a
    // crash-recovery run.
    state.vpk_len = fingerprint;
    save_state(data_dir, &state)?;

    adopt_orphaned_snapshots(data_dir, &mut state, Some(&entries));
    // Do not let a stale patch from another tool become an input to the
    // duplicate-carrier rebuild. This preflight happens before restoring the
    // current selection so a refusal leaves that install wholly intact.
    let untracked = untracked_modified_particles(&vpk_path, &entries, &state)?;
    if !untracked.is_empty() {
        return Err(format_unresolved(
            "TF2 contains particle files execs cannot restore; repair the game through Steam before applying mods",
            &untracked,
        ));
    }

    let before_official_write =
        || refuse_if_running_among(process_sampler()).map_err(|err| err.message().to_string());
    let failures = restore_patched_entries(
        tf2_root,
        data_dir,
        &mut state,
        &entries,
        &before_official_write,
    )?;
    if !failures.is_empty() || !state.patched.is_empty() {
        return Err(format_unresolved(
            "The previous particle install could not be completely restored; its support files and selection were kept for a retry",
            &failures,
        ));
    }
    let after_restore = untracked_modified_particles(&vpk_path, &entries, &state)?;
    if !after_restore.is_empty() {
        return Err(format_unresolved(
            "Restored particle files are not stock; repair the game through Steam before applying mods",
            &after_restore,
        ));
    }
    // Nothing from the old selection is installed any more. Record that now,
    // so a failure later in this run cannot leave state.json advertising mods
    // the restore pass just removed — and take the previous pack off disk for
    // the same reason, since state no longer claims what it carried.
    state.addons.clear();
    state.particle_mods.clear();
    state.profile_particle_mods.clear();
    state.skipped.clear();
    save_state(data_dir, &state)?;
    let custom_vpk = tf2_root.join("tf").join("custom").join(PRELOADER_VPK);
    if live_file_exists(tf2_root, &custom_vpk, PRELOADER_VPK)? {
        before_official_write()?;
        remove_file_force_within(tf2_root, &custom_vpk)
            .map_err(|err| format!("Could not remove the previous {PRELOADER_VPK}: {err}"))?;
    }

    report.skipped.extend(plan.skipped.iter().cloned());
    for patch in &plan.patches {
        let target_rel = &patch.rel;
        let entry = entries
            .get(target_rel)
            .ok_or_else(|| format!("{target_rel} is missing from {MISC_VPK}"))?;
        let current = read_particle_entry_bounded(&vpk_path, entry)?;
        let current_is_stock = is_stock(&current, entry);
        if !current_is_stock {
            return Err(format!(
                "{target_rel} changed after the stock preflight; leaving it alone. Wait for Steam to finish and try again."
            ));
        }
        if let Some(patched) = state.patched.get_mut(target_rel) {
            patched.owner = patch.owner.clone();
            patched.rel = target_rel.clone();
            // Still tracked only because an earlier restore could not
            // finish. If stock bytes have since appeared in place (Steam's
            // verify), they beat whatever the snapshot holds.
            if current_is_stock && !patched.pristine {
                write_snapshot(data_dir, target_rel, &current, true)?;
                patched.original_sha256 = sha256_hex(&current);
                patched.pristine = true;
            } else if !sidecar_path(data_dir, target_rel).is_file() {
                // A snapshot from before sidecars existed: describe it now
                // so it can be recognised without state.json.
                if let Ok(existing) = read_snapshot_bounded(data_dir, target_rel) {
                    write_snapshot(data_dir, target_rel, &existing, patched.pristine)?;
                }
            }
        } else {
            // A snapshot left behind by an interrupted run holds the
            // pristine bytes while the entry itself may already carry a
            // patch — an existing snapshot of the right size beats the
            // current bytes, and only bytes the directory CRC vouches for
            // beat it in turn.
            let existing = read_snapshot_bounded(data_dir, target_rel)
                .ok()
                .filter(|existing| existing.len() == entry.length as usize);
            let (original, pristine) = if current_is_stock {
                (current.clone(), true)
            } else if let Some(existing) = existing {
                let pristine = is_stock(&existing, entry);
                (existing, pristine)
            } else {
                (current.clone(), false)
            };
            // Written even when the bytes already match: the sidecar is
            // what lets a later run recognise the snapshot on its own.
            write_snapshot(data_dir, target_rel, &original, pristine)?;
            if !pristine {
                // The entry was modified before execs ever touched it.
                // Patching goes ahead (refusing would leave the foreign
                // bytes in place just the same), but the user has to know
                // that Restore can only reach these bytes, not stock.
                report.skipped.push(SkipNotice {
                    file: target_rel.clone(),
                    mod_name: String::new(),
                    reason: "was already modified before execs first patched it (an earlier install or another tool); Restore stock files can only put those bytes back — verify game files in Steam for the true stock file".into(),
                });
            }
            state.patched.insert(
                target_rel.clone(),
                PatchedEntry {
                    owner: patch.owner.clone(),
                    original_sha256: sha256_hex(&original),
                    patched_sha256: String::new(),
                    rel: target_rel.clone(),
                    pristine,
                },
            );
        }
        // Track before writing: a crash mid-patch must leave the entry
        // marked patched so the next run restores it from the snapshot.
        save_state(data_dir, &state)?;
        patch_vpk_entry_if_unchanged(&vpk_path, entry, Some(&current), &patch.padded, || {
            before_official_write().map_err(VpkError)
        })
        .map_err(|err| err.message())?;
        // Recorded only after the write lands, so a crash mid-patch leaves
        // it empty and the restore falls back to the size check alone
        // rather than refusing on bytes that were never fully written.
        if let Some(patched) = state.patched.get_mut(target_rel) {
            patched.patched_sha256 = sha256_hex(&patch.padded);
        }
        save_state(data_dir, &state)?;
        report.patched_files.push(target_rel.clone());
    }

    report.synthesized_vmts = plan.synthesized_vmts;
    report.relocated_model_materials = plan.relocated_model_materials;
    if let Some(packed) = &plan.custom_vpk {
        before_official_write()?;
        write_atomic_within(tf2_root, &custom_vpk, packed)
            .map_err(|err| format!("Could not write {PRELOADER_VPK}: {err}"))?;
        report.custom_vpk_written = true;
    }

    // "Uncheck everything, Apply" must not leave an edited official file
    // behind with nothing installed; the bypass only goes on when there is
    // something for it to carry.
    if plan.custom_vpk.is_some() || !report.patched_files.is_empty() {
        set_gameinfo_bypass_with_sampler(tf2_root, data_dir, true, running_names, process_sampler)?;
    }
    // Report what actually happened: a gameinfo.txt without the expected
    // line means the bypass is not in effect.
    report.gameinfo_bypassed = gameinfo_bypass_state(tf2_root)?.enabled;

    // Patched particle files execs holds no snapshot for cannot be restored
    // from here and may point at materials this install no longer ships.
    for rel in untracked_modified_particles(&vpk_path, &entries, &state)? {
        report.skipped.push(SkipNotice {
            file: rel,
            mod_name: String::new(),
            reason: UNTRACKED_REASON.into(),
        });
    }

    let selection = &plan.selection;
    state.schema = 1;
    state.vpk_len = vpk_fingerprint(&vpk_path)?;
    state.addons = selection.addons.clone();
    state.particle_mods = selection.particle_mods.clone();
    state.profile_particle_mods = selection.profile_particle_mods.clone();
    state.skipped = report.skipped.clone();
    state.selection_profile = profile.map(|p| p.id.clone());
    if report.gameinfo_bypassed {
        super::state::set_bypass_intent(&mut state, tf2_root, true)?;
    }
    before_final_state_save()?;
    save_state(data_dir, &state)?;

    report.addons_installed = selection.addons.clone();
    report.particle_mods_installed = selection.particle_mods.clone();
    Ok(report)
}

#[cfg(test)]
pub(crate) fn apply_preloader_selection_with_final_state_hook(
    tf2_root: &Path,
    data_dir: &Path,
    zip_path: &Path,
    selection: &PreloaderSelection,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
    before_final_state_save: &dyn Fn() -> Result<(), String>,
) -> Result<PreloaderReport, String> {
    apply_preloader_selection_transactional(
        tf2_root,
        data_dir,
        zip_path,
        selection,
        running_names,
        process_sampler,
        before_final_state_save,
        None,
        None,
    )
}

/// The active profile's mods a selection names, resolved to their particle
/// listings. `None` when the selection names none, so an apply that only uses
/// the library never touches the profile library at all.
fn resolve_profile_particle_mods(
    tf2_root: &Path,
    ids: &[String],
    profile: Option<&ProfileContext>,
) -> Result<Option<(String, Vec<ParticleSource>)>, String> {
    if ids.is_empty() {
        return Ok(None);
    }
    let profiles = profile
        .map(|p| p.profiles.clone())
        .unwrap_or_else(profiles_dir);
    let library = load_library_from(&profiles, Some(tf2_root)).map_err(|err| err.message())?;
    let profile_id = profile
        .map(|p| p.id.clone())
        .or(library.active_profile_id)
        .ok_or(
            "Save or switch to a profile before using its own mods as particle sources."
                .to_string(),
        )?;
    let available =
        profile_particle_sources_from(&profiles, &profile_id).map_err(|err| err.message())?;
    let mut resolved = Vec::with_capacity(ids.len());
    for id in ids {
        let source = available
            .iter()
            .find(|source| &source.mod_id == id)
            .ok_or_else(|| format!("Unknown profile mod: {id}"))?;
        resolved.push(source.clone());
    }
    Ok(Some((profile_id, resolved)))
}

/// Check the same complete plan used by Apply without starting a transaction,
/// repairing snapshots, or writing any files. A successful check is conditional
/// on this install and source: Apply still checks the combined selection again.
pub fn qualify_profile_particle_sources(
    tf2_root: &Path,
    data_dir: &Path,
    profiles: &Path,
    profile_id: &str,
    sources: &mut [ParticleSource],
) -> Result<(), String> {
    if sources.is_empty() {
        return Ok(());
    }
    crate::vpk::with_directory_memo(|| {
        let baseline = (|| {
            let entries = map_vpk_entries(&misc_vpk_path(tf2_root)).map_err(|err| err.message())?;
            let mut state = load_state_for_snapshot_recovery(data_dir)?;
            discover_orphaned_snapshots_readonly(data_dir, &mut state, Some(&entries));
            Ok::<_, String>((entries, state))
        })();
        let (entries, state) = match baseline {
            Ok(baseline) => baseline,
            Err(reason) => {
                for source in sources {
                    source.unavailable_reason = Some(format!(
                        "Particle compatibility could not be checked: {reason}"
                    ));
                }
                return Ok(());
            }
        };
        let profile = ProfileContext {
            profiles: profiles.to_path_buf(),
            id: profile_id.to_string(),
        };
        // Scan/decode the stock archive once for this read-only report.
        // Apply never reuses these facts and checks the install afresh.
        let mut particle_baseline: Option<Result<ParticleBaseline, String>> = None;
        for source in sources {
            // New filenames cannot be made loadable just by accepting their
            // manifest. No guessed filename aliases or partial graph merges.
            let unsupported: Vec<_> = source
                .pcf_files
                .iter()
                .filter(|file| {
                    let file = file.to_ascii_lowercase();
                    let target = if file == "blood_trail.pcf" {
                        "npc_fx.pcf"
                    } else {
                        &file
                    };
                    !entries.contains_key(&format!("particles/{target}"))
                })
                .cloned()
                .collect();
            if !unsupported.is_empty() {
                source.unavailable_reason = Some(format!(
                    "{} is a new particle file, not a replacement for one of TF2's own, so it can't load on Casual servers. The pack's own particles_manifest.txt doesn't change that.",
                    unsupported.join(", ")
                ));
                continue;
            }
            let baseline = particle_baseline.get_or_insert_with(|| {
                Ok(ParticleBaseline {
                    untracked: untracked_modified_particles(
                        &misc_vpk_path(tf2_root),
                        &entries,
                        &state,
                    )?,
                    roots_by_file: stock_particle_roots(tf2_root, data_dir, &state, &entries),
                })
            });
            let baseline = match baseline {
                Ok(baseline) => baseline,
                Err(reason) => {
                    source.unavailable_reason = Some(format!(
                        "Particle compatibility could not be checked: {reason}"
                    ));
                    continue;
                }
            };
            let selection = PreloaderSelection {
                profile_particle_mods: vec![source.mod_id.clone()],
                ..PreloaderSelection::default()
            };
            source.unavailable_reason = plan_with_particle_baseline(
                tf2_root,
                data_dir,
                Path::new(""), // Profile-only plans never open the default library.
                &selection,
                &state,
                &entries,
                Some(&profile),
                Some(baseline),
            )
            .err();
        }
        Ok(())
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RevertReport {
    pub restored_files: Vec<String>,
    pub failures: Vec<String>,
    pub gameinfo_restored: bool,
    pub custom_vpk_removed: bool,
}

/// Put every stock byte back: restore patched entries from snapshots,
/// uncomment gameinfo.txt, and remove the custom VPK.
pub fn revert_preloader(
    tf2_root: &Path,
    data_dir: &Path,
    running_names: &[String],
) -> Result<RevertReport, String> {
    revert_preloader_with_sampler(tf2_root, data_dir, running_names, &live_process_names)
}

pub fn revert_preloader_with_sampler(
    tf2_root: &Path,
    data_dir: &Path,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
) -> Result<RevertReport, String> {
    crate::vpk::with_directory_memo(|| {
        revert_in_memo(tf2_root, data_dir, running_names, process_sampler)
    })
}

fn revert_in_memo(
    tf2_root: &Path,
    data_dir: &Path,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
) -> Result<RevertReport, String> {
    refuse_if_running_among(running_names).map_err(|err| err.message().to_string())?;
    recover_transaction(tf2_root, data_dir, running_names, process_sampler)?;
    let mut report = RevertReport::default();
    let mut state = load_state_for_snapshot_recovery(data_dir)?;
    let vpk_path = misc_vpk_path(tf2_root);
    if !live_file_exists(tf2_root, &vpk_path, MISC_VPK)? {
        return Err(format!(
            "Could not verify {MISC_VPK}; support files and the installed selection were kept: file not found"
        ));
    }

    // A resized VPK is not a reason to skip the restore: every entry is
    // judged against the directory's stock CRC (stock already in place →
    // untracked; our patch still there → snapshot written back; stock content
    // changed underneath → snapshot discarded and reported).
    let entries = map_vpk_entries(&vpk_path).map_err(|err| {
        format!(
            "Could not verify {MISC_VPK}; support files and the installed selection were kept: {}",
            err.message()
        )
    })?;
    adopt_orphaned_snapshots(data_dir, &mut state, Some(&entries));
    let before_official_write =
        || refuse_if_running_among(process_sampler()).map_err(|err| err.message().to_string());
    if !state.patched.is_empty() {
        let tracked: Vec<String> = state.patched.keys().cloned().collect();
        let failures = restore_patched_entries(
            tf2_root,
            data_dir,
            &mut state,
            &entries,
            &before_official_write,
        )?;
        for rel in tracked {
            if !failures.iter().any(|failure| failure.starts_with(&rel)) {
                report.restored_files.push(rel);
            }
        }
        report.failures.extend(failures);
    }
    // "Restore stock files" must not claim success over particle files it
    // has no stock bytes for.
    for rel in untracked_modified_particles(&vpk_path, &entries, &state)? {
        report.failures.push(format!("{rel}: {UNTRACKED_REASON}"));
    }
    if !report.failures.is_empty() || !state.patched.is_empty() {
        return Err(format_unresolved(
            "Restore is incomplete; support files and the installed selection were kept for a retry",
            &report.failures,
        ));
    }

    report.gameinfo_restored = set_gameinfo_bypass_with_sampler(
        tf2_root,
        data_dir,
        false,
        running_names,
        process_sampler,
    )?;
    super::state::set_bypass_intent(&mut state, tf2_root, false)?;

    let custom_vpk = tf2_root.join("tf").join("custom").join(PRELOADER_VPK);
    if live_file_exists(tf2_root, &custom_vpk, PRELOADER_VPK)? {
        before_official_write()?;
        remove_file_force_within(tf2_root, &custom_vpk)
            .map_err(|err| format!("Could not remove {PRELOADER_VPK}: {err}"))?;
        report.custom_vpk_removed = true;
    }

    // The restore deleted exactly the snapshots it consumed. Whatever is still
    // there — entries that failed to restore, or a snapshot nothing could
    // explain — stays for the next attempt; the folder goes only once empty.
    tidy_originals_dir(data_dir);
    if state.patched.is_empty() {
        state.vpk_len = 0;
    }
    state.addons.clear();
    state.particle_mods.clear();
    state.profile_particle_mods.clear();
    state.skipped.clear();
    save_state(data_dir, &state)?;
    Ok(report)
}

/// Finish a selection replacement interrupted before its commit marker.
/// Prepared journals restore the exact previous selection; committed journals
/// only discard their now-obsolete backups.
pub fn recover_pending_preloader(
    tf2_root: &Path,
    data_dir: &Path,
    running_names: &[String],
) -> Result<bool, String> {
    recover_pending_preloader_with_sampler(tf2_root, data_dir, running_names, &live_process_names)
}

pub fn recover_pending_preloader_with_sampler(
    tf2_root: &Path,
    data_dir: &Path,
    running_names: &[String],
    process_sampler: &dyn Fn() -> Vec<String>,
) -> Result<bool, String> {
    crate::vpk::with_directory_memo(|| {
        recover_transaction(tf2_root, data_dir, running_names, process_sampler)
    })
}

/// Remember which profile the shared preload cfg was enabled on, so a later
/// revert can clean it off that profile even if another one is active then.
pub fn record_preload_profile(data_dir: &Path, profile_id: &str) -> Result<(), String> {
    let mut state = load_state(data_dir)?;
    if !state.preload_profiles.iter().any(|id| id == profile_id) {
        state.preload_profiles.push(profile_id.to_string());
        save_state(data_dir, &state)?;
    }
    Ok(())
}

/// Snapshot the retry list without consuming it. Callers remove an id only
/// after that profile's preload cleanup succeeds, so one inaccessible profile
/// cannot erase recovery work for the next attempt.
pub fn preload_profiles(data_dir: &Path) -> Result<Vec<String>, String> {
    Ok(load_state(data_dir)?.preload_profiles)
}

pub fn forget_preload_profile(data_dir: &Path, profile_id: &str) -> Result<(), String> {
    let mut state = load_state(data_dir)?;
    let before = state.preload_profiles.len();
    state.preload_profiles.retain(|id| id != profile_id);
    if state.preload_profiles.len() != before {
        save_state(data_dir, &state)?;
    }
    Ok(())
}

/// The recorded preload profiles, cleared from state.
pub fn take_preload_profiles(data_dir: &Path) -> Result<Vec<String>, String> {
    let mut state = load_state(data_dir)?;
    let taken = std::mem::take(&mut state.preload_profiles);
    if !taken.is_empty() {
        save_state(data_dir, &state)?;
    }
    Ok(taken)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PreloaderStatus {
    pub gameinfo_found: bool,
    pub gameinfo_bypassed: bool,
    pub gameinfo_bypass_wanted: bool,
    pub patched_files: Vec<String>,
    pub addons: Vec<String>,
    pub particle_mods: Vec<String>,
    /// Source mod IDs from the last Apply. Patches are global in 0.1.3 and
    /// these IDs can outlive their profile or pack until reconciled.
    #[serde(default)]
    pub profile_particle_mods: Vec<String>,
    pub skipped: Vec<SkipNotice>,
    pub stale: bool,
    pub custom_vpk_present: bool,
    /// Particle files that are modified in the official VPK but that execs
    /// holds no snapshot for — stale patches nothing here can restore.
    #[serde(default)]
    pub untracked_modified: Vec<String>,
}

pub fn preloader_status(tf2_root: &Path, data_dir: &Path) -> Result<PreloaderStatus, String> {
    let mut state = load_state_for_snapshot_recovery(data_dir)?;
    let gameinfo = gameinfo_bypass_state(tf2_root)?;
    let vpk_path = misc_vpk_path(tf2_root);
    if !live_file_exists(tf2_root, &vpk_path, MISC_VPK)? {
        return Err(format!("Could not inspect {MISC_VPK}: file not found"));
    }
    let entries = map_vpk_entries(&vpk_path)
        .map_err(|err| format!("Could not inspect {MISC_VPK}: {}", err.message()))?;
    // Tracking that a torn state.json lost is rebuilt from the snapshots, so
    // the status names the patched entries instead of calling them stale
    // patches nothing can restore.
    // A status call stays a read: what was rebuilt is reported either way,
    // and the next apply or revert adopts again if this save did not land.
    discover_orphaned_snapshots_readonly(data_dir, &mut state, Some(&entries));

    // Total size catches ordinary TF2 updates; per-entry CRC/hash checks also
    // catch a same-size Steam verify/update and third-party replacement.
    let mut stale = !state.patched.is_empty()
        && vpk_fingerprint(&vpk_path)
            .map(|fingerprint| state.vpk_len != 0 && state.vpk_len != fingerprint)
            .unwrap_or(true);
    for (rel, patched) in &state.patched {
        let Some(entry) = entries.get(rel) else {
            stale = true;
            continue;
        };
        let current = read_particle_entry_bounded(&vpk_path, entry)
            .map_err(|err| format!("Could not verify {rel}: {err}"))?;
        if is_stock(&current, entry)
            || patched.patched_sha256.is_empty()
            || sha256_hex(&current) != patched.patched_sha256
        {
            stale = true;
            continue;
        }
        let original = read_snapshot_bounded(data_dir, rel)
            .map_err(|err| format!("Could not verify the snapshot for {rel}: {err}"))?;
        if patched.original_sha256.is_empty()
            || sha256_hex(&original) != patched.original_sha256
            || (patched.pristine && !is_stock(&original, entry))
        {
            stale = true;
        }
    }
    let untracked_modified = untracked_modified_particles(&vpk_path, &entries, &state)?;
    let custom_vpk = tf2_root.join("tf").join("custom").join(PRELOADER_VPK);
    let custom_vpk_present = live_file_exists(tf2_root, &custom_vpk, PRELOADER_VPK)?;
    Ok(PreloaderStatus {
        gameinfo_found: gameinfo.found,
        gameinfo_bypassed: gameinfo.enabled,
        gameinfo_bypass_wanted: super::state::gameinfo_bypass_wanted(&state, tf2_root)?,
        patched_files: state.patched.keys().cloned().collect(),
        addons: state.addons,
        particle_mods: state.particle_mods,
        profile_particle_mods: state.profile_particle_mods,
        skipped: state.skipped,
        stale,
        custom_vpk_present,
        untracked_modified,
    })
}

#[cfg(test)]
mod selection_tests {
    use super::*;

    /// A selection saved or sent by a build that predates profile mods must
    /// still load, and must not reach for the profile library at all.
    #[test]
    fn the_profile_mod_list_defaults_to_empty_and_is_skipped_when_it_is() {
        let selection: PreloaderSelection =
            serde_json::from_str(r#"{"addons":["Flat Look"],"particleMods":["Blue Water"]}"#)
                .unwrap();
        assert!(selection.profile_particle_mods.is_empty());
        assert_eq!(
            resolve_profile_particle_mods(Path::new("no/such/root"), &[], None).unwrap(),
            None
        );
    }

    #[test]
    fn the_selection_round_trips_the_new_field_in_camel_case() {
        let json = serde_json::to_value(PreloaderSelection {
            addons: Vec::new(),
            particle_mods: Vec::new(),
            profile_particle_mods: vec!["cool-effects".into()],
        })
        .unwrap();
        assert_eq!(json["profileParticleMods"][0], "cool-effects");
    }
}
