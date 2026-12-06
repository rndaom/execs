//! Bounded, extraction-only RAR adapter. UnRAR receives a private copy of the
//! archive and runs TEST, never EXTRACT: member paths never reach the filesystem.
//! Raw headers are checked first because native processing can consume service
//! records without returning them through RARReadHeaderEx. The vendored DLL is
//! built never to use a Quick Open header cache (`dll.cpp`), so the headers it
//! decodes are the same raw headers checked here.
//!
//! UnRAR source code may be used in any software to handle RAR archives without
//! limitations free of charge, but cannot be used to develop RAR (WinRAR)
//! compatible archiver and to re-create RAR compression algorithm, which is
//! proprietary. Distribution of modified UnRAR source code in separate form or
//! as a part of other software is permitted, provided that full text of this
//! paragraph, starting from "UnRAR source code" words, is included in license,
//! or in documentation if license is not available, and in source code comments
//! of resulting package.

use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use unrar_ng_sys as ffi;

use super::{keep_entry, ArchiveLimits, MIB};
use crate::profile::{portable_path_key, ProfileError};

const MAGIC4: &[u8] = b"Rar!\x1a\x07\x00";
const MAGIC5: &[u8] = b"Rar!\x1a\x07\x01\x00";
const MAX_DICTIONARY: u64 = 128 * MIB;
const MAX_METADATA: usize = 16 * 1024 * 1024;
/// Archive-level service records WinRAR adds on its own: the Quick Open header
/// cache, an archive comment and a recovery record. None of them is a member,
/// and native member processing skips them. Anything else (NTFS streams,
/// ACLs, unknown records) is still refused.
const SKIPPED_SERVICES: [&[u8]; 3] = [b"QO", b"CMT", b"RR"];
// UnRAR has process-global error state. Keep calls serialized, including close.
static DECODER: Mutex<()> = Mutex::new(());

fn invalid() -> ProfileError {
    ProfileError::Io("That RAR archive has malformed or truncated headers.".into())
}

fn unsupported(reason: &str) -> ProfileError {
    ProfileError::Io(format!(
        "That RAR archive {reason}. Extract it first, then import the extracted folder."
    ))
}

#[derive(Debug)]
struct Member {
    name: String,
    size: u64,
    packed: u64,
    directory: bool,
}

struct Parser<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Parser<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8], ProfileError> {
        let end = self.at.checked_add(len).ok_or_else(invalid)?;
        let out = self.bytes.get(self.at..end).ok_or_else(invalid)?;
        self.at = end;
        Ok(out)
    }

    fn byte(&mut self) -> Result<u8, ProfileError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, ProfileError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }

    fn u32(&mut self) -> Result<u32, ProfileError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn vint(&mut self) -> Result<u64, ProfileError> {
        let mut value = 0u64;
        for shift in (0..=63).step_by(7) {
            let byte = self.byte()?;
            if shift == 63 && byte > 1 {
                return Err(invalid());
            }
            value |= u64::from(byte & 127) << shift;
            if byte & 128 == 0 {
                return Ok(value);
            }
        }
        Err(invalid())
    }

    fn length(&mut self) -> Result<usize, ProfileError> {
        usize::try_from(self.vint()?).map_err(|_| invalid())
    }
}

fn name(bytes: &[u8]) -> Result<String, ProfileError> {
    // Native fixed-size headers can truncate names; do not accept that alias.
    if bytes.is_empty() || bytes.len() >= 1024 || bytes.contains(&0) {
        return Err(unsupported("has an unsupported file name"));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| unsupported("has a file name in an unsupported encoding"))?;
    // Validate before native normalization can replace a colon or backslash.
    keep_entry(text)?;
    if text.contains(':') {
        return Err(unsupported("contains an unsafe file name"));
    }
    Ok(text.replace('\\', "/"))
}

fn dictionary(bytes: u64) -> Result<(), ProfileError> {
    if bytes > MAX_DICTIONARY {
        return Err(unsupported("requests a dictionary larger than 128 MiB"));
    }
    Ok(())
}

fn preflight_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    limits: ArchiveLimits,
) -> Result<Vec<Member>, ProfileError> {
    reader.seek(SeekFrom::Start(0)).map_err(|_| invalid())?;
    let magic_len = usize::try_from(file_len.min(MAGIC5.len() as u64)).unwrap_or(MAGIC5.len());
    if magic_len < MAGIC4.len() {
        return Err(invalid());
    }
    let mut magic = [0u8; 8];
    reader
        .read_exact(&mut magic[..magic_len])
        .map_err(|_| invalid())?;
    let members = if magic[..magic_len].starts_with(MAGIC5) {
        headers5_reader(reader, file_len, limits)?
    } else if magic[..magic_len].starts_with(MAGIC4) {
        headers4_reader(reader, file_len, limits)?
    } else {
        return Err(invalid());
    };
    let mut total = 0u64;
    let mut seen = std::collections::HashSet::new();
    for member in &members {
        // Include discarded junk: solid decoding still needs its bytes.
        if member.size > limits.max_entry_bytes {
            return Err(limits.entry_too_big(&member.name));
        }
        total = total
            .checked_add(member.size)
            .ok_or_else(|| limits.total_too_big())?;
        if total > limits.max_total_bytes {
            return Err(limits.total_too_big());
        }
        if !member.directory {
            if let Some(rel) = keep_entry(&member.name)? {
                if !seen.insert(portable_path_key(&rel)?) {
                    return Err(unsupported("contains colliding file paths"));
                }
            }
        }
    }
    Ok(members)
}

