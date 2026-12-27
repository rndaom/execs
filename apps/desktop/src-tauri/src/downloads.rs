//! One cancellable download at a time, and the last finished GameBanana file.
//!
//! A download touches nothing of the player's, so it runs outside the write
//! gate while the rest of the app stays usable. That also means the install
//! behind it can be refused (TF2 was started, the profile changed), so the
//! finished file is kept until execs closes and a retry does not fetch it again.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::error::CommandError;
use crate::gamebanana::MOD_MAX_BYTES;
use crate::net::CancelToken;

const DOWNLOAD_DIR: &str = "mod-downloads";

#[derive(Default)]
pub struct Downloads {
    /// Mods and HUDs from GameBanana listings.
    pub gamebanana: DownloadSlot,
    /// Previews, installs and updates from the HUD catalog.
    pub catalog_hud: DownloadSlot,
    /// Deadlock mods. None is kept: they go up to 4 GB.
    pub deadlock: DownloadSlot,
}

#[derive(Clone, Default)]
pub struct DownloadSlot {
    turn: Arc<tokio::sync::Mutex<()>>,
    line: Arc<Mutex<Line>>,
    kept: Arc<Mutex<Option<KeptDownload>>>,
}

#[derive(Default)]
struct Line {
    latest: Option<Latest>,
    /// Starts that have not got the slot yet. One that is gone from here by
    /// then was cancelled.
    waiting: Vec<Waiting>,
    asked: u64,
}

struct Latest {
    key: String,
    cancel: CancelToken,
    /// Only for a look, which gives way to whatever is asked for next.
    look: bool,
}

struct Waiting {
    number: u64,
    key: String,
    look: bool,
}

impl Line {
    fn take(&mut self, number: u64) -> Option<Waiting> {
        let at = self.waiting.iter().position(|w| w.number == number)?;
        Some(self.waiting.remove(at))
    }
}

struct KeptDownload {
    key: String,
    root: PathBuf,
    path: PathBuf,
    size: u64,
    sha256: String,
}

/// Holds the slot until the command that downloads is done with its file.
pub struct RunningDownload {
    key: String,
    cancel: CancelToken,
    _turn: tokio::sync::OwnedMutexGuard<()>,
}

impl Drop for RunningDownload {
    fn drop(&mut self) {
        self.cancel.finish();
    }
}

impl RunningDownload {
    pub fn cancel_token(&self) -> &CancelToken {
        &self.cancel
    }

    pub fn ensure_wanted(&self) -> Result<(), CommandError> {
        if self.cancel.is_cancelled() {
            Err(cancelled())
        } else {
            Ok(())
        }
    }

    /// From here on a cancel is too late.
    pub fn finish(&self) -> Result<(), CommandError> {
        if self.cancel.finish() {
            Ok(())
        } else {
            Err(cancelled())
        }
    }

    pub fn failure(&self, message: String) -> CommandError {
        if self.cancel.is_cancelled() {
            cancelled()
        } else {
            CommandError::new("DownloadFailed", message)
        }
    }
}

pub enum Look<T> {
    Known(T),
    Download(RunningDownload),
}

pub const CANCELLED_CODE: &str = "DownloadCancelled";

