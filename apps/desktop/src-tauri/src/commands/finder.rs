//! Finding, confirming and locking the TF2 and Deadlock installs.

use std::path::Path;

use execs_core::{DeadlockInstall, GameId, ProfileError, Tf2Install, WriteLock};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use super::launch::{cancel_launch, open_game_and_wait};
use super::shared::blocking;
use crate::error::CommandError;
use crate::{ExclusiveOperation, WriteGate};

#[tauri::command]
pub async fn scan_tf2_installs() -> Result<Vec<Tf2Install>, CommandError> {
    blocking(|| Ok(execs_core::scan_tf2_installs())).await
}

#[tauri::command]
pub async fn browse_tf2_root(app: AppHandle) -> Result<Option<Tf2Install>, CommandError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Pick Team Fortress 2")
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
    let root = execs_core::normalize_tf2_root(&path)?;
    Ok(Some(Tf2Install {
        path: root.to_string_lossy().into_owned(),
    }))
}

#[tauri::command]
pub async fn confirm_tf2_root(
    gate: tauri::State<'_, WriteGate>,
    path: String,
) -> Result<Tf2Install, CommandError> {
    let _guard = gate.lock_for_write().await?;
    blocking(move || {
        let root = execs_core::remember_tf2_root(Path::new(&path))?;
        Ok(Tf2Install {
            path: root.to_string_lossy().into_owned(),
        })
    })
    .await
}

#[tauri::command]
pub async fn get_tf2_root() -> Result<Option<Tf2Install>, CommandError> {
    blocking(|| {
        Ok(execs_core::remembered_tf2_root().map(|path| Tf2Install {
            path: path.to_string_lossy().into_owned(),
        }))
    })
    .await
}

/// The saved TF2 folder when it no longer holds TF2 (a disconnected drive, a
/// changed drive letter or a moved install). `None` when it is fine or unset.
#[tauri::command]
pub async fn get_missing_tf2_root() -> Result<Option<String>, CommandError> {
    blocking(|| Ok(execs_core::unavailable_tf2_root())).await
}

#[tauri::command]
pub async fn tf2_write_lock() -> Result<WriteLock, CommandError> {
    blocking(|| Ok(execs_core::write_lock_status())).await
}

fn deadlock_install_from_root(root: &Path) -> DeadlockInstall {
    DeadlockInstall {
        path: root.to_string_lossy().into_owned(),
        client_version: execs_core::read_deadlock_client_version(root),
    }
}

#[tauri::command]
pub async fn scan_deadlock_installs() -> Result<Vec<DeadlockInstall>, CommandError> {
    blocking(|| Ok(execs_core::scan_deadlock_installs())).await
}

#[tauri::command]
pub async fn browse_deadlock_root(app: AppHandle) -> Result<Option<DeadlockInstall>, CommandError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Pick Deadlock")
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
    let root = execs_core::normalize_deadlock_root(&path)?;
    Ok(Some(deadlock_install_from_root(&root)))
}

#[tauri::command]
pub async fn confirm_deadlock_root(
    gate: tauri::State<'_, WriteGate>,
    path: String,
) -> Result<DeadlockInstall, CommandError> {
    let _guard = gate.lock_for_deadlock_write().await?;
    blocking(move || {
        let root = execs_core::remember_deadlock_root(Path::new(&path))?;
        Ok(deadlock_install_from_root(&root))
    })
    .await
}

#[tauri::command]
pub async fn get_deadlock_root() -> Result<Option<DeadlockInstall>, CommandError> {
    blocking(|| Ok(execs_core::remembered_deadlock_root().map(|p| deadlock_install_from_root(&p))))
        .await
}

#[tauri::command]
pub async fn get_missing_deadlock_root() -> Result<Option<String>, CommandError> {
    blocking(|| Ok(execs_core::unavailable_deadlock_root())).await
}

#[tauri::command]
pub async fn deadlock_write_lock() -> Result<WriteLock, CommandError> {
    blocking(|| Ok(execs_core::write_lock_status_for(GameId::Deadlock))).await
}

#[tauri::command]
pub async fn launch_deadlock(gate: tauri::State<'_, WriteGate>) -> Result<(), CommandError> {
    let data_dir = execs_core::try_execs_data_dir().map_err(CommandError::unknown)?;
    let operation = gate.begin_deadlock_launch().await?;
    if let Err(error) = ready_deadlock().await {
        operation.finish();
        return Err(error);
    }
    open_game_and_wait(operation, data_dir).await
}

/// Everything before Deadlock opens.
pub(super) async fn ready_deadlock() -> Result<(), CommandError> {
    blocking(|| {
        let Some(root) = execs_core::remembered_deadlock_root() else {
            return Err(CommandError::new(
                "NoConfirmedRoot",
                "Choose your Deadlock folder first.",
            ));
        };
        execs_core::refuse_if_deadlock_running()?;
        // After an update the game would start without the profile's mods.
        execs_core::restore_deadlock_gameinfo(&root).map_err(|err| {
            let reason = match &err {
                ProfileError::Io(reason) => reason.clone(),
                err => err.message(),
            };
            let message =
                format!("Deadlock wasn't started: its gameinfo.gi can't be updated. {reason}");
            CommandError::new(err.code(), message)
        })?;
        Ok(())
    })
    .await
}

/// Release the launch wait after the player cancelled the launch in Steam.
#[tauri::command]
pub async fn cancel_deadlock_launch(
    gate: tauri::State<'_, WriteGate>,
) -> Result<bool, CommandError> {
    cancel_launch(&gate, ExclusiveOperation::LaunchingDeadlock).await
}