#[cfg(test)]
fn preflight(bytes: &[u8], limits: ArchiveLimits) -> Result<Vec<Member>, ProfileError> {
    let mut cursor = Cursor::new(bytes);
    preflight_reader(&mut cursor, bytes.len() as u64, limits)
}

fn headers4_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    limits: ArchiveLimits,
) -> Result<Vec<Member>, ProfileError> {
    let mut at = MAGIC4.len() as u64;
    let mut metadata = 0usize;
    let mut members = Vec::new();
    let mut main = false;
    while at < file_len {
        reader.seek(SeekFrom::Start(at)).map_err(|_| invalid())?;
        if file_len - at < 7 {
            return Err(invalid());
        }
        let mut prefix_bytes = [0u8; 7];
        reader
            .read_exact(&mut prefix_bytes)
            .map_err(|_| invalid())?;
        let mut prefix = Parser {
            bytes: &prefix_bytes,
            at: 0,
        };
        let crc = prefix.u16()?;
        let kind = prefix.byte()?;
        let flags = prefix.u16()?;
        let size = usize::from(prefix.u16()?);
        if size < 7 {
            return Err(invalid());
        }
        let end = at.checked_add(size as u64).ok_or_else(invalid)?;
        if end > file_len {
            return Err(invalid());
        }
        metadata = metadata.checked_add(size).ok_or_else(invalid)?;
        if metadata > MAX_METADATA {
            return Err(unsupported("has too much header metadata"));
        }
        let mut header = vec![0u8; size];
        header[..7].copy_from_slice(&prefix_bytes);
        if size > 7 {
            reader.read_exact(&mut header[7..]).map_err(|_| invalid())?;
        }
        if crc32fast::hash(&header[2..]) as u16 != crc {
            return Err(invalid());
        }
        let mut p = Parser {
            bytes: &header,
            at: 7,
        };
        let mut packed = if flags & 0x8000 != 0 {
            u64::from(p.u32()?)
        } else {
            0
        };
        match kind {
            0x73 if !main && members.is_empty() => {
                main = true;
                if flags & 1 != 0 {
                    return Err(unsupported("is split across multiple volumes"));
                }
                if flags & 0x80 != 0 {
                    return Err(unsupported("is password protected"));
                }
                if flags & 2 != 0 {
                    return Err(unsupported("contains a legacy embedded comment"));
                }
            }
            0x74 if main => {
                if flags & 0x8000 == 0 {
                    return Err(invalid());
                }
                if flags & 3 != 0 {
                    return Err(unsupported("is split across multiple volumes"));
                }
                if flags & 4 != 0 {
                    return Err(unsupported("is password protected"));
                }
                if flags & 8 != 0 {
                    return Err(unsupported("contains a legacy embedded comment"));
                }
                let mut unpacked = u64::from(p.u32()?);
                let os = p.byte()?;
                p.take(8)?; // CRC32 and DOS time.
                let version = p.byte()?;
                let method = p.byte()?;
                let name_len = usize::from(p.u16()?);
                let attr = p.u32()?;
                if flags & 0x100 != 0 {
                    packed |= u64::from(p.u32()?) << 32;
                    unpacked |= u64::from(p.u32()?) << 32;
                }
                if unpacked == u64::MAX
                    || !(15..=29).contains(&version)
                    || !(0x30..=0x35).contains(&method)
                {
                    return Err(unsupported("uses unsupported compression settings"));
                }
                let raw_name = p.take(name_len)?;
                if flags & 0x200 != 0 && raw_name.contains(&0) {
                    return Err(unsupported("uses legacy encoded Unicode names"));
                }
                let directory = flags & 0xe0 == 0xe0;
                if os == 3
                    && attr & 0xf000 != 0
                    && attr & 0xf000 != 0x8000
                    && attr & 0xf000 != 0x4000
                {
                    return Err(unsupported("contains links or special files"));
                }
                members.push(Member {
                    name: name(raw_name)?,
                    size: unpacked,
                    packed,
                    directory,
                });
            }
            0x7a if main => {
                p.take(4)?; // Unpacked size.
                p.byte()?; // Host OS.
                p.take(8)?; // CRC32 and DOS time.
                p.take(2)?; // Version and method.
                let name_len = usize::from(p.u16()?);
                p.take(4)?; // Attributes.
                if flags & 0x100 != 0 {
                    packed |= u64::from(p.u32()?) << 32;
                    p.take(4)?;
                }
                if flags & 4 != 0 || !SKIPPED_SERVICES.contains(&p.take(name_len)?) {
                    return Err(unsupported("contains unsupported service records"));
                }
            }
            0x7b if main => {
                if flags & 1 != 0 {
                    return Err(unsupported("is split across multiple volumes"));
                }
                if end != file_len {
                    return Err(invalid());
                }
                break;
            }
            _ => return Err(unsupported("contains unsupported service records")),
        }
        if members.len() > limits.max_entries {
            return Err(limits.too_many());
        }
        at = end.checked_add(packed).ok_or_else(invalid)?;
        if at > file_len {
            return Err(invalid());
        }
    }
    if !main {
        return Err(invalid());
    }
    Ok(members)
}

