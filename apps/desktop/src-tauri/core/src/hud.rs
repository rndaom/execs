//! HUD pack detection, zip extract, catalog helpers, and one-HUD install.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::absorb::pack_key;
use crate::apply::{
    detail_from_manifest, read_profile_file_from, write_owned_file_to, ProfileDetail,
    WriteOwnedOptions,
};
use crate::archive::{
    extract_archive, extract_zip, read_dir_entries, read_regular_file_bounded,
    read_regular_file_bounded_within, validate_imported_cfg, ArchiveLimits,
};
use crate::hash::{
    metadata_is_link, random_token, validate_dir_within, validate_write_target_within,
};
#[cfg(all(test, unix))]
use crate::hash::{remove_dir_within, remove_file_force_within, validate_file_within};
use crate::hud_backups::Settled;
use crate::hud_replaced::LiveHuds;
use crate::process_lock::{live_process_names, refuse_if_running_among};
use crate::profile::{
    exclusive_file_path, is_file_safe_rel_path, load_library_from, load_manifest,
    mutate_profile_files_to, mutate_profile_files_with_live_renames_checked_to,
    mutate_profile_files_with_live_renames_to, normalize_rel_path, profiles_dir, save_manifest,
    FileSource, HudRecord, HudSource, ProfileError, ProfileFile, ProfileLiveProjection,
    ProfileLiveRename, ProfileManifest,
};
use crate::settings::execs_data_dir;
use crate::surface::{is_stock_custom_pack, HUD_BACKUP_CONTAINER};
use crate::switch::prune_empty_parents;
use crate::vdf::parse_vdf;

#[path = "hud_ownership.rs"]
mod ownership;
pub use ownership::{
    get_hud_ownership_to, select_profile_hud_to, HudOwnershipCandidate, HudOwnershipReview,
};
pub(crate) use ownership::{
    inspect_hud_roots_from_files_root, inspect_hud_roots_with_sources, inspect_profile_hud_roots,
    refuse_hud_vpk, refuse_profile_hud_vpks, require_resolved_hud, require_resolved_live_huds,
};

const RAW_HUD_DB: &str = "https://raw.githubusercontent.com/mastercomfig/hud-db";
const MAX_HUD_CATALOG_CACHE_BYTES: u64 = 16 * 1024 * 1024;
const CURRENT_HUD_UI_VERSION: u32 = 3;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HudTree {
    pub files: BTreeMap<String, Vec<u8>>,
}

pub(crate) fn validate_hud_move_path(path: &str) -> Result<String, ProfileError> {
    let normalized = path.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(ProfileError::Io(format!(
            "HUD move requires a relative path: {path}"
        )));
    }
    let normalized = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    normalize_rel_path(&normalized)
        .map_err(|_| ProfileError::Io(format!("Invalid relative HUD move path: {path}")))
}

impl HudTree {
    pub fn get(&self, path: &str) -> Option<&[u8]> {
        self.files.get(&normalize_hud_rel(path)).map(Vec::as_slice)
    }

    pub fn insert(&mut self, path: impl Into<String>, bytes: Vec<u8>) {
        self.files.insert(normalize_hud_rel(&path.into()), bytes);
    }

    pub fn remove(&mut self, path: &str) -> Option<Vec<u8>> {
        self.files.remove(&normalize_hud_rel(path))
    }

    /// Move one file or a complete directory without overwriting any payload.
    /// Identity is portable (ASCII case insensitive), even on Linux.
    pub fn rename(&mut self, from: &str, to: &str) -> Result<(), ProfileError> {
        let from = validate_hud_move_path(from)?;
        let to = validate_hud_move_path(to)?;
        let source = from.to_ascii_lowercase();
        let target = to.to_ascii_lowercase();
        let contains =
            |root: &str, path: &str| path == root || path.starts_with(&format!("{root}/"));
        if source != target && (contains(&source, &target) || contains(&target, &source)) {
            return Err(ProfileError::Io(format!(
                "HUD move overlaps its source: {from} → {to}"
            )));
        }
        let moving: Vec<_> = self
            .files
            .keys()
            .filter(|path| contains(&source, &path.to_ascii_lowercase()))
            .cloned()
            .collect();
        if moving.is_empty() {
            if self
                .files
                .keys()
                .any(|path| contains(&target, &path.to_ascii_lowercase()))
            {
                // Already in position, but still reject ambiguous portable identity.
                return self.rename(&to, &to);
            }
            return Err(ProfileError::Io(format!("HUD move source is missing: {from} (destination {to}). Reinstall a compatible HUD before retrying.")));
        }
        let mut identities = std::collections::BTreeSet::new();
        let mut destinations = Vec::new();
        if source != target
            && self.files.keys().any(|key| {
                let key = key.to_ascii_lowercase();
                !contains(&source, &key) && (contains(&target, &key) || contains(&key, &target))
            })
        {
            return Err(ProfileError::Io(format!(
                "HUD move destination already exists: {to}"
            )));
        }
        for path in &moving {
            let destination = format!("{to}{}", &path[from.len()..]);
            normalize_rel_path(&destination)?;
            let identity = destination.to_ascii_lowercase();
            if !identities.insert(identity) {
                return Err(ProfileError::Io(format!(
                    "HUD move would overwrite existing content: {destination}"
                )));
            }
            destinations.push(destination);
        }
        for identity in &identities {
            let mut parent = identity.as_str();
            while let Some((prefix, _)) = parent.rsplit_once('/') {
                if identities.contains(prefix) {
                    return Err(ProfileError::Io(format!(
                        "HUD move source has a file/directory collision: {from}"
                    )));
                }
                parent = prefix;
            }
        }
        for (path, destination) in moving.into_iter().zip(destinations) {
            if let Some(bytes) = self.files.remove(&path) {
                self.files.insert(destination, bytes);
            }
        }
        Ok(())
    }

    /// `get` without caring about ASCII case. HUD authors spell `Info.vdf`
    /// and `Resource/UI` however they like; the game does not care and neither
    /// should detection.
    pub fn get_ignore_case(&self, path: &str) -> Option<&[u8]> {
        let wanted = normalize_hud_rel(path);
        self.files
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(&wanted))
            .map(|(_, bytes)| bytes.as_slice())
    }

    /// The root `info.vdf`, however it is capitalized.
    pub fn info_vdf(&self) -> Option<&[u8]> {
        self.get_ignore_case("info.vdf")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedHud {
    pub tree: HudTree,
    pub ui_version: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudCatalogEntry {
    pub id: String,
    pub name: String,
    pub author: String,
    #[serde(default)]
    pub contributors: Vec<String>,
    pub repo: String,
    pub hash: String,
    pub github: bool,
    /// How the app can fetch this HUD's files (derived from `repo`'s host).
    /// `none` means the author's page is the only route.
    #[serde(default)]
    pub install: HudInstallKind,
    pub flags: Vec<String>,
    pub banner: Option<String>,
    /// Full-size screenshot URLs from hud-db's `resources` (image names only).
    #[serde(default)]
    pub screenshots: Vec<String>,
    /// Optional external album page (e.g. Imgur) from hud-db's `social.album`.
    #[serde(default)]
    pub album: Option<String>,
    pub comfig_url: String,
}

/// Where a HUD's archive comes from. hud-db's `repo` is only validated as an
/// https URL: 241 entries are GitHub repos, 26 are direct Dropbox `.7z`
/// links, 27 are GameBanana mod pages whose public API lists the file, and a
/// few are forum threads that link a Dropbox file. The rest have no
/// mechanical route.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HudInstallKind {
    Github,
    Direct,
    Gamebanana,
    Thread,
    #[default]
    None,
}

impl HudInstallKind {
    pub fn from_repo(repo: &str) -> Self {
        if is_github_hud_repo(repo) {
            return Self::Github;
        }
        let lower = repo.trim().to_ascii_lowercase();
        let host = lower
            .strip_prefix("https://")
            .and_then(|rest| rest.split('/').next())
            .unwrap_or("");
        match host {
            "www.dropbox.com" | "dropbox.com" | "dl.dropboxusercontent.com" => Self::Direct,
            "gamebanana.com" | "www.gamebanana.com" if lower.contains("/mods/") => Self::Gamebanana,
            "www.teamfortress.tv" | "teamfortress.tv" => Self::Thread,
            _ => Self::None,
        }
    }

    pub fn installable(self) -> bool {
        !matches!(self, Self::None)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudCatalogCache {
    pub tree_sha: String,
    pub entries: Vec<HudCatalogEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudStatus {
    pub record: HudRecord,
    pub inferred: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudUiState {
    pub installed: Option<HudRecord>,
    pub inferred: bool,
    pub schema_supported: bool,
    pub catalog_hash: Option<String>,
    pub update_available: bool,
}

pub fn is_hud_marker(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("tf/custom/") else {
        return false;
    };
    let Some((_, after)) = rest.split_once('/') else {
        return false;
    };
    after == "info.vdf" || after.starts_with("resource/ui/")
}

/// A complete compatible HUD declares UI version 3 in info.vdf, in any case.
pub fn is_hud_dir(path: &Path) -> bool {
    is_hud_dir_checked(path).unwrap_or(false)
}

fn is_hud_dir_checked(path: &Path) -> Result<bool, ProfileError> {
    let mut found = None;
    for entry in fs::read_dir(path).map_err(|err| ProfileError::Io(err.to_string()))? {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        if !entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case("info.vdf")
        {
            continue;
        }
        if found.is_some() {
            return Err(ProfileError::Io(
                "HUD metadata has conflicting filename casing.".into(),
            ));
        }
        let bytes = read_regular_file_bounded(&entry.path(), 1024 * 1024)?
            .ok_or_else(|| ProfileError::Io("HUD info.vdf exceeds the inspection limit.".into()))?;
        found = Some(is_current_hud_info(&bytes));
    }
    Ok(found.unwrap_or(false))
}

pub(crate) fn is_current_hud_info(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).ok().and_then(parse_ui_version) == Some(CURRENT_HUD_UI_VERSION)
}

pub(crate) fn manifest_hud_packs(manifest: &ProfileManifest) -> Vec<String> {
    manifest
        .hud_roots
        .clone()
        .unwrap_or_else(|| hud_packs(&manifest.files))
}

pub fn hud_packs(files: &[ProfileFile]) -> Vec<String> {
    let mut packs = Vec::new();
    for file in files {
        let Some(pack) = pack_key(&file.path) else {
            continue;
        };
        if !is_hud_marker(&file.path) {
            continue;
        }
        if !packs.contains(&pack) {
            packs.push(pack);
        }
    }
    packs
}

/// A legacy profile may contain multiple HUD trees. Its selected record wins;
/// a sole imported folder can still resolve an older catalog-only record.
/// Multiple roots without a reviewed selection require an explicit choice.
pub(crate) fn selected_hud_pack(manifest: &ProfileManifest) -> Option<String> {
    let packs = manifest_hud_packs(manifest);
    if let Some(selected) = &manifest.hud_selected_root {
        if let Some(pack) = packs
            .iter()
            .find(|pack| pack.eq_ignore_ascii_case(selected))
        {
            return Some(pack.clone());
        }
    }
    if let Some(record) = &manifest.hud {
        if let Some(folder) = manifest_hud_folder_resolved(&manifest.files, &record.id) {
            let key = pack_key(&format!("tf/custom/{folder}"))?;
            if let Some(pack) = packs.iter().find(|pack| pack.eq_ignore_ascii_case(&key)) {
                return Some(pack.clone());
            }
        }
    }
    (packs.len() == 1).then(|| packs[0].clone())
}

/// Extra legacy HUDs remain readable/exportable in the library, but are not
/// projected to TF2 or classified as deleted merely because they are absent.
pub(crate) fn inactive_hud_packs(manifest: &ProfileManifest) -> Vec<String> {
    let selected = selected_hud_pack(manifest);
    manifest_hud_packs(manifest)
        .into_iter()
        .filter(|pack| {
            selected
                .as_ref()
                .is_none_or(|selected| !pack.eq_ignore_ascii_case(selected))
        })
        .collect()
}

/// `inactive_hud_packs` keeps the folder's own spelling; `pack_key` lowercases
/// it on Windows.
pub(crate) fn is_inactive_hud(inactive: &[String], pack: &str) -> bool {
    inactive.iter().any(|name| name.eq_ignore_ascii_case(pack))
}

/// A HUD folder found in `tf/custom/`. `name` is the folder as it is spelled
/// on disk — the lowercased `key` alone is not enough to open it on a
/// case-sensitive filesystem, which is how a stray `RaysHUD` stayed mounted
/// next to a newly installed HUD on Linux.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveHud {
    /// Folder name exactly as it appears in `tf/custom/`, including legacy `-` prefixes.
    pub name: String,
    /// Lowercased literal folder identity used to compare against a manifest.
    pub key: String,
}

/// Every mounted HUD folder in `tf/custom/`, one per on-disk spelling.
/// A leading dash does not disable a Source search root: `foo` and `-foo`
/// can both load. Preserve both entries so replacement handles every tree.
pub fn live_hud_names(tf2_root: &Path) -> Vec<LiveHud> {
    live_hud_names_checked(tf2_root).unwrap_or_default()
}

pub(crate) fn live_hud_names_checked(tf2_root: &Path) -> Result<Vec<LiveHud>, ProfileError> {
    let custom = tf2_root.join("tf").join("custom");
    let meta = match fs::symlink_metadata(&custom) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    };
    if metadata_is_link(&meta) || !meta.is_dir() {
        return Err(ProfileError::Io(
            "The custom folder is linked or unreadable.".into(),
        ));
    }
    validate_dir_within(tf2_root, &custom).map_err(|err| ProfileError::Io(err.to_string()))?;
    let entries = fs::read_dir(&custom).map_err(|err| ProfileError::Io(err.to_string()))?;
    let mut huds: Vec<LiveHud> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || is_stock_custom_pack(&name) {
            continue;
        }
        let meta = fs::symlink_metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if metadata_is_link(&meta) {
            return Err(ProfileError::Io(format!(
                "Cannot inspect linked custom pack {name}."
            )));
        }
        if !meta.is_dir() {
            if !meta.is_file() {
                return Err(ProfileError::Io(format!(
                    "Cannot inspect non-regular custom pack {name}."
                )));
            }
            if name.to_ascii_lowercase().ends_with(".vpk") {
                refuse_hud_vpk(&path, &name, None)?;
            }
            continue;
        }
        validate_dir_within(tf2_root, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if !is_hud_dir_checked(&path)? {
            continue;
        }
        let key = name.to_ascii_lowercase();
        if key.is_empty() {
            continue;
        }
        huds.push(LiveHud { name, key });
    }
    // Stable presentation order; both names retain distinct identities.
    huds.sort_by_key(|hud| hud.name.starts_with('-'));
    Ok(huds)
}

/// Just the identities, deduped, for callers comparing against a manifest.
pub fn live_hud_keys(tf2_root: &Path) -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    for hud in live_hud_names(tf2_root) {
        if !keys.contains(&hud.key) {
            keys.push(hud.key);
        }
    }
    keys
}

pub fn catalog_hud_id(id: &str) -> &str {
    if id.eq_ignore_ascii_case("hypnotize-hud") {
        "hypnotizehud"
    } else {
        id
    }
}

/// The schema file with a HUD's options, from the pinned schema index. A
/// hud-db install is matched by the catalog entry's repository; anything else
/// (an imported folder, or a catalog that is not loaded) by name.
pub fn schema_index_entry_for<'a>(
    index: &'a crate::hud_schema_index::HudSchemaIndex,
    record: &HudRecord,
    catalog: &[HudCatalogEntry],
) -> Option<&'a crate::hud_schema_index::HudSchemaIndexEntry> {
    let repo = (record.source == HudSource::HudDb)
        .then(|| {
            catalog
                .iter()
                .find(|entry| {
                    catalog_hud_id(&entry.id).eq_ignore_ascii_case(catalog_hud_id(&record.id))
                })
                .map(|entry| entry.repo.as_str())
        })
        .flatten();
    index.find(&record.id, repo)
}

pub fn sanitize_hud_id(id: &str) -> Result<String, ProfileError> {
    let id = sanitize_stored_hud_id(id)?;
    if crate::custom_folders::is_reserved_source_folder(&id) {
        return Err(ProfileError::Io(format!(
            "TF2 cannot mount a HUD folder named {id}. Use hud-{id} instead."
        )));
    }
    Ok(id)
}

/// A HUD id names a folder in `tf/custom/`. A version such as `2.0` is fine;
/// `..`, a leading or trailing dot, or a name TF2 would read as a VPK is not.
pub fn hud_id_dots_are_safe(id: &str) -> bool {
    !id.starts_with('.') && !id.ends_with('.') && !id.contains("..") && !id.ends_with(".vpk")
}

