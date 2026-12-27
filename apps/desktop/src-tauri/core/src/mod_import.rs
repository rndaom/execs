//! Read-only, bounded choices for archives and folders. Payloads never cross IPC.
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;

use crate::archive::{extract_archive, read_dir_entries, ArchiveLimits};
use crate::hash::sha256_hex;
use crate::mods::{ModBatchBudget, ModContent, MAX_MOD_BYTES, MOD_CONTENT_ROOTS};
use crate::profile::{portable_path_key, ProfileError};

const LIMITS: ArchiveLimits = ArchiveLimits::new(20_000, MAX_MOD_BYTES, MAX_MOD_BYTES);
const MAX_CHOICES: usize = 256;
/// Each one is unpacked in full, whatever it says about its size.
const MAX_INNER_ARCHIVES: usize = 16;
const ARCHIVE_ENDS: [&str; 3] = [".zip", ".7z", ".rar"];
const MAX_READMES: usize = 8;
const MAX_README_BYTES: usize = 16 * 1024;
const SPLIT_VPK: &str = "This VPK is split into several files, which execs can't install yet.";
const SPLIT_VPK_PIECE: &str = "This is one piece of a split VPK, which execs can't install yet.";
const VPK_SIGNATURE: [u8; 4] = [0x34, 0x12, 0xaa, 0x55];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModImportChoice {
    pub id: String,
    pub name: String,
    pub path: String,
    pub files: usize,
    pub bytes: u64,
    pub content_roots: Vec<String>,
    pub disabled_reason: Option<String>,
    /// TF2's hit or kill sound paths this choice ships (`hit`, `kill`). Those
    /// files compete with the ones the Sounds pane manages, so the review
    /// says so and does not choose the pack for the player.
    pub sound_slots: Vec<String>,
    /// Set when this choice is a HUD, which never installs as a pack:
    /// `folder` for loose files the HUD importer can read from the same
    /// source, `vpk` for a HUD packed in a VPK, which it cannot.
    pub hud: Option<String>,
}

/// The two virtual paths the Sounds pane owns, and the slot each one plays.
const SOUND_SLOT_PATHS: [(&str, &str); 2] = [
    ("sound/ui/hitsound.wav", "hit"),
    ("sound/ui/killsound.wav", "kill"),
];

fn sound_slot_of(path: &str) -> Option<&'static str> {
    let lower = path.replace('\\', "/").to_ascii_lowercase();
    SOUND_SLOT_PATHS
        .iter()
        .find(|(canonical, _)| lower == *canonical)
        .map(|(_, slot)| *slot)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModImportReadme {
    pub path: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug)]
pub struct PreparedModImport {
    pub choices: Vec<ModImportChoice>,
    pub readmes: Vec<ModImportReadme>,
    pub fingerprint: String,
    payloads: Vec<Option<ModContent>>,
}

impl PreparedModImport {
    pub fn from_archive_file(path: &Path) -> Result<Self, ProfileError> {
        let bytes = crate::archive::read_regular_file_bounded(path, MAX_MOD_BYTES)?
            .ok_or_else(|| ProfileError::Io(crate::mods::oversized_mod_message(file_len(path))))?;
        Self::from_archive(
            &path.file_name().unwrap_or_default().to_string_lossy(),
            &bytes,
        )
    }

    pub fn from_archive(name: &str, bytes: &[u8]) -> Result<Self, ProfileError> {
        let mut entries = extract_archive(bytes, LIMITS)?;
        // Some uploads are nothing but archives, one for each version.
        let nested = !entries.iter().any(|(path, _)| installs(path))
            && entries.iter().any(|(path, _)| is_archive(path));
        if nested {
            entries = open_inner_archives(entries, LIMITS)?;
        }
        let mut prepared = Self::from_entries(name, entries)?;
        if nested {
            prepared.refuse_huds();
        }
        prepared.fingerprint = sha256_hex(bytes);
        Ok(prepared)
    }

    pub fn from_folder(path: &Path) -> Result<Self, ProfileError> {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        Self::from_entries(&name, read_dir_entries(path, LIMITS)?)
    }

    pub fn from_vpk(name: &str, bytes: Vec<u8>) -> Result<Self, ProfileError> {
        let fingerprint = sha256_hex(&bytes);
        let mut prepared = Self::from_entries(name, vec![(name.into(), bytes)])?;
        prepared.fingerprint = fingerprint;
        Ok(prepared)
    }

    pub fn from_vpk_file(path: &Path) -> Result<Self, ProfileError> {
        let bytes = crate::archive::read_regular_file_bounded(path, MAX_MOD_BYTES)?
            .ok_or_else(|| ProfileError::Io(crate::mods::oversized_mod_message(file_len(path))))?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        Self::from_vpk(&name, bytes)
    }

