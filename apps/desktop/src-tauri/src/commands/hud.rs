//! The HUD pane: hud-db catalog, pinned zip installs, schema options.

use std::collections::BTreeMap;
use std::path::Path;

use execs_core::hud_previews::{HudPreview, HudPreviews, HudVersion};
use execs_core::hud_replaced::{HudCopyOrigin, ReplacedHud};
use execs_core::{HudCatalogEntry, HudSchemaView, HudTree, HudUiState, ProfileDetail};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

use super::shared::{
    active_manifest, active_profile_id, archive_too_large, blocking, confirmed_root,
    read_bounded_file, read_profile, with_profile, with_root, ActiveContext,
};
use crate::downloads::{gamebanana_key, DownloadSlot, Downloads, Look, RunningDownload};
use crate::error::CommandError;
use crate::gamebanana::{self, FileUse, GameBananaSection};
use crate::hud_fetch::{HudDownloadError, HUD_ZIP_MAX_BYTES};
use crate::net::CancelToken;
use crate::WriteGate;

#[tauri::command]
pub async fn get_hud_ownership(
    profile_id: String,
) -> Result<execs_core::hud::HudOwnershipReview, CommandError> {
    with_root(move |root| {
        Ok(execs_core::hud::get_hud_ownership_to(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
        )?)
    })
    .await
}

#[tauri::command]
pub async fn select_profile_hud(
    gate: tauri::State<'_, WriteGate>,
    profile_id: String,
    hud_folder: String,
    expected_fingerprint: String,
) -> Result<ProfileDetail, CommandError> {
    let _guard = gate.lock_for_write().await?;
    with_root(move |root| {
        Ok(execs_core::hud::select_profile_hud_to(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
            &hud_folder,
            &expected_fingerprint,
            execs_core::process_lock::live_process_names(),
        )?)
    })
    .await
}

#[tauri::command]
pub async fn get_hud_catalog(
    refresh: bool,
) -> Result<crate::hud_fetch::HudCatalogPayload, CommandError> {
    blocking(move || Ok(crate::hud_fetch::load_catalog_payload(refresh)?)).await
}

/// `HudUiState` plus one honest bit. When the catalog cannot be read (offline
/// with a cold cache), a state computed against an empty catalog would have
/// the pane say "up to date" while it knows nothing.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudStatePayload {
    #[serde(flatten)]
    pub state: HudUiState,
    /// What the catalog calls the installed HUD.
    pub installed_name: Option<String>,
    pub catalog_unavailable: bool,
    pub profile_id: String,
}

/// TF2 HUDs listing activity and popularity per hud-db id. The date describes
/// the tf2huds.dev listing, not a hud-db release. Cached for a day.
#[tauri::command]
pub async fn get_hud_stats(
    refresh: bool,
) -> Result<crate::hud_stats::HudStatsPayload, CommandError> {
    blocking(move || Ok(crate::hud_stats::load_or_fetch_stats(refresh)?)).await
}

/// The pictures behind a HUD's external album (Imgur, or a GitHub showcase
/// page), so the lightbox can show them in-app instead of linking out.
#[tauri::command]
pub async fn get_hud_album(
    id: String,
    refresh: Option<bool>,
) -> Result<Vec<crate::hud_fetch::AlbumImage>, CommandError> {
    blocking(move || {
        let entry = crate::hud_fetch::catalog_entry(&id)?;
        let Some(album) = entry.album else {
            return Ok(Vec::new());
        };
        Ok(crate::hud_fetch::fetch_hud_album(
            &album,
            refresh.unwrap_or(false),
        )?)
    })
    .await
}

#[tauri::command]
pub async fn get_hud_state(
    gate: tauri::State<'_, WriteGate>,
) -> Result<HudStatePayload, CommandError> {
    read_profile(&gate, |_root, profile_id| {
        // This command is local even with an empty/offline catalog. The UI
        // refreshes the catalog independently and asks for update state again.
        let catalog = crate::hud_fetch::load_cached_catalog_payload()
            .ok()
            .flatten();
        let catalog_unavailable = catalog.as_ref().is_none_or(|value| value.warning.is_some());
        let catalog = catalog.map(|value| value.entries).unwrap_or_default();
        let manifest = active_manifest(&profile_id)?;
        let index = execs_core::hud_schema_index::pinned_schema_index();
        let state = execs_core::hud_ui_state(&manifest, &catalog, index);
        let installed_name = state.installed.as_ref().and_then(|hud| {
            let mut entries = catalog.iter();
            let entry = entries.find(|entry| entry.id.eq_ignore_ascii_case(&hud.id))?;
            Some(entry.name.clone())
        });
        Ok(HudStatePayload {
            state,
            installed_name,
            catalog_unavailable,
            profile_id,
        })
    })
    .await
}

