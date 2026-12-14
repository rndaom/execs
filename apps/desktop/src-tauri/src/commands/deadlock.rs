//! Deadlock profile, `gameinfo.gi`, mod addon, launch-option, and cfg IPC commands.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use execs_core::deadlock::gameinfo::MAX_GAMEINFO_BYTES;
use execs_core::hash::{read_small_file_bounded, read_small_text_bounded};
use execs_core::hitsound::HITSOUND_MAX_BYTES;
use execs_core::mods::DEADLOCK_MAX_MOD_BYTES;
use execs_core::{
    DeadlockArchiveVpkEntry, DeadlockBindsConfig, DeadlockCfgFile, DeadlockConfigImportReview,
    DeadlockCrosshairConfig, DeadlockExternalManagerKind, DeadlockGameplayConfig,
    DeadlockHitsoundAssetInfo, DeadlockHitsoundConfig, DeadlockHitsoundSlot,
    DeadlockHitsoundSource, DeadlockHitsoundWaveform, DeadlockHpBarConfig, DeadlockImportCfgEntry,
    DeadlockImportModStatus, DeadlockLaunchSyncStatus, DeadlockLibrary, DeadlockModSource,
    DeadlockPerfConfig, DeadlockPerfOverrides, DeadlockProfileDetail, DeadlockSetLaunchResult,
    DeadlockSetupImportCommit, DeadlockSetupImportResult, DeadlockSetupImportReview,
    DeadlockSetupImportSelection, DeadlockStagedSetupImport, DeadlockStagedVpk,
    DeadlockVideoCleanupResult, DetectedDeadlockManager, ProfileError, StagedImportModPayload,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use super::shared::blocking;
use crate::error::CommandError;
use crate::gamebanana::{self, FileUse, GameBananaSection};
use crate::WriteGate;

const MAX_STAGED_ARCHIVES: usize = 4;
const MAX_STAGED_SETUPS: usize = 4;
const MAX_REMOTE_MOD_RESOLUTIONS: usize = 64;
const DEADLOCK_SETUP_IMPORT_PROGRESS_EVENT: &str = "deadlock-setup-import-progress";

#[derive(Default)]
pub struct PendingDeadlockModInstall(Mutex<VecDeque<(String, StagedDeadlockArchive)>>);

#[derive(Default)]
pub struct PendingDeadlockSetupImport(Mutex<VecDeque<(String, StagedDeadlockSetup)>>);

struct StagedDeadlockSetup {
    root: PathBuf,
    staged: DeadlockStagedSetupImport,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeadlockSetupImportProgress {
    current: usize,
    total: usize,
    mod_name: String,
    stage: &'static str,
}

fn push_staged_setup(
    pending: &PendingDeadlockSetupImport,
    root: PathBuf,
    mut staged: DeadlockStagedSetupImport,
) -> DeadlockSetupImportReview {
    let staging_id = execs_core::hash::random_token();
    staged.review.staging_id = staging_id.clone();
    let review = staged.review.clone();
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while queue.len() >= MAX_STAGED_SETUPS {
        queue.pop_front();
    }
    queue.push_back((staging_id, StagedDeadlockSetup { root, staged }));
    review
}

fn take_staged_setup(
    pending: &PendingDeadlockSetupImport,
    staging_id: &str,
) -> Option<StagedDeadlockSetup> {
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let idx = queue.iter().position(|(id, _)| id == staging_id)?;
    queue.remove(idx).map(|(_, item)| item)
}

fn restore_staged_setup(
    pending: &PendingDeadlockSetupImport,
    staging_id: String,
    staged: StagedDeadlockSetup,
) {
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while queue.len() >= MAX_STAGED_SETUPS {
        queue.pop_front();
    }
    queue.push_back((staging_id, staged));
}

fn resolve_pending_gamebanana_mods(review: &mut DeadlockSetupImportReview) {
    let mut resolved_count = 0usize;
    for entry in &mut review.mods {
        if entry.status != DeadlockImportModStatus::GameBananaPending {
            continue;
        }
        let Some(ref mut gb) = entry.gamebanana else {
            entry.status = DeadlockImportModStatus::Unresolvable;
            entry.enabled = false;
            continue;
        };
        if resolved_count >= MAX_REMOTE_MOD_RESOLUTIONS {
            entry.status = DeadlockImportModStatus::Unresolvable;
            entry.enabled = false;
            entry.note = Some("Exceeded the 64-mod online lookup limit for one import.".into());
            continue;
        }
        resolved_count += 1;

        let section =
            GameBananaSection::parse(Some(gb.section.as_str())).unwrap_or(GameBananaSection::Mod);
        let profile = match gamebanana::submission_profile_for_game(
            gamebanana::DEADLOCK_GAME_ID,
            section,
            gb.submission_id,
        ) {
            Ok(p) => p,
            Err(err) => {
                entry.status = DeadlockImportModStatus::Unresolvable;
                entry.enabled = false;
                entry.note = Some(err);
                continue;
            }
        };

        if entry.name.starts_with("GameBanana #") || entry.name.trim().is_empty() {
            entry.name = profile.name.clone();
        }
        if entry.author.is_none() {
            entry.author = profile.author.clone();
        }
        gb.page_url = profile.url.clone();

        let variants = match gamebanana::download_variants_for_game(
            gamebanana::DEADLOCK_GAME_ID,
            section,
            gb.submission_id,
            FileUse::Pack,
        ) {
            Ok(v) => v,
            Err(err) => {
                entry.status = DeadlockImportModStatus::Unresolvable;
                entry.enabled = false;
                entry.note = Some(err);
                continue;
            }
        };

        let supported: Vec<_> = variants.into_iter().filter(|v| v.supported).collect();
        if supported.is_empty() {
            entry.status = DeadlockImportModStatus::Unresolvable;
            entry.enabled = false;
            entry.note = Some("No supported archive or .vpk upload found on GameBanana.".into());
            continue;
        }

        if let Some(wanted_id) = gb.file_id {
            if let Some(exact) = supported.iter().find(|v| v.id == wanted_id) {
                entry.status = DeadlockImportModStatus::GameBananaExact;
                entry.file_name = Some(exact.file_name.clone());
                entry.bytes = exact.size_bytes;
                gb.resolved_file_id = Some(exact.id);
                gb.resolved_file_name = Some(exact.file_name.clone());
                continue;
            }
        }

        let newest = &supported[0];
        entry.status = if gb.file_id.is_some() {
            DeadlockImportModStatus::GameBananaUpgraded
        } else {
            DeadlockImportModStatus::GameBananaExact
        };
        entry.file_name = Some(newest.file_name.clone());
        entry.bytes = newest.size_bytes;
        if gb.file_id.is_some() {
            entry.note = Some(format!(
                "Original upload unavailable; matched latest file '{}'.",
                newest.file_name
            ));
        }
        gb.resolved_file_id = Some(newest.id);
        gb.resolved_file_name = Some(newest.file_name.clone());
    }
}

fn vpk_archive_stem(archive_path: &str) -> String {
    let fname = Path::new(archive_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(archive_path)
        .to_ascii_lowercase();
    fname
        .strip_suffix("_dir.vpk")
        .or_else(|| fname.strip_suffix(".vpk"))
        .unwrap_or(&fname)
        .to_string()
}

struct StagedDeadlockArchive {
    root: PathBuf,
    profile_id: String,
    source: DeadlockModSource,
    entries: Vec<DeadlockStagedVpk>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockModInstallOutcome {
    Installed {
        detail: Box<DeadlockProfileDetail>,
    },
    ChooseVpks {
        #[serde(rename = "stagingId")]
        staging_id: String,
        #[serde(rename = "archiveName")]
        archive_name: String,
        #[serde(rename = "displayName")]
        display_name: String,
        entries: Vec<DeadlockArchiveVpkEntry>,
    },
}

fn push_staged_archive(
    pending: &PendingDeadlockModInstall,
    staged: StagedDeadlockArchive,
) -> String {
    let staging_id = execs_core::hash::random_token();
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while queue.len() >= MAX_STAGED_ARCHIVES {
        queue.pop_front();
    }
    queue.push_back((staging_id.clone(), staged));
    staging_id
}

fn restore_staged_archive(
    pending: &PendingDeadlockModInstall,
    staging_id: String,
    staged: StagedDeadlockArchive,
) {
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while queue.len() >= MAX_STAGED_ARCHIVES {
        queue.pop_front();
    }
    queue.push_back((staging_id, staged));
}

fn take_staged_archive(
    pending: &PendingDeadlockModInstall,
    staging_id: &str,
) -> Option<StagedDeadlockArchive> {
    let mut queue = pending
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let idx = queue.iter().position(|(id, _)| id == staging_id)?;
    queue.remove(idx).map(|(_, item)| item)
}

fn confirmed_deadlock_root() -> Result<PathBuf, CommandError> {
    execs_core::remembered_deadlock_root().ok_or_else(|| {
        CommandError::new(
            "NoConfirmedRoot",
            "Confirm a Deadlock install folder first.",
        )
    })
}

fn active_deadlock_profile_id(root: &Path) -> Result<String, CommandError> {
    let lib = execs_core::load_deadlock_library(root).map_err(map_deadlock_err)?;
    lib.active_profile_id
        .ok_or_else(|| CommandError::unknown("Save or switch to a Deadlock profile first."))
}

fn map_deadlock_err(err: ProfileError) -> CommandError {
    if execs_core::deadlock::profiles::is_pgi_mismatch_error(&err) {
        CommandError::new("GameInfoVersionMismatch", err.message())
    } else {
        err.into()
    }
}

#[tauri::command]
pub async fn deadlock_hideout_preview(
    app: AppHandle,
) -> Result<tauri::ipc::Response, CommandError> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|err| CommandError::unknown(err.to_string()))?;
    blocking(move || {
        // Without a readable install the preview falls back to its flat scene.
        let bytes = execs_core::remembered_deadlock_root()
            .and_then(|root| {
                let citadel = execs_core::deadlock::citadel_dir(&root);
                execs_core::deadlock::hideout::load_or_build(&citadel, &cache_dir).ok()
            })
            .unwrap_or_default();
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn get_deadlock_library() -> Result<DeadlockLibrary, CommandError> {
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        execs_core::load_deadlock_library(&root).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn get_deadlock_profile_detail() -> Result<Option<DeadlockProfileDetail>, CommandError> {
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let lib = execs_core::load_deadlock_library(&root).map_err(map_deadlock_err)?;
        let Some(active_id) = lib.active_profile_id else {
            return Ok(None);
        };
        execs_core::load_deadlock_profile_detail(&root, &active_id)
            .map(Some)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn capture_deadlock_profile(
    gate: tauri::State<'_, WriteGate>,
    name: String,
) -> Result<DeadlockLibrary, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        execs_core::capture_deadlock_profile(&root, &name).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn create_deadlock_profile(
    gate: tauri::State<'_, WriteGate>,
    name: String,
    activate: bool,
) -> Result<DeadlockLibrary, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        execs_core::create_deadlock_profile(&root, &name, activate).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn switch_deadlock_profile(
    gate: tauri::State<'_, WriteGate>,
    id: String,
) -> Result<DeadlockLibrary, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        execs_core::switch_deadlock_profile(&root, &id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn rename_deadlock_profile(
    gate: tauri::State<'_, WriteGate>,
    id: String,
    name: String,
) -> Result<DeadlockLibrary, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        execs_core::rename_deadlock_profile(&root, &id, &name).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn delete_deadlock_profile(
    gate: tauri::State<'_, WriteGate>,
    id: String,
) -> Result<DeadlockLibrary, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        execs_core::delete_deadlock_profile(&root, &id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn adopt_deadlock_live_gameinfo(
    gate: tauri::State<'_, WriteGate>,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::adopt_deadlock_live_gameinfo(&root, &profile_id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn reset_deadlock_profile_gameinfo_to_stock(
    gate: tauri::State<'_, WriteGate>,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::reset_deadlock_profile_gameinfo_to_stock(&root, &profile_id)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn install_deadlock_gamebanana_mod(
    app: AppHandle,
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockModInstall>,
    id: u64,
    file_id: u64,
    section: Option<String>,
) -> Result<DeadlockModInstallOutcome, CommandError> {
    let section = GameBananaSection::parse(section.as_deref())?;
    let (started_root, started_profile) = blocking(|| {
        execs_core::refuse_if_deadlock_running()?;
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        Ok((root, profile_id))
    })
    .await?;

    let (profile, pick, scratch, downloaded_bytes, total_bytes) = blocking({
        let app = app.clone();
        move || {
            let profile =
                gamebanana::submission_profile_for_game(gamebanana::DEADLOCK_GAME_ID, section, id)?;
            let pick = gamebanana::download_file_for_game(
                gamebanana::DEADLOCK_GAME_ID,
                section,
                id,
                file_id,
                FileUse::Pack,
            )?;
            let scratch =
                execs_core::create_deadlock_download_scratch().map_err(map_deadlock_err)?;
            if let Some(size) = pick.size_bytes {
                execs_core::disk_space::ensure_space(scratch.path(), size)
                    .map_err(map_deadlock_err)?;
            }
            let emit = |stage, downloaded_bytes, total_bytes| {
                let _ = app.emit(
                    gamebanana::INSTALL_PROGRESS_EVENT,
                    gamebanana::GameBananaInstallProgress {
                        section: gamebanana::section_key(section),
                        id,
                        file_id,
                        stage,
                        downloaded_bytes,
                        total_bytes,
                    },
                );
            };
            emit("downloading", 0, pick.size_bytes);
            let mut last_downloaded = 0u64;
            let mut last_total = pick.size_bytes;
            gamebanana::download_pick_to_file_with_progress(
                &pick,
                scratch.path(),
                DEADLOCK_MAX_MOD_BYTES,
                |progress| {
                    let total = progress.total.or(pick.size_bytes);
                    last_downloaded = progress.downloaded;
                    last_total = total;
                    emit("downloading", progress.downloaded, total);
                },
            )?;
            Ok((profile, pick, scratch, last_downloaded, last_total))
        }
    })
    .await?;

    let _guard = gate.lock_for_deadlock_write().await?;
    let pending_ref = pending.inner();
    let file_name = pick.file_name.clone();
    let display_name = profile.name.clone();
    let section_name = gamebanana::section_key(section).to_string();
    let source = DeadlockModSource::GameBanana {
        id,
        section: section_name,
        file_id,
        file_name: file_name.clone(),
        page_url: profile.url,
        author: profile.author,
        version: None,
    };

    let staged = blocking({
        let app = app.clone();
        move || {
            let root = confirmed_deadlock_root()?;
            let profile_id = active_deadlock_profile_id(&root)?;
            if root != started_root || profile_id != started_profile {
                return Err(CommandError::new(
                    "ProfileChanged",
                    "The active Deadlock profile changed while that download was running. Try again.",
                ));
            }
            let _ = app.emit(
                gamebanana::INSTALL_PROGRESS_EVENT,
                gamebanana::GameBananaInstallProgress {
                    section: gamebanana::section_key(section),
                    id,
                    file_id,
                    stage: "extracting",
                    downloaded_bytes: total_bytes.unwrap_or(downloaded_bytes),
                    total_bytes,
                },
            );
            let variant_label = (!pick.description.is_empty()).then_some(pick.description.as_str());
            let entries = execs_core::inspect_deadlock_mod_download(
                scratch,
                &file_name,
                Some(&profile.name),
                variant_label,
            )
            .map_err(map_deadlock_err)?;
            Ok((root, profile_id, file_name, entries))
        }
    })
    .await?;

    let (root, profile_id, file_name, entries) = staged;
    if entries.len() == 1 {
        let title = entries[0].entry.title.clone();
        let selected_paths = vec![entries[0].entry.archive_path.clone()];
        let detail = blocking(move || {
            let _ = app.emit(
                gamebanana::INSTALL_PROGRESS_EVENT,
                gamebanana::GameBananaInstallProgress {
                    section: gamebanana::section_key(section),
                    id,
                    file_id,
                    stage: "installing",
                    downloaded_bytes: total_bytes.unwrap_or(downloaded_bytes),
                    total_bytes,
                },
            );
            execs_core::install_deadlock_staged_vpks(
                &root,
                &profile_id,
                &entries,
                &selected_paths,
                source,
            )
            .map_err(map_deadlock_err)
        })
        .await?;
        execs_core::activity_log::record("done", &format!("Installed Deadlock mod {title}"));
        return Ok(DeadlockModInstallOutcome::Installed {
            detail: Box::new(detail),
        });
    }

    let public_entries: Vec<DeadlockArchiveVpkEntry> =
        entries.iter().map(|item| item.entry.clone()).collect();
    let staging_id = push_staged_archive(
        pending_ref,
        StagedDeadlockArchive {
            root,
            profile_id,
            source,
            entries,
        },
    );
    Ok(DeadlockModInstallOutcome::ChooseVpks {
        staging_id,
        archive_name: file_name,
        display_name,
        entries: public_entries,
    })
}

#[tauri::command]
pub async fn import_deadlock_mod_dialog(
    app: AppHandle,
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockModInstall>,
) -> Result<Option<DeadlockModInstallOutcome>, CommandError> {
    let (started_root, started_profile) = blocking(|| {
        execs_core::refuse_if_deadlock_running()?;
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        Ok((root, profile_id))
    })
    .await?;

    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Import Deadlock mod")
            .add_filter("Deadlock mods", &["vpk", "zip", "7z", "rar"])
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

    let _guard = gate.lock_for_deadlock_write().await?;
    let pending_ref = pending.inner();
    let (root, profile_id, file_name, entries) = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        if root != started_root || profile_id != started_profile {
            return Err(CommandError::new(
                "ProfileChanged",
                "The active Deadlock profile changed while choosing that file. Try again.",
            ));
        }
        let meta =
            std::fs::metadata(&path).map_err(|err| CommandError::unknown(err.to_string()))?;
        if meta.len() > DEADLOCK_MAX_MOD_BYTES {
            return Err(CommandError::unknown(
                execs_core::mods::oversized_mod_message_for(
                    execs_core::GameId::Deadlock,
                    Some(meta.len()),
                ),
            ));
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        let entries = execs_core::inspect_deadlock_mod_file(&path, &file_name, None, None)
            .map_err(map_deadlock_err)?;
        Ok((root, profile_id, file_name, entries))
    })
    .await?;

    let source = DeadlockModSource::Local {
        file_name: file_name.clone(),
    };
    if entries.len() == 1 {
        let title = entries[0].entry.title.clone();
        let selected_paths = vec![entries[0].entry.archive_path.clone()];
        let detail = blocking(move || {
            execs_core::install_deadlock_staged_vpks(
                &root,
                &profile_id,
                &entries,
                &selected_paths,
                source,
            )
            .map_err(map_deadlock_err)
        })
        .await?;
        execs_core::activity_log::record("done", &format!("Imported Deadlock mod {title}"));
        return Ok(Some(DeadlockModInstallOutcome::Installed {
            detail: Box::new(detail),
        }));
    }

    let public_entries: Vec<DeadlockArchiveVpkEntry> =
        entries.iter().map(|item| item.entry.clone()).collect();
    let display_name = Path::new(&file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_name)
        .to_string();
    let staging_id = push_staged_archive(
        pending_ref,
        StagedDeadlockArchive {
            root,
            profile_id,
            source,
            entries,
        },
    );
    Ok(Some(DeadlockModInstallOutcome::ChooseVpks {
        staging_id,
        archive_name: file_name,
        display_name,
        entries: public_entries,
    }))
}

async fn confirm_staged_with<Preflight, PreflightFut, Install, InstallFut>(
    pending: &PendingDeadlockModInstall,
    staging_id: String,
    selected_paths: Vec<String>,
    preflight: Preflight,
    install: Install,
) -> Result<DeadlockProfileDetail, CommandError>
where
    Preflight: FnOnce() -> PreflightFut,
    PreflightFut: std::future::Future<Output = Result<(PathBuf, String), CommandError>>,
    Install: FnOnce(PathBuf, String, StagedDeadlockArchive, Vec<String>) -> InstallFut,
    InstallFut: std::future::Future<
        Output = Result<
            (
                Result<DeadlockProfileDetail, CommandError>,
                Option<StagedDeadlockArchive>,
            ),
            CommandError,
        >,
    >,
{
    if selected_paths.is_empty() {
        return Err(CommandError::unknown(
            "Select at least one .vpk to install.",
        ));
    }
    let (root, profile_id) = preflight().await?;
    let Some(staged) = take_staged_archive(pending, &staging_id) else {
        return Err(CommandError::new(
            "ImportReviewExpired",
            "That mod selection expired. Download or import the archive again.",
        ));
    };
    if root != staged.root || profile_id != staged.profile_id {
        return Err(CommandError::new(
            "ProfileChanged",
            "The active Deadlock profile changed before those files were installed. Try again.",
        ));
    }
    let (result, restore_if_failed) = install(root, profile_id, staged, selected_paths).await?;
    if let Some(staged) = restore_if_failed {
        restore_staged_archive(pending, staging_id, staged);
    }
    result
}

#[tauri::command]
pub async fn confirm_deadlock_staged_mod(
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockModInstall>,
    staging_id: String,
    selected_paths: Vec<String>,
) -> Result<DeadlockProfileDetail, CommandError> {
    if selected_paths.is_empty() {
        return Err(CommandError::unknown(
            "Select at least one .vpk to install.",
        ));
    }
    let _guard = gate.lock_for_deadlock_write().await?;
    let count = selected_paths.len();
    let detail = confirm_staged_with(
        pending.inner(),
        staging_id,
        selected_paths,
        || {
            blocking(|| {
                execs_core::refuse_if_deadlock_running()?;
                let root = confirmed_deadlock_root()?;
                let profile_id = active_deadlock_profile_id(&root)?;
                Ok((root, profile_id))
            })
        },
        |root, profile_id, staged, selected_paths| {
            blocking(move || {
                if let Err(err) = execs_core::refuse_if_deadlock_running() {
                    return Ok((Err(err.into()), Some(staged)));
                }
                let res = execs_core::install_deadlock_staged_vpks(
                    &root,
                    &profile_id,
                    &staged.entries,
                    &selected_paths,
                    staged.source.clone(),
                )
                .map_err(map_deadlock_err);
                let restore = if res.is_err() { Some(staged) } else { None };
                Ok((res, restore))
            })
        },
    )
    .await?;
    execs_core::activity_log::record(
        "done",
        &format!("Installed {count} Deadlock mod(s) from archive"),
    );
    Ok(detail)
}

#[tauri::command]
pub async fn cancel_deadlock_staged_mod(
    pending: tauri::State<'_, PendingDeadlockModInstall>,
    staging_id: String,
) -> Result<(), CommandError> {
    let _ = take_staged_archive(pending.inner(), &staging_id);
    Ok(())
}

#[tauri::command]
pub async fn set_deadlock_mod_enabled(
    gate: tauri::State<'_, WriteGate>,
    mod_id: String,
    enabled: bool,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_mod_enabled(&root, &profile_id, &mod_id, enabled)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn reorder_deadlock_mods(
    gate: tauri::State<'_, WriteGate>,
    mod_ids: Vec<String>,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::reorder_deadlock_mods(&root, &profile_id, &mod_ids).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn remove_deadlock_mod(
    gate: tauri::State<'_, WriteGate>,
    mod_id: String,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::remove_deadlock_mod(&root, &profile_id, &mod_id).map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Removed Deadlock mod");
    Ok(detail)
}

#[tauri::command]
pub async fn get_deadlock_launch_sync_status() -> Result<DeadlockLaunchSyncStatus, CommandError> {
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::deadlock_launch_sync_status(&profile_id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn set_deadlock_launch_options(
    gate: tauri::State<'_, WriteGate>,
    options: String,
    write_steam: bool,
) -> Result<DeadlockSetLaunchResult, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_launch_options(&profile_id, &options, write_steam)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn adopt_deadlock_steam_launch_options(
    gate: tauri::State<'_, WriteGate>,
) -> Result<DeadlockSetLaunchResult, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::adopt_deadlock_steam_launch_options(&profile_id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn get_deadlock_cfg_files() -> Result<Vec<DeadlockCfgFile>, CommandError> {
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::read_deadlock_cfg_files(&root, &profile_id).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn save_deadlock_cfg_file(
    gate: tauri::State<'_, WriteGate>,
    path: String,
    text: String,
) -> Result<Vec<DeadlockCfgFile>, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::save_deadlock_cfg_file(&root, &profile_id, &path, &text)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn delete_deadlock_cfg_file(
    gate: tauri::State<'_, WriteGate>,
    path: String,
) -> Result<Vec<DeadlockCfgFile>, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::delete_deadlock_cfg_file(&root, &profile_id, &path).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn set_deadlock_perf_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockPerfConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_perf_config(&root, &profile_id, config).map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock performance config");
    Ok(detail)
}

#[tauri::command]
pub async fn rebuild_deadlock_perf_mods(
    gate: tauri::State<'_, WriteGate>,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::rebuild_deadlock_perf_mods(&root, &profile_id).map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Rebuilt Deadlock performance packs");
    Ok(detail)
}

#[tauri::command]
pub async fn clean_deadlock_video_dead_keys(
    gate: tauri::State<'_, WriteGate>,
) -> Result<DeadlockVideoCleanupResult, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let result = blocking(|| {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::clean_deadlock_video_dead_keys(&root, &profile_id).map_err(map_deadlock_err)
    })
    .await?;
    let count = result.removed_keys.len();
    execs_core::activity_log::record(
        "done",
        &format!("Cleaned {count} dead line(s) from Deadlock video.txt"),
    );
    Ok(result)
}

#[tauri::command]
pub async fn import_deadlock_config_dialog(
    app: AppHandle,
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockModInstall>,
) -> Result<Option<DeadlockConfigImportReview>, CommandError> {
    let (started_root, started_profile) = blocking(|| {
        execs_core::refuse_if_deadlock_running()?;
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        Ok((root, profile_id))
    })
    .await?;

    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Import Deadlock config or pack")
            .add_filter(
                "Deadlock configs & packs",
                &["gi", "txt", "cfg", "vcfg", "zip"],
            )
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

    let _guard = gate.lock_for_deadlock_write().await?;
    let pending_ref = pending.inner();
    let is_zip = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));

    if is_zip {
        let (root, profile_id, file_name, staged_pack) = blocking(move || {
            let root = confirmed_deadlock_root()?;
            let profile_id = active_deadlock_profile_id(&root)?;
            if root != started_root || profile_id != started_profile {
                return Err(CommandError::new(
                    "ProfileChanged",
                    "The active Deadlock profile changed while choosing that file. Try again.",
                ));
            }
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("pack.zip")
                .to_string();
            let staged_pack =
                execs_core::inspect_deadlock_pack_archive(&root, &profile_id, &path, &file_name)
                    .map_err(map_deadlock_err)?;
            Ok((root, profile_id, file_name, staged_pack))
        })
        .await?;

        let mut review = staged_pack.review;
        if !staged_pack.staged_vpks.is_empty() {
            let staging_id = push_staged_archive(
                pending_ref,
                StagedDeadlockArchive {
                    root,
                    profile_id,
                    source: DeadlockModSource::Local { file_name },
                    entries: staged_pack.staged_vpks,
                },
            );
            review.pack_staging_id = Some(staging_id);
        }
        return Ok(Some(review));
    }

    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        if root != started_root || profile_id != started_profile {
            return Err(CommandError::new(
                "ProfileChanged",
                "The active Deadlock profile changed while choosing that file. Try again.",
            ));
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("config")
            .to_string();
        let text = read_small_text_bounded(&path, MAX_GAMEINFO_BYTES)
            .map_err(|err| CommandError::unknown(err.to_string()))?;
        execs_core::inspect_deadlock_config_import_for_profile(
            &root,
            &profile_id,
            &file_name,
            &text,
        )
        .map(Some)
        .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn apply_deadlock_config_import(
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockModInstall>,
    overrides: DeadlockPerfOverrides,
    extra_convars: BTreeMap<String, String>,
    pack_staging_id: Option<String>,
    selected_pack_vpks: Option<Vec<String>>,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let selected_vpks = selected_pack_vpks.unwrap_or_default();

    // Run preflight before consuming the staged archive so transient blockers
    // (such as Deadlock running) leave the staged pack intact for retry.
    let (root, profile_id) = blocking(|| {
        execs_core::refuse_if_deadlock_running()?;
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        Ok((root, profile_id))
    })
    .await?;

    let staged_entry = match pack_staging_id.as_deref() {
        Some(id) if !selected_vpks.is_empty() => {
            let Some(staged) = take_staged_archive(pending.inner(), id) else {
                return Err(CommandError::new(
                    "ImportReviewExpired",
                    "That pack selection expired. Import the archive again.",
                ));
            };
            if root != staged.root || profile_id != staged.profile_id {
                return Err(CommandError::new(
                    "ProfileChanged",
                    "The active Deadlock profile changed before that pack was installed. Try again.",
                ));
            }
            Some((id.to_string(), staged))
        }
        Some(id) => take_staged_archive(pending.inner(), id).map(|item| (id.to_string(), item)),
        None => None,
    };

    let (result, restore_if_failed) = blocking(move || {
        let staged_vpks = staged_entry.as_ref().and_then(|(_, staged)| {
            if selected_vpks.is_empty() {
                None
            } else {
                Some((
                    staged.entries.as_slice(),
                    selected_vpks.as_slice(),
                    staged.source.clone(),
                ))
            }
        });
        let res = execs_core::apply_deadlock_config_import_with_staged_vpks(
            &root,
            &profile_id,
            overrides,
            extra_convars,
            staged_vpks,
        )
        .map_err(map_deadlock_err);
        let leftover = if res.is_err() { staged_entry } else { None };
        Ok((res, leftover))
    })
    .await?;

    if let Some((id, staged)) = restore_if_failed {
        restore_staged_archive(pending.inner(), id, staged);
    }
    let detail = result?;
    execs_core::activity_log::record("done", "Applied imported Deadlock config/pack");
    Ok(detail)
}

#[tauri::command]
pub async fn pick_deadlock_hitsound_dialog(
    app: AppHandle,
    gate: tauri::State<'_, WriteGate>,
) -> Result<Option<DeadlockHitsoundAssetInfo>, CommandError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose Deadlock audio file")
            .add_filter("Audio files", &["wav", "mp3", "ogg", "oga"])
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

    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("hitsound.wav")
            .to_string();
        let bytes = read_small_file_bounded(&path, HITSOUND_MAX_BYTES)
            .map_err(|err| CommandError::unknown(err.to_string()))?;
        execs_core::import_deadlock_hitsound_audio(&file_name, &bytes)
            .map(Some)
            .map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn import_deadlock_hitsound_bytes(
    gate: tauri::State<'_, WriteGate>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<DeadlockHitsoundAssetInfo, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        execs_core::import_deadlock_hitsound_audio(&file_name, &bytes).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn inspect_deadlock_hitsound_source(
    source: DeadlockHitsoundSource,
) -> Result<Option<DeadlockHitsoundWaveform>, CommandError> {
    blocking(move || {
        execs_core::inspect_deadlock_hitsound_source(&source).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn render_deadlock_hitsound_preview(
    slot: DeadlockHitsoundSlot,
) -> Result<tauri::ipc::Response, CommandError> {
    let bytes = blocking(move || {
        execs_core::render_deadlock_hitsound_preview_wav(&slot).map_err(map_deadlock_err)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
}

#[tauri::command]
pub async fn preview_comfig_sound(hash: String) -> Result<tauri::ipc::Response, CommandError> {
    let bytes = blocking(move || {
        let wav = crate::hitsound_fetch::fetch_comfig_wav(&hash)?;
        Ok(execs_core::preview_wav(&wav))
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn import_deadlock_comfig_sound(
    gate: tauri::State<'_, WriteGate>,
    hash: String,
    name: String,
) -> Result<DeadlockHitsoundAssetInfo, CommandError> {
    let wav = blocking(move || Ok(crate::hitsound_fetch::fetch_comfig_wav(&hash)?)).await?;
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let label = if name.trim().is_empty() {
            "comfig-sound.wav"
        } else {
            name.as_str()
        };
        execs_core::import_deadlock_hitsound_audio(label, &wav).map_err(map_deadlock_err)
    })
    .await
}

#[tauri::command]
pub async fn set_deadlock_hitsounds_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockHitsoundConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_hitsounds_config(&root, &profile_id, config)
            .map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock custom sounds");
    Ok(detail)
}

#[tauri::command]
pub async fn set_deadlock_hpbars_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockHpBarConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_hpbars_config(&root, &profile_id, config).map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock HP bars");
    Ok(detail)
}

#[tauri::command]
pub async fn set_deadlock_crosshair_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockCrosshairConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_crosshair_config(&root, &profile_id, config)
            .map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock crosshair");
    Ok(detail)
}

#[tauri::command]
pub async fn set_deadlock_gameplay_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockGameplayConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_gameplay_config(&root, &profile_id, config)
            .map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock gameplay settings");
    Ok(detail)
}

#[tauri::command]
pub async fn set_deadlock_binds_config(
    gate: tauri::State<'_, WriteGate>,
    config: DeadlockBindsConfig,
) -> Result<DeadlockProfileDetail, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    let detail = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::set_deadlock_binds_config(&root, &profile_id, config).map_err(map_deadlock_err)
    })
    .await?;
    execs_core::activity_log::record("done", "Saved Deadlock keybinds");
    Ok(detail)
}

#[tauri::command]
pub async fn detect_deadlock_external_managers(
) -> Result<Vec<DetectedDeadlockManager>, CommandError> {
    blocking(|| {
        let root = confirmed_deadlock_root()?;
        Ok(execs_core::detect_deadlock_external_managers(&root))
    })
    .await
}

#[tauri::command]
pub async fn inspect_deadlock_manager_import(
    pending: tauri::State<'_, PendingDeadlockSetupImport>,
    kind: DeadlockExternalManagerKind,
    path: String,
) -> Result<DeadlockSetupImportReview, CommandError> {
    let (root, mut staged) = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let dir = PathBuf::from(&path);
        let staged = match kind {
            DeadlockExternalManagerKind::DeadlockModManager => {
                execs_core::inspect_dmm_directory(&dir, Some(&root)).map_err(map_deadlock_err)?
            }
            DeadlockExternalManagerKind::Grimoire => {
                execs_core::inspect_grimoire_directory(&dir, Some(&root))
                    .map_err(map_deadlock_err)?
            }
        };
        Ok((root, staged))
    })
    .await?;

    staged = blocking(move || {
        resolve_pending_gamebanana_mods(&mut staged.review);
        Ok(staged)
    })
    .await?;

    Ok(push_staged_setup(pending.inner(), root, staged))
}

#[tauri::command]
pub async fn pick_deadlock_setup_import_dialog(
    app: AppHandle,
    pending: tauri::State<'_, PendingDeadlockSetupImport>,
    mode: String,
) -> Result<Option<DeadlockSetupImportReview>, CommandError> {
    let is_folder = mode.eq_ignore_ascii_case("folder");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        if is_folder {
            app.dialog()
                .file()
                .set_title("Choose Deadlock mod manager, interchange, or setup folder")
                .blocking_pick_folder()
        } else {
            app.dialog()
                .file()
                .set_title("Import Deadlock setup, interchange bundle, or profile")
                .add_filter(
                    "Deadlock setups & bundles",
                    &[
                        "json", "zip", "7z", "rar", "vpk", "cfg", "gi", "txt", "lst", "vcfg",
                    ],
                )
                .blocking_pick_file()
        }
    })
    .await
    .map_err(|err| CommandError::unknown(err.to_string()))?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|err| CommandError::unknown(err.to_string()))?;

    let (root, mut staged) = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let data_dir =
            execs_core::deadlock::try_default_deadlock_data_dir().map_err(map_deadlock_err)?;
        let staged = execs_core::inspect_deadlock_setup_path_in(&data_dir, Some(&root), &path)
            .map_err(map_deadlock_err)?;
        Ok((root, staged))
    })
    .await?;

    staged = blocking(move || {
        resolve_pending_gamebanana_mods(&mut staged.review);
        Ok(staged)
    })
    .await?;

    Ok(Some(push_staged_setup(pending.inner(), root, staged)))
}

#[tauri::command]
pub async fn inspect_deadlock_share_code(
    pending: tauri::State<'_, PendingDeadlockSetupImport>,
    code: String,
) -> Result<DeadlockSetupImportReview, CommandError> {
    let (root, mut staged) = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let staged = execs_core::inspect_deadlock_share_code(&code).map_err(map_deadlock_err)?;
        Ok((root, staged))
    })
    .await?;

    staged = blocking(move || {
        resolve_pending_gamebanana_mods(&mut staged.review);
        Ok(staged)
    })
    .await?;

    Ok(push_staged_setup(pending.inner(), root, staged))
}

#[tauri::command]
pub async fn discard_deadlock_setup_import(
    pending: tauri::State<'_, PendingDeadlockSetupImport>,
    staging_id: String,
) -> Result<(), CommandError> {
    let _ = take_staged_setup(pending.inner(), &staging_id);
    Ok(())
}

#[tauri::command]
pub async fn apply_deadlock_setup_import(
    app: AppHandle,
    gate: tauri::State<'_, WriteGate>,
    pending: tauri::State<'_, PendingDeadlockSetupImport>,
    selection: DeadlockSetupImportSelection,
) -> Result<DeadlockSetupImportResult, CommandError> {
    // Preflight before consuming staged state so closing Deadlock allows a clean retry.
    let started_root = blocking(|| {
        execs_core::refuse_if_deadlock_running()?;
        confirmed_deadlock_root()
    })
    .await?;

    let Some(staged_entry) = take_staged_setup(pending.inner(), &selection.staging_id) else {
        return Err(CommandError::new(
            "ImportReviewExpired",
            "That import review expired. Inspect the source again.",
        ));
    };
    if staged_entry.root != started_root {
        restore_staged_setup(pending.inner(), selection.staging_id.clone(), staged_entry);
        return Err(CommandError::new(
            "InstallChanged",
            "The confirmed Deadlock install changed. Inspect the source again.",
        ));
    }

    let enabled_set: std::collections::BTreeSet<String> =
        selection.enabled_mod_keys.iter().cloned().collect();

    // Identify which selected mods are already staged locally vs need GameBanana download.
    let remote_keys: Vec<String> = selection
        .selected_mod_keys
        .iter()
        .filter(|k| {
            !staged_entry.staged.staged_mods.contains_key(*k)
                && staged_entry.staged.review.mods.iter().any(|m| {
                    &m.key == *k
                        && matches!(
                            m.status,
                            DeadlockImportModStatus::GameBananaExact
                                | DeadlockImportModStatus::GameBananaUpgraded
                        )
                        && m.gamebanana
                            .as_ref()
                            .and_then(|gb| gb.resolved_file_id)
                            .is_some()
                })
        })
        .cloned()
        .collect();

    // Download remote GameBanana mods (outside the write lock so network I/O does not hold it).
    let remote_total = remote_keys.len();
    let review_mods_snapshot = staged_entry.staged.review.mods.clone();
    let (downloaded_map, skipped_mods) = if remote_total > 0 {
        blocking({
            let app = app.clone();
            move || {
                let mut downloaded: BTreeMap<String, StagedImportModPayload> = BTreeMap::new();
                let mut skipped: Vec<String> = Vec::new();
                for (idx, mod_key) in remote_keys.iter().enumerate() {
                    let Some(meta) = review_mods_snapshot.iter().find(|m| &m.key == mod_key) else {
                        continue;
                    };
                    let Some(ref gb) = meta.gamebanana else {
                        continue;
                    };
                    let Some(file_id) = gb.resolved_file_id else {
                        continue;
                    };
                    let _ = app.emit(
                        DEADLOCK_SETUP_IMPORT_PROGRESS_EVENT,
                        DeadlockSetupImportProgress {
                            current: idx + 1,
                            total: remote_total,
                            mod_name: meta.name.clone(),
                            stage: "downloading",
                        },
                    );
                    let section = GameBananaSection::parse(Some(gb.section.as_str()))
                        .unwrap_or(GameBananaSection::Mod);
                    let dl_res: Result<StagedImportModPayload, String> = (|| {
                        let pick = gamebanana::download_file_for_game(
                            gamebanana::DEADLOCK_GAME_ID,
                            section,
                            gb.submission_id,
                            file_id,
                            FileUse::Pack,
                        )?;
                        let scratch = execs_core::create_deadlock_download_scratch()
                            .map_err(|err| err.message().to_string())?;
                        if let Some(size) = pick.size_bytes {
                            execs_core::disk_space::ensure_space(scratch.path(), size)
                                .map_err(|err| err.message().to_string())?;
                        }
                        gamebanana::download_pick_to_file_with_progress(
                            &pick,
                            scratch.path(),
                            DEADLOCK_MAX_MOD_BYTES,
                            |_| {},
                        )?;
                        let _ = app.emit(
                            DEADLOCK_SETUP_IMPORT_PROGRESS_EVENT,
                            DeadlockSetupImportProgress {
                                current: idx + 1,
                                total: remote_total,
                                mod_name: meta.name.clone(),
                                stage: "extracting",
                            },
                        );
                        let mut vpks = execs_core::inspect_deadlock_mod_download(
                            scratch,
                            &pick.file_name,
                            Some(&meta.name),
                            None,
                        )
                        .map_err(|err| err.message().to_string())?;
                        if vpks.len() > 1 {
                            if let Some(ref stem) = gb.vpk_stem {
                                let wanted = stem.to_ascii_lowercase();
                                let matched: Vec<_> = vpks
                                    .iter()
                                    .filter(|v| vpk_archive_stem(&v.entry.archive_path) == wanted)
                                    .cloned()
                                    .collect();
                                if !matched.is_empty() {
                                    vpks = matched;
                                }
                            }
                        }
                        Ok(StagedImportModPayload {
                            mod_key: mod_key.clone(),
                            display_name: meta.name.clone(),
                            author: meta.author.clone(),
                            source: DeadlockModSource::GameBanana {
                                id: gb.submission_id,
                                section: gb.section.clone(),
                                file_id,
                                file_name: pick.file_name,
                                page_url: gb.page_url.clone(),
                                author: meta.author.clone(),
                                version: None,
                            },
                            vpks,
                        })
                    })();

                    match dl_res {
                        Ok(payload) => {
                            downloaded.insert(mod_key.clone(), payload);
                        }
                        Err(reason) => {
                            skipped.push(format!("{}: {reason}", meta.name));
                        }
                    }
                }
                Ok((downloaded, skipped))
            }
        })
        .await?
    } else {
        (BTreeMap::new(), Vec::new())
    };

    let downloaded_mods = downloaded_map.len();
    let mut ordered_mods = Vec::new();
    for mod_key in &selection.selected_mod_keys {
        let enabled = enabled_set.contains(mod_key);
        if let Some(local_payload) = staged_entry.staged.staged_mods.get(mod_key) {
            ordered_mods.push((local_payload.clone(), enabled));
        } else if let Some(remote_payload) = downloaded_map.get(mod_key) {
            ordered_mods.push((remote_payload.clone(), enabled));
        }
    }

    let crosshair = if selection.import_crosshair {
        selection
            .crosshair_override
            .clone()
            .or_else(|| staged_entry.staged.review.crosshair.clone())
    } else {
        None
    };

    let perf_patch = if selection.import_perf {
        staged_entry
            .staged
            .review
            .perf_review
            .as_ref()
            .map(|r| (r.overrides_patch.clone(), r.extra_convars.clone()))
    } else {
        None
    };

    let gameplay = if selection.import_gameplay {
        staged_entry.staged.review.gameplay.clone()
    } else {
        None
    };

    let binds = if selection.import_binds {
        staged_entry.staged.review.binds.clone()
    } else {
        None
    };

    let selected_cfg_set: std::collections::BTreeSet<String> = selection
        .selected_cfg_paths
        .iter()
        .map(|p| p.to_ascii_lowercase())
        .collect();
    let mut cfg_files: Vec<DeadlockImportCfgEntry> = staged_entry
        .staged
        .review
        .cfg_files
        .iter()
        .filter(|c| selected_cfg_set.contains(&c.path.to_ascii_lowercase()))
        .cloned()
        .collect();
    if let Some(ref custom_autoexec) = selection.autoexec_commands_override {
        if selected_cfg_set.contains("autoexec.cfg") {
            let lines: Vec<String> = custom_autoexec
                .iter()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect();
            if !lines.is_empty() {
                cfg_files.retain(|c| !c.path.eq_ignore_ascii_case("autoexec.cfg"));
                let line_count = lines.len();
                cfg_files.push(DeadlockImportCfgEntry {
                    path: "autoexec.cfg".to_string(),
                    text: format!("{}\n", lines.join("\n")),
                    line_count,
                });
            }
        }
    }

    let commit = DeadlockSetupImportCommit {
        target: selection.target.clone(),
        mods: ordered_mods,
        downloaded_mods,
        skipped_mods,
        crosshair,
        perf_patch,
        gameplay,
        binds,
        cfg_files,
    };

    let _guard = gate.lock_for_deadlock_write().await?;
    let staging_id = selection.staging_id.clone();
    let (res, restore_if_failed) = blocking(move || {
        let root = confirmed_deadlock_root()?;
        if root != started_root {
            return Ok((
                Err(CommandError::new(
                    "InstallChanged",
                    "The confirmed Deadlock install changed. Try again.",
                )),
                Some(staged_entry),
            ));
        }
        let apply_res =
            execs_core::apply_deadlock_setup_import(&root, commit).map_err(map_deadlock_err);
        let leftover = if apply_res.is_err() {
            Some(staged_entry)
        } else {
            None
        };
        Ok((apply_res, leftover))
    })
    .await?;

    if let Some(leftover) = restore_if_failed {
        restore_staged_setup(pending.inner(), staging_id, leftover);
    }

    let result = res?;
    execs_core::activity_log::record(
        "done",
        &format!("Imported Deadlock setup into '{}'", result.detail.name),
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_staged(root: &str, profile_id: &str) -> StagedDeadlockArchive {
        StagedDeadlockArchive {
            root: PathBuf::from(root),
            profile_id: profile_id.to_string(),
            source: DeadlockModSource::Local {
                file_name: "pack.zip".to_string(),
            },
            entries: Vec::new(),
        }
    }

    #[test]
    fn confirm_staged_preserves_archive_on_preflight_and_install_failures() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let pending = PendingDeadlockModInstall::default();
            let id = push_staged_archive(&pending, sample_staged("/deadlock", "p1"));

            // Preflight failure (e.g. Deadlock running) keeps the staged entry intact.
            let err = confirm_staged_with(
                &pending,
                id.clone(),
                vec!["a.vpk".into()],
                || async { Err(CommandError::new("GameRunning", "Close Deadlock first.")) },
                |_, _, _, _| async { unreachable!("install must not run when preflight fails") },
            )
            .await
            .unwrap_err();
            assert_eq!(err.code, "GameRunning");

            // Retryable install failure restores the staged entry for another attempt.
            let err = confirm_staged_with(
                &pending,
                id.clone(),
                vec!["a.vpk".into()],
                || async { Ok((PathBuf::from("/deadlock"), "p1".into())) },
                |_, _, staged, _| async {
                    Ok((
                        Err(CommandError::new("DiskFull", "Not enough disk space.")),
                        Some(staged),
                    ))
                },
            )
            .await
            .unwrap_err();
            assert_eq!(err.code, "DiskFull");
            assert!(take_staged_archive(&pending, &id).is_some());
        });
    }
}
