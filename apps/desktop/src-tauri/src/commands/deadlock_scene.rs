//! What Deadlock's 3D scene can show and the packs it is drawn from.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use execs_core::deadlock::scene::place::Pace;
use execs_core::deadlock::scene::places::Place;
use execs_core::deadlock::scene::state::{Look, Source, State};
use execs_core::deadlock::scene::{hero as model, place as map, places};
use execs_core::process_lock::{is_deadlock_running, is_tf2_running};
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
        // Asked for just before the mod was removed, or stopped on purpose, so
        // there is nothing to record.
        looks::NOT_INSTALLED | map::STOPPED => CommandError {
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
        let place = places::PLACES.iter().find(|place| place.id == id);
        let place = place.ok_or_else(|| CommandError::unknown("There is no such place."))?;
        ASKED.fetch_add(1, Ordering::Relaxed);
        let bytes = draw_place(&app, &look, place, &|| Pace::Full);
        ASKED.fetch_sub(1, Ordering::Relaxed);
        if bytes.is_ok() {
            prepare_places(app, look);
        }
        bytes
    })
    .await?;
    Ok(Response::new(bytes))
}

/// How many places somebody is waiting for.
static ASKED: AtomicUsize = AtomicUsize::new(0);
/// Leaves the first picture the whole computer.
const FIRST_PICTURE: Duration = Duration::from_secs(3);
const NEXT_LOOK: Duration = Duration::from_secs(5);

fn draw_place(
    app: &AppHandle,
    look: &Look,
    place: &Place,
    pace: &dyn Fn() -> Pace,
) -> Result<Vec<u8>, CommandError> {
    with_source(|source| {
        let name = format!("place {}", place.id);
        draw(app, source, look, &name, Some(place.map), |files| {
            map::build(files, place.id, pace)
        })
    })
}

/// Makes the packs that are still missing, so that the other places are there
/// at once when somebody goes to them. One that fails is tried again when it is
/// asked for.
fn prepare_places(app: AppHandle, look: Look) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let work = move || {
        std::thread::sleep(FIRST_PICTURE);
        let held_up =
            || app.state::<WriteGate>().is_writing() || is_deadlock_running() || is_tf2_running();
        for place in places::PLACES {
            loop {
                while held_up() {
                    std::thread::sleep(NEXT_LOOK);
                }
                let stopped = AtomicBool::new(false);
                let drawn = draw_place(&app, &look, place, &|| {
                    if ASKED.load(Ordering::Relaxed) > 0 {
                        return Pace::Full;
                    }
                    if held_up() {
                        stopped.store(true, Ordering::Relaxed);
                        return Pace::Stop;
                    }
                    Pace::Quiet
                });
                if drawn.is_ok() || !stopped.into_inner() {
                    break;
                }
            }
        }
    };
    let _ = std::thread::Builder::new().spawn(work);
}

#[tauri::command]
pub async fn deadlock_scene_portrait(hero: String) -> Result<Response, CommandError> {
    let bytes = blocking(move || with_source(|source| source.portrait(&hero))).await?;
    Ok(Response::new(bytes))
}