/// The real stages of a catalog install or update, in order. The pane shows
/// exactly these; it never invents a step or a percentage.
pub const HUD_INSTALL_PROGRESS_EVENT: &str = "hud-install-progress";

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum HudInstallStep {
    /// Waiting for the download (resolving the author's host included).
    Downloading,
    /// Unpacking the archive and checking it is one UI version 3 HUD.
    Checking,
    /// Writing the HUD into the profile and `tf/custom` under the write gate.
    Installing,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HudInstallProgress {
    id: String,
    step: HudInstallStep,
}

fn hud_progress(app: &AppHandle, id: &str) -> impl Fn(HudInstallStep) {
    let app = app.clone();
    let id = id.to_string();
    move |step| {
        let _ = app.emit(
            HUD_INSTALL_PROGRESS_EVENT,
            HudInstallProgress {
                id: id.clone(),
                step,
            },
        );
    }
}

/// Download outside the write gate so autosave and absorb can continue.
/// Check TF2 before downloading; core checks again under the gate before writing.
#[tauri::command]
pub async fn install_hud(
    gate: tauri::State<'_, WriteGate>,
    downloads: tauri::State<'_, Downloads>,
    app: AppHandle,
    id: String,
) -> Result<ProfileDetail, CommandError> {
    let job = downloads.catalog_hud.start(id.clone()).await?;
    let progress = hud_progress(&app, &id);
    let (context, initial_hud, fetched, progress) = with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        let fetched = fetch_hud_from_catalog(&id, false, &progress, &job)?;
        Ok((
            ActiveContext::capture(&root, &profile_id),
            manifest.hud,
            fetched,
            progress,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    progress(HudInstallStep::Installing);
    let result = with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while that download was running. Try again.",
        )?;
        install_fetched_hud(&root, &profile_id, fetched, false)
    })
    .await;
    super::shared::logged("Installed a HUD from the catalog", result)
}

/// Install a HUD the user has on disk as a ZIP, 7z or RAR. The folder name comes
/// from the archive's; the record is `Local` (no catalog hash, so no update
/// checks) until Match to catalog pairs it with a hud-db entry.
#[tauri::command]
pub async fn import_hud_archive(
    gate: tauri::State<'_, WriteGate>,
    app: AppHandle,
) -> Result<Option<ProfileDetail>, CommandError> {
    let (context, initial_hud) = with_profile(|root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        Ok((ActiveContext::capture(&root, &profile_id), manifest.hud))
    })
    .await?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Import a HUD archive")
            .add_filter("HUD archive", &["zip", "7z", "rar"])
            .blocking_pick_file()
    })
    .await
    .map_err(|err| CommandError::unknown(err.to_string()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|err| CommandError::unknown(err.to_string()))?;
    // Reading and unpacking a user-controlled archive can take seconds. Keep
    // it outside the write gate, then verify the initiating profile before
    // publishing the fully owned tree.
    let (name, tree) = blocking(move || {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let bytes = read_bounded_file(
            &path,
            HUD_ZIP_MAX_BYTES,
            archive_too_large(HUD_ZIP_MAX_BYTES),
        )?;
        Ok((
            name,
            execs_core::extract_hud_archive(&bytes)
                .map_err(hud_input_error)?
                .tree,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    let result = with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while that archive was being read. Try again.",
        )?;
        Ok(Some(install_local_hud(&root, &profile_id, &name, tree)?))
    })
    .await;
    super::shared::logged("Imported a HUD archive", result)
}

/// Download a listing's HUD file without installing it. Nothing is locked, so
/// the player can go on using execs; `install_gamebanana_hud` then takes the
/// finished file instead of downloading it.
#[tauri::command]
pub async fn download_gamebanana_hud(
    downloads: tauri::State<'_, Downloads>,
    app: AppHandle,
    id: u64,
    file_id: u64,
) -> Result<(), CommandError> {
    let slot = downloads.gamebanana.clone();
    let key = gamebanana_key(gamebanana::section_key(GameBananaSection::Mod), id, file_id);
    let job = slot.start(key.clone()).await?;
    let emit = gamebanana_hud_progress(app, id, file_id);
    with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let context = ActiveContext::capture(&root, &profile_id);
        fetch_listed_hud(&slot, &job, &emit, id, file_id)?;
        let root = confirmed_root()?;
        context.ensure_current(&root, &active_profile_id(&root)?)?;
        execs_core::refuse_if_running().map_err(|err| slot.explain_kept(&key, err.into()))
    })
    .await
}

