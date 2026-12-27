//! BC7 block decoder ported from bcdec (https://github.com/iOrange/bcdec),
//! Copyright (c) 2022 Sergii Kudlai, MIT license.

struct Bits {
    lo: u64,
    hi: u64,
}

impl Bits {
    fn read(&mut self, n: u32) -> u32 {
        if n == 0 {
            return 0;
        }
        let mask = (1u64 << n) - 1;
        let v = self.lo & mask;
        self.lo = (self.lo >> n) | ((self.hi & mask) << (64 - n));
        self.hi >>= n;
        v as u32
    }
}

const WEIGHTS2: [u32; 4] = [0, 21, 43, 64];
const WEIGHTS3: [u32; 8] = [0, 9, 18, 27, 37, 46, 55, 64];
const WEIGHTS4: [u32; 16] = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

fn weights(bits: u32) -> &'static [u32] {
    match bits {
        2 => &WEIGHTS2,
        3 => &WEIGHTS3,
        _ => &WEIGHTS4,
    }
}

fn lerp(a: u32, b: u32, w: u32) -> u8 {
    (((64 - w) * a + w * b + 32) >> 6) as u8
}

/// Decodes one 16-byte block into 16 RGBA texels in row order.
pub fn decode_block(block: &[u8], out: &mut [[u8; 4]; 16]) {
    let mut bits = Bits {
        lo: u64::from_le_bytes(block[..8].try_into().unwrap_or([0; 8])),
        hi: u64::from_le_bytes(block[8..16].try_into().unwrap_or([0; 8])),
    };
    let mut mode = 0;
    while mode < 8 && bits.read(1) == 0 {
        mode += 1;
    }
    if mode == 8 {
        *out = [[0; 4]; 16];
        return;
    }
    const COLOR_BITS: [u32; 8] = [4, 6, 5, 7, 5, 7, 7, 5];
    const ALPHA_BITS: [u32; 8] = [0, 0, 0, 0, 6, 8, 7, 5];
    let subsets = match mode {
        0 | 2 => 3,
        1 | 3 | 7 => 2,
        _ => 1,
    };
    let partition = match mode {
        0 => bits.read(4),
        1 | 2 | 3 | 7 => bits.read(6),
        _ => 0,
    } as usize;
    let (mut rotation, mut selection) = (0, 0);
    if mode == 4 || mode == 5 {
        rotation = bits.read(2);
        if mode == 4 {
            selection = bits.read(1);
        }
    }
    let ends = subsets * 2;
    let mut e = [[0u32; 4]; 6];
    for c in 0..3 {
        for p in e.iter_mut().take(ends) {
            p[c] = bits.read(COLOR_BITS[mode]);
        }
    }
    if ALPHA_BITS[mode] > 0 {
        for p in e.iter_mut().take(ends) {
            p[3] = bits.read(ALPHA_BITS[mode]);
        }
    }
    let has_pbits = matches!(mode, 0 | 1 | 3 | 6 | 7);
    if has_pbits {
        for p in e.iter_mut().take(ends) {
            for c in p.iter_mut() {
                *c <<= 1;
            }
        }
        if mode == 1 {
            let (a, b) = (bits.read(1), bits.read(1));
            for c in 0..3 {
                e[0][c] |= a;
                e[1][c] |= a;
                e[2][c] |= b;
                e[3][c] |= b;
            }
        } else {
            for p in e.iter_mut().take(ends) {
                let bit = bits.read(1);
                for c in p.iter_mut() {
                    *c |= bit;
                }
            }
        }
    }
    let pbit = u32::from(has_pbits);
    for p in e.iter_mut().take(ends) {
        let n = COLOR_BITS[mode] + pbit;
        for c in p.iter_mut().take(3) {
            *c <<= 8 - n;
            *c |= *c >> n;
        }
        if ALPHA_BITS[mode] > 0 {
            let n = ALPHA_BITS[mode] + pbit;
            p[3] <<= 8 - n;
            p[3] |= p[3] >> n;
        } else {
            p[3] = 255;
        }
    }

    let subset_of = |i: usize| -> usize {
        match subsets {
            2 => ((PARTITION2[partition] >> (2 * i)) & 3) as usize,
            3 => ((PARTITION3[partition] >> (2 * i)) & 3) as usize,
            _ => 0,
        }
    };
    let is_anchor = |i: usize| -> bool {
        i == 0
            || match subsets {
                2 => usize::from(ANCHOR2[partition]) == i,
                3 => ANCHOR3[partition].iter().any(|&a| usize::from(a) == i),
                _ => false,
            }
    };
    let index_bits = match mode {
        0 | 1 => 3,
        6 => 4,
        _ => 2,
    };
    let index_bits2 = match mode {
        4 => 3,
        5 => 2,
        _ => 0,
    };
    let mut primary = [0u32; 16];
    for (i, v) in primary.iter_mut().enumerate() {
        *v = bits.read(index_bits - u32::from(is_anchor(i)));
    }
    let mut secondary = [0u32; 16];
    if index_bits2 > 0 {
        for (i, v) in secondary.iter_mut().enumerate() {
            *v = bits.read(index_bits2 - u32::from(i == 0));
        }
    }
    for (i, px) in out.iter_mut().enumerate() {
        let s = subset_of(i);
        let (a, b) = (e[s * 2], e[s * 2 + 1]);
        let (color_w, alpha_w) = if index_bits2 == 0 {
            let w = weights(index_bits)[primary[i] as usize];
            (w, w)
        } else if selection == 0 {
            (
                weights(index_bits)[primary[i] as usize],
                weights(index_bits2)[secondary[i] as usize],
            )
        } else {
            (
                weights(index_bits2)[secondary[i] as usize],
                weights(index_bits)[primary[i] as usize],
            )
        };
        let mut p = [
            lerp(a[0], b[0], color_w),
            lerp(a[1], b[1], color_w),
            lerp(a[2], b[2], color_w),
            lerp(a[3], b[3], alpha_w),
        ];
        match rotation {
            1 => p.swap(0, 3),
            2 => p.swap(1, 3),
            3 => p.swap(2, 3),
            _ => {}
        }
        *px = p;
    }
}

