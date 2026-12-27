//! Stopping a mod or HUD download the player no longer wants.

use crate::downloads::{gamebanana_key, Downloads};
use crate::error::CommandError;
use crate::gamebanana::{self, GameBananaSection};

/// Stop the GameBanana mod or HUD download of this exact file. The command
/// that downloads it then fails with `DownloadCancelled`; nothing is written.
#[tauri::command]
pub async fn cancel_gamebanana_download(
    downloads: tauri::State<'_, Downloads>,
    id: u64,
    file_id: u64,
    section: Option<String>,
) -> Result<(), CommandError> {
    let section = GameBananaSection::parse(section.as_deref())?;
    downloads.gamebanana.cancel(&gamebanana_key(
        gamebanana::section_key(section),
        id,
        file_id,
    ))
}

/// Stop the download of a HUD being installed or updated from the catalog.
#[tauri::command]
pub async fn cancel_hud_download(
    downloads: tauri::State<'_, Downloads>,
    id: String,
) -> Result<(), CommandError> {
    downloads.catalog_hud.cancel(&id)
}