fn gamebanana_hud_progress(
    app: AppHandle,
    id: u64,
    file_id: u64,
) -> impl Fn(&'static str, u64, Option<u64>) + Clone + Send + 'static {
    move |stage, downloaded_bytes, total_bytes| {
        let _ = app.emit(
            gamebanana::INSTALL_PROGRESS_EVENT,
            gamebanana::GameBananaInstallProgress {
                section: gamebanana::section_key(GameBananaSection::Mod),
                id,
                file_id,
                stage,
                downloaded_bytes,
                total_bytes,
            },
        );
    }
}

/// The listing's title and the chosen file, both rechecked with GameBanana.
fn fetch_listed_hud(
    slot: &DownloadSlot,
    job: &RunningDownload,
    emit: &impl Fn(&'static str, u64, Option<u64>),
    id: u64,
    file_id: u64,
) -> Result<(String, Vec<u8>), CommandError> {
    let profile = gamebanana::submission_profile(GameBananaSection::Mod, id)?;
    profile.require_hud()?;
    let pick = gamebanana::download_file_in(GameBananaSection::Mod, id, file_id, FileUse::Hud)?;
    let bytes = super::mod_import::fetch_pick(slot, job, &pick, emit)?;
    Ok((profile.name, bytes))
}

/// Install a HUD from its GameBanana listing, using the file the player chose
/// on the listing's card. The listing must be in GameBanana's HUDs category
/// and the file is rechecked against a fresh download page. The archive goes
/// through the same reader and checks as an imported one, and the record is
/// `Local`, named after the listing.
#[tauri::command]
pub async fn install_gamebanana_hud(
    gate: tauri::State<'_, WriteGate>,
    downloads: tauri::State<'_, Downloads>,
    app: AppHandle,
    id: u64,
    file_id: u64,
) -> Result<ProfileDetail, CommandError> {
    let slot = downloads.gamebanana.clone();
    let key = gamebanana_key(gamebanana::section_key(GameBananaSection::Mod), id, file_id);
    let job = slot.start(key.clone()).await?;
    let emit = gamebanana_hud_progress(app, id, file_id);
    let result = download_and_install_hud(&gate, &slot, job, emit, id, file_id).await;
    super::shared::logged("Installed a HUD from GameBanana", slot.settle(&key, result))
}

async fn download_and_install_hud(
    gate: &WriteGate,
    slot: &DownloadSlot,
    job: RunningDownload,
    emit: impl Fn(&'static str, u64, Option<u64>) + Clone + Send + 'static,
    id: u64,
    file_id: u64,
) -> Result<ProfileDetail, CommandError> {
    let slot = slot.clone();
    let report = emit.clone();
    let (context, initial_hud, name, tree) = with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        let context = ActiveContext::capture(&root, &profile_id);
        let (name, bytes) = fetch_listed_hud(&slot, &job, &emit, id, file_id)?;
        let size = bytes.len() as u64;
        emit("extracting", size, Some(size));
        let tree = execs_core::extract_hud_archive(&bytes)
            .inspect_err(|_| slot.discard())
            .map_err(hud_input_error)?
            .tree;
        Ok((context, manifest.hud, name, tree))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    report("installing", 0, None);
    with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while that download was running. Try again.",
        )?;
        install_local_hud(&root, &profile_id, &name, tree)
    })
    .await
}

