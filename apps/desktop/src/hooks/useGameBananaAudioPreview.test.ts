import { describe, expect, it } from "vitest";
import {
  detectPreviewAudioMime,
  formatPreviewAudioReadout,
  formatPreviewAudioTime,
} from "./useGameBananaAudioPreview";

describe("useGameBananaAudioPreview helpers", () => {
  it("detects OGG, MP3, WAV, and FLAC MIME types from magic bytes and falls back to extension", () => {
    expect(
      detectPreviewAudioMime(
        new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0]),
        "https://files.gamebanana.com/preview/sounds/a.bin",
      ),
    ).toBe("audio/ogg");
    expect(
      detectPreviewAudioMime(
        new Uint8Array([0x49, 0x44, 0x33, 0x03]),
        "https://files.gamebanana.com/preview/sounds/a.ogg",
      ),
    ).toBe("audio/mpeg");
    expect(
      detectPreviewAudioMime(
        new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
        "https://files.gamebanana.com/preview/sounds/a.mp3",
      ),
    ).toBe("audio/mpeg");
    expect(
      detectPreviewAudioMime(
        new Uint8Array([0x52, 0x49, 0x46, 0x46]),
        "https://files.gamebanana.com/preview/sounds/a.wav",
      ),
    ).toBe("audio/wav");
    expect(
      detectPreviewAudioMime(
        new Uint8Array([0, 0, 0, 0]),
        "https://files.gamebanana.com/preview/sounds/e_s004.ogg",
      ),
    ).toBe("audio/ogg");
  });

  it("formats elapsed and total preview times cleanly", () => {
    expect(formatPreviewAudioTime(0)).toBe("0:00");
    expect(formatPreviewAudioTime(4.9)).toBe("0:04");
    expect(formatPreviewAudioTime(65.2)).toBe("1:05");
    expect(formatPreviewAudioTime(Number.NaN)).toBe("0:00");
    expect(formatPreviewAudioReadout(0, 0.42)).toBe("0.0s / 0.4s");
    expect(formatPreviewAudioReadout(0, 0.96)).toBe("0:00 / 0:01");
    expect(formatPreviewAudioReadout(3.2, 14.8)).toBe("0:03 / 0:14");
  });
});
