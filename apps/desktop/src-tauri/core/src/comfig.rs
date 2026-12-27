//! Comfig pane helpers: preset, modules, official addons, and package apply.
//!
//! Network-free. Fetch GitHub Release bytes in the Tauri host, then call these.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::apply::{write_owned_file_to, ProfileDetail, WriteOwnedOptions};
use crate::archive::read_regular_file_bounded_within;
use crate::blob::blob_path;
use crate::hash::{metadata_is_link, validate_dir_within};
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::profile::{
    exclusive_file_path, is_file_safe_rel_path, is_shared_file_name, is_shared_rel_path,
    load_library_from, load_manifest, mutate_profile_files_to, normalize_rel_path, profiles_dir,
    FileSource, FileStorage, ProfileError, ProfileFile, ProfileLiveProjection, ProfileManifest,
};
use crate::wizard::{
    file_name_for_rel, pick_release_asset, ComfigPreset, GitHubRelease, OfficialAddon, WizardAsset,
};

pub(crate) const SETUP_HOOK: &str = "tf/cfg/overrides/setup_hook.cfg";
pub(crate) const MODULES_CFG: &str = "tf/cfg/overrides/modules.cfg";
const VOICE_MODULE: &str = "voice_chat";
/// What earlier versions of execs called it.
const OLD_VOICE_MODULE: &str = "voice";
pub(crate) const BASE_VPK: &str = "tf/custom/mastercomfig-base.vpk";
const CUSTOM_PREFIX: &str = "tf/custom/comfig-custom/";
const MAX_COMFIG_CFG_BYTES: u64 = 1024 * 1024;

const JUNK_NAMES: &[&str] = &[
    ".ds_store",
    "thumbs.db",
    "desktop.ini",
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "__macosx",
    "sound.cache",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfigState {
    pub preset: ComfigPreset,
    pub modules: BTreeMap<String, String>,
    pub addons: Vec<OfficialAddon>,
    pub has_base_vpk: bool,
    pub has_comfig_custom: bool,
    pub supported_loader: bool,
    pub release: Option<ComfigRelease>,
    pub package_hashes: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfigRelease {
    pub version: String,
    pub packages: BTreeMap<String, String>,
}

pub fn valid_release_version(version: &str) -> bool {
    version
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && version.len() <= 64
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

impl ComfigRelease {
    pub fn matches_files(&self, files: &[ProfileFile]) -> bool {
        valid_release_version(&self.version)
            && self.packages.contains_key(BASE_VPK)
            && self.packages.len() <= OfficialAddon::all().len() + 1
            && self.packages.iter().all(|(path, hash)| {
                (path == BASE_VPK
                    || OfficialAddon::all()
                        .iter()
                        .any(|addon| addon.rel_path() == *path))
                    && files
                        .iter()
                        .any(|file| file.path == *path && file.sha256 == *hash)
            })
            && files
                .iter()
                .filter(|file| file.path == BASE_VPK || addon_from_rel_path(&file.path).is_some())
                .all(|file| self.packages.get(&file.path) == Some(&file.sha256))
    }
}

/// Adding a loader changes which cfgs TF2 runs, which only `comfig_move` does.
/// Every other write needs a supported loader to be there already.
pub fn ensure_comfig_profile(tf2_root: &Path, profile_id: &str) -> Result<(), ProfileError> {
    ensure_comfig_profile_from(&profiles_dir(), tf2_root, profile_id)
}

fn ensure_comfig_profile_from(profiles: &Path, root: &Path, id: &str) -> Result<(), ProfileError> {
    let library = load_library_from(profiles, Some(root))?;
    let manifest = load_manifest(profiles, id)?;
    if crate::cfg_layer::cfg_layer_from_manifest(profiles, &manifest)?
        != crate::surface::CfgLayer::Comfig
    {
        return Err(ProfileError::Io("This profile does not use a supported mastercomfig loader. Comfig changes are blocked to preserve your current setup.".into()));
    }
    if library.active_profile_id.as_deref() == Some(id)
        && crate::cfg_layer::cfg_layer_from_live(root)? != crate::surface::CfgLayer::Comfig
    {
        return Err(ProfileError::Io("The installed mastercomfig loader differs from this profile. Save or resolve the external change before editing Comfig.".into()));
    }
    // A matching loader shape alone cannot prove release identity. A player
    // may replace a base with another release between a read and an addon write.
    for file in manifest
        .files
        .iter()
        .filter(|file| file.path == BASE_VPK || addon_from_rel_path(&file.path).is_some())
    {
        let source = crate::apply::manifest_source_path(profiles, id, file)?;
        if crate::hash::sha256_file(&source).map_err(|err| ProfileError::Io(err.to_string()))?
            != file.sha256
        {
            return Err(ProfileError::Io("A saved mastercomfig package changed outside execs. Save or repair this profile before editing Comfig.".into()));
        }
        if library.active_profile_id.as_deref() == Some(id) {
            let live = root.join(&file.path);
            crate::hash::validate_file_within(root, &live)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            if crate::hash::sha256_file(&live).map_err(|err| ProfileError::Io(err.to_string()))?
                != file.sha256
            {
                return Err(ProfileError::Io("An installed mastercomfig package changed outside execs. Save or resolve the external change before editing Comfig.".into()));
            }
        }
    }
    Ok(())
}

pub fn comfig_preset_from_str(value: &str) -> Option<ComfigPreset> {
    match value.trim().to_ascii_lowercase().as_str() {
        "ultra" => Some(ComfigPreset::Ultra),
        "high" => Some(ComfigPreset::High),
        "medium_high" => Some(ComfigPreset::MediumHigh),
        "medium" => Some(ComfigPreset::Medium),
        "medium_low" => Some(ComfigPreset::MediumLow),
        "low" => Some(ComfigPreset::Low),
        "very_low" | "destitute" => Some(ComfigPreset::VeryLow),
        "none" | "custom" => Some(ComfigPreset::None),
        _ => None,
    }
}

pub fn parse_setup_hook(text: &str) -> ComfigPreset {
    let mut preset = ComfigPreset::Medium;
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(value) = trimmed.strip_prefix("preset=") else {
            continue;
        };
        if let Some(parsed) = comfig_preset_from_str(value) {
            preset = parsed;
        }
    }
    preset
}

pub fn serialize_setup_hook(preset: ComfigPreset, existing: Option<&str>) -> String {
    let mut out = Vec::new();
    let mut wrote = false;
    if let Some(existing) = existing {
        for line in existing.lines() {
            if line.trim().starts_with("preset=") {
                if !wrote {
                    out.push(format!("preset={}", preset.alias()));
                    wrote = true;
                }
                continue;
            }
            out.push(line.to_string());
        }
    }
    if !wrote {
        out.insert(0, format!("preset={}", preset.alias()));
    }
    let mut text = out.join("\n");
    text.push('\n');
    text
}

pub fn parse_modules_cfg(text: &str) -> BTreeMap<String, String> {
    let mut modules = BTreeMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with('#') {
            continue;
        }
        let Some((name, level)) = trimmed.split_once('=') else {
            continue;
        };
        let name = name.trim();
        let level = level.trim();
        if !is_module_name(name) || !is_module_level(level) {
            continue;
        }
        modules.insert(name.to_ascii_lowercase(), level.to_string());
    }
    if let Some(level) = modules.remove(OLD_VOICE_MODULE) {
        modules.entry(VOICE_MODULE.to_string()).or_insert(level);
    }
    modules
}

/// `modules.cfg` with an old Voice chat line under mastercomfig's own name for
/// it, every other byte kept. `None` when there is nothing to rename.
fn rename_voice_module(text: &str) -> Option<String> {
    let name_of = |line: &str| {
        line.split_once('=')
            .map(|(name, _)| name.trim().to_ascii_lowercase())
    };
    if text
        .lines()
        .any(|line| name_of(line).as_deref() == Some(VOICE_MODULE))
    {
        return None;
    }
    let mut renamed = false;
    let lines: String = text
        .split_inclusive('\n')
        .map(|line| match line.split_once('=') {
            Some((name, level))
                if name.trim().eq_ignore_ascii_case(OLD_VOICE_MODULE)
                    && matches!(level.trim(), "off" | "hidden" | "on") =>
            {
                renamed = true;
                format!("{VOICE_MODULE}={level}")
            }
            _ => line.to_string(),
        })
        .collect();
    renamed.then_some(lines)
}

/// Earlier versions saved Voice chat as `voice`, which mastercomfig ignores.
/// Gives a profile's saved choice the name that works.
pub(crate) fn rename_voice_module_to(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    running: &[String],
) -> Result<(), ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let Some(text) = read_profile_text(profiles_dir, profile_id, &manifest.files, MODULES_CFG)?
        .as_deref()
        .and_then(rename_voice_module)
    else {
        return Ok(());
    };
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    write_owned_file_to(
        profiles_dir,
        tf2_root,
        profile_id,
        MODULES_CFG,
        text.as_bytes(),
        running,
        WriteOwnedOptions::default(),
    )
    .map(|_| ())
}

