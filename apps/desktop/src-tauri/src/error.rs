//! The one error shape every command returns.
//!
//! Before this, every command did `.map_err(|err| err.message())`, so the
//! frontend received prose and nothing else — `WriteLockError::code()` and
//! `ProfileError::code()` were dead. The UI then had no programmatic way to
//! tell "TF2 is running" from "disk full" and duplicated the copy in five
//! places.
//!
//! The payload serializes as `{ "code": "...", "message": "..." }`. The
//! existing TS `invokeErrorMessage` already reads a `message` field off an
//! object, so the UI keeps working unchanged while `code` becomes available.

use std::cell::Cell;

use execs_core::{DeadlockRootError, ProfileError, Tf2RootError, WriteLockError};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandError {
    pub code: String,
    pub message: String,
}

impl CommandError {
    /// Every command failure passes through here, so each one is recorded
    /// for Copy diagnostics (code and message only).
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        let mut error = Self {
            code: code.into(),
            message: message.into(),
        };
        if !(error.is_interrupted_update() && HOLDING.get()) {
            error.record();
        }
        // The operating system's out-of-space error reads the same everywhere.
        if execs_core::disk_space::is_disk_full_error(&error.message) {
            error.code = "DiskFull".into();
            error.message = execs_core::disk_space::disk_full_message(&error.message);
        }
        error
    }

    /// The log keeps the original wording, including the path involved.
    fn record(&self) {
        let (kind, line) = activity_line(self);
        crate::activity::record(kind, &line);
    }

    fn is_interrupted_update(&self) -> bool {
        self.code == ProfileError::InterruptedUpdate.code()
    }

    /// For failures with no richer classification available (a fetch error, a
    /// `spawn_blocking` join failure, a hand-written sentence).
    pub fn unknown(message: impl Into<String>) -> Self {
        Self::new("Unknown", message)
    }

    /// Preserve the write-lock code across the preloader's legacy string API.
    pub fn preloader(message: String) -> Self {
        if execs_core::preloader::is_game_running_error(&message) {
            WriteLockError::GameRunning.into()
        } else {
            Self::unknown(message)
        }
    }
}

thread_local! {
    static HOLDING: Cell<bool> = const { Cell::new(false) };
}

/// A read refused because of a save's journal. It isn't in the log yet, for
/// the save may still be running.
pub struct Refused(CommandError);

impl Refused {
    /// Runs `read` on this thread and catches that refusal.
    pub fn catch<T>(
        read: impl FnOnce() -> Result<T, CommandError>,
    ) -> Result<Result<T, Refused>, CommandError> {
        struct Release;
        impl Drop for Release {
            fn drop(&mut self) {
                HOLDING.set(false);
            }
        }
        HOLDING.set(true);
        let _release = Release;
        match read() {
            Ok(value) => Ok(Ok(value)),
            Err(error) if error.is_interrupted_update() => Ok(Err(Refused(error))),
            Err(error) => Err(error),
        }
    }

    /// No save to wait for: the error it always was.
    pub fn into_error(self) -> CommandError {
        self.0.record();
        self.0
    }
}

