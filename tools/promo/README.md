# execs promo

The promo video, the README's tour and screenshots, and the release announcement
graphic. Outside the pnpm workspace: install with `pnpm install --ignore-workspace`
here, after `pnpm install` at the repository root.

## Rebuild

1. **Serve the app's preview** the way a release build looks, on port 1433:

   ```bash
   node ../../node_modules/vite/bin/vite.js --config capture/vite.config.ts
   ```

   `capture/vite.config.ts` changes nothing in `apps/desktop`; it edits the
   served modules. Development-only labels are compiled out, Steam already has
   the sample profiles' launch options, Home wears TF2's own HUD, and Sounds
   starts from TF2's default sound. Each edit names its exact anchor and fails
   loudly when the app changes under it.

2. **Capture.** `pnpm capture` drives the real interface in headless Chrome
   (`CHROME_PATH` overrides the Windows default) at 2x and writes three sets:
   video captures to `public/captures/` (gitignored) with the element boxes the
   video frames on in `public/captures/targets.json`, the smaller tiles as
   `public/captures/tile-*.png` from a narrower layout drawn larger, and the
   README screenshots to `docs/media/screen-*.webp`. The scenes are drawn on the
   graphics card. HUD and mod art hosts are blocked, so no third-party HUD or
   mod artwork is captured.

3. **Render.** `pnpm render` writes `out/execs-promo.mp4` with sound for other
   platforms. `pnpm webp` writes the README's silent `out/execs-promo.webp`; copy
   it to `docs/media/promo.webp`. It needs an ffmpeg with libwebp on `PATH`.
   `pnpm announcement` renders the release graphic, and `pnpm readme` the
   README's header and install-steps images into `docs/media/`.
   `pnpm studio` previews everything.

## Local sources

One input stays on the maintainer's machine and reaches only rendered media:

- **The games' scenes.** Home's classes, heroes, maps, HUD and icons come from
  packs exported from a local install by `scene_cast_export`, `scene_hud_export`,
  `scene_place_export` and the `deadlock_scene_*_export` examples in
  `apps/desktop/src-tauri`, in `apps/desktop/.scene` (`EXECS_SCENE_DIR`
  overrides it). Without them Home shows its plain version.

## Pieces

- `src/timeline.json` is the one clock: 120 BPM at 30 fps, so a beat is 15
  frames. The picture (`src/timing.ts`) and the soundtrack read the same events.
- `music/compose.mjs` synthesizes the soundtrack from scratch (drums, bass,
  brass, a plucked lead, bells and the dot's pop) into
  `public/local/soundtrack.wav`. Nothing is sampled, so there is nothing to
  license.
- `src/DotField.tsx` draws the backdrop: the TF2 emblem in dots.
- `src/Stage.tsx` is the app window: camera, cursor, region reveals, change pops
  and key presses, all in capture coordinates.
- `webp.mjs` renders lossless frames at 960 px and encodes them as one looping
  WebP, which keeps the scenes' full color.