pub fn serialize_modules_cfg(modules: &BTreeMap<String, String>) -> String {
    let mut text = String::new();
    for (name, level) in modules {
        let name = name.trim();
        let level = level.trim();
        if name.is_empty() || level.is_empty() {
            continue;
        }
        text.push_str(name);
        text.push('=');
        text.push_str(level);
        text.push('\n');
    }
    text
}

const MAX_COMFIG_MODULES: usize = 256;
const MAX_COMFIG_MODULE_NAME_BYTES: usize = 64;
const MAX_COMFIG_MODULE_LEVEL_BYTES: usize = 64;

fn validate_modules_cfg(modules: &BTreeMap<String, String>) -> Result<(), ProfileError> {
    if modules.len() > MAX_COMFIG_MODULES {
        return Err(ProfileError::Io(format!(
            "A modules file may contain at most {MAX_COMFIG_MODULES} entries."
        )));
    }
    for (name, level) in modules {
        if name.len() > MAX_COMFIG_MODULE_NAME_BYTES || name != name.trim() || !is_module_name(name)
        {
            return Err(ProfileError::Io(format!(
                "Invalid mastercomfig module name: {name:?}."
            )));
        }
        if level.len() > MAX_COMFIG_MODULE_LEVEL_BYTES
            || level != level.trim()
            || !is_module_level(level)
        {
            return Err(ProfileError::Io(format!(
                "Invalid level for mastercomfig module {name:?}."
            )));
        }
    }
    Ok(())
}

pub fn addon_from_rel_path(path: &str) -> Option<OfficialAddon> {
    let name = path.replace('\\', "/").rsplit('/').next()?.to_string();
    OfficialAddon::all()
        .iter()
        .copied()
        .find(|addon| addon.vpk_file_name().eq_ignore_ascii_case(&name))
}

pub fn official_package_rel_paths(addons: &[OfficialAddon]) -> Vec<String> {
    let mut paths = vec![BASE_VPK.to_string()];
    for addon in addons {
        let path = addon.rel_path();
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths
}

pub fn official_download_urls(
    rel_paths: &[String],
    release: &GitHubRelease,
) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    for rel in rel_paths {
        let name = file_name_for_rel(rel);
        let Some(asset) = pick_release_asset(release, name) else {
            return Err(format!("Official mastercomfig release is missing {name}."));
        };
        out.push((rel.clone(), asset.browser_download_url.clone()));
    }
    Ok(out)
}

pub fn read_comfig_state(tf2_root: &Path, profile_id: &str) -> Result<ComfigState, ProfileError> {
    read_comfig_state_from(&profiles_dir(), tf2_root, profile_id)
}

pub fn read_active_comfig_state_from(
    profiles_dir: &Path,
    tf2_root: &Path,
) -> Result<Option<ComfigState>, ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    let Some(id) = library.active_profile_id else {
        return Ok(None);
    };
    Ok(Some(read_comfig_state_from(profiles_dir, tf2_root, &id)?))
}

pub fn read_comfig_state_from(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<ComfigState, ProfileError> {
    let _ = load_library_from(profiles_dir, Some(tf2_root))?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let hook = read_profile_text(profiles_dir, profile_id, &manifest.files, SETUP_HOOK)?;
    let modules_text = read_profile_text(profiles_dir, profile_id, &manifest.files, MODULES_CFG)?;
    let mut addons = Vec::new();
    let mut has_base_vpk = false;
    let mut has_comfig_custom = false;
    for file in &manifest.files {
        let lower = file.path.to_ascii_lowercase();
        if is_shared_file_name(file.path.rsplit('/').next().unwrap_or(&file.path)) {
            has_base_vpk = true;
        }
        if lower.starts_with(CUSTOM_PREFIX) {
            has_comfig_custom = true;
        }
        if let Some(addon) = addon_from_rel_path(&file.path) {
            if !addons.contains(&addon) {
                addons.push(addon);
            }
        }
    }
    Ok(ComfigState {
        preset: hook
            .as_deref()
            .map(parse_setup_hook)
            .unwrap_or(ComfigPreset::Medium),
        modules: modules_text
            .as_deref()
            .map(parse_modules_cfg)
            .unwrap_or_default(),
        addons,
        has_base_vpk,
        has_comfig_custom,
        supported_loader: crate::cfg_layer::cfg_layer_from_manifest(profiles_dir, &manifest)?
            == crate::surface::CfgLayer::Comfig,
        release: manifest
            .comfig_release
            .clone()
            .filter(|release| release.matches_files(&manifest.files)),
        package_hashes: manifest
            .files
            .iter()
            .filter(|file| file.path == BASE_VPK || addon_from_rel_path(&file.path).is_some())
            .map(|file| (file.path.clone(), file.sha256.clone()))
            .collect(),
    })
}

pub fn write_comfig_preset(
    tf2_root: &Path,
    profile_id: &str,
    preset: ComfigPreset,
) -> Result<ProfileDetail, ProfileError> {
    write_comfig_preset_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        preset,
        live_process_names(),
    )
}

pub fn write_comfig_preset_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    preset: ComfigPreset,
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    let existing = read_profile_text_from(profiles_dir, tf2_root, profile_id, SETUP_HOOK)?;
    let text = serialize_setup_hook(preset, existing.as_deref());
    write_owned_file_to(
        profiles_dir,
        tf2_root,
        profile_id,
        SETUP_HOOK,
        text.as_bytes(),
        &running,
        WriteOwnedOptions::default(),
    )
}

pub fn write_comfig_modules(
    tf2_root: &Path,
    profile_id: &str,
    modules: &BTreeMap<String, String>,
) -> Result<ProfileDetail, ProfileError> {
    write_comfig_modules_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        modules,
        live_process_names(),
    )
}

pub fn write_comfig_modules_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    modules: &BTreeMap<String, String>,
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    validate_modules_cfg(modules)?;
    let text = serialize_modules_cfg(modules);
    write_owned_file_to(
        profiles_dir,
        tf2_root,
        profile_id,
        MODULES_CFG,
        text.as_bytes(),
        &running,
        WriteOwnedOptions::default(),
    )
}

pub fn set_comfig_addons(
    tf2_root: &Path,
    profile_id: &str,
    addons: &[OfficialAddon],
    assets: &[WizardAsset<'_>],
) -> Result<ProfileDetail, ProfileError> {
    set_comfig_addons_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        addons,
        assets,
        live_process_names(),
    )
}

pub fn set_comfig_addons_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    addons: &[OfficialAddon],
    assets: &[WizardAsset<'_>],
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    set_comfig_addons_with_release_to(
        profiles_dir,
        tf2_root,
        profile_id,
        addons,
        assets,
        None,
        running_names,
    )
}