fn headers5_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    limits: ArchiveLimits,
) -> Result<Vec<Member>, ProfileError> {
    let mut at = MAGIC5.len() as u64;
    let mut metadata = 0usize;
    let mut members = Vec::new();
    let mut main = false;
    let mut ended = false;
    while at < file_len {
        reader.seek(SeekFrom::Start(at)).map_err(|_| invalid())?;
        let head_len = usize::try_from((file_len - at).min(11)).unwrap_or(11);
        if head_len < 5 {
            return Err(invalid());
        }
        let mut head_buf = [0u8; 11];
        reader
            .read_exact(&mut head_buf[..head_len])
            .map_err(|_| invalid())?;
        let mut prefix = Parser {
            bytes: &head_buf[..head_len],
            at: 0,
        };
        let crc = prefix.u32()?;
        let size = prefix.length()?;
        if size > 2 * 1024 * 1024 || prefix.at > 7 {
            return Err(invalid());
        }
        let header_len = prefix.at.checked_add(size).ok_or_else(invalid)?;
        let end = at.checked_add(header_len as u64).ok_or_else(invalid)?;
        if end > file_len {
            return Err(invalid());
        }
        metadata = metadata.checked_add(header_len).ok_or_else(invalid)?;
        if metadata > MAX_METADATA {
            return Err(unsupported("has too much header metadata"));
        }
        let mut header = vec![0u8; header_len];
        reader.seek(SeekFrom::Start(at)).map_err(|_| invalid())?;
        reader.read_exact(&mut header).map_err(|_| invalid())?;
        if crc32fast::hash(&header[4..]) != crc {
            return Err(invalid());
        }
        let mut p = Parser {
            bytes: &header,
            at: prefix.at,
        };
        let kind = p.vint()?;
        let flags = p.vint()?;
        if flags & 0x18 != 0 {
            return Err(unsupported("is split across multiple volumes"));
        }
        let extra = if flags & 1 != 0 { p.length()? } else { 0 };
        let packed = if flags & 2 != 0 { p.vint()? } else { 0 };
        let extra_start = header.len().checked_sub(extra).ok_or_else(invalid)?;
        if extra_start < p.at {
            return Err(invalid());
        }
        p.bytes = &header[..extra_start];
        match kind {
            1 if !main && members.is_empty() => {
                main = true;
                let main_flags = p.vint()?;
                if main_flags & 3 != 0 {
                    return Err(unsupported("is split across multiple volumes"));
                }
                if packed != 0 {
                    return Err(invalid());
                }
            }
            2 if main => {
                let file_flags = p.vint()?;
                let size = p.vint()?;
                let attr = p.vint()?;
                if file_flags & 8 != 0 {
                    return Err(unsupported("does not declare its expanded size"));
                }
                if file_flags & 2 != 0 {
                    p.take(4)?;
                }
                if file_flags & 4 != 0 {
                    p.take(4)?;
                }
                let comp = p.vint()?;
                if comp & 63 != 0 || (comp >> 7) & 7 > 5 {
                    return Err(unsupported("uses unsupported compression settings"));
                }
                dictionary(
                    0x20000u64
                        .checked_shl(((comp >> 10) & 15) as u32)
                        .ok_or_else(invalid)?,
                )?;
                let os = p.vint()?;
                if os > 1
                    || (os == 1
                        && attr & 0xf000 != 0
                        && attr & 0xf000 != 0x8000
                        && attr & 0xf000 != 0x4000)
                {
                    return Err(unsupported("contains links or special files"));
                }
                let len = p.length()?;
                let name = name(p.take(len)?)?;
                members.push(Member {
                    name,
                    size,
                    packed,
                    directory: file_flags & 1 != 0,
                });
            }
            3 if main => {
                // Same layout as a file header; only the name matters here.
                let service_flags = p.vint()?;
                p.vint()?; // Unpacked size.
                p.vint()?; // Attributes.
                if service_flags & 2 != 0 {
                    p.take(4)?;
                }
                if service_flags & 4 != 0 {
                    p.take(4)?;
                }
                p.vint()?; // Compression information.
                p.vint()?; // Host OS.
                let len = p.length()?;
                if !SKIPPED_SERVICES.contains(&p.take(len)?) {
                    return Err(unsupported("contains unsupported service records"));
                }
            }
            4 => return Err(unsupported("is password protected")),
            5 if main => {
                if p.vint()? & 1 != 0 {
                    return Err(unsupported("is split across multiple volumes"));
                }
                if end != file_len || packed != 0 {
                    return Err(invalid());
                }
                ended = true;
            }
            _ => return Err(unsupported("contains unsupported service records")),
        }
        let mut extras = Parser {
            bytes: &header[extra_start..],
            at: 0,
        };
        while extras.at < extras.bytes.len() {
            let len = extras.length()?;
            let mut field = Parser {
                bytes: extras.take(len)?,
                at: 0,
            };
            let kind_extra = field.vint()?;
            // A Quick Open locator in the main header (kind 1, extra 1) is
            // accepted: the vendored DLL never reads the cache it points to.
            if matches!(kind, 2 | 3) && kind_extra == 1 {
                return Err(unsupported("is password protected"));
            }
            if kind == 2 && matches!(kind_extra, 4 | 5 | 7) {
                return Err(unsupported(
                    "contains file versions, links or alternate streams",
                ));
            }
        }
        if members.len() > limits.max_entries {
            return Err(limits.too_many());
        }
        at = end.checked_add(packed).ok_or_else(invalid)?;
        if at > file_len {
            return Err(invalid());
        }
    }
    if !main || !ended {
        return Err(invalid());
    }
    Ok(members)
}

