//! Source 2 Resource v12 block reader/writer, LZ4 and Zstandard unpacking,
//! and Binary KV3 (v4/v5 decode, canonical uncompressed v5 encode).
//!
//! Used by local Deadlock performance pack builders (`perf_mods.rs`) to read
//! stock `.vsndstck_c` and `.vpost_c` resources from the player's installed
//! `pak01_dir.vpk`, patch specific fields, and re-serialize valid Source 2
//! resources without external tools or vendored assets.

use std::collections::HashMap;
use std::io::Read;

use crate::profile::ProfileError;

const RESOURCE_HEADER_VERSION: u16 = 12;
const KV3_MAGIC_V4: [u8; 4] = [0x04, b'3', b'V', b'K'];
const KV3_MAGIC_V5: [u8; 4] = [0x05, b'3', b'V', b'K'];
const KV3_END_MARKER: u32 = 0xFF_EE_DD_00;

/// Default `KV3_FORMAT_GENERIC` (`{7412167C-06E9-4698-AFF2-E63EB59037E7}`).
pub const KV3_FORMAT_GENERIC_GUID: [u8; 16] = [
    0x7c, 0x16, 0x12, 0x74, 0xe9, 0x06, 0x98, 0x46, 0xaf, 0xf2, 0xe6, 0x3e, 0xb5, 0x90, 0x37, 0xe7,
];

const MAX_KV3_UNCOMPRESSED_BYTES: usize = 32 * 1024 * 1024;
/// The most a Zstandard frame may ask to look back, which is set aside up front.
const MAX_ZSTD_WINDOW_BYTES: u64 = 32 * 1024 * 1024;
const MAX_KV3_DEPTH: usize = 64;
const MAX_KV3_NODES: usize = 1_000_000;
/// Large models have several hundred.
const MAX_BLOCKS: usize = 1024;
/// Every value that names a string gets its own copy.
const MAX_KV3_STRING_BYTES: usize = 64 * 1024 * 1024;

// Binary KV3 node type tags (Source 2 v4/v5).
const KV3_TYPE_NULL: u8 = 1;
const KV3_TYPE_BOOLEAN: u8 = 2;
const KV3_TYPE_INT64: u8 = 3;
const KV3_TYPE_UINT64: u8 = 4;
const KV3_TYPE_DOUBLE: u8 = 5;
const KV3_TYPE_STRING: u8 = 6;
const KV3_TYPE_BINARY_BLOB: u8 = 7;
const KV3_TYPE_ARRAY: u8 = 8;
const KV3_TYPE_OBJECT: u8 = 9;
const KV3_TYPE_ARRAY_TYPED: u8 = 10;
const KV3_TYPE_INT32: u8 = 11;
const KV3_TYPE_UINT32: u8 = 12;
const KV3_TYPE_BOOLEAN_TRUE: u8 = 13;
const KV3_TYPE_BOOLEAN_FALSE: u8 = 14;
const KV3_TYPE_INT64_ZERO: u8 = 15;
const KV3_TYPE_INT64_ONE: u8 = 16;
const KV3_TYPE_DOUBLE_ZERO: u8 = 17;
const KV3_TYPE_DOUBLE_ONE: u8 = 18;
const KV3_TYPE_FLOAT: u8 = 19;
const KV3_TYPE_INT16: u8 = 20;
const KV3_TYPE_UINT16: u8 = 21;
const KV3_TYPE_INT8: u8 = 22;
const KV3_TYPE_UINT8: u8 = 23;
const KV3_TYPE_ARRAY_TYPED_BYTE_LEN_V5: u8 = 24;
const KV3_TYPE_ARRAY_AUX_BUFFER_V5: u8 = 25;
const KV3_TYPE_UINT32_ZERO: u8 = 26;
const KV3_TYPE_UINT32_ONE: u8 = 27;

#[derive(Debug, Clone)]
pub struct Source2Block {
    pub kind: [u8; 4],
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct Source2Resource {
    pub header_version: u16,
    pub resource_version: u16,
    pub blocks: Vec<Source2Block>,
    pub streaming_tail: Vec<u8>,
}

impl Source2Resource {
    pub fn parse(raw: &[u8]) -> Result<Self, ProfileError> {
        if raw.len() < 16 {
            return Err(ProfileError::Io("Source 2 resource is truncated.".into()));
        }
        let file_size = read_u32(raw, 0)? as usize;
        let header_version = read_u16(raw, 4)?;
        let resource_version = read_u16(raw, 6)?;
        let block_offset = read_u32(raw, 8)? as usize;
        let block_count = read_u32(raw, 12)? as usize;

        if header_version != RESOURCE_HEADER_VERSION {
            return Err(ProfileError::Io(format!(
                "Unsupported Source 2 resource header version {header_version}."
            )));
        }
        if file_size > raw.len() {
            return Err(ProfileError::Io(
                "Source 2 resource header file_size exceeds payload length.".into(),
            ));
        }
        if block_count > MAX_BLOCKS {
            return Err(ProfileError::Io(
                "Source 2 resource has too many blocks.".into(),
            ));
        }

        let dir_start = 8usize
            .checked_add(block_offset)
            .ok_or_else(|| ProfileError::Io("Source 2 block offset overflow.".into()))?;
        let dir_end = dir_start
            .checked_add(block_count * 12)
            .ok_or_else(|| ProfileError::Io("Source 2 block directory overflow.".into()))?;
        if dir_end > file_size {
            return Err(ProfileError::Io(
                "Source 2 block directory extends past resource header.".into(),
            ));
        }

        let mut blocks = Vec::with_capacity(block_count);
        let mut left = raw.len();
        for i in 0..block_count {
            let entry = dir_start + i * 12;
            let mut kind = [0u8; 4];
            kind.copy_from_slice(&raw[entry..entry + 4]);
            let rel_off = read_u32(raw, entry + 4)? as usize;
            let size = read_u32(raw, entry + 8)? as usize;
            let abs_off = (entry + 4)
                .checked_add(rel_off)
                .ok_or_else(|| ProfileError::Io("Source 2 block data offset overflow.".into()))?;
            let abs_end = abs_off
                .checked_add(size)
                .ok_or_else(|| ProfileError::Io("Source 2 block data end overflow.".into()))?;
            if abs_end > raw.len() {
                return Err(ProfileError::Io(
                    "Source 2 block payload extends past end of file.".into(),
                ));
            }
            left = left
                .checked_sub(size)
                .ok_or_else(|| ProfileError::Io("Source 2 blocks overlap.".into()))?;
            blocks.push(Source2Block {
                kind,
                data: raw[abs_off..abs_end].to_vec(),
            });
        }

        let streaming_tail = raw[file_size..].to_vec();
        Ok(Self {
            header_version,
            resource_version,
            blocks,
            streaming_tail,
        })
    }

    pub fn block(&self, kind: &[u8; 4]) -> Option<&[u8]> {
        self.blocks
            .iter()
            .find(|b| &b.kind == kind)
            .map(|b| b.data.as_slice())
    }

    pub fn set_block(&mut self, kind: &[u8; 4], data: Vec<u8>) {
        if let Some(existing) = self.blocks.iter_mut().find(|b| &b.kind == kind) {
            existing.data = data;
        } else {
            self.blocks.push(Source2Block { kind: *kind, data });
        }
    }

