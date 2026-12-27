import { ANCHOR_TWO, TWO, WEIGHTS } from "./bc7";

/**
 * How each kind of block stores its colours: the bits of each end colour, those
 * of the red, green and blue steps to the others, and the order of all of them.
 * `gx3:0` is bits 0 to 3 of the green of the second colour; `rw10:11` comes
 * with its highest bit first. Kinds without steps store every colour in full.
 */
const KINDS: Record<number, [number, [number, number, number] | null, string]> = {
  0: [
    10,
    [5, 5, 5],
    "gy4 by4 bz4 rw9:0 gw9:0 bw9:0 rx4:0 gz4 gy3:0 gx4:0 bz0 gz3:0 bx4:0 bz1 by3:0 ry4:0 bz2 rz4:0 bz3",
  ],
  1: [
    7,
    [6, 6, 6],
    "gy5 gz4 gz5 rw6:0 bz0 bz1 by4 gw6:0 by5 bz2 gy4 bw6:0 bz3 bz5 bz4 rx5:0 gy3:0 gx5:0 gz3:0 bx5:0 by3:0 ry5:0 rz5:0",
  ],
  2: [
    11,
    [5, 4, 4],
    "rw9:0 gw9:0 bw9:0 rx4:0 rw10 gy3:0 gx3:0 gw10 bz0 gz3:0 bx3:0 bw10 bz1 by3:0 ry4:0 bz2 rz4:0 bz3",
  ],
  6: [
    11,
    [4, 5, 4],
    "rw9:0 gw9:0 bw9:0 rx3:0 rw10 gz4 gy3:0 gx4:0 gw10 gz3:0 bx3:0 bw10 bz1 by3:0 ry3:0 bz0 bz2 rz3:0 gy4 bz3",
  ],
  10: [
    11,
    [4, 4, 5],
    "rw9:0 gw9:0 bw9:0 rx3:0 rw10 by4 gy3:0 gx3:0 gw10 bz0 gz3:0 bx4:0 bw10 by3:0 ry3:0 bz1 bz2 rz3:0 bz4 bz3",
  ],
  14: [
    9,
    [5, 5, 5],
    "rw8:0 by4 gw8:0 gy4 bw8:0 bz4 rx4:0 gz4 gy3:0 gx4:0 bz0 gz3:0 bx4:0 bz1 by3:0 ry4:0 bz2 rz4:0 bz3",
  ],
  18: [
    8,
    [6, 5, 5],
    "rw7:0 gz4 by4 gw7:0 bz2 gy4 bw7:0 bz3 bz4 rx5:0 gy3:0 gx4:0 bz0 gz3:0 bx4:0 bz1 by3:0 ry5:0 rz5:0",
  ],
  22: [
    8,
    [5, 6, 5],
    "rw7:0 bz0 by4 gw7:0 gy5 gy4 bw7:0 gz5 bz4 rx4:0 gz4 gy3:0 gx5:0 gz3:0 bx4:0 bz1 by3:0 ry4:0 bz2 rz4:0 bz3",
  ],
  26: [
    8,
    [5, 5, 6],
    "rw7:0 bz1 by4 gw7:0 by5 gy4 bw7:0 bz5 bz4 rx4:0 gz4 gy3:0 gx4:0 bz0 gz3:0 bx5:0 by3:0 ry4:0 bz2 rz4:0 bz3",
  ],
  30: [
    6,
    null,
    "rw5:0 gz4 bz0 bz1 by4 gw5:0 gy5 by5 bz2 gy4 bw5:0 gz5 bz3 bz5 bz4 rx5:0 gy3:0 gx5:0 gz3:0 bx5:0 by3:0 ry5:0 rz5:0",
  ],
  3: [10, null, "rw9:0 gw9:0 bw9:0 rx9:0 gx9:0 bx9:0"],
  7: [11, [9, 9, 9], "rw9:0 gw9:0 bw9:0 rx8:0 rw10 gx8:0 gw10 bx8:0 bw10"],
  11: [12, [8, 8, 8], "rw9:0 gw9:0 bw9:0 rx7:0 rw10:11 gx7:0 gw10:11 bx7:0 bw10:11"],
  15: [16, [4, 4, 4], "rw9:0 gw9:0 bw9:0 rx3:0 rw10:15 gx3:0 gw10:15 bx3:0 bw10:15"],
};
/** For every bit of a block, which number it belongs to and where in it. */
const LAYOUTS = new Map(
  Object.entries(KINDS).map(([kind, [size, steps, order]]) => {
    const places: number[] = [];
    for (const [, color = "", end = "", high, low] of order.matchAll(
      /([rgb])([wxyz])(\d+):?(\d+)?/g,
    )) {
      const slot = "wxyz".indexOf(end) * 3 + "rgb".indexOf(color);
      const [from, to] = [Number(low ?? high), Number(high)];
      const by = from <= to ? 1 : -1;
      for (let bit = from; bit !== to + by; bit += by) places.push(slot * 16 + bit);
    }
    return [Number(kind), { size, steps, places }] as const;
  }),
);
const ONE = 0x3c00;

