//! Packs smaller versions of a map's light into the block formats it came in.
//! One line of colours per block is enough for light that has been averaged.

use crate::scene::bsp::{dot, sub, V3};

fn to_half(v: f32) -> f32 {
    let v = v.clamp(0.0, 65504.0);
    let bits = v.to_bits();
    let exponent = (bits >> 23) as i32 - 127 + 15;
    if exponent <= 0 {
        v * 2f32.powi(24)
    } else {
        (exponent * 1024) as f32 + (bits & 0x007f_ffff) as f32 / 8192.0
    }
}

/// The ends of the line the colours lie along, by their spread.
fn line(colors: &[V3; 16]) -> [V3; 2] {
    let (mut low, mut high) = ([f32::MAX; 3], [f32::MIN; 3]);
    for c in colors {
        low = [0, 1, 2].map(|i| low[i].min(c[i]));
        high = [0, 1, 2].map(|i| high[i].max(c[i]));
    }
    let middle = [0, 1, 2].map(|i| (low[i] + high[i]) / 2.0);
    let widest = (0..3)
        .max_by(|&a, &b| (high[a] - low[a]).total_cmp(&(high[b] - low[b])))
        .unwrap_or(0);
    let mut ends = [low, high];
    for i in 0..3 {
        // A colour that falls while the widest one rises runs the other way.
        let same: f32 = colors
            .iter()
            .map(|c| (c[i] - middle[i]) * (c[widest] - middle[widest]))
            .sum();
        if same < 0.0 {
            (ends[0][i], ends[1][i]) = (ends[1][i], ends[0][i]);
        }
    }
    ends
}

/// How far along the line each colour is, from 0 to `steps`.
fn along(colors: &[V3; 16], [a, b]: [V3; 2], steps: f32) -> [u32; 16] {
    let way = sub(b, a);
    let whole = dot(way, way);
    colors.map(|c| {
        if whole <= 0.0 {
            return 0;
        }
        (dot(sub(c, a), way) / whole * steps)
            .round()
            .clamp(0.0, steps) as u32
    })
}

/// The mode with one pair of ends, ten bits each.
pub fn bc6h(colors: &[V3; 16]) -> [u8; 16] {
    let halves = colors.map(|c| c.map(to_half));
    let mut ends = line(&halves);
    let mut index = along(&halves, ends, 15.0);
    if index[0] > 7 {
        ends.swap(0, 1);
        index = index.map(|i| 15 - i);
    }
    let mut bits = 3u128;
    let mut at = 5;
    let mut put = |v: u32, n: u32| {
        bits |= u128::from(v) << at;
        at += n;
    };
    for c in ends.iter().flatten() {
        put((c / 31.0 - 0.5).round().clamp(0.0, 1023.0) as u32, 10);
    }
    for (i, v) in index.iter().enumerate() {
        put(*v, if i == 0 { 3 } else { 4 });
    }
    bits.to_le_bytes()
}

/// Colours from 0 to 1.
pub fn bc1(colors: &[V3; 16]) -> [u8; 8] {
    let pack = |c: V3| {
        let on = |v: f32, top: f32| (v * top).round().clamp(0.0, top) as u16;
        on(c[0], 31.0) << 11 | on(c[1], 63.0) << 5 | on(c[2], 31.0)
    };
    let mut ends = line(colors);
    if pack(ends[0]) < pack(ends[1]) {
        ends.swap(0, 1);
    }
    let (a, b) = (pack(ends[0]), pack(ends[1]));
    let mut picks = 0u32;
    if a != b {
        for (i, v) in along(colors, ends, 3.0).iter().enumerate() {
            picks |= [0, 2, 3, 1][*v as usize] << (2 * i);
        }
    }
    let ([a0, a1], [b0, b1], [p0, p1, p2, p3]) =
        (a.to_le_bytes(), b.to_le_bytes(), picks.to_le_bytes());
    [a0, a1, b0, b1, p0, p1, p2, p3]
}

pub fn bc4(values: &[f32; 16]) -> [u8; 8] {
    let bytes = values.map(|v| (v * 255.0).round().clamp(0.0, 255.0));
    let low = bytes.iter().copied().fold(255.0, f32::min);
    let high = bytes.iter().copied().fold(0.0, f32::max);
    let mut bits = high as u64 | (low as u64) << 8;
    if high > low {
        for (i, v) in bytes.iter().enumerate() {
            let step = ((high - v) / (high - low) * 7.0).round() as usize;
            bits |= [0, 2, 3, 4, 5, 6, 7, 1][step] << (16 + 3 * i);
        }
    }
    bits.to_le_bytes()
}

#[cfg(test)]
mod tests {
    use super::super::bc6h::decode_block;
    use super::*;
    use crate::scene::texture::{decode, Format};

    #[test]
    fn light_survives_packing() {
        let ramp: [V3; 16] = std::array::from_fn(|i| {
            let k = i as f32 / 15.0;
            [0.2 + k, 0.4 + 0.5 * k, 0.9 - 0.3 * k]
        });
        for colors in [ramp, [[0.0; 3]; 16], [[3.5, 0.01, 12.0]; 16]] {
            for (a, b) in colors.iter().zip(decode_block(&bc6h(&colors))) {
                for i in 0..3 {
                    assert!((a[i] - b[i]).abs() < 0.15 * a[i] + 0.001, "{a:?} {b:?}");
                }
            }
        }
        let small = ramp.map(|c| c.map(|v| v / 1.2));
        let back = decode(Format::Bc1, 4, 4, &bc1(&small)).unwrap();
        for (a, b) in small.iter().zip(back.as_chunks::<4>().0) {
            for i in 0..3 {
                assert!((a[i] - f32::from(b[i]) / 255.0).abs() < 0.17);
            }
        }
    }

    #[test]
    fn shares_of_the_sun_keep_their_ends() {
        let mut values = [0.0; 16];
        values[3] = 1.0;
        let block = bc4(&values);
        assert_eq!(block[..2], [255, 0]);
        // The fourth pixel points to the first end, the others to the second.
        assert_eq!(u64::from_le_bytes(block) >> 16 & 0o7777, 0o0111);
    }
}
