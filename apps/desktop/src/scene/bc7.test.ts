import { expect, it } from "vitest";
import { decodeBc7, decodeRgtc } from "./bc7";

/** One block of each kind and a reserved one, with the pixels the reference decoder makes of them. */
const CASES = [
  [
    "dd0465aa1fad1d5adae5ac1b1e5f1370",
    "62e326ff3cf6a2ff5f7b72ff5f7b72ff6bde08ff3069beff5f7b72ff49e479ff2163d6ff3f6fa5ff54eb44ff49e479ff8c8c29ff31d6e7ff54eb44ff37daccff",
  ],
  [
    "7a6cfd10ff19af601d04acb41d022b46",
    "c0d5a4ff30be04ff36c204ff30be04ffc0d5a4ffc0d5a4ffd59dd5ff3cc504ff30be04ffb1fd81ffc6c6b2ffcbb8bdff30be04ff23b704ff36c204ffbbe299ff",
  ],
  [
    "7c733af2df5faeb70859d1ee3910cb48",
    "a3b968ff4a29b5ffceff42ffceff42ffffb5bdff57d02effffb5bdff94f76bffffb5bdff57d02effd36864ff57d02effffb5bdff57d02effd36864ff39bd10ff",
  ],
  [
    "98b5cc892911ff06b6622edf3cf935fd",
    "80ab5effcdf163ff80ab5effa8cf60ff12de5cffcdf163ffcdf163ffcdf163ff12de5cff80ab5effcdf163ff5b895bff43bf67ffa6807cffcdf163ffcdf163ff",
  ],
  [
    "509428ca097c44b3025e965fb3ea6dac",
    "7a7da66da594e7524c33628a4c1c628a7a4ba66d4c33628a7a62a66d7a4ba66d7a94a66da54be752a51ce752a533e752213321a521c321a54c7d628aa54be752",
  ],
  [
    "e02d816e69afe0e6874c9c04e7d2365d",
    "3e7fcdad5a74cded5a74e4ed3e7ff9ad208ce46a3e7fb8ad208ccd6a5a74f9ed208ce46a0497cd2a5a74f9ed3e7fb8ad208ccd6a5a74f9ed5a74cded208ccd6a",
  ],
  [
    "4060c9eaf479f686a0eb9326e46212d5",
    "81ad7df75ca2515959a14d4a4d9d401b76aa70c760a3566b6ba6639879ab74d672a86cb94d9d401b79ab74d66ba6639879ab74d67eac79e86fa768aa529e452d",
  ],
  [
    "80cbb377156a6a3a68ba8edb7408469e",
    "9054479da37e42c7b6a63cef7d2c4d757d2c4d759054479d7d2c4d757d2c4d75b6a63cef7d2c4d75a37e42c7ba3041c3b6a63cef59aa9a69ba3041c39a585ea5",
  ],
  [
    "00ceb30af8d0dd68bbf85ffa24f2d2fc",
    "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  ],
] as const;
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

it("reads every kind of block like the reference", () => {
  for (const [block, pixels] of CASES) {
    expect(Buffer.from(decodeBc7(bytes(block), 4, 4)).toString("hex")).toBe(pixels);
  }
});

it("puts blocks side by side and leaves out what lies past the edge", () => {
  const [[one, left], [two, right]] = CASES;
  const out = decodeBc7(bytes(one + two), 7, 2);
  expect(Buffer.from(out.subarray(0, 28)).toString("hex")).toBe(
    left.slice(0, 32) + right.slice(0, 24),
  );
  expect(out.length).toBe(7 * 2 * 4);
});

it("reads a picture that ends early without failing", () => {
  expect(decodeBc7(bytes(CASES[0][0]).subarray(0, 9), 8, 8).every((v) => v === 0)).toBe(true);
});

it("unpacks one and two numbers per pixel", () => {
  const ramp = [200, 100, 0b001000, 0, 0, 0, 0, 0];
  const one = decodeRgtc(Uint8Array.from(ramp), 4, 4, 1);
  expect(Array.from(one.slice(0, 8))).toEqual([200, 0, 0, 255, 100, 0, 0, 255]);
  const two = decodeRgtc(
    Uint8Array.from([...ramp, 0, 9, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    3,
    2,
    2,
  );
  expect(two).toHaveLength(24);
  expect(Array.from(two.slice(0, 4))).toEqual([200, 255, 0, 255]);
});
