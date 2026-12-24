# Deadlock

execs manages Deadlock profiles separately from Team Fortress 2, using `<data dir>/deadlock/` and only touching the live Deadlock folder (`game/citadel/`) while Deadlock is closed.

## Profiles

Use the **Profile** menu next to the game switcher in the header to capture your current setup (`Save current as…`), start a blank profile (`New profile`), import a setup from another mod manager or community pack (`Import setup…`), switch between profiles, rename them, or delete them. Unsaved changes in Deadlock panes prompt before switching profiles, importing over the active profile, switching games, changing installs, or closing the window.

execs never deletes a mod it did not install. When a change would replace mods it finds in `game/citadel/addons/`, it saves them first and tells you where they went:

- **No active profile:** your whole current setup is saved as a profile named **Previous setup**. Switch to it to get everything back.
- **Active profile:** mods you added by hand join that profile, turned on, after your other mods. When you switch, they stay with the profile you are leaving.
- **A mod file you replaced by hand:** your new file takes its place, and the old version stays in the list, turned off.

If a mod cannot be saved, execs names the file and changes nothing. Saved mods take disk space until you remove them or delete the profile.

## Performance

The **Performance** pane configures Deadlock presets, locally built performance packs, and individual settings on the active profile while Deadlock is closed, alongside your installed mods, organized into five views — **Overview**, **Performance mods**, **Visuals**, **Engine & pacing**, and **Import & cleanup**:

- **Overview:** Choose **Stock** (reverts execs-managed keys cleanly), **Competitive** (native clarity, Medium shadows to keep airborne hero drop-shadows, `fps_max 1000`, and Valve's `786432` network rate with zero `gameinfo.gi` edits), or **Competitive+** (adds verified match-safe `GameInfo/ConVars` tweaks). Below the presets, adjust `r_aspectratio` with **Stock**, **Wide**, **Ultra**, and **Max** quick buttons and a zooming Field of View preview (106°–126° horizontal FOV).
- **Performance mods:** Toggle four non-HUD `.vpk` performance packs built directly from your installed Deadlock files — **Sound update cap** (caps active 3D spatial audio updates to ~60 Hz), **Particle pruning** (`Standard` or `Reduced tracers`, removing decorative glow, smoke, sparks, and haze while keeping ability shapes and warnings), **Brighter lighting** (removes vignette, base bloom, and lamp glow with brighter shadows while keeping gameplay status effects intact), and **Low detail map** (caps world architecture textures to 64×64). Enabled packs appear in **Installed mods** alongside your GameBanana mods, follow slot priority and conflict detection, and can be rebuilt with one click after a Deadlock update.
- **Visuals:** Tune `video.txt` sharpness, upscaling (with contextual DLSS quality/model and FSR sharpness controls when active), shadows, lighting, color correction, flash reduction, fullscreen brightness, and post-processing controls with inline expandable **Preview** comparisons.
- **Engine & pacing:** Tune CPU ConVars (`cloth_update`, unchanged entity callbacks, Panorama HUD layer caching, `0s`–`5s` ragdoll duration, health bar ticks including **Off**) and `machine_convars.vcfg` frame-rate / latency / network settings.
- **Import & cleanup:** Remove ignored dead `setting.*` lines from `video.txt` and safely import community `gameinfo.gi`, `video.txt`, `.cfg`, or `.zip` pack archives (such as CompLock packs, installing selected `.vpk` addons as normal profile mods while reviewing safe config overrides). execs edits existing files in place, preserves GPU/display keys and matchmaking-checked `gameinfo.gi` sections, and keeps `.orig` backups so later in-game menu changes survive.

## Binds

The **Binds** pane stores per-profile Deadlock keybinds, casting modes, and custom console binds while Deadlock is closed. Actions you have not overridden show the live key currently saved in Deadlock and stay untouched until you rebind them.

- **Quick cast & alternate cast:** Set per-slot casting modes (**Default**, **Quick**, **Instant**, **Confirm**) for **Ability 1–4** and **Active items**, plus your **Alternate cast mode** (**Alt-cast button**, **Double tap**, **Press & hold**). execs flags when **Press & hold** conflicts with **Quick** cast (cast on release).
- **In-game keybinds:** Filter by category (**Movement**, **Combat**, **Abilities**, **Items & shop**, **Comms & pings**, **Spectator & UI**) or search by name. Click any primary key cap — or **+ Alt** for a secondary bind — to record keyboard keys, modifier chords (`Alt + 1`, `Shift + Enter`), mouse buttons (`Mouse 1`–`Mouse 5`), or scroll wheel (`Esc` cancels). Same-context conflicts ask whether to replace or keep the current key.
- **Custom console binds:** Bind any single-line Source 2 console command (`disconnect`, `toggleconsole`, `say_team …`) to a key, validated with Deadlock `.cfg` lint checks. If the key already has an action or another command, execs asks before binding it.
- **Safe patching and revert:** In-game binds and casting modes patch Steam Cloud's `remote/cfg/citadelkeys_personal.lst` (with quick-cast modes mirrored to `machine_convars.vcfg`), and custom console binds patch `local/cfg/user_keys_0_slot0.vcfg` and `remote/user_keys.vcfg` identically. Each managed bind shows an orange change dot and reset button; **Reset all** restores your `.orig` backups cleanly while keeping later in-game rebinds.

## Gameplay

The **Gameplay** pane stores per-profile overrides for Deadlock's mouse, camera, control, combat, shop, and telemetry settings while Deadlock is closed. Settings you have not overridden show the live value currently saved in Deadlock and stay untouched until you change them.

- **Mouse & aim:** Mouse sensitivity, Y-axis scaling, zoom sensitivity ratio, and Invert Y-axis.
- **Camera & comfort:** In-game Camera FOV (`70°`–`110°` with quick `90° Stock`, `100°`, and `110°` presets), Reduce camera shake, and Reduce flashing effects.
- **Controls & movement:** Toggle zoom (ADS), Toggle crouch, Cancel with ability key, Auto-fire, Auto-mantle (forward, backward, in air), and alternate-cast hold and double-tap timings (`50`–`1000 ms`).
- **Combat, HUD & shop:** Damage numbers mode (`Per hit`, `Running total`, `End total`), Name above health bars, health numbers, ally health numbers, unit indicator distance, Speedometer HUD, Quickbuy, auto-buy queued items, auto-queue build items, and focusing shop search on open.
- **Telemetry & interface:** HUD telemetry for FPS & frame time, ping, and network issues (`Never`, `If poor`, `Always`), detailed network telemetry, 21:9 ultrawide HUD clamp, Streamer mode, Mute audio when unfocused, and Enable developer console.
- **Per-setting and full revert:** Each managed setting shows an orange change dot and a reset button to return that single option to Deadlock's own value; **Reset all** clears every gameplay override on the profile and restores your `.orig` backups cleanly while preserving later in-game changes.

## HUD

The **HUD** pane organizes Deadlock interface customization under three views — **HP Bars**, **Crosshair**, and **HUD mods**:

- **HP Bars:** Customize Deadlock's overhead hero health bars on the active profile while Deadlock is closed:
  - **Hideout preview** shows Wraith with your draft bar above her head. Choose Enemy, Ally or Neutral, drag to orbit, scroll to zoom, or select Close-up. Click Wraith or the bar to test damage. Switch between 900 HP and 3,200 HP to compare tick spacing.
  - The scene comes from your own Deadlock install. The first time you open HP Bars, execs builds it in a few seconds and keeps it, then rebuilds it after a Deadlock update. Without Deadlock or WebGL the preview shows a flat lineup instead.
  - **Style:** Start from **Stock**, **Flat clean**, **High contrast**, **Minimal**, or **Colorblind safe**, or pick a custom bar shape (**Stock**, **Flat**, **Beveled**, **Slanted**, **Rounded**), solid flat vs stock textured fill, width/height scaling, and outline thickness in the side inspector while the 3D scene stays in view.
  - **Colors & feedback:** Customize enemy, ally, neutral, shield, damage flash, healing, and empty-bar colors (including red-green and blue-yellow colorblind-safe palettes), plus tick spacing/style, HP numbers, hero nameplates, hit wiggle, damage trail speed, critical low-HP flash, and stamina pips.
  - Clicking **Apply HP bars** patches on top of your own installed Deadlock files and packs them into **execs HP Bars** at slot 1 alongside any matching `citadel_unit_status_*` settings. If another installed HUD mod also changes overhead health bars, execs notes that only its overhead bars are overridden (or offers a one-click **Move above \<mod\>** button if the other mod was moved ahead of `execs HP Bars`). Switching to **Stock** or clicking **Reset to stock** removes the pack and restores Valve's defaults cleanly.
- **Crosshair:** Design and preview your Deadlock reticle while Deadlock is closed:
  - **Live preview:** Switch between **Bright lane**, **Dark alley**, **Busy fight**, and **Neutral** backdrops at **1×** or **2×** zoom, and click the preview (or **Test fire** / **Hitmarker**) to check firing spread and hitmarker visibility.
  - **Presets, lines, dot & hitmarker:** Start from **Stock**, **Static cross**, **Green dot**, **Compact hybrid**, or **High contrast**, then tune fill/border colors, static vs dynamic motion, hero gap collapse, themed hero reticles, line/dot geometry and borders, and hitmarker duration (`0 ms` to hide hitmarkers). Use **Copy code** and **Paste code** to share `DLX1:` codes or import pasted `citadel_hero_settings.lst` lines and `citadel_crosshair_*` commands.
  - Clicking **Apply crosshair** patches `base` reticle keys in place inside Steam Cloud's `userdata/<account>/1422450/remote/cfg/citadel_hero_settings.lst` (preserving mouse sensitivity and hero-specific blocks) and updates `citadel_crosshair_hit_marker_duration` in `machine_convars.vcfg` when changed from 100 ms. Switching back to **Stock** or clicking **Reset to stock** restores your `.orig` backup cleanly while keeping any later in-game sensitivity edits.
- **HUD mods:** Browse, filter by subcategory (**Character HUD**, **Cursors**, **Gameplay**, **Items HUD**), search, and install community Deadlock HUD mods directly from GameBanana's Deadlock **HUD** section as `.vpk` addons on the active profile (supporting multi-file selection, `Files…` for variants, and multi-`.vpk` archive selection). Installed HUD mods appear in **Mods → Installed mods** where slot priority and file overlaps with **execs HP Bars** can be managed.

## Sounds

The **Sounds** pane gives you two ways to change Deadlock audio on your active profile while Deadlock is closed:

- **Browse sound mods:** Search, listen to inline audio previews right on each card (with pause, scrub, and preview volume), and install Deadlock sound mods from GameBanana's `Sounds` section — covering hero abilities and ultimates, heavy melee, parry, killsounds, music, voice lines, item sounds, and full sound packs — directly as `.vpk` addons in your profile's **Mods** list. (The same GameBanana `Sounds` section is also available from the `Mods | Sounds` switch under **Mods → Browse**.)
- **Custom audio:** Replace up to seven shared Deadlock cues — **Body hit**, **Headshot**, **Kill**, **Death**, **Heavy melee**, **Parry**, and **Soul orb** — using your own `.wav`, `.mp3`, or `.ogg` file (up to 8 MB) or a community clip from `comfig.app`. Drag the waveform handles (or click **Auto-trim silence**) to trim start and end points, adjust **Volume** (`-18 dB` to `+12 dB`) and **Pitch** (`50%`–`200%`), and test with **Play** or **Rapid fire ×5**. Clicking **Save sounds** compiles your selected cues into Source 2 `.vsnd_c` audio inside **execs Custom Sounds**, a managed `.vpk` addon that works alongside GameBanana mods and switches cleanly per profile. Resetting all cues to Stock removes the pack automatically.

## Mods and slot priority

The **Mods** pane organizes everything under four views — **Browse**, **Installed mods**, **Import**, and **Mod setup**:

- **Browse:** Search and install Deadlock mods and sound mods up to 4 GB directly from GameBanana (`20948`), using the `Mods | Sounds` switch to jump between visual/gameplay mods and sound mods. Select multiple uploaded files at once when a listing offers color variants, optional voice lines, or add-ons, and use **Files…** on an already-installed card to download additional files from the same page. If an archive holds multiple `.vpk` mods, execs lets you choose which ones to install.
- **Installed mods:** Deadlock loads enabled addon VPKs in profile order from `game/citadel/addons/pak01_dir.vpk` through `pak99_dir.vpk`; execs leaves any existing `mods.txt` untouched and reads `mods.txt` only when capturing an existing setup or importing a pack archive to pick up mod titles. Use **Import mod…** in the header for local `.vpk`, `.zip`, `.7z`, or `.rar` files up to 4 GB. Lower slot numbers override higher slot numbers (`pak01` overrides `pak02`); when two enabled mods modify the same internal asset path, **Installed mods** reports the overlap with the winning and losing slot numbers. If an addon's `addoninfo.txt` declares a different `builtforclient` build number from your installed `steam.inf`, it is flagged as a build mismatch, and if an addon overrides a Panorama HUD layout (`panorama/layout/*.vxml_c`) that is missing panel IDs added in your installed Deadlock build, **Installed mods** warns you which layout and panel IDs are missing so you can disable or update the mod before launching.
- **Import:** Bring existing setups into a new or active Deadlock profile without touching external mod managers' own files:
  - **Mod managers on this PC:** Automatically detects local **Deadlock Mod Manager** (`dev.stormix.deadlock-mod-manager` or `addons/.dmm.json`) and **Grimoire** (`profiles.json`, `mod-metadata.json`, or `game/citadel/grimoire`) setups and lets you pick which source profile, mods, load order, and crosshair to import.
  - **Files, archives, and community setups:** Open a `mod-interchange.json` bundle (JSON file, folder, or `.zip`), a `.modprofile.json` file, or a community folder / `.zip` / `.7z` / `.rar` pack containing `.vpk` addons (`mods.txt` titles and `pakNN` ordering), performance configs (`video.txt`, `gameinfo.gi`, `machine_convars.vcfg`), crosshair and sensitivity (`citadel_hero_settings.lst`), gameplay settings (`user_convars*.vcfg`), keybinds (`citadelkeys_personal.lst`, `user_keys*.vcfg`), and user `.cfg` files.
  - **Portable share code:** Paste a Grimoire / portable `mp1:` share code (or raw interchange JSON) to inspect its mod list, resolve each GameBanana upload (showing exact matches, latest-upload upgrades, and unavailable listings), preview any included crosshair or `autoexec.cfg` commands before opting in, and download selected mods cleanly into your profile.
- **Mod setup (`gameinfo.gi`):** **Stock (managed)** tracks Deadlock's own `game/citadel/gameinfo.gi` and toggles only the `Game citadel/addons` entry under `SearchPaths` depending on whether your profile has enabled mods, snapshotting clean stock `gameinfo.gi` files per `PGIVersion`. **Custom (captured)** keeps a custom `gameinfo.gi`; if a Deadlock patch bumps `PGIVersion`, execs stops profile switches with custom `gameinfo.gi` until you either **Adopt live gameinfo.gi** or **Reset to stock + addons** (which refuses without deleting your saved copy if no clean stock backup exists and the live `gameinfo.gi` is custom — verify Deadlock's files in Steam first). **Install** details (folder path, client build, write lock) also live here.

## User configs and game settings (Files)

**Files** creates, edits, lints, and removes user `.cfg` files inside `game/citadel/cfg/` (`autoexec.cfg` and helper scripts) under **Profile cfgs**. Your live Deadlock settings files (`user_convars_0_slot0.vcfg`, `user_keys_0_slot0.vcfg`, `machine_convars.vcfg`, `video.txt`) and Valve's shipped `citadel_*.cfg` scripts also appear in the list as **Read-only** so you can inspect them safely without risking Steam Cloud conflicts.

## Launch options

**Launch** stores per-profile launch flags for Steam app `1422450` (managing common flags through `+ Add option` or editing the launch string directly) and lets you compare, write, or adopt options from Steam's `localconfig.vdf` while Steam is closed. Steam sync refreshes when the window regains focus or when you click **Check again**, and disables writing to Steam if no Steam account config is found. Unsafe options (`-autoconfig`, `-default`, `+quit`) are stripped automatically.