/// A download the player cancelled ended the way they asked, so it is no error.
fn activity_line(error: &CommandError) -> (&'static str, String) {
    if error.code == crate::downloads::CANCELLED_CODE {
        ("cancelled", error.message.clone())
    } else {
        ("error", format!("{}: {}", error.code, error.message))
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<ProfileError> for CommandError {
    fn from(err: ProfileError) -> Self {
        Self::new(err.code(), err.message())
    }
}

impl From<WriteLockError> for CommandError {
    fn from(err: WriteLockError) -> Self {
        Self::new(err.code(), err.message())
    }
}

impl From<Tf2RootError> for CommandError {
    fn from(err: Tf2RootError) -> Self {
        Self::new(err.code(), err.message())
    }
}

impl From<DeadlockRootError> for CommandError {
    fn from(err: DeadlockRootError) -> Self {
        Self::new(err.code(), err.message())
    }
}

/// Everything that still speaks in bare strings — the fetch modules, the
/// handful of hand-written command sentences — lands here.
impl From<String> for CommandError {
    fn from(message: String) -> Self {
        Self::unknown(message)
    }
}

impl From<&str> for CommandError {
    fn from(message: &str) -> Self {
        Self::unknown(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancelled_download_is_not_logged_as_an_error() {
        let error = |code: &str| CommandError {
            code: code.into(),
            message: crate::net::CANCELLED.into(),
        };
        assert_eq!(
            activity_line(&error("DownloadCancelled")),
            ("cancelled", crate::net::CANCELLED.to_string())
        );
        assert_eq!(activity_line(&error("DownloadFailed")).0, "error");
    }

    #[test]
    fn a_refused_read_is_logged_once_and_only_as_an_error() {
        let refuse = || Err::<(), CommandError>(ProfileError::InterruptedUpdate.into());
        crate::activity::take_recorded();
        let Ok(Err(refused)) = Refused::catch(refuse) else {
            panic!("the refusal was not caught");
        };
        assert!(crate::activity::take_recorded().is_empty());
        let error = refused.into_error();
        assert_eq!(
            error.message,
            "Could not update the profile library: An interrupted profile update must be recovered before this profile is read."
        );
        assert_eq!(crate::activity::take_recorded().len(), 1);
        // Everything else is logged as it happens, also inside such a read.
        let other = Refused::catch(|| Err::<(), _>(CommandError::unknown("no")));
        assert_eq!(other.err().unwrap().message, "no");
        assert!(refuse().is_err());
        assert_eq!(crate::activity::take_recorded().len(), 2);
    }

    #[test]
    fn write_lock_error_carries_the_game_running_code() {
        let err: CommandError = WriteLockError::GameRunning.into();
        assert_eq!(err.code, "GameRunning");
        assert_eq!(err.message, WriteLockError::GameRunning.message());
    }

    #[test]
    fn profile_errors_keep_their_own_codes_and_prose() {
        let err: CommandError = ProfileError::NoConfirmedRoot.into();
        assert_eq!(err.code, "NoConfirmedRoot");
        assert_eq!(err.message, ProfileError::NoConfirmedRoot.message());

        let io: CommandError = ProfileError::Io("disk full".into()).into();
        assert_eq!(io.code, "Io");

        // The game-running variant must agree with the write lock's own code,
        // so the UI can branch on one string no matter which layer refused.
        let running: CommandError = ProfileError::GameRunning.into();
        assert_eq!(running.code, WriteLockError::GameRunning.code());
    }

    #[test]
    fn a_full_disk_reads_the_same_on_every_platform() {
        for raw in [
            "Could not write tf/custom/pack.vpk: There is not enough space on the disk. (os error 112)",
            "No space left on device (os error 28)",
        ] {
            let err: CommandError = ProfileError::Io(raw.into()).into();
            assert_eq!(err.code, "DiskFull");
            assert_eq!(err.message, execs_core::disk_space::DISK_FULL_MESSAGE);
        }
    }

    #[test]
    fn a_full_disk_after_a_switch_removed_files_still_says_to_re_apply() {
        let raw = format!(
            "Could not write tf/cfg/config.cfg: There is not enough space on the disk. (os error 112) {}",
            execs_core::switch::MID_SWITCH_GUIDANCE
        );
        let err: CommandError = ProfileError::Io(raw).into();
        assert_eq!(err.code, "DiskFull");
        assert_eq!(
            err.message,
            format!(
                "{} {}",
                execs_core::disk_space::DISK_FULL_MESSAGE,
                execs_core::switch::MID_SWITCH_GUIDANCE
            )
        );
    }

    #[test]
    fn bare_strings_become_unknown() {
        let err: CommandError = "Save or switch to a profile first.".into();
        assert_eq!(err.code, "Unknown");
        assert_eq!(err.message, "Save or switch to a profile first.");

        let owned: CommandError = String::from("boom").into();
        assert_eq!(owned.code, "Unknown");
    }

    #[test]
    fn preloader_running_error_keeps_its_type() {
        let message = WriteLockError::GameRunning.message().to_string();
        let err = CommandError::preloader(message);
        assert_eq!(err.code, "GameRunning");
    }

    #[test]
    fn serializes_with_code_and_message() {
        let json = serde_json::to_value(CommandError::new("GameRunning", "nope")).unwrap();
        assert_eq!(json["code"], "GameRunning");
        assert_eq!(json["message"], "nope");
    }
}
