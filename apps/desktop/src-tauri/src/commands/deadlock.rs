//! Deadlock profile, `gameinfo.gi`, mod addon, launch-option, and cfg IPC commands.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use execs_core::mods::MAX_MOD_BYTES;
use execs_core::{
    DeadlockArchiveVpkEntry, DeadlockCfgFile, DeadlockLaunchSyncStatus, DeadlockLibrary,
    DeadlockModSource, DeadlockProfileDetail, DeadlockSetLaunchResult, DeadlockStagedVpk,
    ProfileError,
};
use serde::Serialize;
use tauri::AppHandle;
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
        detail: DeadlockProfileDetail,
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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

    let (profile, pick, bytes) = blocking(move || {
        let profile =
            gamebanana::submission_profile_for_game(gamebanana::DEADLOCK_GAME_ID, section, id)?;
        let pick = gamebanana::download_file_in(section, id, file_id, FileUse::Pack)?;
        let bytes = gamebanana::download_pick(&pick)?;
        Ok((profile, pick, bytes))
    })
    .await?;

    let _guard = gate.lock_for_write().await?;
    let pending_ref = pending.inner();
    let file_name = pick.file_name.clone();
    let display_name = profile.name.clone();
    let section_name = match section {
        GameBananaSection::Mod => "mod",
        GameBananaSection::Sound => "sound",
    }
    .to_string();
    let source = DeadlockModSource::GameBanana {
        id,
        section: section_name,
        file_id,
        file_name: file_name.clone(),
        page_url: profile.url,
        author: profile.author,
        version: None,
    };

    let staged = blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        if root != started_root || profile_id != started_profile {
            return Err(CommandError::new(
                "ProfileChanged",
                "The active Deadlock profile changed while that download was running. Try again.",
            ));
        }
        let variant_label = (!pick.description.is_empty()).then_some(pick.description.as_str());
        let entries = execs_core::inspect_deadlock_mod_payload(
            &file_name,
            &bytes,
            Some(&profile.name),
            variant_label,
        )
        .map_err(map_deadlock_err)?;
        Ok((root, profile_id, file_name, entries))
    })
    .await?;

    let (root, profile_id, file_name, entries) = staged;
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
        execs_core::activity_log::record("done", &format!("Installed Deadlock mod {title}"));
        return Ok(DeadlockModInstallOutcome::Installed { detail });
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

    let _guard = gate.lock_for_write().await?;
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
        if meta.len() > MAX_MOD_BYTES {
            return Err(CommandError::unknown(
                execs_core::mods::oversized_mod_message(Some(meta.len())),
            ));
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("mod.vpk")
            .to_string();
        let bytes = std::fs::read(&path).map_err(|err| CommandError::unknown(err.to_string()))?;
        let entries = execs_core::inspect_deadlock_mod_payload(&file_name, &bytes, None, None)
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
        return Ok(Some(DeadlockModInstallOutcome::Installed { detail }));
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
    let _guard = gate.lock_for_write().await?;
    let Some(staged) = take_staged_archive(pending.inner(), &staging_id) else {
        return Err(CommandError::new(
            "ImportReviewExpired",
            "That mod selection expired. Download or import the archive again.",
        ));
    };
    let count = selected_paths.len();
    let detail = blocking(move || {
        execs_core::refuse_if_deadlock_running()?;
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        if root != staged.root || profile_id != staged.profile_id {
            return Err(CommandError::new(
                "ProfileChanged",
                "The active Deadlock profile changed before those files were installed. Try again.",
            ));
        }
        execs_core::install_deadlock_staged_vpks(
            &root,
            &profile_id,
            &staged.entries,
            &selected_paths,
            staged.source,
        )
        .map_err(map_deadlock_err)
    })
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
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
    let _guard = gate.lock_for_write().await?;
    blocking(move || {
        let root = confirmed_deadlock_root()?;
        let profile_id = active_deadlock_profile_id(&root)?;
        execs_core::delete_deadlock_cfg_file(&root, &profile_id, &path).map_err(map_deadlock_err)
    })
    .await
}
