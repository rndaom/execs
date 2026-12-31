mod activity;
mod bind_mouse;
mod comfig_fetch;
mod commands;
mod downloads;
mod error;
mod external_open;
mod gamebanana;
mod hitsound_fetch;
mod hud_fetch;
mod hud_stats;
mod mods_fetch;
mod net;
mod sound_mods;
mod startup_error;
mod steam_items_fetch;

/// Isolated release verification; absent from ordinary application builds.
#[cfg(feature = "release-probes")]
#[doc(hidden)]
pub fn verify_updater_download_recovery() {
    commands::lifecycle::download_tests::stalled_payload_releases_lease_and_signed_retry_reaches_handoff();
    commands::lifecycle::download_tests::stale_update_lease_cannot_clear_a_new_operation();
}

use std::io::Read as _;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use execs_core::GameId;
use tauri::{AppHandle, Emitter, Manager};

/// Serializes every command that writes the profile library or the live
/// surface. Without it the auto-absorb path (fired from an effect when TF2
/// quits) races the settings panes: both read `profiles/index.json`, both
/// mutate it, and the last writer silently drops the other's changes.
///
/// `tokio::sync::Mutex`, not `std`: the guard is held across `.await`.
///
/// Lifecycle operations that continue outside this process's immediate write
/// call (launching TF2, Steam verification, and installing an app update) use
/// the generation-tagged state beside the mutex. Every writer re-checks that
/// state after it acquires the mutex, so a writer queued before maintenance
/// began cannot slip through afterwards.
pub struct WriteGate {
    writes: tokio::sync::Mutex<()>,
    operation: Arc<AtomicU64>,
    /// Kept apart from `operation`: starting one game never holds back the other.
    deadlock_launch: Arc<AtomicU64>,
    lifecycle: Arc<std::sync::Mutex<()>>,
}