/// Legacy profiles stay readable so the explicit folder repair can migrate
/// them. New installation additionally enforces Source's mount-name policy.
pub(crate) fn sanitize_stored_hud_id(id: &str) -> Result<String, ProfileError> {
    let id = id.trim().to_ascii_lowercase();
    if id.is_empty()
        || id.starts_with('-')
        || is_stock_custom_pack(&id)
        || !hud_id_dots_are_safe(&id)
        || id
            .chars()
            .any(|ch| !(ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.')))
    {
        return Err(ProfileError::Io(
            "Give that HUD a valid folder name.".into(),
        ));
    }
    Ok(id)
}

pub fn is_github_hud_repo(repo: &str) -> bool {
    github_repo_parts(repo).is_some()
}

pub fn hud_zip_url(repo: &str, hash: &str) -> Option<String> {
    let (owner, name) = github_repo_parts(repo)?;
    if hash.trim().is_empty() {
        return None;
    }
    Some(format!(
        "https://codeload.github.com/{owner}/{name}/legacy.zip/{hash}"
    ))
}

pub fn github_repo_parts(repo: &str) -> Option<(String, String)> {
    let trimmed = repo.trim().trim_end_matches('/');
    let rest = trimmed.strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let owner = parts.next()?.trim();
    let name = parts.next()?.trim().trim_end_matches(".git");
    if owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((owner.to_string(), name.to_string()))
}

pub fn catalog_entry_from_json(
    id: &str,
    raw: &str,
    tree_sha: &str,
) -> Result<HudCatalogEntry, ProfileError> {
    if tree_sha.len() != 40
        || !tree_sha
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(ProfileError::Io(
            "Invalid hud-db revision for HUD art.".into(),
        ));
    }
    #[derive(Deserialize)]
    struct RawSocial {
        #[serde(default)]
        album: Option<String>,
    }
    #[derive(Deserialize)]
    struct RawHud {
        name: String,
        author: String,
        #[serde(default)]
        contributors: Vec<String>,
        repo: String,
        hash: serde_json::Value,
        #[serde(default)]
        flags: Vec<String>,
        #[serde(default)]
        resources: Vec<String>,
        #[serde(default)]
        social: Option<RawSocial>,
    }
    let parsed: RawHud =
        serde_json::from_str(raw).map_err(|err| ProfileError::Io(err.to_string()))?;
    let repo = parsed.repo.trim().to_string();
    if !repo.starts_with("https://") {
        return Err(ProfileError::Io("HUD catalog links must use HTTPS.".into()));
    }
    let hash = match parsed.hash {
        serde_json::Value::String(text) => text,
        serde_json::Value::Number(number) => number.to_string(),
        _ => String::new(),
    };
    let id = sanitize_hud_id(id)?;
    // `resources` mixes image names with full video URLs — only names are
    // hud-db-hosted webp screenshots.
    // The name is interpolated straight into a URL the frontend loads as an
    // <img>, so it is an allowlist, not a `://` filter: `../` or a `?`/`#`
    // would point the request somewhere else entirely.
    let screenshots: Vec<String> = parsed
        .resources
        .iter()
        .filter(|name| is_safe_screenshot_name(name))
        .map(|name| format!("{RAW_HUD_DB}/{tree_sha}/hud-resources/{id}/{name}.webp"))
        .collect();
    let banner = screenshots.first().cloned();
    let album = parsed
        .social
        .and_then(|social| social.album)
        .filter(|album| album.starts_with("https://"));
    Ok(HudCatalogEntry {
        comfig_url: format!("https://comfig.app/huds/page/{id}/"),
        github: is_github_hud_repo(&repo),
        install: HudInstallKind::from_repo(&repo),
        id,
        name: parsed.name,
        author: parsed.author,
        contributors: parsed.contributors,
        repo,
        hash,
        flags: parsed.flags,
        banner,
        screenshots,
        album,
    })
}

const CATALOG_DIR: &str = "hud-catalog";

pub fn catalog_cache_dir() -> PathBuf {
    execs_data_dir().join(CATALOG_DIR)
}

pub fn catalog_cache_file(dir: &Path) -> PathBuf {
    // v4: entries carry upstream contributor attribution; reload old caches.
    dir.join("catalog-v4.json")
}

pub fn load_catalog_cache_from(dir: &Path) -> Option<HudCatalogCache> {
    let bytes =
        read_regular_file_bounded(&catalog_cache_file(dir), MAX_HUD_CATALOG_CACHE_BYTES).ok()??;
    serde_json::from_slice(&bytes).ok()
}

pub fn save_catalog_cache_to(dir: &Path, cache: &HudCatalogCache) -> Result<(), ProfileError> {
    fs::create_dir_all(dir).map_err(|err| ProfileError::Io(err.to_string()))?;
    let json =
        serde_json::to_string_pretty(cache).map_err(|err| ProfileError::Io(err.to_string()))?;
    let bytes = format!("{json}\n").into_bytes();
    if bytes.len() as u64 > MAX_HUD_CATALOG_CACHE_BYTES {
        return Err(ProfileError::Io(
            "The HUD catalog is too large to cache.".into(),
        ));
    }
    crate::hash::write_atomic(&catalog_cache_file(dir), &bytes)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

/// Ceilings on a HUD zip. The bytes come from a `codeload.github.com` URL
/// whose owner/repo/commit all come from hud-db JSON, and the whole archive is
/// held in memory while it is extracted, so without a ceiling a zip bomb or a
/// merely enormous repo takes the app down.
const MAX_HUD_ENTRIES: usize = 20_000;
const MAX_HUD_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_HUD_TOTAL_BYTES: u64 = 512 * 1024 * 1024;

pub(crate) const HUD_LIMITS: ArchiveLimits =
    ArchiveLimits::new(MAX_HUD_ENTRIES, MAX_HUD_ENTRY_BYTES, MAX_HUD_TOTAL_BYTES);

/// A HUD from a folder on disk (an extracted download, or one the user
/// built), read under the same caps as an archive and with the same
/// wrapper-folder stripping. `sound.cache`, VCS metadata and OS junk are
/// left behind.
pub fn hud_tree_from_dir(dir: &Path) -> Result<ExtractedHud, ProfileError> {
    finish_extracted(read_dir_entries(dir, HUD_LIMITS)?)
}

/// A folder name for a HUD imported from the user's own files, from the
/// archive or folder it came from: lowercased, invalid characters folded to
/// dashes, archive extensions dropped, never empty or leading-dash.
pub fn hud_id_from_name(name: &str) -> String {
    let stem = name
        .trim()
        .trim_end_matches(".zip")
        .trim_end_matches(".7z")
        .trim_end_matches(".rar")
        .trim_end_matches(".ZIP")
        .trim_end_matches(".7Z")
        .trim_end_matches(".RAR");
    let mut id = String::new();
    let mut last_dash = true;
    for ch in stem.chars() {
        let ch = ch.to_ascii_lowercase();
        if ch.is_ascii_alphanumeric() || ch == '_' {
            id.push(ch);
            last_dash = false;
        } else if !last_dash {
            id.push('-');
            last_dash = true;
        }
    }
    let id = id.trim_matches('-').to_string();
    if id.is_empty() {
        "custom-hud".to_string()
    } else if crate::custom_folders::is_reserved_source_folder(&id) {
        format!("hud-{id}")
    } else {
        id
    }
}

/// A HUD archive of whatever kind the host handed back: zip (GitHub,
/// GameBanana), 7z (every Dropbox entry) — sniffed by magic, never by the
/// URL's extension. The shared reader also recognizes supported RAR bytes.
pub fn extract_hud_archive(bytes: &[u8]) -> Result<ExtractedHud, ProfileError> {
    finish_extracted(extract_archive(bytes, HUD_LIMITS)?)
}

fn finish_extracted(raw: Vec<(String, Vec<u8>)>) -> Result<ExtractedHud, ProfileError> {
    let stripped = strip_wrapper_folder(raw)?;
    let mut tree = HudTree::default();
    for (path, data) in stripped {
        if path
            .rsplit('.')
            .next()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cfg"))
        {
            validate_imported_cfg(&format!("tf/custom/imported-hud/{path}"), &data)?;
        }
        tree.insert(path, data);
    }
    validate_hud_info(&tree)?;
    Ok(ExtractedHud {
        tree,
        ui_version: Some(CURRENT_HUD_UI_VERSION),
    })
}

/// The refusal for an archive or folder with no `info.vdf`: not a HUD at all,
/// which is how an ordinary mod picked in the HUD pane ends up.
pub const NO_HUD_FOUND: &str = "No HUD folder was found (missing info.vdf). Choose a complete HUD download or its extracted HUD folder.";

fn validate_hud_info(tree: &HudTree) -> Result<(), ProfileError> {
    let info = tree
        .info_vdf()
        .ok_or_else(|| ProfileError::Io(NO_HUD_FOUND.into()))?;
    match outdated_hud_info(info) {
        None => Ok(()),
        Some(reason) => Err(ProfileError::Io(format!(
            "{reason} Your current HUD has not changed."
        ))),
    }
}

/// The refusal for an `info.vdf` that declares a UI version other than the
/// current one. `None` when it declares the current version or none at all,
/// which is how an `info.vdf` that is not HUD metadata reads.
pub(crate) fn other_ui_version_reason(info: &[u8]) -> Option<String> {
    let version = std::str::from_utf8(info).ok().and_then(parse_ui_version)?;
    (version != CURRENT_HUD_UI_VERSION).then(|| format!(
        "This HUD declares UI version {version}; TF2 requires {CURRENT_HUD_UI_VERSION}. Get an updated copy from the author."
    ))
}

/// Why an `info.vdf` does not describe a HUD TF2 will load, or `None` when it
/// declares the current UI version.
pub(crate) fn outdated_hud_info(info: &[u8]) -> Option<String> {
    match std::str::from_utf8(info).ok().and_then(parse_ui_version) {
        Some(CURRENT_HUD_UI_VERSION) => None,
        Some(_) => other_ui_version_reason(info),
        None => Some(
            "This HUD's info.vdf is invalid or has no ui_version. Get a complete, updated copy from the author.".into(),
        ),
    }
}

pub fn extract_hud_zip(bytes: &[u8]) -> Result<ExtractedHud, ProfileError> {
    finish_extracted(extract_zip(bytes, HUD_LIMITS)?)
}

/// `index` is the schema index built into the app, so the state always
/// knows whether the installed HUD has options, without a request.
pub fn hud_ui_state(
    manifest: &ProfileManifest,
    catalog: &[HudCatalogEntry],
    index: &crate::hud_schema_index::HudSchemaIndex,
) -> HudUiState {
    let status = resolve_hud(manifest);
    let installed = status.as_ref().map(|item| item.record.clone());
    let inferred = status.as_ref().is_some_and(|item| item.inferred);
    let id = installed.as_ref().map(|hud| hud.id.as_str());
    let catalog_hash = id.and_then(|id| {
        catalog
            .iter()
            .find(|entry| catalog_hud_id(&entry.id).eq_ignore_ascii_case(catalog_hud_id(id)))
            .map(|entry| entry.hash.clone())
    });
    let update_available = match (&installed, &catalog_hash) {
        (Some(record), Some(hash)) => {
            record.source == HudSource::HudDb
                && record
                    .hash
                    .as_deref()
                    .is_some_and(|current| current != hash)
        }
        _ => false,
    };
    let schema_supported = installed
        .as_ref()
        .is_some_and(|record| schema_index_entry_for(index, record, catalog).is_some());
    HudUiState {
        schema_supported,
        installed,
        inferred,
        catalog_hash,
        update_available,
    }
}

pub fn resolve_hud(manifest: &ProfileManifest) -> Option<HudStatus> {
    if let Some(record) = &manifest.hud {
        return Some(HudStatus {
            record: record.clone(),
            inferred: false,
        });
    }
    Some(HudStatus {
        record: HudRecord {
            id: selected_hud_pack(manifest)?.to_ascii_lowercase(),
            hash: None,
            source: HudSource::Local,
            options: BTreeMap::new(),
            files_sha256: None,
        },
        inferred: true,
    })
}

pub fn install_hud_pack(
    tf2_root: &Path,
    profile_id: &str,
    tree: &HudTree,
    record: HudRecord,
) -> Result<ProfileDetail, ProfileError> {
    install_hud_pack_with_cfgs_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        tree,
        record,
        &[],
        live_process_names(),
    )
}

/// Install a prepared HUD tree and its schema-generated cfg files as one
/// payload/metadata/live transaction. The matching autoexec lines are derived
/// from `cfg_writes`, so a caller cannot inject an arbitrary exec target.
pub fn install_hud_pack_with_cfgs(
    tf2_root: &Path,
    profile_id: &str,
    tree: &HudTree,
    record: HudRecord,
    cfg_writes: &[(String, Vec<u8>)],
) -> Result<ProfileDetail, ProfileError> {
    install_hud_pack_with_cfgs_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        tree,
        record,
        cfg_writes,
        live_process_names(),
    )
}

pub fn install_hud_pack_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    tree: &HudTree,
    record: HudRecord,
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    install_hud_pack_with_cfgs_to(
        profiles_dir,
        tf2_root,
        profile_id,
        tree,
        record,
        &[],
        running_names,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn install_hud_pack_with_cfgs_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    tree: &HudTree,
    record: HudRecord,
    cfg_writes: &[(String, Vec<u8>)],
    running_names: I,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    install_hud_pack_with_cfgs_checked_to(
        profiles_dir,
        tf2_root,
        profile_id,
        tree,
        record,
        cfg_writes,
        running_names,
        None,
    )
}

/// Where an install puts one of a HUD's files.
pub(crate) fn installed_hud_path(id: &str, rel: &str) -> Result<String, ProfileError> {
    let path = normalize_rel_path(&format!("tf/custom/{id}/{rel}"))?;
    if !is_file_safe_rel_path(&path) {
        return Err(ProfileError::ForbiddenPath(path));
    }
    Ok(path)
}

/// With `precommit`, the files are the player's own rather than a fresh
/// download, so no digest is kept that would let them go without a copy.
#[allow(clippy::too_many_arguments)]
pub(crate) fn install_hud_pack_with_cfgs_checked_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    tree: &HudTree,
    record: HudRecord,
    cfg_writes: &[(String, Vec<u8>)],
    running_names: I,
    precommit: Option<&dyn Fn() -> Result<(), ProfileError>>,
) -> Result<ProfileDetail, ProfileError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let running: Vec<String> = running_names
        .into_iter()
        .map(|name| name.as_ref().to_string())
        .collect();
    crate::hud_replaced::forget(profiles_dir);
    refuse_if_running_among(&running).map_err(ProfileError::from)?;
    let id = sanitize_hud_id(&record.id)?;
    validate_hud_info(tree)?;
    // Every destination is checked before the old HUD is touched: a bad entry
    // name must fail here, not after the previous HUD is already gone.
    let mut batch: Vec<(String, FileSource<'_>)> = Vec::with_capacity(tree.files.len());
    for (rel, bytes) in &tree.files {
        batch.push((installed_hud_path(&id, rel)?, FileSource::Bytes(bytes)));
    }

    let manifest = load_manifest(profiles_dir, profile_id)?;
    refuse_profile_hud_vpks(profiles_dir, &manifest)?;
    let previous = manifest_hud_packs(&manifest);
    let is_target = |pack: &String| pack.eq_ignore_ascii_case(&id);
    let targets_mod = manifest.mods.iter().any(|record| is_target(&record.pack));
    let targets_pack = manifest
        .files
        .iter()
        .any(|file| pack_key(&file.path).is_some_and(|pack| is_target(&pack)));
    let targets_own_hud = previous.iter().any(is_target)
        || manifest.hud.as_ref().is_some_and(|hud| is_target(&hud.id));
    // An unfinished or outdated HUD folder is still replaced.
    let looks_like_hud = hud_packs(&manifest.files).iter().any(is_target);
    if !targets_own_hud && (targets_mod || (targets_pack && !looks_like_hud)) {
        return Err(ProfileError::Io(format!(
            "A mod on this profile already uses the folder {id}. Remove the mod before installing this HUD."
        )));
    }
    let mut exec_stems = Vec::with_capacity(cfg_writes.len());
    for (rel, bytes) in cfg_writes {
        let path = normalize_rel_path(rel)?;
        if !is_managed_hud_cfg(&path) {
            return Err(ProfileError::ForbiddenPath(path));
        }
        validate_imported_cfg(&path, bytes)?;
        let stem = Path::new(&path)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .ok_or(ProfileError::InvalidPath)?;
        exec_stems.push(stem.to_string());
        batch.push((path, FileSource::Bytes(bytes)));
    }
    exec_stems.sort();
    exec_stems.dedup();
    let autoexec =
        prepare_hud_autoexec_update(profiles_dir, tf2_root, profile_id, &manifest, &exec_stems)?;
    if let Some((path, bytes)) = &autoexec {
        batch.push((path.clone(), FileSource::Bytes(bytes)));
    }
    let mut remove: Vec<String> = manifest
        .files
        .iter()
        .filter(|file| {
            pack_key(&file.path)
                .is_some_and(|pack| previous.iter().any(|hud| hud.eq_ignore_ascii_case(&pack)))
        })
        .map(|file| file.path.clone())
        .collect();
    // The previous HUD's option cfgs mean nothing to the new files. Callers
    // that apply options write the new set right after this returns.
    remove.extend(
        manifest
            .files
            .iter()
            .filter(|file| is_managed_hud_cfg(&file.path))
            .map(|file| file.path.clone()),
    );
    remove.sort();
    remove.dedup();

    let active = load_library_from(profiles_dir, Some(tf2_root))?
        .active_profile_id
        .as_deref()
        == Some(profile_id);
    // Preserve unowned or changed HUD trees beneath the reserved container.
    // Exact owned trees use the library recovery copy and transaction instead
    // of leaving another complete copy in TF2. A top-level `-name` still mounts.
    // Stray and differently-cased roots still rename to keep destinations clear.
    let live_renames = if active {
        plan_live_hud_renames(tf2_root, std::slice::from_ref(&id))?
    } else {
        Vec::new()
    };
    let live_huds = if active {
        LiveHuds::read(tf2_root, &manifest, &live_renames)?
    } else {
        LiveHuds::Elsewhere
    };
    let LiveHudReplacementPlan {
        renames: live_renames,
        owned: mut settled,
    } = partition_owned_live_huds(
        profiles_dir,
        tf2_root,
        &manifest,
        live_renames,
        Some((&id, tree)),
    )?;

    let cfg_paths: Vec<String> = batch
        .iter()
        .map(|(path, _)| path.clone())
        .chain(remove.iter().cloned())
        .collect();
    ownership::require_unchanged_live_cfgs(profiles_dir, tf2_root, &manifest, &cfg_paths)?;
    let mut saved = ownership::preserve_library_hud_originals(
        profiles_dir,
        tf2_root,
        &manifest,
        &previous,
        &live_renames,
    )?;
    settled.extend(saved.settled.take());
    let recheck = || {
        if let Some(precommit) = precommit {
            precommit()?;
        }
        require_huds_unchanged(&settled)?;
        ownership::require_unchanged_live_cfgs(profiles_dir, tf2_root, &manifest, &cfg_paths)?;
        Ok(())
    };

    let reviewed = precommit.is_some();
    let written: BTreeSet<&str> = batch.iter().map(|(path, _)| path.as_str()).collect();
    let mut stored = record;
    stored.id = id.clone();
    let changed = mutate_profile_files_with_live_renames_checked_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &batch,
        &remove,
        &live_renames,
        &running,
        move |manifest| {
            // A folder the player chose in a review can hold their edits, and
            // an outdated one that was there before can hold their files.
            let only_installed = manifest
                .files
                .iter()
                .filter(|file| is_installed_hud_file(&file.path, &id))
                .all(|file| written.contains(file.path.as_str()));
            stored.files_sha256 =
                (!reviewed && only_installed).then(|| hud_files_digest(manifest, &id));
            manifest.hud = Some(stored);
            manifest.hud_roots = Some(vec![id.clone()]);
            manifest.hud_selected_root = Some(id.clone());
            manifest.hud_review_pending = false;
            manifest.mods.retain(|record| {
                !previous
                    .iter()
                    .any(|pack| pack.eq_ignore_ascii_case(&record.pack))
            });
            Ok(())
        },
        Some(&recheck),
    )?;
    let now = changed.hud.as_ref().map(|hud| hud.id.as_str());
    crate::hud_replaced::remember(
        (profiles_dir, tf2_root),
        &manifest,
        now,
        &live_huds,
        &live_renames,
        &saved,
    );

    if active {
        for path in &remove {
            prune_empty_parents(&live_path(tf2_root, path), tf2_root);
        }
    }
    detail_from_manifest(profiles_dir, &changed)
}

/// Return a profile to TF2's own HUD. This is HUD install without a new HUD:
/// the profile's HUD folders (every root of a legacy multi-HUD profile), its
/// managed option cfgs and their autoexec exec lines leave the profile in one
/// recoverable transaction, and the HUD record clears. On the active profile,
/// exact owned HUD files leave the live surface; the library keeps a recovery
/// copy unless the catalog can bring the same HUD back or another copy already
/// holds the same files. Trees with untracked or changed files move beneath the
/// backup container intact, and are the only copy when every saved file is in
/// them unchanged. No earlier HUD is
/// reactivated. Other packs, cfg settings and preload selections stay as they
/// are.
pub fn return_to_stock_hud_to<I, S>(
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
    crate::hud_replaced::forget(profiles_dir);
    refuse_if_running_among(&running).map_err(ProfileError::from)?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    refuse_profile_hud_vpks(profiles_dir, &manifest)?;
    let previous = manifest_hud_packs(&manifest);
    let mut remove: Vec<String> = manifest
        .files
        .iter()
        .filter(|file| {
            is_managed_hud_cfg(&file.path)
                || pack_key(&file.path)
                    .is_some_and(|pack| previous.iter().any(|hud| hud.eq_ignore_ascii_case(&pack)))
        })
        .map(|file| file.path.clone())
        .collect();
    remove.sort();
    remove.dedup();
    let autoexec = prepare_hud_autoexec_update(profiles_dir, tf2_root, profile_id, &manifest, &[])?;
    let active = load_library_from(profiles_dir, Some(tf2_root))?
        .active_profile_id
        .as_deref()
        == Some(profile_id);
    let live_renames = if active {
        plan_live_hud_renames(tf2_root, &[])?
    } else {
        Vec::new()
    };
    let live_huds = if active {
        LiveHuds::read(tf2_root, &manifest, &live_renames)?
    } else {
        LiveHuds::Elsewhere
    };
    let LiveHudReplacementPlan {
        renames: live_renames,
        owned: mut settled,
    } = partition_owned_live_huds(profiles_dir, tf2_root, &manifest, live_renames, None)?;
    if manifest.hud.is_none()
        && previous.is_empty()
        && remove.is_empty()
        && autoexec.is_none()
        && live_renames.is_empty()
    {
        crate::hud_replaced::remember(
            (profiles_dir, tf2_root),
            &manifest,
            None,
            &live_huds,
            &live_renames,
            &crate::hud_backups::SavedHud::default(),
        );
        return detail_from_manifest(profiles_dir, &manifest);
    }

    let batch: Vec<(String, FileSource<'_>)> = autoexec
        .iter()
        .map(|(path, bytes)| (path.clone(), FileSource::Bytes(bytes)))
        .collect();
    let cfg_paths: Vec<String> = batch
        .iter()
        .map(|(path, _)| path.clone())
        .chain(remove.iter().cloned())
        .collect();
    ownership::require_unchanged_live_cfgs(profiles_dir, tf2_root, &manifest, &cfg_paths)?;
    let mut saved = ownership::preserve_library_hud_originals(
        profiles_dir,
        tf2_root,
        &manifest,
        &previous,
        &live_renames,
    )?;
    settled.extend(saved.settled.take());
    let recheck = || {
        require_huds_unchanged(&settled)?;
        ownership::require_unchanged_live_cfgs(profiles_dir, tf2_root, &manifest, &cfg_paths)
    };
    let changed = mutate_profile_files_with_live_renames_checked_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &batch,
        &remove,
        &live_renames,
        &running,
        |manifest| {
            manifest.hud = None;
            manifest.hud_roots = Some(Vec::new());
            manifest.hud_selected_root = None;
            manifest.hud_review_pending = false;
            manifest.mods.retain(|record| {
                !previous
                    .iter()
                    .any(|pack| pack.eq_ignore_ascii_case(&record.pack))
            });
            Ok(())
        },
        Some(&recheck),
    )?;
    crate::hud_replaced::remember(
        (profiles_dir, tf2_root),
        &manifest,
        None,
        &live_huds,
        &live_renames,
        &saved,
    );
    if active {
        for path in &remove {
            prune_empty_parents(&live_path(tf2_root, path), tf2_root);
        }
    }
    detail_from_manifest(profiles_dir, &changed)
}

pub fn match_hud_catalog(
    tf2_root: &Path,
    profile_id: &str,
    id: &str,
    hash: Option<String>,
) -> Result<ProfileDetail, ProfileError> {
    match_hud_catalog_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        id,
        hash,
        live_process_names(),
    )
}

pub fn match_hud_catalog_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    id: &str,
    hash: Option<String>,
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
    let id = sanitize_hud_id(id)?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let options = manifest
        .hud
        .as_ref()
        .map(|hud| hud.options.clone())
        .unwrap_or_default();
    let stored = HudRecord {
        id: id.clone(),
        hash,
        source: HudSource::HudDb,
        options,
        files_sha256: None,
    };

    let current_id = resolve_hud(&manifest).map(|status| status.record.id);
    let folder = current_id
        .as_deref()
        .and_then(|current| manifest_hud_folder_resolved(&manifest.files, current));
    let Some(folder) = folder else {
        let mut manifest = manifest;
        manifest.hud = Some(stored);
        save_manifest(profiles_dir, tf2_root, &manifest, &running)?;
        return profile_detail_fallback(profiles_dir, tf2_root, profile_id);
    };

    // Case-only differences are already a single portable identity, and the
    // manifest spelling is needed on case-sensitive filesystems. A genuinely
    // different imported folder, however, would become unreachable as soon as
    // its record changes to the catalog id. Rename that tree in the same
    // journaled mutation as the record so options, export, switch, and update
    // all continue from one identity.
    if folder.eq_ignore_ascii_case(&id) {
        let mut manifest = manifest;
        manifest.hud = Some(stored);
        save_manifest(profiles_dir, tf2_root, &manifest, &running)?;
        return profile_detail_fallback(profiles_dir, tf2_root, profile_id);
    }

    if manifest
        .files
        .iter()
        .any(|file| pack_key(&file.path).is_some_and(|pack| pack.eq_ignore_ascii_case(&id)))
    {
        return Err(ProfileError::Io(format!(
            "Cannot match this HUD because tf/custom/{id} already belongs to another custom pack. Rename or remove that pack first."
        )));
    }

    let tree = load_hud_tree_from_manifest(profiles_dir, profile_id, &manifest, &folder)?;
    let mut owned_puts = Vec::with_capacity(tree.files.len());
    for (rel, bytes) in tree.files {
        let path = normalize_rel_path(&format!("tf/custom/{id}/{rel}"))?;
        if !is_file_safe_rel_path(&path) {
            return Err(ProfileError::ForbiddenPath(path));
        }
        owned_puts.push((path, bytes));
    }
    let puts: Vec<(String, FileSource<'_>)> = owned_puts
        .iter()
        .map(|(path, bytes)| (path.clone(), FileSource::Bytes(bytes)))
        .collect();
    let remove: Vec<String> = manifest
        .files
        .iter()
        .filter(|file| hud_file_rel(&file.path, &folder).is_some())
        .map(|file| file.path.clone())
        .collect();
    let active = load_library_from(profiles_dir, Some(tf2_root))?
        .active_profile_id
        .as_deref()
        == Some(profile_id);
    let live_renames = if active {
        plan_live_hud_renames(tf2_root, std::slice::from_ref(&id))?
    } else {
        Vec::new()
    };
    let manifest = mutate_profile_files_with_live_renames_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &remove,
        &live_renames,
        &running,
        move |manifest| {
            manifest.hud = Some(stored);
            if let Some(roots) = &mut manifest.hud_roots {
                for root in roots {
                    if root.eq_ignore_ascii_case(&folder) {
                        *root = id.clone();
                    }
                }
            }
            manifest.hud_selected_root = Some(id.clone());
            Ok(())
        },
    )?;
    if active {
        for path in &remove {
            prune_empty_parents(&live_path(tf2_root, path), tf2_root);
        }
    }
    detail_from_manifest(profiles_dir, &manifest)
}

pub fn load_hud_tree_from_profile(
    profiles_dir: &Path,
    profile_id: &str,
    hud_id: &str,
) -> Result<HudTree, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let folder =
        manifest_hud_folder_resolved(&manifest.files, hud_id).unwrap_or_else(|| hud_id.to_string());
    load_hud_tree_from_manifest(profiles_dir, profile_id, &manifest, &folder)
}

