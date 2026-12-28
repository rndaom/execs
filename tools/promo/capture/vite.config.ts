import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Serves the desktop app's browser preview the way a release build looks, for
 * promo and README captures. It changes nothing in apps/desktop:
 *
 * - Development-only surfaces ("Preview data" labels, Files catalog gaps) are
 *   compiled out, as `vite build` does for the packaged app.
 * - The 3D scenes come from packs exported from a game (see README.md).
 *
 * Game art reaches only rendered media, never the repository.
 */
const desktop = path.resolve(__dirname, "../../../apps/desktop");
const desktopPackage = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8")) as {
  version: string;
};
/** The 3D scenes' exported packs; without them the preview draws plain shapes. */
const sceneDir = process.env.EXECS_SCENE_DIR ?? path.join(desktop, ".scene");

/** Exact source edits by file; a missing anchor fails loudly instead of capturing the wrong UI. */
const EDITS: Record<string, [string, string][]> = {
  "src/FilesPane.tsx": [["import.meta.env.DEV", "false"]],
  // GameBanana has no answer in a capture; its list stays empty without a remark.
  "src/scene/ModChoices.tsx": [['"Nothing here yet."', '""']],
  "src/SettingsHost.tsx": [
    ["previewData={import.meta.env.DEV && !isTauri()}", "previewData={false}"],
  ],
  "src/lib/preview-bridge.ts": [
    // The class emblems come from the scene packs on every page.
    [
      'return state === "home"\n        ? readExportedPictures(',
      "return true\n        ? readExportedPictures(",
    ],
    // Steam already has the profile's launch options, the usual state, so the
    // header carries no sample-data warning.
    ["const steamOptions = steamLaunchOptions;", "const steamOptions = launchOptions;"],
    [
      'let deadlockSteamLaunchOptions: string | null = "-console";',
      'let deadlockSteamLaunchOptions: string | null = "-console -novid";',
    ],
    // Home wears TF2's own HUD: no third-party HUD art is captured.
    ['let hudEditedInTf2 = state === "home" ? "m0rehud" : null;', "let hudEditedInTf2 = null;"],
    [
      ': state === "home"\n        ? {\n            installed: {\n              id: "m0rehud",',
      ': false\n        ? {\n            installed: {\n              id: "m0rehud",',
    ],
    // Sounds starts from TF2's default hit sound, not a retired catalog sound
    // with its legacy notice.
    [
      'state === "settings-sounds" ? { hit: { name: "quack", source: "community" } } : null;',
      "null;",
    ],
  ],
};

function releaseLook(): Plugin {
  return {
    name: "execs-release-look",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use("/.scene", (request, response) => {
        const name = decodeURIComponent((request.url ?? "").split("?")[0]).replace(/^\/+/, "");
        const file = path.join(sceneDir, name);
        if (!name || name.split("/").includes("..") || !existsSync(file)) {
          response.statusCode = 404;
          response.end();
          return;
        }
        response.end(readFileSync(file));
      });
    },
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      const edits = Object.entries(EDITS).find(([suffix]) => file.endsWith(suffix))?.[1];
      if (!edits) return null;
      let next = code;
      for (const [from, to] of edits) {
        if (!next.includes(from))
          throw new Error(
            `${file} changed near ${JSON.stringify(from.slice(0, 60))}; update the capture config.`,
          );
        next = next.replaceAll(from, to);
      }
      return next;
    },
  };
}

export default defineConfig({
  root: desktop,
  define: {
    __APP_VERSION__: JSON.stringify(desktopPackage.version),
  },
  plugins: [releaseLook(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.join(desktop, "src"),
    },
  },
  clearScreen: false,
  server: {
    port: Number(process.env.EXECS_CAPTURE_PORT ?? 1433),
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