pub fn set_comfig_addons_with_release_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    addons: &[OfficialAddon],
    assets: &[WizardAsset<'_>],
    release: Option<&ComfigRelease>,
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    let current = read_comfig_state_from(profiles_dir, tf2_root, profile_id)?;
    let desired: Vec<OfficialAddon> = unique_addons(addons);

    // Every asset we are about to install has to be present before anything is
    // removed, so a partial download cannot leave the installed addons gone and
    // the new ones never written.
    let mut install: Vec<(String, &[u8])> = Vec::new();
    for addon in &desired {
        if current.addons.contains(addon) {
            continue;
        }
        let rel = addon.rel_path();
        let Some(asset) = find_asset(assets, &rel) else {
            return Err(ProfileError::Io(format!(
                "Missing official mastercomfig file: {rel}"
            )));
        };
        install.push((rel, asset));
    }

    let mut remove = Vec::new();
    for addon in &current.addons {
        if !desired.contains(addon) {
            remove.push(addon.rel_path());
        }
    }
    let puts: Vec<(String, FileSource<'_>)> = install
        .into_iter()
        .map(|(path, bytes)| (path, FileSource::Bytes(bytes)))
        .collect();
    let before = before_comfig_now(profiles_dir, tf2_root, profile_id)?;
    let identity = release.cloned().or_else(|| {
        if puts.is_empty() {
            current.release.clone()
        } else {
            None
        }
    });
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &remove,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            manifest.before_comfig = before;
            manifest.comfig_release = identity.map(|mut record| {
                record.packages.retain(|path, _| {
                    path == BASE_VPK || desired.iter().any(|addon| addon.rel_path() == *path)
                });
                record
            });
            if manifest
                .comfig_release
                .as_ref()
                .is_some_and(|record| !record.matches_files(&manifest.files))
            {
                return Err(ProfileError::Io(
                    "The mastercomfig release does not match the selected addons.".into(),
                ));
            }
            Ok(())
        },
    )?;
    crate::apply::detail_from_manifest(profiles_dir, &manifest)
}

pub fn import_comfig_custom(
    tf2_root: &Path,
    profile_id: &str,
    source_dir: &Path,
) -> Result<ProfileDetail, ProfileError> {
    import_comfig_custom_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        source_dir,
        live_process_names(),
    )
}

pub fn import_comfig_custom_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    source_dir: &Path,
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    if !source_dir.is_dir() {
        return Err(ProfileError::Io(
            "Pick a comfig-custom folder to import.".into(),
        ));
    }
    // The walk collects paths, not bytes, under the same caps as an archive
    // import; the batch then copies each file straight from disk with one
    // manifest + index write for the whole folder, so nothing is buffered
    // and a failure on file 300 has not rewritten the manifest 299 times.
    let files = collect_import(source_dir, IMPORT_CAPS)?;
    apply_collected_comfig_custom_to(profiles_dir, tf2_root, profile_id, &files, &running)
}

fn apply_collected_comfig_custom_to(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    files: &[(String, PathBuf, u64)],
    running: &[String],
) -> Result<ProfileDetail, ProfileError> {
    let batch: Vec<(String, FileSource<'_>)> = files
        .iter()
        .map(|(rel, path, expected_len)| {
            (
                rel.clone(),
                FileSource::PathExact {
                    path: path.as_path(),
                    expected_len: *expected_len,
                },
            )
        })
        .collect();
    let current = load_manifest(profiles_dir, profile_id)?;
    let previous: Vec<String> = current
        .files
        .iter()
        .filter(|file| file.path.to_ascii_lowercase().starts_with(CUSTOM_PREFIX))
        .map(|file| file.path.clone())
        .collect();
    refuse_untracked_live_comfig_custom(profiles_dir, tf2_root, profile_id, &current)?;
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &batch,
        &previous,
        ProfileLiveProjection::MirrorIfActive,
        running,
        |_| Ok(()),
    )?;
    crate::apply::detail_from_manifest(profiles_dir, &manifest)
}

fn refuse_untracked_live_comfig_custom(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    manifest: &ProfileManifest,
) -> Result<(), ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    if library.active_profile_id.as_deref() != Some(profile_id) {
        return Ok(());
    }
    let dir = tf2_root.join("tf").join("custom").join("comfig-custom");
    let meta = match fs::symlink_metadata(&dir) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) => meta,
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    };
    if metadata_is_link(&meta) || !meta.is_dir() {
        return Err(ProfileError::Io(
            "Refusing to traverse a linked or invalid live comfig-custom folder.".into(),
        ));
    }
    let tracked: BTreeSet<String> = manifest
        .files
        .iter()
        .filter(|file| file.path.to_ascii_lowercase().starts_with(CUSTOM_PREFIX))
        .map(|file| file.path.to_ascii_lowercase())
        .collect();
    let mut pending = vec![dir];
    let mut entries = 0usize;
    while let Some(current) = pending.pop() {
        validate_dir_within(tf2_root, &current).map_err(|err| ProfileError::Io(err.to_string()))?;
        for entry in fs::read_dir(&current).map_err(|err| ProfileError::Io(err.to_string()))? {
            let path = entry
                .map_err(|err| ProfileError::Io(err.to_string()))?
                .path();
            let meta =
                fs::symlink_metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
            entries = entries.saturating_add(1);
            if entries > IMPORT_CAPS.max_files {
                return Err(ProfileError::Io(format!(
                    "The live comfig-custom folder contains more than {} entries.",
                    IMPORT_CAPS.max_files
                )));
            }
            if metadata_is_link(&meta) {
                return Err(ProfileError::Io(
                    "Refusing to traverse a link or junction in the live comfig-custom folder."
                        .into(),
                ));
            }
            if meta.is_dir() {
                pending.push(path);
                continue;
            }
            if !meta.is_file() {
                return Err(ProfileError::Io(
                    "The live comfig-custom folder contains an invalid entry.".into(),
                ));
            }
            let rel = path
                .strip_prefix(tf2_root)
                .map_err(|_| ProfileError::InvalidPath)?
                .to_string_lossy()
                .replace('\\', "/")
                .to_ascii_lowercase();
            if !tracked.contains(&rel) && !rel.ends_with(crate::hash::PART_SUFFIX) {
                return Err(ProfileError::Io(format!(
                    "The live comfig-custom folder contains an untracked file: {rel}. Remove or save it before replacing the folder."
                )));
            }
        }
    }
    Ok(())
}

pub fn apply_official_vpk_bytes(
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
) -> Result<ProfileDetail, ProfileError> {
    apply_official_vpk_bytes_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        rel_path,
        bytes,
        live_process_names(),
    )
}

pub fn apply_official_vpk_bytes_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel_path: &str,
    bytes: &[u8],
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;
    let path = normalize_rel_path(rel_path)?;
    if !is_official_vpk_rel(&path) {
        return Err(ProfileError::ForbiddenPath(path));
    }
    let before = before_comfig_now(profiles_dir, tf2_root, profile_id)?;
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &[(path, FileSource::Bytes(bytes))],
        &[],
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            manifest.before_comfig = before;
            Ok(())
        },
    )?;
    crate::apply::detail_from_manifest(profiles_dir, &manifest)
}

/// Apply every downloaded official VPK as one profile/live transaction. The
/// updater fetches all bytes before calling this function, so a later bad path
/// or failed write cannot leave only the first packages updated.
pub fn apply_official_vpk_batch(
    tf2_root: &Path,
    profile_id: &str,
    files: &[(String, Vec<u8>)],
) -> Result<ProfileDetail, ProfileError> {
    apply_official_vpk_batch_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        files,
        live_process_names(),
    )
}

pub fn apply_official_vpk_batch_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    files: &[(String, Vec<u8>)],
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    apply_release_batch_to(
        profiles_dir,
        tf2_root,
        profile_id,
        files,
        None,
        running_names,
    )
}