/// Serializes reads and garbage collection of the user-picked hitsound cache.
/// It is deliberately separate from `WriteGate`: downloading or decoding a
/// sound may be slow, but only cache GC must wait for that source to become a
/// durable manifest reference.
#[derive(Default)]
pub struct HitsoundCacheGate(tokio::sync::Mutex<()>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ExclusiveOperation {
    LaunchingTf2 = 1,
    SteamVerification = 2,
    InstallingUpdate = 3,
    LaunchingDeadlock = 4,
}

#[derive(Clone)]
pub struct OperationToken {
    state: Arc<AtomicU64>,
    lifecycle: Arc<std::sync::Mutex<()>>,
    value: u64,
}

impl OperationToken {
    pub fn id(&self) -> u64 {
        self.value
    }

    pub fn operation(&self) -> ExclusiveOperation {
        operation_from_value(self.value).expect("operation tokens always contain an operation")
    }

    pub fn is_current(&self) -> bool {
        self.state.load(Ordering::Acquire) == self.value
    }

    pub fn finish(&self) {
        let _lifecycle = self
            .lifecycle
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let idle = self.value & !0xff;
        let _ = self
            .state
            .compare_exchange(self.value, idle, Ordering::AcqRel, Ordering::Acquire);
    }
}

impl Default for WriteGate {
    fn default() -> Self {
        Self::new()
    }
}

impl WriteGate {
    pub fn new() -> Self {
        Self::from_operation_value(0)
    }

    fn from_operation_value(value: u64) -> Self {
        Self::restored(value, 0)
    }

    fn restored(operation: u64, deadlock_launch: u64) -> Self {
        Self {
            writes: tokio::sync::Mutex::new(()),
            operation: Arc::new(AtomicU64::new(operation)),
            deadlock_launch: Arc::new(AtomicU64::new(deadlock_launch)),
            lifecycle: Arc::new(std::sync::Mutex::new(())),
        }
    }

    fn state(&self, operation: ExclusiveOperation) -> &Arc<AtomicU64> {
        match operation {
            ExclusiveOperation::LaunchingDeadlock => &self.deadlock_launch,
            _ => &self.operation,
        }
    }

    /// Whether something holds the serializer right now, for reads that do
    /// not wait for it.
    pub fn is_writing(&self) -> bool {
        self.writes.try_lock().is_err()
    }

    /// Waits until the save that is running is done. False when an operation
    /// such as a launch holds saves back instead: that can take minutes.
    pub async fn save_finished(&self) -> bool {
        if self.active_operation().is_some() {
            return false;
        }
        drop(self.writes.lock().await);
        true
    }

    pub async fn lock_for_write(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.lock_for_interrupted_recovery().await?;
        // A failed switch leaves the live tree deliberately unowned until the
        // recorded target is re-applied. UI disabling is not an authority
        // boundary: every IPC writer must refuse that state too. The switch
        // command alone uses `lock_for_switch` directly so it can recover.
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_normal_write(&root)?;
                commands::shared::refuse_pending_switch(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        Ok(guard)
    }

    pub async fn lock_for_switch(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.lock_for_interrupted_recovery().await?;
        // A pending switch may contain a preloader projection journal. Roll
        // that projection back before retrying the switch under this gate.
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_profile_switch(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        Ok(guard)
    }

    /// Acquire the serializer for a Deadlock write or launch. Serializes
    /// against concurrent writes, a pending Deadlock launch and in-progress app
    /// updates without being blocked by or triggering TF2 lifecycle operations
    /// or TF2 recovery.
    pub async fn lock_for_deadlock_write(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.writes.lock().await;
        if let Some(operation @ ExclusiveOperation::InstallingUpdate) = self.active_operation() {
            return Err(operation.busy_error());
        }
        self.refuse_deadlock_launch()?;
        Ok(guard)
    }

    pub fn refuse_deadlock_launch(&self) -> Result<(), error::CommandError> {
        if self.operation_is(ExclusiveOperation::LaunchingDeadlock) {
            return Err(ExclusiveOperation::LaunchingDeadlock.busy_error());
        }
        Ok(())
    }

    /// Hold Deadlock writes back until the game process appears.
    pub async fn begin_deadlock_launch(&self) -> Result<OperationToken, error::CommandError> {
        let _guard = self.lock_for_deadlock_write().await?;
        self.begin_operation_unlocked(ExclusiveOperation::LaunchingDeadlock)
    }

    /// Acquire the serializer for a command whose sole purpose is recovering
    /// an interrupted durable transaction. No lifecycle operation may be in
    /// progress, but the recovery marker itself is intentionally allowed.
    pub async fn lock_for_interrupted_recovery(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.writes.lock().await;
        if let Some(operation) = self.active_operation() {
            return Err(operation.busy_error());
        }
        Ok(guard)
    }

    /// Preloader mutations are recovery-capable, but they may not bypass an
    /// interrupted profile switch or a simultaneous generic profile journal.
    pub async fn lock_for_preloader_recovery(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.lock_for_interrupted_recovery().await?;
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_preloader_recovery(&root)?;
                commands::shared::refuse_pending_switch(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        Ok(guard)
    }

    /// Library loading is the restart recovery entry point. It may observe a
    /// lone preloader marker so the UI can offer that dedicated repair, while
    /// still recovering a lone generic profile journal before exposing state.
    /// An already-active lifecycle operation owns the live surface, so reads
    /// remain available but must not attempt transaction recovery.
    pub async fn lock_for_library_read(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, error::CommandError> {
        let guard = self.writes.lock().await;
        if self.active_operation().is_some() {
            return Ok(guard);
        }
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_preloader_recovery(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        Ok(guard)
    }

    pub async fn begin_operation(
        &self,
        operation: ExclusiveOperation,
    ) -> Result<OperationToken, error::CommandError> {
        let _guard = self.writes.lock().await;
        if let Some(active) = self.active_operation() {
            return Err(active.busy_error());
        }
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_normal_write(&root)?;
                commands::shared::refuse_pending_switch(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        self.begin_operation_unlocked(operation)
    }

    /// Steam verification is the only external operation allowed to inspect a
    /// Prepared preloader journal. Its command validates and retains that
    /// journal before opening Steam, then reconciles it before unlocking.
    pub async fn begin_preloader_repair(&self) -> Result<OperationToken, error::CommandError> {
        let _guard = self.writes.lock().await;
        if let Some(active) = self.active_operation() {
            return Err(active.busy_error());
        }
        tauri::async_runtime::spawn_blocking(|| {
            if let Some(root) = execs_core::remembered_tf2_root() {
                commands::shared::prepare_preloader_recovery(&root)?;
                commands::shared::refuse_pending_switch(&root)?;
            }
            Ok::<(), error::CommandError>(())
        })
        .await
        .map_err(|err| error::CommandError::unknown(err.to_string()))??;
        self.begin_operation_unlocked(ExclusiveOperation::SteamVerification)
    }

    fn begin_operation_unlocked(
        &self,
        operation: ExclusiveOperation,
    ) -> Result<OperationToken, error::CommandError> {
        let _lifecycle = self
            .lifecycle
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = self.state(operation);
        let previous = state.load(Ordering::Acquire);
        if let Some(active) = operation_from_value(previous) {
            return Err(active.busy_error());
        }
        let generation = (previous & !0xff).wrapping_add(0x100);
        let value = generation | operation as u64;
        state.store(value, Ordering::Release);
        Ok(OperationToken {
            state: Arc::clone(state),
            lifecycle: Arc::clone(&self.lifecycle),
            value,
        })
    }

    pub fn operation_is(&self, operation: ExclusiveOperation) -> bool {
        self.state(operation).load(Ordering::Acquire) & 0xff == operation as u64
    }

    /// Whether the latest launch hold ended without the game appearing.
    fn launch_wait_expired(&self, launch: ExclusiveOperation) -> bool {
        last_expired_launch(launch).load(Ordering::Acquire)
            == self.state(launch).load(Ordering::Acquire) | launch as u64
    }

    pub fn current_token(&self, operation: ExclusiveOperation) -> Option<OperationToken> {
        let state = self.state(operation);
        let value = state.load(Ordering::Acquire);
        (operation_from_value(value) == Some(operation)).then(|| OperationToken {
            state: Arc::clone(state),
            lifecycle: Arc::clone(&self.lifecycle),
            value,
        })
    }

    fn active_operation(&self) -> Option<ExclusiveOperation> {
        operation_from_value(self.operation.load(Ordering::Acquire))
    }
}

fn operation_from_value(value: u64) -> Option<ExclusiveOperation> {
    match value & 0xff {
        value if value == ExclusiveOperation::LaunchingTf2 as u64 => {
            Some(ExclusiveOperation::LaunchingTf2)
        }
        value if value == ExclusiveOperation::SteamVerification as u64 => {
            Some(ExclusiveOperation::SteamVerification)
        }
        value if value == ExclusiveOperation::InstallingUpdate as u64 => {
            Some(ExclusiveOperation::InstallingUpdate)
        }
        value if value == ExclusiveOperation::LaunchingDeadlock as u64 => {
            Some(ExclusiveOperation::LaunchingDeadlock)
        }
        _ => None,
    }
}

const DURABLE_OPERATION_DIR: &str = "maintenance";
const DURABLE_OPERATION_MAX_BYTES: u64 = 64;

/// Maintenance markers contain one decimal u64 and a newline. Read only the
/// tiny format we accept: a corrupted app-data file must fail closed without
/// allocating its attacker-controlled length or bricking every retry with an
/// unbounded `read_to_string`.
fn read_durable_operation_marker(
    data_dir: &std::path::Path,
    path: &std::path::Path,
) -> std::io::Result<String> {
    execs_core::hash::validate_file_within(data_dir, path)?;
    let mut file = std::fs::File::open(path)?;
    let mut bytes = Vec::with_capacity(DURABLE_OPERATION_MAX_BYTES as usize);
    (&mut file)
        .take(DURABLE_OPERATION_MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > DURABLE_OPERATION_MAX_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "maintenance marker is too large",
        ));
    }
    String::from_utf8(bytes).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "maintenance marker is not UTF-8",
        )
    })
}

fn durable_operation_file_name(operation: ExclusiveOperation) -> Option<&'static str> {
    match operation {
        ExclusiveOperation::LaunchingTf2 => Some("launching-tf2"),
        ExclusiveOperation::SteamVerification => Some("steam-verification"),
        ExclusiveOperation::InstallingUpdate => None,
        ExclusiveOperation::LaunchingDeadlock => Some("launching-deadlock"),
    }
}

fn durable_operation_path(
    data_dir: &std::path::Path,
    operation: ExclusiveOperation,
) -> Option<std::path::PathBuf> {
    durable_operation_file_name(operation)
        .map(|name| data_dir.join(DURABLE_OPERATION_DIR).join(name))
}

/// Persist a lifecycle lease before handing control to an external process.
/// The exact generation is stored so a delayed completion cannot clear a
/// newer operation of the same kind (the classic ABA race).
#[cfg(test)]
pub(crate) fn persist_durable_operation(
    data_dir: &std::path::Path,
    token: &OperationToken,
) -> Result<(), error::CommandError> {
    let _lifecycle = token
        .lifecycle
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !token.is_current() {
        return Err(error::CommandError::new(
            "OperationExpired",
            "That operation is no longer active.",
        ));
    }
    persist_durable_operation_unlocked(data_dir, token)
}

fn persist_durable_operation_unlocked(
    data_dir: &std::path::Path,
    token: &OperationToken,
) -> Result<(), error::CommandError> {
    let Some(path) = durable_operation_path(data_dir, token.operation()) else {
        return Err(error::CommandError::new(
            "InvalidOperation",
            "That operation cannot be persisted.",
        ));
    };
    execs_core::hash::write_atomic_within(data_dir, &path, format!("{}\n", token.id()).as_bytes())
        .map_err(|err| {
            error::CommandError::new(
                "Io",
                format!("Could not save the maintenance state ({err})"),
            )
        })
}

/// Persist the exact lease and perform the external hand-off under the same
/// lifecycle lock. Completion/cancellation cannot clear the marker between
/// validation and `open_url`, then let Steam start after writes were unlocked.
pub(crate) fn handoff_durable_operation<T>(
    data_dir: &std::path::Path,
    token: &OperationToken,
    handoff: impl FnOnce() -> Result<T, error::CommandError>,
) -> Result<T, error::CommandError> {
    let _lifecycle = token
        .lifecycle
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !token.is_current() {
        return Err(error::CommandError::new(
            "OperationExpired",
            "That operation is no longer active.",
        ));
    }
    if let Err(error) = persist_durable_operation_unlocked(data_dir, token) {
        let idle = token.id() & !0xff;
        let _ = token
            .state
            .compare_exchange(token.id(), idle, Ordering::AcqRel, Ordering::Acquire);
        return Err(error);
    }
    handoff()
}

/// Clear the durable marker and the matching in-memory generation as one
/// lifecycle critical section. A stale caller cannot remove a newer marker.
pub(crate) fn finish_durable_operation(
    data_dir: &std::path::Path,
    token: &OperationToken,
) -> Result<bool, error::CommandError> {
    complete_durable_operation(data_dir, token, || Ok(true))
}

/// Evaluate the safety predicate and clear the exact durable lease under one
/// lifecycle critical section. External hand-offs use the same lock, so a
/// pre-handoff observation can never unlock a post-handoff operation.
pub(crate) fn complete_durable_operation(
    data_dir: &std::path::Path,
    token: &OperationToken,
    safe_to_finish: impl FnOnce() -> Result<bool, error::CommandError>,
) -> Result<bool, error::CommandError> {
    let Some(path) = durable_operation_path(data_dir, token.operation()) else {
        return Ok(false);
    };
    let _lifecycle = token
        .lifecycle
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !token.is_current() {
        return Ok(false);
    }
    if !safe_to_finish()? {
        return Ok(false);
    }
    let stored = read_durable_operation_marker(data_dir, &path).map_err(|err| {
        error::CommandError::new(
            "MaintenanceState",
            format!("Could not read the maintenance state ({err})"),
        )
    })?;
    if stored.trim() != token.id().to_string() {
        return Ok(false);
    }
    execs_core::hash::remove_file_force_within(data_dir, &path).map_err(|err| {
        error::CommandError::new(
            "MaintenanceState",
            format!("Could not clear the maintenance state ({err})"),
        )
    })?;
    let idle = token.id() & !0xff;
    Ok(token
        .state
        .compare_exchange(token.id(), idle, Ordering::AcqRel, Ordering::Acquire)
        .is_ok())
}

fn restored_operation(data_dir: &std::path::Path) -> Result<Option<u64>, String> {
    let mut restored = None;
    for operation in [
        ExclusiveOperation::LaunchingTf2,
        ExclusiveOperation::SteamVerification,
    ] {
        let Some(value) = restored_marker(data_dir, operation)? else {
            continue;
        };
        if restored.replace(value).is_some() {
            return Err("found more than one active maintenance operation".into());
        }
    }
    Ok(restored)
}

fn restored_marker(
    data_dir: &std::path::Path,
    operation: ExclusiveOperation,
) -> Result<Option<u64>, String> {
    let path = durable_operation_path(data_dir, operation).expect("durable operation");
    let text = match read_durable_operation_marker(data_dir, &path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "could not read the maintenance state at {} ({err})",
                path.display()
            ));
        }
    };
    let value = text
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("found invalid maintenance state at {}", path.display()))?;
    if value == 0 || operation_from_value(value) != Some(operation) {
        return Err(format!(
            "found mismatched maintenance state at {}",
            path.display()
        ));
    }
    Ok(Some(value))
}

