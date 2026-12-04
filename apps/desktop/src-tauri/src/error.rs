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
        // The log keeps the original wording, including the path involved.
        crate::activity::record("error", &format!("{}: {}", error.code, error.message));
        // The operating system's out-of-space error reads the same everywhere.
        if execs_core::disk_space::is_disk_full_error(&error.message) {
            error.code = "DiskFull".into();
            error.message = execs_core::disk_space::disk_full_message(&error.message);
        }
        error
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
