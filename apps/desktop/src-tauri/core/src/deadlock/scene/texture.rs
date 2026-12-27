//! Reads compiled textures (`.vtex_c`) and keeps them in the compressed form the
//! graphics card uses.

use crate::deadlock::hideout::texture;
use crate::deadlock::kv3::{lz4_decompress_block, zstd_decompress};
use crate::scene::texture::{Format, Texture};

const MAX_SIDE: u32 = 8192;

fn format(number: u8) -> Option<Format> {
    Some(match number {
        1 => Format::Bc1,
        2 => Format::Bc3,
        4 | 28 => Format::Rgba8,
        19 => Format::Bc6h,
        20 => Format::Bc7,
        21 => Format::Bc5,
        27 => Format::Bc4,
        _ => return None,
    })
}

/// `max_side` picks the first level that fits. Cube maps are refused.
pub fn read(raw: &[u8], max_side: u32) -> Result<Texture, String> {
    levels(raw, max_side).ok_or_else(|| "This texture could not be read.".into())
}

fn levels(raw: &[u8], max_side: u32) -> Option<Texture> {
    let (header, sizes, mut stream) = texture::parse(raw)?;
    let side = |full: u32, level: u32| full.checked_shr(level).unwrap_or(0).max(1);
    let size = |level: u32| (side(header.width, level), side(header.height, level));
    if header.width == 0 || header.height == 0 || header.mips > 16 {
        return None;
    }
    let max_side = max_side.min(MAX_SIDE);
    let first = (0..header.mips).find(|&level| {
        let (w, h) = size(level);
        w.max(h) <= max_side
    });
    let first = first.unwrap_or(header.mips - 1);
    let (width, height) = size(first);
    if width.max(height) > MAX_SIDE {
        return None;
    }
    let kind = format(header.format);
    // The graphics card takes compressed pictures only in whole blocks of four.
    let plain = match kind {
        None => true,
        Some(Format::Rgba8) => false,
        Some(_) => width % 4 != 0 || height % 4 != 0,
    };
    if plain {
        let image = texture::decode(raw, max_side)?;
        return Some(Texture {
            width: image.width,
            height: image.height,
            format: Format::Rgba8,
            mips: vec![image.rgba],
            clamp: header.clamp,
            alpha: true,
        });
    }
    let kind = kind?;
    let mut mips = Vec::new();
    // The file starts with the smallest.
    for level in (first..header.mips).rev() {
        let (w, h) = size(level);
        let full = kind.size(w, h);
        let stored = match sizes.get(level as usize) {
            Some(&s) if header.mip_compression != 0 && (s as usize) < full => s as usize,
            _ => full,
        };
        let bytes = stream.get(..stored)?;
        stream = &stream[stored..];
        let mut mip = match (stored < full, header.mip_compression) {
            (false, _) => bytes.to_vec(),
            (true, 1) => lz4_decompress_block(bytes, full).ok()?,
            (true, 2) => zstd_decompress(bytes, full).ok()?,
            _ => return None,
        };
        if mip.len() != full {
            return None;
        }
        if header.format == 28 {
            for pixel in mip.as_chunks_mut::<4>().0 {
                pixel.swap(0, 2);
            }
        }
        mips.push(mip);
    }
    mips.reverse();
    Some(Texture {
        width,
        height,
        format: kind,
        mips,
        clamp: header.clamp,
        alpha: matches!(kind, Format::Rgba8 | Format::Bc3 | Format::Bc7),
    })
}

#[cfg(test)]
pub mod testing {
    /// A `.vtex_c` with uncompressed levels, `data` starting with the smallest.
    pub fn vtex(format: u8, w: u16, h: u16, mips: u8, data: &[u8]) -> Vec<u8> {
        let mut b = vec![0u8; 28 + 40];
        b[8..12].copy_from_slice(&8u32.to_le_bytes());
        b[12..16].copy_from_slice(&1u32.to_le_bytes());
        b[16..20].copy_from_slice(b"DATA");
        b[20..24].copy_from_slice(&8u32.to_le_bytes());
        b[24..28].copy_from_slice(&40u32.to_le_bytes());
        b[28 + 20..28 + 22].copy_from_slice(&w.to_le_bytes());
        b[28 + 22..28 + 24].copy_from_slice(&h.to_le_bytes());
        b[28 + 24] = 1;
        b[28 + 26] = format;
        b[28 + 27] = mips;
        let size = b.len() as u32;
        b[..4].copy_from_slice(&size.to_le_bytes());
        b.extend_from_slice(data);
        b
    }
}

#[cfg(test)]
mod tests {
    use super::testing::vtex;
    use super::*;

    fn three_levels() -> Vec<u8> {
        let mut data = vec![1; 16];
        data.extend([2; 16]);
        data.extend([3; 64]);
        vtex(20, 8, 8, 3, &[&[9; 16][..], &data[16..]].concat())
    }

    #[test]
    fn keeps_levels_as_they_are_largest_first() {
        let t = read(&three_levels(), 1024).unwrap();
        assert_eq!((t.width, t.format, t.mips.len()), (8, Format::Bc7, 3));
        assert_eq!(t.mips[0], [3; 64]);
        assert_eq!(t.mips[2], [9; 16]);
        let small = read(&three_levels(), 4).unwrap();
        assert_eq!((small.width, small.mips.len()), (4, 2));
    }

    #[test]
    fn unpacks_sizes_the_card_cannot_take() {
        let t = read(&vtex(1, 2, 2, 1, &[0, 0xf8, 0, 0, 0, 0, 0, 0]), 64).unwrap();
        assert_eq!((t.format, t.mips[0].len()), (Format::Rgba8, 16));
        assert_eq!(t.mips[0][..4], [255, 0, 0, 255]);
    }

    #[test]
    fn refuses_damaged_files() {
        let good = three_levels();
        for cut in 0..good.len() {
            assert!(read(&good[..cut], 1024).is_err());
        }
        for at in 0..68 {
            for value in [0, 1, 0x7f, 0xff] {
                let mut bad = good.clone();
                bad[at] = value;
                let _ = read(&bad, 1024);
            }
        }
    }
}
