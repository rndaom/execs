// The README's tour: the promo without sound, as an animated WebP at 960 px.
//
//   node webp.mjs [out.webp]      (default out/execs-promo.webp)
//
// Frames are rendered losslessly and handed to ffmpeg's libwebp (`FFMPEG`
// overrides the one on PATH; Remotion's own has no WebP encoder). WebP keeps the
// scenes' full colour, which a GIF's 256 colours can't, in a smaller file.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const outFile = path.resolve(process.argv[2] ?? path.join(here, "out/execs-promo.webp"));
const frames = path.join(here, "out/webp");
const { fps } = JSON.parse(readFileSync(path.join(here, "src/timeline.json"), "utf8"));

rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
mkdirSync(path.dirname(outFile), { recursive: true });
execFileSync(
  process.execPath,
  [
    path.join(here, "node_modules/@remotion/cli/remotion-cli.js"),
    "render",
    "Promo",
    // Relative: Remotion rejects an absolute path whose parent folders contain a dot.
    path.relative(here, frames),
    "--sequence",
    "--image-format=png",
    "--scale=0.5",
    "--log=warn",
  ],
  { stdio: "inherit", cwd: here },
);
execFileSync(
  process.env.FFMPEG ?? "ffmpeg",
  [
    ...["-v", "error", "-y", "-framerate", String(fps)],
    ...["-i", path.join(frames, "element-%04d.png")],
    ...["-c:v", "libwebp_anim", "-pix_fmt", "yuv420p", "-quality", process.env.QUALITY ?? 86],
    ...["-compression_level", "5", "-loop", "0", "-map_metadata", "-1", "-fflags", "+bitexact"],
    outFile,
  ],
  { stdio: "inherit" },
);
console.log(
  `Wrote ${path.relative(process.cwd(), outFile)}: ${(statSync(outFile).size / 1e6).toFixed(1)} MB`,
);
