//! Decodes one mip level of a compiled texture (`.vtex_c`) to RGBA8.

use crate::deadlock::kv3::lz4_decompress_block;

#[derive(Debug, Clone, Copy)]
pub struct Header {
    pub width: u32,
    pub height: u32,
    pub depth: u32,
    pub format: u8,
    pub mips: u32,
    /// 0 none, 1 LZ4, 2 zstd.
    pub mip_compression: u32,
    /// Whether it repeats sideways and downwards or ends at its edge.
    pub clamp: [bool; 2],
}

pub struct Image {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Header, per-mip compressed sizes (smallest index = largest mip) and the pixel
/// stream that follows the resource.
pub(in crate::deadlock) fn parse(raw: &[u8]) -> Option<(Header, Vec<u32>, &[u8])> {
    let file_size = u32_at(raw, 0)? as usize;
    let block_offset = u32_at(raw, 8)? as usize;
    let block_count = u32_at(raw, 12)? as usize;
    let mut data = None;
    for i in 0..block_count.min(32) {
        let e = 8 + block_offset + i * 12;
        if raw.get(e..e + 4)? == b"DATA" {
            let rel = u32_at(raw, e + 4)? as usize;
            let size = u32_at(raw, e + 8)? as usize;
            data = raw.get(e + 4 + rel..e + 4 + rel + size);
            break;
        }
    }
    let d = data?;
    let mut header = Header {
        width: u32::from(u16_at(d, 20)?),
        height: u32::from(u16_at(d, 22)?),
        depth: u32::from(u16_at(d, 24)?).max(1),
        format: *d.get(26)?,
        mips: u32::from(*d.get(27)?).max(1),
        mip_compression: 0,
        clamp: [false; 2],
    };
    let flags = u16_at(d, 2)?;
    header.clamp = [flags & 0x1 != 0, flags & 0x2 != 0];
    // Cube maps, volumes and lists of textures are not drawn by the preview.
    if flags & 0x70 != 0 || header.depth != 1 || header.mips > 16 {
        return None;
    }
    let extra_offset = u32_at(d, 32)? as usize;
    let extra_count = u32_at(d, 36)? as usize;
    let mut sizes = Vec::new();
    for i in 0..extra_count.min(16) {
        let e = 32 + extra_offset + i * 12;
        let kind = u32_at(d, e)?;
        let at = e + 4 + u32_at(d, e + 4)? as usize;
        if kind == 5 {
            header.mip_compression = u32_at(d, at)?;
            let list = at + 4 + u32_at(d, at + 4)? as usize;
            let count = u32_at(d, at + 8)? as usize;
            sizes = (0..count.min(16))
                .map(|m| u32_at(d, list + m * 4))
                .collect::<Option<Vec<u32>>>()?;
        }
    }
    Some((header, sizes, raw.get(file_size..)?))
}

pub fn header(raw: &[u8]) -> Option<Header> {
    parse(raw).map(|(header, ..)| header)
}

fn block_bytes(format: u8) -> Option<usize> {
    match format {
        1 | 27 => Some(8),
        2 | 20 | 21 => Some(16),
        _ => None,
    }
}

fn pixel_bytes(format: u8) -> Option<usize> {
    match format {
        4 | 28 => Some(4),
        3 | 33 | 32 => Some(1),
        22 => Some(2),
        _ => None,
    }
}

fn mip_len(format: u8, w: u32, h: u32) -> Option<usize> {
    if let Some(b) = block_bytes(format) {
        Some(w.div_ceil(4) as usize * h.div_ceil(4) as usize * b)
    } else {
        pixel_bytes(format).map(|p| w as usize * h as usize * p)
    }
}

/// Decodes the largest mip that fits within `max_size` on both sides.
pub fn decode(raw: &[u8], max_size: u32) -> Option<Image> {
    let (h, sizes, mut stream) = parse(raw)?;
    let mut level = 0;
    while level + 1 < h.mips && (h.width >> level).max(h.height >> level) > max_size {
        level += 1;
    }
    // Mips are stored smallest first.
    for m in (level..h.mips).rev() {
        let w = (h.width >> m).max(1);
        let hh = (h.height >> m).max(1);
        let full = mip_len(h.format, w, hh)?;
        let stored = match sizes.get(m as usize) {
            Some(&s) if h.mip_compression != 0 && (s as usize) < full => s as usize,
            _ => full,
        };
        let bytes = stream.get(..stored)?;
        stream = &stream[stored..];
        if m != level {
            continue;
        }
        let pixels = if stored < full {
            if h.mip_compression != 1 {
                return None;
            }
            lz4_decompress_block(bytes, full).ok()?
        } else {
            bytes.to_vec()
        };
        let rgba = to_rgba(h.format, w, hh, &pixels)?;
        return Some(Image {
            width: w,
            height: hh,
            rgba,
        });
    }
    None
}

fn to_rgba(format: u8, w: u32, h: u32, src: &[u8]) -> Option<Vec<u8>> {
    let (w, h) = (w as usize, h as usize);
    let mut out = vec![0u8; w * h * 4];
    match format {
        4 => out.copy_from_slice(src.get(..w * h * 4)?),
        28 => {
            for (o, s) in out
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(src.as_chunks::<4>().0)
            {
                o.copy_from_slice(&[s[2], s[1], s[0], s[3]]);
            }
        }
        3 | 33 => {
            for (o, &s) in out.as_chunks_mut::<4>().0.iter_mut().zip(src) {
                o.copy_from_slice(&[s, s, s, 255]);
            }
        }
        32 => {
            for (o, &s) in out.as_chunks_mut::<4>().0.iter_mut().zip(src) {
                o.copy_from_slice(&[255, 255, 255, s]);
            }
        }
        22 => {
            for (o, s) in out
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(src.as_chunks::<2>().0)
            {
                o.copy_from_slice(&[s[0], s[0], s[0], s[1]]);
            }
        }
        _ => {
            let bytes = block_bytes(format)?;
            let bw = w.div_ceil(4);
            for (i, block) in src.chunks_exact(bytes).take(bw * h.div_ceil(4)).enumerate() {
                let mut px = [[0u8; 4]; 16];
                match format {
                    1 => bc1(block, &mut px, false),
                    2 => {
                        bc1(&block[8..], &mut px, true);
                        let a = bc4(&block[..8]);
                        for (p, a) in px.iter_mut().zip(a) {
                            p[3] = a;
                        }
                    }
                    27 => {
                        for (p, v) in px.iter_mut().zip(bc4(block)) {
                            *p = [v, v, v, 255];
                        }
                    }
                    21 => {
                        let r = bc4(&block[..8]);
                        let g = bc4(&block[8..]);
                        for (j, p) in px.iter_mut().enumerate() {
                            *p = [r[j], g[j], 0, 255];
                        }
                    }
                    20 => super::bc7::decode_block(block, &mut px),
                    _ => return None,
                }
                let (bx, by) = (i % bw * 4, i / bw * 4);
                for (j, p) in px.iter().enumerate() {
                    let (x, y) = (bx + j % 4, by + j / 4);
                    if x < w && y < h {
                        out[(y * w + x) * 4..][..4].copy_from_slice(p);
                    }
                }
            }
        }
    }
    Some(out)
}

fn rgb565(v: u16) -> [u8; 3] {
    let r = (v >> 11) & 31;
    let g = (v >> 5) & 63;
    let b = v & 31;
    [
        ((r << 3) | (r >> 2)) as u8,
        ((g << 2) | (g >> 4)) as u8,
        ((b << 3) | (b >> 2)) as u8,
    ]
}

fn bc1(block: &[u8], out: &mut [[u8; 4]; 16], four_color: bool) {
    let c0 = u16::from_le_bytes([block[0], block[1]]);
    let c1 = u16::from_le_bytes([block[2], block[3]]);
    let (a, b) = (rgb565(c0), rgb565(c1));
    let mix = |x: u8, y: u8, wx: u16, wy: u16| {
        ((u16::from(x) * wx + u16::from(y) * wy) / (wx + wy)) as u8
    };
    let mut palette = [
        [a[0], a[1], a[2], 255],
        [b[0], b[1], b[2], 255],
        [0; 4],
        [0; 4],
    ];
    if four_color || c0 > c1 {
        palette[2] = [
            mix(a[0], b[0], 2, 1),
            mix(a[1], b[1], 2, 1),
            mix(a[2], b[2], 2, 1),
            255,
        ];
        palette[3] = [
            mix(a[0], b[0], 1, 2),
            mix(a[1], b[1], 1, 2),
            mix(a[2], b[2], 1, 2),
            255,
        ];
    } else {
        palette[2] = [
            mix(a[0], b[0], 1, 1),
            mix(a[1], b[1], 1, 1),
            mix(a[2], b[2], 1, 1),
            255,
        ];
        palette[3] = [0, 0, 0, 0];
    }
    let bits = u32::from_le_bytes([block[4], block[5], block[6], block[7]]);
    for (i, p) in out.iter_mut().enumerate() {
        *p = palette[((bits >> (i * 2)) & 3) as usize];
    }
}

fn bc4(block: &[u8]) -> [u8; 16] {
    let (a0, a1) = (u32::from(block[0]), u32::from(block[1]));
    let mut palette = [0u8; 8];
    palette[0] = a0 as u8;
    palette[1] = a1 as u8;
    if a0 > a1 {
        for i in 1..7 {
            palette[i + 1] = (((7 - i as u32) * a0 + i as u32 * a1) / 7) as u8;
        }
    } else {
        for i in 1..5 {
            palette[i + 1] = (((5 - i as u32) * a0 + i as u32 * a1) / 5) as u8;
        }
        palette[6] = 0;
        palette[7] = 255;
    }
    let mut bits = 0u64;
    for (i, &b) in block[2..8].iter().enumerate() {
        bits |= u64::from(b) << (8 * i);
    }
    let mut out = [0u8; 16];
    for (i, o) in out.iter_mut().enumerate() {
        *o = palette[((bits >> (3 * i)) & 7) as usize];
    }
    out
}