enum OutputSink {
    Memory(Vec<u8>),
    File(Option<std::io::BufWriter<File>>),
}

struct Output {
    sink: OutputSink,
    remaining: u64,
    total: u64,
    failed: bool,
    keep: bool,
    io_error: Option<String>,
}

fn map_rar_write_error(msg: &str) -> ProfileError {
    if crate::disk_space::is_disk_full_error(msg) {
        ProfileError::Io(crate::disk_space::disk_full_message(msg))
    } else {
        ProfileError::Io(format!("Could not extract archive entry ({msg})."))
    }
}

extern "C" fn callback(
    msg: ffi::UINT,
    user: ffi::LPARAM,
    data: ffi::LPARAM,
    len: ffi::LPARAM,
) -> i32 {
    // Every callback runs synchronously inside one native call while Output is
    // exclusively borrowed and stationary. No pointer survives that call.
    let output = unsafe { &mut *(user as *mut Output) };
    if msg != ffi::UCM_PROCESSDATA || len < 0 || (len > 0 && data == 0) {
        output.failed = true;
        return -1; // Never supply passwords, volumes or dictionary overrides.
    }
    let count = len as u64;
    if count > output.remaining || count > output.total {
        output.failed = true;
        return -1;
    }
    if output.keep && count != 0 {
        let Ok(count) = usize::try_from(count) else {
            output.failed = true;
            return -1;
        };
        let bytes = unsafe { std::slice::from_raw_parts(data as *const u8, count) };
        match &mut output.sink {
            OutputSink::Memory(buf) => {
                if buf.try_reserve(count).is_err() {
                    output.failed = true;
                    return -1;
                }
                buf.extend_from_slice(bytes);
            }
            OutputSink::File(Some(writer)) => {
                if let Err(err) = writer.write_all(bytes) {
                    output.failed = true;
                    output.io_error = Some(err.to_string());
                    return -1;
                }
            }
            OutputSink::File(None) => {
                output.failed = true;
                return -1;
            }
        }
    }
    output.remaining -= count;
    output.total -= count;
    1
}

struct Handle(*const ffi::Handle);
impl Drop for Handle {
    fn drop(&mut self) {
        // Created by RAROpenArchiveEx and closed exactly once before temp cleanup.
        unsafe {
            ffi::RARCloseArchive(self.0);
        }
    }
}

fn native_name(header: &ffi::HeaderDataEx) -> Result<String, ProfileError> {
    let wide = header.filename_w; // Packed fields must be copied before borrowing.
    let end = wide.iter().position(|c| *c == 0).ok_or_else(invalid)?;
    #[cfg(windows)]
    let text = String::from_utf16(&wide[..end]).map_err(|_| invalid())?;
    #[cfg(not(windows))]
    let text = wide[..end]
        .iter()
        .map(|c| char::from_u32(*c as u32).ok_or_else(invalid))
        .collect::<Result<String, _>>()?;
    Ok(text.replace('\\', "/"))
}

trait RarTarget {
    fn prepare_member(&mut self, rel: &str, output: &mut Output) -> Result<bool, ProfileError>;
    fn finish_member(
        &mut self,
        rel: &str,
        output: &mut Output,
        succeeded: bool,
    ) -> Result<(), ProfileError>;
}

struct MemoryTarget {
    result: Vec<(String, Vec<u8>)>,
}

impl RarTarget for MemoryTarget {
    fn prepare_member(&mut self, _rel: &str, output: &mut Output) -> Result<bool, ProfileError> {
        if let OutputSink::Memory(buf) = &mut output.sink {
            buf.clear();
        }
        Ok(true)
    }

    fn finish_member(
        &mut self,
        rel: &str,
        output: &mut Output,
        succeeded: bool,
    ) -> Result<(), ProfileError> {
        if !succeeded {
            return Ok(());
        }
        if let OutputSink::Memory(buf) = &mut output.sink {
            self.result.push((rel.to_string(), std::mem::take(buf)));
        }
        Ok(())
    }
}

struct FileTarget<'a> {
    out_dir: &'a Path,
    keep_member: &'a dyn Fn(&str) -> bool,
    next_idx: usize,
    active_path: Option<PathBuf>,
    result: Vec<(String, PathBuf)>,
}

impl<'a> FileTarget<'a> {
    fn clear_active_file(&mut self, output: &mut Output) {
        if let OutputSink::File(writer) = &mut output.sink {
            writer.take();
        }
        if let Some(dest) = self.active_path.take() {
            let _ = fs::remove_file(dest);
        }
    }
}

impl Drop for FileTarget<'_> {
    fn drop(&mut self) {
        if let Some(dest) = self.active_path.take() {
            let _ = fs::remove_file(dest);
        }
    }
}

