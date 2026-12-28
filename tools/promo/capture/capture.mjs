// Captures the desktop app's browser preview for the promo video and README.
//
//   node <repo>/node_modules/vite/bin/vite.js --config tools/promo/capture/vite.config.ts
//   pnpm capture                      (both sets; pass flow names to capture a subset)
//
// Each flow drives the real interface over the app's preview fixtures at 2x and
// snaps the states the video cuts between. Video captures go to
// public/captures (gitignored) with the element boxes the video frames on in
// public/captures/targets.json; README captures go to docs/media/screen-*.png.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE = process.env.EXECS_CAPTURE_URL ?? "http://localhost:1433";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const promo = path.resolve(import.meta.dirname, "..");
const VIDEO = path.join(promo, "public/captures");
const README = path.resolve(promo, "../../docs/media");

/** Hosts of third-party HUD and mod art; blocked so no such artwork is captured. */
const REMOTE_ART = [
  "*githubusercontent.com*",
  "*gamebanana.com*",
  "*imgur.com*",
  "*comfig.app*",
  "*tf2huds.dev*",
];

/** The crosshairs the tour picks: label and capture name. */
const CROSSHAIR_PICKS = [
  ["Solid plus", "plus"],
  ["Circle + dot", "circle"],
  ["Outlined", "outlined"],
];

/** The places the team stands in after the first one. */
const PLACES = ["Harvest", "Lakeside", "Suijin"];

/** The heroes the tour visits, in order. */
const HEROES = ["Infernus", "Haze", "Seven", "Warden", "Vindicta"];

/** Pictures of the hero as they are dragged once around. */
const TURN = 24;

/** The health bar presets the tour picks. */
const HP_BARS = [
  ["Flat clean", "flat"],
  ["Colorblind safe", "safe"],
  ["High contrast", "contrast"],
];

/** One hero in the strip under the scene. */
const PORTRAIT = "[data-hero]";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const button = "button, [role=button], [role=tab], [role=menuitem], summary";

