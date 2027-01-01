//! Fetch one large GameBanana file from the same vetted cache server.

use super::{
    transfer_one_to, BodySink, Client, ProgressReporter, Response, TransferFailure, TransferState,
    CANCELLED, MIB,
};
use curl::easy::{Easy, List};
use std::cell::Cell;
use std::io::{Seek, SeekFrom, Write};
use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::{Duration, Instant};

pub(super) const MIN_SIZE: u64 = 2 * MIB;
const CONNECTIONS: u64 = 4;
const RESUME_AFTER: Duration = Duration::from_secs(12);

enum Update {
    StartRest(String, SyncSender<Update>),
    Bytes(u64, Vec<u8>),
    Unsupported,
    Done(Result<Response, TransferFailure>),
}

pub(super) struct Part<'a> {
    start: u64,
    end: u64,
    size: u64,
    tag: Option<String>,
    sender: SyncSender<Update>,
    stop: &'a AtomicBool,
    last_chunk: Cell<Option<Instant>>,
    resumed: bool,
}

impl Part<'_> {
    pub(super) fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    pub(super) fn keep_going(&self) -> bool {
        !self.stopped()
            && self
                .last_chunk
                .get()
                .is_none_or(|t| t.elapsed() < RESUME_AFTER)
    }

    /// Reopen a dropped or silent range once, keeping only bytes whose version
    /// and position were checked. Never repeat a status error or a cancellation.
    pub(super) fn remainder(&self, state: &TransferState, err: &curl::Error) -> Option<Self> {
        if self.resumed
            || self.stopped()
            || state.status != Some(206)
            || state.written == 0
            || self.start + state.written >= self.end
            || !self.matches(state)
            || !(err.is_partial_file()
                || err.is_recv_error()
                || err.is_http2_stream_error()
                || err.is_operation_timedout()
                || err.is_aborted_by_callback())
        {
            return None;
        }
        Some(Self {
            start: self.start + state.written,
            end: self.end,
            size: self.size,
            tag: state.etag.clone(),
            sender: self.sender.clone(),
            stop: self.stop,
            last_chunk: Cell::new(None),
            resumed: true,
        })
    }

    pub(super) fn request(&self, easy: &mut Easy) -> Result<(), curl::Error> {
        easy.range(&format!("{}-{}", self.start, self.end - 1))?;
        if let Some(tag) = &self.tag {
            let mut headers = List::new();
            headers.append(&format!("If-Range: {tag}"))?;
            easy.http_headers(headers)?;
        }
        Ok(())
    }

    fn matches(&self, state: &TransferState) -> bool {
        let Some(tag) = state.etag.as_deref() else {
            return false;
        };
        // Only a strong, single, quoted entity tag can go back into If-Range.
        let Some(value) = tag.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
            return false;
        };
        let expected = format!("bytes {}-{}/{}", self.start, self.end - 1, self.size);
        !value.is_empty()
            && value.bytes().all(|b| b.is_ascii_graphic() && b != b'"')
            && self.tag.as_deref().is_none_or(|prior| prior == tag)
            && state.content_range.as_deref() == Some(&expected)
            && state.content_length == Some(self.end - self.start)
    }

    pub(super) fn write(&self, state: &mut TransferState, chunk: &[u8]) -> bool {
        if self.stopped() {
            return false;
        }
        let limit = match state.status {
            // A server ignoring the first Range already sent the whole file.
            Some(200) if self.start == 0 => self.size,
            Some(206) => {
                if state.written == 0 {
                    if !self.matches(state) {
                        let _ = self.sender.send(Update::Unsupported);
                        return false;
                    }
                    if self.start == 0 {
                        let tag = state.etag.clone().expect("checked above");
                        if self
                            .sender
                            .send(Update::StartRest(tag, self.sender.clone()))
                            .is_err()
                        {
                            return false;
                        }
                    }
                }
                if !self.resumed {
                    self.last_chunk.set(Some(Instant::now()));
                }
                self.end - self.start
            }
            Some(200) => {
                let _ = self.sender.send(Update::Unsupported);
                return false;
            }
            _ => return false,
        };
        if state.written + chunk.len() as u64 > limit {
            state.abort_reason = Some("The server sent more bytes than requested.".into());
            return false;
        }
        self.sender
            .send(Update::Bytes(self.start + state.written, chunk.to_vec()))
            .is_ok()
    }
}

