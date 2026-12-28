<p align="center">
  <img src="docs/media/readme-header.png" width="100%" alt="execs. See and change your whole setup for Team Fortress 2 and Deadlock. Free and open source for Windows and Linux.">
</p>

<p align="center">
  <a href="https://github.com/rndaom/execs/releases/latest"><b>Download</b></a> ·
  <a href="#install">Install</a> ·
  <a href="docs/guide/README.md">Guide</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/media/promo.webp" width="960" alt="A tour of execs. Team Fortress 2: the nine classes on Home, a class with its weapons, maps, crosshairs and hidden weapons in your view, binds, and comparing and switching profiles. Deadlock: heroes, health bars, crosshair, camera and graphics.">
</p>

## What it does

execs shows Team Fortress 2 and Deadlock the way your own setup makes them look, drawn from the games on your computer. Click what you want to change, and see the result before you launch.

- **Your characters.** All nine TF2 classes and every Deadlock hero, wearing the mods in your setup. Click one to try a skin from GameBanana on it and turn it on or off.
- **Your view.** The game through your eyes, with your HUD, crosshair, weapon, field of view and graphics settings together.
- **Everything else.** Binds, hit and kill sounds, gameplay settings, launch options and your own cfg files, with a search that also knows console commands.
- **Profiles.** Keep one setup for competitive, one for casual and one to try things in. Compare two, switch while the game is closed, and get every file back exactly as it was when you switch back.
- **Careful with your files.** Nothing in your game changes while it runs. What you change in the game itself comes back into the profile, and Undo takes back your last changes.

Only for TF2: mastercomfig presets and modules, HUDs from the community catalog, a crosshair per weapon, Casual setup for textures and particles on Valve's Casual servers, and your backpack, where you sort, move and craft items and review every change before it reaches Steam.

Only for Deadlock: health bar styles and colors, crosshair codes, repair after a game update, and setups from Deadlock Mod Manager and Grimoire.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-home-team.webp" alt="Home for Team Fortress 2: the nine RED classes standing side by side in Hoodoo, with the other maps to pick from in the row below">
      <br><b>Team</b> · your classes, with your mods on
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-dl-hero-infernus.webp" alt="Home for Deadlock: Infernus in the Hideout, with the portraits of every hero in two rows below">
      <br><b>Hero</b> · every Deadlock hero, with your mods on
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-crosshair-plus.webp" alt="Your view in 2Fort as Soldier with TF2's HUD. The Crosshair panel beside it lists TF2's own crosshairs and shapes, with Solid plus chosen">
      <br><b>Your view</b> · crosshair, weapon, HUD and graphics together
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-dl-hud-flat.webp" alt="Your view in Deadlock's Midtown with an enemy in front. The HUD panel beside it shows health bar styles, with Flat clean chosen">
      <br><b>Deadlock HUD</b> · health bars in your style
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screen-compare.webp" alt="Compare dialog from Main to Competitive, listing what switching would change">
      <br><b>Profiles</b> · see what switching would change
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screen-binds-recorded.webp" alt="Binds: every action with its key, grouped into movement, combat, voice, menus and Engineer">
      <br><b>Binds</b> · click an action and press a key
    </td>
  </tr>
</table>

What each version adds is in the [changelog](CHANGELOG.md).

## Install

Download from the [latest release](https://github.com/rndaom/execs/releases/latest).

- **Windows 10 or 11 (64-bit):** run the `-setup.exe`. No admin rights needed. The installer isn't signed yet, so Windows may say *Windows protected your PC*:

<p align="center">
  <img src="docs/media/readme-install.png" width="100%" alt="Step 1: Windows protected your PC. Click More info. Step 2: click Run anyway and the installer starts. Only for the installer from github.com/rndaom/execs/releases.">
</p>

- **Linux (x86_64):** the AppImage updates itself; the `.deb` works too. Needs Ubuntu 22.04, Debian 12, Fedora 36 or newer.

On first launch execs finds the game through Steam and saves your current setup as your first profile. You need the game installed; its own files are where the pictures come from. Updates are offered in the app and install when you click. Checking the download, where files live, uninstalling and troubleshooting: [Installing and removing](docs/guide/install.md).

## Help

- **How things work:** the [guide](docs/guide/README.md), also in the app under **All settings → Guide**.
- **Found a bug?** Use **All settings → App settings → Report a bug**, or [open an issue](https://github.com/rndaom/execs/issues/new/choose). **Copy diagnostics** adds a short report; check it for personal details first.
- **Questions:** [Discussions](https://github.com/rndaom/execs/discussions). A bug that could write the wrong file goes to [SECURITY.md](SECURITY.md), not a public issue.

## Credits

execs builds on work by the TF2 community: [mastercomfig](https://github.com/mastercomfig/mastercomfig) and [hud-db](https://github.com/mastercomfig/hud-db) by [mastercoms](https://github.com/mastercoms), [TF2HUD.Editor](https://github.com/CriticalFlaw/TF2HUD.Editor) by [CriticalFlaw](https://github.com/CriticalFlaw), [casual-pre-loader](https://github.com/cueki/casual-pre-loader) by [cueki](https://github.com/cueki), [CompVMInstaller](https://github.com/Yttrium-tYcLief/CompVMInstaller) by [Yttrium](https://github.com/Yttrium-tYcLief) for earlier viewmodel packs, and [comfig.app's hit and kill sounds](https://comfig.app/hits/), community uploads that belong to their makers. The Inventory is inspired by [Jengerer's Item Manager](https://www.jengerer.com/item_manager/). Mods and sounds are credited in the app where you use them; licenses are in [THIRD_PARTY.md](THIRD_PARTY.md).

<sub>Screenshots and the tour use execs' sample profiles. The characters, maps and items in them are from Team Fortress 2 and Deadlock and belong to Valve.</sub>

<sub>Fan project, not affiliated with Valve Corporation. Team Fortress, Deadlock and Steam are trademarks of Valve Corporation.</sub>

<p align="center">
  <sub><a href="CONTRIBUTING.md">Contributing</a> · <a href="docs/RELEASE.md">Releases</a> · <a href="SECURITY.md">Security</a> · <a href="LICENSE">MIT license</a></sub>
</p>
