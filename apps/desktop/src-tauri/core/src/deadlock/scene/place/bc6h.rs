//! Unpacks blocks of BC6H, the format baked light is stored in, following
//! Microsoft's published description of it. Unsigned light only.

use crate::deadlock::hideout::bc7::{ANCHOR2, PARTITION2};

const WEIGHTS3: [u32; 8] = [0, 9, 18, 27, 37, 46, 55, 64];
const WEIGHTS4: [u32; 16] = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

/// How a mode spreads its numbers over the block: bits of an end point, bits of
/// the red, green and blue steps to the others, and the fields in file order.
/// A field is colour (`r`, `g`, `b`), end point (`w` to `z`), first and last bit.
struct Mode {
    id: u32,
    bits: u32,
    steps: [u32; 3],
    fields: &'static str,
}

const MODES: [Mode; 14] = [
    Mode {
        id: 0,
        bits: 10,
        steps: [5, 5, 5],
        fields: "gy4 by4 bz4 rw0-9 gw0-9 bw0-9 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3",
    },
    Mode {
        id: 1,
        bits: 7,
        steps: [6, 6, 6],
        fields: "gy5 gz4 gz5 rw0-6 bz0 bz1 by4 gw0-6 by5 bz2 gy4 bw0-6 bz3 bz5 bz4 rx0-5 gy0-3 gx0-5 gz0-3 bx0-5 by0-3 ry0-5 rz0-5",
    },
    Mode {
        id: 2,
        bits: 11,
        steps: [5, 4, 4],
        fields: "rw0-9 gw0-9 bw0-9 rx0-4 rw10 gy0-3 gx0-3 gw10 bz0 gz0-3 bx0-3 bw10 bz1 by0-3 ry0-4 bz2 rz0-4 bz3",
    },
    Mode {
        id: 6,
        bits: 11,
        steps: [4, 5, 4],
        fields: "rw0-9 gw0-9 bw0-9 rx0-3 rw10 gz4 gy0-3 gx0-4 gw10 gz0-3 bx0-3 bw10 bz1 by0-3 ry0-3 bz0 bz2 rz0-3 gy4 bz3",
    },
    Mode {
        id: 10,
        bits: 11,
        steps: [4, 4, 5],
        fields: "rw0-9 gw0-9 bw0-9 rx0-3 rw10 by4 gy0-3 gx0-3 gw10 bz0 gz0-3 bx0-4 bw10 by0-3 ry0-3 bz1 bz2 rz0-3 bz4 bz3",
    },
    Mode {
        id: 14,
        bits: 9,
        steps: [5, 5, 5],
        fields: "rw0-8 by4 gw0-8 gy4 bw0-8 bz4 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3",
    },
    Mode {
        id: 18,
        bits: 8,
        steps: [6, 5, 5],
        fields: "rw0-7 gz4 by4 gw0-7 bz2 gy4 bw0-7 bz3 bz4 rx0-5 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-5 rz0-5",
    },
    Mode {
        id: 22,
        bits: 8,
        steps: [5, 6, 5],
        fields: "rw0-7 bz0 by4 gw0-7 gy5 gy4 bw0-7 gz5 bz4 rx0-4 gz4 gy0-3 gx0-5 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3",
    },
    Mode {
        id: 26,
        bits: 8,
        steps: [5, 5, 6],
        fields: "rw0-7 bz1 by4 gw0-7 by5 gy4 bw0-7 bz5 bz4 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-5 by0-3 ry0-4 bz2 rz0-4 bz3",
    },
    Mode {
        id: 30,
        bits: 6,
        steps: [0; 3],
        fields: "rw0-5 gz4 bz0 bz1 by4 gw0-5 gy5 by5 bz2 gy4 bw0-5 gz5 bz3 bz5 bz4 rx0-5 gy0-3 gx0-5 gz0-3 bx0-5 by0-3 ry0-5 rz0-5",
    },
    Mode {
        id: 3,
        bits: 10,
        steps: [0; 3],
        fields: "rw0-9 gw0-9 bw0-9 rx0-9 gx0-9 bx0-9",
    },
    Mode {
        id: 7,
        bits: 11,
        steps: [9, 9, 9],
        fields: "rw0-9 gw0-9 bw0-9 rx0-8 rw10 gx0-8 gw10 bx0-8 bw10",
    },
    Mode {
        id: 11,
        bits: 12,
        steps: [8, 8, 8],
        fields: "rw0-9 gw0-9 bw0-9 rx0-7 rw11-10 gx0-7 gw11-10 bx0-7 bw11-10",
    },
    Mode {
        id: 15,
        bits: 16,
        steps: [4, 4, 4],
        fields: "rw0-9 gw0-9 bw0-9 rx0-3 rw15-10 gx0-3 gw15-10 bx0-3 bw15-10",
    },
];

