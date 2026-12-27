//! Refuse live-surface / profile-library writes while the active game is running.

#[cfg(debug_assertions)]
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use sysinfo::System;

use crate::game::GameId;
use crate::process_names::UNREADABLE;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessOs {
    Windows,
    Linux,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteLock {
    pub running: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteLockError {
    GameRunning,
    DeadlockRunning,
}

impl WriteLockError {
    pub fn code(&self) -> &'static str {
        "GameRunning"
    }

    pub fn message(&self) -> &'static str {
        match self {
            Self::GameRunning => "TF2 is running — execs is read-only until the game quits.",
            Self::DeadlockRunning => {
                "Deadlock is running — execs is read-only until the game quits."
            }
        }
    }
}

pub fn current_process_os() -> ProcessOs {
    if cfg!(windows) {
        ProcessOs::Windows
    } else {
        ProcessOs::Linux
    }
}

pub fn process_name_is_tf2_for(os: ProcessOs, name: &str) -> bool {
    if name == UNREADABLE {
        return true;
    }
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    match os {
        ProcessOs::Windows => matches!(lower.as_str(), "tf_win64.exe" | "tf_win64" | "tf.exe"),
        // Native, plus the Windows binary under Proton: the lock exists to
        // stop writes into a running game, whichever runtime launched it.
        ProcessOs::Linux => matches!(lower.as_str(), "tf_linux64" | "tf_win64.exe" | "tf.exe"),
    }
}

pub fn process_name_is_tf2(name: &str) -> bool {
    process_name_is_tf2_for(current_process_os(), name)
}

pub fn process_name_is_deadlock_for(os: ProcessOs, name: &str) -> bool {
    if name == UNREADABLE {
        return true;
    }
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    match os {
        ProcessOs::Windows => {
            matches!(
                lower.as_str(),
                "deadlock.exe" | "deadlock" | "project8.exe" | "project8"
            )
        }
        // Proton runs `deadlock.exe` (or legacy `project8.exe`); also match `deadlock` for any native build.
        ProcessOs::Linux => {
            matches!(lower.as_str(), "deadlock.exe" | "project8.exe" | "deadlock")
        }
    }
}

pub fn process_name_is_deadlock(name: &str) -> bool {
    process_name_is_deadlock_for(current_process_os(), name)
}

pub fn process_name_is_game_for(game: GameId, os: ProcessOs, name: &str) -> bool {
    match game {
        GameId::Tf2 => process_name_is_tf2_for(os, name),
        GameId::Deadlock => process_name_is_deadlock_for(os, name),
    }
}

/// Steam main client only. `steamwebhelper` is not enough to block `localconfig.vdf`.
pub fn process_name_is_steam_for(os: ProcessOs, name: &str) -> bool {
    if name == UNREADABLE {
        return true;
    }
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    match os {
        ProcessOs::Windows => lower == "steam.exe" || lower == "steam",
        ProcessOs::Linux => lower == "steam",
    }
}

pub fn process_name_is_steam(name: &str) -> bool {
    process_name_is_steam_for(current_process_os(), name)
}

pub fn steam_running_among_for<I, S>(os: ProcessOs, names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    names
        .into_iter()
        .any(|name| process_name_is_steam_for(os, name.as_ref()))
}

pub fn steam_running_among<I, S>(names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    steam_running_among_for(current_process_os(), names)
}

pub fn tf2_running_among_for<I, S>(os: ProcessOs, names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    names
        .into_iter()
        .any(|name| process_name_is_tf2_for(os, name.as_ref()))
}

pub fn tf2_running_among<I, S>(names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    tf2_running_among_for(current_process_os(), names)
}

pub fn deadlock_running_among_for<I, S>(os: ProcessOs, names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    names
        .into_iter()
        .any(|name| process_name_is_deadlock_for(os, name.as_ref()))
}

pub fn deadlock_running_among<I, S>(names: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    deadlock_running_among_for(current_process_os(), names)
}

#[cfg(debug_assertions)]
static TESTING: AtomicBool = AtomicBool::new(cfg!(test));

/// A test hands in the programs it needs, so a game that is open on the
/// computer doesn't matter to it. The tests of this crate start that way, the
/// ones outside it call this first. A release build doesn't have it.
#[cfg(debug_assertions)]
#[doc(hidden)]
pub fn ignore_programs_in_tests() {
    TESTING.store(true, Ordering::Relaxed);
}