static LAST_EXPIRED_TF2_LAUNCH: AtomicU64 = AtomicU64::new(0);
static LAST_EXPIRED_DEADLOCK_LAUNCH: AtomicU64 = AtomicU64::new(0);

fn last_expired_launch(operation: ExclusiveOperation) -> &'static AtomicU64 {
    match operation {
        ExclusiveOperation::LaunchingDeadlock => &LAST_EXPIRED_DEADLOCK_LAUNCH,
        _ => &LAST_EXPIRED_TF2_LAUNCH,
    }
}
const LAUNCH_WAIT_LIMIT: Duration = Duration::from_secs(10 * 60);

fn spawn_launch_monitor(token: OperationToken, data_dir: std::path::PathBuf) {
    // Marker mtime is the persisted handoff time, including after an app restart.
    // Legacy numeric markers already have this timestamp. An unreadable timestamp
    // receives one bounded recovery wait; the marker itself is never overwritten.
    let started = durable_operation_path(&data_dir, token.operation())
        .and_then(|path| std::fs::metadata(path).ok())
        .and_then(|meta| meta.modified().ok())
        .unwrap_or_else(std::time::SystemTime::now);
    let deadline =
        std::time::Instant::now() + remaining_launch_wait(started, std::time::SystemTime::now());
    let game = token.operation().game();
    std::thread::spawn(move || loop {
        let running = execs_core::process_lock::is_game_seen(game);
        if let Ok(true) = observe_pending_launch(&data_dir, &token, running) {
            return;
        }
        if std::time::Instant::now() >= deadline {
            let completed = release_pending_launch_wait(
                &data_dir,
                &token,
                execs_core::process_lock::live_process_names,
                || std::thread::sleep(Duration::from_secs(2)),
            );
            if matches!(completed, Ok(true)) {
                last_expired_launch(token.operation()).store(token.id(), Ordering::Release);
                return;
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    });
}

pub(crate) fn release_pending_launch_wait(
    data_dir: &std::path::Path,
    token: &OperationToken,
    processes: impl FnMut() -> Vec<String>,
    wait: impl FnOnce(),
) -> Result<bool, error::CommandError> {
    complete_durable_operation(data_dir, token, || {
        commands::launch::verify_game_absent(token.operation().game(), processes, wait)?;
        Ok(true)
    })
}

fn remaining_launch_wait(started: std::time::SystemTime, now: std::time::SystemTime) -> Duration {
    LAUNCH_WAIT_LIMIT.saturating_sub(now.duration_since(started).unwrap_or_default())
}

fn observe_pending_launch(
    data_dir: &std::path::Path,
    token: &OperationToken,
    game_running: bool,
) -> Result<bool, error::CommandError> {
    if !token.is_current() {
        return Ok(true);
    }
    if !game_running {
        return Ok(false);
    }
    finish_durable_operation(data_dir, token)
}

impl ExclusiveOperation {
    pub(crate) fn game(self) -> GameId {
        match self {
            Self::LaunchingDeadlock => GameId::Deadlock,
            _ => GameId::Tf2,
        }
    }

    fn busy_error(self) -> error::CommandError {
        let message = match self {
            Self::LaunchingTf2 => "TF2 is starting. Wait for it to open before changing files.",
            Self::SteamVerification => {
                "Steam is verifying TF2. Wait for the repair to finish before changing files."
            }
            Self::InstallingUpdate => {
                "execs is installing an update. Wait for it to restart before changing files."
            }
            Self::LaunchingDeadlock => {
                "Deadlock is starting. Wait for it to open before changing files."
            }
        };
        error::CommandError::new("OperationBusy", message)
    }
}

/// Past this, `panic.log` is rotated to `panic.log.1`. A panic that repeats
/// on a timer (see the lock poller) would otherwise grow it without bound.
const PANIC_LOG_MAX_BYTES: u64 = 1024 * 1024;
static PANIC_LOG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Log panics to %AppData%\execs\logs\panic.log (or the Linux data dir) so a
/// crash leaves a trace even when no console is attached.
fn install_panic_logger() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Fallible on purpose: a panic inside a panic hook aborts the process
        // with no log at all, and an unset %APPDATA% is exactly the kind of
        // machine where that log would matter.
        if let Ok(dir) = execs_core::try_execs_data_dir() {
            let _log_guard = PANIC_LOG_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let logs = dir.join("logs");
            if execs_core::hash::create_dir_all_within(&dir, &logs).is_err() {
                previous(info);
                return;
            }
            let path = logs.join("panic.log");
            rotate_if_large(&dir, &path);
            let location = info
                .location()
                .map(|loc| format!("{}:{}", loc.file(), loc.line()))
                .unwrap_or_else(|| "unknown".into());
            let record = format!("[{}] panic at {location}: {info}\n", timestamp());
            let existing = match std::fs::symlink_metadata(&path) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some(Vec::new()),
                Err(_) => None,
                Ok(_) => execs_core::archive::read_regular_file_bounded_within(
                    &dir,
                    &path,
                    PANIC_LOG_MAX_BYTES,
                )
                .ok()
                .flatten(),
            };
            if let Some(mut contents) = existing {
                contents.extend_from_slice(record.as_bytes());
                // Replacement breaks any hard link instead of modifying its
                // other name in place.
                let _ = execs_core::hash::write_atomic_within(&dir, &path, &contents);
            }
        }
        previous(info);
    }));
}