/** Centre of the nth visible element matching `selector` whose label or text holds `text`. */
async function locate(page, selector, text, { exact = false, nth = 0 } = {}) {
  const handle = await page.waitForFunction(
    (selector, text, exact, nth) => {
      const hits = [...document.querySelectorAll(selector)].filter((element) => {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        const value = (
          element.getAttribute("aria-label") ||
          element.getAttribute("placeholder") ||
          element.textContent ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim();
        return exact ? value === text : value.includes(text);
      });
      const hit = hits[nth];
      if (!hit) return null;
      hit.scrollIntoView({ block: "nearest" });
      const box = hit.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
    { timeout: 8000 },
    selector,
    text,
    exact,
    nth,
  );
  return handle.jsonValue();
}

/** The last click, kept with the next capture as the place the tour's cursor goes. */
let clicked = null;

async function click(page, selector, text, options = {}) {
  const { x, y } = await locate(page, selector, text, options);
  await page.mouse.click(x, y);
  clicked = { x, y };
  await sleep(options.settle ?? 450);
}

async function open(page, state, settle = 2500) {
  await page.goto(`${BASE}/?preview=${state}`, { waitUntil: "load", timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await sleep(settle);
}

/** Time for a scene's models and place to load and be drawn. */
const SCENE = 7000;

/** Park the pointer on the header's empty middle, so no hover state is captured. */
async function park(page) {
  await page.mouse.move(page.viewport().width / 2, 28);
  await sleep(250);
}

/** Saving a profile opens the welcome tour, as after first-run setup; close it. */
async function skipWelcome(page) {
  const skipped = await page.evaluate(() => {
    const skip = [...document.querySelectorAll("[role=dialog] button")].find(
      (element) => element.textContent.trim() === "Skip",
    );
    skip?.click();
    return Boolean(skip);
  });
  if (skipped) await sleep(700);
}

async function openProfiles(page) {
  await click(page, "header summary", "Profile", { settle: 500 });
}

/** Hides the portraits but keeps the rest: the tour's dots fly to them and turn into them. */
const HIDE_PORTRAITS = `${PORTRAIT} { visibility: hidden !important; }`;

/** Click the Heavy in the scene: he stands in the middle of the team. */
async function clickHeavy(page) {
  const { width, height } = page.viewport();
  clicked = { x: width * 0.507, y: height * 0.49 };
  await page.mouse.click(clicked.x, clicked.y);
  await sleep(1800);
}

/**
 * Flows: each walks one part of the interface and snaps named states.
 * `snap(name, { park, hideItems })` screenshots and measures the current state.
 */
const FLOWS = {
  home: async (page, snap) => {
    await open(page, "home", SCENE);
    await snap("home-team");
    await clickHeavy(page);
    await snap("home-heavy");
    await click(page, "button", "Primary", { exact: true, settle: 1800 });
    await snap("home-minigun");
    await page.keyboard.press("Escape");
    await sleep(1500);
    for (const place of PLACES) {
      await click(page, "button", place, { exact: true, settle: 4000 });
      await snap(`home-${place.toLowerCase()}`);
    }
  },
  view: async (page, snap) => {
    await open(page, "home", SCENE);
    await click(page, "button", "Your view", { exact: true, settle: 4000 });
    await snap("view");
    await click(page, "button", "Crosshair", { exact: true, settle: 1500 });
    await snap("crosshair");
    for (const [label, name] of CROSSHAIR_PICKS) {
      await click(page, "button", label, { exact: true, settle: 900 });
      await snap(`crosshair-${name}`);
    }
    await click(page, "button", "Green", { exact: true, settle: 900 });
    await snap("crosshair-green");
    await click(page, "button", "Weapon", { exact: true, settle: 1500 });
    await snap("weapon");
    await click(page, "button", "Hands only", { exact: true, settle: 1500 });
    await snap("weapon-hands");
    await click(page, "button", "Hidden", { exact: true, settle: 1500 });
    await snap("weapon-hidden");
    await click(page, "button", "Graphics", { exact: true, settle: 1500 });
    await snap("graphics");
    await click(page, "button", "Crosshair", { exact: true, settle: 1200 });
    await click(page, "button", "Per weapon", { exact: true, settle: 1500 });
    await snap("crosshair-weapons");
  },
  binds: async (page, snap) => {
    await open(page, "settings-binds");
    await snap("binds");
    await click(page, "button", "Set a key for Taunt", { settle: 300 });
    await snap("binds-recording");
    await page.keyboard.press("KeyG");
    await sleep(600);
    await click(page, "button", "Set a key for Reload", { settle: 300 });
    await snap("binds-recording-reload");
    await page.keyboard.press("KeyR");
    await sleep(900);
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const element of document.querySelectorAll("*")) element.scrollTop = 0;
    });
    await snap("binds-recorded");
  },
  sounds: async (page, snap) => {
    await open(page, "settings-sounds");
    await snap("sounds");
    await click(page, button, "Sound library", { exact: true, settle: 1500 });
    await snap("sounds-library");
    await click(page, "button", "Use Bubble pop (comfig.app) for hits", { settle: 1200 });
    await snap("sounds-used");
  },
  profiles: async (page, snap) => {
    await open(page, "home", SCENE);
    await openProfiles(page);
    for (const name of ["Competitive", "Casual", "Potato PC"]) {
      const { x, y } = await locate(page, "input", "Save current as");
      await page.mouse.click(x, y, { count: 3 });
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");
      await sleep(700);
      await skipWelcome(page);
    }
    await page.evaluate(() => document.activeElement?.blur());
    await snap("profiles-menu");
    await click(page, button, "Actions for Competitive", { exact: true, settle: 400 });
    await click(page, button, "Compare with active", { settle: 1200 });
    await snap("compare");
    await click(page, "button", "Switch to Competitive", { settle: 2600 });
    await snap("switch-done");
  },
  news: async (page, snap) => {
    await open(page, "home", SCENE);
    await click(page, "button", "All settings", { exact: true, settle: 500 });
    await page.keyboard.type("fov");
    await sleep(700);
    await snap("search");
    await page.keyboard.press("Escape");
    await open(page, "deadlock-import");
    await snap("import");
  },
  deadlock: async (page, snap) => {
    await open(page, "deadlock-ready", SCENE);
    await snap("dl-hero");
    await snap("dl-hero-empty", { hide: HIDE_PORTRAITS });
    for (const hero of HEROES) {
      await click(page, "button", hero, { exact: true, settle: 2500 });
      await snap(`dl-hero-${hero.toLowerCase()}`);
    }
  },
  turn: async (page, snap) => {
    await open(page, "deadlock-ready", SCENE);
    await click(page, "button", "Infernus", { exact: true, settle: 2500 });
    const { width } = page.viewport();
    await page.mouse.move(width * 0.6, 420);
    await page.mouse.down();
    for (let step = 0; step < TURN; step += 1) {
      await page.mouse.move(width * (0.6 + (0.3 * step) / TURN), 420);
      await sleep(180);
      await snap(`dl-turn-${step}`, { park: false });
    }
    await page.mouse.up();
  },
  duel: async (page, snap) => {
    await open(page, "deadlock-ready", SCENE);
    await click(page, "button", "Your view", { exact: true, settle: 4500 });
    await snap("dl-view");
    await click(page, "button", "HUD", { exact: true, settle: 1500 });
    await snap("dl-hud");
    for (const [label, name] of HP_BARS) {
      await click(page, "button", label, { settle: 1200 });
      await snap(`dl-hud-${name}`);
    }
    await click(page, "button", "Crosshair", { exact: true, settle: 1500 });
    await snap("dl-crosshair");
    await click(page, "button", "Compact hybrid", { settle: 1200 });
    await snap("dl-crosshair-hybrid");
    await click(page, "button", "Camera", { exact: true, settle: 1500 });
    await snap("dl-camera");
    await click(page, "button", "110°", { exact: true, settle: 1500 });
    await snap("dl-camera-wide");
    await click(page, "button", "Graphics", { exact: true, settle: 1500 });
    await snap("dl-graphics");
  },
  files: async (page, snap) => {
    await open(page, "settings-files");
    await click(page, "button", "danger.cfg", { settle: 1500 });
    await click(page, "button", "Problems", { settle: 1200 });
    await snap("files");
  },
};

/**
 * Element boxes the video frames its camera and pops on, in CSS px of the
 * 1440x900 capture. Every `text` entry must appear. "climb" starts from
 * the tightest element holding the first text and climbs to the first
 * ancestor holding them all: the visible row or panel rather than the page.
 */
const MARKS = {
  "profiles-menu": {
    menu: { selector: "header details[open] > div", text: ["Import profile"] },
    actions: { selector: "button", text: ["Actions for Competitive"] },
  },
  compare: {
    dialog: { selector: "[role=dialog]", text: ["Competitive"] },
    switch: { selector: "button", text: ["Switch to Competitive"] },
  },
  "switch-done": {
    progress: { selector: "*", text: ["Profile applied", "Game closed", "Done"], pick: "climb" },
  },
  binds: {
    taunt: { selector: "[data-testid=bind-row-taunt]", text: [] },
    reload: { selector: "[data-testid=bind-row-reload]", text: [] },
  },
};

async function measure(page, { selector, text, pick = "first", exact = false, nth = 0 }) {
  return page.evaluate(
    (selector, texts, pick, exact, nth) => {
      const clean = (value) => (value ?? "").replace(/\s+/g, " ").trim();
      const area = (element) => {
        const box = element.getBoundingClientRect();
        return box.width * box.height;
      };
      let hit;
      if (pick === "climb") {
        hit = [...document.querySelectorAll(selector)]
          .filter((element) => area(element) > 0 && clean(element.textContent).includes(texts[0]))
          .sort((a, b) => area(a) - area(b))[0];
        while (hit && !texts.every((text) => clean(hit.textContent).includes(text))) {
          hit = hit.parentElement;
        }
      } else {
        const hits = [...document.querySelectorAll(selector)].filter((element) => {
          if (area(element) === 0) return false;
          const value = clean(
            element.getAttribute("aria-label") ||
              element.getAttribute("placeholder") ||
              element.textContent,
          );
          return exact ? value === texts[0] : texts.every((text) => value.includes(text));
        });
        if (pick === "smallest") hits.sort((a, b) => area(a) - area(b));
        hit = hits[nth];
      }
      if (!hit) return null;
      const box = hit.getBoundingClientRect();
      const round = (value) => Math.round(value * 10) / 10;
      return {
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
      };
    },
    selector,
    text,
    pick,
    exact,
    nth,
  );
}

/** Every hero's portrait, for the dots that fly to them. */
function portraitBoxes(page) {
  return page.evaluate(
    (selector) =>
      Object.fromEntries(
        [...document.querySelectorAll(selector)].map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [element.getAttribute("data-hero"), { x, y, width, height }];
        }),
      ),
    PORTRAIT,
  );
}

