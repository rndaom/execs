//! What Deadlock's 3D scene can show and the packs it is drawn from.

use execs_core::deadlock::scene::state::{Look, Source, State};
use execs_core::deadlock::scene::{hero as model, place as map, places};
use execs_core::scene::cache::Cache;
use execs_core::scene::files::GameFiles;
use execs_core::scene::looks;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

use super::deadlock::confirmed_deadlock_root;
use super::shared::blocking;
use crate::error::CommandError;
use crate::WriteGate;

fn with_source<T>(work: impl FnOnce(&Source<'_>) -> Result<T, String>) -> Result<T, CommandError> {
    let data_dir = execs_core::try_execs_data_dir().map_err(CommandError::unknown)?;
    work(&Source {
        root: &confirmed_deadlock_root()?,
        data_dir: &data_dir,
    })
    .map_err(|message| match message.as_str() {
        // Asked for just before the mod was removed, so there is nothing to record.
        looks::NOT_INSTALLED => CommandError {
            code: "Unknown".into(),
            message,
        },
        _ => CommandError::unknown(message),
    })
}

#[tauri::command]
pub async fn deadlock_scene_state() -> Result<State, CommandError> {
    blocking(|| match execs_core::remembered_deadlock_root() {
        Some(_) => with_source(|source| source.state()),
        // Without the game there is nothing to draw, which is no error.
        None => Ok(State::default()),
    })
    .await
}

fn draw(
    app: &AppHandle,
    source: &Source<'_>,
    look: &Look,
    name: &str,
    map: Option<&str>,
    build: impl Fn(&GameFiles) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let cache = Cache::new(source.data_dir.join("deadlock/caches/scene"));
    let saving = || app.state::<WriteGate>().is_writing();
    source.draw(&cache, look, name, map, saving, build)
}

#[tauri::command]
pub async fn deadlock_scene_hero(
    app: AppHandle,
    hero: String,
    look: Look,
) -> Result<Response, CommandError> {
    let bytes = blocking(move || {
        with_source(|source| {
            let shown = source.hero(&hero)?;
            let name = format!("hero {} {} {}", shown.id, shown.model, shown.skin);
            draw(&app, source, &look, &name, None, |files| {
                model::build(files, &shown)
            })
        })
    })
    .await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn deadlock_scene_place(
    app: AppHandle,
    id: String,
    look: Look,
) -> Result<Response, CommandError> {
    let bytes = blocking(move || {
        with_source(|source| {
            let place = places::PLACES.iter().find(|place| place.id == id);
            let place = place.ok_or("There is no such place.")?;
            let name = format!("place {id}");
            draw(&app, source, &look, &name, Some(place.map), |files| {
                map::build(files, &id)
            })
        })
    })
    .await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn deadlock_scene_portrait(hero: String) -> Result<Response, CommandError> {
    let bytes = blocking(move || with_source(|source| source.portrait(&hero))).await?;
    Ok(Response::new(bytes))
}