impl RarTarget for FileTarget<'_> {
    fn prepare_member(&mut self, rel: &str, output: &mut Output) -> Result<bool, ProfileError> {
        if let OutputSink::File(writer) = &mut output.sink {
            writer.take();
        }
        if !(self.keep_member)(rel) {
            return Ok(false);
        }
        let dest = self.out_dir.join(format!("{}.bin", self.next_idx));
        self.next_idx += 1;
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
            .map_err(|err| map_rar_write_error(&err.to_string()))?;
        output.sink = OutputSink::File(Some(std::io::BufWriter::with_capacity(64 * 1024, file)));
        self.active_path = Some(dest);
        Ok(true)
    }

    fn finish_member(
        &mut self,
        rel: &str,
        output: &mut Output,
        succeeded: bool,
    ) -> Result<(), ProfileError> {
        let writer = match &mut output.sink {
            OutputSink::File(slot) => slot.take(),
            OutputSink::Memory(_) => None,
        };
        let Some(dest) = self.active_path.take() else {
            return Ok(());
        };
        if !succeeded {
            drop(writer);
            let _ = fs::remove_file(dest);
            return Ok(());
        }
        if let Some(mut writer) = writer {
            if let Err(err) = writer.flush() {
                drop(writer);
                let _ = fs::remove_file(dest);
                return Err(map_rar_write_error(&err.to_string()));
            }
        }
        self.result.push((rel.to_string(), dest));
        Ok(())
    }
}

fn decode_rar_file(
    archive_path: &Path,
    members: &[Member],
    limits: ArchiveLimits,
    sink: OutputSink,
    target: &mut impl RarTarget,
) -> Result<(), ProfileError> {
    let _guard = DECODER
        .lock()
        .map_err(|_| unsupported("could not acquire the decoder"))?;
    #[cfg(windows)]
    let path_native: Vec<u16> = {
        use std::os::windows::ffi::OsStrExt;
        archive_path
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect()
    };
    #[cfg(not(windows))]
    let path_native = {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::CString::new(archive_path.as_os_str().as_bytes()).map_err(|_| invalid())?
    };
    let mut output = Output {
        sink,
        remaining: 0,
        total: limits.max_total_bytes,
        failed: false,
        keep: false,
        io_error: None,
    };
    let mut open = ffi::OpenArchiveDataEx::new(path_native.as_ptr(), ffi::RAR_OM_EXTRACT);
    open.callback = Some(callback);
    open.user_data = (&mut output as *mut Output) as ffi::LPARAM;
    // Native writes only to the explicitly writable packed structs; its API
    // uses const pointers in Rust despite the C signature being mutable.
    let ptr = unsafe { ffi::RAROpenArchiveEx(&raw mut open) };
    if ptr.is_null() {
        return Err(unsupported("could not be opened"));
    }
    let handle = Handle(ptr);
    if open.open_result != 0
        || output.failed
        || open.flags & (ffi::ROADF_VOLUME | ffi::ROADF_ENCHEADERS) != 0
    {
        return Err(unsupported("is damaged, encrypted or split across volumes"));
    }
    for member in members {
        let mut header = ffi::HeaderDataEx::default();
        if unsafe { ffi::RARReadHeaderEx(handle.0, &raw mut header) } != 0 {
            return Err(invalid());
        }
        let size = u64::from(header.unp_size) | u64::from(header.unp_size_high) << 32;
        let packed = u64::from(header.pack_size) | u64::from(header.pack_size_high) << 32;
        dictionary(u64::from(header.dict_size) * 1024)?;
        if size != member.size
            || packed != member.packed
            || native_name(&header)? != member.name
            || header.flags & (ffi::RHDF_SPLITBEFORE | ffi::RHDF_SPLITAFTER | ffi::RHDF_ENCRYPTED)
                != 0
            || header.redir_type != 0
            || (header.flags & ffi::RHDF_DIRECTORY != 0) != member.directory
        {
            return Err(unsupported(
                "has inconsistent or unsupported member headers",
            ));
        }
        let kept = if member.directory {
            None
        } else {
            keep_entry(&member.name)?
        };
        let keep_this = if let Some(rel) = kept.as_deref() {
            target.prepare_member(rel, &mut output)?
        } else {
            false
        };
        output.remaining = member.size;
        output.keep = keep_this;
        output.io_error = None;
        // TEST sends bytes to our callback and verifies checksums; it never
        // creates member files. TEST junk too, preserving solid history while
        // accounting for every decompressed byte (SKIP suppresses callbacks).
        let code = unsafe {
            ffi::RARProcessFile(handle.0, ffi::RAR_TEST, std::ptr::null(), std::ptr::null())
        };
        let ok = code == 0 && !output.failed && output.remaining == 0;
        if let Some(rel) = kept.as_deref() {
            target.finish_member(rel, &mut output, ok)?;
        }
        if !ok {
            if let Some(err) = output.io_error.take() {
                return Err(map_rar_write_error(&err));
            }
            return Err(unsupported(
                "is damaged or exceeds its declared output size",
            ));
        }
    }
    let mut header = ffi::HeaderDataEx::default();
    if unsafe { ffi::RARReadHeaderEx(handle.0, &raw mut header) } != ffi::ERAR_END_ARCHIVE {
        return Err(invalid());
    }
    Ok(())
}