fn load_hud_tree_from_manifest(
    profiles_dir: &Path,
    profile_id: &str,
    manifest: &ProfileManifest,
    folder: &str,
) -> Result<HudTree, ProfileError> {
    load_hud_tree_from_manifest_with_limit(
        profiles_dir,
        profile_id,
        manifest,
        folder,
        MAX_HUD_TOTAL_BYTES,
        None,
    )
}

/// The profile's HUD options as the pane shows them: each control checked
/// against the installed HUD's files. Reads the library only. The check needs
/// the contents of the files the schema edits and just the names of the rest,
/// so a HUD's fonts and materials are not read to list its options.
pub fn hud_schema_view_to(
    profiles_dir: &Path,
    profile_id: &str,
    schema: &crate::hud_apply::HudSchema,
) -> Result<crate::hud_apply::HudSchemaView, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let status = resolve_hud(&manifest)
        .ok_or_else(|| ProfileError::Io("Install a HUD before loading its options.".into()))?;
    let folder = manifest_hud_folder_resolved(&manifest.files, &status.record.id)
        .unwrap_or_else(|| status.record.id.clone());
    let edited = crate::hud_apply::referenced_hud_files(schema);
    let tree = load_hud_tree_from_manifest_with_limit(
        profiles_dir,
        profile_id,
        &manifest,
        &folder,
        MAX_HUD_TOTAL_BYTES,
        Some(&edited),
    )?;
    Ok(crate::hud_apply::schema_view_for_hud(schema, &tree))
}

pub fn hud_schema_view(
    profile_id: &str,
    schema: &crate::hud_apply::HudSchema,
) -> Result<crate::hud_apply::HudSchemaView, ProfileError> {
    hud_schema_view_to(&profiles_dir(), profile_id, schema)
}

fn load_hud_tree_from_manifest_with_limit(
    profiles_dir: &Path,
    profile_id: &str,
    manifest: &ProfileManifest,
    folder: &str,
    byte_limit: u64,
    // When set, only these files (lowercased HUD-relative paths) are read;
    // every other file is present by name with no contents.
    only_contents_of: Option<&std::collections::BTreeSet<String>>,
) -> Result<HudTree, ProfileError> {
    let mut tree = HudTree::default();
    let mut total = 0u64;
    for file in &manifest.files {
        let Some(rel) = hud_file_rel(&file.path, folder) else {
            continue;
        };
        if tree.files.len() >= MAX_HUD_ENTRIES {
            return Err(ProfileError::Io(format!(
                "That profile's HUD has more than {MAX_HUD_ENTRIES} files and cannot be edited safely."
            )));
        }
        if only_contents_of
            .is_some_and(|wanted| !wanted.contains(&normalize_hud_rel(rel).to_ascii_lowercase()))
        {
            tree.insert(rel, Vec::new());
            continue;
        }
        let source = exclusive_file_path(profiles_dir, profile_id, &file.path);
        let remaining = byte_limit.saturating_sub(total);
        let read_cap = remaining.min(MAX_HUD_ENTRY_BYTES);
        let Some(bytes) = read_regular_file_bounded_within(profiles_dir, &source, read_cap)? else {
            if remaining < MAX_HUD_ENTRY_BYTES {
                return Err(ProfileError::Io(format!(
                    "That profile's HUD is larger than {} MiB and cannot be edited safely.",
                    MAX_HUD_TOTAL_BYTES / (1024 * 1024)
                )));
            }
            return Err(ProfileError::Io(format!(
                "{} is larger than {} MiB and cannot be edited safely.",
                file.path,
                MAX_HUD_ENTRY_BYTES / (1024 * 1024)
            )));
        };
        total = total
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| ProfileError::Io("That profile's HUD is too large to edit.".into()))?;
        if total > byte_limit {
            return Err(ProfileError::Io(
                "That profile's HUD is too large to edit.".into(),
            ));
        }
        tree.insert(rel, bytes);
    }
    if tree.files.is_empty() {
        return Err(ProfileError::Io(
            "That profile has no HUD files to edit.".into(),
        ));
    }
    Ok(tree)
}

/// `rel` inside the HUD folder when `path` belongs to the HUD `hud_id`,
/// matched by identity rather than spelling: the id is lowercased but a
/// manifest keeps the folder as it was on disk (`tf/custom/RaysHUD/...` after
/// an absorb), and a case-sensitive prefix strip saw zero files there.
pub(crate) fn hud_file_rel<'a>(path: &'a str, hud_id: &str) -> Option<&'a str> {
    if !pack_key(path)?.eq_ignore_ascii_case(hud_id) {
        return None;
    }
    let rest = path.strip_prefix("tf/custom/")?;
    let (_, rel) = rest.split_once('/')?;
    (!rel.is_empty()).then_some(rel)
}

/// The folder name the manifest uses for the HUD `hud_id`, as spelled in its
/// paths. `None` when the profile carries no files for that HUD.
pub fn manifest_hud_folder(files: &[ProfileFile], hud_id: &str) -> Option<String> {
    files.iter().find_map(|file| {
        if !pack_key(&file.path)?.eq_ignore_ascii_case(hud_id) {
            return None;
        }
        let rest = file.path.strip_prefix("tf/custom/")?;
        Some(rest.split('/').next()?.to_string())
    })
}

/// Resolve old manifests whose catalog record was saved without renaming the
/// sole imported HUD folder. Exact identity wins; the fallback is deliberately
/// limited to one HUD so an ambiguous profile is never edited by guesswork.
fn manifest_hud_folder_resolved(files: &[ProfileFile], hud_id: &str) -> Option<String> {
    if let Some(folder) = manifest_hud_folder(files, hud_id) {
        return Some(folder);
    }
    let mut folders = Vec::<(String, String)>::new();
    for file in files {
        if !is_hud_marker(&file.path) {
            continue;
        }
        let rest = file.path.strip_prefix("tf/custom/")?;
        let folder = rest.split('/').next()?;
        let identity = folder;
        if !folders
            .iter()
            .any(|(known, _)| known.eq_ignore_ascii_case(identity))
        {
            folders.push((identity.to_string(), folder.to_string()));
        }
    }
    (folders.len() == 1).then(|| folders.remove(0).1)
}

pub fn write_hud_tree_files_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    hud_id: &str,
    tree: &HudTree,
    cfg_writes: &[(String, Vec<u8>)],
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
    let mut last = None;
    for (rel, bytes) in &tree.files {
        let dest = format!("tf/custom/{hud_id}/{rel}");
        last = Some(write_owned_file_to(
            profiles_dir,
            tf2_root,
            profile_id,
            &dest,
            bytes,
            &running,
            crate::apply::WriteOwnedOptions::default(),
        )?);
    }
    for (rel, bytes) in cfg_writes {
        last = Some(write_owned_file_to(
            profiles_dir,
            tf2_root,
            profile_id,
            rel,
            bytes,
            &running,
            crate::apply::WriteOwnedOptions::default(),
        )?);
    }
    last.ok_or_else(|| ProfileError::Io("No HUD files to write.".into()))
}

/// A HUD that its author changed was installed with the profile's options:
/// taking one of them back gives the author's new files.
pub fn hud_installed_with_options(
    profile_id: &str,
    hud_id: &str,
    options: &BTreeMap<String, String>,
    shipped: &HudTree,
    installed: &HudTree,
) {
    let profile = crate::profile::profile_dir(&profiles_dir(), profile_id);
    let shipped = (shipped, &BTreeMap::new());
    let now = (installed, options);
    crate::hud_originals::options_saved(&profile, hud_id, now, shipped, now);
}

pub fn apply_schema_options(
    tf2_root: &Path,
    profile_id: &str,
    schema: &crate::hud_apply::HudSchema,
    options: BTreeMap<String, String>,
) -> Result<ProfileDetail, ProfileError> {
    apply_schema_options_to(
        &profiles_dir(),
        tf2_root,
        profile_id,
        schema,
        options,
        live_process_names(),
    )
}

pub fn apply_schema_options_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    schema: &crate::hud_apply::HudSchema,
    mut options: BTreeMap<String, String>,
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
    let status = resolve_hud(&manifest)
        .ok_or_else(|| ProfileError::Io("Install a HUD before saving options.".into()))?;
    if manifest.hud.is_none() {
        return Err(ProfileError::Io(
            "Install a HUD before saving options.".into(),
        ));
    }
    let folder = manifest_hud_folder_resolved(&manifest.files, &status.record.id)
        .unwrap_or_else(|| status.record.id.clone());
    let replaced = load_hud_tree_from_manifest(profiles_dir, profile_id, &manifest, &folder)?;
    // The options that do not fit these files are the ones the pane showed as
    // unavailable: their saved values stay, and they are not applied.
    let blocked = crate::hud_apply::unavailable_controls(schema, &replaced);
    crate::hud_schema_compat::preserve_blocked_options(
        schema,
        &blocked,
        &status.record.options,
        &mut options,
    )?;
    crate::hud_apply::normalize_numeric_options(schema, &blocked, &mut options);
    // Write back into the folder the manifest already spells, not the
    // lowercased id: `RaysHUD/` and `rayshud/` are two entries on disk on
    // Linux and two manifest paths everywhere.
    let layer = crate::apply::cfg_layer_from_manifest(profiles_dir, &manifest)?;
    let (hud_id, saved) = (status.record.id, status.record.options);
    let profile = crate::profile::profile_dir(profiles_dir, profile_id);
    let (before, held) =
        crate::hud_originals::before_options(&profile, &hud_id, (&replaced, &saved))
            .unwrap_or_else(|| (replaced.clone(), saved.clone()));
    let mut tree = before.clone();
    let applied = crate::hud_apply::change_hud_options(
        &mut tree, schema, &hud_id, &options, &held, layer, &blocked,
    )?;
    let autoexec = prepare_hud_autoexec_update(
        profiles_dir,
        tf2_root,
        profile_id,
        &manifest,
        &applied.exec_stems,
    )?;

    // Replace the whole HUD tree, every managed option cfg, its autoexec
    // projection, and the option record in one recoverable commit. This also
    // removes files that a FolderSwap option deleted from the in-memory tree.
    let mut remove: Vec<String> = manifest
        .files
        .iter()
        .filter(|file| {
            hud_file_rel(&file.path, &folder).is_some() || is_managed_hud_cfg(&file.path)
        })
        .map(|file| file.path.clone())
        .collect();
    remove.sort();
    remove.dedup();

    let mut puts: Vec<(String, FileSource<'_>)> = Vec::with_capacity(
        tree.files.len() + applied.cfg_writes.len() + usize::from(autoexec.is_some()),
    );
    for (rel, bytes) in &tree.files {
        let path = normalize_rel_path(&format!("tf/custom/{folder}/{rel}"))?;
        if !is_file_safe_rel_path(&path) {
            return Err(ProfileError::ForbiddenPath(path));
        }
        puts.push((path, FileSource::Bytes(bytes)));
    }
    for (rel, bytes) in &applied.cfg_writes {
        let path = normalize_rel_path(rel)?;
        if !is_managed_hud_cfg(&path) {
            return Err(ProfileError::ForbiddenPath(path));
        }
        validate_imported_cfg(&path, bytes)?;
        puts.push((path, FileSource::Bytes(bytes)));
    }
    if let Some((path, bytes)) = &autoexec {
        puts.push((path.clone(), FileSource::Bytes(bytes)));
    }

    let record_options = options.clone();
    let manifest = mutate_profile_files_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &puts,
        &remove,
        ProfileLiveProjection::MirrorIfActive,
        &running,
        move |manifest| {
            let Some(hud) = manifest.hud.as_mut() else {
                return Err(ProfileError::Io(
                    "Install a HUD before saving options.".into(),
                ));
            };
            hud.options = record_options;
            Ok(())
        },
    )?;
    crate::hud_originals::options_saved(
        &profile,
        &hud_id,
        (&replaced, &saved),
        (&before, &held),
        (&tree, &options),
    );
    let active = load_library_from(profiles_dir, Some(tf2_root))?
        .active_profile_id
        .as_deref()
        == Some(profile_id);
    if active {
        for path in &remove {
            prune_empty_parents(&live_path(tf2_root, path), tf2_root);
        }
    }
    detail_from_manifest(profiles_dir, &manifest)
}

/// Keep the managed autoexec executing exactly the HUD option cfgs in `stems`
/// (see `hud_apply::ensure_hud_exec_lines`). The engine resolves `exec` from
/// tf/cfg, so the line is layer-addressed; without it the WriteCfg files the
/// schema produced would never run in game.
pub fn sync_hud_exec_lines(
    tf2_root: &Path,
    profile_id: &str,
    stems: &[String],
) -> Result<(), ProfileError> {
    let running = live_process_names();
    sync_hud_exec_lines_to(&profiles_dir(), tf2_root, profile_id, stems, &running)
}

pub fn sync_hud_exec_lines_to(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    stems: &[String],
    running: &[String],
) -> Result<(), ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let Some((rel, next)) =
        prepare_hud_autoexec_update(profiles_dir, tf2_root, profile_id, &manifest, stems)?
    else {
        return Ok(());
    };
    write_owned_file_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &rel,
        &next,
        running.iter().cloned(),
        WriteOwnedOptions::default(),
    )?;
    Ok(())
}

fn prepare_hud_autoexec_update(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    manifest: &ProfileManifest,
    stems: &[String],
) -> Result<Option<(String, Vec<u8>)>, ProfileError> {
    let layer = crate::apply::cfg_layer_from_manifest(profiles_dir, manifest)?;
    let rel = match layer {
        crate::surface::CfgLayer::Comfig => "tf/cfg/overrides/autoexec.cfg",
        crate::surface::CfgLayer::Vanilla => "tf/cfg/autoexec.cfg",
    };
    let existing = match read_profile_file_from(profiles_dir, tf2_root, profile_id, rel) {
        // A non-UTF-8 autoexec is not an empty one: treating it as empty
        // would replace the user's file with a single exec line. With nothing
        // to add it is left exactly as it is.
        Ok(content) if content.binary => {
            if stems.is_empty() {
                return Ok(None);
            }
            return Err(ProfileError::Io(format!(
                "{rel} is not a text file, so HUD option exec lines cannot be added to it."
            )));
        }
        Ok(content) => content.text.unwrap_or_default(),
        // Not in the manifest yet: start from an empty autoexec.
        Err(ProfileError::InvalidPath) => String::new(),
        Err(err) => return Err(err),
    };
    let next = crate::hud_apply::ensure_hud_exec_lines(&existing, layer, stems);
    if next == existing {
        return Ok(None);
    }
    Ok(Some((rel.to_string(), next.into_bytes())))
}

pub fn set_hud_options_to<I, S>(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    options: BTreeMap<String, String>,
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
    let mut manifest = load_manifest(profiles_dir, profile_id)?;
    let Some(hud) = manifest.hud.as_mut() else {
        return Err(ProfileError::Io(
            "Install a HUD before saving options.".into(),
        ));
    };
    hud.options = options;
    save_manifest(profiles_dir, tf2_root, &manifest, &running)?;
    profile_detail_fallback(profiles_dir, tf2_root, profile_id)
}

fn profile_detail_fallback(
    profiles_dir: &Path,
    _tf2_root: &Path,
    profile_id: &str,
) -> Result<ProfileDetail, ProfileError> {
    let manifest = load_manifest(profiles_dir, profile_id)?;
    detail_from_manifest(profiles_dir, &manifest)
}

fn is_installed_hud_file(path: &str, folder: &str) -> bool {
    hud_file_rel(path, folder).is_some() || is_managed_hud_cfg(path)
}

/// What a HUD's files are: its folder and the cfgs its options write.
pub(crate) fn hud_files_digest(manifest: &ProfileManifest, folder: &str) -> String {
    let files: BTreeMap<&str, String> = manifest
        .files
        .iter()
        .filter(|file| is_installed_hud_file(&file.path, folder))
        .map(|file| (file.path.as_str(), file.sha256.to_ascii_lowercase()))
        .collect();
    crate::hash::sha256_hex(&serde_json::to_vec(&files).unwrap_or_default())
}

pub(crate) fn is_managed_hud_cfg(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if !lower.ends_with(".cfg") {
        return false;
    }
    matches!(lower.as_str(), _ if lower.starts_with("tf/cfg/"))
        && lower
            .rsplit('/')
            .next()
            .is_some_and(|name| name.starts_with(crate::hud_apply::HUD_CFG_PREFIX))
}

/// Remove every live folder whose identity is `pack`, however it is spelled
/// or dashed on disk. `pack` is a lowercased key; on Linux `join(pack)` would
/// miss the `RaysHUD` folder it names.
#[cfg(all(test, unix))]
fn remove_live_pack(tf2_root: &Path, pack: &str) -> Result<(), ProfileError> {
    let custom = tf2_root.join("tf").join("custom");
    match fs::symlink_metadata(&custom) {
        Ok(meta) if metadata_is_link(&meta) || !meta.is_dir() => {
            return Err(ProfileError::Io(format!(
                "Refusing to traverse a linked or non-directory custom folder: {}",
                custom.display()
            )));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    }
    validate_dir_within(tf2_root, &custom).map_err(|err| ProfileError::Io(err.to_string()))?;
    let Ok(entries) = fs::read_dir(&custom) else {
        return Ok(());
    };
    let wanted = pack.to_ascii_lowercase();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if pack_key(&format!("tf/custom/{name}")).as_deref() != Some(wanted.as_str()) {
            continue;
        }
        let dir = entry.path();
        let meta = fs::symlink_metadata(&dir).map_err(|err| ProfileError::Io(err.to_string()))?;
        if metadata_is_link(&meta) {
            return Err(ProfileError::Io(format!(
                "Refusing to traverse a linked live HUD folder: {}",
                dir.display()
            )));
        }
        if meta.is_dir() {
            refuse_if_running_among(live_process_names()).map_err(ProfileError::from)?;
            remove_live_tree_within(tf2_root, &dir)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
        }
    }
    Ok(())
}