/// Install a HUD from a folder on disk (an extracted download, or one the
/// user maintains). Same rules as the archive path.
#[tauri::command]
pub async fn import_hud_folder(
    gate: tauri::State<'_, WriteGate>,
    app: AppHandle,
) -> Result<Option<ProfileDetail>, CommandError> {
    let (context, initial_hud) = with_profile(|root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        Ok((ActiveContext::capture(&root, &profile_id), manifest.hud))
    })
    .await?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Import a HUD folder")
            .blocking_pick_folder()
    })
    .await
    .map_err(|err| CommandError::unknown(err.to_string()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|err| CommandError::unknown(err.to_string()))?;
    let (name, tree) = blocking(move || {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok((
            name,
            execs_core::hud_tree_from_dir(&path)
                .map_err(hud_input_error)?
                .tree,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    let result = with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while that folder was being read. Try again.",
        )?;
        Ok(Some(install_local_hud(&root, &profile_id, &name, tree)?))
    })
    .await;
    super::shared::logged("Imported a HUD folder", result)
}

pub(super) fn install_local_hud(
    root: &Path,
    profile_id: &str,
    name: &str,
    tree: execs_core::HudTree,
) -> Result<ProfileDetail, CommandError> {
    let id = execs_core::hud_id_from_name(name);
    Ok(execs_core::install_hud_pack_with_cfgs(
        root,
        profile_id,
        &tree,
        execs_core::HudRecord {
            id,
            hash: None,
            source: execs_core::HudSource::Local,
            options: BTreeMap::new(),
            files_sha256: None,
        },
        &[],
    )?)
}

// These errors describe rejected input before any profile write. Keep the
// core error code without its generic profile-library write failure prefix.
// A pick with no `info.vdf` gets its own code so the HUD pane can point an
// ordinary mod to Mods.
pub(super) fn hud_input_error(error: execs_core::ProfileError) -> CommandError {
    match error {
        execs_core::ProfileError::Io(message) if message == execs_core::hud::NO_HUD_FOUND => {
            CommandError::new("NotAHud", message)
        }
        execs_core::ProfileError::Io(message) => CommandError::new("Io", message),
        other => other.into(),
    }
}

/// Make a kept copy the active profile's HUD again, as an install of its files.
#[tauri::command]
pub async fn install_hud_backup(
    gate: tauri::State<'_, WriteGate>,
    id: String,
    revision: String,
    was: Option<HudCopyOrigin>,
) -> Result<ProfileDetail, CommandError> {
    let _guard = gate.lock_for_write().await?;
    let result = with_profile(move |root, profile_id| {
        Ok(execs_core::hud_backups::install_hud_backup_to(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
            &id,
            &revision,
            was.as_ref(),
            &execs_core::process_lock::live_process_names(),
        )?)
    })
    .await;
    super::shared::logged("Put back a kept HUD", result)
}

/// What was in TF2 before the last HUD change, for Undo.
#[tauri::command]
pub async fn get_replaced_hud() -> Result<ReplacedHud, CommandError> {
    with_root(|root| {
        let profiles = execs_core::profiles_dir();
        Ok(execs_core::hud_replaced::replaced_hud_to(&profiles, &root)?)
    })
    .await
}

/// Pair a local HUD record with its hud-db entry. The catalog read may hit
/// the network; the manifest write under it takes the gate like every other
/// profile write.
#[tauri::command]
pub async fn match_hud_catalog(
    gate: tauri::State<'_, WriteGate>,
    id: String,
) -> Result<ProfileDetail, CommandError> {
    let (context, initial_hud, entry) = with_profile(move |root, profile_id| {
        let manifest = active_manifest(&profile_id)?;
        Ok((
            ActiveContext::capture(&root, &profile_id),
            manifest.hud,
            crate::hud_fetch::catalog_entry(&id)?,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while the catalog was loading. Try again.",
        )?;
        Ok(execs_core::match_hud_catalog(
            &root,
            &profile_id,
            &entry.id,
            Some(entry.hash),
        )?)
    })
    .await
}

/// Remove the active profile's HUD so TF2 uses its own. Nothing is fetched.
#[tauri::command]
pub async fn return_to_stock_hud(
    gate: tauri::State<'_, WriteGate>,
) -> Result<ProfileDetail, CommandError> {
    let _guard = gate.lock_for_write().await?;
    let result = with_profile(|root, profile_id| {
        execs_core::refuse_if_running()?;
        Ok(execs_core::hud::return_to_stock_hud_to(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
            execs_core::process_lock::live_process_names(),
        )?)
    })
    .await;
    super::shared::logged("Returned to the stock HUD", result)
}

/// Same shape as `install_hud`: the download runs before the gate, the
/// install under it, and the options the record already carries survive.
#[tauri::command]
pub async fn update_hud(
    gate: tauri::State<'_, WriteGate>,
    downloads: tauri::State<'_, Downloads>,
    app: AppHandle,
) -> Result<ProfileDetail, CommandError> {
    let slot = downloads.catalog_hud.clone();
    let (context, initial_hud, fetched, progress) = with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        let status = execs_core::resolve_hud(&manifest)
            .ok_or_else(|| CommandError::unknown("Install a HUD first."))?;
        let job = tauri::async_runtime::block_on(slot.start(status.record.id.clone()))?;
        let progress = hud_progress(&app, &status.record.id);
        let fetched = fetch_hud_from_catalog(
            &status.record.id,
            !status.record.options.is_empty(),
            &progress,
            &job,
        )?;
        Ok((
            ActiveContext::capture(&root, &profile_id),
            status.record.clone(),
            fetched,
            progress,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    progress(HudInstallStep::Installing);
    let result = with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            Some(&initial_hud),
            "The installed HUD changed while its update was downloading. Try again.",
        )?;
        install_fetched_hud(&root, &profile_id, fetched, true)
    })
    .await;
    super::shared::logged("Updated the HUD", result)
}

#[tauri::command]
pub async fn get_hud_schema(
    gate: tauri::State<'_, WriteGate>,
    expected_profile_id: String,
    expected_hud_id: String,
) -> Result<Option<HudSchemaView>, CommandError> {
    read_profile(&gate, move |_root, profile_id| {
        if profile_id != expected_profile_id {
            return Err(CommandError::new(
                "ProfileChanged",
                "The active profile changed. Reload HUD options.",
            ));
        }
        let manifest = active_manifest(&profile_id)?;
        let Some(status) = execs_core::resolve_hud(&manifest) else {
            return Ok(None);
        };
        if status.record.id != expected_hud_id {
            return Err(CommandError::new(
                "ProfileChanged",
                "The installed HUD changed. Reload HUD options.",
            ));
        }
        let Some(schema) = schema_for_record(&status.record)? else {
            return Ok(None);
        };
        // Each option is checked against the HUD's files in the library, so
        // one that does not fit this HUD is listed as unavailable.
        Ok(Some(execs_core::hud_schema_view(&profile_id, &schema)?))
    })
    .await
}

#[tauri::command]
pub async fn apply_hud_options(
    gate: tauri::State<'_, WriteGate>,
    options: BTreeMap<String, String>,
    expected_profile_id: String,
    expected_hud_id: String,
) -> Result<ProfileDetail, CommandError> {
    let (context, initial_hud, schema) = with_profile(move |root, profile_id| {
        execs_core::refuse_if_running()?;
        let manifest = active_manifest(&profile_id)?;
        let initial_hud = manifest.hud.clone();
        let status = execs_core::resolve_hud(&manifest)
            .ok_or_else(|| CommandError::unknown("Install a HUD first."))?;
        ensure_hud_identity(
            &profile_id,
            &status.record.id,
            &expected_profile_id,
            &expected_hud_id,
        )?;
        let schema = schema_for_record(&status.record)?
            .ok_or_else(|| CommandError::unknown("This HUD has no in-app options."))?;
        Ok((
            ActiveContext::capture(&root, &profile_id),
            initial_hud,
            schema,
        ))
    })
    .await?;
    let _guard = gate.lock_for_write().await?;
    with_profile(move |root, profile_id| {
        context.ensure_current(&root, &profile_id)?;
        ensure_hud_unchanged(
            &profile_id,
            initial_hud.as_ref(),
            "The installed HUD changed while its options were loading. Try again.",
        )?;
        Ok(execs_core::apply_schema_options(
            &root,
            &profile_id,
            &schema,
            options,
        )?)
    })
    .await
}

/// The pinned editor schema for an installed HUD, when the editor has one.
/// A HUD the built-in index does not list makes no request.
fn schema_for_record(
    record: &execs_core::HudRecord,
) -> Result<Option<execs_core::HudSchema>, CommandError> {
    let index = execs_core::hud_schema_index::pinned_schema_index();
    let catalog = crate::hud_fetch::load_cached_catalog_payload()
        .ok()
        .flatten()
        .map(|value| value.entries)
        .unwrap_or_default();
    let Some(entry) = execs_core::schema_index_entry_for(index, record, &catalog) else {
        return Ok(None);
    };
    Ok(Some(crate::hud_fetch::fetch_hud_schema(&entry.file)?))
}

fn ensure_hud_unchanged(
    profile_id: &str,
    expected: Option<&execs_core::HudRecord>,
    message: &str,
) -> Result<(), CommandError> {
    let current = active_manifest(profile_id)?;
    if current.hud.as_ref() == expected {
        Ok(())
    } else {
        Err(CommandError::new("ProfileChanged", message))
    }
}

fn ensure_hud_identity(
    profile_id: &str,
    hud_id: &str,
    expected_profile_id: &str,
    expected_hud_id: &str,
) -> Result<(), CommandError> {
    if profile_id == expected_profile_id && hud_id == expected_hud_id {
        Ok(())
    } else {
        Err(CommandError::new(
            "ProfileChanged",
            "The profile or installed HUD changed. Reload HUD options before saving.",
        ))
    }
}

/// A catalog HUD with its archive already extracted: the network half of an
/// install, done before the write gate is taken.
struct FetchedHud {
    entry: HudCatalogEntry,
    tree: execs_core::HudTree,
    schema: Option<execs_core::HudSchema>,
}

fn hud_previews() -> Result<HudPreviews, CommandError> {
    let data_dir = execs_core::try_execs_data_dir().map_err(CommandError::unknown)?;
    Ok(HudPreviews::new(&data_dir))
}

/// A catalog HUD's files: those already here when they are this very version,
/// otherwise a new download, which is then kept to look at again.
fn unpacked_hud(
    previews: &HudPreviews,
    entry: &HudCatalogEntry,
    progress: &dyn Fn(HudInstallStep),
    job: &RunningDownload,
    download: impl FnOnce(&CancelToken) -> Result<Vec<u8>, HudDownloadError>,
) -> Result<HudTree, CommandError> {
    let version = HudVersion::of(entry);
    if let Some(tree) = previews.tree(&entry.id, &version) {
        job.finish()?;
        progress(HudInstallStep::Checking);
        return Ok(tree);
    }
    let (tree, _) = download_hud(previews, entry, progress, job, download)?;
    Ok(tree)
}

/// Download and unpack a HUD, and what keeping it for a look came to.
fn download_hud(
    previews: &HudPreviews,
    entry: &HudCatalogEntry,
    progress: &dyn Fn(HudInstallStep),
    job: &RunningDownload,
    download: impl FnOnce(&CancelToken) -> Result<Vec<u8>, HudDownloadError>,
) -> Result<(HudTree, Result<HudPreview, CommandError>), CommandError> {
    progress(HudInstallStep::Downloading);
    let bytes = download(job.cancel_token()).map_err(|error| match error {
        HudDownloadError::NoFile(message) => CommandError::new("HudNoDownload", message),
        HudDownloadError::Failed(message) => job.failure(message),
    })?;
    job.finish()?;
    progress(HudInstallStep::Checking);
    let tree = execs_core::extract_hud_archive(&bytes)
        .map_err(hud_input_error)?
        .tree;
    let kept = previews.store(&entry.id, &HudVersion::of(entry), &tree);
    Ok((tree, kept.map_err(CommandError::from)))
}

/// Download a catalog HUD so the scene can draw it. Only the data folder is
/// written, so it needs neither the write gate nor TF2 to be closed.
#[tauri::command]
pub async fn preview_hud(
    downloads: tauri::State<'_, Downloads>,
    app: AppHandle,
    id: String,
) -> Result<HudPreview, CommandError> {
    let slot = downloads.catalog_hud.clone();
    let progress = hud_progress(&app, &id);
    blocking(move || {
        let previews = hud_previews()?;
        let entry = crate::hud_fetch::catalog_entry(&id)?;
        let version = HudVersion::of(&entry);
        let known = || previews.get(&entry.id, &version);
        let job = match tauri::async_runtime::block_on(slot.start_look(id, known))? {
            Look::Known(preview) => return Ok(preview),
            Look::Download(job) => job,
        };
        let (_, preview) = download_hud(&previews, &entry, &progress, &job, |cancel| {
            crate::hud_fetch::fetch_hud_archive(&entry, cancel)
        })?;
        preview
    })
    .await
}

/// The catalog HUDs that can be drawn without a download, the last seen first.
#[tauri::command]
pub async fn list_hud_previews() -> Result<Vec<HudPreview>, CommandError> {
    blocking(|| {
        let catalog = crate::hud_fetch::load_cached_catalog()?.unwrap_or_default();
        Ok(hud_previews()?.current(&catalog))
    })
    .await
}

fn fetch_hud_from_catalog(
    id: &str,
    include_schema: bool,
    progress: &dyn Fn(HudInstallStep),
    job: &RunningDownload,
) -> Result<FetchedHud, CommandError> {
    let entry = crate::hud_fetch::catalog_entry(id)?;
    let previews = hud_previews()?;
    let tree = unpacked_hud(&previews, &entry, progress, job, |cancel| {
        crate::hud_fetch::fetch_hud_archive(&entry, cancel)
    })?;
    let schema = if include_schema {
        let index = execs_core::hud_schema_index::pinned_schema_index();
        match index.find(&entry.id, Some(&entry.repo)) {
            Some(found) => Some(crate::hud_fetch::fetch_hud_schema(&found.file)?),
            None => None,
        }
    } else {
        None
    };
    Ok(FetchedHud {
        entry,
        tree,
        schema,
    })
}

/// The disk half: apply the record's options to the tree, install the pack,
/// write the option cfgs and their exec lines.
fn install_fetched_hud(
    root: &Path,
    profile_id: &str,
    fetched: FetchedHud,
    preserve_options: bool,
) -> Result<ProfileDetail, CommandError> {
    let FetchedHud {
        entry,
        mut tree,
        schema,
    } = fetched;
    let manifest = execs_core::load_manifest(&execs_core::profiles_dir(), profile_id)?;
    if preserve_options
        && manifest
            .hud
            .as_ref()
            .is_none_or(|record| record.id != entry.id)
    {
        return Err(CommandError::new(
            "ProfileChanged",
            "The installed HUD changed while its update was downloading. Try again.",
        ));
    }
    let layer = execs_core::apply::cfg_layer_from_manifest(&execs_core::profiles_dir(), &manifest)?;
    let mut options = BTreeMap::new();
    if preserve_options {
        if let Some(hud) = manifest.hud {
            options = hud.options;
        }
    }
    let mut cfg_writes = Vec::new();
    let shipped = tree.clone();
    if let Some(schema) = schema.filter(|_| !options.is_empty()) {
        // An option that no longer fits the new files keeps its saved value
        // and is skipped; the rest are applied again.
        let applied =
            execs_core::apply_fitting_hud_options(&mut tree, &schema, &entry.id, &options, layer)?;
        cfg_writes = applied.cfg_writes;
    }
    let profile = execs_core::install_hud_pack_with_cfgs(
        root,
        profile_id,
        &tree,
        execs_core::HudRecord {
            id: entry.id.clone(),
            hash: Some(entry.hash),
            source: execs_core::HudSource::HudDb,
            options: options.clone(),
            files_sha256: None,
        },
        &cfg_writes,
    )?;
    execs_core::hud_installed_with_options(profile_id, &entry.id, &options, &shipped, &tree);
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queued_options_refuse_another_profile_or_hud_before_fetching_or_writing() {
        assert!(ensure_hud_identity("profile-a", "rayshud", "profile-a", "rayshud").is_ok());
        for (profile, hud) in [("profile-b", "rayshud"), ("profile-a", "budhud")] {
            let error = ensure_hud_identity(profile, hud, "profile-a", "rayshud").unwrap_err();
            assert_eq!(error.code, "ProfileChanged");
            assert!(error.message.contains("before saving"));
        }
    }

    #[test]
    fn rejected_hud_input_keeps_guidance_without_claiming_a_profile_write_failed() {
        let guidance = "This download contains multiple HUD folders: CRUELTY DEATH, CRUELTY LIFE. Extract it, then import the one HUD folder you want.";
        let error = hud_input_error(execs_core::ProfileError::Io(guidance.into()));
        assert_eq!(error.code, "Io");
        assert_eq!(error.message, guidance);

        let invalid = hud_input_error(execs_core::extract_hud_archive(b"garbage").unwrap_err());
        assert!(invalid.message.contains("not a ZIP, 7z or RAR"));
        assert!(!invalid.message.contains("profile library"));

        // An ordinary mod has no info.vdf; its own code lets the pane offer Mods.
        let not_a_hud = hud_input_error(execs_core::ProfileError::Io(
            execs_core::hud::NO_HUD_FOUND.into(),
        ));
        assert_eq!(not_a_hud.code, "NotAHud");
        assert_eq!(not_a_hud.message, execs_core::hud::NO_HUD_FOUND);

        let lock = hud_input_error(execs_core::ProfileError::GameRunning);
        assert_eq!(lock.code, "GameRunning");
        assert_eq!(
            lock.message,
            execs_core::ProfileError::GameRunning.message()
        );
        let write_error: CommandError = execs_core::ProfileError::Io("disk full".into()).into();
        assert!(write_error.message.contains("profile library"));
    }

    #[test]
    fn an_install_uses_the_previewed_files_only_while_they_are_the_same() {
        let token = execs_core::hash::random_token();
        let data_dir = std::env::temp_dir().join(format!("execs-hud-previews-{token}"));
        std::fs::create_dir_all(&data_dir).unwrap();
        let previews = HudPreviews::new(&data_dir);
        let entry = |hash: &str| {
            let repo = "https://github.com/raysfire/rayshud";
            let json =
                format!(r#"{{"name":"rayshud","author":"a","repo":"{repo}","hash":"{hash}"}}"#);
            execs_core::catalog_entry_from_json("rayshud", &json, &"a".repeat(40)).unwrap()
        };
        let archive = |layout: &[u8]| {
            let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let info = b"\"HUD\" { \"ui_version\" \"3\" }".as_slice();
            for (name, bytes) in [("info.vdf", info), ("resource/layout.res", layout)] {
                let options = zip::write::SimpleFileOptions::default();
                out.start_file(format!("rayshud-1/{name}"), options)
                    .unwrap();
                std::io::Write::write_all(&mut out, bytes).unwrap();
            }
            out.finish().unwrap().into_inner()
        };
        let slot = DownloadSlot::default();
        let unpacked = |hash: &str, layout: &[u8]| {
            let job = tauri::async_runtime::block_on(slot.start("rayshud".into())).unwrap();
            let mut downloads = 0;
            let tree = unpacked_hud(&previews, &entry(hash), &|_| {}, &job, |_| {
                downloads += 1;
                Ok(archive(layout))
            });
            let layout = tree.unwrap().files["resource/layout.res"].clone();
            (layout, downloads)
        };
        let (first, second) = ("1".repeat(40), "2".repeat(40));
        assert_eq!(unpacked(&first, b"one"), (b"one".to_vec(), 1));
        assert_eq!(unpacked(&first, b"other"), (b"one".to_vec(), 0));
        // Another version, then files changed by hand to the same size.
        assert_eq!(unpacked(&second, b"two"), (b"two".to_vec(), 1));
        let kept = previews.folder("rayshud").unwrap();
        std::fs::write(kept.join("resource/layout.res"), b"bad").unwrap();
        assert_eq!(unpacked(&second, b"two"), (b"two".to_vec(), 1));
        assert_eq!(unpacked(&second, b"other"), (b"two".to_vec(), 0));
        std::fs::remove_dir_all(data_dir).unwrap();
    }

    /// The frontend's `HudUiState` shape must survive the added field: the
    /// original keys stay flat and top-level, `catalogUnavailable` rides
    /// alongside them.
    #[test]
    fn the_payload_is_hud_ui_state_plus_one_camel_case_flag() {
        let payload = HudStatePayload {
            state: HudUiState {
                installed: None,
                inferred: false,
                schema_supported: true,
                catalog_hash: None,
                update_available: false,
            },
            installed_name: Some("FlawHUD".into()),
            catalog_unavailable: true,
            profile_id: "profile-a".into(),
        };
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json["catalogUnavailable"], true);
        assert_eq!(json["installedName"], "FlawHUD");
        assert_eq!(json["profileId"], "profile-a");
        assert_eq!(json["schemaSupported"], true);
        assert_eq!(json["updateAvailable"], false);
        assert!(json.get("state").is_none(), "the state must stay flat");
    }
}