fn copy_exact_private(src: &mut File, dest: &Path, expected_len: u64) -> Result<(), ProfileError> {
    src.seek(SeekFrom::Start(0))
        .map_err(|e| ProfileError::Io(e.to_string()))?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)
        .map_err(|e| map_rar_write_error(&e.to_string()))?;
    let mut buf = [0u8; 64 * 1024];
    let mut copied = 0u64;
    while copied < expected_len {
        let limit =
            usize::try_from((expected_len - copied).min(buf.len() as u64)).unwrap_or(buf.len());
        let n = src
            .read(&mut buf[..limit])
            .map_err(|e| ProfileError::Io(e.to_string()))?;
        if n == 0 {
            return Err(ProfileError::Io(
                "Archive file changed while it was being read.".into(),
            ));
        }
        output
            .write_all(&buf[..n])
            .map_err(|e| map_rar_write_error(&e.to_string()))?;
        copied += n as u64;
    }
    let mut extra = [0u8; 1];
    if src
        .read(&mut extra)
        .map_err(|e| ProfileError::Io(e.to_string()))?
        != 0
    {
        return Err(ProfileError::Io(
            "Archive file changed while it was being read.".into(),
        ));
    }
    output
        .flush()
        .map_err(|e| map_rar_write_error(&e.to_string()))
}

pub(super) fn extract(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<Vec<(String, Vec<u8>)>, ProfileError> {
    let mut cursor = Cursor::new(bytes);
    let members = preflight_reader(&mut cursor, bytes.len() as u64, limits)?;
    let scratch = tempfile::tempdir().map_err(|e| ProfileError::Io(e.to_string()))?;
    let path = scratch.path().join("input.rar");
    let mut input = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| ProfileError::Io(e.to_string()))?;
    input
        .write_all(bytes)
        .map_err(|e| ProfileError::Io(e.to_string()))?;
    drop(input);
    let mut target = MemoryTarget { result: Vec::new() };
    decode_rar_file(
        &path,
        &members,
        limits,
        OutputSink::Memory(Vec::new()),
        &mut target,
    )?;
    Ok(std::mem::take(&mut target.result))
}