fn plan_live_hud_renames(
    tf2_root: &Path,
    known_folders: &[String],
) -> Result<Vec<ProfileLiveRename>, ProfileError> {
    let custom = tf2_root.join("tf").join("custom");
    match fs::symlink_metadata(&custom) {
        Ok(meta) if metadata_is_link(&meta) || !meta.is_dir() => {
            return Err(ProfileError::Io(format!(
                "Refusing to traverse a linked or non-directory custom folder: {}",
                custom.display()
            )));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    }
    validate_dir_within(tf2_root, &custom).map_err(|err| ProfileError::Io(err.to_string()))?;

    let mut huds = Vec::new();
    for entry in fs::read_dir(&custom).map_err(|err| ProfileError::Io(err.to_string()))? {
        let entry = entry.map_err(|err| ProfileError::Io(err.to_string()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || is_stock_custom_pack(&name) {
            continue;
        }
        let is_target = known_folders
            .iter()
            .any(|folder| name.eq_ignore_ascii_case(folder));
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if metadata_is_link(&meta) || !meta.is_dir() {
            if is_target {
                return Err(ProfileError::Io(format!(
                    "Refusing to replace a linked or non-directory HUD destination: {}",
                    path.display()
                )));
            }
            if !metadata_is_link(&meta)
                && meta.is_file()
                && name.to_ascii_lowercase().ends_with(".vpk")
            {
                refuse_hud_vpk(&path, &name, None)?;
            }
            continue;
        }
        validate_dir_within(tf2_root, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
        if is_target || is_hud_dir_checked(&path)? {
            huds.push(LiveHud {
                key: name.to_ascii_lowercase(),
                name,
            });
        }
    }
    huds.sort_by(|left, right| left.name.cmp(&right.name));
    huds.iter()
        .map(|hud| plan_live_hud_rename(tf2_root, hud))
        .collect()
}

/// A switch has already journaled and cleared its active profile before this
/// runs. Preserve any HUD remnants left after hash-checked removal, including
/// roots whose HUD marker was removed but whose untracked files remain. A
/// retry can rebuild the selected HUD from its library without losing these
/// old bytes, even if a move is interrupted between roots.
pub(crate) fn preserve_live_huds_for_switch(
    tf2_root: &Path,
    known_folders: &[String],
) -> Result<(), ProfileError> {
    let plans = plan_live_hud_renames(tf2_root, known_folders)?;
    for plan in plans {
        refuse_if_running_among(live_process_names())?;
        crate::hash::move_dir_no_replace_within(
            tf2_root,
            &live_path(tf2_root, &plan.from),
            &live_path(tf2_root, &plan.to),
        )
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    Ok(())
}

/// Heal the old install/switch backup convention during ordinary absorb.
/// Only a recorded inactive HUD with an absent plain folder and an unowned
/// dashed counterpart is a supported old backup. Coexisting peers and unknown
/// dashed HUDs retain their literal identities. The selected HUD must be live.
/// The existing profile journal preserves
/// rollback/recovery while the renamed bytes remain outside mounted roots.
pub(crate) fn recover_legacy_hud_backups_to(
    profiles_dir: &Path,
    tf2_root: &Path,
    profile_id: &str,
    running: &[String],
) -> Result<(), ProfileError> {
    refuse_if_running_among(running)?;
    let manifest = load_manifest(profiles_dir, profile_id)?;
    let Some(selected) = selected_hud_pack(&manifest) else {
        return Ok(());
    };
    let Some(selected_folder) = manifest_hud_folder(&manifest.files, &selected) else {
        return Ok(());
    };
    let live = live_hud_names(tf2_root);
    if !live
        .iter()
        .any(|hud| hud.name.eq_ignore_ascii_case(&selected_folder))
    {
        return Ok(());
    }
    let inactive = inactive_hud_packs(&manifest);
    let legacy: Vec<&LiveHud> = live
        .iter()
        .filter(|hud| {
            let Some(plain) = hud.name.strip_prefix('-') else {
                return false;
            };
            inactive.iter().any(|pack| pack.eq_ignore_ascii_case(plain))
                && !live
                    .iter()
                    .any(|peer| peer.name.eq_ignore_ascii_case(plain))
                && !manifest.files.iter().any(|file| {
                    pack_key(&file.path).is_some_and(|pack| pack.eq_ignore_ascii_case(&hud.key))
                })
        })
        .collect();
    if legacy.is_empty() {
        return Ok(());
    }
    let plans: Vec<ProfileLiveRename> = legacy
        .iter()
        .map(|hud| plan_live_hud_rename(tf2_root, hud))
        .collect::<Result<_, _>>()?;
    mutate_profile_files_with_live_renames_to(
        profiles_dir,
        tf2_root,
        profile_id,
        &[],
        &[],
        &plans,
        running,
        |manifest| {
            manifest.ignored_packs.retain(|pack| {
                !legacy.iter().any(|hud| {
                    hud.key.eq_ignore_ascii_case(pack)
                        || hud
                            .name
                            .strip_prefix('-')
                            .is_some_and(|plain| plain.eq_ignore_ascii_case(pack))
                })
            });
            Ok(())
        },
    )?;
    Ok(())
}

struct LiveHudReplacementPlan {
    renames: Vec<ProfileLiveRename>,
    owned: Vec<Settled>,
}

fn partition_owned_live_huds(
    profiles: &Path,
    root: &Path,
    manifest: &ProfileManifest,
    plans: Vec<ProfileLiveRename>,
    replacement: Option<(&str, &HudTree)>,
) -> Result<LiveHudReplacementPlan, ProfileError> {
    let mut preserved = Vec::new();
    let mut owned = Vec::new();
    for plan in plans {
        // Case-normalizing a root still needs the directory transaction so
        // Windows does not retain its old spelling and Linux cannot mount two.
        let folder = plan.from.rsplit('/').next().unwrap_or_default();
        if replacement.is_some_and(|(name, _)| folder.eq_ignore_ascii_case(name) && folder != name)
        {
            preserved.push(plan);
            continue;
        }
        let revision = match crate::hud_backups::owned_live_tree_revision(
            profiles, root, manifest, &plan.from,
        )? {
            Some(revision) => Some(revision),
            None => match replacement.filter(|(name, _)| folder == *name) {
                Some((_, tree)) => crate::hud_backups::same_tree_revision(root, &plan.from, tree)?,
                None => None,
            },
        };
        if let Some(revision) = revision {
            owned.push(Settled {
                base: root.to_path_buf(),
                folder: root.join(&plan.from),
                revision,
            });
        } else {
            preserved.push(plan);
        }
    }
    Ok(LiveHudReplacementPlan {
        renames: preserved,
        owned,
    })
}

fn require_huds_unchanged(settled: &[Settled]) -> Result<(), ProfileError> {
    for hud in settled {
        if crate::hud_backups::snapshot(&hud.base, &hud.folder)?.revision() != hud.revision {
            return Err(ProfileError::Io("The installed HUD or its kept copy changed while preparing its replacement. Its files were kept; try again.".into()));
        }
    }
    Ok(())
}

fn plan_live_hud_rename(tf2_root: &Path, hud: &LiveHud) -> Result<ProfileLiveRename, ProfileError> {
    let custom = tf2_root.join("tf").join("custom");
    let enabled = custom.join(&hud.name);
    match fs::symlink_metadata(&enabled) {
        Ok(meta) if metadata_is_link(&meta) || !meta.is_dir() => {
            return Err(ProfileError::Io(format!(
                "Refusing to traverse a linked or non-directory HUD folder: {}",
                enabled.display()
            )));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(ProfileError::Io(format!(
                "A live HUD disappeared while preparing its replacement: {}",
                enabled.display()
            )))
        }
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    }
    validate_dir_within(tf2_root, &custom).map_err(|err| ProfileError::Io(err.to_string()))?;
    validate_dir_within(tf2_root, &enabled).map_err(|err| ProfileError::Io(err.to_string()))?;
    let mut destination = None;
    for _ in 0..8 {
        let candidate = custom.join(HUD_BACKUP_CONTAINER).join(random_token());
        match fs::symlink_metadata(&candidate) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                destination = Some(candidate.join(&hud.name));
                break;
            }
            Ok(_) => {}
            Err(err) => return Err(ProfileError::Io(err.to_string())),
        }
    }
    let disabled = destination
        .ok_or_else(|| ProfileError::Io("Could not reserve a unique HUD backup folder.".into()))?;
    validate_write_target_within(tf2_root, &disabled)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    let from = format!("tf/custom/{}", hud.name);
    let to = disabled
        .strip_prefix(tf2_root)
        .map_err(|_| ProfileError::InvalidPath)?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(ProfileLiveRename { from, to })
}

/// Preserve one live HUD without deleting a pre-existing legacy dashed twin.
#[cfg(test)]
fn preserve_live_hud(tf2_root: &Path, hud: &LiveHud) -> Result<(), ProfileError> {
    let plan = plan_live_hud_rename(tf2_root, hud)?;
    let from = live_path(tf2_root, &plan.from);
    let to = live_path(tf2_root, &plan.to);
    validate_dir_within(tf2_root, &from).map_err(|err| ProfileError::Io(err.to_string()))?;
    match fs::symlink_metadata(&to) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => return Err(ProfileError::Io("Disabled HUD destination exists.".into())),
        Err(err) => return Err(ProfileError::Io(err.to_string())),
    }
    refuse_if_running_among(live_process_names()).map_err(ProfileError::from)?;
    crate::hash::move_dir_no_replace_within(tf2_root, &from, &to)
        .map_err(|err| ProfileError::Io(err.to_string()))
}

#[cfg(all(test, unix))]
fn validate_live_tree_within(root: &Path, dir: &Path) -> std::io::Result<()> {
    validate_dir_within(root, dir)?;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if metadata_is_link(&meta) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("refusing to traverse a linked HUD path: {}", path.display()),
            ));
        }
        if meta.is_dir() {
            validate_live_tree_within(root, &path)?;
        } else if meta.is_file() {
            validate_file_within(root, &path)?;
        } else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("refusing to remove a special HUD path: {}", path.display()),
            ));
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
fn remove_live_tree_within(root: &Path, dir: &Path) -> std::io::Result<()> {
    // Validate the complete tree before deleting its first child so a linked
    // descendant cannot turn a safe refusal into a partially removed HUD.
    validate_live_tree_within(root, dir)?;
    fn remove_validated(root: &Path, dir: &Path) -> std::io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            let meta = fs::symlink_metadata(&path)?;
            if meta.is_dir() && !metadata_is_link(&meta) {
                remove_validated(root, &path)?;
            } else {
                remove_file_force_within(root, &path)?;
            }
        }
        remove_dir_within(root, dir)
    }
    remove_validated(root, dir)
}

fn live_path(tf2_root: &Path, rel: &str) -> PathBuf {
    let mut path = tf2_root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
    }
    path
}

fn strip_wrapper_folder(
    entries: Vec<(String, Vec<u8>)>,
) -> Result<Vec<(String, Vec<u8>)>, ProfileError> {
    let candidates: Vec<&str> = entries
        .iter()
        .filter_map(|(path, _)| {
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            name.eq_ignore_ascii_case("info.vdf").then_some(parent)
        })
        .collect();
    // An info.vdf inside another HUD's folder is one of that HUD's files.
    let roots: Vec<&str> = candidates
        .iter()
        .copied()
        .filter(|root| {
            !candidates.iter().any(|outer| {
                root != outer
                    && (outer.is_empty()
                        || root
                            .strip_prefix(outer)
                            .is_some_and(|rest| rest.starts_with('/')))
            })
        })
        .collect();
    if roots.len() > 1 {
        let names = roots
            .iter()
            .take(5)
            .map(|root| if root.is_empty() { "(root)" } else { root })
            .collect::<Vec<_>>()
            .join(", ");
        let more = if roots.len() > 5 { ", …" } else { "" };
        return Err(ProfileError::Io(format!(
            "This download contains multiple HUD folders: {names}{more}. Extract it, then import the one HUD folder you want. Your current HUD has not changed."
        )));
    }
    let Some(root) = roots.first() else {
        return Ok(entries);
    };
    if root.is_empty() {
        return Ok(entries);
    }
    let prefix = format!("{root}/");
    // A unique info.vdf is not enough to discard siblings: the HUD may need
    // their assets. Unwrap only when every retained file belongs to the HUD.
    if entries.iter().any(|(path, _)| !path.starts_with(&prefix)) {
        return Err(ProfileError::Io(format!(
            "This download has a HUD in {root} and files outside it. Extract it, check the author's instructions, then import that HUD folder. Your current HUD has not changed."
        )));
    }
    Ok(entries
        .into_iter()
        .filter_map(|(path, bytes)| {
            let rest = path.strip_prefix(&prefix)?;
            (!rest.is_empty()).then(|| (rest.to_string(), bytes))
        })
        .collect())
}

/// hud-db screenshot names are plain file stems. Anything else is refused
/// rather than escaped, because there is no legitimate case for it.
fn is_safe_screenshot_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
        && !name.contains("..")
}

fn parse_ui_version(text: &str) -> Option<u32> {
    let vdf = parse_vdf(text).ok()?;
    let [(_, root)] = vdf.entries.as_slice() else {
        return None;
    };
    let root = root.as_obj()?;
    let mut versions = root
        .entries
        .iter()
        .filter(|(key, _)| key.eq_ignore_ascii_case("ui_version"));
    let version = versions.next()?.1.as_str()?.parse().ok()?;
    versions.next().is_none().then_some(version)
}

