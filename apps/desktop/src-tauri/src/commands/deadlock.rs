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
    DeadlockCrosshairConfig, DeadlockGameplayConfig, DeadlockHitsoundAssetInfo,
    DeadlockHitsoundConfig, DeadlockHitsoundSlot, DeadlockHitsoundSource, DeadlockHitsoundWaveform,
    DeadlockHpBarConfig, DeadlockLaunchSyncStatus, DeadlockLibrary, DeadlockModSource,
    DeadlockPerfConfig, DeadlockPerfOverrides, DeadlockProfileDetail, DeadlockSetLaunchResult,
    DeadlockStagedVpk, DeadlockVideoCleanupResult, ProfileError,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

use super::shared::blocking;
use crate::error::CommandError;
use crate::gamebanana::{self, FileUse, GameBananaSection};
use crate::WriteGate;

const MAX_STAGED_ARCHIVES: usize = 4;

#[derive(Default)]
pub struct PendingDeadlockModInstall(Mutex<VecDeque<(String, StagedDeadlockArchive)>>);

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
