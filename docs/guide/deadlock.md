# Deadlock

execs manages Deadlock profiles separately from Team Fortress 2, using `<data dir>/deadlock/` and only touching the live Deadlock folder (`game/citadel/`) while Deadlock is closed.

## Profiles

Use the **Profile** menu next to the game switcher in the header to capture your current setup (`Save current as…`), start a blank profile (`New profile`), switch between profiles, rename them, or delete them.

## Mods and slot priority

The **Mods** pane organizes everything under three views — **Browse**, **Installed mods**, and **Mod setup**:

- **Browse:** Search and install Deadlock mods directly from GameBanana (`20948`). Select multiple uploaded files at once when a listing offers color variants, optional voice lines, or add-ons, and use **Files…** on an already-installed card to download additional files from the same page. If an archive holds multiple `.vpk` mods, execs lets you choose which ones to install.
- **Installed mods:** Deadlock loads addon VPKs from `game/citadel/addons/pak01_dir.vpk` through `pak99_dir.vpk` and updates `mods.txt` to match enabled profile mods. Use **Import mod…** in the header for local `.vpk`, `.zip`, `.7z`, or `.rar` files. Lower slot numbers override higher slot numbers (`pak01` overrides `pak02`); when two enabled mods modify the same internal asset path, **Installed mods** reports the overlap with the winning and losing slot numbers. If an addon's `addoninfo.txt` declares a different `builtforclient` build number from your installed `steam.inf`, it is flagged as a build mismatch.
- **Mod setup (`gameinfo.gi`):** **Stock (managed)** tracks Deadlock's own `game/citadel/gameinfo.gi` and toggles only the `Game citadel/addons` entry under `SearchPaths` depending on whether your profile has enabled mods, snapshotting clean stock `gameinfo.gi` files per `PGIVersion`. **Custom (captured)** keeps a custom `gameinfo.gi`; if a Deadlock patch bumps `PGIVersion`, execs stops profile switches with custom `gameinfo.gi` until you either **Adopt live gameinfo.gi** or **Reset to stock + addons**. **Install** details (folder path, client build, write lock) also live here.

## User configs and game settings (Files)

**Files** creates, edits, lints, and removes user `.cfg` files inside `game/citadel/cfg/` (`autoexec.cfg` and helper scripts) under **Profile cfgs**. Your live Deadlock settings files (`user_convars_0_slot0.vcfg`, `user_keys_0_slot0.vcfg`, `machine_convars.vcfg`, `video.txt`) and Valve's shipped `citadel_*.cfg` scripts also appear in the list as **Read-only** so you can inspect them safely without risking Steam Cloud conflicts.

## Launch options

**Launch** stores per-profile launch flags for Steam app `1422450` (managing common flags through `+ Add option` or editing the launch string directly) and lets you compare, write, or adopt options from Steam's `localconfig.vdf` while Steam is closed. Unsafe options (`-autoconfig`, `-default`, `+quit`) are stripped automatically.
