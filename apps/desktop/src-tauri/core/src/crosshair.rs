//! First-party per-weapon VTF crosshairs. Reads the user's official VPK; never writes it.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::apply::{cfg_layer_from_manifest, detail_from_manifest, ProfileDetail};
use crate::archive::read_regular_file_bounded_within;
use crate::hash::{metadata_is_link, validate_dir_within};
use crate::ice::{decrypt_weapon_ctx, encrypt_weapon_ctx};
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::profile::{
    exclusive_file_path, load_library_from, load_manifest, mutate_profile_files_to, profiles_dir,
    CrosshairRecord, FileSource, ProfileError, ProfileLiveProjection, ProfileManifest,
};
use crate::surface::CfgLayer;
use crate::vdf::{parse_vdf, serialize_vdf, VdfMap, VdfValue};
use crate::vpk::{read_vpk_dir_file_filtered, write_vpk_v2};

pub const EXECS_CROSSHAIRS_PACK: &str = "execs-crosshairs";
pub const CROSSHAIR_SIZE: u32 = 64;
const THUMB_DIR: &str = "materials/vgui/replay/thumbnails";
const IMAGE_FORMAT_BGRA8888: u32 = 12;
const VTF_FLAGS: u32 = 0x0001 | 0x0004 | 0x0008 | 0x0100 | 0x0200 | 0x2000;
const GAMEPLAY_VANILLA_PATH: &str = "tf/cfg/execs_gameplay.cfg";
const GAMEPLAY_COMFIG_PATH: &str = "tf/cfg/overrides/execs_gameplay.cfg";
const MAX_STORED_CROSSHAIR_BYTES: u64 = 16 * 1024 * 1024;
const MAX_GAMEPLAY_CFG_BYTES: u64 = 1024 * 1024;
const MAX_LIVE_PACK_ENTRIES: usize = 20_000;
const MAX_LIBRARY_ENTRIES: usize = 512;
const MAX_ASSIGNMENTS: usize = 512;
const MAX_LIBRARY_BYTES: usize = 32 * 1024 * 1024;
const MAX_ASSIGNMENT_KEY_BYTES: usize = 128;
const MAX_DESIGN_BYTES: usize = 256 * 1024;

/// Procedurally rendered first-party shapes. "custom" is the imported PNG.
const SHAPES: [&str; 9] = [
    "dot",
    "cross",
    "plus-gap",
    "circle",
    "t",
    "custom",
    "execs-chevron",
    "execs-diamond",
    "execs-ring-cross",
];

/// TF2's own choices, usable as the base or as a per-weapon override inside a
/// pack. `tf-default` keeps the weapon's own Valve script (the pack does not
/// ship one for it); `tf-crosshair1`..`7` point the weapon script at Valve's
/// `vgui/crosshairs/crosshairN` material, so no Valve art is copied.
pub const TF_DEFAULT_CROSSHAIR: &str = "tf-default";
const TF_SPRITE_PREFIX: &str = "tf-crosshair";

/// The Valve material stem (`crosshair3`) a `tf-crosshair3` choice names.
pub fn valve_crosshair_stem(name: &str) -> Option<&str> {
    let stem = name.strip_prefix("tf-")?;
    let number = stem.strip_prefix("crosshair")?;
    (number.len() == 1 && ('1'..='7').contains(&number.chars().next()?)).then_some(stem)
}

/// Any TF2-owned choice: never a library entry, never a pack material.
pub fn is_valve_crosshair_choice(name: &str) -> bool {
    name == TF_DEFAULT_CROSSHAIR || valve_crosshair_stem(name).is_some()
}

