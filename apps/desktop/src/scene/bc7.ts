// BC7 block decoder ported from bcdec (https://github.com/iOrange/bcdec),
// Copyright (c) 2022 Sergii Kudlai, MIT license.

/** Per kind: subsets, shape bits, colour bits, alpha bits, shared bits, index bits, second index bits. */
const KINDS = [
  [3, 4, 4, 0, 1, 3, 0],
  [2, 6, 6, 0, 1, 3, 0],
  [3, 6, 5, 0, 0, 2, 0],
  [2, 6, 7, 0, 1, 2, 0],
  [1, 0, 5, 6, 0, 2, 3],
  [1, 0, 7, 8, 0, 2, 2],
  [1, 0, 7, 7, 1, 4, 0],
  [2, 6, 5, 5, 1, 2, 0],
] as const;
export const WEIGHTS: Record<number, number[]> = {
  2: [0, 21, 43, 64],
  3: [0, 9, 18, 27, 37, 46, 55, 64],
  4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64],
};
/** The subset of each pixel, two bits per pixel, for the shapes with two and three subsets. */
export const TWO = [
  0x50505050, 0x40404040, 0x54545454, 0x54505040, 0x50404000, 0x55545450, 0x55545040, 0x54504000,
  0x50400000, 0x55555450, 0x55544000, 0x54400000, 0x55555440, 0x55550000, 0x55555500, 0x55000000,
  0x55150100, 0x00004054, 0x15010000, 0x00405054, 0x00004050, 0x15050100, 0x05010000, 0x40505054,
  0x00404050, 0x05010100, 0x14141414, 0x05141450, 0x01155440, 0x00555500, 0x15014054, 0x05414150,
  0x44444444, 0x55005500, 0x11441144, 0x05055050, 0x05500550, 0x11114444, 0x41144114, 0x44111144,
  0x15055054, 0x01055040, 0x05041050, 0x05455150, 0x14414114, 0x50050550, 0x41411414, 0x00141400,
  0x00041504, 0x00105410, 0x10541000, 0x04150400, 0x50410514, 0x41051450, 0x05415014, 0x14054150,
  0x41050514, 0x41505014, 0x40011554, 0x54150140, 0x50505500, 0x00555050, 0x15151010, 0x54540404,
];
const THREE = [
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050,
  0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
  0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500,
  0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
  0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50,
  0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
  0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
  0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254,
];
/** The pixel in the second subset whose first index bit is left out, for two subsets. */
export const ANCHOR_TWO = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2,
  2, 8, 8, 2, 2, 15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15,
  15, 15, 15, 15, 2, 2, 15,
];
/** The same for three subsets: a pair for each shape. */
const ANCHOR_THREE = [
  3, 15, 3, 8, 15, 8, 15, 3, 8, 15, 3, 15, 15, 3, 15, 8, 8, 15, 8, 15, 6, 15, 6, 15, 6, 15, 5, 15,
  3, 15, 3, 8, 3, 15, 3, 8, 8, 15, 15, 3, 3, 15, 3, 8, 6, 15, 10, 8, 5, 3, 8, 15, 8, 6, 6, 10, 8,
  15, 5, 15, 15, 10, 15, 8, 8, 15, 15, 3, 3, 15, 5, 10, 6, 10, 10, 8, 8, 9, 15, 10, 15, 6, 3, 15,
  15, 8, 5, 15, 15, 3, 15, 6, 15, 6, 15, 8, 3, 15, 15, 3, 5, 15, 5, 15, 5, 15, 8, 15, 5, 15, 10, 15,
  5, 15, 10, 15, 8, 15, 13, 15, 15, 3, 12, 15, 3, 15, 3, 8,
];