/** Which flows go where, at what size; `keep` limits a set to certain snaps. */
const SETS = {
  video: { dir: VIDEO, prefix: "", width: 1440, height: 900, flows: Object.keys(FLOWS) },
  // The recap tiles: a narrower layout drawn larger, so small tiles stay legible.
  // Same 2880x1800 pixels as the video captures.
  tiles: {
    dir: VIDEO,
    prefix: "tile-",
    width: 1028,
    height: 643,
    scale: 2.8,
    flows: ["news", "view", "sounds", "files"],
    keep: ["search", "import", "graphics", "crosshair-weapons", "sounds-used", "files"],
  },
  readme: {
    dir: README,
    prefix: "screen-",
    type: "webp",
    width: 1280,
    height: 800,
    flows: ["home", "view", "deadlock", "duel", "profiles", "binds"],
    keep: [
      "home-team",
      "crosshair-plus",
      "dl-hero-infernus",
      "dl-hud-flat",
      "compare",
      "binds-recorded",
    ],
  },
};

const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const setName = process.argv.find((arg) => arg.startsWith("--set="))?.slice(6) ?? "video";
const set = SETS[setName];
mkdirSync(set.dir, { recursive: true });

const targetsFile = path.join(VIDEO, "targets.json");
const targets =
  setName === "video" && existsSync(targetsFile)
    ? JSON.parse(readFileSync(targetsFile, "utf8"))
    : {};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  // The scenes need the graphics card; headless Chrome draws them in software otherwise.
  args: [
    "--ignore-gpu-blocklist",
    "--enable-gpu",
    ...(process.platform === "linux" ? ["--use-angle=gl"] : []),
  ],
});
try {
  for (const flow of set.flows) {
    if (only.length > 0 && !only.includes(flow)) continue;
    const page = await browser.newPage();
    // Pending drafts guard navigation with "Leave site?"; captures always leave.
    page.on("dialog", (dialog) => void dialog.accept());
    await page.setViewport({
      width: set.width,
      height: set.height,
      deviceScaleFactor: set.scale ?? 2,
    });
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    // Keep third-party art out. (Request interception would also stall the cfg
    // analysis worker, so block by URL instead.)
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.setBlockedURLs", { urls: REMOTE_ART });
    const snap = async (name, { park: parkPointer = true, hide = null } = {}) => {
      if (set.keep && !set.keep.includes(name)) return;
      if (parkPointer) await park(page);
      const style = hide ? await page.addStyleTag({ content: hide }) : null;
      if (style) await sleep(150);
      const type = set.type ?? "png";
      const file = path.join(set.dir, `${set.prefix}${name}.${type}`);
      await page.screenshot({ path: file, type, ...(type === "webp" ? { quality: 88 } : {}) });
      console.log(`captured ${path.relative(promo, file)}`);
      if (style) await style.evaluate((element) => element.remove());
      if (setName !== "video") return;
      if (MARKS[name] || clicked) {
        targets[name] = clicked ? { click: { ...clicked, width: 0, height: 0 } } : {};
        clicked = null;
        for (const [mark, query] of Object.entries(MARKS[name] ?? {})) {
          const box = await measure(page, query);
          if (!box) throw new Error(`no element for mark ${name}.${mark}`);
          targets[name][mark] = box;
        }
      }
      if (name === "dl-hero") targets.portraits = await portraitBoxes(page);
    };
    try {
      clicked = null;
      await FLOWS[flow](page, snap);
    } catch (error) {
      console.error(`FAILED ${flow}: ${error.message}`);
      process.exitCode = 1;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  if (setName === "video") writeFileSync(targetsFile, `${JSON.stringify(targets, null, 2)}\n`);
}