pub fn apply_release_batch_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    files: &[(String, Vec<u8>)],
    release: Option<&ComfigRelease>,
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
    ensure_comfig_profile_from(profiles_dir, tf2_root, profile_id)?;

    let mut validated = Vec::with_capacity(files.len());
    for (rel_path, bytes) in files {
        let path = normalize_rel_path(rel_path)?;
        if !is_official_vpk_rel(&path) {
            return Err(ProfileError::ForbiddenPath(path));
        }
        validated.push((path, FileSource::Bytes(bytes.as_slice())));
    }
    let before = before_comfig_now(profiles_dir, tf2_root, profile_id)?;
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &validated,
        &[],
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            if let Some(release) = release {
                if !release.matches_files(&manifest.files) {
                    return Err(ProfileError::Io(
                        "The mastercomfig release does not match the downloaded packages.".into(),
                    ));
                }
            }
            manifest.before_comfig = before;
            manifest.comfig_release = release.cloned();
            Ok(())
        },
    )?;
    crate::apply::detail_from_manifest(profiles_dir, &manifest)
}

fn before_comfig_now(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<Option<crate::comfig_move::BeforeComfig>, ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    Ok(crate::comfig_move::before_comfig_now(
        profiles_dir,
        tf2_root,
        &load_manifest(profiles_dir, profile_id)?,
        library.active_profile_id.as_deref() == Some(profile_id),
    ))
}

fn is_official_vpk_rel(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if !lower.starts_with("tf/custom/") {
        return false;
    }
    let name = lower.rsplit('/').next().unwrap_or("");
    name.starts_with("mastercomfig-") && name.ends_with(".vpk")
}

fn is_module_name(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn is_module_level(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | '-'))
}

fn unique_addons(addons: &[OfficialAddon]) -> Vec<OfficialAddon> {
    let mut out = Vec::new();
    for addon in OfficialAddon::all() {
        if addons.contains(addon) && !out.contains(addon) {
            out.push(*addon);
        }
    }
    out
}

