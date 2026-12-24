// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import { playPitchedHitsound, playRapidBurstHitsound } from "../lib/tf2-sound-tester";
import { type SoundPlayer, useSoundPlayer } from "./useSoundPlayer";

let root: Root;
let player: SoundPlayer;
let audio: { src: string; pause: ReturnType<typeof vi.fn>; play: ReturnType<typeof vi.fn> };
const read = vi.fn<() => Promise<Uint8Array<ArrayBuffer>>>();
const create = vi.fn();
const revoke = vi.fn();
const api = { hitsoundBytes: read } as unknown as Api;
const pick = { kind: "installed", slot: "hit" } as const;

function Harness({ identity }: { identity: string }) {
  player = useSoundPlayer(api, identity);
  return null;
}
async function render(identity: string) {
  await act(async () => root.render(<Harness identity={identity} />));
}
async function play() {
  await act(async () => player.play(pick, 75));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      src = "";
      pause = vi.fn();
      play = vi.fn(async () => {});
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      constructor() {
        audio = this;
      }
    },
  );
  create.mockReset().mockImplementation(() => `blob:${create.mock.calls.length}`);
  revoke.mockReset();
  vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
  read.mockReset().mockResolvedValue(new Uint8Array([1]));
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("installed sound auditions", () => {
  it("stops and revokes A before reading B, even for the same slot", async () => {
    await render("A");
    await play();
    expect(audio.src).toBe("blob:1");
    await render("B");
    expect(player.playing).toBeNull();
    expect(audio.pause).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith("blob:1");
    await play();
    expect(read).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe("blob:2");
  });

  it.each(["replacement", "boost 6", "removed", "reinstalled"])(
    "invalidates %s and rereads the slot",
    async (change) => {
      await render("A:original");
      await play();
      await render(`A:${change}`);
      expect(revoke).toHaveBeenCalledWith("blob:1");
      await play();
      expect(read).toHaveBeenCalledTimes(2);
      expect(audio.src).toBe("blob:2");
    },
  );

  it("rereads bytes even when a replacement retains the same record", async () => {
    await render("A:original");
    await play();
    await play();
    expect(read).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:1");
  });

  it("ignores an old response arriving after the new profile starts playing", async () => {
    let finish!: (bytes: Uint8Array<ArrayBuffer>) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render("A");
    await play();
    await render("B");
    await play();
    await act(async () => finish(new Uint8Array([9])));
    expect(create).toHaveBeenCalledTimes(1);
    expect(audio.src).toBe("blob:1");
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("keeps only the most recent library sounds loaded", async () => {
    await render("A");
    for (let index = 0; index < 40; index += 1) {
      await act(async () => player.play({ kind: "stock", stem: `cap-${index}` }, 75));
    }
    expect(revoke).toHaveBeenCalledTimes(8);
    expect(revoke).toHaveBeenLastCalledWith("blob:8");
    expect(revoke).not.toHaveBeenCalledWith(audio.src);
  });

  it("does not allocate an object URL after unmount", async () => {
    let finish!: (bytes: Uint8Array<ArrayBuffer>) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render("A");
    await play();
    await act(async () => root.unmount());
    await act(async () => finish(new Uint8Array([9])));
    expect(create).not.toHaveBeenCalled();
  });
});

describe("pitch tests", () => {
  const options = { api, pick, playbackRate: 1, volumePercent: 80, previewLevel: 1, boostDb: 0 };
  const burst = () =>
    playRapidBurstHitsound({ ...options, pitchMin: 100, pitchMax: 100, repeatDelaySeconds: 0 });
  let sources: { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }[];

  beforeEach(() => {
    sources = [];
    const node = () => ({ connect: vi.fn(), gain: { value: 0 } });
    vi.stubGlobal(
      "AudioContext",
      class {
        // A closed context is replaced, so each test gets its own.
        state = "closed";
        currentTime = 0;
        createGain = node;
        decodeAudioData = async () => ({ duration: 1 });
        createBufferSource = () => {
          const source = {
            playbackRate: { value: 1 },
            connect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            onended: null,
          };
          sources.push(source);
          return source;
        };
      },
    );
    read.mockResolvedValue(new Uint8Array(64));
    vi.stubGlobal("__TAURI_INTERNALS__", {});
  });

  it("stops every hit of a burst with Stop", async () => {
    await render("A");
    await act(async () => player.playTest("burst", burst));
    expect(player.playing).toBe("burst");
    expect(sources).toHaveLength(6);
    await act(async () => player.stop());
    expect(player.playing).toBeNull();
    for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
  });

  it("clears the playing state once the sound ends", async () => {
    await render("A");
    await act(async () => player.playTest("chip", () => playPitchedHitsound(options)));
    expect(player.playing).toBe("chip");
    await act(async () => sources[0].onended?.());
    expect(player.playing).toBeNull();
  });

  it("silences a running test when an ordinary preview starts", async () => {
    await render("A");
    await act(async () => player.playTest("burst", burst));
    await play();
    for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledOnce();
  });

  it("reports a sound it cannot read instead of playing another one", async () => {
    read.mockRejectedValue(new Error("That sound file is missing."));
    await render("A");
    await act(async () => player.playTest("chip", () => playPitchedHitsound(options)));
    expect(player.error).toBe("That sound file is missing.");
    expect(player.playing).toBeNull();
    expect(sources).toHaveLength(0);
  });
});