    fn from_entries(name: &str, mut entries: Vec<(String, Vec<u8>)>) -> Result<Self, ProfileError> {
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        // Include membership, exact paths and exact bytes, independently of directory order.
        let mut identity = Vec::new();
        for (path, bytes) in &entries {
            identity.extend_from_slice(&(path.len() as u64).to_le_bytes());
            identity.extend_from_slice(path.as_bytes());
            identity.extend_from_slice(sha256_hex(bytes).as_bytes());
        }
        let fingerprint = sha256_hex(&identity);
        let mut roots = BTreeMap::<String, String>::new();
        let names: BTreeSet<String> = entries
            .iter()
            .map(|(p, _)| p.to_ascii_lowercase())
            .collect();
        for (path, _) in &entries {
            if is_vpk(path) || split_archive(path) {
                continue;
            }
            let parts: Vec<_> = path.split('/').collect();
            if let Some(depth) = parts[..parts.len().saturating_sub(1)]
                .iter()
                .position(|part| MOD_CONTENT_ROOTS.contains(&part.to_ascii_lowercase().as_str()))
            {
                let root = parts[..depth].join("/");
                if roots
                    .insert(root.to_ascii_lowercase(), root.clone())
                    .is_some_and(|old| old != root)
                {
                    return Err(ProfileError::Io(
                        "These content folders have names that collide on Windows.".into(),
                    ));
                }
            }
        }
        let mut trees: BTreeMap<String, Vec<(String, Vec<u8>)>> =
            roots.values().map(|r| (r.clone(), Vec::new())).collect();
        let map_files = loose_map_files(&entries, &roots);
        let mut map_trees: BTreeMap<String, Vec<(String, Vec<u8>)>> = BTreeMap::new();
        let mut packs = Vec::new();
        let mut disabled_metadata = BTreeMap::new();
        let mut readmes = Vec::new();
        for (path, bytes) in entries {
            if is_readme(&path) && readmes.len() < MAX_READMES {
                let shown = &bytes[..bytes.len().min(MAX_README_BYTES)];
                readmes.push(ModImportReadme {
                    path: path.clone(),
                    text: String::from_utf8_lossy(shown).into_owned(),
                    truncated: bytes.len() > shown.len(),
                });
            }
            if let Some((group, rel)) = map_files.get(&path) {
                match group {
                    MapGroup::Root(root) => trees.get_mut(root).expect("known root"),
                    MapGroup::Map(bsp) => map_trees.entry(bsp.clone()).or_default(),
                }
                .push((rel.clone(), bytes));
            } else if is_vpk(&path) && vpk_chunk(&path) && !bytes.starts_with(&VPK_SIGNATURE) {
                // A numbered data file of a split set: a choice to show, never
                // a reason to refuse the rest of the archive.
                disabled_metadata.insert(path.clone(), (1, bytes.len() as u64));
                packs.push((
                    path.clone(),
                    Some(vpk_label(&path)),
                    None,
                    Some(SPLIT_VPK_PIECE.into()),
                ));
            } else if is_vpk(&path) {
                let disabled = split_vpk(&path, &names).then(|| SPLIT_VPK.to_string());
                if disabled.is_some() {
                    disabled_metadata.insert(path.clone(), (1, bytes.len() as u64));
                }
                let content = if disabled.is_none() || bytes.starts_with(&VPK_SIGNATURE) {
                    Some(ModContent::Vpk(bytes))
                } else {
                    None
                };
                packs.push((path.clone(), Some(vpk_label(&path)), content, disabled));
            } else if split_archive(&path) {
                disabled_metadata.insert(path.clone(), (1, bytes.len() as u64));
                packs.push((path.clone(), Some(path.clone()), None, Some("Split archive volumes cannot be installed. Extract the complete archive first.".into())));
            } else if let Some(root) = roots
                .values()
                .filter(|root| root.is_empty() || path.starts_with(&format!("{root}/")))
                .max_by_key(|r| r.len())
            {
                let rel = if root.is_empty() {
                    path
                } else {
                    path[root.len() + 1..].to_string()
                };
                trees.get_mut(root).expect("known root").push((rel, bytes));
            }
        }
        for (root, files) in trees {
            packs.push((
                if root.is_empty() { ".".into() } else { root },
                None,
                Some(ModContent::Tree(files)),
                None,
            ));
        }
        for (bsp, files) in map_trees {
            let label = file_stem(&bsp).to_string();
            packs.push((bsp, Some(label), Some(ModContent::Tree(files)), None));
        }
        packs.sort_by(|a, b| a.0.cmp(&b.0));
        if packs.is_empty() {
            if names
                .iter()
                .any(|path| path.to_ascii_lowercase().ends_with(".vmf"))
            {
                return Err(ProfileError::Io(
                    "This archive has only Hammer source files (.vmf), not a playable map (.bsp)."
                        .into(),
                ));
            }
            return Err(ProfileError::Io(
                "This selection has no TF2 content or VPKs.".into(),
            ));
        }
        if packs.len() > MAX_CHOICES {
            return Err(ProfileError::Io(format!(
                "This selection contains more than {MAX_CHOICES} mod choices."
            )));
        }
        let paths: Vec<(&str, Option<&str>)> = packs
            .iter()
            .map(|(path, label, ..)| (path.as_str(), label.as_deref()))
            .collect();
        let choice_names = choice_names(&paths, &archive_label(name));
        let mut choices = Vec::new();
        let mut payloads = Vec::new();
        let mut budget = ModBatchBudget::default();
        for (index, ((path, _, mut content, mut disabled_reason), name)) in
            packs.into_iter().zip(choice_names).enumerate()
        {
            let mut content_roots = BTreeSet::new();
            let mut sound_slots = BTreeSet::new();
            let (files, bytes) = match &content {
                Some(ModContent::Tree(entries)) => {
                    for (rel, _) in entries {
                        if let Some((root, _)) = rel.split_once('/') {
                            content_roots.insert(root.to_string());
                        }
                        sound_slots.extend(sound_slot_of(rel));
                    }
                    (
                        entries.len(),
                        entries.iter().map(|(_, b)| b.len() as u64).sum(),
                    )
                }
                Some(ModContent::Vpk(bytes)) => {
                    match crate::vpk::review_vpk_dir_bytes(bytes, &mut |path| {
                        if let Some((root, _)) = path.split_once('/') {
                            content_roots.insert(root.to_string());
                        }
                        sound_slots.extend(sound_slot_of(path));
                        Ok(())
                    }) {
                        Ok((summary, external)) => {
                            if external {
                                disabled_reason = Some(SPLIT_VPK.into());
                            }
                            (summary.files, bytes.len() as u64)
                        }
                        // One unreadable VPK greys out that choice only.
                        Err(err) => {
                            content_roots.clear();
                            disabled_reason = Some(format!(
                                "execs can't read this VPK: {}",
                                err.message().trim_end_matches('.')
                            ));
                            (0, bytes.len() as u64)
                        }
                    }
                }
                None => disabled_metadata[&path],
            };
            // An outdated HUD would install as a pack TF2 ignores.
            if disabled_reason.is_none() {
                disabled_reason = content
                    .as_ref()
                    .and_then(|content| crate::mods::outdated_hud_reason(content).ok().flatten());
            }
            if disabled_reason.is_some() {
                content = None;
            }
            if let Some(content) = &content {
                budget.add(content)?;
            }
            // An unreadable `info.vdf` leaves the choice an ordinary pack; the
            // installer checks again before anything is written.
            let hud = content
                .as_ref()
                .filter(|content| crate::mods::is_hud_content(content).unwrap_or(false))
                .map(|content| match content {
                    ModContent::Tree(_) => "folder".to_string(),
                    ModContent::Vpk(_) => "vpk".to_string(),
                });
            choices.push(ModImportChoice {
                hud,
                id: index.to_string(),
                name,
                path,
                files,
                bytes,
                content_roots: content_roots.into_iter().collect(),
                disabled_reason,
                // Hit before kill, matching the Sounds pane.
                sound_slots: SOUND_SLOT_PATHS
                    .iter()
                    .map(|(_, slot)| *slot)
                    .filter(|slot| sound_slots.contains(slot))
                    .map(str::to_string)
                    .collect(),
            });
            payloads.push(content);
        }
        Ok(Self {
            choices,
            readmes,
            fingerprint,
            payloads,
        })
    }

    /// The HUD importer reads the same source again, and does not look inside
    /// inner archives.
    fn refuse_huds(&mut self) {
        for (choice, payload) in self.choices.iter_mut().zip(&mut self.payloads) {
            if choice.hud.take().is_some() {
                choice.disabled_reason = Some(
                    "This HUD is in an archive of its own. Extract that archive first.".into(),
                );
                *payload = None;
            }
        }
    }