fn find_asset<'a>(assets: &'a [WizardAsset<'a>], rel: &str) -> Option<&'a [u8]> {
    let name = file_name_for_rel(rel);
    assets.iter().find_map(|asset| {
        if asset.path == rel || file_name_for_rel(asset.path).eq_ignore_ascii_case(name) {
            Some(asset.bytes)
        } else {
            None
        }
    })
}

fn read_profile_text_from(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    rel: &str,
) -> Result<Option<String>, ProfileError> {
    let _ = load_library_from(profiles_dir, Some(tf2_root))?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    read_profile_text(profiles_dir, profile_id, &manifest.files, rel)
}

fn read_profile_text(
    profiles_dir: &Path,
    profile_id: &str,
    files: &[ProfileFile],
    rel: &str,
) -> Result<Option<String>, ProfileError> {
    let Some(file) = files.iter().find(|file| file.path == rel) else {
        return Ok(None);
    };
    let source = match file.storage {
        FileStorage::Shared => blob_path(profiles_dir, &file.sha256),
        FileStorage::Exclusive => exclusive_file_path(profiles_dir, profile_id, &file.path),
    };
    if !source.is_file() {
        return Ok(None);
    }
    let bytes = read_regular_file_bounded_within(profiles_dir, &source, MAX_COMFIG_CFG_BYTES)?
        .ok_or_else(|| {
            ProfileError::Io(format!(
                "The stored mastercomfig cfg is larger than {} MiB: {}",
                MAX_COMFIG_CFG_BYTES / (1024 * 1024),
                file.path
            ))
        })?;
    String::from_utf8(bytes).map(Some).map_err(|_| {
        ProfileError::Io(format!(
            "The stored mastercomfig cfg is not valid UTF-8: {}",
            file.path
        ))
    })
}

/// A comfig-custom folder nested deeper than this is a symlink loop or a
/// crafted tree, not something a user hand-made.
const IMPORT_MAX_DEPTH: usize = 32;

const MIB: u64 = 1024 * 1024;

/// What a comfig-custom folder import will take before it gives up: the same
/// ceilings as a HUD or mod archive. The folder is whatever the user pointed
/// at, and without a cap a stray Steam library inside it is read whole.
#[derive(Debug, Clone, Copy)]
struct ImportCaps {
    max_files: usize,
    max_file_bytes: u64,
    max_total_bytes: u64,
}

const IMPORT_CAPS: ImportCaps = ImportCaps {
    max_files: 20_000,
    max_file_bytes: 64 * MIB,
    max_total_bytes: 512 * MIB,
};

/// Every importable file under `source_dir` as `(profile rel path, source
/// path, preflighted length)`, checked against `caps` by count and by declared
/// size. The length is carried into the streaming profile transaction, which
/// refuses an early EOF or even one extra byte before publication.
fn collect_import(
    source_dir: &Path,
    caps: ImportCaps,
) -> Result<Vec<(String, PathBuf, u64)>, ProfileError> {
    let mut out = Vec::new();
    let mut total: u64 = 0;
    walk_import(source_dir, &[], 0, caps, &mut total, &mut out)?;
    Ok(out)
}

fn walk_import(
    dir: &Path,
    rel_parts: &[String],
    depth: usize,
    caps: ImportCaps,
    total: &mut u64,
    out: &mut Vec<(String, PathBuf, u64)>,
) -> Result<(), ProfileError> {
    if depth >= IMPORT_MAX_DEPTH {
        return Err(ProfileError::Io(format!(
            "comfig-custom is nested more than {IMPORT_MAX_DEPTH} folders deep; import stopped."
        )));
    }
    let entries = fs::read_dir(dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_junk_name(&name) {
            continue;
        }
        let path = entry.path();
        if is_symlink(&path) {
            continue;
        }
        if path.is_dir() {
            let mut next = rel_parts.to_vec();
            next.push(name);
            walk_import(&path, &next, depth + 1, caps, total, out)?;
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let mut dest = vec![
            "tf".to_string(),
            "custom".to_string(),
            "comfig-custom".to_string(),
        ];
        dest.extend(rel_parts.iter().cloned());
        dest.push(name);
        let rel = dest.join("/");
        let Ok(rel) = normalize_rel_path(&rel) else {
            continue;
        };
        if !is_file_safe_rel_path(&rel) || is_shared_rel_path(&rel) {
            continue;
        }
        if out.len() >= caps.max_files {
            return Err(ProfileError::Io(format!(
                "comfig-custom has more than {} files; refusing to import it.",
                caps.max_files
            )));
        }
        let len = fs::metadata(&path)
            .map_err(|err| ProfileError::Io(err.to_string()))?
            .len();
        if len > caps.max_file_bytes {
            return Err(ProfileError::Io(format!(
                "{rel} is larger than {} MiB; refusing to import it.",
                caps.max_file_bytes / MIB
            )));
        }
        *total += len;
        if *total > caps.max_total_bytes {
            return Err(ProfileError::Io(format!(
                "comfig-custom holds more than {} MiB; refusing to import it.",
                caps.max_total_bytes / MIB
            )));
        }
        out.push((rel, path, len));
    }
    Ok(())
}

fn is_junk_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if JUNK_NAMES.contains(&lower.as_str()) {
        return true;
    }
    lower.ends_with(".cache") || lower.ends_with(".ztmp") || lower.ends_with(".bak")
}

fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        // Windows directory junctions are reparse points but do not report
        // `FileType::is_symlink()`. Treat every link-like entry alike so a
        // picked comfig-custom tree cannot recurse through a junction.
        .map(|meta| metadata_is_link(&meta))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{create_profile_record_to, set_active_profile_to, FileStorage};
    use crate::test_temp_dir;
    use std::fs::File;
    use std::io::Write;
    use std::path::Path;

    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    fn link_dir(target: &Path, link: &Path) {
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[cfg(windows)]
    fn link_dir(target: &Path, link: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .status()
            .unwrap();
        assert!(status.success(), "could not create test junction");
    }

    #[cfg(unix)]
    fn unlink_dir(link: &Path) {
        fs::remove_file(link).unwrap();
    }

    #[cfg(windows)]
    fn unlink_dir(link: &Path) {
        fs::remove_dir(link).unwrap();
    }

    fn unlocked() -> impl Iterator<Item = &'static str> {
        None::<&str>.into_iter()
    }

    fn tf2_name() -> &'static str {
        if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        }
    }

    fn tf2_root(dir: &Path) -> PathBuf {
        let root = dir.join("Team Fortress 2");
        fs::create_dir_all(root.join("tf").join("cfg")).unwrap();
        fs::create_dir_all(root.join("tf").join("custom")).unwrap();
        fs::write(root.join("tf/steam.inf"), "appID=440\n").unwrap();
        root
    }

    fn write_file(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut file = File::create(path).unwrap();
        file.write_all(contents.as_bytes()).unwrap();
    }

    fn vanilla_profile(dir: &Path) -> (PathBuf, PathBuf, String) {
        let root = tf2_root(dir);
        let profiles = dir.join("execs").join("profiles");
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        (profiles, root, id)
    }

    fn fresh_profile(dir: &Path) -> (PathBuf, PathBuf, String) {
        let (profiles, root, id) = vanilla_profile(dir);
        crate::cfg_layer::install_test_base(&profiles, &root, &id);
        (profiles, root, id)
    }

    #[test]
    fn vanilla_install_reproduction_changes_loader_without_moving_player_cfgs() {
        let dir = test_temp_dir();
        let (profiles, root, id) = vanilla_profile(&dir);
        for (path, bytes) in [
            ("tf/cfg/autoexec.cfg", b"exec execs_binds\n".as_slice()),
            ("tf/cfg/scout.cfg", b"sensitivity 2\n".as_slice()),
        ] {
            write_owned_file_to(
                &profiles,
                &root,
                &id,
                path,
                bytes,
                unlocked(),
                WriteOwnedOptions::default(),
            )
            .unwrap();
        }
        let before = load_manifest(&profiles, &id).unwrap();
        assert_eq!(
            crate::cfg_layer::cfg_layer_from_manifest(&profiles, &before).unwrap(),
            crate::surface::CfgLayer::Vanilla
        );
        crate::cfg_layer::install_test_base(&profiles, &root, &id);
        let after = load_manifest(&profiles, &id).unwrap();
        assert_eq!(
            crate::cfg_layer::cfg_layer_from_manifest(&profiles, &after).unwrap(),
            crate::surface::CfgLayer::Comfig
        );
        assert!(after
            .files
            .iter()
            .any(|file| file.path == "tf/cfg/autoexec.cfg"));
        assert!(!after
            .files
            .iter()
            .any(|file| file.path == "tf/cfg/overrides/autoexec.cfg"));
        cleanup(&dir);
    }

    #[test]
    fn vanilla_comfig_writes_refuse_without_changing_any_player_cfg() {
        let dir = test_temp_dir();
        let (profiles, root, id) = vanilla_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        for path in [
            "tf/cfg/autoexec.cfg",
            "tf/cfg/scout.cfg",
            "tf/cfg/execs_binds.cfg",
            "tf/cfg/execs_gameplay.cfg",
        ] {
            write_owned_file_to(
                &profiles,
                &root,
                &id,
                path,
                b"echo preserved\n",
                unlocked(),
                WriteOwnedOptions::default(),
            )
            .unwrap();
        }
        let before = load_manifest(&profiles, &id).unwrap();
        assert!(
            !read_comfig_state_from(&profiles, &root, &id)
                .unwrap()
                .supported_loader
        );
        let source = dir.join("custom");
        write_file(&source.join("cfg/test.cfg"), "echo custom\n");
        for result in [
            write_comfig_preset_to(&profiles, &root, &id, ComfigPreset::Low, unlocked()),
            write_comfig_modules_to(&profiles, &root, &id, &BTreeMap::new(), unlocked()),
            set_comfig_addons_to(
                &profiles,
                &root,
                &id,
                &[OfficialAddon::NoTutorial],
                &[],
                unlocked(),
            ),
            import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()),
            apply_official_vpk_batch_to(
                &profiles,
                &root,
                &id,
                &[(BASE_VPK.into(), crate::cfg_layer::test_base_vpk())],
                unlocked(),
            ),
        ] {
            assert!(result
                .unwrap_err()
                .message()
                .contains("supported mastercomfig loader"));
        }
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(!root.join(BASE_VPK).exists());
        for file in &before.files {
            assert_eq!(
                fs::read(root.join(&file.path)).unwrap(),
                b"echo preserved\n"
            );
        }
        cleanup(&dir);
    }

    #[test]
    fn live_package_drift_refuses_addons_even_when_the_loader_still_matches() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let mut changed = crate::cfg_layer::test_base_vpk();
        changed.push(0);
        fs::write(root.join(BASE_VPK), &changed).unwrap();
        let err = set_comfig_addons_to(
            &profiles,
            &root,
            &id,
            &[OfficialAddon::NoTutorial],
            &[],
            unlocked(),
        )
        .unwrap_err();
        assert!(
            err.message().contains("package changed outside execs"),
            "{err:?}"
        );
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(fs::read(root.join(BASE_VPK)).unwrap(), changed);
        assert!(!root.join(OfficialAddon::NoTutorial.rel_path()).exists());
        cleanup(&dir);
    }

    #[test]
    fn release_identity_commits_with_packages_and_invalidates_on_hash_changes() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        let files: Vec<(String, Vec<u8>)> = vec![
            (BASE_VPK.into(), crate::cfg_layer::test_base_vpk()),
            (OfficialAddon::NoTutorial.rel_path(), b"addon".to_vec()),
        ];
        let release = ComfigRelease {
            version: "9.100.1".into(),
            packages: files
                .iter()
                .map(|(path, bytes)| (path.clone(), crate::hash::sha256_hex(bytes)))
                .collect(),
        };
        apply_release_batch_to(&profiles, &root, &id, &files, Some(&release), unlocked()).unwrap();
        assert_eq!(
            read_comfig_state_from(&profiles, &root, &id)
                .unwrap()
                .release,
            Some(release.clone())
        );
        let duplicate =
            crate::profile::duplicate_profile_to(&profiles, &root, &id, "Copied", unlocked())
                .unwrap();
        let copy = duplicate
            .profiles
            .iter()
            .find(|profile| profile.id != id)
            .unwrap();
        assert_eq!(
            load_manifest(&profiles, &copy.id).unwrap().comfig_release,
            Some(release.clone())
        );
        let zip = dir.join("profile.zip");
        crate::zip::export_profile_to(&profiles, &root, &id, &zip).unwrap();
        let imported = crate::zip::import_profile_from(&profiles, &root, &zip, unlocked()).unwrap();
        let restored = imported
            .profiles
            .iter()
            .find(|profile| !duplicate.profiles.iter().any(|old| old.id == profile.id))
            .unwrap();
        assert_eq!(
            load_manifest(&profiles, &restored.id)
                .unwrap()
                .comfig_release,
            Some(release.clone())
        );
        let before = load_manifest(&profiles, &id).unwrap();
        let mut wrong = release.clone();
        wrong.packages.insert(BASE_VPK.into(), "0".repeat(64));
        assert!(
            apply_release_batch_to(&profiles, &root, &id, &files, Some(&wrong), unlocked())
                .is_err()
        );
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        set_comfig_addons_to(&profiles, &root, &id, &[], &[], unlocked()).unwrap();
        let removed = read_comfig_state_from(&profiles, &root, &id)
            .unwrap()
            .release
            .unwrap();
        assert_eq!(removed.version, release.version);
        assert_eq!(removed.packages.len(), 1);
        let mut altered = load_manifest(&profiles, &id).unwrap();
        altered
            .files
            .iter_mut()
            .find(|file| file.path == BASE_VPK)
            .unwrap()
            .sha256 = "f".repeat(64);
        assert!(!removed.matches_files(&altered.files));
        let mut legacy = serde_json::to_value(&before).unwrap();
        legacy.as_object_mut().unwrap().remove("comfigRelease");
        assert!(serde_json::from_value::<ProfileManifest>(legacy)
            .unwrap()
            .comfig_release
            .is_none());
        cleanup(&dir);
    }

    #[test]
    fn parse_setup_hook_and_modules() {
        assert_eq!(parse_setup_hook("preset=low\n"), ComfigPreset::Low);
        assert_eq!(
            parse_setup_hook("echo hi\npreset=medium_high\n"),
            ComfigPreset::MediumHigh
        );
        assert_eq!(parse_setup_hook(""), ComfigPreset::Medium);
        let modules = parse_modules_cfg("texture_quality=high\nshadows=off\n// skip\n");
        assert_eq!(
            modules.get("texture_quality").map(String::as_str),
            Some("high")
        );
        assert_eq!(modules.get("shadows").map(String::as_str), Some("off"));
        assert_eq!(
            serialize_modules_cfg(&modules),
            "shadows=off\ntexture_quality=high\n"
        );
    }

    #[test]
    fn an_old_voice_line_reads_and_saves_as_voice_chat() {
        let modules = parse_modules_cfg("shadows=off\nVoice = hidden\n");
        assert_eq!(
            serialize_modules_cfg(&modules),
            "shadows=off\nvoice_chat=hidden\n"
        );
        let both = parse_modules_cfg("voice_chat=on\nvoice=off\n");
        assert_eq!(serialize_modules_cfg(&both), "voice_chat=on\n");
    }

    #[test]
    fn renaming_the_voice_line_keeps_everything_else() {
        assert_eq!(
            rename_voice_module("// mine\r\nvoice=off\r\nvoice_steal=2\r\n\r\nshadows=low")
                .as_deref(),
            Some("// mine\r\nvoice_chat=off\r\nvoice_steal=2\r\n\r\nshadows=low")
        );
        for untouched in [
            "",
            "shadows=low\n",
            "// voice=off\n",
            "voice=loud\n",
            "voice_chat=on\nvoice=off\n",
        ] {
            assert_eq!(rename_voice_module(untouched), None, "{untouched:?}");
        }
    }

    #[test]
    fn absorb_gives_a_saved_voice_choice_its_working_name() {
        let absorb = |profiles: &Path, root: &Path| {
            crate::absorb::absorb_owned_to(
                profiles,
                root,
                unlocked(),
                crate::absorb::AbsorbOptions::default(),
            )
        };
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            MODULES_CFG,
            b"// mine\nvoice=off\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        // An edit made outside the app is taken in first, then renamed with it.
        write_file(&root.join(MODULES_CFG), "// edited\nvoice=hidden\n");

        absorb(&profiles, &root).unwrap();

        let expected = "// edited\nvoice_chat=hidden\n";
        let stored = exclusive_file_path(&profiles, &id, MODULES_CFG);
        assert_eq!(fs::read_to_string(&stored).unwrap(), expected);
        assert_eq!(
            fs::read_to_string(root.join(MODULES_CFG)).unwrap(),
            expected
        );
        let again = absorb(&profiles, &root).unwrap();
        assert!(again.delta.owned_changed.is_empty());
        assert_eq!(fs::read_to_string(&stored).unwrap(), expected);
        cleanup(&dir);
    }

    #[test]
    fn a_profile_without_mastercomfig_keeps_its_modules_file() {
        let dir = test_temp_dir();
        let (profiles, root, id) = vanilla_profile(&dir);
        let text = "voice=off\n";
        write_file(&root.join(MODULES_CFG), text);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        crate::absorb::absorb_owned_to(
            &profiles,
            &root,
            unlocked(),
            crate::absorb::AbsorbOptions::default(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(root.join(MODULES_CFG)).unwrap(), text);
        cleanup(&dir);
    }

    #[test]
    fn write_preset_and_modules_round_trip() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            SETUP_HOOK,
            b"preset=high\necho hello\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();

        write_comfig_preset_to(&profiles, &root, &id, ComfigPreset::Medium, unlocked()).unwrap();
        let mut modules = BTreeMap::new();
        modules.insert("texture_quality".into(), "high".into());
        write_comfig_modules_to(&profiles, &root, &id, &modules, unlocked()).unwrap();

        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert_eq!(state.preset, ComfigPreset::Medium);
        assert_eq!(
            state.modules.get("texture_quality").map(String::as_str),
            Some("high")
        );
        let hook = exclusive_file_path(&profiles, &id, SETUP_HOOK);
        assert_eq!(
            fs::read_to_string(&hook).unwrap(),
            "preset=medium\necho hello\n"
        );
        assert_eq!(
            fs::read_to_string(exclusive_file_path(&profiles, &id, MODULES_CFG)).unwrap(),
            "texture_quality=high\n"
        );
        cleanup(&dir);
    }

    #[test]
    fn stored_comfig_cfg_read_accepts_the_limit_and_rejects_one_byte_more() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        let mut exact = b"preset=low\n".to_vec();
        exact.resize(MAX_COMFIG_CFG_BYTES as usize, b' ');
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            SETUP_HOOK,
            &exact,
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert_eq!(
            read_comfig_state_from(&profiles, &root, &id)
                .unwrap()
                .preset,
            ComfigPreset::Low
        );

        exact.push(b' ');
        std::fs::write(exclusive_file_path(&profiles, &id, SETUP_HOOK), exact).unwrap();
        let err = read_comfig_state_from(&profiles, &root, &id).unwrap_err();
        assert!(err.message().contains("larger than 1 MiB"), "{err:?}");

        std::fs::write(exclusive_file_path(&profiles, &id, SETUP_HOOK), [0xff]).unwrap();
        let err = read_comfig_state_from(&profiles, &root, &id).unwrap_err();
        assert!(err.message().contains("not valid UTF-8"), "{err:?}");
        cleanup(&dir);
    }

    #[test]
    fn module_write_rejects_cfg_injection_without_changing_the_profile() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        let mut valid = BTreeMap::new();
        valid.insert("texture_quality".into(), "high".into());
        write_comfig_modules_to(&profiles, &root, &id, &valid, unlocked()).unwrap();
        let before_manifest = load_manifest(&profiles, &id).unwrap();
        let modules_path = exclusive_file_path(&profiles, &id, MODULES_CFG);
        let before_text = fs::read_to_string(&modules_path).unwrap();

        let mut injected = BTreeMap::new();
        injected.insert("texture_quality".into(), "high\nquit".into());
        let err =
            write_comfig_modules_to(&profiles, &root, &id, &injected, unlocked()).unwrap_err();
        assert!(err.message().contains("Invalid level"), "{err:?}");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before_manifest);
        assert_eq!(fs::read_to_string(modules_path).unwrap(), before_text);
        cleanup(&dir);
    }

    #[test]
    fn module_write_bounds_names_levels_and_entry_count() {
        let mut modules = BTreeMap::new();
        modules.insert("x".repeat(MAX_COMFIG_MODULE_NAME_BYTES + 1), "high".into());
        assert!(validate_modules_cfg(&modules).is_err());

        modules.clear();
        modules.insert(
            "texture".into(),
            "x".repeat(MAX_COMFIG_MODULE_LEVEL_BYTES + 1),
        );
        assert!(validate_modules_cfg(&modules).is_err());

        modules.clear();
        for index in 0..=MAX_COMFIG_MODULES {
            modules.insert(format!("module_{index}"), "high".into());
        }
        assert!(validate_modules_cfg(&modules).is_err());
    }

    #[test]
    fn addon_add_remove_updates_manifest_paths() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let addon = OfficialAddon::NoTutorial;
        let rel = addon.rel_path();
        let bytes = b"addon-vpk";
        let assets = [WizardAsset {
            path: "tf/custom/mastercomfig-addon-no-tutorial.vpk",
            bytes,
        }];

        set_comfig_addons_to(&profiles, &root, &id, &[addon], &assets, unlocked()).unwrap();
        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert_eq!(state.addons, vec![OfficialAddon::NoTutorial]);
        let paths: Vec<String> = load_manifest(&profiles, &id)
            .unwrap()
            .files
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert!(paths.contains(&rel));
        assert_eq!(
            fs::read(root.join("tf/custom").join(addon.vpk_file_name())).unwrap(),
            b"addon-vpk"
        );

        set_comfig_addons_to(&profiles, &root, &id, &[], &[], unlocked()).unwrap();
        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert!(state.addons.is_empty());
        let paths: Vec<String> = load_manifest(&profiles, &id)
            .unwrap()
            .files
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert!(!paths.contains(&rel));
        assert!(!root.join("tf/custom").join(addon.vpk_file_name()).is_file());
        cleanup(&dir);
    }

    #[test]
    fn official_batch_rejects_an_escaping_path_before_any_package_changes() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let victim = root.join("victim.vpk");
        fs::write(&victim, b"outside custom").unwrap();
        let before = load_manifest(&profiles, &id).unwrap();

        let err = apply_official_vpk_batch_to(
            &profiles,
            &root,
            &id,
            &[
                (BASE_VPK.into(), b"new base".to_vec()),
                ("tf/custom/../../victim.vpk".into(), b"bad".to_vec()),
            ],
            unlocked(),
        )
        .unwrap_err();

        assert!(matches!(err, ProfileError::InvalidPath));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(
            fs::read(root.join(BASE_VPK)).unwrap(),
            crate::cfg_layer::test_base_vpk()
        );
        assert_eq!(fs::read(victim).unwrap(), b"outside custom");
        cleanup(&dir);
    }

    #[test]
    fn addon_change_rolls_back_profile_live_files_and_manifest_together() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let old = OfficialAddon::NoTutorial;
        let old_assets = [WizardAsset {
            path: "tf/custom/mastercomfig-addon-no-tutorial.vpk",
            bytes: b"old addon",
        }];
        set_comfig_addons_to(&profiles, &root, &id, &[old], &old_assets, unlocked()).unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let manifest_part = crate::hash::part_path(&crate::profile::manifest_file(&profiles, &id));
        fs::create_dir_all(&manifest_part).unwrap();

        let replacement = OfficialAddon::Lowmem;
        let replacement_assets = [WizardAsset {
            path: "tf/custom/mastercomfig-addon-lowmem.vpk",
            bytes: b"new addon",
        }];
        let err = set_comfig_addons_to(
            &profiles,
            &root,
            &id,
            &[replacement],
            &replacement_assets,
            unlocked(),
        )
        .unwrap_err();
        assert!(matches!(err, ProfileError::Io(_)), "{err:?}");

        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(
            fs::read(root.join("tf/custom").join(old.vpk_file_name())).unwrap(),
            b"old addon"
        );
        assert!(!root
            .join("tf/custom")
            .join(replacement.vpk_file_name())
            .exists());
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, &old.rel_path())).unwrap(),
            b"old addon"
        );
        assert!(!exclusive_file_path(&profiles, &id, &replacement.rel_path()).exists());
        cleanup(&dir);
    }

    /// The remove must not run before the assets are checked, or a partial
    /// download leaves the installed addon removed and the new one never
    /// written.
    #[test]
    fn a_missing_new_asset_leaves_the_installed_addons_alone() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let installed = OfficialAddon::NoTutorial;
        let assets = [WizardAsset {
            path: "tf/custom/mastercomfig-addon-no-tutorial.vpk",
            bytes: b"addon-vpk",
        }];
        set_comfig_addons_to(&profiles, &root, &id, &[installed], &assets, unlocked()).unwrap();

        // Swap to a different addon, but hand over none of its bytes.
        let err = set_comfig_addons_to(
            &profiles,
            &root,
            &id,
            &[OfficialAddon::Lowmem],
            &[],
            unlocked(),
        )
        .unwrap_err();
        assert!(matches!(err, ProfileError::Io(ref msg) if msg.contains("Missing official")));

        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert_eq!(state.addons, vec![OfficialAddon::NoTutorial]);
        assert_eq!(
            fs::read(root.join("tf/custom").join(installed.vpk_file_name())).unwrap(),
            b"addon-vpk"
        );
        cleanup(&dir);
    }

    #[test]
    fn import_refuses_a_folder_nested_past_the_depth_cap() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let source = dir.join("comfig-custom");
        let mut deep = source.clone();
        for index in 0..(IMPORT_MAX_DEPTH + 2) {
            deep = deep.join(format!("d{index}"));
        }
        write_file(&deep.join("x.cfg"), "fov_desired 90\n");

        let err = import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()).unwrap_err();
        assert!(matches!(err, ProfileError::Io(ref msg) if msg.contains("folders deep")));
        cleanup(&dir);
    }

    /// The folder walk stops at the same ceilings an archive import has: by
    /// file count, by single file size, and by total size — before any bytes
    /// are read.
    #[test]
    fn import_refuses_a_folder_past_the_caps() {
        let dir = test_temp_dir();
        let caps = ImportCaps {
            max_files: 2,
            max_file_bytes: 8,
            max_total_bytes: 12,
        };

        let too_many = dir.join("many");
        for name in ["a.cfg", "b.cfg", "c.cfg"] {
            write_file(&too_many.join(name), "x");
        }
        let err = collect_import(&too_many, caps).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("more than 2 files")),
            "{err:?}"
        );

        let too_big = dir.join("big");
        write_file(&too_big.join("huge.cfg"), "123456789");
        let err = collect_import(&too_big, caps).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("larger than")),
            "{err:?}"
        );

        let too_much = dir.join("total");
        write_file(&too_much.join("a.cfg"), "1234567");
        write_file(&too_much.join("b.cfg"), "1234567");
        let err = collect_import(&too_much, caps).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("holds more than")),
            "{err:?}"
        );

        let fine = dir.join("fine");
        write_file(&fine.join("a.cfg"), "12345");
        write_file(&fine.join("sub/b.cfg"), "12345");
        let files = collect_import(&fine, caps).unwrap();
        let mut rels: Vec<&str> = files.iter().map(|(rel, _, _)| rel.as_str()).collect();
        rels.sort();
        assert_eq!(
            rels,
            vec![
                "tf/custom/comfig-custom/a.cfg",
                "tf/custom/comfig-custom/sub/b.cfg"
            ]
        );
        assert_eq!(
            IMPORT_CAPS.max_files,
            crate::hud::HUD_LIMITS.max_entries,
            "folder and archive imports share one ceiling"
        );
        cleanup(&dir);
    }

    #[test]
    fn folder_import_does_not_follow_a_nested_link_or_junction() {
        let dir = test_temp_dir();
        let source = dir.join("comfig-custom");
        let outside = dir.join("outside");
        write_file(&outside.join("autoexec.cfg"), "quit\n");
        fs::create_dir_all(&source).unwrap();
        let link = source.join("linked");
        link_dir(&outside, &link);

        let files = collect_import(&source, IMPORT_CAPS).unwrap();
        assert!(files.is_empty());
        unlink_dir(&link);
        cleanup(&dir);
    }

    #[test]
    fn a_source_that_grows_after_the_folder_scan_is_not_published() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let source = dir.join("comfig-custom");
        let source_file = source.join("autoexec.cfg");
        write_file(&source_file, "echo safe\n");
        let files = collect_import(&source, IMPORT_CAPS).unwrap();
        let before = load_manifest(&profiles, &id).unwrap();

        // Simulate the picker source changing in the gap between the metadata
        // walk and transaction staging. One byte beyond the exact scanned
        // length must abort before either the library or live file appears.
        let mut handle = fs::OpenOptions::new()
            .append(true)
            .open(&source_file)
            .unwrap();
        handle.write_all(b"x").unwrap();
        handle.flush().unwrap();
        let err = apply_collected_comfig_custom_to(&profiles, &root, &id, &files, &Vec::new())
            .unwrap_err();
        assert!(err.message().contains("validated length"), "{err:?}");

        let rel = "tf/custom/comfig-custom/autoexec.cfg";
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(!exclusive_file_path(&profiles, &id, rel).exists());
        assert!(!root
            .join(rel.replace('/', std::path::MAIN_SEPARATOR_STR))
            .exists());
        cleanup(&dir);
    }

    #[test]
    fn import_copies_file_under_comfig_custom() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let source = dir.join("comfig-custom");
        write_file(&source.join("autoexec.cfg"), "echo imported\n");
        write_file(&source.join(".DS_Store"), "junk");

        import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()).unwrap();
        let rel = "tf/custom/comfig-custom/autoexec.cfg";
        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert!(state.has_comfig_custom);
        assert_eq!(
            fs::read_to_string(exclusive_file_path(&profiles, &id, rel)).unwrap(),
            "echo imported\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("tf/custom/comfig-custom/autoexec.cfg")).unwrap(),
            "echo imported\n"
        );
        let paths: Vec<String> = load_manifest(&profiles, &id)
            .unwrap()
            .files
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert!(paths.contains(&rel.to_string()));
        assert!(!paths
            .iter()
            .any(|path| path.to_ascii_lowercase().contains("ds_store")));
        cleanup(&dir);
    }

    #[test]
    fn custom_import_rolls_back_profile_and_live_files_if_manifest_commit_fails() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let source = dir.join("comfig-custom");
        write_file(&source.join("autoexec.cfg"), "echo imported\n");
        let before = load_manifest(&profiles, &id).unwrap();
        let manifest_part = crate::hash::part_path(&crate::profile::manifest_file(&profiles, &id));
        fs::create_dir_all(&manifest_part).unwrap();

        let err = import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()).unwrap_err();
        assert!(matches!(err, ProfileError::Io(_)), "{err:?}");

        let rel = "tf/custom/comfig-custom/autoexec.cfg";
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert!(!exclusive_file_path(&profiles, &id, rel).exists());
        assert!(!root
            .join(rel.replace('/', std::path::MAIN_SEPARATOR_STR))
            .exists());
        cleanup(&dir);
    }

    #[test]
    fn custom_import_is_an_exact_replace_not_a_merge() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let first = dir.join("first-comfig-custom");
        write_file(&first.join("old-only.cfg"), "echo old\n");
        write_file(&first.join("same.cfg"), "echo first\n");
        import_comfig_custom_to(&profiles, &root, &id, &first, unlocked()).unwrap();

        let replacement = dir.join("replacement-comfig-custom");
        write_file(&replacement.join("same.cfg"), "echo second\n");
        write_file(&replacement.join("new-only.cfg"), "echo new\n");
        import_comfig_custom_to(&profiles, &root, &id, &replacement, unlocked()).unwrap();

        let old_rel = "tf/custom/comfig-custom/old-only.cfg";
        let same_rel = "tf/custom/comfig-custom/same.cfg";
        let new_rel = "tf/custom/comfig-custom/new-only.cfg";
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(!manifest.files.iter().any(|file| file.path == old_rel));
        assert!(manifest.files.iter().any(|file| file.path == same_rel));
        assert!(manifest.files.iter().any(|file| file.path == new_rel));
        assert!(!exclusive_file_path(&profiles, &id, old_rel).exists());
        assert!(!root
            .join(old_rel.replace('/', std::path::MAIN_SEPARATOR_STR))
            .exists());
        assert_eq!(
            fs::read_to_string(root.join(same_rel.replace('/', std::path::MAIN_SEPARATOR_STR)))
                .unwrap(),
            "echo second\n"
        );
        cleanup(&dir);
    }

    #[test]
    fn custom_import_refuses_untracked_live_content() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let stray = root.join("tf/custom/comfig-custom/cfg/autoexec.cfg");
        write_file(&stray, "quit\n");
        let source = dir.join("replacement-comfig-custom");
        write_file(&source.join("safe.cfg"), "echo safe\n");
        let before = load_manifest(&profiles, &id).unwrap();

        let err = import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()).unwrap_err();

        assert!(err.message().contains("loader differs"), "{err:?}");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(fs::read_to_string(stray).unwrap(), "quit\n");
        cleanup(&dir);
    }

    #[test]
    fn import_refuses_a_linked_live_parent_before_changing_the_profile() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let source = dir.join("source-comfig-custom");
        write_file(&source.join("autoexec.cfg"), "echo imported\n");
        let outside = dir.join("outside-comfig-custom");
        fs::create_dir_all(&outside).unwrap();
        let victim = outside.join("autoexec.cfg");
        fs::write(&victim, b"outside").unwrap();
        let link = root.join("tf").join("custom").join("comfig-custom");
        link_dir(&outside, &link);
        let before = load_manifest(&profiles, &id).unwrap();

        let err = import_comfig_custom_to(&profiles, &root, &id, &source, unlocked()).unwrap_err();

        assert!(
            matches!(err, ProfileError::InvalidPath)
                || err.message().contains("link")
                || err.message().contains("reparse"),
            "{err:?}"
        );
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(fs::read(&victim).unwrap(), b"outside");
        unlink_dir(&link);
        cleanup(&dir);
    }

    #[test]
    fn refuses_while_tf2_running() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        let err = write_comfig_preset_to(&profiles, &root, &id, ComfigPreset::High, [tf2_name()])
            .unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);

        let source = dir.join("comfig-custom");
        write_file(&source.join("note.txt"), "x\n");
        let err =
            import_comfig_custom_to(&profiles, &root, &id, &source, [tf2_name()]).unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);

        let err =
            apply_official_vpk_bytes_to(&profiles, &root, &id, BASE_VPK, b"base", [tf2_name()])
                .unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);
        cleanup(&dir);
    }

    #[test]
    fn official_vpk_bytes_are_shared_for_base() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        apply_official_vpk_bytes_to(
            &profiles,
            &root,
            &id,
            BASE_VPK,
            &crate::cfg_layer::test_base_vpk(),
            unlocked(),
        )
        .unwrap();
        apply_official_vpk_bytes_to(
            &profiles,
            &root,
            &id,
            "tf/custom/mastercomfig-addon-lowmem.vpk",
            b"addon-vpk",
            unlocked(),
        )
        .unwrap();
        let manifest = load_manifest(&profiles, &id).unwrap();
        let base = manifest
            .files
            .iter()
            .find(|file| file.path == BASE_VPK)
            .unwrap();
        assert_eq!(base.storage, FileStorage::Shared);
        let addon = manifest
            .files
            .iter()
            .find(|file| file.path == "tf/custom/mastercomfig-addon-lowmem.vpk")
            .unwrap();
        assert_eq!(addon.storage, FileStorage::Exclusive);
        let state = read_comfig_state_from(&profiles, &root, &id).unwrap();
        assert!(state.has_base_vpk);
        assert_eq!(state.addons, vec![OfficialAddon::Lowmem]);
        cleanup(&dir);
    }

    #[test]
    fn official_batch_rolls_back_every_package_if_manifest_commit_fails() {
        let dir = test_temp_dir();
        let (profiles, root, id) = fresh_profile(&dir);
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        let addon = "tf/custom/mastercomfig-addon-lowmem.vpk";
        let old = [
            (BASE_VPK.into(), crate::cfg_layer::test_base_vpk()),
            (addon.into(), b"old addon".to_vec()),
        ];
        apply_official_vpk_batch_to(&profiles, &root, &id, &old, unlocked()).unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let manifest_part = crate::hash::part_path(&crate::profile::manifest_file(&profiles, &id));
        fs::create_dir_all(&manifest_part).unwrap();

        let replacement = [
            (BASE_VPK.into(), b"new base".to_vec()),
            (addon.into(), b"new addon".to_vec()),
        ];
        let err = apply_official_vpk_batch_to(&profiles, &root, &id, &replacement, unlocked())
            .unwrap_err();
        assert!(matches!(err, ProfileError::Io(_)), "{err:?}");

        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(
            fs::read(root.join("tf/custom/mastercomfig-base.vpk")).unwrap(),
            crate::cfg_layer::test_base_vpk()
        );
        assert_eq!(
            fs::read(root.join(addon.replace('/', std::path::MAIN_SEPARATOR_STR))).unwrap(),
            b"old addon"
        );
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, addon)).unwrap(),
            b"old addon"
        );
        cleanup(&dir);
    }
}