pub(super) fn extract_file_filtered(
    path: &Path,
    mut open_file: File,
    file_len: u64,
    limits: ArchiveLimits,
    source_is_private: bool,
    out_dir: &Path,
    keep_member: &dyn Fn(&str) -> bool,
) -> Result<Vec<(String, PathBuf)>, ProfileError> {
    let mut _private_scratch = None;
    let (decode_path, members) = if source_is_private {
        let members = preflight_reader(&mut open_file, file_len, limits)?;
        drop(open_file);
        (path.to_path_buf(), members)
    } else {
        let scratch = tempfile::tempdir_in(out_dir).map_err(|e| ProfileError::Io(e.to_string()))?;
        let private_path = scratch.path().join("input.rar");
        copy_exact_private(&mut open_file, &private_path, file_len)?;
        drop(open_file);
        let mut private_file =
            File::open(&private_path).map_err(|e| ProfileError::Io(e.to_string()))?;
        let members = preflight_reader(&mut private_file, file_len, limits)?;
        _private_scratch = Some(scratch);
        (private_path, members)
    };
    let mut target = FileTarget {
        out_dir,
        keep_member,
        next_idx: 0,
        active_path: None,
        result: Vec::new(),
    };
    if let Err(err) = decode_rar_file(
        &decode_path,
        &members,
        limits,
        OutputSink::File(None),
        &mut target,
    ) {
        let mut dummy = Output {
            sink: OutputSink::File(None),
            remaining: 0,
            total: 0,
            failed: true,
            keep: false,
            io_error: None,
        };
        target.clear_active_file(&mut dummy);
        for (_, extracted) in target.result.drain(..) {
            let _ = fs::remove_file(extracted);
        }
        return Err(err);
    }
    Ok(std::mem::take(&mut target.result))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn limits() -> ArchiveLimits {
        ArchiveLimits::new(100, 8 * MIB, 32 * MIB)
    }

    #[test]
    fn real_rar4_rar5_normal_and_solid() {
        for (name, bytes, count) in [
            (
                "RAR4",
                include_bytes!("../fixtures/rar/rar4-normal.rar").as_slice(),
                1,
            ),
            (
                "RAR4 solid",
                include_bytes!("../fixtures/rar/rar4-solid.rar").as_slice(),
                2,
            ),
            (
                "RAR5",
                include_bytes!("../fixtures/rar/rar5-normal.rar").as_slice(),
                1,
            ),
            (
                "RAR5 solid",
                include_bytes!("../fixtures/rar/rar5-solid.rar").as_slice(),
                4,
            ),
        ] {
            let result =
                extract(bytes, limits()).unwrap_or_else(|e| panic!("{name}: {}", e.message()));
            assert_eq!(result.len(), count, "{name}");
            assert!(result.iter().all(|(_, data)| !data.is_empty()), "{name}");
        }
        let normal = extract(include_bytes!("../fixtures/rar/rar4-normal.rar"), limits()).unwrap();
        assert_eq!(normal, vec![("VERSION".into(), b"unrar-0.4.0".to_vec())]);
    }

    #[test]
    fn refuses_encrypted_headers_data_and_multipart_before_native() {
        for bytes in [
            include_bytes!("../fixtures/rar/rar4-encrypted.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar4-encrypted-names.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar5-encrypted.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar5-encrypted-names.rar").as_slice(),
        ] {
            assert!(preflight(bytes, limits())
                .unwrap_err()
                .message()
                .contains("password"));
        }
        for bytes in [
            include_bytes!("../fixtures/rar/rar4-volume.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar5-volume.rar").as_slice(),
        ] {
            assert!(preflight(bytes, limits())
                .unwrap_err()
                .message()
                .contains("volumes"));
        }
    }

    #[test]
    fn quick_open_archives_extract_from_their_real_headers() {
        // WinRAR adds a Quick Open record by default; it used to be refused
        // ("uses Quick Open header caching").
        let bytes = include_bytes!("../fixtures/rar/rar5-quickopen.rar");
        let result = extract(bytes, limits()).unwrap_or_else(|e| panic!("{}", e.message()));
        assert!(!result.is_empty());
        assert!(result.iter().all(|(_, data)| !data.is_empty()));
    }

    #[test]
    fn rejects_size_count_and_dictionary_limits_before_decode() {
        for bytes in [
            include_bytes!("../fixtures/rar/rar4-solid.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar5-solid.rar").as_slice(),
        ] {
            assert!(preflight(bytes, ArchiveLimits::new(1, 8 * MIB, 32 * MIB)).is_err());
            assert!(preflight(bytes, ArchiveLimits::new(100, 1, 32 * MIB)).is_err());
            assert!(preflight(bytes, ArchiveLimits::new(100, 8 * MIB, 1)).is_err());
        }
        assert!(dictionary(128 * MIB).is_ok());
        assert!(dictionary(128 * MIB + 1).is_err());
    }

    fn vint(mut value: u64, out: &mut Vec<u8>) {
        loop {
            let rest = value >> 7;
            out.push((value as u8 & 127) | if rest != 0 { 128 } else { 0 });
            if rest == 0 {
                break;
            }
            value = rest;
        }
    }

    fn block5(body: &[u8], out: &mut Vec<u8>) {
        let mut header = Vec::new();
        vint(body.len() as u64, &mut header);
        header.extend_from_slice(body);
        out.extend_from_slice(&crc32fast::hash(&header).to_le_bytes());
        out.extend_from_slice(&header);
    }

    // Synthetic headers exercise the preflight before any decoder sees them;
    // real compressed and solid streams are covered by the upstream fixtures.
    fn header_fixture(entries: &[(&str, u64, u64)]) -> Vec<u8> {
        let mut out = MAGIC5.to_vec();
        block5(&[1, 0, 0], &mut out);
        for (name, size, compression) in entries {
            let mut body = vec![2, 2, 1, 0]; // file, data present, one byte packed, flags
            vint(*size, &mut body);
            vint(0, &mut body); // attributes
            vint(*compression, &mut body);
            vint(0, &mut body); // Windows host
            vint(name.len() as u64, &mut body);
            body.extend_from_slice(name.as_bytes());
            block5(&body, &mut out);
            out.push(0);
        }
        block5(&[5, 0, 0], &mut out);
        out
    }

    #[test]
    fn hostile_raw_headers_cannot_bypass_resource_and_path_preflight() {
        let oversized_dict = header_fixture(&[("x", 1, 11 << 10)]);
        assert!(preflight(&oversized_dict, limits())
            .unwrap_err()
            .message()
            .contains("dictionary"));
        let oversized_entry = header_fixture(&[("x", u64::MAX, 0)]);
        assert!(preflight(&oversized_entry, limits())
            .unwrap_err()
            .message()
            .contains("larger"));
        let junk_bomb = header_fixture(&[(".git/x", 9 * MIB, 0)]);
        assert!(preflight(&junk_bomb, limits())
            .unwrap_err()
            .message()
            .contains("larger"));
        // Flat textures compress beyond any fixed ratio; only byte caps apply.
        let expansion = header_fixture(&[("x", 9 * MIB, 0)]);
        assert!(preflight(&expansion, ArchiveLimits::new(10, 16 * MIB, 32 * MIB)).is_ok());
        let collision = header_fixture(&[("pack/Foo", 1, 0), ("pack/foo", 1, 0)]);
        assert!(preflight(&collision, limits())
            .unwrap_err()
            .message()
            .contains("colliding"));
        let traversal = header_fixture(&[("../out", 1, 0)]);
        assert!(preflight(&traversal, limits()).is_err());
        let stream = header_fixture(&[("x:stream", 1, 0)]);
        assert!(preflight(&stream, limits()).is_err());
        let mut service = MAGIC5.to_vec();
        block5(&[1, 0, 0], &mut service);
        block5(&[3, 0], &mut service);
        assert!(preflight(&service, limits()).is_err());
        // Unknown header kinds are still refused by name.
        let mut unknown = MAGIC5.to_vec();
        block5(&[1, 0, 0], &mut unknown);
        block5(&[9, 0], &mut unknown);
        assert!(preflight(&unknown, limits())
            .unwrap_err()
            .message()
            .contains("service"));
    }

    fn with_service(kind: u8, name: &str) -> Vec<u8> {
        let mut out = header_fixture(&[("pack/x.vtf", 1, 0)]);
        let end = out.len() - 8; // The end-of-archive block is last.
        let tail = out.split_off(end);
        let mut body = vec![kind, 2, 3, 0, 3, 0, 0, 0, name.len() as u8];
        body.extend_from_slice(name.as_bytes());
        block5(&body, &mut out);
        out.extend_from_slice(&[0, 0, 0]);
        out.extend_from_slice(&tail);
        out
    }

    #[test]
    fn winrar_archive_records_are_skipped_but_other_services_refused() {
        for name in ["QO", "CMT", "RR"] {
            let members = preflight(&with_service(3, name), limits())
                .unwrap_or_else(|e| panic!("{name}: {}", e.message()));
            assert_eq!(members.len(), 1, "{name}");
            assert_eq!(members[0].name, "pack/x.vtf");
        }
        for name in ["STM", "ACL", "QOX"] {
            assert!(preflight(&with_service(3, name), limits())
                .unwrap_err()
                .message()
                .contains("service"));
        }
    }

    #[test]
    fn damaged_compressed_payload_is_not_returned() {
        let mut bytes = include_bytes!("../fixtures/rar/rar5-normal.rar").to_vec();
        // The middle lies inside the compressed payload, outside header CRCs.
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0x40;
        assert!(preflight(&bytes, limits()).is_ok());
        assert!(extract(&bytes, limits()).is_err());
    }

    #[test]
    fn malformed_headers_do_not_panic() {
        for bytes in [
            include_bytes!("../fixtures/rar/rar4-solid.rar").as_slice(),
            include_bytes!("../fixtures/rar/rar5-solid.rar").as_slice(),
        ] {
            for end in 0..bytes.len() {
                // Older RAR4 can omit its end marker; exercise every prefix.
                let _ = preflight(&bytes[..end], limits());
            }
            let mut corrupt = bytes.to_vec();
            corrupt[12] ^= 0x40;
            assert!(preflight(&corrupt, limits()).is_err());
        }
        for bytes in [vec![0xff; 10], vec![0x80; 11]] {
            assert!(Parser {
                bytes: &bytes,
                at: 0
            }
            .vint()
            .is_err());
        }
    }

    #[test]
    fn refuses_unsafe_paths_and_truncated_names_before_native_normalization() {
        for path in [
            "../outside.txt",
            "C:/outside.txt",
            "/outside.txt",
            "pack/file:stream",
            "pack/../outside",
        ] {
            assert!(name(path.as_bytes()).is_err(), "{path}");
        }
        assert!(name(&vec![b'a'; 1024]).is_err());
        assert!(name(b"safe\0hidden").is_err());
        assert_eq!(
            name(b"pack\\materials\\test.vmt").unwrap(),
            "pack/materials/test.vmt"
        );
    }

    #[test]
    fn callback_bounds_actual_output_and_discarded_solid_bytes() {
        let data = [1u8; 4];
        for keep in [true, false] {
            let mut out = Output {
                sink: OutputSink::Memory(Vec::new()),
                remaining: 4,
                total: 4,
                failed: false,
                keep,
                io_error: None,
            };
            let user = (&mut out as *mut Output) as ffi::LPARAM;
            assert_eq!(
                callback(ffi::UCM_PROCESSDATA, user, data.as_ptr() as ffi::LPARAM, 4),
                1
            );
            assert_eq!(out.remaining, 0);
            assert_eq!(out.total, 0);
            let len = match &out.sink {
                OutputSink::Memory(buf) => buf.len(),
                OutputSink::File(_) => unreachable!(),
            };
            assert_eq!(len, if keep { 4 } else { 0 });
            assert_eq!(
                callback(ffi::UCM_PROCESSDATA, user, data.as_ptr() as ffi::LPARAM, 1),
                -1
            );
            assert!(out.failed);
        }
        let mut out = Output {
            sink: OutputSink::Memory(Vec::new()),
            remaining: 4,
            total: 3,
            failed: false,
            keep: true,
            io_error: None,
        };
        let user = (&mut out as *mut Output) as ffi::LPARAM;
        assert_eq!(
            callback(ffi::UCM_PROCESSDATA, user, data.as_ptr() as ffi::LPARAM, 4),
            -1
        );
        match &out.sink {
            OutputSink::Memory(buf) => assert!(buf.is_empty()),
            OutputSink::File(_) => unreachable!(),
        }
        for msg in [
            ffi::UCM_CHANGEVOLUME,
            ffi::UCM_NEEDPASSWORD,
            ffi::UCM_CHANGEVOLUMEW,
            ffi::UCM_NEEDPASSWORDW,
            5,
        ] {
            assert_eq!(callback(msg, user, 0, 0), -1);
        }
    }

    #[test]
    fn filtered_file_extraction_keeps_only_matching_rar_members_including_solid() {
        for (name, bytes, source_is_private) in [
            (
                "RAR4 solid",
                include_bytes!("../fixtures/rar/rar4-solid.rar").as_slice(),
                false,
            ),
            (
                "RAR5 solid",
                include_bytes!("../fixtures/rar/rar5-solid.rar").as_slice(),
                true,
            ),
        ] {
            let expected = extract(bytes, limits()).unwrap();
            assert!(expected.len() >= 2, "{name}");
            let (wanted_rel, wanted_bytes) = expected.last().unwrap().clone();

            let temp = tempfile::tempdir().unwrap();
            let rar_path = temp.path().join("archive.rar");
            std::fs::write(&rar_path, bytes).unwrap();
            let open = File::open(&rar_path).unwrap();
            let out_dir = temp.path().join("out");
            std::fs::create_dir_all(&out_dir).unwrap();

            let extracted = extract_file_filtered(
                &rar_path,
                open,
                bytes.len() as u64,
                limits(),
                source_is_private,
                &out_dir,
                &|rel| rel == wanted_rel,
            )
            .unwrap_or_else(|e| panic!("{name}: {}", e.message()));

            assert_eq!(extracted.len(), 1, "{name}");
            assert_eq!(extracted[0].0, wanted_rel, "{name}");
            assert_eq!(
                std::fs::read(&extracted[0].1).unwrap(),
                wanted_bytes,
                "{name}"
            );
        }
    }
}