fn rotate_if_large(root: &std::path::Path, path: &std::path::Path) {
    let Ok(()) = execs_core::hash::validate_file_within(root, path) else {
        return;
    };
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if meta.len() < PANIC_LOG_MAX_BYTES {
        return;
    }
    // One generation is enough: the newest panics are the ones worth reading.
    let previous = path.with_extension("log.1");
    match std::fs::symlink_metadata(&previous) {
        Ok(_) => {
            if execs_core::hash::remove_file_force_within(root, &previous).is_err() {
                return;
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return,
    }
    let _ = execs_core::hash::move_file_within(root, path, &previous);
}

fn timestamp() -> String {
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(elapsed) => format!("unix {}", elapsed.as_secs()),
        Err(_) => "unknown time".into(),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    execs_core::scene::return_freed_memory();
    #[cfg(target_os = "linux")]
    configure_linux_rendering();
    install_panic_logger();
    let data_dir = match startup_data_dir_preflight(execs_core::try_execs_data_dir()) {
        Ok(data_dir) => data_dir,
        Err(error) => {
            // This happens before any command, background poller, or core
            // helper can reach the legacy infallible accessor. Keep it a clean
            // startup failure instead of a delayed panic on the first profile
            // operation.
            startup_error::show(&error, None);
            return;
        }
    };
    let restored = restored_operation(&data_dir).and_then(|operation| {
        let deadlock_launch = restored_marker(&data_dir, ExclusiveOperation::LaunchingDeadlock)?;
        Ok((operation, deadlock_launch))
    });
    let (operation, deadlock_launch) = match restored {
        Ok(restored) => restored,
        Err(error) => {
            // Failing closed is safer than accepting writes while Steam may
            // still be replacing official archives.
            startup_error::show(&error, Some(&data_dir.join(DURABLE_OPERATION_DIR)));
            return;
        }
    };
    let write_gate = WriteGate::restored(operation.unwrap_or(0), deadlock_launch.unwrap_or(0));
    let restored_launches = [
        write_gate.current_token(ExclusiveOperation::LaunchingTf2),
        write_gate.current_token(ExclusiveOperation::LaunchingDeadlock),
    ];
    tauri::Builder::default()
        // Registered first, as the plugin requires. Two instances share one
        // profile library and one live tree with no cross-process lock; the
        // second one's boot absorb would delete the first one's in-flight
        // `.execs-part` files mid-switch. A second launch focuses the window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            bind_mouse::set_bind_mouse_capture,
            commands::inventory::get_inventory,
            commands::inventory::get_inventory_icons,
            commands::inventory::get_inventory_steam_items,
            commands::inventory::get_inventory_steam_image,
            commands::inventory::get_inventory_capabilities,
            commands::inventory::apply_inventory_layout,
            commands::inventory::craft_inventory,
            commands::inventory::operations::prepare_inventory_operation,
            commands::inventory::operations::execute_inventory_operation,
            commands::inventory::operations::reconcile_inventory_operation,
            commands::finder::scan_tf2_installs,
            commands::finder::browse_tf2_root,
            commands::finder::confirm_tf2_root,
            commands::finder::get_tf2_root,
            commands::finder::get_missing_tf2_root,
            commands::finder::scan_deadlock_installs,
            commands::finder::browse_deadlock_root,
            commands::finder::confirm_deadlock_root,
            commands::finder::get_deadlock_root,
            commands::finder::get_missing_deadlock_root,
            commands::finder::deadlock_write_lock,
            commands::deadlock::get_deadlock_library,
            commands::deadlock::get_deadlock_profile_detail,
            commands::deadlock::capture_deadlock_profile,
            commands::deadlock::create_deadlock_profile,
            commands::deadlock::switch_deadlock_profile,
            commands::deadlock::rename_deadlock_profile,
            commands::deadlock::delete_deadlock_profile,
            commands::deadlock::repair_deadlock_gameinfo,
            commands::deadlock::finish_deadlock_change,
            commands::deadlock::take_in_deadlock_edits,
            commands::deadlock::reset_deadlock_profile_gameinfo_to_stock,
            commands::deadlock::install_deadlock_gamebanana_mod,
            commands::deadlock::import_deadlock_mod_dialog,
            commands::deadlock::confirm_deadlock_staged_mod,
            commands::deadlock::cancel_deadlock_download,
            commands::deadlock::cancel_deadlock_staged_mod,
            commands::deadlock::set_deadlock_mods,
            commands::deadlock::remove_deadlock_mod,
            commands::deadlock::get_deadlock_launch_sync_status,
            commands::deadlock::set_deadlock_launch_options,
            commands::deadlock::adopt_deadlock_steam_launch_options,
            commands::deadlock::get_deadlock_cfg_files,
            commands::deadlock::save_deadlock_cfg_file,
            commands::deadlock::delete_deadlock_cfg_file,
            commands::deadlock::set_deadlock_perf_config,
            commands::deadlock::rebuild_deadlock_perf_mods,
            commands::deadlock::clean_deadlock_video_dead_keys,
            commands::deadlock::import_deadlock_config_dialog,
            commands::deadlock::apply_deadlock_config_import,
            commands::deadlock::pick_deadlock_hitsound_dialog,
            commands::deadlock::import_deadlock_hitsound_bytes,
            commands::deadlock::preview_comfig_sound,
            commands::deadlock::import_deadlock_comfig_sound,
            commands::deadlock::deadlock_sound_mods,
            commands::deadlock::preview_deadlock_sound_mod,
            commands::deadlock::import_deadlock_sound_mod,
            commands::deadlock::inspect_deadlock_hitsound_source,
            commands::deadlock::render_deadlock_hitsound_preview,
            commands::deadlock::set_deadlock_hitsounds_config,
            commands::deadlock::set_deadlock_hpbars_config,
            commands::deadlock::set_deadlock_crosshair_config,
            commands::deadlock::set_deadlock_gameplay_config,
            commands::deadlock::set_deadlock_binds_config,
            commands::deadlock::detect_deadlock_external_managers,
            commands::deadlock::inspect_deadlock_manager_import,
            commands::deadlock::pick_deadlock_setup_import_dialog,
            commands::deadlock::inspect_deadlock_share_code,
            commands::deadlock::discard_deadlock_setup_import,
            commands::deadlock::apply_deadlock_setup_import,
            commands::finder::launch_deadlock,
            commands::finder::cancel_deadlock_launch,
            commands::app_settings::run_automatic_tidy_up,
            commands::app_settings::tidy_up_again,
            commands::finder::tf2_write_lock,
            commands::library::get_profile_library,
            commands::library::init_profile_library,
            commands::library::review_library_move,
            commands::library::review_settings_copy,
            commands::library::copy_settings_to_profiles,
            commands::library::move_library_to_install,
            commands::library::save_current_as,
            commands::library::rename_profile,
            commands::library::duplicate_profile,
            commands::library::delete_profile,
            commands::compare::compare_profile_switch,
            commands::restore_points::list_restore_points,
            commands::restore_points::create_restore_point,
            commands::restore_points::delete_restore_point,
            commands::restore_points::set_restore_point_retention,
            commands::restore_points::compare_restore_point,
            commands::restore_points::restore_restore_point,
            commands::app_settings::get_app_settings,
            commands::app_settings::set_app_preferences,
            commands::app_settings::set_active_game,
            commands::app_settings::get_storage_usage,
            commands::app_settings::clear_download_caches,
            commands::mods::pack_pictures,
            commands::mods::save_pack_picture,
            commands::app_settings::get_hud_backups,
            commands::app_settings::restore_hud_backup,
            commands::app_settings::delete_hud_backup,
            commands::uninstall::get_uninstall_info,
            commands::uninstall::uninstall_execs,
            commands::library::switch_profile,
            commands::library::review_retired_casual_profile,
            commands::library::clear_retired_casual_profile,
            commands::library::export_profile,
            commands::library::inspect_profile_export,
            commands::library::import_profile,
            commands::library::confirm_profile_import,
            commands::library::cancel_profile_import,
            commands::library::plan_custom_folder_repair,
            commands::library::repair_custom_folders,
            commands::absorb::absorb_owned,
            commands::absorb::absorb_packs,
            commands::absorb::resolve_pack_changes,
            commands::absorb::reopen_pack_change,
            commands::first_run::classify_first_run,
            commands::first_run::apply_unused_wizard,
            commands::first_run::create_fresh_profile,
            commands::files::get_active_profile_detail,
            commands::files::get_files_context,
            commands::files::read_profile_file,
            commands::files::write_owned_file,
            commands::files::write_managed_cfg,
            commands::comfig::get_comfig_state,
            commands::comfig::set_comfig_preset,
            commands::comfig::set_comfig_modules,
            commands::comfig::move_to_comfig,
            commands::comfig::leave_comfig,
            commands::comfig::undo_comfig_move,
            commands::comfig::set_comfig_addons,
            commands::comfig::update_comfig_vpks,
            commands::comfig::check_comfig_release,
            commands::comfig::import_comfig_custom,
            commands::launch::recommended_launch_options,
            commands::launch::launch_tf2,
            commands::launch::get_launch_sync_status,
            commands::launch::cancel_tf2_launch,
            commands::launch::get_profile_launch_options,
            commands::launch::set_profile_launch_options,
            commands::lifecycle::get_lifecycle_status,
            commands::lifecycle::install_app_update,
            commands::hud::get_hud_catalog,
            commands::hud::get_hud_state,
            commands::hud::get_hud_ownership,
            commands::hud::select_profile_hud,
            commands::hud::get_hud_album,
            commands::hud::get_hud_stats,
            commands::hud::preview_hud,
            commands::hud::list_hud_previews,
            commands::hud::install_hud,
            commands::hud::install_hud_backup,
            commands::hud::get_replaced_hud,
            commands::hud::match_hud_catalog,
            commands::hud::update_hud,
            commands::hud::return_to_stock_hud,
            commands::hud::get_hud_schema,
            commands::hud::apply_hud_options,
            commands::crosshair::apply_crosshairs,
            commands::crosshair::get_pack_crosshair_previews,
            commands::crosshair::get_stock_crosshair_sprites,
            commands::crosshair::get_class_icons,
            commands::crosshair::get_crosshair_content_sources,
            commands::crosshair::get_crosshair_source_status,
            commands::crosshair::remove_crosshairs,
            commands::crosshair::deactivate_crosshairs,
            commands::crosshair::preview_crosshair_vtf,
            commands::crosshair::get_game_resolution,
            commands::viewmodel::build_viewmodel_pack,
            commands::viewmodel::build_selected_viewmodel_pack,
            commands::viewmodel::import_viewmodels,
            commands::viewmodel::get_viewmodel_source_catalog,
            commands::viewmodel::remove_viewmodels,
            commands::viewmodel::viewmodel_build_available,
            commands::viewmodel::viewmodel_preview_image,
            commands::hitsound::hitsound_bytes,
            commands::hitsound::inspect_tf2_hitsound_waveform,
            commands::hitsound::comfig_hitsound_index,
            commands::hitsound::tf2_sound_mods,
            commands::hitsound::list_stock_hitsounds,
            commands::hitsound::get_hitsound_sources,
            commands::hitsound::pick_hitsound_file,
            commands::hitsound::prepare_gamebanana_hitsounds,
            commands::hitsound::apply_hitsounds,
            commands::hitsound::apply_hitsounds_with_settings,
            commands::hitsound::remove_hitsounds,
            commands::open_embedded_page,
            commands::open_external_url,
            commands::diagnostics::get_diagnostics,
            commands::health::get_install_health,
            commands::preloader::get_preloader_status,
            commands::preloader::recover_preloader,
            commands::preloader::get_default_mods,
            commands::preloader::apply_preloader_mods,
            commands::preloader::set_gameinfo_bypass,
            commands::preloader::revert_preloader,
            commands::preloader::repair_game_files,
            commands::preloader::complete_game_file_repair,
            commands::preloader::cancel_game_file_repair,
            commands::preloader::set_profile_preload,
            commands::hud::import_hud_archive,
            commands::hud::download_gamebanana_hud,
            commands::hud::install_gamebanana_hud,
            commands::hud::import_hud_folder,
            commands::scene::scene_state,
            commands::scene::scene_character,
            commands::scene::scene_hands,
            commands::scene::scene_prop,
            commands::scene::scene_place,
            commands::scene::scene_hud,
            commands::deadlock_scene::deadlock_scene_state,
            commands::deadlock_scene::deadlock_scene_hero,
            commands::deadlock_scene::deadlock_scene_place,
            commands::deadlock_scene::deadlock_scene_portrait,
            commands::scene::scene_hud_font,
            commands::downloads::cancel_gamebanana_download,
            commands::downloads::cancel_hud_download,
            commands::mod_import::prepare_import_mod_archive,
            commands::mod_import::prepare_import_mod_folder,
            commands::mod_import::prepare_gamebanana_mod,
            commands::mod_import::confirm_mod_import,
            commands::mod_import::confirm_mod_import_as_hud,
            commands::mod_import::cancel_mod_import,
            commands::mods::remove_mod,
            commands::mods::set_mod_enabled,
            commands::mods::copy_mod_to_profile,
            commands::mods::check_mod_updates,
            commands::mods::search_gamebanana_mods,
            commands::mods::gamebanana_mod_categories,
            commands::mods::gamebanana_download_variants,
            commands::mods::gamebanana_preview_audio,
            commands::mods::gamebanana_mod_picture,
        ])
        .on_window_event(|window, event| {
            // Save before the close guard decides; a cancelled close only
            // means the next save repeats the same placement.
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                save_window_placement(window);
            }
        })
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                configure_window_decorations(&window);
            }
            restore_window_placement(app);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
            bind_mouse::install(app)?;
            app.manage(write_gate);
            app.manage(commands::library::PendingProfileImport::default());
            app.manage(commands::mod_import::PendingModImport::default());
            app.manage(downloads::Downloads::default());
            downloads::clear_kept_files(&data_dir);
            execs_core::cleanup_stale_deadlock_staging();
            app.manage(commands::deadlock::PendingDeadlockModInstall::default());
            app.manage(commands::deadlock::PendingDeadlockSetupImport::default());
            app.manage(HitsoundCacheGate::default());
            for token in restored_launches.into_iter().flatten() {
                spawn_launch_monitor(token, data_dir.clone());
            }
            spawn_lock_poller(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running execs")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Ok(data_dir) = execs_core::try_execs_data_dir() {
                    downloads::clear_kept_files(&data_dir);
                }
            }
        });
}