pub fn live_process_names() -> Vec<String> {
    #[cfg(debug_assertions)]
    if TESTING.load(Ordering::Relaxed) {
        return Vec::new();
    }
    crate::process_names::names()
}

pub fn is_tf2_running() -> bool {
    tf2_running_among(live_process_names())
}

pub fn is_deadlock_running() -> bool {
    deadlock_running_among(live_process_names())
}

pub fn is_game_running(game: GameId) -> bool {
    match game {
        GameId::Tf2 => is_tf2_running(),
        GameId::Deadlock => is_deadlock_running(),
    }
}

/// Whether the game was really seen, for waiting until it starts. A list that
/// can't be read refuses writes but shows no game.
pub fn game_seen_among(game: GameId, names: &[String]) -> bool {
    !names.iter().any(|name| name == UNREADABLE)
        && match game {
            GameId::Tf2 => tf2_running_among(names),
            GameId::Deadlock => deadlock_running_among(names),
        }
}

pub fn is_game_seen(game: GameId) -> bool {
    game_seen_among(game, &live_process_names())
}

/// "Windows 11 (10.0.26200) x86_64" style line for bug reports.
pub fn os_description() -> String {
    let name = System::long_os_version().unwrap_or_else(|_| std::env::consts::OS.to_string());
    let kernel = System::kernel_version().unwrap_or_default();
    if kernel.is_empty() {
        format!("{name} {}", std::env::consts::ARCH)
    } else {
        format!("{name} ({kernel}) {}", std::env::consts::ARCH)
    }
}

pub fn write_lock_status() -> WriteLock {
    WriteLock {
        running: is_tf2_running(),
    }
}

pub fn write_lock_status_for(game: GameId) -> WriteLock {
    WriteLock {
        running: is_game_running(game),
    }
}

/// Wraps every live-surface / profile-library write. Confirming the TF2 root
/// is an app-data settings write and must not call this.
pub fn refuse_if_running() -> Result<(), WriteLockError> {
    refuse_if_running_among(live_process_names())
}

pub fn refuse_if_deadlock_running() -> Result<(), WriteLockError> {
    refuse_if_game_running_among(GameId::Deadlock, live_process_names())
}

pub fn refuse_if_game_running(game: GameId) -> Result<(), WriteLockError> {
    refuse_if_game_running_among(game, live_process_names())
}

pub fn refuse_if_running_among<I, S>(names: I) -> Result<(), WriteLockError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    refuse_if_running_among_for(current_process_os(), names)
}

pub fn refuse_if_running_among_for<I, S>(os: ProcessOs, names: I) -> Result<(), WriteLockError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    refuse_if_game_running_among_for(GameId::Tf2, os, names)
}

pub fn refuse_if_game_running_among<I, S>(game: GameId, names: I) -> Result<(), WriteLockError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    refuse_if_game_running_among_for(game, current_process_os(), names)
}

pub fn refuse_if_game_running_among_for<I, S>(
    game: GameId,
    os: ProcessOs,
    names: I,
) -> Result<(), WriteLockError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    match game {
        GameId::Tf2 => {
            if tf2_running_among_for(os, names) {
                Err(WriteLockError::GameRunning)
            } else {
                Ok(())
            }
        }
        GameId::Deadlock => {
            if deadlock_running_among_for(os, names) {
                Err(WriteLockError::DeadlockRunning)
            } else {
                Ok(())
            }
        }
    }
}