/// Only the first request runs until the server confirms the range and file
/// version. None means discard the partial result and try one ordinary GET.
pub(super) fn download(
    client: &Client,
    url: &reqwest::Url,
    address: SocketAddr,
    deadline: Instant,
    path: &Path,
    size: u64,
    mut progress: Option<&mut ProgressReporter<'_>>,
) -> Result<Option<Response>, TransferFailure> {
    let mut file = std::fs::File::create_new(path).map_err(write_error)?;
    let stop = AtomicBool::new(false);
    let result = std::thread::scope(|scope| {
        // One writer owns the temporary file. Bound the queued data even on slow disks.
        let (sender, receiver) = sync_channel(8);
        let start = |index: u64, tag, sender| {
            let part = Part {
                start: size * index / CONNECTIONS,
                end: size * (index + 1) / CONNECTIONS,
                size,
                tag,
                sender,
                stop: &stop,
                last_chunk: Cell::new(None),
                resumed: false,
            };
            std::thread::Builder::new()
                .spawn_scoped(scope, move || {
                    let done = transfer_one_to(
                        client,
                        url,
                        address,
                        deadline,
                        size,
                        BodySink::Range(&part),
                        None,
                    );
                    let _ = part.sender.send(Update::Done(done));
                })
                .map_err(|err| TransferFailure::fatal(err.to_string()))?;
            Ok::<_, TransferFailure>(())
        };
        let run = || {
            start(0, None, sender)?;
            let mut pending = 1;
            let mut written = 0;
            loop {
                if client.is_cancelled() {
                    return Err(TransferFailure::fatal(CANCELLED));
                }
                match receiver
                    .recv()
                    .map_err(|err| TransferFailure::fatal(err.to_string()))?
                {
                    Update::StartRest(tag, sender) => {
                        for index in 1..CONNECTIONS {
                            start(index, Some(tag.clone()), sender.clone())?;
                            pending += 1;
                        }
                    }
                    Update::Bytes(offset, bytes) => {
                        file.seek(SeekFrom::Start(offset)).map_err(write_error)?;
                        file.write_all(&bytes).map_err(write_error)?;
                        written += bytes.len() as u64;
                        if written < size {
                            if let Some(report) = progress.as_deref_mut() {
                                report.report(written, Some(size), false);
                            }
                        }
                    }
                    Update::Unsupported => return Ok(None),
                    Update::Done(response) => {
                        let response = response?;
                        if response.status.as_u16() == 416 {
                            return Ok(None);
                        }
                        if !response.status.is_success() {
                            return Ok(Some(response));
                        }
                        pending -= 1;
                        if pending == 0 {
                            if written != size {
                                return Err(TransferFailure::fatal(
                                    "The download was incomplete. Try again.",
                                ));
                            }
                            file.flush().map_err(write_error)?;
                            if let Some(report) = progress.as_deref_mut() {
                                report.report(size, Some(size), true);
                            }
                            return Ok(Some(response));
                        }
                    }
                }
            }
        };
        let result = run();
        stop.store(true, Ordering::Relaxed);
        result
    });
    drop(file);
    if !matches!(&result, Ok(Some(response)) if response.status.is_success()) {
        let _ = std::fs::remove_file(path);
    }
    result
}

fn write_error(err: std::io::Error) -> TransferFailure {
    let message = err.to_string();
    TransferFailure::fatal(if execs_core::disk_space::is_disk_full_error(&message) {
        execs_core::disk_space::disk_full_message(&message)
    } else {
        format!("Could not write the downloaded file ({message}).")
    })
}
