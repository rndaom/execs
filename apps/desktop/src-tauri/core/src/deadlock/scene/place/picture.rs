//! Reads compiled textures as the graphics card takes them, including the
//! layered and three-dimensional ones that hold a map's light.

use std::ops::Range;

use super::model::Contents;
use super::shrink;
use crate::deadlock::hideout::bc7;
use crate::deadlock::hideout::kv::text;
use crate::deadlock::kv3::{lz4_decompress_block, Kv3Node};
use crate::deadlock::scene::files::compiled;
use crate::scene::bsp::spread;
use crate::scene::files::GameFiles;
use crate::scene::texture::{Format, Texture};

const HEAD_BYTES: usize = 64 * 1024;
const MAX_SIDE: u32 = 16384;
const MAX_SINGLE: u32 = 2048;
const MAX_LEVEL_BYTES: usize = 128 << 20;
const CUBE: u16 = 1 << 4;
const CLAMP: u16 = 1 | 1 << 1;

pub struct Picture {
    file: String,
    pub width: u32,
    pub height: u32,
    pub depth: u32,
    /// Six when it surrounds the camera.
    pub sides: u32,
    pub format: Format,
    /// Average colour, linear.
    pub average: [f32; 3],
    clamp: [bool; 2],
    /// Where each level lies in the file, largest first, and its unpacked size.
    levels: Vec<(Range<usize>, usize)>,
    packing: u32,
    /// The format in the file, when it has to be rewritten.
    raw: u8,
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    let bytes = b.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

fn format(id: u8) -> Option<Format> {
    Some(match id {
        1 => Format::Bc1,
        2 => Format::Bc3,
        3 | 4 | 22 | 28 | 32 | 33 => Format::Rgba8,
        19 => Format::Bc6h,
        20 => Format::Bc7,
        21 => Format::Bc5,
        27 => Format::Bc4,
        _ => return None,
    })
}

/// Bytes of one pixel in the file, for the plain formats.
fn pixel(id: u8) -> Option<usize> {
    match id {
        4 | 28 => Some(4),
        22 => Some(2),
        3 | 32 | 33 => Some(1),
        _ => None,
    }
}

impl Picture {
    /// `path` ends in `.vtex`.
    pub fn open(files: &GameFiles, path: &str) -> Option<Self> {
        let file = compiled(path);
        let head = files.read_part(&file, 0, HEAD_BYTES)?;
        let contents = Contents::read(&head)?;
        let d = head.get(contents.find(b"DATA")?)?;
        let flags = u16_at(d, 2)?;
        let side = |at| u16_at(d, at).map(|v| u32::from(v).max(1));
        let (width, height, depth) = (side(20)?, side(22)?, side(24)?);
        let raw = *d.get(26)?;
        let format = format(raw)?;
        if width.max(height).max(depth) > MAX_SIDE {
            return None;
        }
        let sides = if flags & CUBE != 0 { 6 } else { 1 };
        let volume = flags & 1 << 5 != 0;
        let count = u32::from(*d.get(27)?).clamp(1, 15);
        let (mut packing, mut stored) = (0, Vec::new());
        let extra = 32usize.checked_add(u32_at(d, 32)? as usize)?;
        for i in 0..(u32_at(d, 36)? as usize).min(16) {
            let at = extra.checked_add(i * 12)?;
            if u32_at(d, at)? == 5 {
                let at = (at + 4).checked_add(u32_at(d, at + 4)? as usize)?;
                packing = u32_at(d, at)?;
                let list = (at + 4).checked_add(u32_at(d, at + 4)? as usize)?;
                let sizes = 0..(u32_at(d, at + 8)? as usize).min(16);
                stored = sizes
                    .map(|m| u32_at(d, list.checked_add(m * 4)?))
                    .collect::<Option<Vec<u32>>>()?;
            }
        }
        // The smallest level comes first in the file.
        let mut at = contents.end;
        let mut levels = Vec::new();
        for m in (0..count).rev() {
            let (w, h) = ((width >> m).max(1), (height >> m).max(1));
            let layers = if volume { (depth >> m).max(1) } else { depth };
            let one = match pixel(raw) {
                Some(bytes) => w as usize * h as usize * bytes,
                None => format.size(w, h),
            };
            let full = one.checked_mul((layers * sides) as usize)?;
            let size = match stored.get(m as usize) {
                Some(&size) if packing != 0 && (size as usize) < full => size as usize,
                _ => full,
            };
            levels.push((at..at.checked_add(size)?, full));
            at = levels.last()?.0.end;
        }
        levels.reverse();
        let average = [4, 8, 12].map(|at| f32::from_bits(u32_at(d, at).unwrap_or(0)));
        Some(Self {
            file,
            width,
            height,
            depth,
            sides,
            format,
            average: average.map(|v| {
                if v.is_finite() {
                    v.clamp(0.0, 1.0)
                } else {
                    0.5
                }
            }),
            clamp: [flags & CLAMP & 1 != 0, flags & CLAMP & 2 != 0],
            levels,
            packing,
            raw,
        })
    }