/** Plain RGBA pixels of a BC7 picture, for graphics cards that cannot read it. */
export function decodeBc7(
  data: Uint8Array,
  width: number,
  height: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(width * height * 4);
  const across = Math.ceil(width / 4);
  const blocks = Math.min(data.length >> 4, across * Math.ceil(height / 4));
  const ends = new Uint8Array(24);
  const first = new Uint8Array(16);
  const second = new Uint8Array(16);
  let at = 0;
  const read = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i++, at++) {
      value |= (((data[at >> 3] ?? 0) >> (at & 7)) & 1) << i;
    }
    return value;
  };
  for (let block = 0; block < blocks; block++) {
    at = block * 128;
    let kind = 0;
    while (kind < 8 && !read(1)) kind++;
    const layout = KINDS[kind];
    // The one kind left over is reserved, and is drawn as nothing.
    if (!layout) continue;
    const [subsets, shapeBits, colorBits, alphaBits, shared, bits, bits2] = layout;
    const shape = read(shapeBits);
    const turn = bits2 ? read(2) : 0;
    const swapped = kind === 4 && read(1) === 1;
    const points = subsets * 2;
    for (let c = 0; c < 4; c++) {
      const size = c < 3 ? colorBits : alphaBits;
      for (let p = 0; p < points; p++) ends[p * 4 + c] = size ? read(size) : 255;
    }
    let low = 0;
    for (let p = 0; p < points; p++) {
      // Kind 1 shares one bit between both ends of a subset.
      if (shared && (kind !== 1 || p % 2 === 0)) low = read(1);
      for (let c = 0; c < (alphaBits ? 4 : 3); c++) {
        const size = (c < 3 ? colorBits : alphaBits) + shared;
        const raw = ends[p * 4 + c] ?? 0;
        const full = (shared ? (raw << 1) | low : raw) << (8 - size);
        ends[p * 4 + c] = full | (full >> size);
      }
    }
    const map = subsets === 1 ? 0 : ((subsets === 2 ? TWO : THREE)[shape] ?? 0);
    const anchor = subsets === 1 ? 0 : subsets === 2 ? ANCHOR_TWO[shape] : ANCHOR_THREE[shape * 2];
    const last = subsets === 3 ? ANCHOR_THREE[shape * 2 + 1] : 0;
    for (let i = 0; i < 16; i++) {
      first[i] = read(i === 0 || i === anchor || i === last ? bits - 1 : bits);
    }
    if (bits2) for (let i = 0; i < 16; i++) second[i] = read(i === 0 ? bits2 - 1 : bits2);
    const x0 = (block % across) * 4;
    const y0 = Math.floor(block / across) * 4;
    for (let i = 0; i < 16; i++) {
      const x = x0 + (i & 3);
      const y = y0 + (i >> 2);
      if (x >= width || y >= height) continue;
      const one = WEIGHTS[bits]?.[first[i] ?? 0] ?? 0;
      const two = bits2 ? (WEIGHTS[bits2]?.[second[i] ?? 0] ?? 0) : one;
      const from = ((map >>> (i * 2)) & 3) * 8;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const weight = (c === 3) === swapped ? one : two;
        const value =
          ((64 - weight) * (ends[from + c] ?? 0) + weight * (ends[from + 4 + c] ?? 0) + 32) >> 6;
        // Alpha may have traded places with one of the colours.
        const place = !turn ? c : c === 3 ? turn - 1 : c === turn - 1 ? 3 : c;
        out[to + place] = value;
      }
    }
  }
  return out;
}

/** Plain pixels from one (BC4) or two (BC5) numbers per pixel; the others stay 0. */
export function decodeRgtc(
  data: Uint8Array,
  width: number,
  height: number,
  channels: 1 | 2,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(width * height * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  const across = Math.ceil(width / 4);
  const size = channels * 8;
  const byte = (n: number) => data[n] ?? 0;
  const steps = new Uint8Array(8);
  for (let i = 0; (i + 1) * size <= data.length; i++) {
    for (let channel = 0; channel < channels; channel++) {
      const at = i * size + channel * 8;
      const first = byte(at);
      const last = byte(at + 1);
      const count = first > last ? 7 : 5;
      steps[0] = first;
      steps[1] = last;
      for (let k = 1; k < count; k++) steps[k + 1] = ((count - k) * first + k * last) / count;
      if (count === 5) {
        steps[6] = 0;
        steps[7] = 255;
      }
      for (let p = 0; p < 16; p++) {
        const x = (i % across) * 4 + (p % 4);
        const y = Math.floor(i / across) * 4 + (p >> 2);
        if (x >= width || y >= height) continue;
        const bit = p * 3;
        const two = byte(at + 2 + (bit >> 3)) | (bit >> 3 < 5 ? byte(at + 3 + (bit >> 3)) << 8 : 0);
        out[(y * width + x) * 4 + channel] = steps[(two >> (bit & 7)) & 7] ?? 0;
      }
    }
  }
  return out;
}