pub(crate) fn normalize_hud_rel(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("./")
        .trim_matches('/')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    const CATALOG_SHA: &str = "1111111111111111111111111111111111111111";

    /// A three-file HUD inside a wrapper folder, written with py7zr (LZMA2).
    const HUD_MIN_7Z: &[u8] = include_bytes!("../fixtures/hud-min.7z");

    // Generated with py7zr (LZMA2); all bytes are synthetic, not Valve assets.
    const HUD_JUNK_7Z: &[u8] = include_bytes!("../fixtures/hud-junk.7z");
    const HUD_JUNK: &[&str] = &[
        "resource/clientscheme.res.bak",
        "scripts/HudAnimations_m0re.txt.BAK",
        "resource/temporary.CACHE",
        "materials/texture.ZTMP",
        "resource/unfinished.EXECS-PART",
        "node_modules/tool/index.js",
        "__MACOSX/sidecar",
        ".git/HEAD",
    ];

    /// Opt-in regression against real catalog HUD archives in `EXECS_HUD_FIXTURES`.
    fn verify_pinned_catalog_hud(name: &str, expected: &str) {
        let archives =
            PathBuf::from(std::env::var_os("EXECS_HUD_FIXTURES").expect("EXECS_HUD_FIXTURES"));
        let bytes = fs::read(archives.join(format!("{name}.zip"))).unwrap();
        assert_eq!(crate::hash::sha256_hex(&bytes), expected);
        let tree = extract_hud_archive(&bytes).unwrap().tree;
        let dir = crate::test_temp_dir();
        // Exercise transaction staging beyond MAX_PATH even with a short temp root.
        let profiles = dir.join("profile-library-".repeat(8)).join("profiles");
        let root = tf2_root(&dir);
        let library =
            create_profile_record_to(&profiles, &root, "Catalog fixture", unlocked()).unwrap();
        let id = &library.profiles[0].id;
        set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
        let record = HudRecord {
            id: name.into(),
            hash: None,
            source: HudSource::HudDb,
            options: BTreeMap::new(),
            files_sha256: None,
        };
        for _ in 0..2 {
            install_hud_pack_to(&profiles, &root, id, &tree, record.clone(), unlocked()).unwrap();
            let manifest = load_manifest(&profiles, id).unwrap();
            for (path, payload) in &tree.files {
                let rel = format!("tf/custom/{name}/{path}");
                assert_eq!(fs::read(root.join(&rel)).unwrap(), *payload, "live {rel}");
                assert_eq!(
                    fs::read(crate::profile::exclusive_file_path(&profiles, id, &rel)).unwrap(),
                    *payload,
                    "library {rel}"
                );
                assert!(manifest.files.iter().any(|file| file.path == rel));
            }
            assert!(manifest
                .files
                .iter()
                .all(|file| crate::profile::is_profile_ownable_rel_path(&file.path)));
        }
        cleanup(&dir);
    }

    #[test]
    #[ignore = "requires pinned archives in EXECS_HUD_FIXTURES"]
    fn pinned_catalog_hud_hypnotizehud_install_update_and_preserve_payloads() {
        verify_pinned_catalog_hud(
            "hypnotizehud",
            "73e8ed011c9b912eeb5bdbbae61c6539e14f9f61ddcc7171d2c542995504c241",
        );
    }

    #[test]
    #[ignore = "requires pinned archives in EXECS_HUD_FIXTURES"]
    fn pinned_catalog_hud_kinhud_install_update_and_preserve_payloads() {
        verify_pinned_catalog_hud(
            "kinhud",
            "6e851dd05357817f3fe1046ef1285069c71787b2bf6160ca90d4e9a1d710e9d0",
        );
    }

    #[test]
    #[ignore = "requires pinned archives in EXECS_HUD_FIXTURES"]
    fn pinned_catalog_hud_m0re_rockz_install_update_and_preserve_payloads() {
        verify_pinned_catalog_hud(
            "m0re-rockz",
            "5c8a7022d73b6521dd6fd3f269644f4d0723a6db46dfd021b386dc4830c6bba9",
        );
    }

    #[test]
    fn zip_7z_and_folder_imports_filter_the_same_profile_junk() {
        let dir = crate::test_temp_dir();
        let entries: Vec<_> = [
            ("hud/info.vdf", info_vdf()),
            ("hud/resource/ui/hudlayout.res", b"layout {}\n".as_slice()),
            ("hud/resource/backup_colors.res", b"colors {}\n".as_slice()),
        ]
        .into_iter()
        .map(|(path, bytes)| (path.to_owned(), bytes.to_vec()))
        .chain(
            HUD_JUNK
                .iter()
                .map(|path| (format!("hud/{path}"), b"junk".to_vec())),
        )
        .collect();
        for (path, bytes) in &entries {
            let dest = dir.join(path);
            fs::create_dir_all(dest.parent().unwrap()).unwrap();
            fs::write(dest, bytes).unwrap();
        }
        let zip_entries: Vec<_> = entries
            .iter()
            .map(|(p, b)| (p.as_str(), b.as_slice()))
            .collect();
        let zipped = extract_hud_archive(&zip_bytes(&zip_entries)).unwrap().tree;
        let seven = extract_hud_archive(HUD_JUNK_7Z).unwrap().tree;
        let folder = hud_tree_from_dir(&dir).unwrap().tree;
        assert_eq!(zipped, folder);
        assert_eq!(zipped, seven);
        assert_eq!(zipped.files.len(), 3);
        for path in zipped.files.keys() {
            assert!(crate::profile::is_profile_ownable_rel_path(&format!(
                "tf/custom/hud/{path}"
            )));
        }
        assert!(zipped.get("resource/backup_colors.res").is_some());
        cleanup(&dir);
    }

    #[test]
    fn filtered_hud_installs_and_updates_without_weakening_rollback() {
        let dir = crate::test_temp_dir();
        let profiles = dir.join("profiles");
        let root = tf2_root(&dir);
        let library = create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = &library.profiles[0].id;
        set_active_profile_to(&profiles, &root, id, unlocked()).unwrap();
        let mut tree = extract_hud_archive(HUD_JUNK_7Z).unwrap().tree;
        let record = HudRecord {
            id: "hud".into(),
            hash: None,
            source: HudSource::Local,
            options: BTreeMap::new(),
            files_sha256: None,
        };
        install_hud_pack_to(&profiles, &root, id, &tree, record.clone(), unlocked()).unwrap();
        let before = load_manifest(&profiles, id).unwrap();
        tree.insert("resource/ui/hudlayout.res", b"updated {}\n".to_vec());
        assert!(install_hud_pack_to(
            &profiles,
            &root,
            id,
            &tree,
            record.clone(),
            ["tf_win64.exe"]
        )
        .is_err());
        assert_eq!(before, load_manifest(&profiles, id).unwrap());
        assert_eq!(
            fs::read(root.join("tf/custom/hud/resource/ui/hudlayout.res")).unwrap(),
            b"layout {}\n"
        );
        // The ownership gate still rejects callers that bypass extraction.
        tree.insert("resource/unsafe.BAK", b"junk".to_vec());
        assert!(
            install_hud_pack_to(&profiles, &root, id, &tree, record.clone(), unlocked()).is_err()
        );
        assert_eq!(before, load_manifest(&profiles, id).unwrap());
        tree.remove("resource/unsafe.BAK");
        install_hud_pack_to(&profiles, &root, id, &tree, record, unlocked()).unwrap();
        assert_eq!(
            fs::read(root.join("tf/custom/hud/resource/ui/hudlayout.res")).unwrap(),
            b"updated {}\n"
        );
        for path in HUD_JUNK {
            assert!(!root.join("tf/custom/hud").join(path).exists());
        }
        cleanup(&dir);
    }

    #[test]
    fn a_7z_hud_archive_unpacks_like_a_zip_with_its_wrapper_stripped() {
        let extracted = extract_hud_archive(HUD_MIN_7Z).unwrap();
        assert_eq!(extracted.ui_version, Some(3));
        assert!(extracted.tree.get("info.vdf").is_some());
        assert!(extracted.tree.get("resource/ui/hudlayout.res").is_some());
        assert_eq!(
            extracted.tree.get("resource/ui/nested/child.res").unwrap(),
            b"#base ../hudlayout.res\n"
        );
        assert_eq!(extracted.tree.files.len(), 3);
    }

    #[test]
    fn archives_are_sniffed_by_magic_and_rar_is_named() {
        let err = extract_hud_archive(b"Rar!\x1a\x07\x01\x00rest").unwrap_err();
        assert!(err.message().contains("RAR"), "{}", err.message());
        let err = extract_hud_archive(b"<!doctype html><html>").unwrap_err();
        assert!(err.message().contains("web page"), "{}", err.message());
        let err = extract_hud_archive(b"garbage").unwrap_err();
        assert!(
            err.message().contains("not a ZIP, 7z or RAR"),
            "{}",
            err.message()
        );
        // A truncated 7z is an error, not a panic.
        assert!(extract_hud_archive(&HUD_MIN_7Z[..40]).is_err());
        // A real RAR is read through the shared extractor; this one has no HUD.
        let err =
            extract_hud_archive(include_bytes!("../fixtures/rar/rar5-normal.rar")).unwrap_err();
        assert!(
            err.message().contains("missing info.vdf"),
            "{}",
            err.message()
        );
        assert_eq!(
            hud_id_from_name("Toon HUD.rar"),
            hud_id_from_name("Toon HUD.zip")
        );
    }

    #[test]
    fn a_folder_imports_like_an_archive_and_gets_a_safe_id() {
        let root = crate::test_temp_dir();
        let hud = root.join("My HUD (v2)");
        std::fs::create_dir_all(hud.join("resource/ui")).unwrap();
        std::fs::create_dir_all(hud.join(".git")).unwrap();
        std::fs::write(
            hud.join("info.vdf"),
            "\"Root\"\n{\n\t\"ui_version\"\t\"3\"\n}\n",
        )
        .unwrap();
        std::fs::write(hud.join("resource/ui/hudlayout.res"), "x").unwrap();
        std::fs::write(hud.join("sound.cache"), "stale").unwrap();
        std::fs::write(hud.join(".git/HEAD"), "ref").unwrap();
        let extracted = hud_tree_from_dir(&hud).unwrap();
        assert_eq!(extracted.ui_version, Some(3));
        assert_eq!(extracted.tree.files.len(), 2);
        assert!(extracted.tree.get("resource/ui/hudlayout.res").is_some());
        assert!(hud_tree_from_dir(&root.join("missing")).is_err());
        // A folder that is not a HUD is refused by the same rule as an archive.
        let not_hud = root.join("pictures");
        std::fs::create_dir_all(&not_hud).unwrap();
        std::fs::write(not_hud.join("a.png"), "p").unwrap();
        assert!(hud_tree_from_dir(&not_hud).is_err());
        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(hud_id_from_name("My HUD (v2).zip"), "my-hud-v2");
        assert_eq!(hud_id_from_name("rayshud-master.7z"), "rayshud-master");
        assert_eq!(hud_id_from_name("--!!"), "custom-hud");
        assert_eq!(hud_id_from_name("flawhud_2024"), "flawhud_2024");
        assert!(sanitize_hud_id(&hud_id_from_name("weird name?")).is_ok());
    }

    #[test]
    fn hud_ids_may_hold_a_version_but_no_unsafe_dots() {
        assert_eq!(sanitize_hud_id("m0re-black-2.0").unwrap(), "m0re-black-2.0");
        for id in [
            ".", "..", ".hud", "hud.", "a..b", "hud.vpk", "HUD.VPK", "../hud", "a/b",
        ] {
            assert!(sanitize_hud_id(id).is_err(), "{id}");
        }
    }

    #[test]
    fn new_hud_containers_avoid_all_source_reserved_names() {
        for name in [
            "MATERIALS",
            "Maps",
            "resource",
            "Scripts",
            "SOUND",
            "models",
        ] {
            assert!(sanitize_hud_id(name).is_err());
            let generated = hud_id_from_name(&format!("{name}.zip"));
            assert_eq!(generated, format!("hud-{}", name.to_ascii_lowercase()));
            assert_eq!(sanitize_hud_id(&generated).unwrap(), generated);
            assert_eq!(
                sanitize_stored_hud_id(&name.to_ascii_lowercase()).unwrap(),
                name.to_ascii_lowercase()
            );
        }
    }

    #[test]
    fn install_kind_follows_the_repo_host() {
        assert_eq!(
            HudInstallKind::from_repo("https://github.com/raysfire/rayshud"),
            HudInstallKind::Github
        );
        assert_eq!(
            HudInstallKind::from_repo("https://www.dropbox.com/s/x/Hud.7z?dl=1"),
            HudInstallKind::Direct
        );
        assert_eq!(
            HudInstallKind::from_repo("https://gamebanana.com/mods/461758"),
            HudInstallKind::Gamebanana
        );
        assert_eq!(
            HudInstallKind::from_repo("https://gamebanana.com/guis/25711"),
            HudInstallKind::None
        );
        assert_eq!(
            HudInstallKind::from_repo("https://www.teamfortress.tv/53194/arekk-hud"),
            HudInstallKind::Thread
        );
        assert_eq!(
            HudInstallKind::from_repo("https://toonhud.com/"),
            HudInstallKind::None
        );
        assert_eq!(
            HudInstallKind::from_repo("https://steamcommunity.com/groups/axhud"),
            HudInstallKind::None
        );
        assert!(HudInstallKind::Direct.installable());
        assert!(!HudInstallKind::None.installable());
    }

    #[test]
    fn catalog_cache_and_editable_hud_reads_are_bounded() {
        let dir = test_temp_dir();
        let cache = dir.join("catalog");
        fs::create_dir_all(&cache).unwrap();
        fs::File::create(catalog_cache_file(&cache))
            .unwrap()
            .set_len(MAX_HUD_CATALOG_CACHE_BYTES + 1)
            .unwrap();
        assert!(load_catalog_cache_from(&cache).is_none());

        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let source = exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/rayshud/resource/ui/hudlayout.res",
        );
        fs::OpenOptions::new()
            .write(true)
            .open(source)
            .unwrap()
            .set_len(MAX_HUD_ENTRY_BYTES + 1)
            .unwrap();
        let err = load_hud_tree_from_profile(&profiles, &id, "rayshud").unwrap_err();
        assert!(err.message().contains("larger than"), "{err:?}");
        cleanup(&dir);
    }

    use crate::apply::WriteOwnedOptions;
    use crate::profile::{create_profile_record_to, put_exclusive_file_to, set_active_profile_to};
    use crate::test_temp_dir;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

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
        root
    }

    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    /// docs/ARCHITECTURE.md: "At most one HUD folder is mounted." A lowercased key never
    /// matched a mixed-case folder on a case-sensitive filesystem, so the stray
    /// HUD stayed mounted next to the new one.
    #[test]
    fn live_hud_names_keep_the_real_folder_spelling() {
        let dir = crate::test_temp_dir();
        let root = tf2_root(&dir);
        let custom = root.join("tf").join("custom");
        fs::create_dir_all(custom.join("RaysHUD").join("resource")).unwrap();
        fs::write(custom.join("RaysHUD").join("info.vdf"), info_vdf()).unwrap();

        let huds = live_hud_names(&root);
        assert_eq!(huds.len(), 1);
        assert_eq!(huds[0].name, "RaysHUD");
        assert_eq!(huds[0].key, "rayshud");

        preserve_live_hud(&root, &huds[0]).unwrap();
        assert!(!custom.join("RaysHUD").exists());
        assert!(preserved_hud(&root, "RaysHUD").is_dir());
        cleanup(&dir);
    }

    /// Both `foo` and `-foo` mount. Preserving either must retain both trees.
    #[test]
    fn preservation_keeps_both_trees_when_a_legacy_dashed_twin_exists() {
        let dir = crate::test_temp_dir();
        let root = tf2_root(&dir);
        let custom = root.join("tf").join("custom");
        fs::create_dir_all(custom.join("foo")).unwrap();
        fs::create_dir_all(custom.join("-foo")).unwrap();
        fs::write(custom.join("foo/info.vdf"), b"enabled").unwrap();
        fs::write(custom.join("-foo/info.vdf"), b"already disabled").unwrap();

        let hud = LiveHud {
            name: "foo".into(),
            key: "foo".into(),
        };
        preserve_live_hud(&root, &hud).unwrap();
        assert!(!custom.join("foo").exists());
        assert_eq!(
            fs::read(custom.join("-foo/info.vdf")).unwrap(),
            b"already disabled"
        );
        let preserved = preserved_hud(&root, "foo");
        assert_eq!(fs::read(preserved.join("info.vdf")).unwrap(), b"enabled");

        // A folder that was dashed by an older build needs preservation too.
        let dashed = LiveHud {
            name: "-foo".into(),
            key: "foo".into(),
        };
        preserve_live_hud(&root, &dashed).unwrap();
        assert!(!custom.join("-foo").exists());
        assert_eq!(
            fs::read(preserved_hud(&root, "-foo").join("info.vdf")).unwrap(),
            b"already disabled"
        );
        cleanup(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn live_hud_removal_refuses_linked_trees() {
        use std::os::unix::fs::symlink;

        let dir = crate::test_temp_dir();
        let root = tf2_root(&dir);
        let custom = root.join("tf/custom");
        let outside = dir.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"keep").unwrap();

        // A linked pack root must not make remove_live_pack recurse into its
        // target, even when the target looks like a HUD.
        symlink(&outside, custom.join("evil-hud")).unwrap();
        let err = remove_live_pack(&root, "evil-hud").unwrap_err();
        assert!(err.message().contains("linked"), "{err:?}");
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"keep");

        // Nor may a linked descendant cause a partly removed real HUD tree.
        let real = custom.join("real-hud");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("info.vdf"), info_vdf()).unwrap();
        symlink(outside.join("keep.txt"), real.join("linked.res")).unwrap();
        let err = remove_live_tree_within(&root, &real).unwrap_err();
        assert!(err.to_string().contains("linked"), "{err}");
        assert!(real.join("info.vdf").is_file());
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"keep");
        cleanup(&dir);
    }

    fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cursor);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, bytes) in entries {
                zip.start_file(*name, options).unwrap();
                zip.write_all(bytes).unwrap();
            }
            zip.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn info_vdf() -> &'static [u8] {
        br#""rayshud"
{
	"ui_version"		"3"
}
"#
    }

    #[test]
    fn extract_strips_wrapper_and_reads_ui_version() {
        let bytes = zip_bytes(&[
            ("rayshud-abc/info.vdf", info_vdf()),
            ("rayshud-abc/resource/ui/hudlayout.res", b"hud\n"),
        ]);
        let extracted = extract_hud_zip(&bytes).unwrap();
        assert_eq!(extracted.ui_version, Some(3));
        assert_eq!(extracted.tree.get("info.vdf"), Some(info_vdf()));
        assert_eq!(
            extracted.tree.get("resource/ui/hudlayout.res"),
            Some(b"hud\n".as_slice())
        );
    }

    #[test]
    fn nested_hud_wrappers_preserve_every_file_and_byte() {
        let bytes = zip_bytes(&[
            ("download/tf/custom/My HUD/Info.vdf", info_vdf()),
            (
                "download/tf/custom/My HUD/Resource/UI/hudlayout.res",
                b"#base ../base.res\r\n",
            ),
            (
                "download/tf/custom/My HUD/materials/icon.vtf",
                b"VTF\0bytes",
            ),
        ]);
        let extracted = extract_hud_archive(&bytes).unwrap();
        assert_eq!(extracted.tree.files.len(), 3);
        assert_eq!(extracted.tree.get("Info.vdf"), Some(info_vdf()));
        assert_eq!(
            extracted.tree.get("Resource/UI/hudlayout.res"),
            Some(b"#base ../base.res\r\n".as_slice())
        );
        assert_eq!(
            extracted.tree.get("materials/icon.vtf"),
            Some(b"VTF\0bytes".as_slice())
        );
    }

    #[test]
    fn cruelty_style_variant_download_requires_a_choice() {
        let bytes = zip_bytes(&[
            ("CRUELTY DEATH/info.vdf", info_vdf()),
            ("CRUELTY DEATH/resource/ui/hudlayout.res", b"death\n"),
            ("CRUELTY LIFE/info.vdf", info_vdf()),
            ("CRUELTY LIFE/resource/ui/hudlayout.res", b"life\n"),
            ("READ ME.txt", b"Choose either HUD folder."),
            ("hitsound.wav", b"optional sound"),
        ]);
        let message = extract_hud_archive(&bytes).unwrap_err().message();
        assert!(message.contains("multiple HUD folders"), "{message}");
        assert!(message.contains("CRUELTY DEATH"), "{message}");
        assert!(message.contains("CRUELTY LIFE"), "{message}");
        assert!(message.contains("Extract it"), "{message}");
        assert!(message.contains("current HUD has not changed"), "{message}");
    }

    #[test]
    fn unique_nested_hud_does_not_silently_discard_sibling_assets() {
        let bytes = zip_bytes(&[
            ("hud/info.vdf", info_vdf()),
            ("hud/resource/ui/hudlayout.res", b"hud\n"),
            ("shared/materials/icon.vtf", b"required?"),
        ]);
        let message = extract_hud_archive(&bytes).unwrap_err().message();
        assert!(message.contains("files outside it"), "{message}");
    }

    #[test]
    fn hud_metadata_must_declare_the_current_engine_ui_version() {
        for (info, expected) in [
            (b"not valid vdf".as_slice(), "invalid"),
            (b"\"not_ui_version\" \"3\"".as_slice(), "invalid"),
            (
                b"\"HUD\" { \"ui_version\" \"3\" \"UI_VERSION\" \"2\" }".as_slice(),
                "invalid",
            ),
            (b"\"HUD\" { }".as_slice(), "no ui_version"),
            (
                b"\"HUD\" { \"ui_version\" \"2\" }".as_slice(),
                "UI version 2",
            ),
            (
                b"\"HUD\" { \"ui_version\" \"4\" }".as_slice(),
                "UI version 4",
            ),
        ] {
            let bytes = zip_bytes(&[("info.vdf", info)]);
            let message = extract_hud_archive(&bytes).unwrap_err().message();
            assert!(message.contains(expected), "{message}");
        }
        let bytes = zip_bytes(&[("Info.vdf", b"\"HUD\" { \"UI_VERSION\" \"3\" }")]);
        assert_eq!(extract_hud_archive(&bytes).unwrap().ui_version, Some(3));
    }

    #[test]
    fn importing_an_extracted_variant_uses_the_same_root_rules() {
        let root = crate::test_temp_dir();
        for variant in ["CRUELTY DEATH", "CRUELTY LIFE"] {
            let dir = root.join(variant);
            fs::create_dir_all(dir.join("resource/ui")).unwrap();
            fs::write(dir.join("info.vdf"), info_vdf()).unwrap();
            fs::write(dir.join("resource/ui/hudlayout.res"), variant).unwrap();
        }
        assert!(hud_tree_from_dir(&root)
            .unwrap_err()
            .message()
            .contains("multiple HUD folders"));
        let selected = hud_tree_from_dir(&root.join("CRUELTY LIFE")).unwrap();
        assert_eq!(selected.tree.files.len(), 2);
        assert_eq!(
            selected.tree.get("resource/ui/hudlayout.res"),
            Some(b"CRUELTY LIFE".as_slice())
        );
        let _ = fs::remove_dir_all(root);
    }

    /// "The wrapper is not named info.vdf" is not guard enough on its own: a
    /// zip whose entries all sit under one real content folder must keep that
    /// folder.
    #[test]
    fn extract_only_strips_a_wrapper_that_actually_wraps_a_hud() {
        let bytes = zip_bytes(&[
            ("info.vdf", info_vdf()),
            ("resource/ui/hudlayout.res", b"hud\n"),
            ("resource/ui/hudplayerhealth.res", b"health\n"),
        ]);
        let extracted = extract_hud_zip(&bytes).unwrap();
        assert_eq!(extracted.tree.get("info.vdf"), Some(info_vdf()));
        assert_eq!(
            extracted.tree.get("resource/ui/hudlayout.res"),
            Some(b"hud\n".as_slice())
        );

        // Every entry under one real content folder. Stripping it would not
        // leave an info.vdf behind, so the folder is content, not a wrapper,
        // and the entries come back untouched.
        let entries = vec![
            ("resource/ui/hudlayout.res".to_string(), b"hud\n".to_vec()),
            (
                "resource/ui/hudplayerhealth.res".to_string(),
                b"hp\n".to_vec(),
            ),
        ];
        assert_eq!(strip_wrapper_folder(entries.clone()).unwrap(), entries);

        // A genuine wrapper leaves info.vdf at the root once stripped.
        let wrapped = vec![
            ("rayshud-abc/info.vdf".to_string(), info_vdf().to_vec()),
            ("rayshud-abc/resource/x.res".to_string(), b"x\n".to_vec()),
        ];
        assert_eq!(
            strip_wrapper_folder(wrapped).unwrap(),
            vec![
                ("info.vdf".to_string(), info_vdf().to_vec()),
                ("resource/x.res".to_string(), b"x\n".to_vec()),
            ]
        );
    }

    #[test]
    fn a_nested_info_file_is_not_a_second_hud() {
        for wrapper in ["", "BerryHUD-main/"] {
            let info = format!("{wrapper}info.vdf");
            let nested = format!("{wrapper}resource/info.vdf");
            let bytes = zip_bytes(&[(&nested, b"nested"), (&info, info_vdf())]);
            let extracted = extract_hud_zip(&bytes).unwrap();
            assert_eq!(extracted.tree.get("info.vdf"), Some(info_vdf()));
            assert_eq!(
                extracted.tree.get("resource/info.vdf"),
                Some(b"nested".as_slice())
            );
        }
    }

    #[test]
    fn extract_refuses_too_many_entries() {
        let payload = b"x\n".to_vec();
        let entries: Vec<(String, Vec<u8>)> = (0..(MAX_HUD_ENTRIES + 1))
            .map(|index| (format!("resource/f{index}.res"), payload.clone()))
            .collect();
        let borrowed: Vec<(&str, &[u8])> = entries
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect();
        let bytes = zip_bytes(&borrowed);
        let err = extract_hud_zip(&bytes).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("more than")),
            "{err:?}"
        );
    }

    #[test]
    fn extract_refuses_an_oversized_entry() {
        // Declared size is what is checked, before anything is decompressed.
        let big = vec![0u8; (MAX_HUD_ENTRY_BYTES + 1) as usize];
        let bytes = zip_bytes(&[("info.vdf", info_vdf()), ("resource/huge.res", &big)]);
        let err = extract_hud_zip(&bytes).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("64 MiB")),
            "{err:?}"
        );
    }

    #[test]
    fn screenshot_names_are_allowlisted() {
        assert!(is_safe_screenshot_name("preview1"));
        assert!(is_safe_screenshot_name("main-menu_2"));
        assert!(!is_safe_screenshot_name("../../../etc/passwd"));
        assert!(!is_safe_screenshot_name("a?b"));
        assert!(!is_safe_screenshot_name("a#b"));
        assert!(!is_safe_screenshot_name("a/b"));
        assert!(!is_safe_screenshot_name(""));
    }

    #[test]
    fn extract_rejects_zip_slip_and_missing_info() {
        let slip = zip_bytes(&[("../evil.txt", b"nope\n")]);
        assert!(matches!(
            extract_hud_zip(&slip),
            Err(ProfileError::InvalidPath)
        ));
        let missing = zip_bytes(&[("wrapper/resource/ui/hudlayout.res", b"hud\n")]);
        let err = extract_hud_zip(&missing).unwrap_err();
        assert!(matches!(err, ProfileError::Io(message) if message.contains("info.vdf")));
    }

    #[test]
    fn extract_rejects_hostile_cfg_hidden_in_a_hud() {
        let bytes = zip_bytes(&[
            ("hud/info.vdf", b"\"hud\" { \"ui_version\" \"3\" }"),
            (
                "hud/cfg/autoexec.cfg",
                b"bind mouse1 \"echo ready; connect bad.example\"",
            ),
        ]);
        let err = extract_hud_zip(&bytes).unwrap_err();
        assert!(err.message().contains("connect"), "{}", err.message());
    }

    #[test]
    fn catalog_entry_marks_github_and_toonhud() {
        let rays = catalog_entry_from_json(
            "rayshud",
            r#"{"name":"rayshud","author":"raysfire","contributors":["CriticalFlaw"],"repo":"https://github.com/raysfire/rayshud","hash":"abc123","resources":["banner"]}"#,
            CATALOG_SHA,
        )
        .unwrap();
        assert!(rays.github);
        assert_eq!(rays.contributors, vec!["CriticalFlaw"]);
        assert_eq!(
            hud_zip_url(&rays.repo, &rays.hash).as_deref(),
            Some("https://codeload.github.com/raysfire/rayshud/legacy.zip/abc123")
        );
        assert_eq!(
            rays.banner.as_deref(),
            Some("https://raw.githubusercontent.com/mastercomfig/hud-db/1111111111111111111111111111111111111111/hud-resources/rayshud/banner.webp")
        );
        let toon = catalog_entry_from_json(
            "toonhud",
            r#"{"name":"ToonHUD","author":"toonhud","repo":"https://toonhud.com/","hash":"11.4"}"#,
            CATALOG_SHA,
        )
        .unwrap();
        assert!(!toon.github);
        assert!(hud_zip_url(&toon.repo, &toon.hash).is_none());
        assert!(toon.screenshots.is_empty());
        assert_eq!(toon.album, None);
    }

    #[test]
    fn catalog_entry_collects_screenshots_and_skips_video_urls() {
        let entry = catalog_entry_from_json(
            "budhud",
            r#"{"name":"budhud","author":"whisker","repo":"https://github.com/rbjaxter/budhud","hash":"def456","resources":["https://youtu.be/abc","menu","hud-minmode"],"social":{"album":"https://imgur.com/a/vsxPG"}}"#,
            CATALOG_SHA,
        )
        .unwrap();
        // The first resource is a video URL — the banner must skip it.
        assert_eq!(
            entry.banner.as_deref(),
            Some("https://raw.githubusercontent.com/mastercomfig/hud-db/1111111111111111111111111111111111111111/hud-resources/budhud/menu.webp")
        );
        assert_eq!(
            entry.screenshots,
            vec![
                "https://raw.githubusercontent.com/mastercomfig/hud-db/1111111111111111111111111111111111111111/hud-resources/budhud/menu.webp",
                "https://raw.githubusercontent.com/mastercomfig/hud-db/1111111111111111111111111111111111111111/hud-resources/budhud/hud-minmode.webp",
            ]
        );
        assert_eq!(entry.album.as_deref(), Some("https://imgur.com/a/vsxPG"));
    }

    #[test]
    fn install_refuses_a_folder_that_belongs_to_a_mod() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/RaysHUD/sound/a.wav",
            b"mod",
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let err = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("already uses the folder"), "{err:?}");
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_inactive_hud_with_capitals_in_its_name_is_not_missing() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        crate::profile::mutate_profile_files_to(
            &profiles,
            &root,
            &id,
            &[
                (
                    "tf/custom/RaysHUD/info.vdf".into(),
                    crate::profile::FileSource::Bytes(info_vdf()),
                ),
                (
                    "tf/custom/BudHUD/info.vdf".into(),
                    crate::profile::FileSource::Bytes(info_vdf()),
                ),
            ],
            &[],
            crate::profile::ProfileLiveProjection::LibraryOnly,
            unlocked(),
            |manifest| {
                manifest.hud_selected_root = Some("RaysHUD".into());
                Ok(())
            },
        )
        .unwrap();
        let info = root.join("tf/custom/RaysHUD/info.vdf");
        fs::create_dir_all(info.parent().unwrap()).unwrap();
        fs::write(info, info_vdf()).unwrap();

        let inactive = inactive_hud_packs(&load_manifest(&profiles, &id).unwrap());
        assert_eq!(inactive, ["BudHUD"]);
        assert!(is_inactive_hud(&inactive, "budhud"));
        assert!(!is_inactive_hud(&inactive, "rayshud"));
        let delta = crate::absorb::scan_absorb_delta_to(
            &profiles,
            &root,
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        )
        .unwrap();
        assert!(delta.packs_removed.is_empty(), "{:?}", delta.packs_removed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_replaces_previous_hud_and_preserves_stray_outside_mounted_roots() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/oldhud/info.vdf",
            info_vdf(),
            unlocked(),
        )
        .unwrap();
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/oldhud/info.vdf",
            info_vdf(),
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        fs::create_dir_all(root.join("tf/custom/stray/resource/ui")).unwrap();
        fs::write(root.join("tf/custom/stray/info.vdf"), info_vdf()).unwrap();
        fs::write(
            root.join("tf/custom/stray/resource/ui/hudlayout.res"),
            b"x\n",
        )
        .unwrap();

        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert("resource/ui/hudlayout.res", b"new\n".to_vec());
        let detail = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "rayshud".into(),
                hash: Some("abc123".into()),
                source: HudSource::HudDb,
                options: BTreeMap::new(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();
        assert_eq!(
            detail.hud.as_ref().map(|hud| hud.id.as_str()),
            Some("rayshud")
        );
        assert!(!detail
            .files
            .iter()
            .any(|file| file.path.starts_with("tf/custom/oldhud/")));
        assert_eq!(
            fs::read(root.join("tf/custom/rayshud/resource/ui/hudlayout.res")).unwrap(),
            b"new\n"
        );
        assert!(!root.join("tf/custom/oldhud").exists());
        assert!(preserved_hud(&root, "stray")
            .join("resource/ui/hudlayout.res")
            .is_file());
        cleanup(&dir);
    }

    #[test]
    fn infer_local_hud_and_match_catalog() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/budhud/info.vdf",
            info_vdf(),
            unlocked(),
        )
        .unwrap();
        let manifest = load_manifest(&profiles, &id).unwrap();
        let status = resolve_hud(&manifest).unwrap();
        assert!(status.inferred);
        assert_eq!(status.record.id, "budhud");
        assert_eq!(status.record.source, HudSource::Local);

        let detail = match_hud_catalog_to(
            &profiles,
            &root,
            &id,
            "budhud",
            Some("def456".into()),
            unlocked(),
        )
        .unwrap();
        assert_eq!(detail.hud.as_ref().unwrap().source, HudSource::HudDb);
        assert_eq!(detail.hud.as_ref().unwrap().hash.as_deref(), Some("def456"));
        cleanup(&dir);
    }

    #[test]
    fn matching_an_import_folder_to_catalog_renames_payload_and_keeps_it_editable() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let original_info = b"// author bytes stay untouched\n\"hud\" { \"ui_version\" \"3\" }\n";
        let colors = b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n";
        let mut tree = HudTree::default();
        tree.insert("info.vdf", original_info.to_vec());
        tree.insert("resource/clientscheme_colors.res", colors.to_vec());
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "rayshud-main".into(),
                hash: None,
                source: HudSource::Local,
                options: BTreeMap::new(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();

        match_hud_catalog_to(
            &profiles,
            &root,
            &id,
            "rayshud",
            Some("catalog-hash".into()),
            unlocked(),
        )
        .unwrap();

        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(manifest.hud.as_ref().unwrap().id, "rayshud");
        assert!(manifest
            .files
            .iter()
            .filter(|file| is_hud_marker(&file.path))
            .all(|file| file.path.starts_with("tf/custom/rayshud/")));
        assert_eq!(
            fs::read(root.join("tf/custom/rayshud/info.vdf")).unwrap(),
            original_info
        );
        assert!(!root.join("tf/custom/rayshud-main").exists());

        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
  "Author": "Test",
  "Controls": {
    "Colors": [{
      "Name": "bh_Health_Buff",
      "Type": "ColorPicker",
      "Value": "0 153 255 255",
      "Files": {
        "resource/clientscheme_colors.res": {
          "Scheme": { "Colors": { "bh_Health_Buff": "$value" } }
        }
      }
    }]
  }
}"##,
        )
        .unwrap();
        let mut options = BTreeMap::new();
        options.insert("bh_Health_Buff".into(), "0 153 255 255".into());
        apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked()).unwrap();
        let written =
            fs::read_to_string(root.join("tf/custom/rayshud/resource/clientscheme_colors.res"))
                .unwrap();
        assert!(written.contains("0 153 255 255"), "{written}");
        cleanup(&dir);
    }

    #[test]
    fn saved_hud_numbers_match_the_files() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let original_info = b"// author bytes stay untouched\n\"hud\" { \"ui_version\" \"3\" }\n";
        let colors = b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n";
        let mut tree = HudTree::default();
        tree.insert("info.vdf", original_info.to_vec());
        tree.insert("resource/clientscheme_colors.res", colors.to_vec());
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "rayshud-main".into(),
                hash: None,
                source: HudSource::Local,
                options: BTreeMap::new(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();

        match_hud_catalog_to(
            &profiles,
            &root,
            &id,
            "rayshud",
            Some("catalog-hash".into()),
            unlocked(),
        )
        .unwrap();

        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
  "Author": "Test",
  "Controls": {
    "Sizes": [
      { "Name": "size", "Type": "IntegerUpDown", "Value": "7", "Minimum": 5, "Maximum": 10,
        "Files": { "resource/clientscheme_colors.res": { "Scheme": { "Colors": { "size": "$value" } } } } },
      { "Name": "gap", "Type": "IntegerUpDown", "Value": "3", "Minimum": 0, "Maximum": 10,
        "Files": { "resource/clientscheme_colors.res": { "Scheme": { "Colors": { "gap": "$value" } } } } }
    ]
  }
}"##,
        )
        .unwrap();
        let mut options = BTreeMap::new();
        options.insert("size".into(), "99".into());
        options.insert("gap".into(), " ".into());
        apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked()).unwrap();
        let written =
            fs::read_to_string(root.join("tf/custom/rayshud/resource/clientscheme_colors.res"))
                .unwrap();
        assert!(written.contains("\"10\""), "{written}");
        assert!(written.contains("\"3\""), "{written}");
        let saved = load_manifest(&profiles, &id).unwrap().hud.unwrap().options;
        assert_eq!(saved["size"], "10");
        assert_eq!(saved["gap"], "3");
        cleanup(&dir);
    }

    fn catalog_match_target_collision(active: bool) {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        if active {
            set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        }

        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert("resource/ui/hudlayout.res", b"source hud\n".to_vec());
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "rayshud-release".into(),
                hash: None,
                source: HudSource::Local,
                options: BTreeMap::new(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();
        let collision_path = "tf/custom/rayshud/materials/unrelated.vmt";
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            collision_path,
            b"unrelated pack\n",
            unlocked(),
        )
        .unwrap();
        if active {
            let live_collision = root.join(collision_path);
            fs::create_dir_all(live_collision.parent().unwrap()).unwrap();
            fs::write(live_collision, b"unrelated pack\n").unwrap();
        }
        let before = load_manifest(&profiles, &id).unwrap();

        let err = match_hud_catalog_to(
            &profiles,
            &root,
            &id,
            "rayshud",
            Some("catalog-hash".into()),
            unlocked(),
        )
        .unwrap_err();
        assert!(matches!(
            err,
            ProfileError::Io(message)
                if message.contains("already belongs to another custom pack")
        ));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, collision_path)).unwrap(),
            b"unrelated pack\n"
        );
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &id,
                "tf/custom/rayshud-release/resource/ui/hudlayout.res",
            ))
            .unwrap(),
            b"source hud\n"
        );
        if active {
            assert_eq!(
                fs::read(root.join("tf/custom/rayshud/materials/unrelated.vmt")).unwrap(),
                b"unrelated pack\n"
            );
            assert_eq!(
                fs::read(root.join("tf/custom/rayshud-release/resource/ui/hudlayout.res")).unwrap(),
                b"source hud\n"
            );
            assert!(!root.join("tf/custom/-rayshud").exists());
            assert!(!root.join("tf/custom/-rayshud-release").exists());
        } else {
            assert!(!root.join("tf/custom/rayshud").exists());
            assert!(!root.join("tf/custom/rayshud-release").exists());
        }
        cleanup(&dir);
    }

    #[test]
    fn active_catalog_match_refuses_a_conflicting_target_pack() {
        catalog_match_target_collision(true);
    }

    #[test]
    fn inactive_catalog_match_refuses_a_conflicting_target_pack() {
        catalog_match_target_collision(false);
    }

    /// A HUD with one option and this many other files, saved and installed.
    fn hud_with_an_option(dir: &Path, others: usize) -> (PathBuf, PathBuf, String) {
        let (profiles, root, id) = active_profile(dir);
        fs::write(root.join("tf/steam.inf"), "appID=440\n").unwrap();
        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert(
            "resource/colors.res",
            b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n".to_vec(),
        );
        for number in 0..others {
            tree.insert(
                format!("resource/ui/{number}.res"),
                format!("{number}\n").into_bytes(),
            );
        }
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        (profiles, root, id)
    }

    fn save_an_option(
        profiles: &Path,
        root: &Path,
        id: &str,
    ) -> Result<ProfileDetail, ProfileError> {
        let schema = crate::hud_apply::parse_hud_schema(
            r##"{"Author": "Test", "Controls": {"Colors": [{
                "Name": "Buff", "Type": "ColorPicker", "Value": "0 153 255 255",
                "Files": {"resource/colors.res": {"Scheme": {"Colors": {"Buff": "$value"}}}}
            }]}}"##,
        )
        .unwrap();
        let options = BTreeMap::from([("Buff".to_string(), "0 153 255 255".to_string())]);
        apply_schema_options_to(profiles, root, id, &schema, options, unlocked())
    }

    fn files_below(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut found = BTreeMap::new();
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.path().is_dir() {
                found.append(&mut files_below(&entry.path()));
            } else {
                found.insert(entry.path(), fs::read(entry.path()).unwrap());
            }
        }
        found
    }

    #[test]
    fn an_option_writes_only_the_files_it_changes() {
        let dir = test_temp_dir();
        let (profiles, root, id) = hud_with_an_option(&dir, 38);
        let before = files_below(&root);
        let looks = std::rc::Rc::new(std::cell::Cell::new(0));
        let counted = looks.clone();
        crate::profile::with_profile_process_sampler(
            move || {
                counted.set(counted.get() + 1);
                Vec::new()
            },
            || save_an_option(&profiles, &root, &id).unwrap(),
        );
        assert!(
            looks.get() < 40,
            "{} looks for one changed file",
            looks.get()
        );
        let changed: Vec<_> = files_below(&root)
            .into_iter()
            .filter(|(path, bytes)| before.get(path) != Some(bytes))
            .map(|(path, _)| path.file_name().unwrap().to_os_string())
            .collect();
        assert_eq!(changed, ["colors.res"]);
        for file in load_manifest(&profiles, &id).unwrap().files {
            let saved = fs::read(exclusive_file_path(&profiles, &id, &file.path)).unwrap();
            assert_eq!(crate::hash::sha256_hex(&saved), file.sha256);
            assert_eq!(fs::read(root.join(&file.path)).unwrap(), saved);
        }
        cleanup(&dir);
    }

    #[test]
    fn an_option_refuses_a_missing_or_damaged_library_file() {
        for name in ["info.vdf", "resource/colors.res", "resource/ui/1.res"] {
            for damage in [None, Some("damaged\n")] {
                let dir = test_temp_dir();
                let (profiles, root, id) = hud_with_an_option(&dir, 2);
                let path = load_manifest(&profiles, &id)
                    .unwrap()
                    .files
                    .into_iter()
                    .find(|file| file.path.ends_with(name))
                    .unwrap()
                    .path;
                let saved = exclusive_file_path(&profiles, &id, &path);
                match damage {
                    Some(text) => fs::write(&saved, text).unwrap(),
                    None => fs::remove_file(&saved).unwrap(),
                }
                let before = (files_below(&profiles), files_below(&root));
                assert!(
                    save_an_option(&profiles, &root, &id).is_err(),
                    "{name} {damage:?}"
                );
                assert_eq!((files_below(&profiles), files_below(&root)), before);
                cleanup(&dir);
            }
        }
    }

    #[test]
    fn an_option_cut_off_anywhere_is_saved_or_not() {
        let dir = test_temp_dir();
        let (profiles, root, id) = hud_with_an_option(&dir, 2);
        let before = files_below(&root);
        save_an_option(&profiles, &root, &id).unwrap();
        let after = files_below(&root);
        let colors = |files: &BTreeMap<PathBuf, Vec<u8>>| {
            files
                .iter()
                .find(|(path, _)| path.ends_with("resource/colors.res"))
                .map(|(_, bytes)| bytes.clone())
        };
        cleanup(&dir);
        let mut outcomes = BTreeSet::new();
        for allowed in 0.. {
            let dir = test_temp_dir();
            let (profiles, root, id) = hud_with_an_option(&dir, 2);
            let looks = std::rc::Rc::new(std::cell::Cell::new(0));
            let counted = looks.clone();
            let game = if cfg!(windows) {
                "tf_win64.exe"
            } else {
                "tf_linux64"
            };
            let _ = crate::profile::with_profile_process_sampler(
                move || {
                    counted.set(counted.get() + 1);
                    if counted.get() > allowed {
                        vec![game.to_string()]
                    } else {
                        Vec::new()
                    }
                },
                || save_an_option(&profiles, &root, &id),
            );
            crate::profile::with_profile_process_sampler(Vec::new, || {
                crate::profile::recover_all_profile_mutations_to(&profiles, &root, unlocked())
                    .unwrap();
            });
            let live = files_below(&root);
            assert_eq!(live.len(), before.len());
            let saved = colors(&live) == colors(&after);
            assert!(saved || colors(&live) == colors(&before));
            outcomes.insert(saved);
            for file in load_manifest(&profiles, &id).unwrap().files {
                let library = fs::read(exclusive_file_path(&profiles, &id, &file.path)).unwrap();
                assert_eq!(crate::hash::sha256_hex(&library), file.sha256);
                assert_eq!(fs::read(root.join(&file.path)).unwrap(), library);
            }
            cleanup(&dir);
            if looks.get() <= allowed {
                break;
            }
        }
        assert_eq!(outcomes.len(), 2);
    }

    #[test]
    fn options_recover_a_preexisting_catalog_record_with_an_import_folder() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let colors = b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n";
        for (rel, bytes) in [
            ("tf/custom/rayshud-release/info.vdf", info_vdf()),
            (
                "tf/custom/rayshud-release/resource/clientscheme_colors.res",
                colors.as_slice(),
            ),
        ] {
            put_exclusive_file_to(&profiles, &root, &id, rel, bytes, unlocked()).unwrap();
        }
        let mut manifest = load_manifest(&profiles, &id).unwrap();
        manifest.hud = Some(rays_record());
        save_manifest(&profiles, &root, &manifest, unlocked()).unwrap();

        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
  "Author": "Test",
  "Controls": {
    "Colors": [{
      "Name": "bh_Health_Buff",
      "Type": "ColorPicker",
      "Value": "0 153 255 255",
      "Files": {
        "resource/clientscheme_colors.res": {
          "Scheme": { "Colors": { "bh_Health_Buff": "$value" } }
        }
      }
    }]
  }
}"##,
        )
        .unwrap();
        let mut options = BTreeMap::new();
        options.insert("bh_Health_Buff".into(), "0 153 255 255".into());
        apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked()).unwrap();

        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest.files.iter().any(|file| {
            file.path == "tf/custom/rayshud-release/resource/clientscheme_colors.res"
        }));
        let written = fs::read_to_string(exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/rayshud-release/resource/clientscheme_colors.res",
        ))
        .unwrap();
        assert!(written.contains("0 153 255 255"), "{written}");
        cleanup(&dir);
    }

    #[test]
    fn install_refuses_while_running() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        let err = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "rayshud".into(),
                hash: None,
                source: HudSource::HudDb,
                options: BTreeMap::new(),
                files_sha256: None,
            },
            [tf2_name()],
        )
        .unwrap_err();
        assert_eq!(err, ProfileError::GameRunning);
        cleanup(&dir);
    }

    #[test]
    fn persist_options_and_reapply_after_update() {
        let dir = test_temp_dir();
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(&dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();

        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert(
            "resource/clientscheme_colors.res",
            b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n"
                .to_vec(),
        );
        tree.insert("#customization/minmode.res", b"off\n".to_vec());
        let mut options = BTreeMap::new();
        options.insert("bh_Health_Buff".into(), "0 153 255 255".into());
        options.insert("minmode".into(), "true".into());
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &tree,
            HudRecord {
                id: "budhud".into(),
                hash: Some("old".into()),
                source: HudSource::HudDb,
                options: options.clone(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();

        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
  "Author": "Test",
  "CustomizationsFolder": "#customization",
  "EnabledFolder": "#customization//_enabled",
  "Controls": {
    "Colors": [
      {
        "Name": "bh_Health_Buff",
        "Type": "ColorPicker",
        "Value": "0 153 255 255",
        "Files": {
          "resource/clientscheme_colors.res": {
            "Scheme": { "Colors": { "bh_Health_Buff": "$value" } }
          }
        }
      }
    ],
    "Extras": [
      {
        "Name": "minmode",
        "Type": "CheckBox",
        "Value": "false",
        "FileName": "minmode.res",
        "WriteCfg": {
          "FileName": "hud_minmode.cfg",
          "TrueText": "cl_hud_minmode 1\n",
          "FalseText": "cl_hud_minmode 0\n"
        }
      }
    ]
  }
}"##,
        )
        .unwrap();
        apply_schema_options_to(&profiles, &root, &id, &schema, options.clone(), unlocked())
            .unwrap();

        let mut fresh = HudTree::default();
        fresh.insert("info.vdf", info_vdf().to_vec());
        fresh.insert(
            "resource/clientscheme_colors.res",
            b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n"
                .to_vec(),
        );
        fresh.insert("#customization/minmode.res", b"off\n".to_vec());
        crate::hud_apply::apply_hud_options_for_layer(
            &mut fresh,
            &schema,
            "budhud",
            &options,
            crate::surface::CfgLayer::Vanilla,
        )
        .unwrap();
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &fresh,
            HudRecord {
                id: "budhud".into(),
                hash: Some("new".into()),
                source: HudSource::HudDb,
                options: options.clone(),
                files_sha256: None,
            },
            unlocked(),
        )
        .unwrap();
        apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked()).unwrap();

        let colors =
            fs::read_to_string(root.join("tf/custom/budhud/resource/clientscheme_colors.res"))
                .unwrap();
        assert!(colors.contains("0 153 255 255"));
        assert_eq!(
            fs::read(root.join("tf/cfg/execs_hud_hud_minmode.cfg")).unwrap(),
            b"cl_hud_minmode 1\n"
        );
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(manifest.hud.as_ref().unwrap().hash.as_deref(), Some("new"));
        assert_eq!(
            manifest
                .hud
                .as_ref()
                .unwrap()
                .options
                .get("minmode")
                .map(String::as_str),
            Some("true")
        );
        cleanup(&dir);
    }

    fn active_profile(dir: &Path) -> (PathBuf, PathBuf, String) {
        let profiles = dir.join("execs").join("profiles");
        let root = tf2_root(dir);
        create_profile_record_to(&profiles, &root, "Main", unlocked()).unwrap();
        let id = load_library_from(&profiles, Some(&root)).unwrap().profiles[0]
            .id
            .clone();
        set_active_profile_to(&profiles, &root, &id, unlocked()).unwrap();
        (profiles, root, id)
    }

    #[test]
    fn install_and_replace_hud_with_long_staged_asset_paths() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let asset = "materials/vgui/replay/thumbnails/flag_icons/objectives_flagpanel_compass_grey_with_red.vtf";
        let mut tree = rays_tree();
        tree.insert(asset, b"original texture".to_vec());
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        tree.insert(asset, b"updated texture".to_vec());
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        let rel = format!("tf/custom/rayshud/{asset}");
        assert_eq!(fs::read(root.join(&rel)).unwrap(), b"updated texture");
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, &rel)).unwrap(),
            b"updated texture"
        );
        assert!(!root.join("tf/custom").join(HUD_BACKUP_CONTAINER).exists());
        let historical = fs::read_dir(profiles.join(&id).join("hud-backups"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path()
            .join("files")
            .join(&rel);
        assert_eq!(fs::read(historical).unwrap(), b"original texture");
    }

    #[test]
    fn trying_owned_huds_does_not_grow_live_or_equivalent_library_backups() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        for name in ["first", "second", "first", "second", "first"] {
            let mut record = rays_record();
            record.id = name.into();
            install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).unwrap();
        }
        assert!(!root.join("tf/custom").join(HUD_BACKUP_CONTAINER).exists());
        assert_eq!(
            fs::read_dir(profiles.join(&id).join("hud-backups"))
                .unwrap()
                .count(),
            2
        );
        fs::create_dir_all(root.join("tf/custom/first/empty/deep")).unwrap();
        return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
        assert!(live_hud_names(&root).is_empty());
        assert!(!root.join("tf/custom").join(HUD_BACKUP_CONTAINER).exists());
        assert_eq!(
            fs::read_dir(profiles.join(&id).join("hud-backups"))
                .unwrap()
                .count(),
            2
        );
        cleanup(&dir);
    }

    const RAYS_REPO: &str = "https://github.com/raysfire/rayshud";

    fn offer_in_catalog(profiles: &Path, hash: &str, repo: &str) {
        let raw = serde_json::json!({
            "name": "rayshud", "author": "a", "hash": hash, "repo": repo,
        });
        let entry = catalog_entry_from_json("rayshud", &raw.to_string(), &"0".repeat(40)).unwrap();
        let cache = HudCatalogCache {
            tree_sha: "0".repeat(40),
            entries: vec![entry],
        };
        save_catalog_cache_to(&profiles.parent().unwrap().join(CATALOG_DIR), &cache).unwrap();
    }

    fn kept_copies(profiles: &Path, root: &Path) -> usize {
        let report = crate::hud_backups::list_hud_backups_to(profiles, root).unwrap();
        assert!(report.unreadable.is_empty());
        report.backups.len()
    }

    #[test]
    fn an_unedited_hud_the_catalog_still_offers_leaves_no_copy() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        offer_in_catalog(&profiles, "abc123", RAYS_REPO);
        let install = |record: HudRecord| {
            install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).unwrap()
        };
        install(rays_record());
        // TF2 leaves its own cache in the folder.
        let cache = root.join("tf/custom/rayshud/sound/sound.cache");
        fs::create_dir_all(cache.parent().unwrap()).unwrap();
        fs::write(&cache, b"cache").unwrap();
        return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
        assert_eq!(kept_copies(&profiles, &root), 0);
        assert!(!root.join("tf/custom/rayshud").exists());

        // Replacing it with another HUD is the same.
        install(rays_record());
        let mut other = rays_record();
        other.id = "other".into();
        other.source = HudSource::Local;
        install(other);
        assert_eq!(kept_copies(&profiles, &root), 0);
        // An imported one can't be downloaded again.
        install(rays_record());
        assert_eq!(kept_copies(&profiles, &root), 1);
        cleanup(&dir);
    }

    #[test]
    fn a_hud_that_would_not_come_back_the_same_is_kept() {
        let edit_live = |_: &Path, root: &Path, _: &str| {
            fs::write(root.join("tf/custom/rayshud/info.vdf"), info_vdf_edited()).unwrap();
        };
        let edit_saved = |profiles: &Path, root: &Path, id: &str| {
            let puts = [("tf/custom/rayshud/resource/ui/hudlayout.res", b"mine\n")];
            let puts = puts.map(|(path, bytes)| (path.to_string(), FileSource::Bytes(bytes)));
            mutate_profile_files_to(
                profiles,
                root,
                id,
                &puts,
                &[],
                ProfileLiveProjection::MirrorIfActive,
                unlocked(),
                |_| Ok(()),
            )
            .unwrap();
        };
        let update = |profiles: &Path, _: &Path, _: &str| {
            offer_in_catalog(profiles, "def456", RAYS_REPO);
        };
        // These links carry no version, so the download may be another one.
        let dropbox = |profiles: &Path, _: &Path, _: &str| {
            offer_in_catalog(
                profiles,
                "abc123",
                "https://www.dropbox.com/s/a/rayshud.zip",
            );
        };
        let gamebanana = |profiles: &Path, _: &Path, _: &str| {
            offer_in_catalog(profiles, "abc123", "https://gamebanana.com/mods/1");
        };
        let delist = |profiles: &Path, _: &Path, _: &str| {
            fs::remove_dir_all(profiles.parent().unwrap().join(CATALOG_DIR)).unwrap();
        };
        let forget = |profiles: &Path, root: &Path, id: &str| {
            let mut manifest = load_manifest(profiles, id).unwrap();
            manifest.hud.as_mut().unwrap().files_sha256 = None;
            save_manifest(profiles, root, &manifest, unlocked()).unwrap();
        };
        let set_option = |profiles: &Path, root: &Path, id: &str| {
            let mut manifest = load_manifest(profiles, id).unwrap();
            let hud = manifest.hud.as_mut().unwrap();
            hud.options.insert("crosshair".into(), "true".into());
            save_manifest(profiles, root, &manifest, unlocked()).unwrap();
        };
        type Change<'a> = &'a dyn Fn(&Path, &Path, &str);
        let changes: [Change<'_>; 8] = [
            &edit_live,
            &edit_saved,
            &update,
            &dropbox,
            &gamebanana,
            &delist,
            &forget,
            &set_option,
        ];
        for (at, change) in changes.iter().enumerate() {
            let dir = test_temp_dir();
            let (profiles, root, id) = active_profile(&dir);
            offer_in_catalog(&profiles, "abc123", RAYS_REPO);
            let tree = rays_tree();
            install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
            change(&profiles, &root, &id);
            return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
            assert_eq!(kept_copies(&profiles, &root), 1, "change {at}");
            cleanup(&dir);
        }
    }

    const LAYOUT: &str = "resource/ui/hudlayout.res";

    fn copies_of(profiles: &Path, root: &Path) -> Vec<crate::hud_backups::HudBackup> {
        let report = crate::hud_backups::list_hud_backups_to(profiles, root).unwrap();
        assert!(report.unreadable.is_empty());
        report.backups
    }

    fn install_other(profiles: &Path, root: &Path, id: &str) {
        let mut other = rays_record();
        other.id = "other".into();
        install_hud_pack_to(profiles, root, id, &rays_tree(), other, unlocked()).unwrap();
    }

    fn absorb_edits(profiles: &Path, root: &Path) {
        let options = crate::absorb::AbsorbOptions {
            cloud_config: None,
            steam_roots: Some(&[]),
        };
        crate::absorb::absorb_owned_to(profiles, root, unlocked(), options).unwrap();
    }

    #[test]
    fn an_edited_hud_leaves_one_copy_with_the_edits() {
        let add = |root: &Path| {
            let added = root.join("tf/custom/rayshud/resource/ui/new.res");
            fs::write(added, b"added\n").unwrap();
        };
        let edit = |root: &Path| {
            add(root);
            fs::write(root.join("tf/custom/rayshud").join(LAYOUT), b"mine\n").unwrap();
        };
        // An edited file needs the original too, unless it can be downloaded.
        type Case<'a> = (&'a dyn Fn(&Path), bool, bool);
        let cases: [Case<'_>; 3] = [
            (&edit, true, false),
            (&edit, false, true),
            (&add, false, false),
        ];
        for (at, (change, absorbed, offered)) in cases.into_iter().enumerate() {
            let dir = test_temp_dir();
            let (profiles, root, id) = active_profile(&dir);
            if offered {
                offer_in_catalog(&profiles, "abc123", RAYS_REPO);
            }
            // One from before, which has nothing to do with this.
            let old = root.join("tf/custom").join(HUD_BACKUP_CONTAINER);
            let old = old.join("c".repeat(32)).join("rayshud");
            fs::create_dir_all(&old).unwrap();
            fs::write(old.join("info.vdf"), info_vdf()).unwrap();
            let tree = rays_tree();
            install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
            change(&root);
            let layout = fs::read(root.join("tf/custom/rayshud").join(LAYOUT)).unwrap();
            if absorbed {
                absorb_edits(&profiles, &root);
            }
            install_other(&profiles, &root, &id);
            assert_eq!(live_hud_keys(&root), ["other"]);
            assert_eq!(fs::read(old.join("info.vdf")).unwrap(), info_vdf());
            let copies = copies_of(&profiles, &root);
            assert_eq!(copies.len(), 2, "case {at}: {copies:?}");
            let new = copies.iter().find(|copy| copy.files > 1).unwrap();
            assert_eq!(new.id.starts_with("library/"), absorbed);
            let kept = crate::hud_backups::backup_hud_folder(&profiles, &root, &new.id).unwrap();
            assert_eq!(fs::read(kept.join("info.vdf")).unwrap(), info_vdf());
            assert_eq!(fs::read(kept.join(LAYOUT)).unwrap(), layout);
            assert_eq!(
                fs::read(kept.join("resource/ui/new.res")).unwrap(),
                b"added\n"
            );
            cleanup(&dir);
        }
    }

    #[test]
    fn a_damaged_folder_never_replaces_the_saved_original() {
        // Where the HUD came from, and what the catalog says of it by now.
        let cases = [
            (HudSource::Local, None),
            (
                HudSource::HudDb,
                Some(("abc123", "https://gamebanana.com/mods/1")),
            ),
            (
                HudSource::HudDb,
                Some(("abc123", "https://www.dropbox.com/s/a/rayshud.zip")),
            ),
            (HudSource::HudDb, Some(("def456", RAYS_REPO))),
            (HudSource::HudDb, None),
        ];
        for (at, (source, offer)) in cases.into_iter().enumerate() {
            for to_stock in [true, false] {
                let dir = test_temp_dir();
                let (profiles, root, id) = active_profile(&dir);
                let mut record = rays_record();
                record.source = source;
                if source == HudSource::Local {
                    record.hash = None;
                }
                let tree = rays_tree();
                install_hud_pack_to(&profiles, &root, &id, &tree, record, unlocked()).unwrap();
                fs::write(root.join("tf/custom/rayshud").join(LAYOUT), b"").unwrap();
                if let Some((hash, repo)) = offer {
                    offer_in_catalog(&profiles, hash, repo);
                }
                if to_stock {
                    return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
                } else {
                    install_other(&profiles, &root, &id);
                }
                let mut layouts: Vec<_> = copies_of(&profiles, &root)
                    .iter()
                    .map(|copy| {
                        let hud = crate::hud_backups::backup_hud_folder(&profiles, &root, &copy.id);
                        fs::read(hud.unwrap().join(LAYOUT)).unwrap()
                    })
                    .collect();
                layouts.sort();
                let original = tree.get(LAYOUT).unwrap().to_vec();
                assert_eq!(layouts, [Vec::new(), original], "case {at}, {to_stock}");
                cleanup(&dir);
            }
        }
    }

    #[test]
    fn both_copies_stay_when_the_edited_folder_lacks_something_saved() {
        let edit = |root: &Path, text: &[u8]| {
            fs::write(root.join("tf/custom/rayshud").join(LAYOUT), text).unwrap();
        };
        let missing_file = |_: &Path, root: &Path, _: &str| {
            fs::remove_file(root.join("tf/custom/rayshud").join(LAYOUT)).unwrap();
            fs::write(root.join("tf/custom/rayshud/notes.txt"), b"notes").unwrap();
        };
        // The first edit is only in the profile, and the second one only in TF2.
        let second_edit = |profiles: &Path, root: &Path, _: &str| {
            edit(root, b"first edit\n");
            absorb_edits(profiles, root);
            edit(root, b"second edit\n");
        };
        let options = |profiles: &Path, root: &Path, id: &str| {
            let mut manifest = load_manifest(profiles, id).unwrap();
            let hud = manifest.hud.as_mut().unwrap();
            hud.options.insert("crosshair".into(), "true".into());
            save_manifest(profiles, root, &manifest, unlocked()).unwrap();
            edit(root, b"mine\n");
        };
        type Change<'a> = &'a dyn Fn(&Path, &Path, &str);
        let changes: [Change<'_>; 3] = [&missing_file, &second_edit, &options];
        for (at, change) in changes.iter().enumerate() {
            let dir = test_temp_dir();
            let (profiles, root, id) = active_profile(&dir);
            let tree = rays_tree();
            install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
            change(&profiles, &root, &id);
            install_other(&profiles, &root, &id);
            assert_eq!(copies_of(&profiles, &root).len(), 2, "change {at}");
            cleanup(&dir);
        }
    }

    #[test]
    fn an_edit_that_arrives_while_the_folder_is_kept_stops_the_replacement() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let tree = rays_tree();
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        fs::write(root.join("tf/custom/rayshud/notes.txt"), b"notes").unwrap();
        let mut other = rays_record();
        other.id = "other".into();
        let live = root.join("tf/custom/rayshud").join(LAYOUT);
        let late = || {
            fs::remove_file(&live).unwrap();
            Ok(())
        };
        let result = install_hud_pack_with_cfgs_checked_to(
            &profiles,
            &root,
            &id,
            &tree,
            other,
            &[],
            unlocked(),
            Some(&late),
        );
        assert!(result.unwrap_err().message().contains("kept copy changed"));
        assert!(root.join("tf/custom/rayshud/notes.txt").is_file());
        assert!(!root.join("tf/custom/other").exists());
        assert_eq!(
            load_manifest(&profiles, &id).unwrap().hud.unwrap().id,
            "rayshud"
        );
        cleanup(&dir);
    }

    #[test]
    fn a_kept_copy_that_changes_meanwhile_is_not_relied_on() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let tree = rays_tree();
        let install = |precommit: Option<&dyn Fn() -> Result<(), ProfileError>>, name: &str| {
            let mut record = rays_record();
            record.id = name.into();
            let running = unlocked();
            install_hud_pack_with_cfgs_checked_to(
                &profiles,
                &root,
                &id,
                &tree,
                record,
                &[],
                running,
                precommit,
            )
        };
        install(None, "rayshud").unwrap();
        install(None, "other").unwrap();
        install(None, "rayshud").unwrap();
        let copies = copies_of(&profiles, &root);
        let copy = copies.iter().find(|copy| copy.name == "rayshud").unwrap();
        let kept = crate::hud_backups::backup_hud_folder(&profiles, &root, &copy.id).unwrap();
        let late = || {
            fs::write(kept.join(LAYOUT), b"").unwrap();
            Ok(())
        };
        let error = install(Some(&late), "other").unwrap_err();
        assert!(error.message().contains("kept copy changed"));
        assert_eq!(live_hud_keys(&root), ["rayshud"]);
        let hud = load_manifest(&profiles, &id).unwrap().hud.unwrap();
        assert_eq!(hud.id, "rayshud");
        cleanup(&dir);
    }

    #[test]
    fn files_an_outdated_folder_already_had_are_kept_with_the_hud() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        offer_in_catalog(&profiles, "abc123", RAYS_REPO);
        let mine = "tf/custom/rayshud/resource/ui/mine.res";
        let puts = [(mine.to_string(), FileSource::Bytes(b"mine\n"))];
        mutate_profile_files_to(
            &profiles,
            &root,
            &id,
            &puts,
            &[],
            ProfileLiveProjection::MirrorIfActive,
            unlocked(),
            |_| Ok(()),
        )
        .unwrap();
        let tree = rays_tree();
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest.files.iter().any(|file| file.path == mine));
        assert_eq!(manifest.hud.unwrap().files_sha256, None);

        return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
        assert!(!root.join(mine).exists());
        let copies = fs::read_dir(profiles.join(&id).join("hud-backups")).unwrap();
        let copies: Vec<_> = copies.map(|copy| copy.unwrap().path()).collect();
        assert_eq!(copies.len(), 1);
        let kept = copies[0].join("files").join(mine);
        assert_eq!(fs::read(kept).unwrap(), b"mine\n");
        cleanup(&dir);
    }

    fn info_vdf_edited() -> Vec<u8> {
        [info_vdf(), b"// mine\n"].concat()
    }

    #[test]
    fn owned_hud_no_backup_path_rechecks_new_unowned_files_before_commit() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let injected = std::rc::Rc::new(std::cell::Cell::new(false));
        let fired = injected.clone();
        let notes = root.join("tf/custom/rayshud/notes.txt");
        let staging = profiles.join(&id).join(".mutation-data");
        let result = crate::profile::with_profile_process_sampler(
            move || {
                if staging.is_dir() && !fired.replace(true) {
                    fs::write(&notes, b"arrived during staging").unwrap();
                }
                Vec::new()
            },
            || {
                let record = HudRecord {
                    id: "otherhud".into(),
                    ..rays_record()
                };
                install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked())
            },
        );
        assert!(injected.get());
        assert!(result.unwrap_err().message().contains("changed"));
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(
            fs::read(root.join("tf/custom/rayshud/notes.txt")).unwrap(),
            b"arrived during staging"
        );
        cleanup(&dir);
    }

    /// Install a HUD and stop where a closed app would, with the first file in
    /// place and the next one half copied.
    fn cut_off_install(profiles: &Path, root: &Path, id: &str) {
        fs::write(root.join("tf/steam.inf"), "appID=440\n").unwrap();
        let hud = root.join("tf/custom/rayshud");
        let (first, journal) = (
            hud.join("info.vdf"),
            profiles.join(id).join(".mutation-journal.json"),
        );
        let install = std::panic::AssertUnwindSafe(|| {
            crate::profile::with_profile_process_sampler(
                move || {
                    let written = journal.is_file()
                        && fs::read(&first).is_ok_and(|bytes| bytes == info_vdf());
                    assert!(!written, "the app closed");
                    Vec::new()
                },
                || install_hud_pack_to(profiles, root, id, &rays_tree(), rays_record(), unlocked()),
            )
        });
        assert!(std::panic::catch_unwind(install).is_err());
        fs::create_dir_all(hud.join("resource/ui")).unwrap();
        fs::write(hud.join("resource/ui/hudlayout.res.execs-part"), b"half").unwrap();
    }

    #[test]
    fn an_install_cut_off_by_closing_the_app_leaves_no_folder() {
        for own_folder in [false, true] {
            let dir = test_temp_dir();
            let (profiles, root, id) = active_profile(&dir);
            let hud = root.join("tf/custom/rayshud");
            if own_folder {
                fs::create_dir_all(&hud).unwrap();
            }
            cut_off_install(&profiles, &root, &id);
            crate::profile::recover_all_profile_mutations_to(&profiles, &root, unlocked()).unwrap();
            assert!(load_manifest(&profiles, &id).unwrap().hud.is_none());
            assert_eq!(hud.exists(), own_folder);
            if own_folder {
                assert_eq!(fs::read_dir(&hud).unwrap().count(), 0);
            }
            cleanup(&dir);
        }
    }

    #[test]
    fn an_update_cut_off_by_closing_the_app_puts_the_hud_back() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let mut old = rays_tree();
        old.files
            .insert("info.vdf".into(), [info_vdf(), b"\n"].concat());
        install_hud_pack_to(&profiles, &root, &id, &old, rays_record(), unlocked()).unwrap();
        let hud = root.join("tf/custom/rayshud");
        fs::write(hud.join("notes.txt"), b"mine").unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        cut_off_install(&profiles, &root, &id);
        crate::profile::recover_all_profile_mutations_to(&profiles, &root, unlocked()).unwrap();
        assert_eq!(load_manifest(&profiles, &id).unwrap(), before);
        assert_eq!(fs::read(hud.join("notes.txt")).unwrap(), b"mine");
        assert_eq!(
            fs::read(hud.join("info.vdf")).unwrap(),
            old.files["info.vdf"]
        );
        assert!(!hud.join("resource/ui/hudlayout.res.execs-part").exists());
        assert!(!root.join("tf/custom").join(HUD_BACKUP_CONTAINER).exists());
        cleanup(&dir);
    }

    fn preserved_hud(root: &Path, name: &str) -> PathBuf {
        let found: Vec<PathBuf> = fs::read_dir(root.join("tf/custom").join(HUD_BACKUP_CONTAINER))
            .unwrap()
            .map(|entry| entry.unwrap().path().join(name))
            .filter(|path| path.is_dir())
            .collect();
        assert_eq!(found.len(), 1, "one untouched backup of {name}: {found:?}");
        found.into_iter().next().unwrap()
    }

    #[test]
    fn oxide_to_colly_preserves_edits_without_a_second_mounted_hud_or_absorb_prompt() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let mut record = rays_record();
        record.id = "grape-oxide".into();
        install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).unwrap();
        let old = root.join("tf/custom/grape-oxide");
        fs::write(old.join("resource/ui/hudlayout.res"), b"my oxide edit\n").unwrap();
        fs::write(old.join("notes.txt"), b"untracked notes\n").unwrap();
        fs::write(old.join("unfinished.execs-part"), b"preserve every byte\n").unwrap();

        let mut colly = rays_record();
        colly.id = "colly-hud".into();
        install_hud_pack_to(&profiles, &root, &id, &rays_tree(), colly, unlocked()).unwrap();
        let mounted = live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        assert_eq!(mounted[0].name, "colly-hud");
        let backup = preserved_hud(&root, "grape-oxide");
        assert_eq!(
            fs::read(backup.join("resource/ui/hudlayout.res")).unwrap(),
            b"my oxide edit\n"
        );
        assert_eq!(
            fs::read(backup.join("notes.txt")).unwrap(),
            b"untracked notes\n"
        );
        let result = crate::absorb::absorb_owned_to(
            &profiles,
            &root,
            unlocked(),
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        )
        .unwrap();
        assert!(!result.delta.has_pack_changes(), "{:?}", result.delta);
        assert_eq!(
            fs::read(backup.join("unfinished.execs-part")).unwrap(),
            b"preserve every byte\n"
        );
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(hud_packs(&manifest.files), ["colly-hud"]);
        assert!(manifest.ignored_packs.is_empty());
        cleanup(&dir);
    }

    #[test]
    fn install_moves_legacy_ignored_oxide_beneath_the_backup_container() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let old = root.join("tf/custom/-grape-oxide");
        fs::create_dir_all(old.join("resource/ui")).unwrap();
        fs::write(old.join("info.vdf"), info_vdf()).unwrap();
        fs::write(old.join("resource/ui/hudlayout.res"), b"legacy oxide\n").unwrap();
        let mut manifest = load_manifest(&profiles, &id).unwrap();
        manifest.ignored_packs.push("grape-oxide".into());
        save_manifest(&profiles, &root, &manifest, unlocked()).unwrap();
        let mut record = rays_record();
        record.id = "colly-hud".into();
        install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).unwrap();
        assert!(!old.exists());
        let mounted = live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        assert_eq!(mounted[0].name, "colly-hud");
        assert_eq!(
            fs::read(preserved_hud(&root, "-grape-oxide").join("resource/ui/hudlayout.res"))
                .unwrap(),
            b"legacy oxide\n"
        );
        let delta = crate::absorb::scan_absorb_delta_to(
            &profiles,
            &root,
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        )
        .unwrap();
        assert!(!delta.has_pack_changes(), "{delta:?}");
        cleanup(&dir);
    }

    #[test]
    fn a_blocked_backup_container_refuses_before_replacing_any_hud_bytes() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        fs::write(
            root.join("tf/custom").join(HUD_BACKUP_CONTAINER),
            b"unrelated file\n",
        )
        .unwrap();
        let mut record = rays_record();
        record.id = "colly-hud".into();
        assert!(
            install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).is_err()
        );
        let after = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after.files, before.files);
        assert_eq!(after.hud, before.hud);
        assert_eq!(
            fs::read(root.join("tf/custom/rayshud/info.vdf")).unwrap(),
            info_vdf()
        );
        assert!(!root.join("tf/custom/colly-hud").exists());
        cleanup(&dir);
    }

    #[test]
    fn ordinary_absorb_heals_legacy_oxide_but_still_prompts_for_new_external_huds() {
        for ignored in [false, true] {
            let dir = test_temp_dir();
            let (profiles, root, id) = active_profile(&dir);
            let mut record = rays_record();
            record.id = "colly-hud".into();
            install_hud_pack_to(&profiles, &root, &id, &rays_tree(), record, unlocked()).unwrap();
            put_exclusive_file_to(
                &profiles,
                &root,
                &id,
                "tf/custom/grape-oxide/info.vdf",
                b"\"HUD\" { \"ui_version\" \"3\" } // older recorded HUD\n",
                unlocked(),
            )
            .unwrap();
            let legacy = root.join("tf/custom/-grape-oxide");
            fs::create_dir_all(&legacy).unwrap();
            fs::write(
                legacy.join("info.vdf"),
                b"\"HUD\" { \"ui_version\" \"3\" } // legacy oxide bytes\n",
            )
            .unwrap();
            fs::create_dir_all(root.join("tf/custom/-colly-hud")).unwrap();
            fs::write(
                root.join("tf/custom/-colly-hud/info.vdf"),
                b"\"HUD\" { \"ui_version\" \"3\" } // older Colly update\n",
            )
            .unwrap();
            fs::create_dir_all(root.join("tf/custom/external")).unwrap();
            fs::write(root.join("tf/custom/external/info.vdf"), info_vdf()).unwrap();
            if ignored {
                let mut manifest = load_manifest(&profiles, &id).unwrap();
                manifest.ignored_packs.push("grape-oxide".into());
                save_manifest(&profiles, &root, &manifest, unlocked()).unwrap();
            }
            let opts = || crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            };
            let locked = crate::absorb::absorb_owned_to(&profiles, &root, ["tf_win64.exe"], opts());
            assert_eq!(locked.unwrap_err(), ProfileError::GameRunning);
            assert!(legacy.is_dir());
            for _ in 0..2 {
                let result =
                    crate::absorb::absorb_owned_to(&profiles, &root, unlocked(), opts()).unwrap();
                assert_eq!(result.delta.packs_added, ["-colly-hud", "external"]);
                assert!(result.delta.packs_removed.is_empty());
            }
            assert!(!legacy.exists());
            assert!(root.join("tf/custom/-colly-hud").exists());
            assert_eq!(
                fs::read(root.join("tf/custom/-colly-hud/info.vdf")).unwrap(),
                b"\"HUD\" { \"ui_version\" \"3\" } // older Colly update\n"
            );
            assert_eq!(
                fs::read(preserved_hud(&root, "-grape-oxide").join("info.vdf")).unwrap(),
                b"\"HUD\" { \"ui_version\" \"3\" } // legacy oxide bytes\n"
            );
            assert!(root.join("tf/custom/external/info.vdf").is_file());
            assert!(root.join("tf/custom/colly-hud/info.vdf").is_file());
            cleanup(&dir);
        }
    }

    #[test]
    fn ordinary_absorb_retains_an_owned_dashed_hud_and_its_edits() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let old_rel = "tf/custom/-execs-oldhud/info.vdf";
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            old_rel,
            b"\"HUD\" { \"ui_version\" \"3\" } // library HUD\n",
            unlocked(),
        )
        .unwrap();
        fs::create_dir_all(root.join("tf/custom/-execs-oldhud")).unwrap();
        fs::write(
            root.join(old_rel),
            b"\"HUD\" { \"ui_version\" \"3\" } // edited old HUD\n",
        )
        .unwrap();
        let result = crate::absorb::absorb_owned_to(
            &profiles,
            &root,
            unlocked(),
            crate::absorb::AbsorbOptions {
                cloud_config: None,
                steam_roots: Some(&[]),
            },
        )
        .unwrap();
        assert!(!result.delta.has_pack_changes(), "{:?}", result.delta);
        assert_eq!(live_hud_names(&root).len(), 2);
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, old_rel)).unwrap(),
            b"\"HUD\" { \"ui_version\" \"3\" } // edited old HUD\n"
        );
        assert_eq!(
            fs::read(root.join(old_rel)).unwrap(),
            b"\"HUD\" { \"ui_version\" \"3\" } // edited old HUD\n"
        );
        assert!(load_manifest(&profiles, &id)
            .unwrap()
            .files
            .iter()
            .any(|file| file.path == old_rel));
        cleanup(&dir);
    }

    fn rays_tree() -> HudTree {
        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert("resource/ui/hudlayout.res", b"new\n".to_vec());
        tree
    }

    fn rays_record() -> HudRecord {
        HudRecord {
            id: "rayshud".into(),
            hash: Some("abc123".into()),
            source: HudSource::HudDb,
            options: BTreeMap::new(),
            files_sha256: None,
        }
    }

    /// A manually installed `tf/custom/RaysHUD/` absorbed into the profile
    /// resolves as `rayshud`, and "Apply options" must find its files: the
    /// prefix strip was case-sensitive, so it found none.
    #[test]
    fn hud_tree_from_profile_matches_by_key_not_folder_spelling() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        for (rel, bytes) in [
            ("tf/custom/RaysHUD/info.vdf", info_vdf()),
            (
                "tf/custom/RaysHUD/resource/ui/hudlayout.res",
                b"x\n".as_slice(),
            ),
            ("tf/custom/otherpack/materials/a.vmt", b"vmt\n".as_slice()),
        ] {
            put_exclusive_file_to(&profiles, &root, &id, rel, bytes, unlocked()).unwrap();
        }
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(resolve_hud(&manifest).unwrap().record.id, "rayshud");
        assert_eq!(
            manifest_hud_folder(&manifest.files, "rayshud").as_deref(),
            Some("RaysHUD")
        );
        assert_eq!(manifest_hud_folder(&manifest.files, "budhud"), None);
        assert_eq!(
            hud_file_rel("tf/custom/RaysHUD/resource/ui/hudlayout.res", "rayshud"),
            Some("resource/ui/hudlayout.res")
        );
        assert_eq!(hud_file_rel("tf/custom/otherpack/a.vmt", "rayshud"), None);
        assert_eq!(hud_file_rel("tf/custom/RaysHUD", "rayshud"), None);

        let tree = load_hud_tree_from_profile(&profiles, &id, "rayshud").unwrap();
        assert_eq!(tree.files.len(), 2);
        assert_eq!(
            tree.get("resource/ui/hudlayout.res"),
            Some(b"x\n".as_slice())
        );
        cleanup(&dir);
    }

    /// Saving options for an absorbed `RaysHUD` must write back into the
    /// folder the manifest spells, not open a second `rayshud/` entry.
    #[test]
    fn schema_options_write_into_the_manifest_folder_spelling() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let colors = b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n";
        for (rel, bytes) in [
            ("tf/custom/RaysHUD/info.vdf", info_vdf()),
            (
                "tf/custom/RaysHUD/resource/clientscheme_colors.res",
                colors.as_slice(),
            ),
        ] {
            put_exclusive_file_to(&profiles, &root, &id, rel, bytes, unlocked()).unwrap();
        }
        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
  "Author": "Test",
  "Controls": {
    "Colors": [
      {
        "Name": "bh_Health_Buff",
        "Type": "ColorPicker",
        "Value": "0 153 255 255",
        "Files": {
          "resource/clientscheme_colors.res": {
            "Scheme": { "Colors": { "bh_Health_Buff": "$value" } }
          }
        }
      }
    ]
  }
}"##,
        )
        .unwrap();
        let mut options = BTreeMap::new();
        options.insert("bh_Health_Buff".into(), "0 153 255 255".into());
        // The inferred HUD has no record yet; give it one so options persist.
        match_hud_catalog_to(&profiles, &root, &id, "rayshud", None, unlocked()).unwrap();
        apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked()).unwrap();

        let manifest = load_manifest(&profiles, &id).unwrap();
        let paths: Vec<&str> = manifest
            .files
            .iter()
            .map(|file| file.path.as_str())
            .filter(|path| path.starts_with("tf/custom/"))
            .collect();
        assert!(
            paths
                .iter()
                .all(|path| path.starts_with("tf/custom/RaysHUD/")),
            "{paths:?}"
        );
        let written = fs::read_to_string(exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/RaysHUD/resource/clientscheme_colors.res",
        ))
        .unwrap();
        assert!(written.contains("0 153 255 255"), "{written}");
        cleanup(&dir);
    }

    /// The pane lists an option the HUD's files cannot take as unavailable;
    /// saving keeps its stored value, applies the rest, and adds no file.
    #[test]
    fn options_that_do_not_fit_the_installed_hud_are_listed_and_left_alone() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let colors = b"\"Scheme\"\n{\n\t\"Colors\"\n\t{\n\t\t\"bh_Health_Buff\"\t\t\"255 0 0 255\"\n\t}\n}\n";
        for (rel, bytes) in [
            ("tf/custom/RaysHUD/info.vdf", info_vdf()),
            (
                "tf/custom/RaysHUD/resource/clientscheme_colors.res",
                colors.as_slice(),
            ),
            // Not text, and not something the schema edits: never read.
            (
                "tf/custom/RaysHUD/resource/fonts/hud.ttf",
                [0u8, 159, 146, 150].as_slice(),
            ),
        ] {
            put_exclusive_file_to(&profiles, &root, &id, rel, bytes, unlocked()).unwrap();
        }
        let schema = crate::hud_apply::parse_hud_schema(
            r##"{"Controls":{"Options":[
  {"Name":"bh_Health_Buff","Type":"ColorPicker","Value":"0 153 255 255",
   "Files":{"resource/clientscheme_colors.res":{"Scheme":{"Colors":{"bh_Health_Buff":"$value"}}}}},
  {"Name":"chat","Label":"Chat on top","Type":"Checkbox","Value":"false",
   "Files":{"resource/ui/basechat.res":{"HudChat":{"ypos":{"true":"30","false":"295"}}}}}
]}}"##,
        )
        .unwrap();
        match_hud_catalog_to(&profiles, &root, &id, "rayshud", None, unlocked()).unwrap();

        let view = hud_schema_view_to(&profiles, &id, &schema).unwrap();
        let controls = &view.sections[0].controls;
        assert!(controls[0].unavailable_reason.is_none());
        assert!(controls[1]
            .unavailable_reason
            .as_deref()
            .unwrap()
            .contains("resource/ui/basechat.res"));

        let refused = apply_schema_options_to(
            &profiles,
            &root,
            &id,
            &schema,
            BTreeMap::from([("chat".into(), "true".into())]),
            unlocked(),
        )
        .unwrap_err();
        assert!(refused.message().contains("Chat on top is unavailable"));

        apply_schema_options_to(
            &profiles,
            &root,
            &id,
            &schema,
            BTreeMap::from([("bh_Health_Buff".into(), "1 2 3 255".into())]),
            unlocked(),
        )
        .unwrap();
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest
            .files
            .iter()
            .all(|file| !file.path.ends_with("basechat.res")));
        let written = fs::read_to_string(exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/RaysHUD/resource/clientscheme_colors.res",
        ))
        .unwrap();
        assert!(written.contains("1 2 3 255"), "{written}");
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &id,
                "tf/custom/RaysHUD/resource/fonts/hud.ttf"
            ))
            .unwrap(),
            [0u8, 159, 146, 150]
        );

        // Options exist when the index lists the HUD, by repository for a
        // catalog install.
        let index = |file: &str, repo: &str| {
            crate::hud_schema_index::parse_schema_folder(&format!(
                r#"{{"commit":"abc","schemas":[{{"file":"{file}","github":"{repo}"}}]}}"#
            ))
            .unwrap()
            .1
        };
        let by_name = index("rayshud.json", "https://github.com/raysfire/rayshud");
        assert!(hud_ui_state(&manifest, &[], &by_name).schema_supported);
        let other = index("flawhud.json", "https://github.com/CriticalFlaw/flawhud");
        assert!(!hud_ui_state(&manifest, &[], &other).schema_supported);
        let renamed = index("rays.json", "https://github.com/RaysFire/RaysHUD/");
        assert!(!hud_ui_state(&manifest, &[], &renamed).schema_supported);
        let mut record = manifest.hud.clone().unwrap();
        record.source = HudSource::HudDb;
        let catalog = [catalog_entry_from_json(
            "rayshud",
            r#"{"name":"rayshud","author":"raysfire","repo":"https://github.com/raysfire/rayshud","hash":"abc123"}"#,
            "1111111111111111111111111111111111111111",
        )
        .unwrap()];
        assert_eq!(
            schema_index_entry_for(&renamed, &record, &catalog)
                .unwrap()
                .file,
            "rays.json"
        );
        record.source = HudSource::Local;
        assert!(schema_index_entry_for(&renamed, &record, &catalog).is_none());
        cleanup(&dir);
    }

    /// Catalog Update on a profile whose HUD was absorbed as `RaysHUD`: the
    /// live folder with the same identity but another spelling must not stay
    /// mounted next to the fresh `rayshud/` on either platform.
    #[test]
    fn install_replaces_a_live_folder_that_differs_only_in_case() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/RaysHUD/info.vdf",
            b"old\n",
            unlocked(),
        )
        .unwrap();
        let custom = root.join("tf").join("custom");
        fs::create_dir_all(custom.join("RaysHUD")).unwrap();
        fs::write(custom.join("RaysHUD").join("info.vdf"), b"old\n").unwrap();

        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();

        let mounted = live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        assert_eq!(mounted[0].name, "rayshud");
        assert_eq!(
            fs::read(custom.join("rayshud").join("info.vdf")).unwrap(),
            info_vdf()
        );
        assert!(preserved_hud(&root, "RaysHUD").is_dir());
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert!(manifest
            .files
            .iter()
            .all(|file| !file.path.starts_with("tf/custom/RaysHUD/")));
        cleanup(&dir);
    }

    /// A stray `RaysHUD` the profile never absorbed shares the new HUD's key
    /// but not its folder: it must be preserved outside the mounted roots.
    #[test]
    fn install_preserves_a_stray_folder_that_shares_the_key() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let custom = root.join("tf").join("custom");
        fs::create_dir_all(custom.join("RaysHUD")).unwrap();
        fs::write(custom.join("RaysHUD").join("info.vdf"), b"stray\n").unwrap();

        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();

        assert!(preserved_hud(&root, "RaysHUD").is_dir());
        assert_eq!(
            fs::read(custom.join("rayshud").join("info.vdf")).unwrap(),
            info_vdf()
        );
        let mounted = live_hud_names(&root);
        assert_eq!(mounted.len(), 1, "{mounted:?}");
        cleanup(&dir);
    }

    /// A drifted target folder may no longer contain a HUD marker, but it
    /// still has to be moved out of the destination before the fresh HUD is
    /// projected. Otherwise its untracked files are silently merged into the
    /// newly mounted pack.
    #[test]
    fn install_preserves_a_non_hud_target_without_merging_its_files() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let custom = root.join("tf").join("custom");
        let stale = custom.join("RaysHUD");
        fs::create_dir_all(stale.join("materials")).unwrap();
        fs::write(stale.join("materials/leftover.vmt"), b"untracked\n").unwrap();

        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();

        assert!(!custom
            .join("rayshud")
            .join("materials/leftover.vmt")
            .exists());
        assert_eq!(
            fs::read(preserved_hud(&root, "RaysHUD").join("materials/leftover.vmt")).unwrap(),
            b"untracked\n"
        );
        assert_eq!(
            fs::read(custom.join("rayshud/info.vdf")).unwrap(),
            info_vdf()
        );
        cleanup(&dir);
    }

    /// Live HUD files land through temp + rename: no `.execs-part` sibling
    /// survives and the bytes match the library copy.
    #[test]
    fn install_writes_live_files_atomically() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let live = root.join("tf/custom/rayshud/resource/ui/hudlayout.res");
        assert_eq!(fs::read(&live).unwrap(), b"new\n");
        assert!(!crate::hash::part_path(&live).exists());
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &id,
                "tf/custom/rayshud/resource/ui/hudlayout.res"
            ))
            .unwrap(),
            b"new\n"
        );
        cleanup(&dir);
    }

    /// Both legacy dashed and plain folders must leave the mounted roots.
    #[test]
    fn live_hud_names_keep_every_spelling_and_both_are_preserved() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let custom = root.join("tf").join("custom");
        for name in ["-foo", "foo"] {
            fs::create_dir_all(custom.join(name)).unwrap();
            fs::write(custom.join(name).join("info.vdf"), info_vdf()).unwrap();
        }
        let huds = live_hud_names(&root);
        assert_eq!(huds.len(), 2, "{huds:?}");
        assert_eq!(huds[0].name, "foo");
        assert_eq!(huds[1].name, "-foo");
        assert_eq!(
            live_hud_keys(&root),
            vec!["foo".to_string(), "-foo".to_string()]
        );

        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        assert!(!custom.join("foo").exists());
        assert!(!custom.join("-foo").exists());
        assert!(preserved_hud(&root, "foo").is_dir());
        assert!(preserved_hud(&root, "-foo").is_dir());
        assert!(custom.join("rayshud").is_dir());
        assert_eq!(live_hud_names(&root).len(), 1);
        cleanup(&dir);
    }

    /// Every destination is validated before the previous HUD is removed, so
    /// a bad entry name leaves the profile exactly as it was.
    #[test]
    fn install_refuses_a_bad_entry_before_removing_the_old_hud() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        fs::create_dir_all(root.join("tf/custom/oldhud")).unwrap();
        fs::write(root.join("tf/custom/oldhud/info.vdf"), b"old\n").unwrap();
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/oldhud/info.vdf",
            b"old\n",
            unlocked(),
        )
        .unwrap();
        let before = load_manifest(&profiles, &id).unwrap();

        let mut escaping = rays_tree();
        escaping.insert("../evil.res", b"nope\n".to_vec());
        let err = install_hud_pack_to(&profiles, &root, &id, &escaping, rays_record(), unlocked())
            .unwrap_err();
        assert_eq!(err, ProfileError::InvalidPath);

        let mut forbidden = rays_tree();
        forbidden.insert("steam.inf", b"appID=1\n".to_vec());
        let err = install_hud_pack_to(&profiles, &root, &id, &forbidden, rays_record(), unlocked())
            .unwrap_err();
        assert!(matches!(err, ProfileError::ForbiddenPath(_)), "{err:?}");

        let mut outdated = rays_tree();
        outdated.insert("info.vdf", b"\"HUD\" { \"ui_version\" \"2\" }".to_vec());
        let err = install_hud_pack_to(&profiles, &root, &id, &outdated, rays_record(), unlocked())
            .unwrap_err();
        assert!(err.message().contains("UI version 2"));

        let after = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after.files, before.files);
        assert_eq!(after.hud, before.hud);
        assert!(exclusive_file_path(&profiles, &id, "tf/custom/oldhud/info.vdf").is_file());
        assert_eq!(
            fs::read(root.join("tf/custom/oldhud/info.vdf")).unwrap(),
            b"old\n"
        );
        assert!(!root.join("tf/custom/rayshud").exists());
        cleanup(&dir);
    }

    /// A live-path failure after the library files were staged must restore
    /// both the old payload and HUD record instead of leaving a half-install.
    #[cfg(unix)]
    #[test]
    fn install_rolls_back_profile_and_record_when_live_projection_fails() {
        use std::os::unix::fs::symlink;

        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let before = load_manifest(&profiles, &id).unwrap();
        let custom = root.join("tf/custom");
        let outside = dir.join("outside-custom");
        fs::create_dir_all(&outside).unwrap();
        fs::remove_dir(&custom).unwrap();
        symlink(&outside, &custom).unwrap();

        let err = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap_err();
        assert!(err.message().contains("link"), "{err:?}");
        let after = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after.files, before.files);
        assert_eq!(after.hud, before.hud);
        assert!(!exclusive_file_path(&profiles, &id, "tf/custom/rayshud/info.vdf").exists());
        assert!(!outside.join("rayshud/info.vdf").exists());
        cleanup(&dir);
    }

    /// Tree edits, generated cfgs, autoexec lines, and the option record are a
    /// single transaction. A failure publishing to the active live pack must
    /// restore every library byte and metadata field.
    #[cfg(unix)]
    #[test]
    fn option_apply_rolls_back_tree_cfg_autoexec_and_record_together() {
        use std::os::unix::fs::symlink;

        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let mut tree = HudTree::default();
        tree.insert("info.vdf", info_vdf().to_vec());
        tree.insert(
            "resource/clientscheme_colors.res",
            b"\"Scheme\" { \"Colors\" { \"Health\" \"255 0 0 255\" } }\n".to_vec(),
        );
        install_hud_pack_to(&profiles, &root, &id, &tree, rays_record(), unlocked()).unwrap();
        let before = load_manifest(&profiles, &id).unwrap();
        let before_bytes = fs::read(exclusive_file_path(
            &profiles,
            &id,
            "tf/custom/rayshud/resource/clientscheme_colors.res",
        ))
        .unwrap();

        let live_pack = root.join("tf/custom/rayshud");
        fs::remove_dir_all(&live_pack).unwrap();
        let outside = dir.join("outside-options");
        fs::create_dir_all(&outside).unwrap();
        symlink(&outside, &live_pack).unwrap();

        let schema = crate::hud_apply::parse_hud_schema(
            r##"{
              "Author":"Test",
              "Controls":{"Colors":[{
                "Name":"Health","Type":"ColorPicker","Value":"0 255 0 255",
                "Files":{"resource/clientscheme_colors.res":{
                  "Scheme":{"Colors":{"Health":"$value"}}
                }}
              }]}
            }"##,
        )
        .unwrap();
        let mut options = BTreeMap::new();
        options.insert("Health".into(), "0 255 0 255".into());
        let err = apply_schema_options_to(&profiles, &root, &id, &schema, options, unlocked())
            .unwrap_err();
        assert!(err.message().contains("link"), "{err:?}");

        let after = load_manifest(&profiles, &id).unwrap();
        assert_eq!(after.files, before.files);
        assert_eq!(after.hud, before.hud);
        assert_eq!(
            fs::read(exclusive_file_path(
                &profiles,
                &id,
                "tf/custom/rayshud/resource/clientscheme_colors.res",
            ))
            .unwrap(),
            before_bytes
        );
        assert!(!outside.join("resource/clientscheme_colors.res").exists());
        assert!(!exclusive_file_path(&profiles, &id, "tf/cfg/execs_hud_Health.cfg").exists());
        cleanup(&dir);
    }

    /// A non-UTF-8 autoexec is not an empty one. Adding exec lines is refused
    /// with a clear error; with nothing to add it is left untouched.
    #[test]
    fn sync_hud_exec_lines_refuses_a_binary_autoexec() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let binary: &[u8] = &[0xff, 0xfe, 0x00, 0x80, b'x'];
        put_exclusive_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/autoexec.cfg",
            binary,
            unlocked(),
        )
        .unwrap();
        let stems = vec!["execs_hud_minmode".to_string()];
        let err = sync_hud_exec_lines_to(&profiles, &root, &id, &stems, &[]).unwrap_err();
        assert!(
            matches!(err, ProfileError::Io(ref msg) if msg.contains("not a text file")),
            "{err:?}"
        );
        sync_hud_exec_lines_to(&profiles, &root, &id, &[], &[]).unwrap();
        assert_eq!(
            fs::read(exclusive_file_path(&profiles, &id, "tf/cfg/autoexec.cfg")).unwrap(),
            binary
        );
        cleanup(&dir);
    }

    /// `Info.vdf` and `Resource/UI` are HUDs too, in a folder, an archive and
    /// a tree handed to install.
    #[test]
    fn hud_detection_ignores_ascii_case() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        let by_info = dir.join("ByInfo");
        fs::create_dir_all(&by_info).unwrap();
        fs::write(by_info.join("Info.vdf"), info_vdf()).unwrap();
        assert!(is_hud_dir(&by_info));
        let by_ui = dir.join("ByUi");
        fs::create_dir_all(by_ui.join("Resource").join("UI")).unwrap();
        assert!(
            !is_hud_dir(&by_ui),
            "UI fragments alone are not a complete HUD"
        );
        let neither = dir.join("Neither");
        fs::create_dir_all(neither.join("materials")).unwrap();
        assert!(!is_hud_dir(&neither));
        assert!(!is_hud_dir(&dir.join("missing")));

        let bytes = zip_bytes(&[
            ("wrapper/Info.vdf", info_vdf()),
            ("wrapper/Resource/UI/hudlayout.res", b"hud\n"),
        ]);
        let extracted = extract_hud_zip(&bytes).unwrap();
        assert_eq!(extracted.ui_version, Some(3));
        assert_eq!(extracted.tree.info_vdf(), Some(info_vdf()));
        assert_eq!(extracted.tree.get("info.vdf"), None);

        let detail = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &extracted.tree,
            rays_record(),
            unlocked(),
        )
        .unwrap();
        assert!(detail
            .files
            .iter()
            .any(|file| file.path == "tf/custom/rayshud/Info.vdf"));
        assert!(is_hud_dir(&root.join("tf/custom/rayshud")));
        cleanup(&dir);
    }

    /// Installing a HUD prunes the previous HUD's managed option cfgs from the
    /// profile and the live tree; whoever applies options writes the new set.
    #[test]
    fn return_to_stock_removes_only_the_hud_and_keeps_its_untracked_bytes() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/custom/mypack/materials/a.vmt",
            b"pack\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/autoexec.cfg",
            b"bind f +duck\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        install_hud_pack_with_cfgs_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            &[(
                "tf/cfg/execs_hud_rays.cfg".into(),
                b"cl_hud_minmode 1\n".to_vec(),
            )],
            unlocked(),
        )
        .unwrap();
        let autoexec = fs::read_to_string(root.join("tf/cfg/autoexec.cfg")).unwrap();
        assert!(autoexec.contains("execs_hud_rays"));
        fs::write(root.join("tf/custom/rayshud/my-notes.txt"), b"mine\n").unwrap();

        let detail = return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
        assert!(detail.hud.is_none());
        assert!(!detail
            .files
            .iter()
            .any(|file| file.path.starts_with("tf/custom/rayshud/")
                || file.path == "tf/cfg/execs_hud_rays.cfg"));
        assert!(detail
            .files
            .iter()
            .any(|file| file.path == "tf/custom/mypack/materials/a.vmt"));
        let manifest = load_manifest(&profiles, &id).unwrap();
        assert_eq!(manifest.hud_roots, Some(Vec::new()));
        assert_eq!(manifest.hud_selected_root, None);
        let autoexec = fs::read_to_string(root.join("tf/cfg/autoexec.cfg")).unwrap();
        assert!(autoexec.contains("bind f +duck"));
        assert!(!autoexec.contains("execs_hud_rays"));
        assert!(!root.join("tf/cfg/execs_hud_rays.cfg").exists());
        assert!(!root.join("tf/custom/rayshud").exists());
        assert!(preserved_hud(&root, "rayshud")
            .join("my-notes.txt")
            .is_file());
        assert!(root.join("tf/custom/mypack/materials/a.vmt").is_file());

        // A second request is a no-op, and a later switch back projects no HUD.
        let again = return_to_stock_hud_to(&profiles, &root, &id, unlocked()).unwrap();
        assert_eq!(again.files, detail.files);
        cleanup(&dir);
    }

    #[test]
    fn return_to_stock_on_an_inactive_profile_leaves_tf2_alone() {
        let dir = test_temp_dir();
        let (profiles, root, active) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &active,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let library = create_profile_record_to(&profiles, &root, "Spare", unlocked()).unwrap();
        let spare = library
            .profiles
            .iter()
            .find(|profile| profile.id != active)
            .unwrap()
            .id
            .clone();
        install_hud_pack_to(
            &profiles,
            &root,
            &spare,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let live_hud = fs::read(root.join("tf/custom/rayshud/info.vdf")).unwrap();

        let detail = return_to_stock_hud_to(&profiles, &root, &spare, unlocked()).unwrap();
        assert!(detail.hud.is_none());
        assert_eq!(
            fs::read(root.join("tf/custom/rayshud/info.vdf")).unwrap(),
            live_hud
        );
        assert!(load_manifest(&profiles, &active).unwrap().hud.is_some());
        cleanup(&dir);
    }

    #[test]
    fn return_to_stock_refuses_while_tf2_runs() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        let running = if cfg!(windows) {
            "tf_win64.exe"
        } else {
            "tf_linux64"
        };
        assert_eq!(
            return_to_stock_hud_to(&profiles, &root, &id, [running]).unwrap_err(),
            ProfileError::GameRunning
        );
        assert!(load_manifest(&profiles, &id).unwrap().hud.is_some());
        assert!(root.join("tf/custom/rayshud/info.vdf").is_file());
        cleanup(&dir);
    }

    #[test]
    fn install_prunes_stale_hud_option_cfgs() {
        let dir = test_temp_dir();
        let (profiles, root, id) = active_profile(&dir);
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/execs_hud_old.cfg",
            b"cl_hud_minmode 1\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        write_owned_file_to(
            &profiles,
            &root,
            &id,
            "tf/cfg/autoexec.cfg",
            b"bind f +duck\n",
            unlocked(),
            WriteOwnedOptions::default(),
        )
        .unwrap();
        assert!(root.join("tf/cfg/execs_hud_old.cfg").is_file());

        let detail = install_hud_pack_to(
            &profiles,
            &root,
            &id,
            &rays_tree(),
            rays_record(),
            unlocked(),
        )
        .unwrap();
        assert!(!detail
            .files
            .iter()
            .any(|file| file.path == "tf/cfg/execs_hud_old.cfg"));
        assert!(detail
            .files
            .iter()
            .any(|file| file.path == "tf/cfg/autoexec.cfg"));
        assert!(!root.join("tf/cfg/execs_hud_old.cfg").exists());
        assert!(root.join("tf/cfg/autoexec.cfg").is_file());
        cleanup(&dir);
    }
}
