//! Read-only Source 1 3D model viewer and custom pack asset inspector commands.

use execs_core::mod_inspect::{ModInspectInventory, ModInspectSound, ModInspectTexture};
use execs_core::model_mesh::DecodedSourceModel;

use super::shared::{with_profile, with_root};
use crate::error::CommandError;

#[tauri::command]
pub async fn load_stock_tf2_model(model_path: String) -> Result<DecodedSourceModel, CommandError> {
    with_root(move |root| {
        execs_core::mod_inspect::load_stock_tf2_model(&root, &model_path)
            .map_err(|err| CommandError::unknown(err.to_string()))
    })
    .await
}

#[tauri::command]
pub async fn inspect_profile_mod(mod_id: String) -> Result<ModInspectInventory, CommandError> {
    with_profile(move |root, profile_id| {
        execs_core::mod_inspect::inspect_profile_mod(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
            &mod_id,
        )
        .map_err(|err| CommandError::unknown(err.to_string()))
    })
    .await
}

#[tauri::command]
pub async fn load_profile_mod_model(
    mod_id: String,
    model_path: String,
    use_stock: Option<bool>,
) -> Result<DecodedSourceModel, CommandError> {
    let stock = use_stock.unwrap_or(false);
    with_profile(move |root, profile_id| {
        execs_core::mod_inspect::load_profile_mod_model(
            &execs_core::profiles_dir(),
            &root,
            &profile_id,
            &mod_id,
            &model_path,
            stock,
        )
        .map_err(|err| CommandError::unknown(err.to_string()))
    })
    .await
}

#[tauri::command]
pub async fn load_profile_mod_texture(
    mod_id: String,
    texture_path: String,
) -> Result<ModInspectTexture, CommandError> {
    with_profile(move |_root, profile_id| {
        execs_core::mod_inspect::load_profile_mod_texture(
            &execs_core::profiles_dir(),
            &profile_id,
            &mod_id,
            &texture_path,
        )
        .map_err(|err| CommandError::unknown(err.to_string()))
    })
    .await
}

#[tauri::command]
pub async fn load_profile_mod_sound(
    mod_id: String,
    sound_path: String,
) -> Result<ModInspectSound, CommandError> {
    with_profile(move |_root, profile_id| {
        execs_core::mod_inspect::load_profile_mod_sound(
            &execs_core::profiles_dir(),
            &profile_id,
            &mod_id,
            &sound_path,
        )
        .map_err(|err| CommandError::unknown(err.to_string()))
    })
    .await
}
