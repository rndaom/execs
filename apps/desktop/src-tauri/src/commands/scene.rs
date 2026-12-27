//! What the 3D scene can show and the packs it is drawn from.

use std::path::Path;

use execs_core::hud_previews::HudPreviews;
use execs_core::scene::cache::Cache;
use execs_core::scene::draw::{Memory, Source};
use execs_core::scene::files::{normalize, GameFiles};
use execs_core::scene::hud;
use execs_core::scene::loadout::{self, Index};
use execs_core::scene::looks::{self, Look, Setup, State};
use execs_core::scene::weapon::Weapon;
use execs_core::scene::{cast, place, places};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

use super::shared::{blocking, confirmed_root};
use crate::error::CommandError;
use crate::WriteGate;

static MEMORY: Memory = Memory::new();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneState {
    #[serde(flatten)]
    state: State,
    places: Vec<PlaceState>,
}

#[derive(Serialize)]
struct PlaceState {
    id: &'static str,
    name: &'static str,
    kind: &'static str,
}

fn with_source<T>(work: impl FnOnce(&Source<'_>) -> Result<T, String>) -> Result<T, CommandError> {
    work(&Source {
        tf2_root: &confirmed_root()?,
        profiles_dir: &execs_core::profiles_dir(),
        memory: &MEMORY,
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

fn is_saving(app: &AppHandle) -> bool {
    app.state::<WriteGate>().is_writing()
}

/// Models and textures load on Valve's servers once Casual setup is complete:
/// the profile preloads, Steam starts the preload and gameinfo.txt allows it.
fn casual_ready(setup: &Setup<'_>) -> bool {
    let preloads = setup.manifest.is_some_and(execs_core::profile_has_preload);
    let started = || {
        let options = execs_core::launch::read_launch_options();
        options.contains("+exec execs_preload") || options.contains("+exec overrides/execs_preload")
    };
    let allowed = || {
        execs_core::preloader::gameinfo_bypass_state(setup.tf2_root)
            .is_ok_and(|bypass| bypass.enabled)
    };
    preloads && started() && allowed()
}

#[tauri::command]
pub async fn scene_state(app: AppHandle) -> Result<SceneState, CommandError> {
    blocking(move || {
        let places = places::PLACES.iter().map(|place| PlaceState {
            id: place.id,
            name: place.name,
            kind: place.kind.name(),
        });
        // Without a readable game there is nothing to draw, which is no error.
        let read = |setup: &Setup<'_>| looks::state(setup, casual_ready(setup)).unwrap_or_default();
        let state = match execs_core::remembered_tf2_root() {
            Some(_) => with_source(|source| source.read(|| is_saving(&app), read))?,
            None => State::default(),
        };
        Ok(SceneState {
            state,
            places: places.collect(),
        })
    })
    .await
}

async fn draw(
    app: AppHandle,
    look: Look,
    name: String,
    build: impl Fn(&GameFiles, &Path) -> Result<Vec<u8>, String> + Send + 'static,
) -> Result<Response, CommandError> {
    let data_dir = execs_core::try_execs_data_dir().map_err(CommandError::unknown)?;
    let cache = Cache::new(data_dir.join("scene-cache"));
    let bytes = blocking(move || {
        with_source(|source| source.draw(&cache, &look, &name, || is_saving(&app), build))
    })
    .await?;
    Ok(Response::new(bytes))
}

fn weapon<'a>(index: &'a Index, class: &str, item: u32) -> Result<&'a Weapon, String> {
    let own = index.weapons.get(class).into_iter().flatten();
    let mut own = own.filter(|weapon| weapon.item == item);
    own.next()
        .ok_or_else(|| "This class does not have that weapon.".to_string())
}

/// Without an item the class holds what it does in the game's class menu.
#[tauri::command]
pub async fn scene_character(
    app: AppHandle,
    class: String,
    item: Option<u32>,
    look: Look,
) -> Result<Response, CommandError> {
    let name = format!("character {class} {item:?}");
    draw(app, look, name, move |files, root| {
        let index = loadout::index(root)?;
        let held = item.map(|item| weapon(&index, &class, item)).transpose()?;
        cast::character(files, &class, held, None)
    })
    .await
}

#[tauri::command]
pub async fn scene_hands(
    app: AppHandle,
    class: String,
    item: Option<u32>,
    look: Look,
) -> Result<Response, CommandError> {
    let name = format!("hands {class} {item:?}");
    draw(app, look, name, move |files, root| {
        let index = loadout::index(root)?;
        let item = item.or_else(|| loadout::usual_item(&class));
        let item = item.ok_or("This is not a class.")?;
        cast::hands(files, &class, weapon(&index, &class, item)?)
    })
    .await
}

#[tauri::command]
pub async fn scene_prop(
    app: AppHandle,
    model: String,
    look: Look,
) -> Result<Response, CommandError> {
    let model = normalize(&model)
        .filter(|path| path.starts_with("models/") && path.ends_with(".mdl"))
        .ok_or_else(|| CommandError::unknown("This is not a model."))?;
    let name = format!("prop {model}");
    draw(app, look, name, move |files, _| {
        cast::prop(files, &model, 0, None)
    })
    .await
}

#[tauri::command]
pub async fn scene_place(app: AppHandle, id: String) -> Result<Response, CommandError> {
    let name = format!("place {id}");
    draw(app, Look::Profile, name, move |files, _| {
        place::build(files, &id)
    })
    .await
}

#[tauri::command]
pub async fn scene_hud(app: AppHandle, look: Look) -> Result<Response, CommandError> {
    // Each HUD that is only looked at has a picture of its own, so going
    // through many of them does not push out those of the profile's.
    let name = match &look {
        Look::Hud { id } => {
            let data_dir = execs_core::try_execs_data_dir().map_err(CommandError::unknown)?;
            let version = HudPreviews::new(&data_dir).name(id);
            format!("hud {}", version.as_deref().unwrap_or(id))
        }
        Look::HudCopy { id } => format!("hud copy {id}"),
        _ => "hud".to_string(),
    };
    draw(app, look, name, |files, _| hud::build(files)).await
}

/// The font of a label in the profile's HUD, to draw its characters with.
#[tauri::command]
pub async fn scene_hud_font(
    app: AppHandle,
    file: String,
    label: String,
) -> Result<Response, CommandError> {
    let name = format!("hud font {file:?} {label:?}");
    draw(app, Look::Profile, name, move |files, _| {
        hud::label_font(files, &file, &label)
    })
    .await
}