fn cancelled() -> CommandError {
    CommandError::new(CANCELLED_CODE, crate::net::CANCELLED)
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn gamebanana_key(section: &str, id: u64, file_id: u64) -> String {
    format!("{section}/{id}/{file_id}")
}

impl DownloadSlot {
    pub async fn start(&self, key: String) -> Result<RunningDownload, CommandError> {
        let (number, busy) = self.ask(&key, false);
        self.wait(number, busy).await
    }

    /// Start a download that is only for a look. The last one asked for wins:
    /// an earlier look stops, and one still waiting never starts. `known` ends
    /// it early when nothing has to be downloaded.
    pub async fn start_look<T>(
        &self,
        key: String,
        known: impl Fn() -> Option<T>,
    ) -> Result<Look<T>, CommandError> {
        let (number, busy) = self.ask(&key, true);
        if let Some(known) = known() {
            locked(&self.line).take(number);
            return Ok(Look::Known(known));
        }
        let job = self.wait(number, busy).await?;
        // The same look may have been downloading a moment ago.
        Ok(known().map_or(Look::Download(job), Look::Known))
    }

    /// Gets in line, and tells whether what runs must be left alone.
    fn ask(&self, key: &str, look: bool) -> (u64, bool) {
        let mut line = locked(&self.line);
        line.asked += 1;
        let number = line.asked;
        // One about to begin may hold the slot for a moment more.
        let gives_way = line.waiting.iter().any(|waiting| waiting.look);
        line.waiting.retain(|waiting| !waiting.look);
        line.waiting.push(Waiting {
            number,
            key: key.to_string(),
            look,
        });
        let Some(latest) = &mut line.latest else {
            return (number, !gives_way);
        };
        let busy = !gives_way && !latest.look && !latest.cancel.is_cancelled();
        if latest.look && latest.key == key {
            // Its file will do, and from now on more than a look may need it.
            latest.look = look;
        } else if latest.look {
            latest.cancel.cancel();
        }
        (number, busy)
    }

    async fn wait(&self, number: u64, busy: bool) -> Result<RunningDownload, CommandError> {
        let turn = match Arc::clone(&self.turn).try_lock_owned() {
            Ok(turn) => turn,
            Err(_) if busy => {
                locked(&self.line).take(number);
                return Err(CommandError::new(
                    "DownloadBusy",
                    "Another download is running. Wait for it or cancel it first.",
                ));
            }
            // A cancelled transfer lets go within about a second.
            Err(_) => Arc::clone(&self.turn).lock_owned().await,
        };
        let cancel = CancelToken::default();
        let mut line = locked(&self.line);
        let Waiting { key, look, .. } = line.take(number).ok_or_else(cancelled)?;
        line.latest = Some(Latest {
            key: key.clone(),
            cancel: cancel.clone(),
            look,
        });
        drop(line);
        Ok(RunningDownload {
            key,
            cancel,
            _turn: turn,
        })
    }

    /// The key keeps a late click from stopping the download after the one it
    /// was meant for.
    pub fn cancel(&self, key: &str) -> Result<(), CommandError> {
        let mut line = locked(&self.line);
        let latest = line.latest.as_ref();
        let stopped = latest.is_some_and(|latest| latest.key == key && latest.cancel.cancel());
        let waited = line.waiting.len();
        line.waiting.retain(|waiting| waiting.key != key);
        if stopped || line.waiting.len() < waited {
            Ok(())
        } else {
            Err(CommandError::new(
                "DownloadFinished",
                "Too late to cancel: the download has finished.",
            ))
        }
    }

    /// The file `job` is for: the kept one when it is still intact, otherwise
    /// whatever `transfer` writes. A refused or cancelled file is deleted.
    pub fn fetch(
        &self,
        job: &RunningDownload,
        data_dir: &Path,
        listed_size: Option<u64>,
        transfer: impl FnOnce(&Path, &CancelToken) -> Result<(), String>,
    ) -> Result<Vec<u8>, CommandError> {
        job.ensure_wanted()?;
        if let Some(bytes) = self.kept(&job.key, listed_size) {
            job.finish()?;
            return Ok(bytes);
        }
        self.discard();
        let dir = data_dir.join(DOWNLOAD_DIR);
        execs_core::hash::create_dir_all_within(data_dir, &dir)
            .map_err(|err| CommandError::unknown(err.to_string()))?;
        if let Some(size) = listed_size {
            execs_core::disk_space::ensure_space(&dir, size)?;
        }
        let path = dir.join(execs_core::hash::random_token());
        let checked = transfer(&path, &job.cancel)
            .map_err(|message| job.failure(message))
            .and_then(|()| {
                let bytes = read_download(data_dir, &path)?;
                if listed_size.is_some_and(|size| size != bytes.len() as u64) {
                    return Err(CommandError::new(
                        "DownloadFailed",
                        "The download does not match the size GameBanana lists. Try again.",
                    ));
                }
                let sha256 = execs_core::hash::sha256_hex(&bytes);
                job.finish()?;
                Ok((bytes, sha256))
            });
        let (bytes, sha256) = match checked {
            Ok(checked) => checked,
            Err(error) => {
                let _ = execs_core::hash::remove_file_force_within(data_dir, &path);
                return Err(error);
            }
        };
        *locked(&self.kept) = Some(KeptDownload {
            key: job.key.clone(),
            root: data_dir.to_path_buf(),
            path,
            size: bytes.len() as u64,
            sha256,
        });
        Ok(bytes)
    }

    pub fn has_kept(&self, key: &str) -> bool {
        locked(&self.kept)
            .as_ref()
            .is_some_and(|kept| kept.key == key)
    }

    /// The finished file for `key`, checked again before every use.
    pub fn kept(&self, key: &str, listed_size: Option<u64>) -> Option<Vec<u8>> {
        let mut slot = locked(&self.kept);
        let kept = slot.as_ref().filter(|kept| {
            kept.key == key && listed_size.is_none_or(|listed| listed == kept.size)
        })?;
        let bytes = read_download(&kept.root, &kept.path).ok().filter(|bytes| {
            bytes.len() as u64 == kept.size && execs_core::hash::sha256_hex(bytes) == kept.sha256
        });
        if bytes.is_none() {
            remove_kept(slot.take());
        }
        bytes
    }

    /// Installed, or unusable: a retry would not want this file.
    pub fn discard(&self) {
        remove_kept(locked(&self.kept).take());
    }

    pub fn discard_for(&self, key: &str) {
        let mut slot = locked(&self.kept);
        if slot.as_ref().is_some_and(|kept| kept.key == key) {
            remove_kept(slot.take());
        }
    }

    /// Drop the file behind a finished install, or say it is still there.
    pub fn settle<T>(&self, key: &str, result: Result<T, CommandError>) -> Result<T, CommandError> {
        match result {
            Ok(done) => {
                self.discard_for(key);
                Ok(done)
            }
            Err(error) => Err(self.explain_kept(key, error)),
        }
    }

    /// A finished download that something kept from being installed is not lost.
    pub fn explain_kept(&self, key: &str, error: CommandError) -> CommandError {
        if !self.has_kept(key) {
            return error;
        }
        match error.code.as_str() {
            "GameRunning" => CommandError::new(
                "DownloadKept",
                "TF2 is open, so nothing was installed. The download is ready: close TF2, then install it again.",
            ),
            "OperationBusy" => CommandError::new(
                "DownloadKept",
                format!("{} The download is ready for then.", error.message),
            ),
            _ => error,
        }
    }
}

fn remove_kept(kept: Option<KeptDownload>) {
    if let Some(kept) = kept {
        let _ = execs_core::hash::remove_file_force_within(&kept.root, &kept.path);
    }
}

fn read_download(data_dir: &Path, path: &Path) -> Result<Vec<u8>, CommandError> {
    execs_core::archive::read_regular_file_bounded_within(data_dir, path, MOD_MAX_BYTES)?
        .ok_or_else(|| CommandError::unknown(execs_core::mods::oversized_mod_message(None)))
}

/// Kept files last one run. Called when execs starts and when it closes.
pub fn clear_kept_files(data_dir: &Path) {
    let _ = execs_core::hash::remove_tree_within(data_dir, &data_dir.join(DOWNLOAD_DIR));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpListener};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    struct DataDir(PathBuf);

    impl DataDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "execs-downloads-{}",
                execs_core::hash::random_token()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn files(&self) -> Vec<PathBuf> {
            std::fs::read_dir(self.0.join(DOWNLOAD_DIR))
                .map(|entries| entries.map(|entry| entry.unwrap().path()).collect())
                .unwrap_or_default()
        }
    }

    impl Drop for DataDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Answers one request with `length` bytes announced and `sent` delivered,
    /// then keeps the connection open until the returned sender is dropped.
    fn serve(length: usize, sent: usize) -> (SocketAddr, mpsc::Sender<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (open, closed) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 4096]).unwrap();
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n");
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&vec![7; sent]);
            let _ = closed.recv_timeout(Duration::from_secs(30));
        });
        (address, open)
    }

    fn start(slot: &DownloadSlot, key: &str) -> Result<RunningDownload, CommandError> {
        tauri::async_runtime::block_on(slot.start(key.into()))
    }

    fn fetch(
        slot: &DownloadSlot,
        job: &RunningDownload,
        data: &DataDir,
        listed: u64,
        address: SocketAddr,
        stall: Duration,
        mut on_bytes: impl FnMut(u64),
    ) -> Result<Vec<u8>, CommandError> {
        slot.fetch(job, &data.0, Some(listed), |path, cancel| {
            crate::net::download_from_test_server(
                address,
                path,
                MOD_MAX_BYTES,
                stall,
                cancel,
                &mut |progress| on_bytes(progress.downloaded),
            )
        })
    }

    fn unreachable_transfer(_: &Path, _: &CancelToken) -> Result<(), String> {
        panic!("a kept file must not be downloaded again")
    }

    const LONG: Duration = Duration::from_secs(30);

    #[test]
    fn cancelling_a_quiet_transfer_leaves_no_file_and_frees_the_slot() {
        let data = DataDir::new();
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 100);
        let (arrived, waiting) = mpsc::channel();
        let canceller = slot.clone();
        let asked = std::thread::spawn(move || {
            waiting.recv().unwrap();
            assert_eq!(
                canceller.cancel("mod/1/3").unwrap_err().code,
                "DownloadFinished",
                "another file's Cancel must not stop this one"
            );
            canceller.cancel("mod/1/2").unwrap();
            Instant::now()
        });
        let error = fetch(&slot, &job, &data, 5000, address, LONG, |_| {
            let _ = arrived.send(());
        })
        .unwrap_err();
        assert!(asked.join().unwrap().elapsed() < Duration::from_secs(5));
        assert_eq!(error.code, "DownloadCancelled");
        assert!(data.files().is_empty());
        assert!(!slot.has_kept("mod/1/2"));

        // The next start waits for the cancelled one instead of failing.
        let next = slot.clone();
        let next = std::thread::spawn(move || start(&next, "mod/9/9").map(|job| job.key.clone()));
        std::thread::sleep(Duration::from_millis(50));
        drop(job);
        assert_eq!(next.join().unwrap().unwrap(), "mod/9/9");
    }

    #[test]
    fn a_cancel_after_the_last_byte_is_too_late_and_keeps_the_file() {
        let data = DataDir::new();
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 5000);
        let bytes = fetch(&slot, &job, &data, 5000, address, LONG, |_| {}).unwrap();
        assert_eq!(bytes, vec![7; 5000]);
        assert_eq!(slot.cancel("mod/1/2").unwrap_err().code, "DownloadFinished");
        assert!(slot.has_kept("mod/1/2"));
        drop(job);
        assert_eq!(slot.cancel("mod/1/2").unwrap_err().code, "DownloadFinished");
    }

    #[test]
    fn a_second_download_is_refused_while_one_runs() {
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let error = start(&slot, "mod/3/4").err().unwrap();
        assert_eq!(error.code, "DownloadBusy");
        // The refusal must not take the running one's Cancel away.
        slot.cancel("mod/1/2").unwrap();
        drop(job);
        start(&slot, "mod/3/4").unwrap();
    }

    fn look(slot: &DownloadSlot, key: &str) -> Result<Look<&'static str>, CommandError> {
        tauri::async_runtime::block_on(slot.start_look(key.into(), || None))
    }

    fn job(look: Result<Look<&'static str>, CommandError>) -> RunningDownload {
        match look {
            Ok(Look::Download(job)) => job,
            Ok(Look::Known(_)) => panic!("nothing was known"),
            Err(error) => panic!("{error}"),
        }
    }

    fn until_waiting(slot: &DownloadSlot, key: &str) {
        let until = Instant::now() + LONG;
        while !locked(&slot.line).waiting.iter().any(|w| w.key == key) {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn the_last_look_asked_for_wins() {
        let slot = DownloadSlot::default();
        let first = job(look(&slot, "budhud"));
        std::thread::scope(|threads| {
            let second = threads.spawn(|| look(&slot, "flawhud").err().unwrap().code);
            until_waiting(&slot, "flawhud");
            assert!(first.cancel_token().is_cancelled());
            let third = threads.spawn(|| job(look(&slot, "rayshud")).key.clone());
            until_waiting(&slot, "rayshud");
            // One that needs no download answers without waiting for anyone.
            let known = slot.start_look("m0rehud".into(), || Some("m0rehud"));
            let known = tauri::async_runtime::block_on(known).unwrap();
            assert!(matches!(known, Look::Known("m0rehud")));
            let last = threads.spawn(|| job(look(&slot, "toonhud")).key.clone());
            until_waiting(&slot, "toonhud");
            drop(first);
            assert_eq!(second.join().unwrap(), CANCELLED_CODE);
            assert!(third.join().is_err());
            assert_eq!(last.join().unwrap(), "toonhud");
        });
        assert!(locked(&slot.line).waiting.is_empty());
    }

    #[test]
    fn an_install_stops_other_looks_and_waits_for_its_own() {
        let slot = DownloadSlot::default();
        let shown = job(look(&slot, "budhud"));
        std::thread::scope(|threads| {
            let install = threads.spawn(|| start(&slot, "budhud"));
            until_waiting(&slot, "budhud");
            assert!(!shown.cancel_token().is_cancelled());
            assert_eq!(look(&slot, "flawhud").err().unwrap().code, "DownloadBusy");
            shown.finish().unwrap();
            drop(shown);
            let install = install.join().unwrap().unwrap();
            assert_eq!(look(&slot, "flawhud").err().unwrap().code, "DownloadBusy");
            drop(install);

            let other = job(look(&slot, "flawhud"));
            let install = threads.spawn(|| start(&slot, "budhud").map(|job| job.key.clone()));
            until_waiting(&slot, "budhud");
            assert!(other.cancel_token().is_cancelled());
            drop(other);
            assert_eq!(install.join().unwrap().unwrap(), "budhud");
        });
    }

    #[test]
    fn a_download_that_is_still_waiting_can_be_cancelled() {
        let slot = DownloadSlot::default();
        let first = job(look(&slot, "budhud"));
        std::thread::scope(|threads| {
            let second = threads.spawn(|| look(&slot, "flawhud").err().unwrap().code);
            until_waiting(&slot, "flawhud");
            slot.cancel("flawhud").unwrap();
            assert_eq!(slot.cancel("rayshud").unwrap_err().code, "DownloadFinished");
            drop(first);
            assert_eq!(second.join().unwrap(), CANCELLED_CODE);
        });
    }

    #[test]
    fn a_stalled_transfer_ends_by_itself_and_can_be_retried() {
        let data = DataDir::new();
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 100);
        let error = fetch(
            &slot,
            &job,
            &data,
            5000,
            address,
            Duration::from_secs(1),
            |_| {},
        )
        .unwrap_err();
        assert_eq!(error.code, "DownloadFailed");
        assert_eq!(
            error.message,
            "GameBanana stopped sending the file. Check your connection, then try again."
        );
        assert!(data.files().is_empty());
        drop(job);

        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 5000);
        fetch(&slot, &job, &data, 5000, address, LONG, |_| {}).unwrap();
    }

    #[test]
    fn a_file_of_another_size_than_listed_is_refused() {
        let data = DataDir::new();
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 5000);
        let error = fetch(&slot, &job, &data, 5001, address, LONG, |_| {}).unwrap_err();
        assert_eq!(error.code, "DownloadFailed");
        assert!(data.files().is_empty());
        assert!(!slot.has_kept("mod/1/2"));
    }

    #[test]
    fn a_kept_file_serves_retries_only_while_it_is_unchanged() {
        let data = DataDir::new();
        let slot = DownloadSlot::default();
        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 5000);
        fetch(&slot, &job, &data, 5000, address, LONG, |_| {}).unwrap();
        drop(job);

        let refused = CommandError::from(execs_core::WriteLockError::GameRunning);
        assert_eq!(
            slot.explain_kept("mod/1/2", refused.clone()).code,
            "DownloadKept"
        );
        assert_eq!(slot.explain_kept("mod/3/4", refused).code, "GameRunning");

        let job = start(&slot, "mod/1/2").unwrap();
        let again = slot
            .fetch(&job, &data.0, Some(5000), unreachable_transfer)
            .unwrap();
        assert_eq!(again, vec![7; 5000]);
        drop(job);

        // Same length, one byte different.
        let kept = data.files().remove(0);
        let mut bytes = again;
        bytes[10] = 8;
        std::fs::write(&kept, &bytes).unwrap();
        assert!(slot.kept("mod/1/2", Some(5000)).is_none());
        assert!(!slot.has_kept("mod/1/2"));
        assert!(data.files().is_empty());

        let job = start(&slot, "mod/1/2").unwrap();
        let (address, _open) = serve(5000, 5000);
        fetch(&slot, &job, &data, 5000, address, LONG, |_| {}).unwrap();
        slot.discard_for("mod/3/4");
        assert!(slot.has_kept("mod/1/2"));
        slot.discard_for("mod/1/2");
        assert!(data.files().is_empty());
    }

    #[test]
    fn only_the_newest_file_is_kept_and_none_outlive_the_run() {
        let data = DataDir::new();
        std::fs::write(data.0.join("settings.json"), "{}").unwrap();
        let slot = DownloadSlot::default();
        for key in ["mod/1/2", "mod/3/4"] {
            let job = start(&slot, key).unwrap();
            let (address, _open) = serve(5000, 5000);
            fetch(&slot, &job, &data, 5000, address, LONG, |_| {}).unwrap();
        }
        assert!(!slot.has_kept("mod/1/2"));
        assert_eq!(data.files().len(), 1);
        clear_kept_files(&data.0);
        assert!(data.files().is_empty());
        assert!(data.0.join("settings.json").exists());
    }
}
