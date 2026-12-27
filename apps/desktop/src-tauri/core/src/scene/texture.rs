//! Reads VTF textures and keeps them in the compressed form the graphics card
//! uses, so nothing is decoded, re-encoded or held twice.

const COMPRESSED_ONE: i32 = 13;
const COMPRESSED_ONE_ALPHA: i32 = 20;
const COMPRESSED_THREE: i32 = 14;
const COMPRESSED_FIVE: i32 = 15;
const MAX_SIDE: u32 = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Bc1,
    Bc2,
    Bc3,
    /// One channel.
    Bc4,
    /// Two channels.
    Bc5,
    /// Light brighter than white, without alpha or negative values.
    Bc6h,
    Bc7,
    Rgba8,
    /// Three colours sharing one exponent, for baked light brighter than white.
    Rgb9e5,
}

impl Format {
    pub fn name(self) -> &'static str {
        match self {
            Self::Bc1 => "bc1",
            Self::Bc2 => "bc2",
            Self::Bc3 => "bc3",
            Self::Bc4 => "bc4",
            Self::Bc5 => "bc5",
            Self::Bc6h => "bc6h",
            Self::Bc7 => "bc7",
            Self::Rgba8 => "rgba8",
            Self::Rgb9e5 => "rgb9e5",
        }
    }

    pub fn size(self, width: u32, height: u32) -> usize {
        let blocks = width.div_ceil(4) as usize * height.div_ceil(4) as usize;
        match self {
            Self::Bc1 | Self::Bc4 => blocks * 8,
            Self::Bc2 | Self::Bc3 | Self::Bc5 | Self::Bc6h | Self::Bc7 => blocks * 16,
            Self::Rgba8 | Self::Rgb9e5 => width as usize * height as usize * 4,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Texture {
    pub width: u32,
    pub height: u32,
    pub format: Format,
    /// Largest first, down to the smallest the file has.
    pub mips: Vec<Vec<u8>>,
    pub clamp: [bool; 2],
    /// The file says its alpha channel means something.
    pub alpha: bool,
}

fn u16_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes(
        b.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn i32_at(b: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Bytes one pixel takes in the uncompressed formats.
fn pixel_bytes(format: i32) -> Option<usize> {
    Some(match format {
        0 | 1 | 11 | 12 | 16 | 23 => 4,
        2 | 3 | 9 | 10 => 3,
        4 | 6 | 17 | 18 | 19 | 21 | 22 => 2,
        5 | 7 | 8 => 1,
        24 | 25 => 8,
        _ => return None,
    })
}

fn level_bytes(format: i32, w: u32, h: u32) -> Option<usize> {
    match format {
        COMPRESSED_ONE | COMPRESSED_ONE_ALPHA => Some(Format::Bc1.size(w, h)),
        COMPRESSED_THREE | COMPRESSED_FIVE => Some(Format::Bc3.size(w, h)),
        _ => Some(pixel_bytes(format)? * w as usize * h as usize),
    }
}

fn to_rgba(format: i32, src: &[u8]) -> Option<Vec<u8>> {
    let step = pixel_bytes(format)?;
    let mut out = Vec::with_capacity(src.len() / step * 4);
    for p in src.chunks_exact(step) {
        let five = |v: u16| ((v & 31) << 3 | (v & 31) >> 2) as u8;
        let six = |v: u16| ((v & 63) << 2 | (v & 63) >> 4) as u8;
        out.extend_from_slice(&match format {
            0 => [p[0], p[1], p[2], p[3]],
            1 => [p[3], p[2], p[1], p[0]],
            11 => [p[1], p[2], p[3], p[0]],
            12 => [p[2], p[1], p[0], p[3]],
            16 => [p[2], p[1], p[0], 255],
            2 | 9 => [p[0], p[1], p[2], 255],
            3 | 10 => [p[2], p[1], p[0], 255],
            4 => {
                let v = u16::from_le_bytes([p[0], p[1]]);
                [five(v), six(v >> 5), five(v >> 11), 255]
            }
            17 => {
                let v = u16::from_le_bytes([p[0], p[1]]);
                [five(v >> 11), six(v >> 5), five(v), 255]
            }
            18 | 21 => {
                let v = u16::from_le_bytes([p[0], p[1]]);
                let a = if format == 21 && v >> 15 == 0 { 0 } else { 255 };
                [five(v >> 10), five(v >> 5), five(v), a]
            }
            19 => [
                (p[1] & 15) * 17,
                (p[0] >> 4) * 17,
                (p[0] & 15) * 17,
                (p[1] >> 4) * 17,
            ],
            5 => [p[0], p[0], p[0], 255],
            6 => [p[0], p[0], p[0], p[1]],
            8 => [255, 255, 255, p[0]],
            22 | 23 => [p[0], p[1], 255, 255],
            _ => return None,
        });
    }
    Some(out)
}

/// `max_side` picks the first level that fits; `frame` counts from 0 and stops at the last one.
pub fn read(bytes: &[u8], max_side: u32, frame: u32) -> Result<Texture, String> {
    parse(bytes, max_side, frame).ok_or_else(|| "This texture could not be read.".into())
}

fn parse(b: &[u8], max_side: u32, frame: u32) -> Option<Texture> {
    if b.get(..4)? != b"VTF\0" || i32_at(b, 4)? != 7 {
        return None;
    }
    let minor = i32_at(b, 8)?;
    let header = usize::try_from(i32_at(b, 12)?).ok()?;
    let (width, height) = (u16_at(b, 16)?, u16_at(b, 18)?);
    let flags = i32_at(b, 20)?;
    let frames = u16_at(b, 24)?.max(1);
    let format = i32_at(b, 52)?;
    let levels = u32::from(*b.get(56)?).clamp(1, 16);
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return None;
    }
    let small = i32_at(b, 57)?;
    let small_bytes = match (small, *b.get(61)?, *b.get(62)?) {
        (-1, ..) | (_, 0, _) | (_, _, 0) => 0,
        (f, w, h) => level_bytes(f, u32::from(w), u32::from(h))?,
    };
    let mut at = header.checked_add(small_bytes)?;
    if minor >= 3 {
        for i in 0..usize::try_from(i32_at(b, 68)?).ok()?.min(64) {
            if b.get(80 + i * 8..83 + i * 8)? == [0x30, 0, 0] {
                at = usize::try_from(i32_at(b, 84 + i * 8)?).ok()?;
            }
        }
    }
    let faces = match flags & 0x4000 != 0 {
        false => 1,
        true if minor < 5 && u16_at(b, 26)? != 0xffff => 7,
        true => 6,
    };
    let side = |v: u32, level: u32| (v >> level).max(1);
    let target = match format {
        COMPRESSED_ONE | COMPRESSED_ONE_ALPHA => Format::Bc1,
        COMPRESSED_THREE => Format::Bc2,
        COMPRESSED_FIVE => Format::Bc3,
        _ => Format::Rgba8,
    };
    let first = (0..levels)
        .find(|&l| side(width, l).max(side(height, l)) <= max_side)
        .unwrap_or(levels - 1);
    let (w, h) = (side(width, first), side(height, first));
    // Graphics cards refuse compressed textures whose sides are not whole blocks.
    let unpack = target != Format::Rgba8 && (w % 4 != 0 || h % 4 != 0);
    let mut mips = Vec::new();
    // Files store the smallest level first.
    for level in (0..levels).rev() {
        let (lw, lh) = (side(width, level), side(height, level));
        let one = level_bytes(format, lw, lh)?;
        if level >= first {
            let start =
                at.checked_add(one.checked_mul((frame.min(frames - 1) * faces) as usize)?)?;
            let data = b.get(start..start.checked_add(one)?)?;
            mips.push(match target {
                Format::Rgba8 => to_rgba(format, data)?,
                _ if unpack => decode(target, lw, lh, data)?,
                _ => data.to_vec(),
            });
        }
        at = at.checked_add(one.checked_mul((frames * faces) as usize)?)?;
        if level == first {
            break;
        }
    }
    mips.reverse();
    Some(Texture {
        width: w,
        height: h,
        format: if unpack { Format::Rgba8 } else { target },
        mips,
        clamp: [flags & 4 != 0, flags & 8 != 0],
        alpha: flags & 0x3000 != 0,
    })
}

fn rgb565(v: u16) -> [i32; 3] {
    let (r, g, b) = (
        i32::from(v >> 11),
        i32::from(v >> 5 & 63),
        i32::from(v & 31),
    );
    [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2]
}

/// Unpacks the formats VTF files use to RGBA; `None` for the others.
pub fn decode(format: Format, w: u32, h: u32, data: &[u8]) -> Option<Vec<u8>> {
    if format == Format::Rgba8 {
        return Some(data.to_vec());
    }
    if !matches!(format, Format::Bc1 | Format::Bc2 | Format::Bc3) {
        return None;
    }
    let (w, h) = (w as usize, h as usize);
    let bytes = if format == Format::Bc1 { 8 } else { 16 };
    let across = w.div_ceil(4);
    if data.len() < across * h.div_ceil(4) * bytes {
        return None;
    }
    let mut out = vec![0; w * h * 4];
    for (i, block) in data
        .chunks_exact(bytes)
        .take(across * h.div_ceil(4))
        .enumerate()
    {
        let color = &block[bytes - 8..];
        let (c0, c1) = (
            u16::from_le_bytes([color[0], color[1]]),
            u16::from_le_bytes([color[2], color[3]]),
        );
        let (a, b) = (rgb565(c0), rgb565(c1));
        let four = format != Format::Bc1 || c0 > c1;
        let mix = |x: i32, y: i32, d: i32| -> [u8; 3] {
            std::array::from_fn(|k| ((a[k] * x + b[k] * y) / d) as u8)
        };
        let palette = if four {
            [mix(1, 0, 1), mix(0, 1, 1), mix(2, 1, 3), mix(1, 2, 3)]
        } else {
            [mix(1, 0, 1), mix(0, 1, 1), mix(1, 1, 2), [0; 3]]
        };
        let alpha_bits = u64::from_le_bytes([
            block[0], block[1], block[2], block[3], block[4], block[5], block[6], block[7],
        ]);
        let (e0, e1) = (i32::from(block[0]), i32::from(block[1]));
        for p in 0..16 {
            let (x, y) = (i % across * 4 + p % 4, i / across * 4 + p / 4);
            if x >= w || y >= h {
                continue;
            }
            let pick = usize::from(color[4 + p / 4] >> (2 * (p % 4)) & 3);
            let alpha = match format {
                Format::Bc1 => {
                    if four || pick < 3 {
                        255
                    } else {
                        0
                    }
                }
                Format::Bc2 => (alpha_bits >> (4 * p) & 15) as u8 * 17,
                _ => match (alpha_bits >> (16 + 3 * p) & 7) as i32 {
                    0 => e0 as u8,
                    1 => e1 as u8,
                    k if e0 > e1 => (((8 - k) * e0 + (k - 1) * e1) / 7) as u8,
                    6 => 0,
                    7 => 255,
                    k => (((6 - k) * e0 + (k - 1) * e1) / 5) as u8,
                },
            };
            let at = (y * w + x) * 4;
            out[at..at + 3].copy_from_slice(&palette[pick]);
            out[at + 3] = alpha;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vtf(format: i32, w: u16, h: u16, levels: u8, data: &[u8]) -> Vec<u8> {
        let mut b = vec![0; 80];
        b[..4].copy_from_slice(b"VTF\0");
        b[4] = 7;
        b[8] = 2;
        b[12] = 80;
        b[16..18].copy_from_slice(&w.to_le_bytes());
        b[18..20].copy_from_slice(&h.to_le_bytes());
        b[24] = 1;
        b[52..56].copy_from_slice(&format.to_le_bytes());
        b[56] = levels;
        b[57..61].copy_from_slice(&(-1i32).to_le_bytes());
        b.extend_from_slice(data);
        b
    }

    #[test]
    fn keeps_compressed_levels_largest_first() {
        let mut data = vec![1; 8];
        data.extend([2; 8]);
        data.extend([3; 8]);
        data.extend([4; 32]);
        let all = read(&vtf(13, 8, 8, 4, &data), 1024, 0).unwrap();
        assert_eq!((all.width, all.format, all.mips.len()), (8, Format::Bc1, 4));
        assert_eq!(all.mips[0], vec![4; 32]);
        let small = read(&vtf(13, 8, 8, 4, &data), 4, 0).unwrap();
        assert_eq!((small.width, small.mips.len()), (4, 3));
        assert_eq!(small.mips[0], vec![3; 8]);
    }

    #[test]
    fn unpacks_odd_sizes_and_plain_formats() {
        let red = [0x00, 0xf8, 0x00, 0x00, 0, 0, 0, 0];
        let odd = read(&vtf(13, 2, 2, 1, &red), 64, 0).unwrap();
        assert_eq!(odd.format, Format::Rgba8);
        assert_eq!(odd.mips[0][..4], [255, 0, 0, 255]);
        let bgra = read(&vtf(12, 1, 1, 1, &[1, 2, 3, 4]), 64, 0).unwrap();
        assert_eq!(bgra.mips[0], [3, 2, 1, 4]);
    }

    #[test]
    fn refuses_damaged_files() {
        assert!(read(b"VTF\0", 64, 0).is_err());
        assert!(read(&vtf(13, 64, 64, 1, &[0; 8]), 64, 0).is_err());
        assert!(read(&vtf(99, 4, 4, 1, &[0; 64]), 64, 0).is_err());
        let good = vtf(15, 16, 16, 5, &[7; 400]);
        for cut in 0..good.len() {
            let _ = read(&good[..cut], 64, 0);
        }
    }
}