/// Colour, end point, bit.
type Bit = (u8, u8, u8);

fn layouts() -> &'static [Vec<Bit>; 14] {
    static ALL: std::sync::OnceLock<[Vec<Bit>; 14]> = std::sync::OnceLock::new();
    ALL.get_or_init(|| {
        std::array::from_fn(|m| {
            let mut out = Vec::new();
            for field in MODES[m].fields.split(' ') {
                let (name, span) = field.split_at(2);
                let name = name.as_bytes();
                let color = match name[0] {
                    b'r' => 0,
                    b'g' => 1,
                    _ => 2,
                };
                let (from, to) = span.split_once('-').unwrap_or((span, span));
                let edge = |v: &str| v.parse::<u8>().unwrap_or(0);
                let (from, to) = (edge(from), edge(to));
                let mut add = |bit| out.push((color, name[1] - b'w', bit));
                if from <= to {
                    (from..=to).for_each(&mut add);
                } else {
                    (to..=from).rev().for_each(&mut add);
                }
            }
            out
        })
    })
}

fn whole(v: u32, bits: u32) -> u32 {
    if bits >= 15 || v == 0 {
        v
    } else if v == (1 << bits) - 1 {
        0xffff
    } else {
        ((v << 16) + 0x8000) >> bits
    }
}

pub fn half(bits: u32) -> f32 {
    let (exponent, rest) = (bits >> 10 & 31, (bits & 1023) as f32);
    if exponent == 0 {
        rest * 2f32.powi(-24)
    } else {
        (1.0 + rest / 1024.0) * 2f32.powi(exponent as i32 - 15)
    }
}

/// Sixteen pixels in row order; a reserved mode reads as black.
pub fn decode_block(block: &[u8; 16]) -> [[f32; 3]; 16] {
    let bits = u128::from_le_bytes(*block);
    let low = (bits & 31) as u32;
    let (id, mut at) = if low & 3 < 2 { (low & 3, 2) } else { (low, 5) };
    let Some(m) = MODES.iter().position(|m| m.id == id) else {
        return [[0.0; 3]; 16];
    };
    let mut take = |n: u32| {
        let v = (bits >> at) as u32 & ((1 << n) - 1);
        at += n;
        v
    };
    let mode = &MODES[m];
    // End points w, x, y, z by colour.
    let mut ends = [[0u32; 3]; 4];
    for &(color, end, bit) in &layouts()[m] {
        ends[usize::from(end)][usize::from(color)] |= take(1) << bit;
    }
    let two = m < 10;
    let shape = if two { take(5) as usize } else { 0 };
    let mask = (1u32 << mode.bits) - 1;
    for c in 0..3 {
        let step = mode.steps[c];
        if step > 0 {
            for end in 1..4 {
                let v = ends[end][c];
                let signed = if v >> (step - 1) & 1 == 1 {
                    v | !((1 << step) - 1)
                } else {
                    v
                };
                ends[end][c] = ends[0][c].wrapping_add(signed) & mask;
            }
        }
        for end in &mut ends {
            end[c] = whole(end[c], mode.bits);
        }
    }
    std::array::from_fn(|i| {
        let side = if two {
            (PARTITION2[shape] >> (2 * i) & 1) as usize
        } else {
            0
        };
        let fixed = i == 0 || (two && usize::from(ANCHOR2[shape]) == i);
        let index = take(if two { 3 } else { 4 } - u32::from(fixed)) as usize;
        let k = if two {
            WEIGHTS3[index]
        } else {
            WEIGHTS4[index]
        };
        let (a, b) = (ends[side * 2], ends[side * 2 + 1]);
        std::array::from_fn(|c| {
            let v = (a[c] * (64 - k) + b[c] * k + 32) >> 6;
            half((v * 31) >> 6)
        })
    })
}