/**
 * Linear light from a BC6H picture without negative values, as half floats in
 * RGBA, for graphics cards that cannot read it. `half` gives a picture half as
 * wide and high; the four numbers behind each pixel are averaged as they are
 * stored, which is close to the average of the light.
 */
export function decodeBc6h(
  data: Uint8Array,
  width: number,
  height: number,
  half = false,
): Uint16Array<ArrayBuffer> {
  const shift = half ? 1 : 0;
  const wide = Math.max(1, width >> shift);
  const high = Math.max(1, height >> shift);
  const out = new Uint16Array(wide * high * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = ONE;
  const across = Math.ceil(width / 4);
  const blocks = Math.min(data.length >> 4, across * Math.ceil(height / 4));
  const ends = new Int32Array(12);
  const sums = new Int32Array(48);
  const side = 4 >> shift;
  let at = 0;
  const bit = () => ((data[at >> 3] ?? 0) >> (at++ & 7)) & 1;
  const read = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i++) value |= bit() << i;
    return value;
  };
  for (let block = 0; block < blocks; block++) {
    at = block * 128;
    let kind = read(2);
    if (kind > 1) kind |= read(3) << 2;
    const layout = LAYOUTS.get(kind);
    // The kinds left over are reserved, and are drawn black.
    if (!layout) continue;
    const { size, steps, places } = layout;
    ends.fill(0);
    for (const place of places) {
      const slot = place >> 4;
      ends[slot] = (ends[slot] ?? 0) | (bit() << (place & 15));
    }
    const single = (kind & 3) === 3;
    const shape = single ? 0 : read(5);
    const map = single ? 0 : (TWO[shape] ?? 0);
    const anchor = single ? 0 : ANCHOR_TWO[shape];
    const count = single ? 6 : 12;
    const top = (1 << size) - 1;
    for (let i = 0; i < count; i++) {
      let v = ends[i] ?? 0;
      if (steps && i > 2) {
        const spare = 32 - (steps[i % 3] ?? 0);
        v = ((ends[i % 3] ?? 0) + ((v << spare) >> spare)) & top;
      }
      ends[i] = v;
    }
    for (let i = 0; i < count; i++) {
      const v = ends[i] ?? 0;
      if (size < 15) ends[i] = v === 0 ? 0 : v === top ? 0xffff : ((v << 16) + 0x8000) >> size;
    }
    const bits = single ? 4 : 3;
    const weights = WEIGHTS[bits] ?? [];
    sums.fill(0);
    for (let i = 0; i < 16; i++) {
      const weight = weights[read(i === 0 || i === anchor ? bits - 1 : bits)] ?? 0;
      const from = ((map >>> (i * 2)) & 3) * 6;
      const to = (((i >> 2) >> shift) * side + ((i & 3) >> shift)) * 3;
      for (let c = 0; c < 3; c++) {
        const mixed = (64 - weight) * (ends[from + c] ?? 0) + weight * (ends[from + 3 + c] ?? 0);
        sums[to + c] = (sums[to + c] ?? 0) + ((((mixed + 32) >> 6) * 31) >> 6);
      }
    }
    const x0 = (block % across) * side;
    const y0 = Math.floor(block / across) * side;
    for (let i = 0; i < side * side; i++) {
      const x = x0 + (i % side);
      const y = y0 + Math.floor(i / side);
      if (x >= wide || y >= high) continue;
      const to = (y * wide + x) * 4;
      for (let c = 0; c < 3; c++) out[to + c] = (sums[i * 3 + c] ?? 0) >> (shift * 2);
    }
  }
  return out;
}