    /// Bytes of a level as they are in the file, when it is not packed.
    pub fn part(&self, files: &GameFiles, start: usize, len: usize) -> Option<Vec<u8>> {
        let (range, full) = self.levels.first()?;
        if range.len() != *full || start.checked_add(len)? > *full {
            return None;
        }
        let bytes = files.read_part(&self.file, range.start + start, len)?;
        (bytes.len() == len).then_some(bytes)
    }

    pub fn level(&self, files: &GameFiles, level: usize) -> Option<Vec<u8>> {
        let (range, full) = self.levels.get(level)?.clone();
        let wider = pixel(self.raw).map_or(1, |bytes| 4 / bytes);
        if full > MAX_LEVEL_BYTES / wider {
            return None;
        }
        let bytes = files.read_part(&self.file, range.start, range.len())?;
        let bytes = match self.packing {
            _ if range.len() == full => bytes,
            1 => lz4_decompress_block(&bytes, full).ok()?,
            _ => return None,
        };
        if bytes.len() != full {
            return None;
        }
        let gray = |v: u8, a: u8| [v, v, v, a];
        Some(match self.raw {
            28 => {
                let all = bytes.as_chunks::<4>().0.iter();
                all.flat_map(|p| [p[2], p[1], p[0], p[3]]).collect()
            }
            22 => {
                let all = bytes.as_chunks::<2>().0.iter();
                all.flat_map(|p| gray(p[0], p[1])).collect()
            }
            3 | 33 => bytes.iter().flat_map(|&v| gray(v, 255)).collect(),
            32 => bytes.iter().flat_map(|&v| gray(255, v)).collect(),
            _ => bytes,
        })
    }

    /// The first level no larger than `side`. Pictures without smaller levels
    /// may be somewhat larger.
    fn from(&self, side: u32) -> Option<usize> {
        let large = |m: usize| (self.width >> m).max(self.height >> m);
        let last = self.levels.len().checked_sub(1)?;
        let first = (0..last).find(|&m| large(m) <= side).unwrap_or(last);
        (large(first) <= side.max(MAX_SINGLE)).then_some(first)
    }

    /// The levels no larger than `side`. `clear` says that its transparency counts.
    pub fn texture(&self, files: &GameFiles, side: u32, clear: bool) -> Option<Texture> {
        if self.depth * self.sides != 1 {
            return None;
        }
        let first = self.from(side)?;
        let mips = (first..self.levels.len()).map(|m| self.level(files, m));
        let made = self.made(first, mips.collect::<Option<_>>()?, self.clamp);
        Some(smaller(&made, side, clear).unwrap_or(made))
    }

    /// The pictures around the camera, one per side.
    pub fn faces(&self, files: &GameFiles, side: u32) -> Option<Vec<Texture>> {
        let first = self.from(side)?;
        let count = self.sides as usize;
        let mut faces = vec![Vec::new(); count];
        for m in first..self.levels.len() {
            let level = self.level(files, m)?;
            let one = (level.len() / count).max(1);
            for (face, part) in faces.iter_mut().zip(level.chunks_exact(one)) {
                face.push(part.to_vec());
            }
        }
        let made = |mips| self.made(first, mips, [true; 2]);
        Some(faces.into_iter().map(made).collect())
    }