/// The game's own program on this system.
#[cfg(test)]
pub(crate) fn tf2_process() -> String {
    if cfg!(windows) {
        "tf_win64.exe".into()
    } else {
        "tf_linux64".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_ticket_process_names_only() {
        assert!(process_name_is_tf2_for(ProcessOs::Windows, "tf_win64.exe"));
        assert!(process_name_is_tf2_for(
            ProcessOs::Windows,
            r"C:\games\tf_win64.EXE"
        ));
        assert!(!process_name_is_tf2_for(ProcessOs::Windows, "hl2.exe"));
        assert!(!process_name_is_tf2_for(ProcessOs::Windows, "steam.exe"));
        assert!(!process_name_is_tf2_for(ProcessOs::Windows, "srcds.exe"));

        assert!(process_name_is_tf2_for(ProcessOs::Linux, "tf_linux64"));
        assert!(process_name_is_tf2_for(
            ProcessOs::Linux,
            "/opt/tf/tf_linux64"
        ));
        assert!(process_name_is_tf2_for(ProcessOs::Linux, "tf_win64.exe"));
        assert!(!process_name_is_tf2_for(ProcessOs::Linux, "hl2_linux"));
        assert!(!process_name_is_tf2_for(ProcessOs::Linux, "steam"));
    }

    #[test]
    fn legacy_tf_executable_is_locked_on_windows_and_proton() {
        for os in [ProcessOs::Windows, ProcessOs::Linux] {
            for name in ["tf.exe", "TF.EXE", r"C:\games\TF.exe", "/games/tf.exe"] {
                assert!(process_name_is_tf2_for(os, name));
                assert_eq!(
                    refuse_if_running_among_for(os, [name]),
                    Err(WriteLockError::GameRunning)
                );
            }
            for name in ["tf.exe.bak", "mytf.exe", "tf", "srcds.exe", "hl2.exe"] {
                assert!(!process_name_is_tf2_for(os, name));
            }
        }
    }

    #[test]
    fn steam_is_the_main_client_only() {
        assert!(process_name_is_steam_for(ProcessOs::Windows, "steam.exe"));
        assert!(process_name_is_steam_for(
            ProcessOs::Windows,
            r"C:\Program Files\Steam\steam.EXE"
        ));
        assert!(process_name_is_steam_for(ProcessOs::Linux, "steam"));
        assert!(process_name_is_steam_for(
            ProcessOs::Linux,
            "/usr/bin/steam"
        ));
        assert!(!process_name_is_steam_for(
            ProcessOs::Windows,
            "steamwebhelper.exe"
        ));
        assert!(!process_name_is_steam_for(
            ProcessOs::Linux,
            "steamwebhelper"
        ));
        assert!(!process_name_is_steam_for(ProcessOs::Linux, "tf_linux64"));
        assert!(steam_running_among_for(ProcessOs::Linux, ["bash", "steam"]));
        assert!(!steam_running_among_for(
            ProcessOs::Linux,
            ["steamwebhelper", "tf_linux64"]
        ));
    }

    #[test]
    fn refuse_is_typed_not_silent() {
        let err =
            refuse_if_running_among_for(ProcessOs::Linux, ["reaper", "tf_linux64"]).unwrap_err();
        assert_eq!(err, WriteLockError::GameRunning);
        assert_eq!(err.code(), "GameRunning");
        assert!(refuse_if_running_among_for(ProcessOs::Linux, ["bash", "steam"]).is_ok());
        assert!(refuse_if_running_among_for(ProcessOs::Windows, ["steam.exe"]).is_ok());
        assert!(refuse_if_running_among_for(ProcessOs::Windows, ["tf_win64.exe"]).is_err());
    }

    #[test]
    fn matches_deadlock_process_names_only() {
        for os in [ProcessOs::Windows, ProcessOs::Linux] {
            for name in [
                "deadlock.exe",
                "DEADLOCK.EXE",
                r"C:\Steam\Deadlock\game\bin\win64\deadlock.exe",
                "/mnt/fast/SteamLibrary/steamapps/common/Deadlock/game/bin/win64/deadlock.exe",
                "project8.exe",
                "deadlock",
            ] {
                assert!(process_name_is_deadlock_for(os, name), "{os:?}: {name}");
                assert!(process_name_is_game_for(GameId::Deadlock, os, name));
                let err =
                    refuse_if_game_running_among_for(GameId::Deadlock, os, [name]).unwrap_err();
                assert_eq!(err, WriteLockError::DeadlockRunning);
                assert_eq!(err.code(), "GameRunning");
            }
            for non_match in [
                "vconsole2.exe",
                "deadlock.exe.bak",
                "mydeadlock.exe",
                "steam",
                "tf_win64.exe",
            ] {
                assert!(
                    !process_name_is_deadlock_for(os, non_match),
                    "{os:?}: {non_match}"
                );
                assert!(
                    refuse_if_game_running_among_for(GameId::Deadlock, os, [non_match]).is_ok()
                );
            }
        }
    }
}