/// Subset of each texel, two bits per texel, for the 64 two-subset shapes.
pub const PARTITION2: [u32; 64] = [
    0x50505050, 0x40404040, 0x54545454, 0x54505040, 0x50404000, 0x55545450, 0x55545040, 0x54504000,
    0x50400000, 0x55555450, 0x55544000, 0x54400000, 0x55555440, 0x55550000, 0x55555500, 0x55000000,
    0x55150100, 0x00004054, 0x15010000, 0x00405054, 0x00004050, 0x15050100, 0x05010000, 0x40505054,
    0x00404050, 0x05010100, 0x14141414, 0x05141450, 0x01155440, 0x00555500, 0x15014054, 0x05414150,
    0x44444444, 0x55005500, 0x11441144, 0x05055050, 0x05500550, 0x11114444, 0x41144114, 0x44111144,
    0x15055054, 0x01055040, 0x05041050, 0x05455150, 0x14414114, 0x50050550, 0x41411414, 0x00141400,
    0x00041504, 0x00105410, 0x10541000, 0x04150400, 0x50410514, 0x41051450, 0x05415014, 0x14054150,
    0x41050514, 0x41505014, 0x40011554, 0x54150140, 0x50505500, 0x00555050, 0x15151010, 0x54540404,
];
/// Subset of each texel, two bits per texel, for the 64 three-subset shapes.
const PARTITION3: [u32; 64] = [
    0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050,
    0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
    0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500,
    0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
    0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50,
    0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
    0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
    0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254,
];
/// Anchor texel of the second subset for each two-subset shape.
pub const ANCHOR2: [u8; 64] = [
    15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8,
    2, 2, 8, 8, 2, 2, 15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2,
    2, 15, 15, 15, 15, 15, 2, 2, 15,
];
/// Anchor texels of the second and third subsets for each three-subset shape.
const ANCHOR3: [[u8; 2]; 64] = [
    [3, 15],
    [3, 8],
    [15, 8],
    [15, 3],
    [8, 15],
    [3, 15],
    [15, 3],
    [15, 8],
    [8, 15],
    [8, 15],
    [6, 15],
    [6, 15],
    [6, 15],
    [5, 15],
    [3, 15],
    [3, 8],
    [3, 15],
    [3, 8],
    [8, 15],
    [15, 3],
    [3, 15],
    [3, 8],
    [6, 15],
    [10, 8],
    [5, 3],
    [8, 15],
    [8, 6],
    [6, 10],
    [8, 15],
    [5, 15],
    [15, 10],
    [15, 8],
    [8, 15],
    [15, 3],
    [3, 15],
    [5, 10],
    [6, 10],
    [10, 8],
    [8, 9],
    [15, 10],
    [15, 6],
    [3, 15],
    [15, 8],
    [5, 15],
    [15, 3],
    [15, 6],
    [15, 6],
    [15, 8],
    [3, 15],
    [15, 3],
    [5, 15],
    [5, 15],
    [5, 15],
    [8, 15],
    [5, 15],
    [10, 15],
    [5, 15],
    [10, 15],
    [8, 15],
    [13, 15],
    [15, 3],
    [12, 15],
    [3, 15],
    [3, 8],
];