    fn made(&self, first: usize, mips: Vec<Vec<u8>>, clamp: [bool; 2]) -> Texture {
        Texture {
            width: (self.width >> first).max(1),
            height: (self.height >> first).max(1),
            format: self.format,
            mips,
            clamp,
            alpha: false,
        }
    }
}

/// Smaller levels for a picture that was stored without any. Those with
/// transparent parts stay as they are.
fn smaller(large: &Texture, side: u32, clear: bool) -> Option<Texture> {
    let (width, height) = (large.width as usize, large.height as usize);
    let whole = width.is_multiple_of(4) && height.is_multiple_of(4);
    if large.mips.len() != 1 || large.width.max(large.height) <= side || !whole {
        return None;
    }
    let gray = match large.format {
        Format::Bc7 => false,
        Format::Bc4 => true,
        _ => return None,
    };
    let across = width / 4;
    let lines: Vec<&[u8]> = large.mips[0]
        .chunks(across * if gray { 8 } else { 16 })
        .collect();
    // Four lines of pixels at a time.
    let lines = spread(&lines, |line| {
        let mut out = vec![[0u8; 3]; width * 4];
        let mut opaque = true;
        for (x, block) in line.chunks(if gray { 8 } else { 16 }).enumerate() {
            let mut pixels = [[255u8; 4]; 16];
            if gray {
                pixels = bc4_pixels(block).map(|v| [v, v, v, 255]);
            } else {
                bc7::decode_block(block, &mut pixels);
            }
            opaque &= pixels.iter().all(|p| p[3] >= 250);
            for (i, p) in pixels.iter().enumerate() {
                out[i / 4 * width + x * 4 + i % 4] = [p[0], p[1], p[2]];
            }
        }
        (opaque || !clear).then_some(out)
    });
    let pixels = lines.into_iter().collect::<Option<Vec<_>>>()?.concat();
    let mut level = pixels
        .iter()
        .map(|p| p.map(|v| f32::from(v) / 255.0))
        .collect::<Vec<_>>();
    let (mut w, mut h) = (width, height);
    let mut mips = Vec::new();
    let mut size = None;
    while w > 1 || h > 1 {
        let (from, tall) = (w, h);
        (w, h) = ((w / 2).max(1), (h / 2).max(1));
        level = (0..w * h)
            .map(|i| {
                let (x, y) = (i % w * 2, i / w * 2);
                let at = |x: usize, y: usize| level[y.min(tall - 1) * from + x.min(from - 1)];
                let four = [at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)];
                [0, 1, 2].map(|k| four.iter().map(|p| p[k]).sum::<f32>() / 4.0)
            })
            .collect();
        if w.max(h) as u32 > side {
            continue;
        }
        size.get_or_insert((w, h));
        let mut bytes = Vec::new();
        for by in 0..h.div_ceil(4) {
            for bx in 0..w.div_ceil(4) {
                let block: [[f32; 3]; 16] = std::array::from_fn(|i| {
                    let (x, y) = ((bx * 4 + i % 4).min(w - 1), (by * 4 + i / 4).min(h - 1));
                    level[y * w + x]
                });
                if gray {
                    bytes.extend(shrink::bc4(&block.map(|p| p[0])));
                } else {
                    bytes.extend(shrink::bc1(&block));
                }
            }
        }
        mips.push(bytes);
    }
    let (w, h) = size?;
    Some(Texture {
        width: w as u32,
        height: h as u32,
        format: if gray { Format::Bc4 } else { Format::Bc1 },
        mips,
        clamp: large.clamp,
        alpha: false,
    })
}

fn bc4_pixels(block: &[u8]) -> [u8; 16] {
    let Some(block) = block.first_chunk::<8>() else {
        return [0; 16];
    };
    let (a, b) = (i32::from(block[0]), i32::from(block[1]));
    let bits = u64::from_le_bytes(*block) >> 16;
    std::array::from_fn(|i| {
        let v = match (bits >> (3 * i) & 7) as i32 {
            0 => a,
            1 => b,
            k if a > b => ((8 - k) * a + (k - 1) * b) / 7,
            6 => 0,
            7 => 255,
            k => ((6 - k) * a + (k - 1) * b) / 5,
        };
        v as u8
    })
}

/// The path in a texture parameter, without `_c`.
pub fn path(param: &Kv3Node) -> Option<String> {
    let path = text(param, "m_pValue").trim_end_matches("_c");
    (!path.is_empty()).then(|| path.to_string())
}
