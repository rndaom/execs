# Third-party content and credits

execs installs and displays content from the Team Fortress 2 and Deadlock communities. This file records
the outside projects it uses, how it uses them, and the license or permission
evidence identified for each. It describes the current release; earlier
releases may still offer catalogs retired here. Some
content is shipped in this repository; other content is fetched on the
player's machine under source-specific revision and validation rules. A source
pin is not a rights grant.

## Content the app installs or shows

| Project | How execs uses it | License or permission evidence |
|---|---|---|
| [mastercomfig](https://github.com/mastercomfig/mastercomfig) by mastercoms · [comfig.app](https://comfig.app) | Official release VPKs are downloaded at install time. Preset and module semantics come from its documentation. Graphics opens comfig.app pages in an in-app window. | MIT |
| [comfig-app](https://github.com/mastercomfig/comfig-app) | Preset and module documentation informs the Graphics settings. The hits index (pinned commit) lists comfig.app's hosted hit and kill sounds, which Sounds downloads from hits.comfig.app when a player previews or uses one. Its former preset screenshots have been removed from the current app. | MIT for the repository; that notice does not establish the rights in each uploaded sound or former screenshot. Users should review sharing rights before exporting a profile containing those sounds. |
| [hud-db](https://github.com/mastercomfig/hud-db) | The HUD catalog, banners and screenshots are loaded for browsing; the app shows the catalog's author information. README and promo media do not embed HUD artwork. | MIT for the repository; HUD authors supply catalog images. |
| [TF2HUD.Editor](https://github.com/CriticalFlaw/TF2HUD.Editor) by CriticalFlaw | HUD option schemas are consumed as data. The apply logic is first-party. | MIT |
| [CompVMInstaller](https://github.com/Yttrium-tYcLief/CompVMInstaller) by Yttrium, previews by Oblique | Earlier development builds fetched `animations.zip` and per-option JPEGs to build Viewmodels packs. The current app no longer fetches those files, compiles new packs from them, or ships their option mapping. Existing profile-owned VPKs remain usable and exportable. | The pinned [About box](https://github.com/Yttrium-tYcLief/CompVMInstaller/blob/b215a5cdfcd809ec3c2d71529e7a1eb22a72a39e/Project/CompVMInstaller/AboutBox1.Designer.vb) identifies the program as GPL-3.0. No separate rights file identifies terms for the animation ZIP or Oblique previews. The [public permission request](https://github.com/Yttrium-tYcLief/CompVMInstaller/issues/5) is open without a reply. |
| [casual-pre-loader](https://github.com/cueki/casual-pre-loader) by cueki | The preload mechanism (gameinfo toggle, in-place particle patches) was re-implemented in Rust from observed behaviour; no upstream code is included. New downloads and new selections from its default `mods.zip` library are retired. A previously saved choice can use an existing exact, hash-verified cache; without it, the player can review removal of only those saved library choices before switching. | GPL-3.0 for the upstream tool; the archive's mod collections belong to their authors and have no per-collection grant documented here. Existing profile exports can carry saved selections, while separately installed custom packs may contain author bytes. |
| [Flat Textures (2021)](https://gamebanana.com/mods/295065) by flewvar, using textures credited to JarateKing | The original author ZIP is fetched directly from GameBanana when this choice is applied or switched to, pinned by complete-file and loose-payload hashes, and installed into the player's local Casual preload pack. Its saved `Flat Textures v1` selection remains compatible. | The [current author checklist](https://gamebanana.com/apiv11/Mod/295065/LicensePage) allows direct download/install, asks before redistribution or distribution of modified/partial versions, and prohibits commercial use. The [mod credits](https://gamebanana.com/apiv11/Mod/295065/ProfilePage) name JarateKing as the texture source. This direct path does not resolve every underlying right or profile-sharing policy. |
| [Developer Textures Overhaul v2](https://gamebanana.com/mods/336110), reworked by FPS_Engineer from material reuploaded and continued by ayrtonSilna | The pinned 7z for this rework is fetched directly from GameBanana for the saved Casual choice. Its complete archive, contained VPK and exact 996-file game tree are verified before local packing; Developer-only Apply and switch do not require cueki's library. Profile ZIPs carry the selection without the author archive or generated preload pack. | The [current rework checklist](https://gamebanana.com/apiv11/Mod/336110/LicensePage) allows direct download/install and asks before redistribution or modified/partial distribution. The [earlier pack page](https://gamebanana.com/apiv11/Mod/302224/ProfilePage) says ayrtonSilna reuploaded material by an unidentified original creator before continuing it. Neither page establishes that creator's grant or generic custom-pack sharing permission. |
| [Square Series](https://gamebanana.com/mods/435309), submitted by ghytd | The pinned `squarever051.zip` supplies exact author-file VPKs for the saved No Burning Overlay and No Sentry Shield Overlay Casual choices. The app verifies the complete archive, each VPK and its game tree before local packing. Profile ZIPs carry selection metadata without the author archive or generated preload pack. | The [current checklist](https://gamebanana.com/apiv11/Mod/435309/LicensePage) allows direct download/install and asks before redistribution or modified/partial distribution. The [credits](https://gamebanana.com/apiv11/Mod/435309/ProfilePage) and archive do not separately identify overlay creators or grant profile-sharing rights. |
| [Venom Crosshairs](https://github.com/hbivnm/Venom-Crosshairs) and the [community list](https://github.com/hbivnm/Venom-Crosshairs-List) by HbiVnm and contributors | New catalog downloads are retired. Existing profile packs retain previously installed VTFs, including through switch and profile export/import; execs rebuilds them from saved local bytes. | Tool GPL-3.0; list unlicensed, crosshairs belong to their authors. Users should review sharing rights before exporting a pack containing these textures. |
| [TF2Hitsounds](https://github.com/WishingStardust/TF2Hitsounds) by WishingStardust | New catalog downloads are retired. Previously installed WAVs remain in profile packs and can still play and be auditioned; execs no longer re-fetches originals to change their baked boost. | No reuse license was found for the pinned sounds; they belong to their authors. Users should review sharing rights before exporting a profile containing them. |
| [mastercomfig cvar reference](https://github.com/mastercomfig/mastercomfig/tree/release/docs/tf2) | `packages/cfglint/src/cvars.gen.ts` contains pinned Windows/hidden command dumps and alias metadata from comfig configuration. Source revisions and applicability accompany the offline catalog. | MIT |
| [Valve Source SDK](https://github.com/ValveSoftware/source-sdk-2013) | Independently described command argument and bound facts with source provenance supplement the offline catalog; no SDK implementation is copied or vendored. | Source SDK license (upstream); metadata only. See `packages/cfglint/CATALOG.md`. |
| ICE cipher by Matthew Kwan | `core/src/ice.rs` is a port of the reference implementation, used to read weapon scripts from the user's own game files. | Public domain |
| [unrar-ng-sys](https://github.com/ttys3/unrar.rs) and [UnRAR](https://www.rarlab.com/rar_add.htm) by Alexander Roshal | Pinned `unrar-ng-sys` 0.7.7, used as a local copy with RARLAB's stable UnRAR 7.23 in place of its bundled beta (`apps/desktop/src-tauri/vendor/unrar-ng-sys/EXECS-VENDOR.md`), for RAR extraction only. It never creates RAR archives. | The Rust binding is MIT OR Apache-2.0; the native decoder uses the separate, non-OSI UnRAR license, including its restriction on recreating RAR compression. The full vendored license is hash-verified into packaged `DEPENDENCIES.txt`; this dependency is not relicensed as MIT. |

The Mods and Sounds pages browse and download from [GameBanana](https://gamebanana.com) through its public API; each mod or sound
belongs to its author. The app holds a list of names, authors and file numbers of GameBanana sounds for TF2 and Deadlock, not the
sounds; a sound is downloaded from GameBanana when a player plays or uses it. The app also talks to GameBanana, teamfortress.tv and Dropbox to resolve HUD
downloads linked from hud-db, links out to authors' imgur albums, and reads download and view
counts from [tf2huds.dev](https://tf2huds.dev). The app package does not
redistribute downloaded HUD or mod files. A user-initiated profile export can
contain an installed HUD or mod; its sharing rights remain the user's to check.

## Design inspiration

The Inventory page is inspired by
[Jengerer's Item Manager (JIM)](https://www.jengerer.com/item_manager/), by
Jengerer and its contributors. No JIM code or assets are copied or distributed.
No reuse license was identified in its public repository. The Inventory's
Steam helper is documented in
[`tools/inventory-probe/README.md`](tools/inventory-probe/README.md).

## Fonts and icons

- [Inter](https://rsms.me/inter/) by Rasmus Andersson, via `@fontsource/inter`. SIL Open Font License 1.1.
- [Phosphor Icons](https://phosphoricons.com/). MIT.

## Libraries

- [CodeMirror 6](https://codemirror.net/) and [Lezer](https://lezer.codemirror.net/)
  power the local Files editor, search, history and completion. MIT licenses;
  package versions and full notices are included in the dependency inventory.
- [libcurl](https://curl.se/libcurl/) through the [curl Rust binding](https://github.com/alexcrichton/curl-rust)
  handles HTTPS downloads with destination-bound connections. Windows uses
  Schannel; Linux uses OpenSSL. Their licenses and exact locked versions are
  included in the packaged dependency inventory.
- [meshoptimizer](https://github.com/zeux/meshoptimizer) by Arseny Kapoulkine:
  its vertex and index buffer decoders are ported to Rust to read Deadlock's
  models. MIT license.
- [bcdec](https://github.com/iOrange/bcdec), Copyright (c) 2022 Sergii Kudlai:
  its BC7 block decoder is ported to Rust to read Deadlock's textures, and
  to TypeScript for Home. MIT license.
- [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat),
  Copyright (c) 2015 ValveResourceFormat Contributors: its unpacking of
  compressed normals and tangents is ported to Rust to read Deadlock's models,
  and its lighting, fog and material shaders to Rust and WebGL to draw them. Its
  readers were the reference for materials and bone constraints. MIT license.
- [grimoire](https://github.com/Slush97/grimoire), Copyright (c) 2025 esoc: the
  reference for the cloth data in Deadlock's models. MIT license.
- [Symphonia](https://github.com/pdeljanov/Symphonia) decodes MP3 and Ogg Vorbis
  clips chosen in Sounds before they are prepared as hit or kill sound WAVs.
  MPL-2.0, used unmodified; its notices are in the dependency inventory.
- [ruzstd](https://github.com/KillingSpark/zstd-rs) 0.9.1 by Moritz Borcherding
  reads the Zstandard parts of Deadlock's own model files. MIT license; its
  notice is included in the dependency inventory.
- [Three.js](https://threejs.org/) draws Home for Team Fortress 2 and Deadlock.
  MIT license; its notice is included in the dependency inventory.
- [tauri-gstreamer-plugin](https://github.com/tauri-apps/tauri-gstreamer-plugin)
  `gst-plugin-tauri-v0.0.2` (`libgsttauriasset.so`, SHA-256
  `7e94585bd146e20022df4fee574f10967840bae9ded3b5099a13b182cdb0d2f8`) is added
  to the Linux `.deb` by the Tauri bundler. execs does not enable the asset
  protocol it serves, so nothing loads it, and the AppImage build removes it.
  MIT OR Apache-2.0.

Runtime dependencies are listed in `apps/desktop/package.json` and
`apps/desktop/src-tauri/Cargo.toml`. The Rust and JavaScript dependency inventory records permissive licenses
(MIT, Apache-2.0, BSD, ISC, Zlib, Unicode, MPL-2.0 for a few unmodified
crates). Linux builds use GTK and WebKitGTK under their upstream terms; AppImage system libraries and their notices are bundled separately.

## Valve

Team Fortress 2, Deadlock, Steam and their file formats belong to Valve Corporation.
The repository and installers do not package Valve's game archive files.
execs reads sprites, textures, models, maps, styles, sounds and weapon scripts from the player's own Team Fortress 2 and Deadlock installs to
build profile content. A user-initiated profile ZIP export copies the profile's
packs, which may contain game-derived bytes or third-party content. The player
controls whether to share that ZIP. Inventory shows Valve's own
item images and descriptions for the player's public Steam inventory, fetched
from Steam Community on use and cached locally; they are never packaged,
exported or shared. The promo GIF and README screenshots in
`docs/media` show the TF2 emblem, TF2's class emblems and, in the Inventory
scenes, Valve's item images and descriptions for a real backpack, as the app
displays them. Those images come from a local install and a local Inventory art
cache when the media is rendered; they are not stored in the repository as
separate files.

The app includes in-game captures from Team Fortress 2 and Deadlock as setting
previews. The games, maps, characters and art shown in them belong to Valve
Corporation. Four Casual setup previews also show mods by their authors, all
credited above: Flat Textures (2021) by flewvar, with textures by JarateKing;
Developer Textures Overhaul v2 by FPS_Engineer, continuing a pack reuploaded by
ayrtonSilna; and the No Burning Overlay and No Sentry Shield Overlay from Square
Series, submitted by ghytd. The mod files themselves are not included.

execs is a fan project and is not affiliated with Valve.

## Packaged notices

The installed `notices/` directory includes full Inter, Phosphor, JavaScript and
Rust dependency licenses, the comfig cvar-reference notice, and the meshoptimizer,
bcdec, ValveResourceFormat and grimoire notices for the code based on them.
Linux packages also carry system-library notices. This inventory records licenses;
it does not imply that unanswered community permission requests were granted.