#[cfg(test)]
mod tests {
    use super::decode_block;

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// One block per mode (0 to 7) plus a reserved mode, with the pixels the bcdec
    /// reference decoder produces for them.
    const CASES: [(&str, &str); 9] = [
        (
            "dd0465aa1fad1d5adae5ac1b1e5f1370",
            concat!(
                "62e326ff3cf6a2ff5f7b72ff5f7b72ff6bde08ff3069beff5f7b72ff49e479ff",
                "2163d6ff3f6fa5ff54eb44ff49e479ff8c8c29ff31d6e7ff54eb44ff37daccff",
            ),
        ),
        (
            "7a6cfd10ff19af601d04acb41d022b46",
            concat!(
                "c0d5a4ff30be04ff36c204ff30be04ffc0d5a4ffc0d5a4ffd59dd5ff3cc504ff",
                "30be04ffb1fd81ffc6c6b2ffcbb8bdff30be04ff23b704ff36c204ffbbe299ff",
            ),
        ),
        (
            "7c733af2df5faeb70859d1ee3910cb48",
            concat!(
                "a3b968ff4a29b5ffceff42ffceff42ffffb5bdff57d02effffb5bdff94f76bff",
                "ffb5bdff57d02effd36864ff57d02effffb5bdff57d02effd36864ff39bd10ff",
            ),
        ),
        (
            "98b5cc892911ff06b6622edf3cf935fd",
            concat!(
                "80ab5effcdf163ff80ab5effa8cf60ff12de5cffcdf163ffcdf163ffcdf163ff",
                "12de5cff80ab5effcdf163ff5b895bff43bf67ffa6807cffcdf163ffcdf163ff",
            ),
        ),
        (
            "509428ca097c44b3025e965fb3ea6dac",
            concat!(
                "7a7da66da594e7524c33628a4c1c628a7a4ba66d4c33628a7a62a66d7a4ba66d",
                "7a94a66da54be752a51ce752a533e752213321a521c321a54c7d628aa54be752",
            ),
        ),
        (
            "e02d816e69afe0e6874c9c04e7d2365d",
            concat!(
                "3e7fcdad5a74cded5a74e4ed3e7ff9ad208ce46a3e7fb8ad208ccd6a5a74f9ed",
                "208ce46a0497cd2a5a74f9ed3e7fb8ad208ccd6a5a74f9ed5a74cded208ccd6a",
            ),
        ),
        (
            "4060c9eaf479f686a0eb9326e46212d5",
            concat!(
                "81ad7df75ca2515959a14d4a4d9d401b76aa70c760a3566b6ba6639879ab74d6",
                "72a86cb94d9d401b79ab74d66ba6639879ab74d67eac79e86fa768aa529e452d",
            ),
        ),
        (
            "80cbb377156a6a3a68ba8edb7408469e",
            concat!(
                "9054479da37e42c7b6a63cef7d2c4d757d2c4d759054479d7d2c4d757d2c4d75",
                "b6a63cef7d2c4d75a37e42c7ba3041c3b6a63cef59aa9a69ba3041c39a585ea5",
            ),
        ),
        (
            "00ceb30af8d0dd68bbf85ffa24f2d2fc",
            concat!(
                "0000000000000000000000000000000000000000000000000000000000000000",
                "0000000000000000000000000000000000000000000000000000000000000000",
            ),
        ),
    ];

    #[test]
    fn decodes_every_mode_like_the_reference() {
        for (block, expected) in CASES {
            let mut out = [[0u8; 4]; 16];
            decode_block(&unhex(block), &mut out);
            assert_eq!(out.concat(), unhex(expected), "block {block}");
        }
    }
}