    /// A download with one installable choice installs under the mod's own
    /// title, not a wrapper folder such as `team fortress 2/tf`. Greyed-out
    /// choices beside it (a leftover split-VPK piece) do not count.
    pub fn name_single_choice(&mut self, title: &str) {
        let mut installable = self
            .choices
            .iter_mut()
            .filter(|choice| choice.disabled_reason.is_none());
        if let (Some(only), None) = (installable.next(), installable.next()) {
            only.name = title.to_string();
        }
    }

    /// IDs only select native-owned payloads. Validate the entire batch before returning any bytes.
    pub fn select(mut self, ids: &[String]) -> Result<Vec<(String, ModContent)>, ProfileError> {
        if ids.is_empty() || ids.len() > self.choices.len() {
            return Err(ProfileError::Io(
                "Select at least one available mod choice.".into(),
            ));
        }
        let mut seen = BTreeSet::new();
        let mut selected = Vec::new();
        let mut budget = ModBatchBudget::default();
        for id in ids {
            if !seen.insert(id) {
                return Err(ProfileError::Io(
                    "A mod choice was selected more than once.".into(),
                ));
            }
            let index = self
                .choices
                .iter()
                .position(|choice| &choice.id == id)
                .ok_or_else(|| {
                    ProfileError::Io("That mod choice is no longer available.".into())
                })?;
            let content = self.payloads[index]
                .take()
                .ok_or_else(|| ProfileError::Io("That split set cannot be installed.".into()))?;
            budget.add(&content)?;
            selected.push((self.choices[index].name.clone(), content));
        }
        Ok(selected)
    }
}

fn is_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    ARCHIVE_ENDS.iter().any(|end| lower.ends_with(end))
}

/// Whether a file alone is enough for the review to offer something.
fn installs(path: &str) -> bool {
    is_vpk(path)
        || split_archive(path)
        || path.to_ascii_lowercase().ends_with(".bsp")
        || in_content_root(path)
}

/// Puts what the archives hold in their place, under their own names. The
/// limits cover everything unpacked, the inner archives themselves included.
/// Archives inside those are refused.
fn open_inner_archives(
    entries: Vec<(String, Vec<u8>)>,
    limits: ArchiveLimits,
) -> Result<Vec<(String, Vec<u8>)>, ProfileError> {
    let inner = entries.iter().filter(|(path, _)| is_archive(path)).count();
    if inner > MAX_INNER_ARCHIVES {
        return Err(ProfileError::Io(format!(
            "This archive holds more than {MAX_INNER_ARCHIVES} other archives. Extract it first."
        )));
    }
    let mut left = limits;
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    let spend = |left: &mut ArchiveLimits, files: &[(String, Vec<u8>)]| {
        let bytes: u64 = files.iter().map(|(_, bytes)| bytes.len() as u64).sum();
        left.max_entries = left.max_entries.saturating_sub(files.len());
        left.max_total_bytes = left.max_total_bytes.saturating_sub(bytes);
    };
    spend(&mut left, &entries);
    for (path, bytes) in entries {
        if !is_archive(&path) {
            out.push((path, bytes));
            continue;
        }
        let failed = |err: ProfileError| {
            let reason = match err {
                ProfileError::Io(reason) => reason,
                other => other.message().to_string(),
            };
            ProfileError::Io(format!("{path}: {reason}"))
        };
        let files = extract_archive(&bytes, left).map_err(failed)?;
        drop(bytes);
        if files.iter().any(|(file, _)| is_archive(file)) {
            return Err(ProfileError::Io(format!(
                "{path} holds more archives. Extract it first."
            )));
        }
        spend(&mut left, &files);
        out.extend(
            files
                .into_iter()
                .map(|(file, bytes)| (format!("{path}/{file}"), bytes)),
        );
    }
    let mut seen = BTreeSet::new();
    for (path, _) in &out {
        if !seen.insert(portable_path_key(path)?) {
            return Err(ProfileError::Io(format!(
                "That archive contains colliding file paths: {path}"
            )));
        }
    }
    Ok(out)
}

fn is_vpk(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".vpk")
}
enum MapGroup {
    /// The map sits beside content folders and joins that pack.
    Root(String),
    /// A map of its own, keyed by its `.bsp` path.
    Map(String),
}

/// A folder that only says where its content goes.
fn is_wrapper(folder: &str) -> bool {
    let lower = folder.trim().to_ascii_lowercase();
    [
        "tf",
        "custom",
        "team fortress 2",
        "steamapps",
        "common",
        ".",
    ]
    .contains(&lower.as_str())
        || lower == "extract"
        || lower.starts_with("extract ")
}

/// A name to show for each choice, no two alike. `choices` holds the path of
/// each and, for one that is a file, the file's own name. A folder keeps the
/// folder above it (`Skins - Red`), because a color or a class alone says
/// little in a list of mods. `title` names what has no name of its own.
fn choice_names(choices: &[(&str, Option<&str>)], title: &str) -> Vec<String> {
    let mut names = Vec::new();
    // The nearest folder that is not in the name, to tell two choices apart.
    let mut unused = Vec::new();
    for (path, label) in choices {
        let above = if label.is_some() { parent(path) } else { path };
        let mut folders: Vec<&str> = above
            .split('/')
            .filter(|folder| !folder.trim().is_empty() && !is_wrapper(folder))
            .collect();
        names.push(match label.filter(|label| !is_wrapper(label)) {
            Some(label) => label.to_string(),
            None => match folders.pop().map(archive_label) {
                Some(name) => match folders.pop_if(|folder| !is_archive(folder)) {
                    Some(above) => format!("{above} - {name}"),
                    None => name,
                },
                None => title.to_string(),
            },
        });
        unused.push(folders.pop().map(archive_label));
    }
    add_to_repeated(&mut names, |index| unused[index].clone());
    add_to_repeated(&mut names, |index| {
        is_vpk(choices[index].0).then(|| "VPK".to_string())
    });
    let mut taken = BTreeSet::new();
    for name in &mut names {
        let plain = name.clone();
        let mut number = 1;
        while !taken.insert(name.to_lowercase()) {
            number += 1;
            *name = format!("{plain} ({number})");
        }
    }
    names
}

/// Puts `more` in brackets behind every name that is there more than once.
fn add_to_repeated(names: &mut [String], more: impl Fn(usize) -> Option<String>) {
    let mut count = BTreeMap::<String, usize>::new();
    for name in names.iter() {
        *count.entry(name.to_lowercase()).or_default() += 1;
    }
    for (index, name) in names.iter_mut().enumerate() {
        if count[&name.to_lowercase()] > 1 {
            if let Some(more) = more(index) {
                *name = format!("{name} ({more})");
            }
        }
    }
}

