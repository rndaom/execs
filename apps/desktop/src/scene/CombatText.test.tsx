// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type CombatNumbers, CombatText } from "./CombatText";
import type { Stage } from "./stage";

let root: Root;
let box: HTMLDivElement;
let heads: Record<string, { x: number; y: number } | null>;
let stage: Stage;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  heads = { heavy: { x: 700, y: 300 }, medic: { x: 900, y: 320 } };
  stage = { head: (cls: string) => heads[cls] ?? null, wake: vi.fn(), onFrame: null } as never;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (kind: CombatNumbers) =>
  act(async () => root.render(<CombatText stage={stage} kind={kind} inset={400} />));
const beats = (count: number) => act(async () => vi.advanceTimersByTimeAsync(450 * count));
const texts = () => [...box.querySelectorAll("span")].map((entry) => entry.textContent);
const place = () => box.firstElementChild as HTMLElement;

it("shows each hit by itself, or one growing total", async () => {
  await show("hits");
  await beats(2);
  expect(texts()).toEqual(["-24", "-24", "-24"]);
  await show("combined");
  expect(texts()).toEqual(["-72"]);
  await show("healing");
  expect(texts()).toEqual(["+24", "+24", "+24"]);
});

it("starts over after a pause", async () => {
  await show("combined");
  await beats(5);
  expect(texts()).toEqual(["-72"]);
  await beats(3);
  expect(texts()).toEqual(["-24"]);
});

it("stays over whoever is beside the panel, or goes away", async () => {
  await show("hits");
  expect(place().style.transform).toContain("translate(700px, 300px)");
  heads.heavy = { x: 200, y: 300 };
  stage.onFrame?.();
  expect(place().style.transform).toContain("translate(900px, 320px)");
  heads.medic = null;
  stage.onFrame?.();
  expect(place().hidden).toBe(true);
  await act(async () => root.render(null));
  expect(stage.onFrame).toBeNull();
});