/// Names must survive VPK paths, VMT text, and material lookups unescaped.
pub fn valid_crosshair_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// A valid imported pack can store a community VTF under a name later
/// reserved for a first-party shape. Only its explicit VTF library record
/// permits recovery under the namespaced name used by current drafts.
fn legacy_community_stem(record: &CrosshairRecord, name: &str) -> Option<&'static str> {
    let old_name = match name {
        "venom_circle" => "circle",
        "venom_dot" => "dot",
        _ => return None,
    };
    (record
        .library
        .get(old_name)
        .is_some_and(|format| format == "vtf")
        && !record.library.contains_key(name))
    .then_some(old_name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CrosshairAssetFormat {
    /// A ready-made VTF written into the pack verbatim (community crosshairs).
    Vtf,
    /// 64×64 unpremultiplied RGBA to encode with our own VTF writer (designer).
    Rgba,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct CrosshairAsset {
    pub format: CrosshairAssetFormat,
    pub bytes: Vec<u8>,
}

enum ResolvedAsset {
    Rgba(Vec<u8>),
    VtfVerbatim(Vec<u8>),
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrosshairBuildSettings {
    pub scale: u32,
    pub stock: crate::profile::CrosshairStockSettings,
    pub library_names: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CrosshairSourceState {
    None,
    Current,
    Changed,
    Unverified,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrosshairSourceStatus {
    pub state: CrosshairSourceState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

fn weapon_scripts_fingerprint(scripts: &BTreeMap<String, String>) -> String {
    let mut hash = Sha256::new();
    for (path, body) in scripts {
        hash.update((path.len() as u64).to_le_bytes());
        hash.update(path.as_bytes());
        hash.update((body.len() as u64).to_le_bytes());
        hash.update(body.as_bytes());
    }
    format!("{:x}", hash.finalize())
}

/// Compare a saved pack with the currently installed Valve weapon scripts.
/// Legacy records have no hash and remain readable, but are unverified.
pub fn crosshair_source_status_to(
    profiles: &Path,
    tf2_root: &Path,
    profile_id: &str,
) -> Result<CrosshairSourceStatus, ProfileError> {
    let manifest = load_manifest(profiles, profile_id)?;
    let Some(record) = manifest.crosshair else {
        return Ok(CrosshairSourceStatus {
            state: CrosshairSourceState::None,
            reason: None,
        });
    };
    let Some(saved_hash) = record.source_scripts_sha256 else {
        return Ok(CrosshairSourceStatus {
            state: CrosshairSourceState::Unverified,
            reason: None,
        });
    };
    let scripts = match load_weapon_scripts(tf2_root) {
        Ok(scripts) => scripts,
        Err(err) => {
            return Ok(CrosshairSourceStatus {
                state: CrosshairSourceState::Unavailable,
                reason: Some(err.message()),
            });
        }
    };
    Ok(CrosshairSourceStatus {
        state: if weapon_scripts_fingerprint(&scripts) == saved_hash {
            CrosshairSourceState::Current
        } else {
            CrosshairSourceState::Changed
        },
        reason: None,
    })
}

fn validate_build_settings(settings: &CrosshairBuildSettings) -> Result<(), ProfileError> {
    if settings.library_names.as_ref().is_some_and(|names| {
        names.len() > MAX_LIBRARY_ENTRIES || names.iter().any(|name| !valid_crosshair_name(name))
    }) {
        return Err(ProfileError::Io(
            "The crosshair library names are invalid or exceed the limit.".into(),
        ));
    }
    // Retain a player's external material selection for when the custom pack
    // is deactivated. Only a cfg-safe material name may enter a saved record.
    if !(16..=64).contains(&settings.scale)
        || !(16..=64).contains(&settings.stock.scale)
        || settings.stock.file.len() > 128
        || !settings
            .stock
            .file
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b'/'))
    {
        return Err(ProfileError::Io(
            "Crosshair size must be 16–64 and the in-game material name must be cfg-safe.".into(),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn apply_crosshairs_configured(
    tf2_root: &Path,
    profile_id: &str,
    shape: &str,
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    color: Option<[u8; 3]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
    settings: &CrosshairBuildSettings,
) -> Result<ProfileDetail, ProfileError> {
    refuse_if_running_among(live_process_names())?;
    let scripts = load_weapon_scripts(tf2_root)?;
    apply_crosshairs_configured_with_scripts(
        &profiles_dir(),
        tf2_root,
        profile_id,
        shape,
        assignments,
        custom_rgba,
        color,
        library,
        design,
        Some(settings),
        &scripts,
        live_process_names(),
    )
}

/// Keep assets in an unmounted subtree of the same owned pack. Transactional
/// file moves preserve recovery, exports, absorb identity and old profile reads.
pub fn deactivate_crosshairs_to<I, S>(
    profiles: &Path,
    root: &Path,
    id: &str,
    running: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    deactivate_crosshairs_with_stock_to(profiles, root, id, None, running)
}

/// Deactivate the pack and publish `stock` (TF2's own crosshair file and size)
/// in the same transaction. `None` restores the stock choice saved with the
/// pack. The chosen settings become the pack's remembered stock choice.
pub fn deactivate_crosshairs_with_stock_to<I, S>(
    profiles: &Path,
    root: &Path,
    id: &str,
    stock_choice: Option<crate::profile::CrosshairStockSettings>,
    running: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running.into_iter().map(|s| s.as_ref().to_owned()).collect();
    refuse_if_running_among(&running)?;
    let manifest = load_manifest(profiles, id)?;
    let Some(record) = &manifest.crosshair else {
        return detail_from_manifest(profiles, &manifest);
    };
    if record.inactive {
        return detail_from_manifest(profiles, &manifest);
    }
    refuse_untracked_live_pack_files(profiles, root, id, &manifest)?;
    let previous = pack_paths(profiles, id)?;
    let prefix = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/");
    let mut prepared = Vec::new();
    for path in &previous {
        let live = root.join(path);
        if live.exists() {
            let expected = manifest
                .files
                .iter()
                .find(|file| &file.path == path)
                .unwrap();
            let live_bytes =
                read_regular_file_bounded_within(root, &live, MAX_STORED_CROSSHAIR_BYTES)?
                    .ok_or_else(|| {
                        ProfileError::Io("The live crosshair file is missing or too large.".into())
                    })?;
            if crate::hash::sha256_hex(&live_bytes) != expected.sha256 {
                return Err(ProfileError::Io("The live crosshair pack changed. Capture those changes before switching crosshair modes.".into()));
            }
        }
        let bytes = crate::apply::profile_file_bytes_from(profiles, id, path)?;
        prepared.push((format!("{prefix}inactive/{}", &path[prefix.len()..]), bytes));
    }
    let path = if cfg_layer_from_manifest(profiles, &manifest)? == CfgLayer::Comfig {
        GAMEPLAY_COMFIG_PATH
    } else {
        GAMEPLAY_VANILLA_PATH
    };
    let cfg = crate::apply::current_managed_bytes(profiles, root, &manifest, path)?;
    crate::managed_cfg::validate_quotes(&cfg)?;
    let stock = stock_choice
        .clone()
        .or_else(|| record.stock.clone())
        .unwrap_or(crate::profile::CrosshairStockSettings {
            file: String::new(),
            scale: 32,
        });
    validate_build_settings(&CrosshairBuildSettings {
        scale: 32,
        stock: stock.clone(),
        library_names: None,
    })?;
    // Replace the crosshair lines rather than appending another copy; the
    // colour carries over exactly as the managed cfg already has it.
    let mut submitted = format!(
        "cl_crosshair_file \"{}\"\ncl_crosshair_scale {}\n",
        stock.file, stock.scale
    );
    for name in [
        "cl_crosshair_red",
        "cl_crosshair_green",
        "cl_crosshair_blue",
    ] {
        if let Some(value) =
            crate::managed_cfg::scalar(&cfg, name).and_then(|v| v.parse::<u8>().ok())
        {
            submitted.push_str(&format!("{name} {value}\n"));
        }
    }
    let cfg = crate::managed_cfg::merge_scope(
        &cfg,
        submitted.as_bytes(),
        crate::managed_cfg::ManagedCfgScope::Crosshair,
    )?;
    prepared.push((path.to_owned(), cfg));
    let puts: Vec<_> = prepared
        .iter()
        .map(|(path, bytes)| (path.clone(), FileSource::Bytes(bytes)))
        .collect();
    let result = mutate_profile_files_to(
        profiles,
        root,
        id,
        &puts,
        &previous,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            if let Some(record) = &mut manifest.crosshair {
                record.inactive = true;
                if stock_choice.is_some() {
                    record.stock = Some(stock.clone());
                }
            }
            Ok(())
        },
    )?;
    detail_from_manifest(profiles, &result)
}

#[allow(clippy::too_many_arguments)]
pub fn apply_crosshairs(
    tf2_root: &Path,
    profile_id: &str,
    shape: &str,
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    color: Option<[u8; 3]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
) -> Result<ProfileDetail, ProfileError> {
    apply_crosshairs_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        shape,
        assignments,
        custom_rgba,
        color,
        library,
        design,
        live_process_names(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_crosshairs_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    shape: &str,
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    color: Option<[u8; 3]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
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
    let scripts = load_weapon_scripts(tf2_root)?;
    apply_crosshairs_with_scripts(
        profiles_dir,
        tf2_root,
        profile_id,
        shape,
        assignments,
        custom_rgba,
        color,
        library,
        design,
        &scripts,
        running,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_crosshairs_with_scripts<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    shape: &str,
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    color: Option<[u8; 3]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
    scripts: &BTreeMap<String, String>,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    apply_crosshairs_configured_with_scripts(
        profiles_dir,
        tf2_root,
        profile_id,
        shape,
        assignments,
        custom_rgba,
        color,
        library,
        design,
        None,
        scripts,
        running_names,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_crosshairs_configured_with_scripts<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    shape: &str,
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    color: Option<[u8; 3]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
    settings: Option<&CrosshairBuildSettings>,
    scripts: &BTreeMap<String, String>,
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
    if let Some(settings) = settings {
        validate_build_settings(settings)?;
        if scripts.is_empty() {
            return Err(ProfileError::Io(
                "No weapon scripts are available. Verify TF2's files before building.".into(),
            ));
        }
    }
    validate_crosshair_request(assignments, custom_rgba, library, design)?;
    for name in library.keys() {
        if !valid_crosshair_name(name) {
            return Err(ProfileError::Io(format!(
                "Crosshair name {name} must be 1-64 lowercase letters, digits, - or _."
            )));
        }
        if SHAPES.contains(&name.as_str())
            || is_valve_crosshair_choice(name)
            || name.starts_with(TF_SPRITE_PREFIX)
        {
            return Err(ProfileError::Io(format!(
                "Crosshair name {name} is reserved for a built-in shape."
            )));
        }
    }

    // Every name the pack must contain: the base shape plus every override.
    let mut referenced: Vec<&str> = vec![shape];
    for assigned in assignments.values() {
        if !referenced.contains(&assigned.as_str()) {
            referenced.push(assigned);
        }
    }
    for name in &referenced {
        if !valid_crosshair_name(name) {
            return Err(ProfileError::Io(format!("Unknown crosshair shape {name}.")));
        }
    }

    // Imported pixels / library bytes are not stored on the manifest; when the
    // caller has none (a re-apply after reload), recover them from the pack's
    // own VTFs before those files are removed below.
    let custom_needed = referenced.contains(&"custom");
    let stored_custom = if custom_needed && custom_rgba.is_none() {
        load_stored_custom_rgba(profiles_dir, profile_id)
    } else {
        None
    };
    let custom_source: Option<&[u8]> = custom_rgba.or(stored_custom.as_deref());

    let mut community_names: BTreeSet<String> = library.keys().cloned().collect();
    let mut community_bytes = library.values().try_fold(0usize, |total, asset| {
        total
            .checked_add(asset.bytes.len())
            .ok_or_else(|| ProfileError::Io("The crosshair library byte count overflowed.".into()))
    })?;
    let mut needed: BTreeMap<String, ResolvedAsset> = BTreeMap::new();
    // TF2's own sprites stay Valve's materials; only their real dimensions are
    // needed so the weapon script maps the whole texture.
    let mut valve_dimensions: BTreeMap<String, (u32, u32)> = BTreeMap::new();
    for name in &referenced {
        if let Some(stem) = valve_crosshair_stem(name) {
            if !valve_dimensions.contains_key(stem) {
                valve_dimensions.insert(stem.to_owned(), valve_sprite_dimensions(tf2_root, stem)?);
            }
            continue;
        }
        if *name == TF_DEFAULT_CROSSHAIR || needed.contains_key(*name) {
            continue;
        }
        let resolved = if SHAPES.contains(name) {
            ResolvedAsset::Rgba(shape_pixels(name, custom_source)?)
        } else if let Some(asset) = library.get(*name) {
            resolve_library_asset(name, asset)?
        } else if let Some(bytes) = load_stored_pack_vtf(profiles_dir, profile_id, name) {
            account_recovered_library_asset(
                name,
                bytes.len(),
                &mut community_names,
                &mut community_bytes,
            )?;
            ResolvedAsset::VtfVerbatim(bytes)
        } else {
            return Err(ProfileError::Io(format!(
                "Crosshair {name} is not in the library. Add it again before applying."
            )));
        };
        needed.insert((*name).to_string(), resolved);
    }
    // Library entries that exist but are not referenced still ride along so
    // they survive on the pack for later use.
    for (name, asset) in library {
        if !needed.contains_key(name) {
            needed.insert(name.clone(), resolve_library_asset(name, asset)?);
        }
    }
    // The caller only sends bytes for entries it still holds: anything recovered
    // from the installed pack after a reload arrives with no bytes and is not
    // sent at all. Those entries are neither referenced nor in `library`, so
    // without this their VTFs were removed below and never rewritten — save five
    // community crosshairs, restart, assign one, Apply, and the other four were
    // gone. Recover them from the pack before it is torn down.
    let existing_manifest = load_manifest(profiles_dir, profile_id)?;
    if let Some(record) = &existing_manifest.crosshair {
        if record.library.len() > MAX_LIBRARY_ENTRIES {
            return Err(ProfileError::Io(format!(
                "The stored crosshair library has more than {MAX_LIBRARY_ENTRIES} entries."
            )));
        }
        for name in record.library.keys() {
            let migrated_name = match name.as_str() {
                "circle" if legacy_community_stem(record, "venom_circle").is_some() => {
                    "venom_circle"
                }
                "dot" if legacy_community_stem(record, "venom_dot").is_some() => "venom_dot",
                _ => name.as_str(),
            };
            if settings
                .and_then(|s| s.library_names.as_ref())
                .is_some_and(|names| !names.iter().any(|requested| requested == migrated_name))
            {
                continue;
            }
            if needed.contains_key(migrated_name) || SHAPES.contains(&migrated_name) {
                continue;
            }
            if let Some(bytes) = load_stored_pack_vtf(profiles_dir, profile_id, migrated_name) {
                account_recovered_library_asset(
                    migrated_name,
                    bytes.len(),
                    &mut community_names,
                    &mut community_bytes,
                )?;
                needed.insert(migrated_name.to_owned(), ResolvedAsset::VtfVerbatim(bytes));
            }
        }
    }

    // Retain a previously imported PNG even when another base shape is selected.
    if !needed.contains_key("custom") {
        if let Some(bytes) = load_stored_pack_vtf(profiles_dir, profile_id, "custom") {
            needed.insert("custom".into(), ResolvedAsset::VtfVerbatim(bytes));
        }
    }
    // Prepare the complete replacement before touching the installed pack. A
    // malformed Valve script must not turn a failed Apply into removal of the
    // last working crosshair pack.
    let mut prepared_files: Vec<(String, Vec<u8>)> = Vec::new();
    // Community VTFs keep their own dimensions; the weapon script must match.
    let mut dimensions: BTreeMap<String, (u32, u32)> = BTreeMap::new();
    for (name, asset) in &needed {
        let vtf: Vec<u8> = match asset {
            ResolvedAsset::Rgba(rgba) => {
                dimensions.insert(name.clone(), (CROSSHAIR_SIZE, CROSSHAIR_SIZE));
                encode_vtf_bgra8888(&rgba_to_bgra(rgba), CROSSHAIR_SIZE, CROSSHAIR_SIZE)?
            }
            ResolvedAsset::VtfVerbatim(bytes) => {
                dimensions.insert(name.clone(), vtf_header_dimensions(bytes));
                bytes.clone()
            }
        };
        let vmt = encode_vmt(name);
        prepared_files.push((
            format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{THUMB_DIR}/{name}.vtf"),
            vtf,
        ));
        prepared_files.push((
            format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{THUMB_DIR}/{name}.vmt"),
            vmt.into_bytes(),
        ));
    }

    let mut patched_stems = BTreeSet::new();
    // Every script the source offered, patched or deliberately left as Valve's.
    let mut resolved_stems = BTreeSet::new();
    let mut failed_scripts: Vec<String> = Vec::new();
    for (script, body) in scripts {
        let base = script.rsplit('/').next().unwrap_or(script);
        let stem = base
            .strip_suffix(".txt")
            .or_else(|| base.strip_suffix(".ctx"))
            .unwrap_or(base);
        if !resolved_stems.insert(stem.to_string()) {
            return Err(ProfileError::Io(format!(
                "The local TF2 VPK has more than one source script for {stem}. Crosshairs were not applied."
            )));
        }
        let used = assignments
            .get(stem)
            .cloned()
            .unwrap_or_else(|| shape.to_string());
        // The weapon keeps TF2's own script and crosshair; the pack omits it.
        if used == TF_DEFAULT_CROSSHAIR {
            continue;
        }
        let (material, (width, height)) = match valve_crosshair_stem(&used) {
            Some(stem) => (
                format!("vgui/crosshairs/{stem}"),
                valve_dimensions
                    .get(stem)
                    .copied()
                    .unwrap_or((CROSSHAIR_SIZE, CROSSHAIR_SIZE)),
            ),
            None => (
                pack_material(&used),
                dimensions
                    .get(&used)
                    .copied()
                    .unwrap_or((CROSSHAIR_SIZE, CROSSHAIR_SIZE)),
            ),
        };
        let patched = match patch_crosshair_script_material(body, &material, width, height) {
            Ok(patched) => patched,
            Err(err) => {
                failed_scripts.push(format!("{script}: {err}"));
                continue;
            }
        };
        patched_stems.insert(stem.to_string());
        prepared_files.push((
            format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/scripts/{stem}.txt"),
            patched.into_bytes(),
        ));
    }
    if !failed_scripts.is_empty() {
        return Err(ProfileError::Io(format!(
            "Could not build every weapon script ({} failed). First: {}. Crosshairs were not applied.",
            failed_scripts.len(), failed_scripts[0]
        )));
    }
    let unbuilt: Vec<_> = assignments
        .keys()
        .filter(|stem| !resolved_stems.contains(*stem))
        .cloned()
        .collect();
    if !unbuilt.is_empty() {
        return Err(ProfileError::Io(format!(
            "Requested weapon overrides have no built script: {}. Crosshairs were not applied.",
            unbuilt.join(", ")
        )));
    }
    let script_paths: Vec<String> = patched_stems
        .iter()
        .map(|stem| format!("scripts/{stem}.txt"))
        .collect();
    let script_refs: Vec<&str> = script_paths.iter().map(String::as_str).collect();
    let existing = crate::content_index::scan_custom_paths(
        tf2_root,
        &script_refs,
        Some(EXECS_CROSSHAIRS_PACK),
    );
    if let Some(reason) = existing.incomplete.first() {
        return Err(ProfileError::Io(format!(
            "Could not check other custom packs for weapon script conflicts: {reason} Crosshairs were not applied."
        )));
    }
    if let Some((path, sources)) = existing.hits.iter().next() {
        let source = &sources[0];
        return Err(ProfileError::Io(format!(
            "Weapon script {path} is also supplied by {}/{}. Remove or review that pack before building crosshairs. Crosshairs were not applied.",
            source.pack, source.member
        )));
    }

    let (gameplay_path, mut gameplay_bytes) =
        prepare_empty_stock_crosshair(profiles_dir, profile_id, color)?;
    if let Some(settings) = settings {
        let current = crate::apply::current_managed_bytes(
            profiles_dir,
            tf2_root,
            &existing_manifest,
            &gameplay_path,
        )?;
        let mut submitted = format!(
            "cl_crosshair_file \"\"\ncl_crosshair_scale {}\n",
            settings.scale
        );
        for (index, name) in [
            "cl_crosshair_red",
            "cl_crosshair_green",
            "cl_crosshair_blue",
        ]
        .into_iter()
        .enumerate()
        {
            let channel = color
                .map(|rgb| rgb[index])
                .or_else(|| {
                    crate::managed_cfg::scalar(&current, name).and_then(|v| v.parse::<u8>().ok())
                })
                .unwrap_or(200);
            submitted.push_str(&format!("{name} {channel}\n"));
        }
        gameplay_bytes = crate::managed_cfg::merge_scope(
            &current,
            submitted.as_bytes(),
            crate::managed_cfg::ManagedCfgScope::Crosshair,
        )?;
    }
    let auto_path = if gameplay_path == GAMEPLAY_COMFIG_PATH {
        "tf/cfg/overrides/autoexec.cfg"
    } else {
        "tf/cfg/autoexec.cfg"
    };
    let auto_bytes =
        crate::apply::current_managed_bytes(profiles_dir, tf2_root, &existing_manifest, auto_path)?;
    let auto_bytes = crate::managed_cfg::ensure_exec(
        &auto_bytes,
        if gameplay_path == GAMEPLAY_COMFIG_PATH {
            "overrides/"
        } else {
            ""
        },
        "execs_gameplay",
    );
    refuse_untracked_live_pack_files(profiles_dir, tf2_root, profile_id, &existing_manifest)?;

    let library_record: BTreeMap<String, String> = needed
        .iter()
        .filter(|(name, _)| !SHAPES.contains(&name.as_str()))
        .map(|(name, asset)| {
            let format = match asset {
                ResolvedAsset::Rgba(_) => "rgba",
                ResolvedAsset::VtfVerbatim(_) => "vtf",
            };
            (name.clone(), format.to_string())
        })
        .collect();
    let previous = pack_paths(profiles_dir, profile_id)?;
    let mut puts: Vec<(String, FileSource<'_>)> = prepared_files
        .iter()
        .map(|(path, bytes)| (path.clone(), FileSource::Bytes(bytes)))
        .collect();
    puts.push((gameplay_path, FileSource::Bytes(gameplay_bytes.as_slice())));
    puts.push((auto_path.to_string(), FileSource::Bytes(&auto_bytes)));
    let record = CrosshairRecord {
        id: EXECS_CROSSHAIRS_PACK.into(),
        inactive: false,
        source_changed: false,
        source_scripts_sha256: Some(weapon_scripts_fingerprint(scripts)),
        scale: settings.map(|s| s.scale).or_else(|| {
            existing_manifest
                .crosshair
                .as_ref()
                .and_then(|record| record.scale)
        }),
        stock: settings.map(|s| s.stock.clone()).or_else(|| {
            existing_manifest
                .crosshair
                .as_ref()
                .and_then(|record| record.stock.clone())
        }),
        shape: shape.to_string(),
        assignments: assignments.clone(),
        color,
        library: library_record,
        design: design.map(|value| value.to_string()),
    };
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &previous,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        move |manifest| {
            manifest.crosshair = Some(record);
            Ok(())
        },
    )?;
    detail_from_manifest(profiles_dir, &manifest)
}

fn validate_crosshair_request(
    assignments: &BTreeMap<String, String>,
    custom_rgba: Option<&[u8]>,
    library: &BTreeMap<String, CrosshairAsset>,
    design: Option<&str>,
) -> Result<(), ProfileError> {
    if assignments.len() > MAX_ASSIGNMENTS {
        return Err(ProfileError::Io(format!(
            "A crosshair pack may assign at most {MAX_ASSIGNMENTS} weapons."
        )));
    }
    for weapon in assignments.keys() {
        if weapon.is_empty()
            || weapon.len() > MAX_ASSIGNMENT_KEY_BYTES
            || weapon.chars().any(char::is_control)
        {
            return Err(ProfileError::Io(
                "A crosshair weapon name is empty, too long, or contains a control character."
                    .into(),
            ));
        }
    }
    if library.len() > MAX_LIBRARY_ENTRIES {
        return Err(ProfileError::Io(format!(
            "A crosshair library may contain at most {MAX_LIBRARY_ENTRIES} entries."
        )));
    }
    if custom_rgba
        .is_some_and(|pixels| pixels.len() != (CROSSHAIR_SIZE * CROSSHAIR_SIZE * 4) as usize)
    {
        return Err(ProfileError::Io(
            "Custom crosshair pixels must be a 64×64 RGBA buffer.".into(),
        ));
    }
    let mut total = 0usize;
    for asset in library.values() {
        total = total.checked_add(asset.bytes.len()).ok_or_else(|| {
            ProfileError::Io("The crosshair library byte count overflowed.".into())
        })?;
        if total > MAX_LIBRARY_BYTES {
            return Err(ProfileError::Io(format!(
                "A crosshair library may contain at most {} MiB of assets.",
                MAX_LIBRARY_BYTES / (1024 * 1024)
            )));
        }
    }
    if design.is_some_and(|value| value.len() > MAX_DESIGN_BYTES) {
        return Err(ProfileError::Io(format!(
            "A crosshair design may be at most {} KiB.",
            MAX_DESIGN_BYTES / 1024
        )));
    }
    Ok(())
}

fn account_recovered_library_asset(
    name: &str,
    bytes: usize,
    names: &mut BTreeSet<String>,
    total: &mut usize,
) -> Result<(), ProfileError> {
    if !names.insert(name.to_string()) {
        return Ok(());
    }
    if names.len() > MAX_LIBRARY_ENTRIES {
        return Err(ProfileError::Io(format!(
            "A crosshair library may contain at most {MAX_LIBRARY_ENTRIES} entries."
        )));
    }
    *total = total
        .checked_add(bytes)
        .ok_or_else(|| ProfileError::Io("The crosshair library byte count overflowed.".into()))?;
    if *total > MAX_LIBRARY_BYTES {
        return Err(ProfileError::Io(format!(
            "A crosshair library may contain at most {} MiB of assets.",
            MAX_LIBRARY_BYTES / (1024 * 1024)
        )));
    }
    Ok(())
}

/// The app-owned directory must not turn untracked leftovers into active game
/// content on a successful apply. Tracked files may be replaced by the
/// transaction; unknown regular files and every link/junction are refused.
fn refuse_untracked_live_pack_files(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    manifest: &ProfileManifest,
) -> Result<(), ProfileError> {
    let library = load_library_from(profiles_dir, Some(tf2_root))?;
    if library.active_profile_id.as_deref() != Some(profile_id) {
        return Ok(());
    }
    let dir = tf2_root
        .join("tf")
        .join("custom")
        .join(EXECS_CROSSHAIRS_PACK);
    let meta = match std::fs::symlink_metadata(&dir) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) => meta,
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    };
    if metadata_is_link(&meta) || !meta.is_dir() {
        return Err(ProfileError::Io(
            "Refusing to traverse a linked or invalid live crosshair pack.".into(),
        ));
    }
    let prefix = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/");
    let tracked: BTreeSet<String> = manifest
        .files
        .iter()
        .filter(|file| file.path.starts_with(&prefix))
        .map(|file| file.path.to_ascii_lowercase())
        .collect();
    let mut pending = vec![dir];
    let mut entries = 0usize;
    while let Some(current) = pending.pop() {
        validate_dir_within(tf2_root, &current).map_err(|err| ProfileError::Io(err.to_string()))?;
        for entry in std::fs::read_dir(&current).map_err(|err| ProfileError::Io(err.to_string()))? {
            let path = entry
                .map_err(|err| ProfileError::Io(err.to_string()))?
                .path();
            let meta = std::fs::symlink_metadata(&path)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            entries = entries.saturating_add(1);
            if entries > MAX_LIVE_PACK_ENTRIES {
                return Err(ProfileError::Io(format!(
                    "The live crosshair pack contains more than {MAX_LIVE_PACK_ENTRIES} entries."
                )));
            }
            if metadata_is_link(&meta) {
                return Err(ProfileError::Io(
                    "Refusing to traverse a link or junction in the live crosshair pack.".into(),
                ));
            }
            if meta.is_dir() {
                pending.push(path);
                continue;
            }
            if !meta.is_file() {
                return Err(ProfileError::Io(
                    "The live crosshair pack contains an invalid entry.".into(),
                ));
            }
            let rel = path
                .strip_prefix(tf2_root)
                .map_err(|_| ProfileError::InvalidPath)?
                .to_string_lossy()
                .replace('\\', "/")
                .to_ascii_lowercase();
            if rel == format!("{prefix}sound/sound.cache") && !tracked.contains(&rel) {
                crate::switch::remove_pack_sound_cache(tf2_root, &path)?;
                continue;
            }
            if !tracked.contains(&rel) && !rel.ends_with(crate::hash::PART_SUFFIX) {
                return Err(ProfileError::Io(format!(
                    "The live crosshair pack contains an untracked file: {rel}. Remove or save it before applying."
                )));
            }
        }
    }
    Ok(())
}

fn resolve_library_asset(
    name: &str,
    asset: &CrosshairAsset,
) -> Result<ResolvedAsset, ProfileError> {
    match asset.format {
        CrosshairAssetFormat::Rgba => {
            let expected = (CROSSHAIR_SIZE * CROSSHAIR_SIZE * 4) as usize;
            if asset.bytes.len() != expected {
                return Err(ProfileError::Io(format!(
                    "Crosshair {name} must be a 64×64 RGBA buffer."
                )));
            }
            Ok(ResolvedAsset::Rgba(asset.bytes.clone()))
        }
        CrosshairAssetFormat::Vtf => {
            if asset.bytes.len() > MAX_STORED_CROSSHAIR_BYTES as usize {
                return Err(ProfileError::Io(format!(
                    "Crosshair {name} is larger than {} MiB.",
                    MAX_STORED_CROSSHAIR_BYTES / (1024 * 1024)
                )));
            }
            if asset.bytes.len() < 80 || &asset.bytes[0..4] != b"VTF\0" {
                return Err(ProfileError::Io(format!(
                    "Crosshair {name} is not a valid VTF file."
                )));
            }
            crate::vtf_read::decode_vtf_frame0(&asset.bytes).map_err(|err| {
                ProfileError::Io(format!("Crosshair {name} is not a usable VTF file: {err}"))
            })?;
            Ok(ResolvedAsset::VtfVerbatim(asset.bytes.clone()))
        }
    }
}

/// Width/height straight from the VTF header (bytes 16..20), 64 on nonsense.
fn vtf_header_dimensions(bytes: &[u8]) -> (u32, u32) {
    let width = bytes
        .get(16..18)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .unwrap_or(CROSSHAIR_SIZE as u16);
    let height = bytes
        .get(18..20)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .unwrap_or(CROSSHAIR_SIZE as u16);
    if width == 0 || height == 0 || width > 1024 || height > 1024 {
        (CROSSHAIR_SIZE, CROSSHAIR_SIZE)
    } else {
        (u32::from(width), u32::from(height))
    }
}

/// The largest imported VTF edge. Crosshair sprites are small; the weapon
/// script maps the whole texture, so the header must describe it exactly.
const MAX_IMPORTED_VTF_DIMENSION: u32 = 512;

/// Decode a player-picked VTF for its preview, with the same checks a build
/// applies to a library VTF.
pub fn preview_library_vtf(bytes: &[u8]) -> Result<StockCrosshairSprite, ProfileError> {
    if bytes.len() > MAX_STORED_CROSSHAIR_BYTES as usize {
        return Err(ProfileError::Io(format!(
            "That VTF is larger than {} MiB.",
            MAX_STORED_CROSSHAIR_BYTES / (1024 * 1024)
        )));
    }
    if bytes.len() < 80 || &bytes[0..4] != b"VTF\0" {
        return Err(ProfileError::Io("That is not a VTF file.".into()));
    }
    let decoded = crate::vtf_read::decode_vtf_frame0(bytes)
        .map_err(|err| ProfileError::Io(format!("That VTF could not be read: {err}")))?;
    if decoded.width > MAX_IMPORTED_VTF_DIMENSION || decoded.height > MAX_IMPORTED_VTF_DIMENSION {
        return Err(ProfileError::Io(format!(
            "That VTF is {} × {}; crosshairs can be at most {MAX_IMPORTED_VTF_DIMENSION} × {MAX_IMPORTED_VTF_DIMENSION}.",
            decoded.width, decoded.height
        )));
    }
    Ok(StockCrosshairSprite {
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
    })
}

/// Read a previously-applied pack VTF back out of the exclusive store,
/// verbatim — the pack itself is the byte store for library entries.
pub fn stored_pack_crosshair(profiles_dir: &Path, profile_id: &str, name: &str) -> Option<Vec<u8>> {
    load_stored_pack_vtf(profiles_dir, profile_id, name)
}

fn load_stored_pack_vtf(profiles_dir: &Path, profile_id: &str, name: &str) -> Option<Vec<u8>> {
    if !valid_crosshair_name(name) {
        return None;
    }
    let manifest = load_manifest(profiles_dir, profile_id).ok()?;
    let prefix = if manifest
        .crosshair
        .as_ref()
        .is_some_and(|record| record.inactive)
    {
        "inactive/"
    } else {
        ""
    };
    let legacy_name = manifest
        .crosshair
        .as_ref()
        .and_then(|record| legacy_community_stem(record, name));
    for stored_name in std::iter::once(name).chain(legacy_name) {
        let rel =
            format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{prefix}{THUMB_DIR}/{stored_name}.vtf");
        let path = exclusive_file_path(profiles_dir, profile_id, &rel);
        let Some(bytes) =
            read_regular_file_bounded_within(profiles_dir, &path, MAX_STORED_CROSSHAIR_BYTES)
                .ok()
                .flatten()
        else {
            continue;
        };
        if bytes.len() < 80 || &bytes[0..4] != b"VTF\0" {
            return None;
        }
        crate::vtf_read::decode_vtf_frame0(&bytes).ok()?;
        return Some(bytes);
    }
    None
}

pub fn remove_crosshairs(tf2_root: &Path, profile_id: &str) -> Result<ProfileDetail, ProfileError> {
    remove_crosshairs_to(&profiles_dir(), tf2_root, profile_id, live_process_names())
}

pub fn remove_crosshairs_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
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
    let current = load_manifest(profiles_dir, profile_id)?;
    refuse_untracked_live_pack_files(profiles_dir, tf2_root, profile_id, &current)?;
    let previous = pack_paths(profiles_dir, profile_id)?;
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &[],
        &previous,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        |manifest| {
            manifest.crosshair = None;
            Ok(())
        },
    )?;
    detail_from_manifest(profiles_dir, &manifest)
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockCrosshairSprite {
    pub width: u32,
    pub height: u32,
    /// Frame 0 as unpremultiplied RGBA.
    pub rgba: Vec<u8>,
}

/// Each weapon's own crosshair is a part of this picture.
const WEAPON_CROSSHAIRS: &str = "sprites/crosshairs";

/// Decode Valve's stock crosshair sprites (crosshair1..7 + default, and the
/// weapons' own as `sprites/crosshairs`) from the user's own
/// tf2_textures_dir.vpk for pixel-perfect previews. Read-only.
pub fn extract_stock_crosshair_sprites(
    tf2_root: &Path,
) -> Result<BTreeMap<String, StockCrosshairSprite>, ProfileError> {
    let vpk = tf2_root.join("tf").join("tf2_textures_dir.vpk");
    if !vpk.is_file() {
        return Err(ProfileError::Io(
            "Could not find tf/tf2_textures_dir.vpk. Confirm the TF2 install.".into(),
        ));
    }
    let keep = |rel: &str| {
        let lower = rel.to_ascii_lowercase();
        (lower.starts_with("materials/vgui/crosshairs/") && lower.ends_with(".vtf"))
            || lower == format!("materials/{WEAPON_CROSSHAIRS}.vtf")
    };
    let archive =
        read_vpk_dir_file_filtered(&vpk, &keep).map_err(|err| ProfileError::Io(err.message()))?;
    let mut out = BTreeMap::new();
    for (path, bytes) in &archive.files {
        let path = path.to_ascii_lowercase();
        let stem = path.trim_end_matches(".vtf");
        let stem = if stem.ends_with(WEAPON_CROSSHAIRS) {
            WEAPON_CROSSHAIRS
        } else {
            stem.rsplit('/').next().unwrap_or(stem)
        };
        if let Ok(decoded) = crate::vtf_read::decode_vtf_frame0(bytes) {
            out.insert(
                stem.to_string(),
                StockCrosshairSprite {
                    width: decoded.width,
                    height: decoded.height,
                    rgba: decoded.rgba,
                },
            );
        }
    }
    if out.is_empty() {
        return Err(ProfileError::Io(
            "No crosshair sprites were found in the local TF2 VPK.".into(),
        ));
    }
    Ok(out)
}

pub fn load_weapon_scripts(tf2_root: &Path) -> Result<BTreeMap<String, String>, ProfileError> {
    let vpk = tf2_root.join("tf").join("tf2_misc_dir.vpk");
    if !vpk.is_file() {
        return Err(ProfileError::Io(
            "Could not find tf/tf2_misc_dir.vpk. Confirm the TF2 install.".into(),
        ));
    }
    // Only weapon scripts are needed — never materialize the whole archive set.
    let keep = |rel: &str| {
        let lower = rel.to_ascii_lowercase();
        lower.starts_with("scripts/tf_weapon_")
            && (lower.ends_with(".ctx") || lower.ends_with(".txt"))
    };
    let archive =
        read_vpk_dir_file_filtered(&vpk, &keep).map_err(|err| ProfileError::Io(err.message()))?;
    decode_weapon_scripts(&archive.files)
}

pub fn decode_weapon_scripts(
    files: &BTreeMap<String, Vec<u8>>,
) -> Result<BTreeMap<String, String>, ProfileError> {
    let mut out = BTreeMap::new();
    // An incomplete source cannot support an honest claim of full weapon
    // coverage. Report the first unreadable member before applying anything.
    let mut failures: Vec<String> = Vec::new();
    for (path, bytes) in files {
        let lower = path.replace('\\', "/").to_ascii_lowercase();
        if !lower.starts_with("scripts/tf_weapon_") {
            continue;
        }
        if !(lower.ends_with(".ctx") || lower.ends_with(".txt")) {
            continue;
        }
        match decode_weapon_bytes(bytes) {
            Ok(text) => {
                out.insert(path.clone(), text);
            }
            Err(err) => failures.push(format!("Could not read {path}: {err}")),
        }
    }
    if !failures.is_empty() {
        return Err(ProfileError::Io(format!(
            "Could not read all local TF2 weapon scripts ({} failed). First: {}. Crosshairs were not applied.",
            failures.len(), failures[0]
        )));
    }
    if out.is_empty() {
        return Err(ProfileError::Io(
            "No tf_weapon scripts were found in the local TF2 VPK.".into(),
        ));
    }
    Ok(out)
}

pub fn decode_weapon_bytes(bytes: &[u8]) -> Result<String, String> {
    if let Ok(text) = std::str::from_utf8(bytes) {
        if looks_like_weapon_script(text) {
            return Ok(text.to_string());
        }
    }
    let decrypted = decrypt_weapon_ctx(bytes);
    let trimmed: Vec<u8> = decrypted.into_iter().take_while(|b| *b != 0).collect();
    let text = String::from_utf8(trimmed)
        .map_err(|_| "weapon script is not UTF-8 after decrypt".to_string())?;
    if !looks_like_weapon_script(&text) {
        return Err("decrypted weapon script did not parse as KeyValues".into());
    }
    Ok(text)
}

fn looks_like_weapon_script(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("weapondata") || lower.contains("crosshair") || lower.contains("texturedata")
}

pub fn patch_crosshair_script(
    text: &str,
    shape: &str,
    width: u32,
    height: u32,
) -> Result<String, String> {
    patch_crosshair_script_material(text, &pack_material(shape), width, height)
}

fn pack_material(name: &str) -> String {
    format!("vgui/replay/thumbnails/{name}")
}

/// Point every crosshair block of a weapon script at `material`, mapping the
/// whole `width` × `height` texture. The engine draws the crosshair at those
/// dimensions × `cl_crosshair_scale` / 32 screen pixels.
pub fn patch_crosshair_script_material(
    text: &str,
    material: &str,
    width: u32,
    height: u32,
) -> Result<String, String> {
    let mut map = parse_vdf(text)?;
    let patched = patch_crosshair_blocks(&mut map, material, width, height);
    if patched == 0 {
        ensure_crosshair_block(&mut map, material, width, height);
    }
    Ok(serialize_vdf(&map))
}

/// Width and height of Valve's `vgui/crosshairs/<stem>` sprite from the
/// player's own tf2_textures_dir.vpk. Only the VTF header is used.
fn valve_sprite_dimensions(tf2_root: &Path, stem: &str) -> Result<(u32, u32), ProfileError> {
    let vpk = tf2_root.join("tf").join("tf2_textures_dir.vpk");
    let wanted = format!("materials/vgui/crosshairs/{stem}.vtf");
    let keep = |rel: &str| rel.eq_ignore_ascii_case(&wanted);
    let archive = read_vpk_dir_file_filtered(&vpk, &keep).map_err(|err| {
        ProfileError::Io(format!(
            "Could not read TF2's {stem} crosshair from tf2_textures_dir.vpk: {}",
            err.message()
        ))
    })?;
    let bytes = archive
        .files
        .iter()
        .find(|(path, _)| path.eq_ignore_ascii_case(&wanted))
        .map(|(_, bytes)| bytes)
        .ok_or_else(|| {
            ProfileError::Io(format!(
                "TF2's {stem} crosshair is missing from tf2_textures_dir.vpk. Verify TF2's files."
            ))
        })?;
    if bytes.len() < 80 || &bytes[0..4] != b"VTF\0" {
        return Err(ProfileError::Io(format!(
            "TF2's {stem} crosshair is not a valid VTF file. Verify TF2's files."
        )));
    }
    Ok(vtf_header_dimensions(bytes))
}

fn patch_crosshair_blocks(map: &mut VdfMap, material: &str, width: u32, height: u32) -> usize {
    let mut count = 0;
    patch_rec(map, material, width, height, &mut count);
    count
}

fn patch_rec(map: &mut VdfMap, material: &str, width: u32, height: u32, count: &mut usize) {
    for (key, value) in &mut map.entries {
        if let VdfValue::Obj(child) = value {
            if key.eq_ignore_ascii_case("crosshair") {
                set_crosshair_fields(child, material, width, height);
                *count += 1;
            }
            patch_rec(child, material, width, height, count);
        }
    }
}

fn set_crosshair_fields(map: &mut VdfMap, material: &str, width: u32, height: u32) {
    map.set_path(&["file"], material);
    map.set_path(&["x"], "0");
    map.set_path(&["y"], "0");
    map.set_path(&["width"], width.to_string());
    map.set_path(&["height"], height.to_string());
}

fn ensure_crosshair_block(map: &mut VdfMap, material: &str, width: u32, height: u32) {
    if let Some(VdfValue::Obj(weapon)) = map
        .entries
        .iter_mut()
        .rev()
        .find(|(k, _)| k.eq_ignore_ascii_case("WeaponData"))
        .map(|(_, v)| v)
    {
        if let Some(VdfValue::Obj(texture)) = weapon
            .entries
            .iter_mut()
            .rev()
            .find(|(k, _)| k.eq_ignore_ascii_case("TextureData"))
            .map(|(_, v)| v)
        {
            let mut block = VdfMap::default();
            set_crosshair_fields(&mut block, material, width, height);
            texture
                .entries
                .push(("crosshair".into(), VdfValue::Obj(block)));
            return;
        }
        let mut texture = VdfMap::default();
        let mut block = VdfMap::default();
        set_crosshair_fields(&mut block, material, width, height);
        texture
            .entries
            .push(("crosshair".into(), VdfValue::Obj(block)));
        weapon
            .entries
            .push(("TextureData".into(), VdfValue::Obj(texture)));
        return;
    }
    let mut block = VdfMap::default();
    set_crosshair_fields(&mut block, material, width, height);
    map.entries.push(("crosshair".into(), VdfValue::Obj(block)));
}

/// Byte count of a `width x height` RGBA/BGRA buffer, or `None` if it does not
/// fit. `(width * height * 4) as usize` overflowed `u32` for large dimensions.
pub fn rgba_buffer_len(width: u32, height: u32) -> Option<usize> {
    u64::from(width)
        .checked_mul(u64::from(height))?
        .checked_mul(4)
        .and_then(|total| usize::try_from(total).ok())
}

pub fn encode_vtf_bgra8888(bgra: &[u8], width: u32, height: u32) -> Result<Vec<u8>, ProfileError> {
    if width == 0 || height == 0 || width > 1024 || height > 1024 {
        return Err(ProfileError::Io(
            "Crosshair VTF dimensions must be between 1 and 1024 pixels.".into(),
        ));
    }
    let expected = rgba_buffer_len(width, height)
        .ok_or_else(|| ProfileError::Io("Those crosshair dimensions are too large.".into()))?;
    if bgra.len() != expected {
        return Err(ProfileError::Io(
            "VTF pixel buffer is the wrong size.".into(),
        ));
    }
    // Field offsets follow the VTF 7.2 header as observed in Valve's own and
    // known-good community files: bumpScale@48, format@52, mips@56,
    // lowResFormat@57, lowResDims@61/62, depth@63.
    let mut out = vec![0u8; 80 + bgra.len()];
    out[0..4].copy_from_slice(b"VTF\0");
    out[4..8].copy_from_slice(&7u32.to_le_bytes());
    out[8..12].copy_from_slice(&2u32.to_le_bytes());
    out[12..16].copy_from_slice(&80u32.to_le_bytes());
    out[16..18].copy_from_slice(&(width as u16).to_le_bytes());
    out[18..20].copy_from_slice(&(height as u16).to_le_bytes());
    out[20..24].copy_from_slice(&VTF_FLAGS.to_le_bytes());
    out[24..26].copy_from_slice(&1u16.to_le_bytes());
    out[26..28].copy_from_slice(&0u16.to_le_bytes());
    out[48..52].copy_from_slice(&1f32.to_le_bytes());
    out[52..56].copy_from_slice(&IMAGE_FORMAT_BGRA8888.to_le_bytes());
    out[56] = 1;
    out[57..61].copy_from_slice(&0xffff_ffffu32.to_le_bytes());
    // lowResWidth/Height stay 0 (no thumbnail); depth = 1.
    out[63..65].copy_from_slice(&1u16.to_le_bytes());
    out[80..].copy_from_slice(bgra);
    Ok(out)
}

pub fn encode_vmt(name: &str) -> String {
    format!(
        "\"UnlitGeneric\"\n{{\n\t\"$basetexture\"\t\"vgui/replay/thumbnails/{name}\"\n\t\"$translucent\"\t\"1\"\n\t\"$vertexcolor\"\t\"1\"\n\t\"$no_fullbright\"\t\"1\"\n\t\"$ignorez\"\t\"1\"\n}}\n"
    )
}

/// Read the previously-applied imported pixels back out of the pack's VTF.
fn load_stored_custom_rgba(profiles_dir: &Path, profile_id: &str) -> Option<Vec<u8>> {
    let bytes = load_stored_pack_vtf(profiles_dir, profile_id, "custom")?;
    decode_vtf_bgra8888(&bytes, CROSSHAIR_SIZE, CROSSHAIR_SIZE)
}

/// Inverse of `encode_vtf_bgra8888` for the fixed-size VTFs this module writes.
pub fn decode_vtf_bgra8888(bytes: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let expected = 80usize.checked_add(rgba_buffer_len(width, height)?)?;
    if bytes.len() < expected || &bytes[0..4] != b"VTF\0" {
        return None;
    }
    let mut rgba = bytes[80..expected].to_vec();
    for chunk in rgba.as_chunks_mut::<4>().0 {
        chunk.swap(0, 2);
    }
    Some(rgba)
}

fn shape_pixels(shape: &str, custom_rgba: Option<&[u8]>) -> Result<Vec<u8>, ProfileError> {
    if shape == "custom" {
        let pixels = custom_rgba.ok_or_else(|| {
            ProfileError::Io("Import a PNG before applying a custom crosshair.".into())
        })?;
        let expected = (CROSSHAIR_SIZE * CROSSHAIR_SIZE * 4) as usize;
        if pixels.len() != expected {
            return Err(ProfileError::Io(
                "Custom crosshair must be a 64×64 RGBA buffer.".into(),
            ));
        }
        return Ok(pixels.to_vec());
    }
    // Textures stay white; the tint rides on cl_crosshair_red/green/blue so it
    // reaches community VTFs too (see force_empty_crosshair_file).
    Ok(render_shape_rgba(shape))
}

pub fn render_shape_rgba(shape: &str) -> Vec<u8> {
    let size = CROSSHAIR_SIZE as i32;
    let mut pixels = vec![0u8; (size * size * 4) as usize];
    let mut set = |x: i32, y: i32| {
        if x < 0 || y < 0 || x >= size || y >= size {
            return;
        }
        let i = ((y * size + x) * 4) as usize;
        pixels[i] = 255;
        pixels[i + 1] = 255;
        pixels[i + 2] = 255;
        pixels[i + 3] = 255;
    };
    let mid = size / 2;
    match shape {
        "dot" => {
            for y in (mid - 1)..=(mid + 1) {
                for x in (mid - 1)..=(mid + 1) {
                    set(x, y);
                }
            }
        }
        "cross" => {
            for i in 8..(size - 8) {
                set(mid, i);
                set(i, mid);
            }
        }
        "plus-gap" => {
            for i in 8..(mid - 3) {
                set(mid, i);
                set(mid, size - 1 - i);
                set(i, mid);
                set(size - 1 - i, mid);
            }
        }
        "execs-chevron" | "execs-diamond" => {
            for y in 0..size {
                for x in 0..size {
                    let dx = x as f32 - 31.5;
                    let dy = y as f32 - 31.5;
                    let edge = if shape == "execs-diamond" {
                        dx.abs() + dy.abs() - 12.0
                    } else {
                        dx.abs() - dy - 6.0
                    };
                    if edge.abs() <= 1.0 && dx.abs() <= 12.0 && dy.abs() <= 12.0 {
                        set(x, y);
                    }
                }
            }
        }
        "circle" | "execs-ring-cross" => {
            let r = 12.0_f32;
            for y in 0..size {
                for x in 0..size {
                    let dx = x as f32 - mid as f32 + 0.5;
                    let dy = y as f32 - mid as f32 + 0.5;
                    let d = dx.hypot(dy);
                    if (d - r).abs() < 0.85
                        || (shape == "execs-ring-cross"
                            && dx.abs().min(dy.abs()) < 0.85
                            && dx.abs().max(dy.abs()) < r)
                    {
                        set(x, y);
                    }
                }
            }
        }
        "t" => {
            for x in (mid - 10)..=(mid + 10) {
                set(x, mid - 8);
            }
            for y in (mid - 8)..=(mid + 12) {
                set(mid, y);
            }
        }
        _ => {}
    }
    pixels
}

fn rgba_to_bgra(rgba: &[u8]) -> Vec<u8> {
    let mut out = rgba.to_vec();
    for chunk in out.as_chunks_mut::<4>().0 {
        chunk.swap(0, 2);
    }
    out
}

fn prepare_empty_stock_crosshair(
    profiles_dir: &Path,
    profile_id: &str,
    color: Option<[u8; 3]>,
) -> Result<(String, Vec<u8>), ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let layer = cfg_layer_from_manifest(profiles_dir, &manifest)?;
    let path = match layer {
        CfgLayer::Comfig => GAMEPLAY_COMFIG_PATH,
        CfgLayer::Vanilla => GAMEPLAY_VANILLA_PATH,
    };
    let existing = exclusive_file_path(profiles_dir, profile_id, path);
    let text = if existing.is_file() {
        let bytes =
            read_regular_file_bounded_within(profiles_dir, &existing, MAX_GAMEPLAY_CFG_BYTES)
                .map_err(|err| {
                    ProfileError::Io(format!(
                        "Could not read the existing gameplay cfg before applying crosshairs: {}",
                        err.message()
                    ))
                })?
                .ok_or_else(|| {
                    ProfileError::Io(format!(
                        "The existing gameplay cfg is larger than {} MiB.",
                        MAX_GAMEPLAY_CFG_BYTES / (1024 * 1024)
                    ))
                })?;
        String::from_utf8(bytes)
            .map_err(|_| ProfileError::Io("The existing gameplay cfg is not valid UTF-8.".into()))?
    } else {
        String::new()
    };
    Ok((
        path.to_string(),
        force_empty_crosshair_file(&text, color).into_bytes(),
    ))
}

pub fn force_empty_crosshair_file(text: &str, color: Option<[u8; 3]>) -> String {
    // The engine multiplies the weapon-script crosshair sprite by
    // cl_crosshair_red/green/blue (the pack's VMTs enable $vertexcolor for
    // exactly this), so the tint rides on the cvars. That colors every source
    // uniformly — first-party shapes, community VTFs and designed crosshairs
    // alike. With no pack color set we leave the cvars alone so the stock
    // crosshair panel keeps ownership of them.
    let tint = color.map(|[red, green, blue]| {
        [
            format!("cl_crosshair_red {red}"),
            format!("cl_crosshair_green {green}"),
            format!("cl_crosshair_blue {blue}"),
        ]
    });
    let mut forced: Vec<(&str, String)> =
        vec![("cl_crosshair_file", "cl_crosshair_file \"\"".to_string())];
    if let Some([red, green, blue]) = tint {
        forced.push(("cl_crosshair_red", red));
        forced.push(("cl_crosshair_green", green));
        forced.push(("cl_crosshair_blue", blue));
    }
    let mut found = vec![false; forced.len()];
    let mut lines: Vec<String> = text
        .lines()
        .map(|line| {
            let lower = line.trim_start().to_ascii_lowercase();
            for (index, (prefix, replacement)) in forced.iter().enumerate() {
                let matches_cvar = lower.strip_prefix(prefix).is_some_and(|rest| {
                    !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
                });
                if matches_cvar {
                    found[index] = true;
                    return replacement.clone();
                }
            }
            line.to_string()
        })
        .collect();
    for (index, (_, replacement)) in forced.iter().enumerate() {
        if !found[index] {
            lines.push(replacement.clone());
        }
    }
    let mut out = lines.join("\n");
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn pack_paths(profiles_dir: &Path, profile_id: &str) -> Result<Vec<String>, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let prefix = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/");
    Ok(manifest
        .files
        .into_iter()
        .filter(|file| file.path.starts_with(&prefix))
        .map(|file| file.path)
        .collect())
}

pub fn build_script_vpk(scripts: &BTreeMap<String, String>) -> Vec<u8> {
    let mut files = BTreeMap::new();
    for (name, body) in scripts {
        let rel = if name.contains('/') {
            name.clone()
        } else {
            format!("scripts/{name}")
        };
        let rel = if rel.ends_with(".ctx") || rel.ends_with(".txt") {
            rel
        } else {
            format!("{rel}.ctx")
        };
        files.insert(rel, encrypt_weapon_ctx(body.as_bytes()));
    }
    write_vpk_v2(&files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{create_profile_record_to, set_active_profile_to};
    use crate::vpk::read_vpk_dir_bytes;
    use crate::{test_temp_dir, ProfileError};

    fn unlocked() -> Vec<String> {
        Vec::new()
    }

    fn tf2_name() -> &'static str {
        if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        }
    }

    fn setup() -> (std::path::PathBuf, std::path::PathBuf, String) {
        let root = test_temp_dir();
        let tf2 = root.join("tf2");
        std::fs::create_dir_all(tf2.join("tf/cfg")).unwrap();
        std::fs::write(tf2.join("tf/steam.inf"), "appID=440\n").unwrap();
        let profiles = root.join("profiles");
        let library = create_profile_record_to(&profiles, &tf2, "Main", unlocked()).unwrap();
        let id = library.profiles[0].id.clone();
        set_active_profile_to(&profiles, &tf2, &id, unlocked()).unwrap();
        (root, tf2, id)
    }

    fn cleanup(root: &Path) {
        let _ = std::fs::remove_dir_all(root);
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
        std::fs::remove_file(link).unwrap();
    }

    #[cfg(windows)]
    fn unlink_dir(link: &Path) {
        std::fs::remove_dir(link).unwrap();
    }

    fn sample_script() -> String {
        r##"WeaponData
{
	"printname"	"Scattergun"
	"Damage"	"6"
	"clip_size"	"6"
	TextureData
	{
		"crosshair"
		{
			"file"	"sprites/crosshairs"
			"x"	"0"
			"y"	"48"
			"width"	"24"
			"height"	"24"
		}
	}
}
"##
        .into()
    }

    #[test]
    fn custom_mode_roundtrip_preserves_assets_scale_and_stock_selection() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let scripts = BTreeMap::from([("tf_weapon_scattergun".into(), sample_script())]);
        let bytes = encode_vtf_bgra8888(&vec![255; 31 * 47 * 4], 31, 47).unwrap();
        let assets = BTreeMap::from([(
            "odd".into(),
            CrosshairAsset {
                format: CrosshairAssetFormat::Vtf,
                bytes: bytes.clone(),
            },
        )]);
        let settings = CrosshairBuildSettings {
            library_names: None,
            scale: 48,
            stock: crate::profile::CrosshairStockSettings {
                file: "myreticle".into(),
                scale: 24,
            },
        };
        let built = apply_crosshairs_configured_with_scripts(
            &profiles,
            &tf2,
            &id,
            "odd",
            &BTreeMap::new(),
            None,
            Some([17, 123, 241]),
            &assets,
            None,
            Some(&settings),
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert_eq!(built.crosshair.as_ref().unwrap().scale, Some(48));
        assert!(!built.crosshair.as_ref().unwrap().source_changed);
        let material = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{THUMB_DIR}/odd.vtf");
        assert_eq!(std::fs::read(tf2.join(&material)).unwrap(), bytes);
        let script = std::fs::read_to_string(tf2.join(format!(
            "tf/custom/{EXECS_CROSSHAIRS_PACK}/scripts/tf_weapon_scattergun.txt"
        )))
        .unwrap();
        let parsed = parse_vdf(&script).unwrap();
        let block = parsed
            .get("WeaponData")
            .unwrap()
            .as_obj()
            .unwrap()
            .get("TextureData")
            .unwrap()
            .as_obj()
            .unwrap()
            .get("crosshair")
            .unwrap()
            .as_obj()
            .unwrap();
        assert_eq!(block.get("width").and_then(VdfValue::as_str), Some("31"));
        assert_eq!(block.get("height").and_then(VdfValue::as_str), Some("47"));
        let before = load_manifest(&profiles, &id).unwrap();
        assert!(deactivate_crosshairs_to(&profiles, &tf2, &id, [tf2_name()]).is_err());
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        let inactive = deactivate_crosshairs_to(&profiles, &tf2, &id, unlocked()).unwrap();
        assert!(inactive.crosshair.unwrap().inactive);
        assert!(!tf2.join(&material).exists());
        assert_eq!(stored_pack_crosshair(&profiles, &id, "odd").unwrap(), bytes);
        let zip = root.join("inactive.zip");
        crate::zip::export_profile_to(&profiles, &tf2, &id, &zip).unwrap();
        let imported = crate::zip::import_profile_from(&profiles, &tf2, &zip, unlocked()).unwrap();
        let imported_id = &imported
            .profiles
            .iter()
            .find(|profile| profile.id != id)
            .unwrap()
            .id;
        assert!(
            load_manifest(&profiles, imported_id)
                .unwrap()
                .crosshair
                .unwrap()
                .inactive
        );
        let options = crate::absorb::AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(&[]),
        };
        crate::switch::switch_profile_to(
            &profiles,
            &tf2,
            imported_id,
            unlocked(),
            options.clone(),
            |_| {},
        )
        .unwrap();
        assert!(!tf2.join(&material).exists());
        crate::absorb::absorb_owned_to(&profiles, &tf2, unlocked(), options.clone()).unwrap();
        assert_eq!(
            stored_pack_crosshair(&profiles, imported_id, "odd").unwrap(),
            bytes
        );
        crate::switch::switch_profile_to(&profiles, &tf2, &id, unlocked(), options, |_| {})
            .unwrap();
        let inactive_manifest = load_manifest(&profiles, &id).unwrap();
        let broken = BTreeMap::from([("tf_weapon_scattergun".into(), "WeaponData {".into())]);
        assert!(apply_crosshairs_configured_with_scripts(
            &profiles,
            &tf2,
            &id,
            "odd",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            Some(&settings),
            &broken,
            unlocked()
        )
        .is_err());
        assert_eq!(load_manifest(&profiles, &id).unwrap(), inactive_manifest);
        assert!(!tf2.join(&material).exists());
        let cfg = std::fs::read_to_string(tf2.join(GAMEPLAY_VANILLA_PATH)).unwrap();
        assert_eq!(
            crate::managed_cfg::scalar(cfg.as_bytes(), "cl_crosshair_file"),
            Some("myreticle".into())
        );
        assert_eq!(
            crate::managed_cfg::scalar(cfg.as_bytes(), "cl_crosshair_scale"),
            Some("24".into())
        );
        apply_crosshairs_configured_with_scripts(
            &profiles,
            &tf2,
            &id,
            "odd",
            &BTreeMap::new(),
            None,
            Some([17, 123, 241]),
            &BTreeMap::new(),
            None,
            Some(&settings),
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert_eq!(std::fs::read(tf2.join(&material)).unwrap(), bytes);
        assert!(
            !load_manifest(&profiles, &id)
                .unwrap()
                .crosshair
                .unwrap()
                .inactive
        );
        let cfg = std::fs::read(tf2.join(GAMEPLAY_VANILLA_PATH)).unwrap();
        assert_eq!(
            crate::managed_cfg::scalar(&cfg, "cl_crosshair_file"),
            Some(String::new())
        );
        assert_eq!(
            crate::managed_cfg::scalar(&cfg, "cl_crosshair_scale"),
            Some("48".into())
        );
        let changed = tf2.join(&material);
        std::fs::write(&changed, b"external edit").unwrap();
        assert!(deactivate_crosshairs_to(&profiles, &tf2, &id, unlocked()).is_err());
        assert_eq!(std::fs::read(&changed).unwrap(), b"external edit");
        assert!(
            !load_manifest(&profiles, &id)
                .unwrap()
                .crosshair
                .unwrap()
                .inactive
        );
        cleanup(&root);
    }

    #[test]
    fn saved_weapon_script_hash_detects_a_tf2_update_without_mutating_the_pack() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        assert_eq!(
            crosshair_source_status_to(&profiles, &tf2, &id)
                .unwrap()
                .state,
            CrosshairSourceState::None
        );
        let scripts =
            BTreeMap::from([("scripts/tf_weapon_scattergun.ctx".into(), sample_script())]);
        let misc = tf2.join("tf/tf2_misc_dir.vpk");
        std::fs::write(&misc, build_script_vpk(&scripts)).unwrap();
        apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "dot",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        assert_eq!(
            crosshair_source_status_to(&profiles, &tf2, &id)
                .unwrap()
                .state,
            CrosshairSourceState::Current
        );
        let changed = BTreeMap::from([(
            "scripts/tf_weapon_scattergun.ctx".into(),
            sample_script().replace("Scattergun", "Updated Scattergun"),
        )]);
        std::fs::write(&misc, build_script_vpk(&changed)).unwrap();
        assert_eq!(
            crosshair_source_status_to(&profiles, &tf2, &id)
                .unwrap()
                .state,
            CrosshairSourceState::Changed
        );
        std::fs::write(&misc, b"broken archive").unwrap();
        assert_eq!(
            crosshair_source_status_to(&profiles, &tf2, &id)
                .unwrap()
                .state,
            CrosshairSourceState::Unavailable
        );
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        cleanup(&root);
    }

    #[test]
    fn old_crosshair_records_keep_their_mode_and_scale_and_bad_sizes_cannot_mutate() {
        let record: CrosshairRecord =
            serde_json::from_str(r#"{"id":"execs-crosshairs","shape":"cross"}"#).unwrap();
        assert!(!record.inactive);
        assert_eq!(record.scale, None);
        assert_eq!(record.source_scripts_sha256, None);
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let before = load_manifest(&profiles, &id).unwrap();
        for scale in [0, 15, 65, u32::MAX] {
            let settings = CrosshairBuildSettings {
                library_names: None,
                scale,
                stock: crate::profile::CrosshairStockSettings {
                    file: String::new(),
                    scale: 32,
                },
            };
            assert!(apply_crosshairs_configured_with_scripts(
                &profiles,
                &tf2,
                &id,
                "cross",
                &BTreeMap::new(),
                None,
                None,
                &BTreeMap::new(),
                None,
                Some(&settings),
                &BTreeMap::new(),
                unlocked()
            )
            .is_err());
            assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        }
        cleanup(&root);
    }

    #[test]
    #[ignore = "Read-only installed TF2 assets; set EXECS_TEST_TF2_ROOT explicitly"]
    fn installed_assets_build_only_into_an_isolated_profile() {
        let install = std::path::PathBuf::from(
            std::env::var("EXECS_TEST_TF2_ROOT").expect("Set EXECS_TEST_TF2_ROOT"),
        );
        let misc = install.join("tf/tf2_misc_dir.vpk");
        let textures = install.join("tf/tf2_textures_dir.vpk");
        let hashes = [
            crate::hash::sha256_hex(&std::fs::read(&misc).unwrap()),
            crate::hash::sha256_hex(&std::fs::read(&textures).unwrap()),
        ];
        let scripts = load_weapon_scripts(&install).unwrap();
        assert!(
            scripts.len() > 50,
            "Expected actual installed weapon scripts"
        );
        let sprites = extract_stock_crosshair_sprites(&install).unwrap();
        for index in 1..=7 {
            assert!(sprites.contains_key(&format!("crosshair{index}")));
        }
        assert!(sprites.contains_key(WEAPON_CROSSHAIRS));
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        for scale in [16, 32, 64] {
            let settings = CrosshairBuildSettings {
                scale,
                library_names: None,
                stock: crate::profile::CrosshairStockSettings {
                    file: "crosshair3".into(),
                    scale: 32,
                },
            };
            apply_crosshairs_configured_with_scripts(
                &profiles,
                &tf2,
                &id,
                "execs-chevron",
                &BTreeMap::new(),
                None,
                Some([17, 123, 241]),
                &BTreeMap::new(),
                None,
                Some(&settings),
                &scripts,
                unlocked(),
            )
            .unwrap();
            let manifest = load_manifest(&profiles, &id).unwrap();
            assert!(
                manifest
                    .files
                    .iter()
                    .filter(|f| f.path.contains("execs-crosshairs/scripts/"))
                    .count()
                    > 50
            );
            assert_eq!(manifest.crosshair.unwrap().scale, Some(scale));
        }
        deactivate_crosshairs_to(&profiles, &tf2, &id, unlocked()).unwrap();
        assert!(!tf2
            .join("tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt")
            .exists());

        // TF2's own sprites inside a pack: the real sprite bytes, copied into
        // the isolated root, and every weapon script but the default one.
        assert_eq!(
            valve_sprite_dimensions(&install, "crosshair3").unwrap(),
            (64, 64)
        );
        let real = read_vpk_dir_file_filtered(&textures, &|rel| {
            rel.to_ascii_lowercase()
                .starts_with("materials/vgui/crosshairs/")
        })
        .unwrap();
        std::fs::write(
            tf2.join("tf/tf2_textures_dir.vpk"),
            write_vpk_v2(&real.files),
        )
        .unwrap();
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_scattergun".to_string(), "dot".to_string());
        assignments.insert(
            "tf_weapon_bat".to_string(),
            TF_DEFAULT_CROSSHAIR.to_string(),
        );
        apply_crosshairs_configured_with_scripts(
            &profiles,
            &tf2,
            &id,
            "tf-crosshair3",
            &assignments,
            None,
            None,
            &BTreeMap::new(),
            None,
            Some(&CrosshairBuildSettings {
                scale: 32,
                library_names: Some(Vec::new()),
                stock: crate::profile::CrosshairStockSettings {
                    file: "crosshair3".into(),
                    scale: 32,
                },
            }),
            &scripts,
            unlocked(),
        )
        .unwrap();
        let pack = tf2.join("tf/custom/execs-crosshairs/scripts");
        assert!(!pack.join("tf_weapon_bat.txt").exists());
        let minigun = std::fs::read_to_string(pack.join("tf_weapon_minigun.txt")).unwrap();
        assert!(minigun.contains("vgui/crosshairs/crosshair3"));
        let scattergun = std::fs::read_to_string(pack.join("tf_weapon_scattergun.txt")).unwrap();
        assert!(scattergun.contains("vgui/replay/thumbnails/dot"));

        assert_eq!(
            crate::hash::sha256_hex(&std::fs::read(misc).unwrap()),
            hashes[0]
        );
        assert_eq!(
            crate::hash::sha256_hex(&std::fs::read(textures).unwrap()),
            hashes[1]
        );
        cleanup(&root);
    }

    #[test]
    fn patch_changes_only_the_crosshair_block() {
        let patched = patch_crosshair_script(&sample_script(), "dot", 64, 64).unwrap();
        assert!(patched.contains("vgui/replay/thumbnails/dot"));
        assert!(patched.contains("\"Damage\""));
        assert!(patched.contains("\"6\""));
        assert!(!patched.contains("sprites/crosshairs"));
    }

    #[test]
    fn vtf_header_is_7_2_bgra() {
        let rgba = render_shape_rgba("cross");
        let vtf = encode_vtf_bgra8888(&rgba_to_bgra(&rgba), 64, 64).unwrap();
        assert_eq!(&vtf[0..4], b"VTF\0");
        assert_eq!(&vtf[4..8], &7u32.to_le_bytes());
        assert_eq!(&vtf[8..12], &2u32.to_le_bytes());
        assert_eq!(vtf.len(), 80 + 64 * 64 * 4);
        // Spec offsets (matching known-good community VTFs): format@52, mips@56.
        assert_eq!(&vtf[52..56], &12u32.to_le_bytes());
        assert_eq!(vtf[56], 1);
        assert_eq!(&vtf[57..61], &0xffff_ffffu32.to_le_bytes());
        assert!(rgba.iter().skip(3).step_by(4).any(|a| *a > 0));
        // The spec-conformant reader must round-trip our own writer.
        let decoded = crate::vtf_read::decode_vtf_frame0(&vtf).unwrap();
        assert_eq!((decoded.width, decoded.height), (64, 64));
        assert_eq!(decoded.rgba, rgba.to_vec());
    }

    #[test]
    fn apply_writes_pack_and_clears_stock_file() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_scattergun".into(), "dot".into());
        let detail = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &assignments,
            None,
            Some([255, 64, 0]),
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.crosshair.as_ref().unwrap().shape, "cross");
        assert_eq!(detail.crosshair.as_ref().unwrap().color, Some([255, 64, 0]));
        assert!(tf2
            .join("tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt")
            .is_file());
        assert!(tf2
            .join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/dot.vtf")
            .is_file());
        assert!(!tf2.join("tf/custom/execs-crosshairs/info.vdf").exists());
        assert!(!tf2.join("tf/custom/execs-crosshairs/resource/ui").exists());
        let gameplay = std::fs::read_to_string(tf2.join("tf/cfg/execs_gameplay.cfg")).unwrap();
        assert!(gameplay.contains("cl_crosshair_file \"\""));
        assert!(gameplay.contains("cl_crosshair_red 255"));
        assert!(gameplay.contains("cl_crosshair_green 64"));
        assert!(gameplay.contains("cl_crosshair_blue 0"));
        remove_crosshairs_to(&root.join("profiles"), &tf2, &id, unlocked()).unwrap();
        assert!(pack_paths(&root.join("profiles"), &id).unwrap().is_empty());
        assert!(!tf2
            .join("tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt")
            .exists());
        assert!(!tf2
            .join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/dot.vtf")
            .exists());
        cleanup(&root);
    }

    /// A tf2_textures_dir.vpk holding Valve-style stock crosshair sprites.
    fn write_stock_textures(tf2: &Path, sprites: &[(&str, u32)]) {
        let mut files = BTreeMap::new();
        for (stem, size) in sprites {
            let pixels = vec![255u8; (size * size * 4) as usize];
            files.insert(
                format!("materials/vgui/crosshairs/{stem}.vtf"),
                encode_vtf_bgra8888(&pixels, *size, *size).unwrap(),
            );
        }
        std::fs::write(tf2.join("tf/tf2_textures_dir.vpk"), write_vpk_v2(&files)).unwrap();
    }

    fn crosshair_block(script: &str) -> (String, String, String) {
        let parsed = parse_vdf(script).unwrap();
        let block = parsed
            .get("WeaponData")
            .and_then(VdfValue::as_obj)
            .and_then(|weapon| weapon.get("TextureData"))
            .and_then(VdfValue::as_obj)
            .and_then(|texture| texture.get("crosshair"))
            .and_then(VdfValue::as_obj)
            .unwrap();
        let field = |name: &str| {
            block
                .get(name)
                .and_then(VdfValue::as_str)
                .unwrap()
                .to_owned()
        };
        (field("file"), field("width"), field("height"))
    }

    #[test]
    fn tf2_sprites_build_as_valve_materials_and_default_weapons_keep_their_script() {
        let (root, tf2, id) = setup();
        write_stock_textures(&tf2, &[("crosshair3", 64), ("crosshair5", 32)]);
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        for stem in [
            "tf_weapon_scattergun",
            "tf_weapon_bat",
            "tf_weapon_pistol_scout",
        ] {
            scripts.insert(format!("scripts/{stem}.ctx"), sample_script());
        }
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_bat".into(), TF_DEFAULT_CROSSHAIR.into());
        assignments.insert("tf_weapon_pistol_scout".into(), "tf-crosshair5".into());
        let settings = CrosshairBuildSettings {
            scale: 40,
            stock: crate::profile::CrosshairStockSettings {
                file: "crosshair3".into(),
                scale: 32,
            },
            library_names: Some(Vec::new()),
        };
        let detail = apply_crosshairs_configured_with_scripts(
            &profiles,
            &tf2,
            &id,
            "tf-crosshair3",
            &assignments,
            None,
            None,
            &BTreeMap::new(),
            None,
            Some(&settings),
            &scripts,
            unlocked(),
        )
        .unwrap();
        let record = detail.crosshair.unwrap();
        assert_eq!(record.shape, "tf-crosshair3");
        assert!(record.library.is_empty());
        let pack = tf2.join("tf/custom/execs-crosshairs");
        let scattergun =
            std::fs::read_to_string(pack.join("scripts/tf_weapon_scattergun.txt")).unwrap();
        assert_eq!(
            crosshair_block(&scattergun),
            (
                "vgui/crosshairs/crosshair3".into(),
                "64".into(),
                "64".into()
            )
        );
        let pistol =
            std::fs::read_to_string(pack.join("scripts/tf_weapon_pistol_scout.txt")).unwrap();
        assert_eq!(
            crosshair_block(&pistol),
            (
                "vgui/crosshairs/crosshair5".into(),
                "32".into(),
                "32".into()
            )
        );
        // The Bat keeps Valve's own script and crosshair; no Valve art is copied.
        assert!(!pack.join("scripts/tf_weapon_bat.txt").exists());
        assert!(!pack.join("materials/vgui/crosshairs").exists());
        assert!(!pack
            .join("materials/vgui/replay/thumbnails/tf-crosshair3.vtf")
            .exists());

        // The export carries the record and imports without a material pair.
        let zip = root.join("valve.zip");
        crate::zip::export_profile_to(&profiles, &tf2, &id, &zip).unwrap();
        let imported = crate::zip::import_profile_from(&profiles, &tf2, &zip, unlocked()).unwrap();
        let imported_id = &imported
            .profiles
            .iter()
            .find(|profile| profile.id != id)
            .unwrap()
            .id;
        let imported = load_manifest(&profiles, imported_id).unwrap();
        assert_eq!(imported.crosshair.unwrap().assignments, assignments);
        cleanup(&root);
    }

    #[test]
    fn a_default_base_ships_only_the_overridden_weapons() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        for stem in ["tf_weapon_scattergun", "tf_weapon_bat"] {
            scripts.insert(format!("scripts/{stem}.ctx"), sample_script());
        }
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_scattergun".into(), "dot".into());
        apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            TF_DEFAULT_CROSSHAIR,
            &assignments,
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let pack = tf2.join("tf/custom/execs-crosshairs");
        assert!(pack.join("scripts/tf_weapon_scattergun.txt").is_file());
        assert!(!pack.join("scripts/tf_weapon_bat.txt").exists());
        assert!(pack
            .join("materials/vgui/replay/thumbnails/dot.vtf")
            .is_file());
        cleanup(&root);
    }

    #[test]
    fn a_missing_valve_sprite_refuses_the_build_and_tf2_names_stay_reserved() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let error = apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "tf-crosshair2",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(
            error.message().contains("crosshair2"),
            "{}",
            error.message()
        );
        assert!(pack_paths(&profiles, &id).unwrap().is_empty());

        let mut library = BTreeMap::new();
        library.insert(
            "tf-crosshair2".to_string(),
            CrosshairAsset {
                format: CrosshairAssetFormat::Rgba,
                bytes: vec![0; (CROSSHAIR_SIZE * CROSSHAIR_SIZE * 4) as usize],
            },
        );
        let error = apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &library,
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(error.message().contains("reserved"), "{}", error.message());
        assert_eq!(valve_crosshair_stem("tf-crosshair8"), None);
        assert_eq!(valve_crosshair_stem("tf-crosshair7"), Some("crosshair7"));
        cleanup(&root);
    }

    #[test]
    fn deactivating_with_a_tf2_choice_replaces_the_crosshair_lines_in_one_write() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            Some([10, 20, 30]),
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let choice = crate::profile::CrosshairStockSettings {
            file: "crosshair6".into(),
            scale: 44,
        };
        let detail = deactivate_crosshairs_with_stock_to(
            &profiles,
            &tf2,
            &id,
            Some(choice.clone()),
            unlocked(),
        )
        .unwrap();
        let record = detail.crosshair.unwrap();
        assert!(record.inactive);
        assert_eq!(record.stock, Some(choice));
        let cfg = std::fs::read_to_string(tf2.join("tf/cfg/execs_gameplay.cfg")).unwrap();
        assert_eq!(cfg.matches("cl_crosshair_file").count(), 1, "{cfg}");
        assert_eq!(cfg.matches("cl_crosshair_scale").count(), 1, "{cfg}");
        assert!(cfg.contains("cl_crosshair_file \"crosshair6\""));
        assert!(cfg.contains("cl_crosshair_scale 44"));
        assert!(cfg.contains("cl_crosshair_red 10"));
        assert!(cfg.contains("cl_crosshair_blue 30"));
        assert!(!tf2
            .join("tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt")
            .exists());
        cleanup(&root);
    }

    #[test]
    fn a_picked_vtf_previews_with_its_own_dimensions_and_bounds() {
        let pixels = vec![255u8; 32 * 16 * 4];
        let vtf = encode_vtf_bgra8888(&pixels, 32, 16).unwrap();
        let sprite = preview_library_vtf(&vtf).unwrap();
        assert_eq!((sprite.width, sprite.height), (32, 16));
        assert!(preview_library_vtf(b"PNG not a vtf").is_err());
        let large = encode_vtf_bgra8888(&vec![0u8; 1024 * 8 * 4], 1024, 8).unwrap();
        assert!(preview_library_vtf(&large)
            .unwrap_err()
            .message()
            .contains("at most 512"));
    }

    #[test]
    fn tint_rides_on_the_cvars_and_textures_stay_white() {
        // A community VTF can only be colored by the engine, so the tint must
        // live in the cfg rather than being baked into first-party pixels.
        let cfg = force_empty_crosshair_file("", Some([255, 64, 0]));
        assert!(cfg.contains("cl_crosshair_red 255"));
        assert!(cfg.contains("cl_crosshair_green 64"));
        assert!(cfg.contains("cl_crosshair_blue 0"));
        let pixels = shape_pixels("cross", None).unwrap();
        let lit = pixels
            .as_chunks::<4>()
            .0
            .iter()
            .find(|chunk| chunk[3] == 255)
            .expect("shape draws at least one pixel");
        assert_eq!(&lit[0..3], &[255, 255, 255]);
    }

    #[test]
    fn no_pack_color_leaves_the_stock_crosshair_cvars_alone() {
        let existing = "cl_crosshair_red 12
cl_crosshair_green 34
cl_crosshair_blue 56
";
        let cfg = force_empty_crosshair_file(existing, None);
        assert!(cfg.contains("cl_crosshair_file \"\""));
        assert!(cfg.contains("cl_crosshair_red 12"));
        assert!(cfg.contains("cl_crosshair_green 34"));
        assert!(cfg.contains("cl_crosshair_blue 56"));
    }

    #[test]
    fn custom_shape_requires_pixels() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "custom",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("PNG"));
        cleanup(&root);
    }

    #[test]
    fn apply_writes_imported_png_pixels() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let mut pixels = vec![0u8; 64 * 64 * 4];
        pixels[0] = 9;
        pixels[3] = 255;
        apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "custom",
            &BTreeMap::new(),
            Some(&pixels),
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert!(tf2
            .join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/custom.vtf")
            .is_file());
        cleanup(&root);
    }

    #[test]
    fn reapply_recovers_imported_pixels_from_the_pack() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let mut pixels = vec![0u8; 64 * 64 * 4];
        pixels[0] = 9;
        pixels[1] = 40;
        pixels[2] = 200;
        pixels[3] = 255;
        apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "custom",
            &BTreeMap::new(),
            Some(&pixels),
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        // Re-apply without the pixel buffer (a reload dropped it) — the pack's
        // stored custom.vtf must supply them.
        let detail = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "custom",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.crosshair.as_ref().unwrap().shape, "custom");
        let vtf = std::fs::read(
            tf2.join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/custom.vtf"),
        )
        .unwrap();
        let recovered = decode_vtf_bgra8888(&vtf, 64, 64).unwrap();
        assert_eq!(&recovered[0..4], &[9, 40, 200, 255]);
        cleanup(&root);
    }

    #[test]
    fn library_vtf_is_written_verbatim_with_its_own_dimensions() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        // A 128x128 BGRA "community" VTF.
        let rgba = vec![7u8; 128 * 128 * 4];
        let vtf = encode_vtf_bgra8888(&rgba_to_bgra(&rgba), 128, 128).unwrap();
        let mut library = BTreeMap::new();
        library.insert(
            "seeker".to_string(),
            CrosshairAsset {
                format: CrosshairAssetFormat::Vtf,
                bytes: vtf.clone(),
            },
        );
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_scattergun".into(), "seeker".into());
        let detail = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &assignments,
            None,
            None,
            &library,
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let record = detail.crosshair.as_ref().unwrap();
        assert_eq!(
            record.library.get("seeker").map(String::as_str),
            Some("vtf")
        );
        let written = std::fs::read(
            tf2.join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/seeker.vtf"),
        )
        .unwrap();
        assert_eq!(written, vtf);
        let script = std::fs::read_to_string(
            tf2.join("tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt"),
        )
        .unwrap();
        assert!(script.contains("vgui/replay/thumbnails/seeker"));
        // The community VTF's own dimensions land in the weapon script.
        assert!(script.contains("\"128\""));

        // Re-apply without supplying bytes: recovered verbatim from the pack.
        let detail = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "seeker",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.crosshair.as_ref().unwrap().shape, "seeker");
        let rewritten = std::fs::read(
            tf2.join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/seeker.vtf"),
        )
        .unwrap();
        assert_eq!(rewritten, vtf);
        cleanup(&root);
    }

    /// The frontend only sends bytes for entries it still holds; anything
    /// recovered from the installed pack after a reload arrives with none, so
    /// it was neither referenced nor in the payload and its VTF was deleted.
    /// Save five community crosshairs, restart, assign one, Apply — and the
    /// other four were gone from the library.
    #[test]
    fn unreferenced_library_entries_survive_a_reapply_with_no_bytes() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());

        let mut library = BTreeMap::new();
        for name in ["alpha", "bravo", "charlie"] {
            let rgba = vec![7u8; 64 * 64 * 4];
            library.insert(
                name.to_string(),
                CrosshairAsset {
                    format: CrosshairAssetFormat::Vtf,
                    bytes: encode_vtf_bgra8888(&rgba_to_bgra(&rgba), 64, 64).unwrap(),
                },
            );
        }
        apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &library,
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();

        // Reload: the payload carries only the entry being assigned.
        let mut assignments = BTreeMap::new();
        assignments.insert("tf_weapon_scattergun".to_string(), "alpha".to_string());
        let detail = apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &assignments,
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();

        let record = detail.crosshair.as_ref().unwrap();
        for name in ["alpha", "bravo", "charlie"] {
            assert!(
                record.library.contains_key(name),
                "{name} dropped out of the library record"
            );
            assert!(
                tf2.join(format!(
                    "tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/{name}.vtf"
                ))
                .is_file(),
                "{name}.vtf was deleted from the pack"
            );
        }
        cleanup(&root);
    }

    #[test]
    fn imported_legacy_community_circle_and_dot_rebuild_from_saved_vtfs() {
        for old_name in ["circle", "dot"] {
            let (root, tf2, id) = setup();
            let profiles = root.join("profiles");
            let scripts = BTreeMap::from([("tf_weapon_scattergun".into(), sample_script())]);
            let new_name = format!("venom_{old_name}");
            let bytes = encode_vtf_bgra8888(&vec![37; 31 * 47 * 4], 31, 47).unwrap();
            let assets = BTreeMap::from([(
                new_name.clone(),
                CrosshairAsset {
                    format: CrosshairAssetFormat::Vtf,
                    bytes: bytes.clone(),
                },
            )]);
            apply_crosshairs_with_scripts(
                &profiles,
                &tf2,
                &id,
                &new_name,
                &BTreeMap::new(),
                None,
                None,
                &assets,
                None,
                &scripts,
                unlocked(),
            )
            .unwrap();

            // Model a native ZIP whose library and material use the bare
            // community name. Import accepts this verified payload.
            let material_root = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{THUMB_DIR}");
            let old_vtf = format!("{material_root}/{old_name}.vtf");
            let old_vmt = format!("{material_root}/{old_name}.vmt");
            let new_vtf = format!("{material_root}/{new_name}.vtf");
            let new_vmt = format!("{material_root}/{new_name}.vmt");
            let vmt = encode_vmt(old_name).into_bytes();
            mutate_profile_files_to(
                &profiles,
                &tf2,
                &id,
                &[
                    (old_vtf, FileSource::Bytes(&bytes)),
                    (old_vmt, FileSource::Bytes(&vmt)),
                ],
                &[new_vtf, new_vmt],
                ProfileLiveProjection::MirrorIfActive,
                unlocked(),
                |manifest| {
                    let record = manifest.crosshair.as_mut().unwrap();
                    record.shape = old_name.into();
                    record.library.remove(&new_name);
                    record.library.insert(old_name.into(), "vtf".into());
                    Ok(())
                },
            )
            .unwrap();
            let zip_path = root.join("legacy-crosshair.zip");
            crate::zip::export_profile_to(&profiles, &tf2, &id, &zip_path).unwrap();
            let imported_profiles = root.join("imported");
            let imported =
                crate::zip::import_profile_from(&imported_profiles, &tf2, &zip_path, unlocked())
                    .unwrap();
            let imported_id = &imported.profiles[0].id;

            assert!(
                stored_pack_crosshair(&imported_profiles, imported_id, &new_name)
                    .is_some_and(|stored| stored == bytes)
            );
            let settings = CrosshairBuildSettings {
                scale: 32,
                stock: crate::profile::CrosshairStockSettings {
                    file: String::new(),
                    scale: 32,
                },
                library_names: Some(vec![new_name.clone()]),
            };
            let rebuilt = apply_crosshairs_configured_with_scripts(
                &imported_profiles,
                &tf2,
                imported_id,
                "cross",
                &BTreeMap::new(),
                None,
                None,
                &BTreeMap::new(),
                None,
                Some(&settings),
                &scripts,
                unlocked(),
            )
            .unwrap();
            assert!(rebuilt
                .crosshair
                .as_ref()
                .unwrap()
                .library
                .contains_key(&new_name));
            assert!(
                stored_pack_crosshair(&imported_profiles, imported_id, &new_name)
                    .is_some_and(|stored| stored == bytes)
            );
            let selected = apply_crosshairs_configured_with_scripts(
                &imported_profiles,
                &tf2,
                imported_id,
                &new_name,
                &BTreeMap::new(),
                None,
                None,
                &BTreeMap::new(),
                None,
                Some(&settings),
                &scripts,
                unlocked(),
            )
            .unwrap();
            assert_eq!(selected.crosshair.as_ref().unwrap().shape, new_name);
            assert!(
                stored_pack_crosshair(&imported_profiles, imported_id, &new_name)
                    .is_some_and(|stored| stored == bytes)
            );
            cleanup(&root);
        }
    }

    /// Never publish a record that claims coverage of an unbuilt weapon.
    #[test]
    fn an_unparseable_weapon_script_refuses_the_entire_build() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        scripts.insert("scripts/tf_weapon_rocket.ctx".into(), "{{{ broken".into());
        let before_manifest = load_manifest(&root.join("profiles"), &id).unwrap();
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("tf_weapon_rocket.ctx"), "{err:?}");
        assert_eq!(
            load_manifest(&root.join("profiles"), &id).unwrap(),
            before_manifest
        );
        assert!(!tf2.join("tf/custom/execs-crosshairs").exists());
        cleanup(&root);
    }

    #[test]
    fn an_override_without_a_matching_weapon_script_refuses_the_build() {
        let (root, tf2, id) = setup();
        let scripts =
            BTreeMap::from([("scripts/tf_weapon_scattergun.ctx".into(), sample_script())]);
        let assignments = BTreeMap::from([("tf_weapon_rocket".into(), "dot".into())]);
        let before_manifest = load_manifest(&root.join("profiles"), &id).unwrap();
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &assignments,
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("tf_weapon_rocket"), "{err:?}");
        assert_eq!(
            load_manifest(&root.join("profiles"), &id).unwrap(),
            before_manifest
        );
        assert!(!tf2.join("tf/custom/execs-crosshairs").exists());
        cleanup(&root);
    }

    #[test]
    fn duplicate_weapon_script_stems_refuse_ambiguous_build() {
        let (root, tf2, id) = setup();
        let scripts = BTreeMap::from([
            ("scripts/tf_weapon_scattergun.ctx".into(), sample_script()),
            ("scripts/tf_weapon_scattergun.txt".into(), sample_script()),
        ]);
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(
            err.message().contains("more than one source script"),
            "{err:?}"
        );
        assert!(!tf2.join("tf/custom/execs-crosshairs").exists());
        cleanup(&root);
    }

    #[test]
    fn another_pack_with_the_same_virtual_weapon_script_refuses_build() {
        let (root, tf2, id) = setup();
        let scripts =
            BTreeMap::from([("scripts/tf_weapon_scattergun.ctx".into(), sample_script())]);
        let custom = tf2.join("tf/custom");
        std::fs::create_dir_all(&custom).unwrap();
        let vpk = crate::vpk::write_vpk_v1(&BTreeMap::from([(
            "SCRIPTS/TF_WEAPON_SCATTERGUN.TXT".into(),
            b"other mod's script".to_vec(),
        )]));
        std::fs::write(custom.join("other.vpk"), vpk).unwrap();
        let before = load_manifest(&root.join("profiles"), &id).unwrap();
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("other.vpk"), "{err:?}");
        assert!(err.message().contains("scripts/tf_weapon_scattergun.txt"));
        assert_eq!(load_manifest(&root.join("profiles"), &id).unwrap(), before);
        assert!(!custom.join("execs-crosshairs").exists());
        cleanup(&root);
    }

    #[test]
    fn rgba_buffer_len_refuses_dimensions_that_overflow() {
        assert_eq!(rgba_buffer_len(64, 64), Some(64 * 64 * 4));
        // `(width * height * 4) as u32` would wrap here.
        assert_eq!(rgba_buffer_len(u32::MAX, u32::MAX), None);
        assert!(encode_vtf_bgra8888(&[], u32::MAX, u32::MAX).is_err());
        assert!(encode_vtf_bgra8888(&vec![0; 65_536 * 4], 65_536, 1).is_err());
        assert!(decode_vtf_bgra8888(&[], u32::MAX, u32::MAX).is_none());
    }

    /// `trim_end_matches` strips a suffix repeatedly, so `a.txt.txt` became `a`.
    #[test]
    fn script_stems_strip_one_suffix_only() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_odd.txt.txt".to_string(), sample_script());
        apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert!(tf2
            .join("tf/custom/execs-crosshairs/scripts/tf_weapon_odd.txt.txt")
            .is_file());
        cleanup(&root);
    }

    #[test]
    fn rejects_invalid_library_names() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let mut library = BTreeMap::new();
        library.insert(
            "Bad Name!".to_string(),
            CrosshairAsset {
                format: CrosshairAssetFormat::Rgba,
                bytes: vec![0u8; 64 * 64 * 4],
            },
        );
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &library,
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("lowercase"));
        cleanup(&root);
    }

    #[test]
    fn refuses_while_tf2_is_running() {
        let (root, tf2, id) = setup();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            [tf2_name()],
        )
        .unwrap_err();
        assert!(matches!(err, ProfileError::GameRunning));
        cleanup(&root);
    }

    /// The action still takes the write lock even when there is no tracked
    /// payload; untracked bytes are deliberately never deleted.
    #[test]
    fn remove_refuses_while_tf2_is_running_even_with_no_tracked_pack_files() {
        let (root, tf2, id) = setup();
        let live = tf2.join("tf/custom").join(EXECS_CROSSHAIRS_PACK);
        std::fs::create_dir_all(&live).unwrap();
        std::fs::write(live.join("stray.vmt"), b"vmt").unwrap();

        // Nothing tracked on the manifest, so a guard that only consults it
        // sees nothing to protect.
        assert!(pack_paths(&root.join("profiles"), &id).unwrap().is_empty());

        let err =
            remove_crosshairs_to(&root.join("profiles"), &tf2, &id, [tf2_name()]).unwrap_err();
        assert!(matches!(err, ProfileError::GameRunning));
        assert!(live.join("stray.vmt").is_file(), "live pack must survive");

        // With the game closed, refuse the ambiguous app-owned collision
        // rather than silently activating or deleting unknown bytes.
        let err = remove_crosshairs_to(&root.join("profiles"), &tf2, &id, unlocked()).unwrap_err();
        assert!(err.message().contains("untracked"), "{err:?}");
        assert!(live.join("stray.vmt").is_file());
        cleanup(&root);
    }

    #[test]
    fn remove_refuses_a_linked_live_pack_without_touching_its_target() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        std::fs::create_dir_all(tf2.join("tf/custom")).unwrap();
        let rel = "tf/custom/execs-crosshairs/keep.vtf";
        crate::profile::put_profile_files_to(
            &profiles,
            &tf2,
            &id,
            &[(rel.into(), FileSource::Bytes(b"owned"))],
            unlocked(),
        )
        .unwrap();
        let outside = root.join("outside-crosshair-pack");
        std::fs::create_dir_all(&outside).unwrap();
        let victim = outside.join("keep.vtf");
        std::fs::write(&victim, b"outside").unwrap();
        let link = tf2.join("tf").join("custom").join(EXECS_CROSSHAIRS_PACK);
        link_dir(&outside, &link);

        let err = remove_crosshairs_to(&profiles, &tf2, &id, unlocked()).unwrap_err();

        assert!(err.message().contains("linked"), "{err:?}");
        assert_eq!(std::fs::read(&victim).unwrap(), b"outside");
        unlink_dir(&link);
        cleanup(&root);
    }

    #[test]
    fn apply_rolls_back_payload_record_and_live_files_if_manifest_commit_fails() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            Some([1, 2, 3]),
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let vtf_rel = "tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/cross.vtf";
        let old_live = std::fs::read(tf2.join(vtf_rel)).unwrap();
        let old_profile = std::fs::read(exclusive_file_path(&profiles, &id, vtf_rel)).unwrap();
        let blocker = crate::hash::part_path(&crate::profile::manifest_file(&profiles, &id));
        std::fs::create_dir_all(&blocker).unwrap();

        let err = apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "dot",
            &BTreeMap::new(),
            None,
            Some([9, 8, 7]),
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(matches!(err, ProfileError::Io(_)), "{err:?}");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(std::fs::read(tf2.join(vtf_rel)).unwrap(), old_live);
        assert_eq!(
            std::fs::read(exclusive_file_path(&profiles, &id, vtf_rel)).unwrap(),
            old_profile
        );
        assert!(!tf2
            .join("tf/custom/execs-crosshairs/materials/vgui/replay/thumbnails/dot.vtf")
            .exists());
        cleanup(&root);
    }

    #[test]
    fn remove_rolls_back_payload_and_record_if_manifest_commit_fails() {
        let (root, tf2, id) = setup();
        let profiles = root.join("profiles");
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());
        apply_crosshairs_with_scripts(
            &profiles,
            &tf2,
            &id,
            "cross",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let script_rel = "tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt";
        let old_live = std::fs::read(tf2.join(script_rel)).unwrap();
        let blocker = crate::hash::part_path(&crate::profile::manifest_file(&profiles, &id));
        std::fs::create_dir_all(&blocker).unwrap();

        let err = remove_crosshairs_to(&profiles, &tf2, &id, unlocked()).unwrap_err();
        assert!(matches!(err, ProfileError::Io(_)), "{err:?}");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(std::fs::read(tf2.join(script_rel)).unwrap(), old_live);
        cleanup(&root);
    }

    #[test]
    fn stored_crosshair_and_gameplay_cfg_reads_are_bounded() {
        let (root, _tf2, id) = setup();
        let profiles = root.join("profiles");
        let rel = format!("tf/custom/{EXECS_CROSSHAIRS_PACK}/{THUMB_DIR}/oversized.vtf");
        let stored = exclusive_file_path(&profiles, &id, &rel);
        std::fs::create_dir_all(stored.parent().unwrap()).unwrap();
        let mut oversized_vtf = encode_vtf_bgra8888(&vec![0; 64 * 64 * 4], 64, 64).unwrap();
        oversized_vtf.resize(MAX_STORED_CROSSHAIR_BYTES as usize, 0);
        std::fs::write(&stored, &oversized_vtf).unwrap();
        assert_eq!(
            stored_pack_crosshair(&profiles, &id, "oversized")
                .unwrap()
                .len(),
            MAX_STORED_CROSSHAIR_BYTES as usize
        );
        oversized_vtf.push(0);
        std::fs::write(&stored, oversized_vtf).unwrap();
        assert!(stored_pack_crosshair(&profiles, &id, "oversized").is_none());

        let gameplay = exclusive_file_path(&profiles, &id, GAMEPLAY_VANILLA_PATH);
        std::fs::create_dir_all(gameplay.parent().unwrap()).unwrap();
        std::fs::write(&gameplay, vec![b' '; MAX_GAMEPLAY_CFG_BYTES as usize]).unwrap();
        assert!(prepare_empty_stock_crosshair(&profiles, &id, None).is_ok());
        std::fs::write(&gameplay, vec![b' '; MAX_GAMEPLAY_CFG_BYTES as usize + 1]).unwrap();
        let err = prepare_empty_stock_crosshair(&profiles, &id, None).unwrap_err();
        assert!(err.message().contains("larger than 1 MiB"), "{err:?}");
        cleanup(&root);
    }

    #[test]
    fn direct_crosshair_payloads_have_cardinality_and_byte_caps() {
        let mut too_many_assignments = BTreeMap::new();
        for index in 0..=MAX_ASSIGNMENTS {
            too_many_assignments.insert(format!("tf_weapon_{index}"), "dot".into());
        }
        let err = validate_crosshair_request(&too_many_assignments, None, &BTreeMap::new(), None)
            .unwrap_err();
        assert!(err.message().contains("at most 512"), "{err:?}");

        let mut too_many_assets = BTreeMap::new();
        for index in 0..=MAX_LIBRARY_ENTRIES {
            too_many_assets.insert(
                format!("asset{index}"),
                CrosshairAsset {
                    format: CrosshairAssetFormat::Vtf,
                    bytes: vec![0; 80],
                },
            );
        }
        let err =
            validate_crosshair_request(&BTreeMap::new(), None, &too_many_assets, None).unwrap_err();
        assert!(err.message().contains("at most 512"), "{err:?}");

        let mut too_large = BTreeMap::new();
        for index in 0..3 {
            too_large.insert(
                format!("large{index}"),
                CrosshairAsset {
                    format: CrosshairAssetFormat::Vtf,
                    bytes: vec![0; 11 * 1024 * 1024],
                },
            );
        }
        let err = validate_crosshair_request(&BTreeMap::new(), None, &too_large, None).unwrap_err();
        assert!(err.message().contains("at most 32 MiB"), "{err:?}");

        let oversized_pixels = vec![0; (CROSSHAIR_SIZE * CROSSHAIR_SIZE * 4) as usize + 1];
        let err = validate_crosshair_request(
            &BTreeMap::new(),
            Some(&oversized_pixels),
            &BTreeMap::new(),
            None,
        )
        .unwrap_err();
        assert!(err.message().contains("64×64 RGBA"), "{err:?}");

        let mut names: BTreeSet<String> = (0..MAX_LIBRARY_ENTRIES)
            .map(|index| format!("asset{index}"))
            .collect();
        let mut bytes = 0;
        let err =
            account_recovered_library_asset("one-too-many", 1, &mut names, &mut bytes).unwrap_err();
        assert!(err.message().contains("at most 512"), "{err:?}");

        let oversized = CrosshairAsset {
            format: CrosshairAssetFormat::Vtf,
            bytes: vec![0; MAX_STORED_CROSSHAIR_BYTES as usize + 1],
        };
        let err = resolve_library_asset("oversized", &oversized)
            .err()
            .expect("oversized VTF must be rejected");
        assert!(err.message().contains("larger than 16 MiB"), "{err:?}");

        let mut malformed = vec![0; 80];
        malformed[0..4].copy_from_slice(b"VTF\0");
        let malformed = CrosshairAsset {
            format: CrosshairAssetFormat::Vtf,
            bytes: malformed,
        };
        let err = resolve_library_asset("malformed", &malformed)
            .err()
            .expect("structurally invalid VTF must be rejected");
        assert!(err.message().contains("not a usable VTF"), "{err:?}");
    }

    #[test]
    fn apply_refuses_untracked_content_in_the_app_owned_pack() {
        let (root, tf2, id) = setup();
        let stray = tf2.join("tf/custom/execs-crosshairs/cfg/autoexec.cfg");
        std::fs::create_dir_all(stray.parent().unwrap()).unwrap();
        std::fs::write(&stray, b"quit\n").unwrap();
        let before = load_manifest(&root.join("profiles"), &id).unwrap();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());

        let err = apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "dot",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("untracked"), "{err:?}");
        assert_eq!(load_manifest(&root.join("profiles"), &id).unwrap(), before);
        assert_eq!(std::fs::read(stray).unwrap(), b"quit\n");
        cleanup(&root);
    }

    #[test]
    fn apply_removes_the_sound_cache_tf2_writes_into_the_pack() {
        let (root, tf2, id) = setup();
        let cache = tf2.join("tf/custom/execs-crosshairs/sound/sound.cache");
        std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
        std::fs::write(&cache, b"cache").unwrap();
        let mut scripts = BTreeMap::new();
        scripts.insert("scripts/tf_weapon_scattergun.ctx".into(), sample_script());

        apply_crosshairs_with_scripts(
            &root.join("profiles"),
            &tf2,
            &id,
            "dot",
            &BTreeMap::new(),
            None,
            None,
            &BTreeMap::new(),
            None,
            &scripts,
            unlocked(),
        )
        .unwrap();
        assert!(!cache.exists());
        cleanup(&root);
    }

    #[test]
    fn pack_paths_stay_file_safe() {
        assert!(crate::apply::is_file_safe_rel_path(
            "tf/custom/execs-crosshairs/scripts/tf_weapon_scattergun.txt"
        ));
        assert!(!crate::apply::is_file_safe_rel_path("tf/steam.inf"));
        assert!(!crate::apply::is_file_safe_rel_path("tf/gameinfo.txt"));
        assert!(!crate::apply::is_file_safe_rel_path("tf/tf2_misc_dir.vpk"));
    }

    #[test]
    fn decodes_ice_encrypted_scripts_from_a_synthetic_vpk() {
        let mut scripts = BTreeMap::new();
        scripts.insert("tf_weapon_scattergun.ctx".into(), sample_script());
        let vpk = build_script_vpk(&scripts);
        let archive = read_vpk_dir_bytes(&vpk).unwrap();
        let decoded = decode_weapon_scripts(&archive.files).unwrap();
        assert!(decoded.values().any(|text| text.contains("Scattergun")));
    }

    /// An unreadable source member must be reported before claiming coverage.
    #[test]
    fn a_script_that_will_not_decode_refuses_the_source() {
        let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        files.insert(
            "scripts/tf_weapon_scattergun.ctx".into(),
            encrypt_weapon_ctx(sample_script().as_bytes()),
        );
        files.insert(
            "scripts/tf_weapon_bat.txt".into(),
            sample_script().replace("Scattergun", "Bat").into_bytes(),
        );
        // Neither KeyValues nor anything that ICE-decrypts to KeyValues.
        files.insert(
            "scripts/tf_weapon_broken.ctx".into(),
            vec![0xFF, 0xFE, 0x00, 0x01, 0x80, 0x7F, 0x13, 0x37],
        );
        let err = decode_weapon_scripts(&files).unwrap_err();
        assert!(err.message().contains("tf_weapon_broken.ctx"), "{err:?}");

        // Nothing usable at all still fails, and says what went wrong.
        let mut only_broken: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        only_broken.insert(
            "scripts/tf_weapon_broken.ctx".into(),
            files["scripts/tf_weapon_broken.ctx"].clone(),
        );
        only_broken.insert("scripts/tf_weapon_worse.ctx".into(), vec![0u8; 8]);
        let err = decode_weapon_scripts(&only_broken).unwrap_err();
        let message = err.message();
        assert!(message.contains("2 failed"), "{message}");
        assert!(message.contains("tf_weapon_broken.ctx"), "{message}");

        // No weapon scripts at all keeps the original wording.
        let none: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let err = decode_weapon_scripts(&none).unwrap_err();
        assert!(err.message().contains("No tf_weapon scripts were found"));
    }
}