/// An archive's file name without its extension, as a pack label.
fn archive_label(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    ARCHIVE_ENDS
        .iter()
        .find(|ext| lower.ends_with(*ext))
        .map_or(name, |ext| &name[..name.len() - ext.len()])
        .to_string()
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn file_stem(path: &str) -> &str {
    let name = file_name(path);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

fn in_content_root(path: &str) -> bool {
    parent(path)
        .split('/')
        .any(|part| MOD_CONTENT_ROOTS.contains(&part.to_ascii_lowercase().as_str()))
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// Maps are uploaded as a bare `.bsp`; TF2 loads them from a pack's `maps`
/// folder. A `.bsp` outside any content folder takes along the files beside it
/// named after it (`.nav` bot navigation, `<map>_particles.txt`,
/// `<map>_level_sounds.txt`) into `maps`, and MvM missions named after it
/// (`<map>_<mission>.pop`) into `scripts/population`. Returns each moved entry's
/// group and its path inside the pack.
fn loose_map_files(
    entries: &[(String, Vec<u8>)],
    roots: &BTreeMap<String, String>,
) -> BTreeMap<String, (MapGroup, String)> {
    let mut moved = BTreeMap::new();
    for (bsp, _) in entries {
        if !bsp.to_ascii_lowercase().ends_with(".bsp") || in_content_root(bsp) {
            continue;
        }
        let dir = parent(bsp);
        let stem = file_stem(bsp).to_ascii_lowercase();
        let group = || match roots.values().find(|root| root.as_str() == dir) {
            Some(root) => MapGroup::Root(root.clone()),
            None => MapGroup::Map(bsp.clone()),
        };
        for (path, _) in entries {
            if parent(path) != dir || moved.contains_key(path) {
                continue;
            }
            let name = file_name(path);
            let lower = name.to_ascii_lowercase();
            let target = if path == bsp
                || lower == format!("{stem}.nav")
                || (lower.starts_with(&format!("{stem}_")) && lower.ends_with(".txt"))
            {
                format!("maps/{name}")
            } else if lower.starts_with(&format!("{stem}_")) && lower.ends_with(".pop") {
                format!("scripts/population/{name}")
            } else {
                continue;
            };
            moved.insert(path.clone(), (group(), target));
        }
    }
    moved
}

/// `name_000.vpk`: a numbered data file of a split VPK set.
fn vpk_chunk(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower
        .strip_suffix(".vpk")
        .and_then(|stem| stem.rsplit_once('_'))
        .is_some_and(|(_, tail)| tail.len() == 3 && tail.bytes().all(|c| c.is_ascii_digit()))
}
fn vpk_label(path: &str) -> String {
    let file = file_name(path);
    match file.len().checked_sub(4) {
        Some(stem) if file.is_char_boundary(stem) && file[stem..].eq_ignore_ascii_case(".vpk") => {
            file[..stem].to_string()
        }
        _ => file.to_string(),
    }
}
fn split_archive(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or_default();
    (ext.len() == 3 && ext.bytes().all(|c| c.is_ascii_digit()))
        || (ext.len() == 3 && ext.starts_with('z') && ext[1..].bytes().all(|c| c.is_ascii_digit()))
}
fn split_vpk(path: &str, names: &BTreeSet<String>) -> bool {
    let lower = path.to_ascii_lowercase();
    if let Some(prefix) = lower.strip_suffix("_dir.vpk") {
        return names.iter().any(|name| {
            name.strip_prefix(&format!("{prefix}_"))
                .and_then(|tail| tail.strip_suffix(".vpk"))
                .is_some_and(|tail| tail.len() == 3 && tail.bytes().all(|c| c.is_ascii_digit()))
        });
    }
    lower
        .strip_suffix(".vpk")
        .and_then(|stem| stem.rsplit_once('_'))
        .is_some_and(|(prefix, number)| {
            number.len() == 3
                && number.bytes().all(|c| c.is_ascii_digit())
                && names.contains(&format!("{prefix}_dir.vpk"))
        })
}
fn file_len(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().map(|meta| meta.len())
}

fn is_readme(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    (name.ends_with(".txt") || name.ends_with(".md"))
        && (name.contains("readme")
            || name.contains("read me")
            || name.contains("instruction")
            || name.contains("install"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn vpk() -> Vec<u8> {
        crate::vpk::write_vpk_v1(&BTreeMap::from([
            ("materials/example.vmt".into(), b"material".to_vec()),
            ("models/example.mdl".into(), b"model".to_vec()),
        ]))
    }

    fn zip(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (path, bytes) in entries {
            out.start_file(*path, zip::write::SimpleFileOptions::default())
                .unwrap();
            out.write_all(bytes).unwrap();
        }
        out.finish().unwrap().into_inner()
    }

    #[test]
    fn multiple_vpks_show_members_roots_and_exact_payloads() {
        let bytes = vpk();
        let archive = zip(&[
            ("red/red.vpk", bytes.clone()),
            ("blue/blue.vpk", bytes.clone()),
        ]);
        let prepared = PreparedModImport::from_archive("colours.zip", &archive).unwrap();
        assert_eq!(prepared.fingerprint, sha256_hex(&archive));
        assert_eq!(prepared.choices.len(), 2);
        assert_eq!(prepared.choices[0].path, "blue/blue.vpk");
        assert_eq!(prepared.choices[0].files, 2);
        assert_eq!(prepared.choices[0].bytes, bytes.len() as u64);
        assert_eq!(prepared.choices[0].content_roots, ["materials", "models"]);
        let packs = prepared.select(&["1".into()]).unwrap();
        assert_eq!(packs, vec![("red".into(), ModContent::Vpk(bytes))]);
    }

    fn error_of(archive: &[u8]) -> String {
        let prepared = PreparedModImport::from_archive("mod.zip", archive);
        match prepared.unwrap_err() {
            ProfileError::Io(reason) => reason,
            other => panic!("{}", other.message()),
        }
    }

    #[test]
    fn an_upload_of_archives_offers_what_they_hold() {
        let model = |text: &str| zip(&[("models/gun.mdl", text.as_bytes().to_vec())]);
        let archive = zip(&[
            ("How to install.txt", b"Pick one.".to_vec()),
            ("red.zip", model("red")),
            ("other/Blue.ZIP", model("blue")),
            ("packed.zip", zip(&[("gun.vpk", vpk())])),
        ]);
        let prepared = PreparedModImport::from_archive("mod.zip", &archive).unwrap();
        assert_eq!(prepared.fingerprint, sha256_hex(&archive));
        assert_eq!(prepared.readmes.len(), 1);
        let shown: Vec<_> = prepared
            .choices
            .iter()
            .map(|choice| (choice.name.as_str(), choice.path.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("other - Blue", "other/Blue.ZIP"),
                ("gun", "packed.zip/gun.vpk"),
                ("red", "red.zip"),
            ]
        );
        let red = prepared.select(&["2".into()]).unwrap().remove(0).1;
        let files = vec![("models/gun.mdl".to_string(), b"red".to_vec())];
        assert_eq!(red, ModContent::Tree(files));
    }

    #[test]
    fn archives_beside_content_stay_closed() {
        let archive = zip(&[
            ("materials/a.vmt", vec![1]),
            ("source.zip", b"not an archive".to_vec()),
        ]);
        let prepared = PreparedModImport::from_archive("mod.zip", &archive).unwrap();
        assert_eq!(prepared.choices.len(), 1);
    }

    #[test]
    fn a_third_level_of_archives_is_refused() {
        let inner = zip(&[("materials/a.vmt", vec![1])]);
        let middle = zip(&[("materials/b.vmt", vec![1]), ("inner.zip", inner)]);
        let error = error_of(&zip(&[("middle.zip", middle)]));
        assert_eq!(error, "middle.zip holds more archives. Extract it first.");
    }

    #[test]
    fn inner_archives_cannot_leave_their_folder_or_collide() {
        for path in [
            "../materials/a.vmt",
            "/materials/a.vmt",
            "C:/materials/a.vmt",
        ] {
            let error = error_of(&zip(&[("inner.zip", zip(&[(path, vec![1])]))]));
            assert!(error.starts_with("inner.zip: "), "{path}: {error}");
        }
        let entries = vec![
            ("a.zip/materials/a.vmt".to_string(), vec![1]),
            ("A.zip".to_string(), zip(&[("materials/a.vmt", vec![1])])),
        ];
        assert!(open_inner_archives(entries, LIMITS).is_err());
        assert!(error_of(&zip(&[("inner.7z", b"broken".to_vec())])).starts_with("inner.7z: "));
    }

    #[test]
    fn files_past_the_limit_are_refused_before_they_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.vpk");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(MAX_MOD_BYTES + 1).unwrap();
        for refused in [
            PreparedModImport::from_vpk_file(&path),
            PreparedModImport::from_archive_file(&path),
        ] {
            let message = refused.unwrap_err().message();
            assert!(message.contains("mods up to 1 GB"), "{message}");
        }
    }

    #[test]
    fn inner_archives_share_the_limits_of_the_whole() {
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let packed = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        out.start_file("materials/a.vtf", packed).unwrap();
        out.write_all(&vec![0; 60_000]).unwrap();
        let bomb = out.finish().unwrap().into_inner();
        assert!(bomb.len() < 1000);
        let inner = |count: usize| -> Vec<(String, Vec<u8>)> {
            let one = |n: usize| (format!("{n}.zip"), bomb.clone());
            (0..count).map(one).collect()
        };
        let small = |files, bytes| ArchiveLimits::new(files, 100_000, bytes);
        // One fits, two do not, though each is within the limits.
        assert!(open_inner_archives(inner(1), small(10, 100_000)).is_ok());
        assert!(open_inner_archives(inner(2), small(10, 100_000)).is_err());
        assert!(open_inner_archives(inner(2), small(10, 200_000)).is_ok());
        // The archives count as files too.
        assert!(open_inner_archives(inner(2), small(4, 200_000)).is_ok());
        assert!(open_inner_archives(inner(2), small(3, 200_000)).is_err());
        let most = inner(MAX_INNER_ARCHIVES + 1);
        assert!(open_inner_archives(most, small(1000, 10_000_000)).is_err());
    }

    #[test]
    fn a_hud_in_an_inner_archive_cannot_be_picked() {
        let hud = zip(&[
            ("info.vdf", b"\"hud\" { \"ui_version\" \"3\" }".to_vec()),
            ("resource/ui/hudlayout.res", vec![1]),
        ]);
        let archive = zip(&[("hud.zip", hud)]);
        let prepared = PreparedModImport::from_archive("mod.zip", &archive).unwrap();
        assert!(prepared.choices[0].hud.is_none() && prepared.choices[0].disabled_reason.is_some());
        assert!(prepared.select(&["0".into()]).is_err());
    }

    #[test]
    fn choices_that_ship_tf2s_hit_or_kill_sound_say_so() {
        let sounds = crate::vpk::write_vpk_v1(&BTreeMap::from([
            ("sound/ui/killsound.wav".into(), b"kill".to_vec()),
            ("sound/vo/scout_yes01.mp3".into(), b"voice".to_vec()),
        ]));
        let prepared = PreparedModImport::from_entries(
            "sounds",
            vec![
                ("loose/sound/UI/HitSound.wav".into(), vec![1]),
                ("loose/sound/ui/killsound.wav".into(), vec![2]),
                ("voices/sound/vo/scout_no01.mp3".into(), vec![3]),
                ("packed.vpk".into(), sounds),
            ],
        )
        .unwrap();
        let slots: BTreeMap<_, _> = prepared
            .choices
            .iter()
            .map(|choice| (choice.path.as_str(), choice.sound_slots.clone()))
            .collect();
        assert_eq!(slots["loose"], ["hit", "kill"]);
        assert_eq!(slots["packed.vpk"], ["kill"]);
        assert!(slots["voices"].is_empty());
    }

    #[test]
    fn a_hud_choice_is_flagged_so_the_review_can_offer_the_hud_installer() {
        let info = b"\"hud\" { \"ui_version\" \"3\" }".to_vec();
        let prepared = PreparedModImport::from_entries(
            "download",
            vec![
                ("myhud/info.vdf".into(), info.clone()),
                ("myhud/resource/ui/hudlayout.res".into(), vec![1]),
                ("skins/materials/red.vmt".into(), vec![2]),
            ],
        )
        .unwrap();
        let flags: BTreeMap<_, _> = prepared
            .choices
            .iter()
            .map(|choice| (choice.path.as_str(), choice.hud.clone()))
            .collect();
        assert_eq!(flags["myhud"].as_deref(), Some("folder"));
        assert_eq!(flags["skins"], None);

        // An outdated HUD is not offered to the HUD installer, which refuses it.
        let old = PreparedModImport::from_entries(
            "download",
            vec![
                (
                    "myhud/info.vdf".into(),
                    b"\"hud\" { \"ui_version\" \"1\" }".to_vec(),
                ),
                ("myhud/resource/ui/hudlayout.res".into(), vec![1]),
            ],
        )
        .unwrap();
        assert!(old.choices.iter().all(|choice| choice.hud.is_none()));
        // It cannot be picked as a pack either, and says why.
        let reason = old.choices[0].disabled_reason.as_deref().unwrap();
        assert!(reason.contains("UI version 1; TF2 requires 3"), "{reason}");
        assert!(old.select(&["0".into()]).is_err());
    }

    #[test]
    fn mixed_vpk_peer_and_nested_loose_roots_never_duplicate_bytes() {
        let prepared = PreparedModImport::from_entries(
            "options",
            vec![
                ("materials/base.vmt".into(), vec![1]),
                ("optional/materials/red.vmt".into(), vec![2]),
                ("optional/deeper/sound/red.wav".into(), vec![3]),
                ("blue/models/blue.mdl".into(), vec![4]),
                ("packed.vpk".into(), vpk()),
                (
                    "README.md".into(),
                    b"Pick one colour, then optional sound.".to_vec(),
                ),
            ],
        )
        .unwrap();
        assert_eq!(
            prepared
                .choices
                .iter()
                .map(|c| c.path.as_str())
                .collect::<Vec<_>>(),
            [".", "blue", "optional", "optional/deeper", "packed.vpk"]
        );
        assert_eq!(prepared.readmes.len(), 1);
        let packs = prepared
            .select(&["0".into(), "1".into(), "2".into(), "3".into(), "4".into()])
            .unwrap();
        let loose: Vec<_> = packs
            .into_iter()
            .flat_map(|(_, content)| match content {
                ModContent::Tree(files) => files,
                _ => Vec::new(),
            })
            .collect();
        assert_eq!(loose.len(), 5);
        for value in 1..=4 {
            assert_eq!(
                loose
                    .iter()
                    .filter(|(_, bytes)| bytes == &vec![value])
                    .count(),
                1
            );
        }
        assert!(loose
            .iter()
            .all(|(path, _)| !path.starts_with("optional/") && !path.starts_with("blue/")));
    }

    #[test]
    fn split_sets_remain_visible_with_sizes_and_cannot_be_selected() {
        let prepared = PreparedModImport::from_entries(
            "split",
            vec![
                ("large_dir.vpk".into(), vec![1, 2]),
                ("large_000.vpk".into(), vec![3, 4, 5]),
                ("archive.zip.001".into(), vec![6]),
                ("archive.z01".into(), vec![7]),
                ("plain.vpk".into(), vpk()),
            ],
        )
        .unwrap();
        assert_eq!(
            prepared
                .choices
                .iter()
                .filter(|c| c.disabled_reason.is_some())
                .count(),
            4
        );
        assert!(prepared.choices.iter().all(|c| c.bytes > 0 && c.files > 0));
        assert!(prepared.select(&["0".into()]).is_err());
    }

    #[test]
    fn an_unreadable_or_split_vpk_greys_out_only_that_choice() {
        // Real GameBanana uploads: a leftover `_000.vpk` beside a complete VPK,
        // and a VPK whose data runs past its end, used to fail the whole import.
        let prepared = PreparedModImport::from_entries(
            "pack",
            vec![
                ("oldschool mod v3.vpk".into(), vpk()),
                ("oldschool_pack_000.vpk".into(), vec![1, 2, 3]),
                ("broken.vpk".into(), vec![0x34, 0x12, 0xaa, 0x55, 9, 9]),
            ],
        )
        .unwrap();
        let by_name = |name: &str| {
            prepared
                .choices
                .iter()
                .find(|c| c.name == name)
                .unwrap_or_else(|| panic!("{name}"))
                .clone()
        };
        assert!(by_name("oldschool mod v3").disabled_reason.is_none());
        assert!(by_name("oldschool_pack_000")
            .disabled_reason
            .unwrap()
            .contains("piece of a split VPK"));
        assert!(by_name("broken")
            .disabled_reason
            .unwrap()
            .contains("can't read this VPK"));
        let id = by_name("oldschool mod v3").id;
        assert_eq!(prepared.select(&[id]).unwrap().len(), 1);
    }

    fn tree_paths(content: &ModContent) -> Vec<String> {
        match content {
            ModContent::Tree(files) => files.iter().map(|(path, _)| path.clone()).collect(),
            ModContent::Vpk(_) => panic!("expected a folder pack"),
        }
    }

    #[test]
    fn loose_maps_install_into_maps_with_their_bot_files_and_missions() {
        let prepared = PreparedModImport::from_entries(
            "map",
            vec![
                ("mapzip/mvm_rock.bsp".into(), b"VBSP".to_vec()),
                ("mapzip/mvm_rock.nav".into(), b"nav".to_vec()),
                ("mapzip/mvm_rock_particles.txt".into(), b"p".to_vec()),
                ("mapzip/mvm_rock_advanced.pop".into(), b"pop".to_vec()),
                ("mapzip/mvm_rock.vmf".into(), b"source".to_vec()),
                ("mapzip/readme.txt".into(), b"Have fun".to_vec()),
            ],
        )
        .unwrap();
        assert_eq!(prepared.choices.len(), 1);
        assert_eq!(prepared.choices[0].name, "mvm_rock");
        assert_eq!(prepared.choices[0].content_roots, ["maps", "scripts"]);
        let packs = prepared.select(&["0".into()]).unwrap();
        assert_eq!(
            tree_paths(&packs[0].1),
            [
                "maps/mvm_rock.bsp",
                "maps/mvm_rock.nav",
                "scripts/population/mvm_rock_advanced.pop",
                "maps/mvm_rock_particles.txt",
            ]
        );
    }

    #[test]
    fn several_maps_are_separate_choices_and_a_map_joins_its_content_folders() {
        let two = PreparedModImport::from_entries(
            "gorge",
            vec![
                ("cp_gorge_night_final.bsp".into(), b"VBSP".to_vec()),
                ("cp_gorge_night_custom_final.bsp".into(), b"VBSP".to_vec()),
            ],
        )
        .unwrap();
        assert_eq!(two.choices.len(), 2);

        let with_assets = PreparedModImport::from_entries(
            "koth_x",
            vec![
                ("koth_x/koth_x.bsp".into(), b"VBSP".to_vec()),
                ("koth_x/materials/x.vtf".into(), b"VTF".to_vec()),
            ],
        )
        .unwrap();
        assert_eq!(with_assets.choices.len(), 1);
        let packs = with_assets.select(&["0".into()]).unwrap();
        assert_eq!(
            tree_paths(&packs[0].1),
            ["maps/koth_x.bsp", "materials/x.vtf"]
        );
    }

    #[test]
    fn a_single_choice_takes_the_mods_title_and_archive_names_lose_their_extension() {
        let mut wrapped = PreparedModImport::from_entries(
            "tr_aim_training.zip",
            vec![(
                "Team Fortress 2/tf/maps/tr_aim.bsp".into(),
                b"VBSP".to_vec(),
            )],
        )
        .unwrap();
        assert_eq!(wrapped.choices[0].name, "tr_aim_training");
        wrapped.name_single_choice("Aim Training");
        assert_eq!(wrapped.select(&["0".into()]).unwrap()[0].0, "Aim Training");

        let rooted = PreparedModImport::from_entries(
            "trade_complex.ZIP",
            vec![("maps/trade_complex.bsp".into(), b"VBSP".to_vec())],
        )
        .unwrap();
        assert_eq!(rooted.choices[0].name, "trade_complex");
    }

    #[test]
    fn choices_are_named_after_what_they_are_and_never_alike() {
        let names = |choices: &[&str]| {
            let choices: Vec<_> = choices
                .iter()
                .map(|path| (*path, is_vpk(path).then(|| vpk_label(path))))
                .collect();
            let choices: Vec<_> = choices
                .iter()
                .map(|(path, label)| (*path, label.as_deref()))
                .collect();
            choice_names(&choices, "The Mod")
        };
        for (path, name) in [
            (".", "The Mod"),
            ("tf", "The Mod"),
            ("Team Fortress 2/tf/custom", "The Mod"),
            ("Femme Pyro/Extract Contents to TF", "Femme Pyro"),
            ("Extractor", "Extractor"),
            ("medigun/tf", "medigun"),
            ("skins/half", "skins - half"),
            (
                "release.zip/custom/two_hand_cannon_V2",
                "two_hand_cannon_V2",
            ),
            ("red.zip", "red"),
            ("Pistol/tf/custom.vpk", "Pistol"),
            ("a/b/Clean Rockets.vpk", "Clean Rockets"),
        ] {
            assert_eq!(names(&[path]), [name], "{path}");
        }
        assert_eq!(names(&["Rocket", "Rocket.vpk"]), ["Rocket", "Rocket (VPK)"]);
        assert_eq!(
            names(&["blue.zip/tf/Gun", "red.zip/tf/gun"]),
            ["Gun (blue)", "gun (red)"]
        );
        assert_eq!(
            names(&["hd/gun.vpk", "sd/gun.vpk", "gun.vpk"]),
            ["gun (hd)", "gun (sd)", "gun"]
        );
        assert_eq!(names(&["tf", "."]), ["The Mod", "The Mod (2)"]);
    }

    #[test]
    fn a_greyed_out_sibling_does_not_stop_the_title_rename() {
        let mut prepared = PreparedModImport::from_entries(
            "download",
            vec![
                (
                    "Team Fortress 2/tf/maps/tr_aim.bsp".into(),
                    b"VBSP".to_vec(),
                ),
                ("pack_000.vpk".into(), vec![1, 2, 3]),
            ],
        )
        .unwrap();
        assert_eq!(prepared.choices.len(), 2);
        prepared.name_single_choice("tr_aim_training");
        let installable: Vec<_> = prepared
            .choices
            .iter()
            .filter(|choice| choice.disabled_reason.is_none())
            .collect();
        assert_eq!(installable.len(), 1);
        assert_eq!(installable[0].name, "tr_aim_training");
        assert!(prepared.choices.iter().any(|c| c.name == "pack_000"));
    }

    #[test]
    fn vpk_labels_drop_the_extension_in_any_case() {
        assert_eq!(vpk_label("dir/Clean Rockets.Vpk"), "Clean Rockets");
        assert_eq!(vpk_label("a.VPK"), "a");
        assert_eq!(vpk_label("odd"), "odd");
    }

    #[test]
    fn hammer_sources_alone_explain_that_there_is_no_playable_map() {
        for name in ["well.vmf", "CP_WELL.VMF"] {
            let err = PreparedModImport::from_entries("src", vec![(name.into(), b"x".to_vec())])
                .unwrap_err();
            assert!(
                err.message().contains("Hammer source files"),
                "{}",
                err.message()
            );
        }
    }

    #[test]
    fn startup_video_mods_are_tf2_content() {
        let prepared = PreparedModImport::from_entries(
            "intro",
            vec![
                ("hl2/media/valve.webm".into(), b"webm".to_vec()),
                ("readme.txt".into(), b"Put media in custom".to_vec()),
            ],
        )
        .unwrap();
        assert_eq!(prepared.choices.len(), 1);
        assert_eq!(prepared.choices[0].content_roots, ["media"]);
    }

    #[test]
    fn orphan_directory_external_member_is_disabled_without_reading_siblings() {
        // One valid directory entry referring to archive zero, without that archive present.
        let mut tree = b"vmt\0materials\0example\0".to_vec();
        tree.extend_from_slice(&0u32.to_le_bytes()); // crc
        tree.extend_from_slice(&0u16.to_le_bytes()); // preload length
        tree.extend_from_slice(&0u16.to_le_bytes()); // external archive
        tree.extend_from_slice(&0u32.to_le_bytes()); // offset
        tree.extend_from_slice(&(2 * 1024 * 1024u32).to_le_bytes()); // external length, metadata only
        tree.extend_from_slice(&0xffffu16.to_le_bytes());
        tree.extend_from_slice(&[0, 0, 0]);
        let mut bytes = 0x55aa1234u32.to_le_bytes().to_vec();
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&(tree.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&tree);
        assert!(crate::vpk::validate_vpk_dir_bytes(&bytes).is_err());
        let prepared = PreparedModImport::from_vpk("orphan_dir.vpk", bytes.clone()).unwrap();
        assert_eq!(prepared.choices[0].files, 1);
        assert_eq!(prepared.choices[0].content_roots, ["materials"]);
        assert!(prepared.choices[0].disabled_reason.is_some());
        assert!(prepared.select(&["0".into()]).is_err());
        // A large external member must not prevent choosing an unrelated pack.
        let plain = vpk();
        let prepared = PreparedModImport::from_archive(
            "choices.zip",
            &zip(&[("orphan_dir.vpk", bytes), ("plain.vpk", plain.clone())]),
        )
        .unwrap();
        assert!(prepared.choices[0].disabled_reason.is_some());
        assert!(prepared.choices[1].disabled_reason.is_none());
        assert_eq!(
            prepared.select(&["1".into()]).unwrap(),
            vec![("plain".into(), ModContent::Vpk(plain))]
        );
    }

    #[test]
    fn selections_reject_duplicate_unknown_and_empty_ids() {
        for ids in [vec![], vec!["missing".into()], vec!["0".into(), "0".into()]] {
            let prepared = PreparedModImport::from_entries(
                "options",
                vec![
                    ("a/materials/a.vmt".into(), vec![1]),
                    ("b/materials/b.vmt".into(), vec![2]),
                ],
            )
            .unwrap();
            assert!(prepared.select(&ids).is_err());
        }
    }

    #[test]
    fn install_instructions_count_as_the_author_instructions() {
        for name in [
            "README.txt",
            "Installation.txt",
            "mod/INSTALL.txt",
            "How to install.md",
            "instructions.txt",
        ] {
            assert!(is_readme(name), "{name}");
        }
        for name in ["credits.txt", "install.vpk", "materials/install.vmt"] {
            assert!(!is_readme(name), "{name}");
        }
    }

    #[test]
    fn readmes_and_choices_are_bounded_and_portable_roots_refuse() {
        let mut entries = vec![("materials/a.vmt".into(), vec![1])];
        entries
            .extend((0..10).map(|i| (format!("README{i}.md"), vec![b'x'; MAX_README_BYTES + 1])));
        let prepared = PreparedModImport::from_entries("instructions", entries).unwrap();
        assert_eq!(prepared.readmes.len(), MAX_READMES);
        assert!(prepared
            .readmes
            .iter()
            .all(|r| r.truncated && r.text.len() == MAX_README_BYTES));
        let entries = (0..257)
            .map(|i| (format!("option{i}/materials/a.vmt"), vec![1]))
            .collect();
        assert!(PreparedModImport::from_entries("many", entries).is_err());
        assert!(PreparedModImport::from_entries(
            "collision",
            vec![
                ("Red/materials/a.vmt".into(), vec![1]),
                ("red/models/a.mdl".into(), vec![2])
            ]
        )
        .is_err());
    }

    #[test]
    fn folder_fingerprint_covers_paths_membership_and_bytes() {
        let entries = vec![
            ("materials/a.vmt".into(), vec![1]),
            ("models/b.mdl".into(), vec![2]),
        ];
        let base = PreparedModImport::from_entries("x", entries.clone())
            .unwrap()
            .fingerprint;
        let mut reversed = entries.clone();
        reversed.reverse();
        assert_eq!(
            base,
            PreparedModImport::from_entries("x", reversed)
                .unwrap()
                .fingerprint
        );
        for changed in [
            vec![("materials/a.vmt".into(), vec![3]), entries[1].clone()],
            vec![("materials/c.vmt".into(), vec![1]), entries[1].clone()],
            vec![entries[0].clone()],
        ] {
            assert_ne!(
                base,
                PreparedModImport::from_entries("x", changed)
                    .unwrap()
                    .fingerprint
            );
        }
    }

    #[test]
    fn selected_packs_install_together_but_a_selected_hud_refuses_the_whole_batch() {
        use crate::mods::{install_mods_to, ModSource};
        use crate::profile::{
            create_profile_record_to, load_library_from, load_manifest, set_active_profile_to,
        };
        let root = crate::test_temp_dir();
        let tf2 = root.join("tf2");
        let profiles = root.join("profiles");
        std::fs::create_dir_all(tf2.join("tf/cfg")).unwrap();
        std::fs::create_dir_all(tf2.join("tf/custom")).unwrap();
        std::fs::write(tf2.join("tf/steam.inf"), "appID=440\n").unwrap();
        create_profile_record_to(&profiles, &tf2, "Main", Vec::<String>::new()).unwrap();
        let id = load_library_from(&profiles, Some(&tf2)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &tf2, &id, Vec::<String>::new()).unwrap();
        let input = || {
            vec![
                ("red/materials/red.vmt".into(), vec![1]),
                ("blue/materials/blue.vmt".into(), vec![2]),
                ("green/materials/green.vmt".into(), vec![3]),
            ]
        };
        let packs = PreparedModImport::from_entries("choices", input())
            .unwrap()
            .select(&["0".into(), "2".into()])
            .unwrap();
        let detail = install_mods_to(
            &profiles,
            &tf2,
            &id,
            packs,
            ModSource::Local,
            Vec::<String>::new(),
        )
        .unwrap();
        assert_eq!(detail.mods.len(), 2);
        assert!(tf2.join("tf/custom/blue/materials/blue.vmt").is_file());
        assert!(tf2.join("tf/custom/red/materials/red.vmt").is_file());
        assert!(!tf2.join("tf/custom/green").exists());
        let before = serde_json::to_vec(&load_manifest(&profiles, &id).unwrap()).unwrap();
        let hud_selection = || {
            PreparedModImport::from_entries(
                "mixed",
                vec![
                    ("other/materials/a.vmt".into(), vec![4]),
                    ("hud/resource/test.res".into(), vec![5]),
                    (
                        "hud/info.vdf".into(),
                        b"\"HUD\" { \"ui_version\" \"3\" }".to_vec(),
                    ),
                ],
            )
            .unwrap()
            .select(&["1".into(), "0".into()])
            .unwrap()
        };
        let error = install_mods_to(
            &profiles,
            &tf2,
            &id,
            hud_selection(),
            ModSource::Local,
            Vec::<String>::new(),
        )
        .unwrap_err();
        assert!(matches!(error, ProfileError::HudImportRequired(_)));
        assert_eq!(
            serde_json::to_vec(&load_manifest(&profiles, &id).unwrap()).unwrap(),
            before
        );
        assert!(!tf2.join("tf/custom/other").exists());
        let error = install_mods_to(
            &profiles,
            &tf2,
            &id,
            hud_selection(),
            ModSource::Local,
            ["tf_win64.exe"],
        )
        .unwrap_err();
        assert!(
            !matches!(error, ProfileError::HudImportRequired(_)),
            "running-game refusal must come first"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn linked_sources_are_not_followed_and_cannot_replace_reviewed_bytes() {
        let root = crate::test_temp_dir();
        let folder = root.join("mod");
        std::fs::create_dir_all(folder.join("materials")).unwrap();
        let leaf = folder.join("materials/a.vmt");
        std::fs::write(&leaf, "reviewed").unwrap();
        let before = PreparedModImport::from_folder(&folder).unwrap().fingerprint;
        let outside = root.join("outside.vmt");
        std::fs::write(&outside, "not reviewed").unwrap();
        std::fs::remove_file(&leaf).unwrap();
        std::os::unix::fs::symlink(&outside, &leaf).unwrap();
        assert!(PreparedModImport::from_folder(&folder).is_err());
        assert!(PreparedModImport::from_vpk_file(&leaf).is_err());
        std::fs::write(folder.join("materials/other.vmt"), "other").unwrap();
        assert_ne!(
            before,
            PreparedModImport::from_folder(&folder).unwrap().fingerprint
        );
        assert_eq!(std::fs::read_to_string(outside).unwrap(), "not reviewed");
        std::fs::remove_dir_all(root).unwrap();
    }
}