    pub fn serialize(&self) -> Vec<u8> {
        let dir_end = 16 + self.blocks.len() * 12;
        let mut cursor = align_up(dir_end, 16);
        let mut offsets = Vec::with_capacity(self.blocks.len());
        for blk in &self.blocks {
            offsets.push(cursor);
            cursor = align_up(cursor + blk.data.len(), 16);
        }
        // Final file_size matches the exact end of the last block without trailing padding.
        let file_size = match self.blocks.last() {
            Some(last) => offsets[self.blocks.len() - 1] + last.data.len(),
            None => align_up(dir_end, 16),
        };

        let mut out = Vec::with_capacity(file_size + self.streaming_tail.len());
        out.extend_from_slice(&(file_size as u32).to_le_bytes());
        out.extend_from_slice(&self.header_version.to_le_bytes());
        out.extend_from_slice(&self.resource_version.to_le_bytes());
        out.extend_from_slice(&8u32.to_le_bytes());
        out.extend_from_slice(&(self.blocks.len() as u32).to_le_bytes());

        for (i, blk) in self.blocks.iter().enumerate() {
            let entry_offset_field = 16 + i * 12 + 4;
            let rel = (offsets[i] - entry_offset_field) as u32;
            out.extend_from_slice(&blk.kind);
            out.extend_from_slice(&rel.to_le_bytes());
            out.extend_from_slice(&(blk.data.len() as u32).to_le_bytes());
        }

        for (i, blk) in self.blocks.iter().enumerate() {
            out.resize(offsets[i], 0);
            out.extend_from_slice(&blk.data);
        }
        debug_assert_eq!(out.len(), file_size);
        out.extend_from_slice(&self.streaming_tail);
        out
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Kv3Value {
    Null,
    Bool(bool),
    Int64(i64),
    UInt64(u64),
    Int32(i32),
    UInt32(u32),
    Float(f32),
    Double(f64),
    String(String),
    BinaryBlob(Vec<u8>),
    Array(Vec<Kv3Node>),
    Object(Vec<(String, Kv3Node)>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Kv3Node {
    pub flags: u8,
    pub value: Kv3Value,
}

impl Kv3Node {
    pub fn plain(value: Kv3Value) -> Self {
        Self { flags: 0, value }
    }

    pub fn string(s: impl Into<String>) -> Self {
        Self::plain(Kv3Value::String(s.into()))
    }

    pub fn bool(v: bool) -> Self {
        Self::plain(Kv3Value::Bool(v))
    }

    pub fn double(v: f64) -> Self {
        Self::plain(Kv3Value::Double(v))
    }

    pub fn int32(v: i32) -> Self {
        Self::plain(Kv3Value::Int32(v))
    }

    pub fn blob(bytes: Vec<u8>) -> Self {
        Self::plain(Kv3Value::BinaryBlob(bytes))
    }

    pub fn object(entries: Vec<(String, Kv3Node)>) -> Self {
        Self::plain(Kv3Value::Object(entries))
    }

    pub fn as_object(&self) -> Option<&[(String, Kv3Node)]> {
        match &self.value {
            Kv3Value::Object(entries) => Some(entries),
            _ => None,
        }
    }

    pub fn as_object_mut(&mut self) -> Option<&mut Vec<(String, Kv3Node)>> {
        match &mut self.value {
            Kv3Value::Object(entries) => Some(entries),
            _ => None,
        }
    }

    pub fn as_array_mut(&mut self) -> Option<&mut Vec<Kv3Node>> {
        match &mut self.value {
            Kv3Value::Array(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match &self.value {
            Kv3Value::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self.value {
            Kv3Value::Double(v) => Some(v),
            Kv3Value::Float(v) => Some(f64::from(v)),
            Kv3Value::Int32(v) => Some(f64::from(v)),
            Kv3Value::UInt32(v) => Some(f64::from(v)),
            Kv3Value::Int64(v) => Some(v as f64),
            Kv3Value::UInt64(v) => Some(v as f64),
            _ => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&Kv3Node> {
        self.as_object()?
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut Kv3Node> {
        self.as_object_mut()?
            .iter_mut()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub fn set_field(&mut self, key: &str, value: Kv3Node) -> bool {
        let Some(entries) = self.as_object_mut() else {
            return false;
        };
        if let Some((_, slot)) = entries.iter_mut().find(|(k, _)| k == key) {
            *slot = value;
        } else {
            entries.push((key.to_string(), value));
        }
        true
    }
}

#[derive(Debug, Clone)]
pub struct Kv3Document {
    pub format_guid: [u8; 16],
    pub root: Kv3Node,
}

/// Pure-Rust LZ4 block decompressor with strict bounds validation.
pub fn lz4_decompress_block(src: &[u8], expected_len: usize) -> Result<Vec<u8>, ProfileError> {
    if expected_len > MAX_KV3_UNCOMPRESSED_BYTES {
        return Err(ProfileError::Io(
            "LZ4 block exceeds maximum supported size.".into(),
        ));
    }
    let mut out = Vec::with_capacity(expected_len);
    lz4_decompress_block_into(src, &mut out, expected_len)?;
    Ok(out)
}

/// Decompress one LZ4 block appending into `out` so dependent chunked blocks can
/// reference bytes decompressed in earlier chunks (sliding dictionary).
fn lz4_decompress_block_into(
    src: &[u8],
    out: &mut Vec<u8>,
    add_len: usize,
) -> Result<(), ProfileError> {
    let target_len = out
        .len()
        .checked_add(add_len)
        .ok_or_else(|| ProfileError::Io("LZ4 output length overflow.".into()))?;
    if target_len > MAX_KV3_UNCOMPRESSED_BYTES {
        return Err(ProfileError::Io(
            "LZ4 block exceeds maximum supported size.".into(),
        ));
    }
    let mut i = 0usize;
    let n = src.len();
    while i < n {
        let token = src[i];
        i += 1;

        let mut lit_len = usize::from(token >> 4);
        if lit_len == 15 {
            loop {
                if i >= n {
                    return Err(ProfileError::Io("Truncated LZ4 literal length.".into()));
                }
                let b = src[i];
                i += 1;
                lit_len = lit_len
                    .checked_add(usize::from(b))
                    .ok_or_else(|| ProfileError::Io("LZ4 literal length overflow.".into()))?;
                if b != 255 {
                    break;
                }
            }
        }
        let lit_end = i
            .checked_add(lit_len)
            .ok_or_else(|| ProfileError::Io("LZ4 literal bounds overflow.".into()))?;
        if lit_end > n || out.len().saturating_add(lit_len) > target_len {
            return Err(ProfileError::Io("LZ4 literal runs out of bounds.".into()));
        }
        out.extend_from_slice(&src[i..lit_end]);
        i = lit_end;

        if i >= n {
            break;
        }
        if i + 2 > n {
            return Err(ProfileError::Io("Truncated LZ4 match offset.".into()));
        }
        let offset = usize::from(u16::from_le_bytes([src[i], src[i + 1]]));
        i += 2;
        if offset == 0 || offset > out.len() {
            return Err(ProfileError::Io("Invalid LZ4 match offset.".into()));
        }

        let mut match_len = usize::from(token & 0x0F) + 4;
        if match_len == 19 {
            loop {
                if i >= n {
                    return Err(ProfileError::Io("Truncated LZ4 match length.".into()));
                }
                let b = src[i];
                i += 1;
                match_len = match_len
                    .checked_add(usize::from(b))
                    .ok_or_else(|| ProfileError::Io("LZ4 match length overflow.".into()))?;
                if b != 255 {
                    break;
                }
            }
        }
        if out.len().saturating_add(match_len) > target_len {
            return Err(ProfileError::Io(
                "LZ4 match exceeds declared uncompressed length.".into(),
            ));
        }
        let start = out.len() - offset;
        for k in 0..match_len {
            let byte = out[start + k];
            out.push(byte);
        }
    }
    if out.len() != target_len {
        return Err(ProfileError::Io(format!(
            "LZ4 decompressed length mismatch (got {}, expected {target_len}).",
            out.len()
        )));
    }
    Ok(())
}

/// Unpacks one Zstandard frame of exactly `len` bytes.
pub fn zstd_decompress(src: &[u8], len: usize) -> Result<Vec<u8>, ProfileError> {
    let failed = || ProfileError::Io("Zstandard data could not be unpacked.".into());
    if len > MAX_KV3_UNCOMPRESSED_BYTES {
        return Err(ProfileError::Io(
            "Zstandard data exceeds maximum supported size.".into(),
        ));
    }
    let frame =
        ruzstd::decoding::StreamingDecoder::new_with_max_window_size(src, MAX_ZSTD_WINDOW_BYTES)
            .map_err(|_| failed())?;
    // One byte more than expected tells a longer frame from a whole one.
    let mut out = Vec::new();
    frame
        .take(len as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|_| failed())?;
    if out.len() == len {
        Ok(out)
    } else {
        Err(failed())
    }
}

fn decompress(method: u32, src: &[u8], len: usize) -> Result<Vec<u8>, ProfileError> {
    if method == 2 {
        zstd_decompress(src, len)
    } else {
        lz4_decompress_block(src, len)
    }
}

fn decode_kv3_blobs(
    blob_slice: &[u8],
    comp_method: u32,
    blobs_bytes: usize,
    blob_lens: &[u32],
    frame_size: usize,
    chunk_sizes: &[u16],
) -> Result<Vec<u8>, ProfileError> {
    if blobs_bytes == 0 {
        return Ok(Vec::new());
    }
    if blobs_bytes > MAX_KV3_UNCOMPRESSED_BYTES {
        return Err(ProfileError::Io(
            "KV3 binary blobs exceed maximum supported size.".into(),
        ));
    }
    match comp_method {
        0 => Ok(slice_checked(blob_slice, 0, blobs_bytes)?.to_vec()),
        1 => {
            if !chunk_sizes.is_empty() && frame_size > 0 {
                let mut out = Vec::with_capacity(blobs_bytes);
                let mut pos = 0usize;
                // Every blob is cut on its own, so its last chunk may be a short one.
                let wanted = blob_lens.iter().flat_map(|&len| {
                    let len = len as usize;
                    (0..len.div_ceil(frame_size)).map(move |i| frame_size.min(len - i * frame_size))
                });
                for (&cs, want) in chunk_sizes.iter().zip(wanted) {
                    let chunk = slice_checked(blob_slice, pos, usize::from(cs))?;
                    pos = pos.checked_add(usize::from(cs)).ok_or_else(|| {
                        ProfileError::Io("KV3 compressed blob offset overflow.".into())
                    })?;
                    lz4_decompress_block_into(chunk, &mut out, want)?;
                }
                if out.len() != blobs_bytes {
                    return Err(ProfileError::Io(format!(
                        "KV3 compressed blob length mismatch (got {}, expected {blobs_bytes}).",
                        out.len()
                    )));
                }
                Ok(out)
            } else {
                let end_marker = KV3_END_MARKER.to_le_bytes();
                let payload = blob_slice.strip_suffix(&end_marker).unwrap_or(blob_slice);
                lz4_decompress_block(payload, blobs_bytes)
            }
        }
        2 => {
            let end_marker = KV3_END_MARKER.to_le_bytes();
            let payload = blob_slice.strip_suffix(&end_marker).unwrap_or(blob_slice);
            zstd_decompress(payload, blobs_bytes)
        }
        other => Err(ProfileError::Io(format!(
            "Unsupported KV3 blob compression method {other}."
        ))),
    }
}

pub fn decode_kv3(buf: &[u8]) -> Result<Kv3Document, ProfileError> {
    if buf.len() < 24 {
        return Err(ProfileError::Io("Binary KV3 buffer is too short.".into()));
    }
    let mut format_guid = [0u8; 16];
    format_guid.copy_from_slice(&buf[4..20]);

    if buf[0..4] == KV3_MAGIC_V5 {
        decode_kv3_v5(buf, format_guid)
    } else if buf[0..4] == KV3_MAGIC_V4 {
        decode_kv3_v4(buf, format_guid)
    } else {
        Err(ProfileError::Io(format!(
            "Unsupported Binary KV3 version/magic: {:02x?}",
            &buf[0..4]
        )))
    }
}

struct Kv3Reader<'a> {
    strings: Vec<String>,
    obj_lens: Option<Vec<u32>>,
    bytes1: &'a [u8],
    bytes2: Vec<u16>,
    bytes4: Vec<u32>,
    bytes8: Vec<u64>,
    aux_bytes1: &'a [u8],
    aux_bytes2: Vec<u16>,
    aux_bytes4: Vec<u32>,
    aux_bytes8: Vec<u64>,
    types: &'a [u8],
    blob_lens: Vec<u32>,
    blob_data: &'a [u8],
    i1: usize,
    i2: usize,
    i4: usize,
    i8: usize,
    a1: usize,
    a2: usize,
    a4: usize,
    a8: usize,
    it: usize,
    io: usize,
    ib: usize,
    blob_cursor: usize,
    decoded_nodes: usize,
    string_bytes: usize,
}

impl<'a> Kv3Reader<'a> {
    fn r1(&mut self, aux: bool) -> Result<u8, ProfileError> {
        if aux {
            let v = *self
                .aux_bytes1
                .get(self.a1)
                .ok_or_else(|| ProfileError::Io("KV3 aux byte stream out of bounds.".into()))?;
            self.a1 += 1;
            Ok(v)
        } else {
            let v = *self
                .bytes1
                .get(self.i1)
                .ok_or_else(|| ProfileError::Io("KV3 byte stream out of bounds.".into()))?;
            self.i1 += 1;
            Ok(v)
        }
    }

    fn r2(&mut self, aux: bool) -> Result<u16, ProfileError> {
        if aux {
            let v = *self
                .aux_bytes2
                .get(self.a2)
                .ok_or_else(|| ProfileError::Io("KV3 aux u16 stream out of bounds.".into()))?;
            self.a2 += 1;
            Ok(v)
        } else {
            let v = *self
                .bytes2
                .get(self.i2)
                .ok_or_else(|| ProfileError::Io("KV3 u16 stream out of bounds.".into()))?;
            self.i2 += 1;
            Ok(v)
        }
    }

    fn r4(&mut self, aux: bool) -> Result<u32, ProfileError> {
        if aux {
            let v = *self
                .aux_bytes4
                .get(self.a4)
                .ok_or_else(|| ProfileError::Io("KV3 aux u32 stream out of bounds.".into()))?;
            self.a4 += 1;
            Ok(v)
        } else {
            let v = *self
                .bytes4
                .get(self.i4)
                .ok_or_else(|| ProfileError::Io("KV3 u32 stream out of bounds.".into()))?;
            self.i4 += 1;
            Ok(v)
        }
    }

    fn r8(&mut self, aux: bool) -> Result<u64, ProfileError> {
        if aux {
            let v = *self
                .aux_bytes8
                .get(self.a8)
                .ok_or_else(|| ProfileError::Io("KV3 aux u64 stream out of bounds.".into()))?;
            self.a8 += 1;
            Ok(v)
        } else {
            let v = *self
                .bytes8
                .get(self.i8)
                .ok_or_else(|| ProfileError::Io("KV3 u64 stream out of bounds.".into()))?;
            self.i8 += 1;
            Ok(v)
        }
    }

    fn rt(&mut self) -> Result<(u8, u8), ProfileError> {
        let raw = *self
            .types
            .get(self.it)
            .ok_or_else(|| ProfileError::Io("KV3 type stream out of bounds.".into()))?;
        self.it += 1;
        if (raw & 0x80) != 0 {
            let flags = *self
                .types
                .get(self.it)
                .ok_or_else(|| ProfileError::Io("KV3 flag byte out of bounds.".into()))?;
            self.it += 1;
            Ok((raw & 0x7F, flags))
        } else {
            Ok((raw, 0))
        }
    }

    fn lookup_string(&mut self, idx: u32) -> Result<String, ProfileError> {
        if idx == u32::MAX {
            return Ok(String::new());
        }
        let found = self
            .strings
            .get(idx as usize)
            .ok_or_else(|| ProfileError::Io(format!("KV3 string index {idx} out of bounds.")))?;
        self.string_bytes = self.string_bytes.saturating_add(found.len());
        if self.string_bytes > MAX_KV3_STRING_BYTES {
            return Err(ProfileError::Io("KV3 string size limit exceeded.".into()));
        }
        Ok(found.clone())
    }

    fn read_node(
        &mut self,
        forced: Option<(u8, u8)>,
        aux: bool,
        depth: usize,
    ) -> Result<Kv3Node, ProfileError> {
        if depth > MAX_KV3_DEPTH {
            return Err(ProfileError::Io("KV3 nesting depth limit exceeded.".into()));
        }
        self.decoded_nodes = self.decoded_nodes.saturating_add(1);
        if self.decoded_nodes > MAX_KV3_NODES {
            return Err(ProfileError::Io("KV3 node limit exceeded.".into()));
        }
        let (ty, flags) = match forced {
            Some(pair) => pair,
            None => self.rt()?,
        };
        let value = match ty {
            KV3_TYPE_NULL => Kv3Value::Null,
            KV3_TYPE_BOOLEAN => Kv3Value::Bool(self.r1(aux)? != 0),
            KV3_TYPE_INT64 => Kv3Value::Int64(self.r8(aux)? as i64),
            KV3_TYPE_UINT64 => Kv3Value::UInt64(self.r8(aux)?),
            KV3_TYPE_DOUBLE => Kv3Value::Double(f64::from_bits(self.r8(aux)?)),
            KV3_TYPE_STRING => {
                let sid = self.r4(aux)?;
                Kv3Value::String(self.lookup_string(sid)?)
            }
            KV3_TYPE_BINARY_BLOB => {
                let len = *self.blob_lens.get(self.ib).ok_or_else(|| {
                    ProfileError::Io("KV3 blob length table out of bounds.".into())
                })? as usize;
                self.ib += 1;
                let end = self
                    .blob_cursor
                    .checked_add(len)
                    .ok_or_else(|| ProfileError::Io("KV3 blob offset overflow.".into()))?;
                if end > self.blob_data.len() {
                    return Err(ProfileError::Io(
                        "KV3 binary blob extends past payload.".into(),
                    ));
                }
                let bytes = self.blob_data[self.blob_cursor..end].to_vec();
                self.blob_cursor = end;
                Kv3Value::BinaryBlob(bytes)
            }
            KV3_TYPE_ARRAY => {
                let len = self.r4(aux)? as usize;
                let mut items = Vec::with_capacity(len.min(1024));
                for _ in 0..len {
                    items.push(self.read_node(None, aux, depth + 1)?);
                }
                Kv3Value::Array(items)
            }
            KV3_TYPE_OBJECT => {
                let len = if let Some(lens) = &self.obj_lens {
                    let v = *lens.get(self.io).ok_or_else(|| {
                        ProfileError::Io("KV3 object length table out of bounds.".into())
                    })?;
                    self.io += 1;
                    v as usize
                } else {
                    self.r4(aux)? as usize
                };
                let mut entries = Vec::with_capacity(len.min(256));
                for _ in 0..len {
                    let key_id = self.r4(aux)?;
                    let key = self.lookup_string(key_id)?;
                    let val = self.read_node(None, false, depth + 1)?;
                    entries.push((key, val));
                }
                Kv3Value::Object(entries)
            }
            KV3_TYPE_ARRAY_TYPED => {
                let len = self.r4(aux)? as usize;
                let elem = self.rt()?;
                let mut items = Vec::with_capacity(len.min(1024));
                for _ in 0..len {
                    items.push(self.read_node(Some(elem), aux, depth + 1)?);
                }
                Kv3Value::Array(items)
            }
            KV3_TYPE_INT32 => Kv3Value::Int32(self.r4(aux)? as i32),
            KV3_TYPE_UINT32 => Kv3Value::UInt32(self.r4(aux)?),
            KV3_TYPE_BOOLEAN_TRUE => Kv3Value::Bool(true),
            KV3_TYPE_BOOLEAN_FALSE => Kv3Value::Bool(false),
            KV3_TYPE_INT64_ZERO => Kv3Value::Int64(0),
            KV3_TYPE_INT64_ONE => Kv3Value::Int64(1),
            KV3_TYPE_DOUBLE_ZERO => Kv3Value::Double(0.0),
            KV3_TYPE_DOUBLE_ONE => Kv3Value::Double(1.0),
            KV3_TYPE_FLOAT => Kv3Value::Float(f32::from_bits(self.r4(aux)?)),
            KV3_TYPE_INT16 => Kv3Value::Int32(i32::from(self.r2(aux)? as i16)),
            KV3_TYPE_UINT16 => Kv3Value::UInt32(u32::from(self.r2(aux)?)),
            KV3_TYPE_INT8 => Kv3Value::Int32(i32::from(self.r1(aux)? as i8)),
            KV3_TYPE_UINT8 => Kv3Value::UInt32(u32::from(self.r1(aux)?)),
            KV3_TYPE_ARRAY_TYPED_BYTE_LEN_V5 => {
                let len = usize::from(self.r1(aux)?);
                let elem = self.rt()?;
                let mut items = Vec::with_capacity(len);
                for _ in 0..len {
                    items.push(self.read_node(Some(elem), aux, depth + 1)?);
                }
                Kv3Value::Array(items)
            }
            KV3_TYPE_ARRAY_AUX_BUFFER_V5 => {
                let len = usize::from(self.r1(aux)?);
                let elem = self.rt()?;
                let mut items = Vec::with_capacity(len);
                for _ in 0..len {
                    items.push(self.read_node(Some(elem), true, depth + 1)?);
                }
                Kv3Value::Array(items)
            }
            KV3_TYPE_UINT32_ZERO => Kv3Value::UInt32(0),
            KV3_TYPE_UINT32_ONE => Kv3Value::UInt32(1),
            other => {
                return Err(ProfileError::Io(format!(
                    "Unsupported Binary KV3 node type {other}."
                )));
            }
        };
        Ok(Kv3Node { flags, value })
    }
}

fn decode_kv3_v5(buf: &[u8], format_guid: [u8; 16]) -> Result<Kv3Document, ProfileError> {
    if buf.len() < 120 {
        return Err(ProfileError::Io("KV3 v5 header is truncated.".into()));
    }
    let comp_method = read_u32(buf, 20)?;
    let frame_size = usize::from(read_u16(buf, 26)?);
    let b1_cnt1 = read_u32(buf, 28)? as usize;
    let b1_cnt4 = read_u32(buf, 32)? as usize;
    let b1_cnt8 = read_u32(buf, 36)? as usize;
    let cnt_types = read_u32(buf, 40)? as usize;
    let cnt_blobs = read_u32(buf, 56)? as usize;
    let blobs_bytes = read_u32(buf, 60)? as usize;
    let b1_cnt2 = read_u32(buf, 64)? as usize;
    let block_comp_sizes_bytes = read_u32(buf, 68)? as usize;
    let uncomp_b1 = read_u32(buf, 72)? as usize;
    let comp_b1 = read_u32(buf, 76)? as usize;
    let uncomp_b2 = read_u32(buf, 80)? as usize;
    let comp_b2 = read_u32(buf, 84)? as usize;
    let b2_cnt1 = read_u32(buf, 88)? as usize;
    let b2_cnt2 = read_u32(buf, 92)? as usize;
    let b2_cnt4 = read_u32(buf, 96)? as usize;
    let b2_cnt8 = read_u32(buf, 100)? as usize;
    let cnt_objs = read_u32(buf, 108)? as usize;

    let (b1, b2, blob_slice) = match comp_method {
        0 => {
            let b1_end = 120usize
                .checked_add(uncomp_b1)
                .ok_or_else(|| ProfileError::Io("KV3 v5 buffer 1 overflow.".into()))?;
            let b2_end = b1_end
                .checked_add(uncomp_b2)
                .ok_or_else(|| ProfileError::Io("KV3 v5 buffer 2 overflow.".into()))?;
            if b2_end > buf.len() {
                return Err(ProfileError::Io("KV3 v5 buffers extend past EOF.".into()));
            }
            (
                buf[120..b1_end].to_vec(),
                buf[b1_end..b2_end].to_vec(),
                &buf[b2_end..],
            )
        }
        1 | 2 => {
            let b1_end = 120usize
                .checked_add(comp_b1)
                .ok_or_else(|| ProfileError::Io("KV3 v5 compressed b1 overflow.".into()))?;
            let b2_end = b1_end
                .checked_add(comp_b2)
                .ok_or_else(|| ProfileError::Io("KV3 v5 compressed b2 overflow.".into()))?;
            if b2_end > buf.len() {
                return Err(ProfileError::Io(
                    "KV3 v5 compressed buffers extend past EOF.".into(),
                ));
            }
            let b1 = decompress(comp_method, &buf[120..b1_end], uncomp_b1)?;
            let b2 = decompress(comp_method, &buf[b1_end..b2_end], uncomp_b2)?;
            (b1, b2, &buf[b2_end..])
        }
        other => {
            return Err(ProfileError::Io(format!(
                "Unsupported KV3 v5 compression method {other}."
            )));
        }
    };

    // Parse Buffer 1: strings + aux bytes1, align 2 -> aux bytes2, align 4 -> [str_count, aux bytes4...], align 8 -> aux bytes8.
    let mut p1 = 0usize;
    let b1_bytes1 = slice_checked(&b1, p1, b1_cnt1)?;
    p1 += b1_cnt1;
    let aux_bytes2 = if b1_cnt2 > 0 {
        p1 = align_up(p1, 2);
        let v = read_u16_vec(&b1, p1, b1_cnt2)?;
        p1 += b1_cnt2 * 2;
        v
    } else {
        Vec::new()
    };
    let b1_bytes4 = if b1_cnt4 > 0 {
        p1 = align_up(p1, 4);
        let v = read_u32_vec(&b1, p1, b1_cnt4)?;
        p1 += b1_cnt4 * 4;
        v
    } else {
        Vec::new()
    };
    let aux_bytes8 = if b1_cnt8 > 0 {
        p1 = align_up(p1, 8);
        read_u64_vec(&b1, p1, b1_cnt8)?
    } else {
        Vec::new()
    };

    let str_count = b1_bytes4.first().copied().unwrap_or(0) as usize;
    let (strings, sp) = read_cstrings(b1_bytes1, str_count)?;
    let aux_bytes1 = &b1_bytes1[sp..];
    let aux_bytes4 = if b1_bytes4.len() > 1 {
        b1_bytes4[1..].to_vec()
    } else {
        Vec::new()
    };

    // Parse Buffer 2: obj_lens, bytes1, align 2 -> bytes2, align 4 -> bytes4, align 8 -> bytes8, types, blob_lens.
    let mut p2 = 0usize;
    let obj_lens = read_u32_vec(&b2, p2, cnt_objs)?;
    p2 += cnt_objs * 4;
    let bytes1 = slice_checked(&b2, p2, b2_cnt1)?;
    p2 += b2_cnt1;
    let bytes2 = if b2_cnt2 > 0 {
        p2 = align_up(p2, 2);
        let v = read_u16_vec(&b2, p2, b2_cnt2)?;
        p2 += b2_cnt2 * 2;
        v
    } else {
        Vec::new()
    };
    let bytes4 = if b2_cnt4 > 0 {
        p2 = align_up(p2, 4);
        let v = read_u32_vec(&b2, p2, b2_cnt4)?;
        p2 += b2_cnt4 * 4;
        v
    } else {
        Vec::new()
    };
    let bytes8 = if b2_cnt8 > 0 {
        p2 = align_up(p2, 8);
        let v = read_u64_vec(&b2, p2, b2_cnt8)?;
        p2 += b2_cnt8 * 8;
        v
    } else {
        Vec::new()
    };
    let types = slice_checked(&b2, p2, cnt_types)?;
    p2 += cnt_types;
    let blob_lens = read_u32_vec(&b2, p2, cnt_blobs)?;

    let chunk_sizes = if comp_method == 1 && blobs_bytes > 0 && block_comp_sizes_bytes > 0 {
        if !block_comp_sizes_bytes.is_multiple_of(2) || block_comp_sizes_bytes > b2.len() {
            return Err(ProfileError::Io(
                "KV3 v5 compressed blob size table is malformed.".into(),
            ));
        }
        let sizes_pos = b2.len() - block_comp_sizes_bytes;
        read_u16_vec(&b2, sizes_pos, block_comp_sizes_bytes / 2)?
    } else {
        Vec::new()
    };
    let blob_data = decode_kv3_blobs(
        blob_slice,
        comp_method,
        blobs_bytes,
        &blob_lens,
        frame_size,
        &chunk_sizes,
    )?;

    let mut reader = Kv3Reader {
        strings,
        obj_lens: Some(obj_lens),
        bytes1,
        bytes2,
        bytes4,
        bytes8,
        aux_bytes1,
        aux_bytes2,
        aux_bytes4,
        aux_bytes8,
        types,
        blob_lens,
        blob_data: &blob_data,
        i1: 0,
        i2: 0,
        i4: 0,
        i8: 0,
        a1: 0,
        a2: 0,
        a4: 0,
        a8: 0,
        it: 0,
        io: 0,
        ib: 0,
        blob_cursor: 0,
        decoded_nodes: 0,
        string_bytes: 0,
    };
    let root = reader.read_node(None, false, 0)?;
    Ok(Kv3Document { format_guid, root })
}

fn decode_kv3_v4(buf: &[u8], format_guid: [u8; 16]) -> Result<Kv3Document, ProfileError> {
    if buf.len() < 72 {
        return Err(ProfileError::Io("KV3 v4 header is truncated.".into()));
    }
    let comp_method = read_u32(buf, 20)?;
    let frame_size = usize::from(read_u16(buf, 26)?);
    let cnt_b1 = read_u32(buf, 28)? as usize;
    let cnt_b4 = read_u32(buf, 32)? as usize;
    let cnt_b8 = read_u32(buf, 36)? as usize;
    let table_bytes = read_u32(buf, 40)? as usize;
    let uncomp_sz = read_u32(buf, 48)? as usize;
    let comp_sz = read_u32(buf, 52)? as usize;
    let cnt_blobs = read_u32(buf, 56)? as usize;
    let blobs_bytes = read_u32(buf, 60)? as usize;
    let cnt_b2 = read_u32(buf, 64)? as usize;

    let (body, blob_slice) = match comp_method {
        0 => {
            let end = 72usize
                .checked_add(uncomp_sz)
                .ok_or_else(|| ProfileError::Io("KV3 v4 body overflow.".into()))?;
            if end > buf.len() {
                return Err(ProfileError::Io("KV3 v4 body extends past EOF.".into()));
            }
            (buf[72..end].to_vec(), &buf[end..])
        }
        1 | 2 => {
            let end = 72usize
                .checked_add(comp_sz)
                .ok_or_else(|| ProfileError::Io("KV3 v4 compressed body overflow.".into()))?;
            if end > buf.len() {
                return Err(ProfileError::Io(
                    "KV3 v4 compressed body extends past EOF.".into(),
                ));
            }
            let body = decompress(comp_method, &buf[72..end], uncomp_sz)?;
            (body, &buf[end..])
        }
        other => {
            return Err(ProfileError::Io(format!(
                "Unsupported KV3 v4 compression method {other}."
            )));
        }
    };

    let mut p = 0usize;
    let bytes1 = slice_checked(&body, p, cnt_b1)?;
    p += cnt_b1;
    let bytes2 = if cnt_b2 > 0 {
        p = align_up(p, 2);
        let v = read_u16_vec(&body, p, cnt_b2)?;
        p += cnt_b2 * 2;
        v
    } else {
        Vec::new()
    };
    let all_bytes4 = if cnt_b4 > 0 {
        p = align_up(p, 4);
        let v = read_u32_vec(&body, p, cnt_b4)?;
        p += cnt_b4 * 4;
        v
    } else {
        Vec::new()
    };
    // The strings start on a multiple of eight, also when there are no such numbers.
    p = align_up(p, 8);
    let bytes8 = read_u64_vec(&body, p, cnt_b8)?;
    p += cnt_b8 * 8;

    let str_count = all_bytes4.first().copied().unwrap_or(0) as usize;
    let bytes4 = if all_bytes4.len() > 1 {
        all_bytes4[1..].to_vec()
    } else {
        Vec::new()
    };
    // Strings, node types, blob lengths, a marker, then the sizes of packed blob chunks.
    let table = slice_checked(&body, p, table_bytes)?;
    p += table_bytes;
    let (strings, used) = read_cstrings(table, str_count)?;
    let types = &table[used..];
    let blob_lens = read_u32_vec(&body, p, cnt_blobs)?;
    p += cnt_blobs * 4 + KV3_END_MARKER.to_le_bytes().len();
    let chunk_sizes = if comp_method == 1 && blobs_bytes > 0 && frame_size > 0 {
        let sizes = body.get(p..).unwrap_or_default();
        read_u16_vec(sizes, 0, sizes.len() / 2)?
    } else {
        Vec::new()
    };

    let blob_data = decode_kv3_blobs(
        blob_slice,
        comp_method,
        blobs_bytes,
        &blob_lens,
        frame_size,
        &chunk_sizes,
    )?;

    let mut reader = Kv3Reader {
        strings,
        obj_lens: None,
        bytes1,
        bytes2,
        bytes4,
        bytes8,
        aux_bytes1: &[],
        aux_bytes2: Vec::new(),
        aux_bytes4: Vec::new(),
        aux_bytes8: Vec::new(),
        types,
        blob_lens,
        blob_data: &blob_data,
        i1: 0,
        i2: 0,
        i4: 0,
        i8: 0,
        a1: 0,
        a2: 0,
        a4: 0,
        a8: 0,
        it: 0,
        io: 0,
        ib: 0,
        blob_cursor: 0,
        decoded_nodes: 0,
        string_bytes: 0,
    };
    let root = reader.read_node(None, false, 0)?;
    Ok(Kv3Document { format_guid, root })
}

struct Kv3Encoder {
    strings: Vec<String>,
    string_map: HashMap<String, u32>,
    obj_lens: Vec<u32>,
    bytes4: Vec<u32>,
    bytes8: Vec<u64>,
    types: Vec<u8>,
    blob_lens: Vec<u32>,
    blob_data: Vec<u8>,
    count_arrays: u32,
    count_array_elements: u32,
    count_nodes: u32,
}

impl Kv3Encoder {
    fn new() -> Self {
        Self {
            strings: Vec::new(),
            string_map: HashMap::new(),
            obj_lens: Vec::new(),
            bytes4: Vec::new(),
            bytes8: Vec::new(),
            types: Vec::new(),
            blob_lens: Vec::new(),
            blob_data: Vec::new(),
            count_arrays: 0,
            count_array_elements: 0,
            count_nodes: 0,
        }
    }

    fn intern(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.string_map.get(s) {
            return id;
        }
        let id = self.strings.len() as u32;
        self.strings.push(s.to_string());
        self.string_map.insert(s.to_string(), id);
        id
    }

    fn push_type(&mut self, ty: u8, flags: u8) {
        if flags != 0 {
            self.types.push(ty | 0x80);
            self.types.push(flags);
        } else {
            self.types.push(ty);
        }
    }

    fn write_node(&mut self, node: &Kv3Node) {
        self.count_nodes += 1;
        match &node.value {
            Kv3Value::Null => self.push_type(KV3_TYPE_NULL, node.flags),
            Kv3Value::Bool(true) => self.push_type(KV3_TYPE_BOOLEAN_TRUE, node.flags),
            Kv3Value::Bool(false) => self.push_type(KV3_TYPE_BOOLEAN_FALSE, node.flags),
            Kv3Value::Int64(0) => self.push_type(KV3_TYPE_INT64_ZERO, node.flags),
            Kv3Value::Int64(1) => self.push_type(KV3_TYPE_INT64_ONE, node.flags),
            Kv3Value::Int64(v) => {
                self.push_type(KV3_TYPE_INT64, node.flags);
                self.bytes8.push(*v as u64);
            }
            Kv3Value::UInt64(v) => {
                self.push_type(KV3_TYPE_UINT64, node.flags);
                self.bytes8.push(*v);
            }
            Kv3Value::Int32(v) => {
                self.push_type(KV3_TYPE_INT32, node.flags);
                self.bytes4.push(*v as u32);
            }
            Kv3Value::UInt32(0) => self.push_type(KV3_TYPE_UINT32_ZERO, node.flags),
            Kv3Value::UInt32(1) => self.push_type(KV3_TYPE_UINT32_ONE, node.flags),
            Kv3Value::UInt32(v) => {
                self.push_type(KV3_TYPE_UINT32, node.flags);
                self.bytes4.push(*v);
            }
            Kv3Value::Float(v) => {
                self.push_type(KV3_TYPE_FLOAT, node.flags);
                self.bytes4.push(v.to_bits());
            }
            Kv3Value::Double(v) if v.to_bits() == 0.0f64.to_bits() => {
                self.push_type(KV3_TYPE_DOUBLE_ZERO, node.flags);
            }
            Kv3Value::Double(v) if v.to_bits() == 1.0f64.to_bits() => {
                self.push_type(KV3_TYPE_DOUBLE_ONE, node.flags);
            }
            Kv3Value::Double(v) => {
                self.push_type(KV3_TYPE_DOUBLE, node.flags);
                self.bytes8.push(v.to_bits());
            }
            Kv3Value::String(s) => {
                self.push_type(KV3_TYPE_STRING, node.flags);
                if s.is_empty() {
                    self.bytes4.push(u32::MAX);
                } else {
                    let sid = self.intern(s);
                    self.bytes4.push(sid);
                }
            }
            Kv3Value::BinaryBlob(bytes) => {
                self.push_type(KV3_TYPE_BINARY_BLOB, node.flags);
                self.blob_lens.push(bytes.len() as u32);
                self.blob_data.extend_from_slice(bytes);
            }
            Kv3Value::Array(items) => {
                self.push_type(KV3_TYPE_ARRAY, node.flags);
                self.count_arrays += 1;
                self.count_array_elements += (items.len().max(1)) as u32;
                self.bytes4.push(items.len() as u32);
                for item in items {
                    self.write_node(item);
                }
            }
            Kv3Value::Object(entries) => {
                self.push_type(KV3_TYPE_OBJECT, node.flags);
                self.obj_lens.push(entries.len() as u32);
                for (k, v) in entries {
                    let kid = self.intern(k);
                    self.bytes4.push(kid);
                    self.write_node(v);
                }
            }
        }
    }
}

/// Encode a `Kv3Document` as canonical uncompressed Binary KV3 v5.
pub fn encode_kv3_v5(doc: &Kv3Document) -> Vec<u8> {
    let mut enc = Kv3Encoder::new();
    enc.write_node(&doc.root);

    // Buffer 1: NUL-terminated UTF-8 strings, 4-byte aligned, followed by u32 string count.
    let mut b1 = Vec::new();
    for s in &enc.strings {
        b1.extend_from_slice(s.as_bytes());
        b1.push(0);
    }
    let string_bytes_len = b1.len() as u32;
    push_align(&mut b1, 4);
    b1.extend_from_slice(&(enc.strings.len() as u32).to_le_bytes());

    // Buffer 2: obj_lens, aligned bytes4, aligned bytes8, types, blob_lens, 0xFFEEDD00.
    let mut b2 = Vec::new();
    for &len in &enc.obj_lens {
        b2.extend_from_slice(&len.to_le_bytes());
    }
    if !enc.bytes4.is_empty() {
        push_align(&mut b2, 4);
        for &v in &enc.bytes4 {
            b2.extend_from_slice(&v.to_le_bytes());
        }
    }
    if !enc.bytes8.is_empty() {
        push_align(&mut b2, 8);
        for &v in &enc.bytes8 {
            b2.extend_from_slice(&v.to_le_bytes());
        }
    }
    b2.extend_from_slice(&enc.types);
    for &blen in &enc.blob_lens {
        b2.extend_from_slice(&blen.to_le_bytes());
    }
    b2.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

    let uncomp_total = (b1.len() + b2.len()) as u32;
    let count_objects = enc.obj_lens.len() as u32;
    let blobs_bytes = enc.blob_data.len() as u32;
    let has_blobs = !enc.blob_lens.is_empty();
    let blob_trailer = if has_blobs { 4 } else { 0 };
    let mut out =
        Vec::with_capacity(120 + b1.len() + b2.len() + enc.blob_data.len() + blob_trailer);

    out.extend_from_slice(&KV3_MAGIC_V5);
    out.extend_from_slice(&doc.format_guid);
    out.extend_from_slice(&0u32.to_le_bytes()); // compression_method = Uncompressed (0)
    out.extend_from_slice(&0u16.to_le_bytes()); // compression_dict_id
    out.extend_from_slice(&0u16.to_le_bytes()); // compression_frame_size
    out.extend_from_slice(&string_bytes_len.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes()); // b1_cnt4 (string count)
    out.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt8
    out.extend_from_slice(&(enc.types.len() as u32).to_le_bytes());
    out.extend_from_slice(&(count_objects.min(u32::from(u16::MAX)) as u16).to_le_bytes());
    out.extend_from_slice(&(enc.count_arrays.min(u32::from(u16::MAX)) as u16).to_le_bytes());
    out.extend_from_slice(&uncomp_total.to_le_bytes());
    out.extend_from_slice(&uncomp_total.to_le_bytes());
    out.extend_from_slice(&(enc.blob_lens.len() as u32).to_le_bytes());
    out.extend_from_slice(&blobs_bytes.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt2
    out.extend_from_slice(&0u32.to_le_bytes()); // sizeBlockCompressedSizesBytes
    out.extend_from_slice(&(b1.len() as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(b2.len() as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt1
    out.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt2
    out.extend_from_slice(&(enc.bytes4.len() as u32).to_le_bytes());
    out.extend_from_slice(&(enc.bytes8.len() as u32).to_le_bytes());
    out.extend_from_slice(&enc.count_nodes.to_le_bytes());
    out.extend_from_slice(&count_objects.to_le_bytes());
    out.extend_from_slice(&enc.count_arrays.to_le_bytes());
    out.extend_from_slice(&enc.count_array_elements.to_le_bytes());
    debug_assert_eq!(out.len(), 120);

    out.extend_from_slice(&b1);
    out.extend_from_slice(&b2);
    if has_blobs {
        out.extend_from_slice(&enc.blob_data);
        out.extend_from_slice(&KV3_END_MARKER.to_le_bytes());
    }
    out
}

fn align_up(n: usize, align: usize) -> usize {
    (n + (align - 1)) & !(align - 1)
}

fn push_align(buf: &mut Vec<u8>, align: usize) {
    let next = align_up(buf.len(), align);
    buf.resize(next, 0);
}

fn read_u16(buf: &[u8], off: usize) -> Result<u16, ProfileError> {
    let bytes: [u8; 2] = slice_checked(buf, off, 2)?
        .try_into()
        .map_err(|_| ProfileError::Io("Unexpected EOF reading u16.".into()))?;
    Ok(u16::from_le_bytes(bytes))
}

fn read_u32(buf: &[u8], off: usize) -> Result<u32, ProfileError> {
    let bytes: [u8; 4] = slice_checked(buf, off, 4)?
        .try_into()
        .map_err(|_| ProfileError::Io("Unexpected EOF reading u32.".into()))?;
    Ok(u32::from_le_bytes(bytes))
}

fn slice_checked(buf: &[u8], off: usize, len: usize) -> Result<&[u8], ProfileError> {
    let end = off
        .checked_add(len)
        .ok_or_else(|| ProfileError::Io("Slice offset overflow.".into()))?;
    buf.get(off..end)
        .ok_or_else(|| ProfileError::Io("Binary buffer ended unexpectedly.".into()))
}

fn read_u16_vec(buf: &[u8], off: usize, count: usize) -> Result<Vec<u16>, ProfileError> {
    let bytes = slice_checked(buf, off, count.saturating_mul(2))?;
    Ok(bytes
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_le_bytes)
        .collect())
}

fn read_u32_vec(buf: &[u8], off: usize, count: usize) -> Result<Vec<u32>, ProfileError> {
    let bytes = slice_checked(buf, off, count.saturating_mul(4))?;
    Ok(bytes
        .as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(u32::from_le_bytes)
        .collect())
}

fn read_u64_vec(buf: &[u8], off: usize, count: usize) -> Result<Vec<u64>, ProfileError> {
    let bytes = slice_checked(buf, off, count.saturating_mul(8))?;
    Ok(bytes
        .as_chunks::<8>()
        .0
        .iter()
        .copied()
        .map(u64::from_le_bytes)
        .collect())
}

fn read_cstrings(buf: &[u8], count: usize) -> Result<(Vec<String>, usize), ProfileError> {
    if count > MAX_KV3_NODES {
        return Err(ProfileError::Io("KV3 string limit exceeded.".into()));
    }
    let mut out = Vec::with_capacity(count.min(1024));
    let mut pos = 0usize;
    for _ in 0..count {
        let rel = buf[pos..]
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| ProfileError::Io("Unterminated string in KV3 table.".into()))?;
        let s = String::from_utf8_lossy(&buf[pos..pos + rel]).into_owned();
        out.push(s);
        pos += rel + 1;
    }
    Ok((out, pos))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_kv3_v5_document_with_nested_objects_arrays_and_blobs() {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![
                ("m_bHasTonemapParams".into(), Kv3Node::bool(true)),
                ("m_bHasVignetteParams".into(), Kv3Node::bool(false)),
                ("m_nColorCorrectionVolumeDim".into(), Kv3Node::int32(0)),
                ("m_colorCorrectionVolumeData".into(), Kv3Node::blob(vec![])),
                (
                    "m_toneMapParams".into(),
                    Kv3Node::object(vec![
                        ("m_flExposureBias".into(), Kv3Node::double(0.75)),
                        ("m_flToeStrength".into(), Kv3Node::double(0.15)),
                        ("m_flZero".into(), Kv3Node::double(0.0)),
                        ("m_flOne".into(), Kv3Node::double(1.0)),
                    ]),
                ),
                (
                    "m_list".into(),
                    Kv3Node::plain(Kv3Value::Array(vec![
                        Kv3Node::string("alpha"),
                        Kv3Node::string(""),
                        Kv3Node::int32(42),
                    ])),
                ),
                ("m_payload".into(), Kv3Node::blob(vec![1, 2, 3, 4, 5])),
            ]),
        };

        let encoded = encode_kv3_v5(&doc);
        let decoded = decode_kv3(&encoded).unwrap();
        assert_eq!(decoded.format_guid, doc.format_guid);
        assert_eq!(decoded.root, doc.root);
    }

    #[test]
    fn round_trips_source2_resource_blocks_and_tail() {
        let res = Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![
                Source2Block {
                    kind: *b"RED2",
                    data: encode_kv3_v5(&Kv3Document {
                        format_guid: KV3_FORMAT_GENERIC_GUID,
                        root: Kv3Node::object(vec![]),
                    }),
                },
                Source2Block {
                    kind: *b"DATA",
                    data: encode_kv3_v5(&Kv3Document {
                        format_guid: KV3_FORMAT_GENERIC_GUID,
                        root: Kv3Node::object(vec![("flag".into(), Kv3Node::bool(true))]),
                    }),
                },
            ],
            streaming_tail: vec![0xAA, 0xBB, 0xCC, 0xDD],
        };
        let bytes = res.serialize();
        let parsed = Source2Resource::parse(&bytes).unwrap();
        assert_eq!(parsed.header_version, 12);
        assert_eq!(parsed.resource_version, 1);
        assert_eq!(parsed.blocks.len(), 2);
        assert_eq!(parsed.streaming_tail, vec![0xAA, 0xBB, 0xCC, 0xDD]);
        let data = decode_kv3(parsed.block(b"DATA").unwrap()).unwrap();
        assert_eq!(data.root.get("flag"), Some(&Kv3Node::bool(true)));
    }

    fn many_blocks(sizes: impl Iterator<Item = usize>) -> Vec<u8> {
        let block = |(i, size)| Source2Block {
            kind: *b"MVTX",
            data: vec![i as u8; size],
        };
        Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: sizes.enumerate().map(block).collect(),
            streaming_tail: Vec::new(),
        }
        .serialize()
    }

    #[test]
    fn reads_models_with_hundreds_of_blocks() {
        let raw = many_blocks((0..640).map(|i| i % 50));
        let blocks = Source2Resource::parse(&raw).unwrap().blocks;
        assert_eq!(blocks.len(), 640);
        for (i, block) in blocks.iter().enumerate() {
            assert_eq!(block.data, vec![i as u8; i % 50]);
        }
        assert!(Source2Resource::parse(&many_blocks((0..1024).map(|_| 0))).is_ok());
        let err = Source2Resource::parse(&many_blocks((0..1025).map(|_| 0))).unwrap_err();
        assert!(err.message().contains("too many blocks"), "got: {err:?}");
    }

    #[test]
    fn refuses_blocks_that_all_name_the_same_bytes() {
        for count in [3, 1024] {
            let mut raw = many_blocks((0..count).map(|i| if i == 0 { 4096 } else { 0 }));
            assert!(Source2Resource::parse(&raw).is_ok());
            let first = read_u32(&raw, 20).unwrap();
            for i in 1..count {
                let at = 16 + i * 12 + 4;
                raw[at..at + 4].copy_from_slice(&(first - 12 * i as u32).to_le_bytes());
                raw[at + 4..at + 8].copy_from_slice(&4096u32.to_le_bytes());
            }
            let err = Source2Resource::parse(&raw).unwrap_err();
            assert!(err.message().contains("overlap"), "got: {err:?}");
        }
    }

    #[test]
    fn refuses_a_long_string_named_many_times() {
        let list = |times| {
            encode_kv3_v5(&Kv3Document {
                format_guid: KV3_FORMAT_GENERIC_GUID,
                root: Kv3Node::plain(Kv3Value::Array(vec![
                    Kv3Node::string(
                        "x".repeat(1024 * 1024)
                    );
                    times
                ])),
            })
        };
        assert!(decode_kv3(&list(2)).is_ok());
        let err = decode_kv3(&list(65)).unwrap_err();
        assert!(err.message().contains("string size"), "got: {err:?}");
    }

    #[test]
    fn refuses_a_table_of_too_many_strings() {
        let err = read_cstrings(&vec![0; MAX_KV3_NODES + 1], MAX_KV3_NODES + 1).unwrap_err();
        assert!(err.message().contains("string limit"), "got: {err:?}");
    }

    #[test]
    fn lz4_block_decompress_decodes_literals_and_overlapping_matches() {
        // Token 0x41 => 4 literals ("abcd") + match len (1+4=5) at offset 2 => "abcdcdcdc"
        let src = [0x41u8, b'a', b'b', b'c', b'd', 0x02, 0x00];
        let out = lz4_decompress_block(&src, 9).unwrap();
        assert_eq!(out, b"abcdcdcdc");
    }

    #[test]
    fn decode_kv3_blobs_handles_dependent_lz4_chunks() {
        // Chunk 1: 4 literals "ABCD" (4 bytes).
        let chunk1 = [0x40u8, b'A', b'B', b'C', b'D'];
        // Chunk 2: 0 literals + match of length 4 at offset 4 (references chunk 1!).
        let chunk2 = [0x00u8, 0x04, 0x00];
        let mut slice = Vec::new();
        slice.extend_from_slice(&chunk1);
        slice.extend_from_slice(&chunk2);
        slice.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

        let decoded = decode_kv3_blobs(
            &slice,
            1,
            8,
            &[8],
            4,
            &[chunk1.len() as u16, chunk2.len() as u16],
        )
        .unwrap();
        assert_eq!(decoded, b"ABCDABCD");
    }

    /// LZ4 with nothing repeated.
    fn stored(bytes: &[u8]) -> Vec<u8> {
        assert!(bytes.len() < 15);
        [&[(bytes.len() as u8) << 4], bytes].concat()
    }

    #[test]
    fn each_blob_is_cut_into_chunks_of_its_own() {
        let chunks = packed_blobs();
        let sizes = chunks.each_ref().map(|chunk| chunk.len() as u16);
        let read =
            |lens: &[u32], bytes| decode_kv3_blobs(&chunks.concat(), 1, bytes, lens, 4, &sizes);
        assert_eq!(read(&[6, 0, 3], 9).unwrap(), b"ABCDEFGHI");
        for (lens, bytes) in [
            (&[9][..], 9),
            (&[6], 9),
            (&[6, 3, 1], 10),
            (&[6, u32::MAX], 9),
            (&[], 9),
        ] {
            assert!(read(lens, bytes).is_err(), "{lens:?}");
        }
    }

    /// LZ4 blocks of one blob of six bytes and one of three, cut every four.
    fn packed_blobs() -> [Vec<u8>; 3] {
        [&b"ABCD"[..], b"EF", b"GHI"].map(stored)
    }

    #[test]
    fn reads_version_4_with_two_blobs_and_no_eight_byte_numbers() {
        let numbers = [4u32, 3, 0, 1, 2, 3, 2];
        let mut body: Vec<u8> = numbers.iter().flat_map(|n| n.to_le_bytes()).collect();
        push_align(&mut body, 8);
        let start = body.len();
        body.extend(b"a\0x\0on\0b\0");
        body.extend([
            KV3_TYPE_OBJECT,
            KV3_TYPE_STRING,
            KV3_TYPE_BOOLEAN_TRUE,
            KV3_TYPE_ARRAY_TYPED,
            KV3_TYPE_BINARY_BLOB,
        ]);
        let table = body.len() - start;
        body.extend([6u32, 3].iter().flat_map(|n| n.to_le_bytes()));
        body.extend(KV3_END_MARKER.to_le_bytes());
        let chunks = packed_blobs();
        for chunk in &chunks {
            body.extend((chunk.len() as u16).to_le_bytes());
        }
        let packed: Vec<u8> = [0xf0, (body.len() - 15) as u8]
            .into_iter()
            .chain(body.clone())
            .collect();

        let mut raw = [&KV3_MAGIC_V4[..], &KV3_FORMAT_GENERIC_GUID].concat();
        raw.extend(1u32.to_le_bytes());
        raw.extend([0u16, 4].iter().flat_map(|n| n.to_le_bytes()));
        for n in [
            0,
            numbers.len(),
            0,
            table,
            0,
            body.len(),
            packed.len(),
            2,
            9,
            0,
            0,
        ] {
            raw.extend((n as u32).to_le_bytes());
        }
        raw.extend(packed);
        raw.extend(chunks.concat());

        let blob = |bytes: &[u8]| Kv3Node::blob(bytes.to_vec());
        let root = Kv3Node::object(vec![
            ("a".into(), Kv3Node::string("x")),
            ("on".into(), Kv3Node::bool(true)),
            (
                "b".into(),
                Kv3Node::plain(Kv3Value::Array(vec![blob(b"ABCDEF"), blob(b"GHI")])),
            ),
        ]);
        assert_eq!(decode_kv3(&raw).unwrap().root, root);
        for end in 0..raw.len() {
            assert!(decode_kv3(&raw[..end]).is_err(), "{end}");
        }
        for at in 0..raw.len() {
            for bit in 0..8 {
                let mut bad = raw.clone();
                bad[at] ^= 1 << bit;
                let _ = decode_kv3(&bad);
            }
        }
    }

    /// A frame of stored blocks, then one block that repeats a byte.
    fn zstd_frame(stored: &[&[u8]], byte: u8, times: u32) -> Vec<u8> {
        let mut out = vec![0x28, 0xb5, 0x2f, 0xfd, 0, 0x50];
        for block in stored {
            out.extend(&((block.len() as u32) << 3).to_le_bytes()[..3]);
            out.extend(*block);
        }
        out.extend(&(times << 3 | 1 << 1 | 1).to_le_bytes()[..3]);
        out.push(byte);
        out
    }

    #[test]
    fn unpacks_zstandard_frames() {
        let frame = zstd_frame(&[b"sto", b"red"], b'x', 3);
        assert_eq!(zstd_decompress(&frame, 9).unwrap(), b"storedxxx");
        for wrong in [0, 8, 10, usize::MAX] {
            assert!(zstd_decompress(&frame, wrong).is_err());
        }
        for end in 0..frame.len() {
            assert!(zstd_decompress(&frame[..end], 9).is_err());
        }
        for at in 0..frame.len() {
            for bit in 0..8 {
                let mut bad = frame.clone();
                bad[at] ^= 1 << bit;
                if let Ok(out) = zstd_decompress(&bad, 9) {
                    assert_eq!(out.len(), 9);
                }
            }
        }
        for garbage in [&b"not a frame"[..], &[0; 64], &[0xff; 64], &frame[4..]] {
            assert!(zstd_decompress(garbage, 9).is_err());
        }
    }

    #[test]
    fn zstandard_frames_that_say_they_end_in_a_checksum_need_one() {
        let mut frame = zstd_frame(&[b"stored"], b'x', 3);
        frame[4] = 1 << 2;
        assert!(zstd_decompress(&frame, 9).is_err());
        frame.extend([0; 4]);
        assert_eq!(zstd_decompress(&frame, 9).unwrap(), b"storedxxx");
    }

    #[test]
    fn stops_zstandard_frames_that_unpack_to_too_much() {
        let mut frame = zstd_frame(&[b"stored"], b'x', 3);
        for window in [0x80, 0xff] {
            frame[5] = window;
            assert!(zstd_decompress(&frame, 9).is_err());
        }
        // 80 kB that would become 2.6 GB.
        let mut huge = vec![0x28, 0xb5, 0x2f, 0xfd, 0, 0x50];
        for i in 0..20_000u32 {
            let last = u32::from(i == 19_999);
            huge.extend(&(((128 * 1024) << 3) | (1 << 1) | last).to_le_bytes()[..3]);
            huge.push(b'x');
        }
        for len in [9, MAX_KV3_UNCOMPRESSED_BYTES, usize::MAX] {
            assert!(zstd_decompress(&huge, len).is_err());
        }
        // The same, for a frame that states its size: four billion bytes.
        let mut stated = vec![0x28, 0xb5, 0x2f, 0xfd, 0b1010_0000];
        stated.extend(u32::MAX.to_le_bytes());
        stated.extend(&huge[6..]);
        for len in [9, MAX_KV3_UNCOMPRESSED_BYTES, u32::MAX as usize] {
            assert!(zstd_decompress(&stated, len).is_err());
        }
    }

    #[test]
    fn reads_kv3_packed_with_zstandard() {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![
                ("name".into(), Kv3Node::string("value")),
                ("size".into(), Kv3Node::double(1.5)),
                ("data".into(), Kv3Node::blob((0..=255).collect())),
            ]),
        };
        // Whatever the last byte is, a run of one repeats it.
        let pack = |bytes: &[u8]| {
            let (last, rest) = bytes.split_last().unwrap();
            zstd_frame(&rest.chunks(100).collect::<Vec<_>>(), *last, 1)
        };
        let plain = encode_kv3_v5(&doc);
        let size = |at| read_u32(&plain, at).unwrap() as usize;
        let (first, second) = plain[120..].split_at(size(72));
        let (second, blobs) = second.split_at(size(80));
        let (first, second) = (pack(first), pack(second));
        let mut raw = plain[..120].to_vec();
        for (at, value) in [(20, 2), (76, first.len()), (84, second.len())] {
            raw[at..at + 4].copy_from_slice(&(value as u32).to_le_bytes());
        }
        raw.extend(first);
        raw.extend(second);
        raw.extend(pack(&blobs[..size(60)]));
        raw.extend(&blobs[size(60)..]);

        assert_eq!(decode_kv3(&raw).unwrap().root, doc.root);
        for end in 0..raw.len() - KV3_END_MARKER.to_le_bytes().len() {
            assert!(decode_kv3(&raw[..end]).is_err(), "{end}");
        }
        for at in 0..raw.len() {
            for bit in 0..8 {
                let mut bad = raw.clone();
                bad[at] ^= 1 << bit;
                let _ = decode_kv3(&bad);
            }
        }

        raw[20..24].copy_from_slice(&3u32.to_le_bytes());
        let error = decode_kv3(&raw).unwrap_err().message();
        assert!(error.contains("compression method 3"), "{error}");
    }

    #[test]
    fn rejects_unbounded_typed_array_of_zero_payload_nodes() {
        // Craft a minimal KV3 v5 payload whose root is KV3_TYPE_ARRAY_TYPED
        // with length u32::MAX and element type KV3_TYPE_NULL.
        let mut b1 = Vec::new();
        b1.extend_from_slice(&0u32.to_le_bytes()); // str_count = 0
        let mut b2 = Vec::new();
        b2.extend_from_slice(&u32::MAX.to_le_bytes()); // bytes4[0] = array len
        b2.push(KV3_TYPE_ARRAY_TYPED);
        b2.push(KV3_TYPE_NULL);
        b2.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

        let mut hdr = Vec::with_capacity(120 + b1.len() + b2.len());
        hdr.extend_from_slice(&KV3_MAGIC_V5);
        hdr.extend_from_slice(&KV3_FORMAT_GENERIC_GUID);
        hdr.extend_from_slice(&0u32.to_le_bytes()); // comp_method = 0
        hdr.extend_from_slice(&0u16.to_le_bytes()); // dict
        hdr.extend_from_slice(&0u16.to_le_bytes()); // frame
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt1
        hdr.extend_from_slice(&1u32.to_le_bytes()); // b1_cnt4
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt8
        hdr.extend_from_slice(&2u32.to_le_bytes()); // cnt_types
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk44
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk48
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk52
        hdr.extend_from_slice(&0u32.to_le_bytes()); // cnt_blobs
        hdr.extend_from_slice(&0u32.to_le_bytes()); // blobs_bytes
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt2
        hdr.extend_from_slice(&0u32.to_le_bytes()); // block_comp_sizes_bytes
        hdr.extend_from_slice(&(b1.len() as u32).to_le_bytes()); // uncomp_b1
        hdr.extend_from_slice(&(b1.len() as u32).to_le_bytes()); // comp_b1
        hdr.extend_from_slice(&(b2.len() as u32).to_le_bytes()); // uncomp_b2
        hdr.extend_from_slice(&(b2.len() as u32).to_le_bytes()); // comp_b2
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt1
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt2
        hdr.extend_from_slice(&1u32.to_le_bytes()); // b2_cnt4
        hdr.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt8
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk104
        hdr.extend_from_slice(&0u32.to_le_bytes()); // cnt_objs
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk112
        hdr.extend_from_slice(&0u32.to_le_bytes()); // unk116
        hdr.extend_from_slice(&b1);
        hdr.extend_from_slice(&b2);

        let err = decode_kv3(&hdr).unwrap_err();
        assert!(err.message().contains("node limit"), "got: {err:?}");
    }

    #[test]
    fn encode_kv3_v5_writes_blob_end_marker_even_for_zero_byte_blobs() {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![("m_emptyBlob".into(), Kv3Node::blob(Vec::new()))]),
        };
        let encoded = encode_kv3_v5(&doc);
        let marker = KV3_END_MARKER.to_le_bytes();
        // Buffer 2 ends with 0xFFEEDD00 and the blob section appends a second 0xFFEEDD00.
        assert_eq!(&encoded[encoded.len() - 8..encoded.len() - 4], &marker);
        assert_eq!(&encoded[encoded.len() - 4..], &marker);
        let decoded = decode_kv3(&encoded).unwrap();
        assert_eq!(decoded.root, doc.root);
    }

    #[test]
    fn encode_kv3_v5_uses_source2_type_tags_for_int32_zero_one_float_and_uint32() {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![
                ("i0".into(), Kv3Node::int32(0)),
                ("i1".into(), Kv3Node::int32(1)),
                ("f".into(), Kv3Node::plain(Kv3Value::Float(0.5))),
                ("u0".into(), Kv3Node::plain(Kv3Value::UInt32(0))),
                ("u1".into(), Kv3Node::plain(Kv3Value::UInt32(1))),
            ]),
        };
        let encoded = encode_kv3_v5(&doc);
        // Inspect the type table in Buffer 2: [OBJECT(9), INT32(11), INT32(11), FLOAT(19), UINT32_ZERO(26), UINT32_ONE(27)].
        let uncomp_b1 = read_u32(&encoded, 72).unwrap() as usize;
        let uncomp_b2 = read_u32(&encoded, 80).unwrap() as usize;
        let cnt_types = read_u32(&encoded, 40).unwrap() as usize;
        let b2 = &encoded[120 + uncomp_b1..120 + uncomp_b1 + uncomp_b2];
        let types_start = b2.len() - 4 - cnt_types;
        assert_eq!(
            &b2[types_start..types_start + cnt_types],
            &[
                KV3_TYPE_OBJECT,
                KV3_TYPE_INT32,
                KV3_TYPE_INT32,
                KV3_TYPE_FLOAT,
                KV3_TYPE_UINT32_ZERO,
                KV3_TYPE_UINT32_ONE,
            ]
        );
        let decoded = decode_kv3(&encoded).unwrap();
        assert_eq!(decoded.root, doc.root);
    }
}