#[cfg(target_os = "linux")]
fn prefer_xwayland(display: Option<&std::ffi::OsStr>, backend: Option<&std::ffi::OsStr>) -> bool {
    display.is_some_and(|value| !value.is_empty())
        && backend.is_none_or(|value| value == "*" || value == "wayland,x11,*")
}

// WebKit can keep showing the previous frame on Hyprland until another input.
// Set these before GTK starts or any worker threads read the environment.
#[cfg(target_os = "linux")]
fn configure_linux_rendering() {
    use std::env::{set_var, var_os};

    let backend = var_os("GDK_BACKEND");
    if !on_hyprland() || !prefer_xwayland(var_os("DISPLAY").as_deref(), backend.as_deref()) {
        return;
    }
    let disable_compositing = var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none();
    external_open::remember_rendering_env(backend, disable_compositing);
    set_var("GDK_BACKEND", "x11,wayland");
    if disable_compositing {
        set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }
}

/// Suppress GTK3's Wayland headerbar when Hyprland provides server-side titlebars.
#[cfg(any(target_os = "linux", test))]
fn disable_linux_decorations_for_env(hyprland_sig: Option<&std::ffi::OsStr>) -> bool {
    hyprland_sig.is_some_and(|value| !value.is_empty())
}

#[cfg(target_os = "linux")]
fn on_hyprland() -> bool {
    disable_linux_decorations_for_env(std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").as_deref())
}

pub(crate) fn should_disable_linux_decorations() -> bool {
    #[cfg(target_os = "linux")]
    {
        on_hyprland()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

pub(crate) fn configure_window_decorations(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    if should_disable_linux_decorations() {
        use gtk::prelude::{GtkWindowExt, WidgetExt};
        let _ = window.set_decorations(false);
        if let Ok(gtk_win) = window.gtk_window() {
            gtk_win.set_decorated(false);
            if let Some(titlebar) = gtk_win.titlebar() {
                titlebar.set_no_show_all(true);
                titlebar.hide();
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Reopen the main window where it was, unless that monitor is gone.
fn restore_window_placement(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(placement) = execs_core::settings::window_placement_from(&execs_core::settings_file())
    else {
        return;
    };
    let monitors: Vec<(i32, i32, u32, u32)> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            (position.x, position.y, size.width, size.height)
        })
        .collect();
    if placement.visible_on(&monitors) {
        let _ = window.set_size(tauri::PhysicalSize::new(placement.width, placement.height));
        let _ = window.set_position(tauri::PhysicalPosition::new(placement.x, placement.y));
    }
    if placement.maximized {
        let _ = window.maximize();
    }
}

fn save_window_placement(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(position), Ok(size), Ok(maximized)) = (
        window.outer_position(),
        window.inner_size(),
        window.is_maximized(),
    ) else {
        return;
    };
    let placement = execs_core::settings::WindowPlacement {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
    };
    // Written before returning: the close can finish (and the process exit)
    // right after this event, and the settings file is a few hundred bytes.
    let _ = execs_core::settings::save_window_placement_to(&execs_core::settings_file(), placement);
}

fn startup_data_dir_preflight(
    result: Result<std::path::PathBuf, String>,
) -> Result<std::path::PathBuf, String> {
    result.map_err(|error| format!("execs could not start: {error}"))
}

/// How many ticks in a row may panic before the poller gives up. A sysinfo
/// bug that panics deterministically would otherwise panic once a second
/// forever, filling the panic log and never telling the UI anything.
const MAX_CONSECUTIVE_PANICS: u32 = 10;

fn spawn_lock_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_tf2 = None;
        let mut last_deadlock = None;
        let mut panics = 0u32;
        loop {
            // The whole tick, emit included: an emit panic would otherwise
            // kill the poller thread silently and freeze the write-lock UI at
            // its last value forever.
            let app = app.clone();
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let names = execs_core::process_lock::live_process_names();
                let tf2 = execs_core::process_lock::tf2_running_among(&names);
                let deadlock = execs_core::process_lock::deadlock_running_among(&names);
                // Unconditionally on the first tick: the webview subscribes
                // after `setup` runs, and a change-only emit would drop the
                // opening state.
                if last_tf2 != Some(tf2) {
                    let _ = app.emit("tf2-running", tf2);
                }
                if last_deadlock != Some(deadlock) {
                    let _ = app.emit("deadlock-running", deadlock);
                }
                (tf2, deadlock)
            }));
            match outcome {
                Ok((tf2, deadlock)) => {
                    last_tf2 = Some(tf2);
                    last_deadlock = Some(deadlock);
                    panics = 0;
                }
                Err(_) => {
                    panics += 1;
                    if panics >= MAX_CONSECUTIVE_PANICS {
                        // Say so once, then stop. A stuck lock indicator the
                        // UI knows about beats one it does not.
                        let _ = app.emit("tf2-lock-unavailable", true);
                        let _ = app.emit("deadlock-lock-unavailable", true);
                        return;
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

#[cfg(test)]
mod decoration_tests {
    use std::ffi::OsStr;

    use super::disable_linux_decorations_for_env;

    #[cfg(target_os = "linux")]
    #[test]
    fn xwayland_needs_a_display_and_an_automatic_backend() {
        let display = Some(OsStr::new(":0"));
        assert!(super::prefer_xwayland(display, None));
        assert!(super::prefer_xwayland(
            display,
            Some(OsStr::new("wayland,x11,*"))
        ));
        assert!(!super::prefer_xwayland(None, None));
        assert!(!super::prefer_xwayland(Some(OsStr::new("")), None));
        assert!(!super::prefer_xwayland(
            display,
            Some(OsStr::new("wayland"))
        ));
        assert!(!super::prefer_xwayland(display, Some(OsStr::new("x11"))));
    }

    #[test]
    fn linux_decorations_are_disabled_only_with_non_empty_hyprland_signature() {
        assert!(!disable_linux_decorations_for_env(None));
        assert!(!disable_linux_decorations_for_env(Some(OsStr::new(""))));
        assert!(disable_linux_decorations_for_env(Some(OsStr::new(
            "sig_123"
        ))));
    }
}

#[cfg(test)]
mod startup_tests {
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{
        complete_durable_operation, finish_durable_operation, handoff_durable_operation,
        observe_pending_launch, persist_durable_operation, restored_marker, restored_operation,
        startup_data_dir_preflight, ExclusiveOperation, OperationToken, WriteGate,
        DURABLE_OPERATION_MAX_BYTES,
    };

    fn temp_dir(label: &str) -> std::path::PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "execs-lifecycle-{label}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn missing_platform_data_directory_is_a_clear_startup_error() {
        let error = startup_data_dir_preflight(Err("APPDATA is unset".into())).unwrap_err();
        assert_eq!(error, "execs could not start: APPDATA is unset");
    }

    #[test]
    fn normal_startup_does_not_create_maintenance_state() {
        let dir = temp_dir("normal-preflight");
        assert_eq!(startup_data_dir_preflight(Ok(dir.clone())).unwrap(), dir);
        assert_eq!(restored_operation(&dir).unwrap(), None);
        assert!(!dir.join("maintenance").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn corrupt_mismatched_and_multiple_markers_are_preserved_on_failure() {
        let dir = temp_dir("invalid-preflight");
        let maintenance = dir.join("maintenance");
        std::fs::create_dir_all(&maintenance).unwrap();
        let launch = maintenance.join("launching-tf2");
        for bytes in [
            b"not a marker".to_vec(),
            b"0\n".to_vec(),
            (0x400 | ExclusiveOperation::SteamVerification as u64)
                .to_string()
                .into_bytes(),
        ] {
            std::fs::write(&launch, &bytes).unwrap();
            assert!(restored_operation(&dir).is_err());
            assert_eq!(std::fs::read(&launch).unwrap(), bytes);
        }
        let launch_bytes = (0x500 | ExclusiveOperation::LaunchingTf2 as u64).to_string();
        let repair_bytes = (0x600 | ExclusiveOperation::SteamVerification as u64).to_string();
        std::fs::write(&launch, &launch_bytes).unwrap();
        let repair = maintenance.join("steam-verification");
        std::fs::write(&repair, &repair_bytes).unwrap();
        assert!(restored_operation(&dir)
            .unwrap_err()
            .contains("more than one"));
        assert_eq!(std::fs::read_to_string(&launch).unwrap(), launch_bytes);
        assert_eq!(std::fs::read_to_string(&repair).unwrap(), repair_bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unreadable_marker_refuses_startup_without_replacing_it() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("unreadable-preflight");
        let maintenance = dir.join("maintenance");
        std::fs::create_dir_all(&maintenance).unwrap();
        let marker = maintenance.join("launching-tf2");
        let bytes = (0x500 | ExclusiveOperation::LaunchingTf2 as u64).to_string();
        std::fs::write(&marker, &bytes).unwrap();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&marker)
            .unwrap();
        assert!(restored_operation(&dir)
            .unwrap_err()
            .contains("could not read"));
        drop(held);
        assert_eq!(std::fs::read_to_string(&marker).unwrap(), bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stale_lifecycle_token_cannot_clear_a_new_operation() {
        let state = Arc::new(std::sync::atomic::AtomicU64::new(
            0x100 | ExclusiveOperation::LaunchingTf2 as u64,
        ));
        let stale = OperationToken {
            state: Arc::clone(&state),
            lifecycle: Arc::new(Mutex::new(())),
            value: 0x100 | ExclusiveOperation::LaunchingTf2 as u64,
        };
        state.store(
            0x200 | ExclusiveOperation::InstallingUpdate as u64,
            Ordering::Release,
        );

        stale.finish();

        assert_eq!(
            state.load(Ordering::Acquire),
            0x200 | ExclusiveOperation::InstallingUpdate as u64
        );
    }

    #[test]
    fn a_repair_marker_restores_the_write_gate_after_restart() {
        let dir = temp_dir("restore");
        let value = 0x500 | ExclusiveOperation::SteamVerification as u64;
        let first = WriteGate::from_operation_value(value);
        let token = first
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        persist_durable_operation(&dir, &token).unwrap();

        let restored = WriteGate::from_operation_value(restored_operation(&dir).unwrap().unwrap());
        assert!(restored.operation_is(ExclusiveOperation::SteamVerification));

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn restored_steam_verification_does_not_block_library_loading() {
        let dir = temp_dir("restore-library-read");
        let value = 0x800 | ExclusiveOperation::SteamVerification as u64;
        let first = WriteGate::from_operation_value(value);
        let token = first
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        persist_durable_operation(&dir, &token).unwrap();

        let restored = WriteGate::from_operation_value(restored_operation(&dir).unwrap().unwrap());
        let read_guard = tauri::async_runtime::block_on(restored.lock_for_library_read()).unwrap();
        assert!(restored.operation_is(ExclusiveOperation::SteamVerification));
        drop(read_guard);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_oversized_marker_fails_startup_closed_after_a_bounded_read() {
        let dir = temp_dir("oversized-startup-marker");
        let maintenance = dir.join("maintenance");
        std::fs::create_dir_all(&maintenance).unwrap();
        std::fs::write(
            maintenance.join("launching-tf2"),
            vec![b'7'; DURABLE_OPERATION_MAX_BYTES as usize + 1],
        )
        .unwrap();

        let error = restored_operation(&dir).unwrap_err();
        assert!(error.contains("too large"), "{error}");

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_oversized_marker_cannot_unlock_an_active_operation() {
        let dir = temp_dir("oversized-completion-marker");
        let value = 0x600 | ExclusiveOperation::SteamVerification as u64;
        let gate = WriteGate::from_operation_value(value);
        let token = gate
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        let maintenance = dir.join("maintenance");
        std::fs::create_dir_all(&maintenance).unwrap();
        let marker = maintenance.join("steam-verification");
        std::fs::write(
            &marker,
            vec![b'8'; DURABLE_OPERATION_MAX_BYTES as usize + 1],
        )
        .unwrap();

        let error = complete_durable_operation(&dir, &token, || Ok(true)).unwrap_err();
        assert_eq!(error.code, "MaintenanceState");
        assert!(error.message.contains("too large"));
        assert!(token.is_current());
        assert!(marker.exists());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_linked_maintenance_directory_cannot_redirect_a_lease_write() {
        let dir = temp_dir("linked-maintenance");
        let victim = temp_dir("linked-maintenance-victim");
        let victim_marker = victim.join("launching-tf2");
        std::fs::write(&victim_marker, b"victim bytes").unwrap();
        let maintenance = dir.join("maintenance");
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/j"])
                .arg(&maintenance)
                .arg(&victim)
                .status()
                .unwrap();
            assert!(status.success(), "could not create test junction");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&victim, &maintenance).unwrap();

        let value = 0x700 | ExclusiveOperation::LaunchingTf2 as u64;
        let gate = WriteGate::from_operation_value(value);
        let token = gate
            .current_token(ExclusiveOperation::LaunchingTf2)
            .unwrap();
        let error = persist_durable_operation(&dir, &token).unwrap_err();
        assert_eq!(error.code, "Io");
        assert_eq!(std::fs::read(&victim_marker).unwrap(), b"victim bytes");

        #[cfg(windows)]
        std::fs::remove_dir(&maintenance).unwrap();
        #[cfg(unix)]
        std::fs::remove_file(&maintenance).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(victim).unwrap();
    }

    #[test]
    fn stale_same_kind_completion_preserves_the_new_marker_and_generation() {
        let dir = temp_dir("aba");
        let old_value = 0x100 | ExclusiveOperation::SteamVerification as u64;
        let gate = WriteGate::from_operation_value(old_value);
        let stale = gate
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        persist_durable_operation(&dir, &stale).unwrap();

        let new_value = 0x200 | ExclusiveOperation::SteamVerification as u64;
        gate.operation.store(new_value, Ordering::Release);
        let current = gate
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        persist_durable_operation(&dir, &current).unwrap();

        assert!(!finish_durable_operation(&dir, &stale).unwrap());
        assert_eq!(restored_operation(&dir).unwrap(), Some(new_value));
        assert!(gate.operation_is(ExclusiveOperation::SteamVerification));

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn launch_timeout_keeps_the_original_handoff_time_after_restart() {
        use super::remaining_launch_wait;
        let started = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1000);
        assert_eq!(
            remaining_launch_wait(started, started + Duration::from_secs(60)),
            Duration::from_secs(540)
        );
        assert_eq!(
            remaining_launch_wait(started, started + Duration::from_secs(590)),
            Duration::from_secs(10)
        );
        assert_eq!(
            remaining_launch_wait(started, started + Duration::from_secs(600)),
            Duration::ZERO
        );
        assert_eq!(
            remaining_launch_wait(started, started + Duration::from_secs(999)),
            Duration::ZERO
        );
    }

    #[test]
    fn launch_timeout_releases_only_after_two_absent_samples_and_keeps_late_game_locked() {
        let dir = temp_dir("timeout-release");
        let value = 0x900 | ExclusiveOperation::LaunchingTf2 as u64;
        let gate = WriteGate::from_operation_value(value);
        let token = gate
            .current_token(ExclusiveOperation::LaunchingTf2)
            .unwrap();
        persist_durable_operation(&dir, &token).unwrap();
        let mut samples = 0;
        let refused = super::release_pending_launch_wait(
            &dir,
            &token,
            || {
                samples += 1;
                if samples == 1 {
                    vec![]
                } else {
                    vec!["tf.exe".into()]
                }
            },
            || {},
        );
        assert_eq!(refused.unwrap_err().code, "GameRunning");
        assert_eq!(restored_operation(&dir).unwrap(), Some(value));
        assert!(token.is_current());
        assert!(
            super::release_pending_launch_wait(&dir, &token, || vec!["steam".into()], || {})
                .unwrap()
        );
        assert_eq!(restored_operation(&dir).unwrap(), None);
        assert!(!token.is_current());
        // A later Steam start is still protected by the ordinary live process guard.
        assert!(execs_core::refuse_if_running_among(["tf.exe"]).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_delayed_launch_keeps_its_lease_until_the_process_appears() {
        let dir = temp_dir("delayed-launch");
        let value = 0x300 | ExclusiveOperation::LaunchingTf2 as u64;
        let gate = WriteGate::from_operation_value(value);
        let token = gate
            .current_token(ExclusiveOperation::LaunchingTf2)
            .unwrap();
        persist_durable_operation(&dir, &token).unwrap();

        assert!(!observe_pending_launch(&dir, &token, false).unwrap());
        assert_eq!(restored_operation(&dir).unwrap(), Some(value));
        assert!(gate.operation_is(ExclusiveOperation::LaunchingTf2));

        assert!(observe_pending_launch(&dir, &token, true).unwrap());
        assert_eq!(restored_operation(&dir).unwrap(), None);
        assert!(!gate.operation_is(ExclusiveOperation::LaunchingTf2));

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn completion_cannot_pass_an_external_handoff_in_progress() {
        let dir = temp_dir("handoff-race");
        let value = 0x400 | ExclusiveOperation::SteamVerification as u64;
        let gate = WriteGate::from_operation_value(value);
        let handoff_token = gate
            .current_token(ExclusiveOperation::SteamVerification)
            .unwrap();
        let completion_token = handoff_token.clone();
        let handoff_dir = dir.clone();
        let completion_dir = dir.clone();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let (completion_started_tx, completion_started_rx) = std::sync::mpsc::channel();
        let (completed_tx, completed_rx) = std::sync::mpsc::channel();

        let handoff = std::thread::spawn(move || {
            handoff_durable_operation(&handoff_dir, &handoff_token, || {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            })
            .unwrap();
        });
        entered_rx.recv().unwrap();
        let completion = std::thread::spawn(move || {
            completion_started_tx.send(()).unwrap();
            let result =
                complete_durable_operation(&completion_dir, &completion_token, || Ok(true));
            completed_tx.send(result).unwrap();
        });
        completion_started_rx.recv().unwrap();

        // Completion is waiting on the lifecycle critical section, not
        // clearing the lease from observations taken before Steam is opened.
        assert!(matches!(
            completed_rx.recv_timeout(Duration::from_millis(50)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        release_tx.send(()).unwrap();
        handoff.join().unwrap();
        assert!(completed_rx.recv().unwrap().unwrap());
        completion.join().unwrap();
        assert_eq!(restored_operation(&dir).unwrap(), None);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn deadlock_write_gate_ignores_tf2_operations_but_blocks_app_updates() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let launch_gate =
                WriteGate::from_operation_value(0x100 | ExclusiveOperation::LaunchingTf2 as u64);
            assert!(launch_gate.lock_for_deadlock_write().await.is_ok());

            let verify_gate = WriteGate::from_operation_value(
                0x200 | ExclusiveOperation::SteamVerification as u64,
            );
            assert!(verify_gate.lock_for_deadlock_write().await.is_ok());

            let update_gate = WriteGate::from_operation_value(
                0x300 | ExclusiveOperation::InstallingUpdate as u64,
            );
            let err = update_gate.lock_for_deadlock_write().await.unwrap_err();
            assert_eq!(err.code, "OperationBusy");
        });
    }

    #[test]
    fn a_deadlock_launch_holds_back_only_deadlock_writes() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let gate =
                WriteGate::from_operation_value(0x100 | ExclusiveOperation::LaunchingTf2 as u64);
            let launch = gate.begin_deadlock_launch().await.unwrap();

            let refused = gate.lock_for_deadlock_write().await.unwrap_err();
            assert_eq!(refused.code, "OperationBusy");
            assert!(refused.message.starts_with("Deadlock is starting."));
            assert!(gate.begin_deadlock_launch().await.is_err());

            let tf2 = gate
                .current_token(ExclusiveOperation::LaunchingTf2)
                .unwrap();
            tf2.finish();
            assert!(launch.is_current());
            assert!(gate.lock_for_interrupted_recovery().await.is_ok());

            launch.finish();
            assert!(gate.lock_for_deadlock_write().await.is_ok());
        });
    }

    #[test]
    fn a_deadlock_launch_hold_survives_a_restart_until_deadlock_appears() {
        let dir = temp_dir("deadlock-launch");
        let launching = ExclusiveOperation::LaunchingDeadlock;
        let value = 0x500 | launching as u64;
        let before = WriteGate::restored(0, value);
        persist_durable_operation(&dir, &before.current_token(launching).unwrap()).unwrap();

        assert_eq!(restored_operation(&dir).unwrap(), None);
        let restored = restored_marker(&dir, launching).unwrap();
        assert_eq!(restored, Some(value));
        let gate = WriteGate::restored(0, value);
        let token = gate.current_token(launching).unwrap();
        assert!(gate.refuse_deadlock_launch().is_err());

        let game = || vec!["deadlock.exe".to_string()];
        let refused = super::release_pending_launch_wait(&dir, &token, game, || {});
        assert_eq!(refused.unwrap_err().code, "GameRunning");
        assert!(!observe_pending_launch(&dir, &token, false).unwrap());
        assert!(token.is_current());

        assert!(observe_pending_launch(&dir, &token, true).unwrap());
        assert_eq!(restored_marker(&dir, launching).unwrap(), None);
        assert!(gate.refuse_deadlock_launch().is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
