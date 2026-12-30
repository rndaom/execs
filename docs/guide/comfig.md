# Graphics

Graphics sets how TF2 looks and performs through [mastercomfig](https://comfig.app). Click the scenery in your view, or **Graphics** in Home's bottom row. execs downloads mastercomfig's own release packages; it is not affiliated with mastercomfig.

## Presets

The switch beside the title is mastercomfig. Off is TF2's own video settings.

| Preset | What it's for |
|---|---|
| Ultra | Highest fidelity. Most demanding. |
| High | High quality for modern systems. |
| Medium | Balanced quality and performance. |
| Low | Fewer effects, higher performance. |
| Custom | No preset. Shown only in a profile that already uses it. |

The pictures are from TF2. Point at one to see it in your view, click to use it. Profiles that still use a retired preset (Medium High, Medium Low, Destitute) keep it until you pick another one.

## Adding and removing mastercomfig

Picking a preset, or turning the switch on, in a profile without mastercomfig adds it to that profile. Your cfgs keep working: the ones TF2 starts on its own move to `tf/cfg/overrides`, where mastercomfig runs them, and everything that calls them follows, including binds and launch options.

Turning the switch off takes mastercomfig out again and moves your cfgs back. That restores the settings the profile had before. A setting you changed yourself since stays, unless its value is the same as mastercomfig's. A profile that was made with mastercomfig has no earlier settings, so only its graphics settings go back to TF2's own.

Both can be undone with **Undo**, and both save a [restore point](profiles.md#restore-points) first. If execs can't move something without changing what it does, such as a pack with its own `autoexec.cfg` or a bind that uses a mastercomfig command, it says which one and changes nothing.

A profile whose mastercomfig files were changed outside execs is left as it is.

## Settings

Under the presets are the settings most players change: textures, anti-aliasing, shadows, motion blur, water, ragdolls, the FPS cap and VSync. Point at one and use its arrows, or click it to see all its levels. The round arrow on its left goes back to the preset's level. Pointing at a visual one shows a before/after picture.

The preset decides everything else. If your profile sets another mastercomfig module differently, it shows in the list too, so you can change it or take it back. To set more modules, use the [comfig.app](https://comfig.app/app/) customizer (see [Add-ons](#add-ons)) or edit `modules.cfg` in [Files](files.md).

## Add-ons

**Add-ons**, the last line, opens them. Click one to turn it on or off. The less obvious ones:

- **Low memory**: for PCs with little memory.
- **Null-canceling movement**: holding both directions moves the way you pressed last.
- **Flat mouse**: raw input, no acceleration.

mastercomfig's transparent weapons are an add-on too, but their switch, **Transparent**, is in [Weapon](viewmodels.md#all-weapons). While it is on, a line here leads there.

The [comfig.app](https://comfig.app/app/) customizer saves extra settings as a `comfig-custom` folder. In the ⋯ menu, **Open comfig.app** opens it, and **Import comfig-custom…** copies that folder into this profile. If the profile has one already, the new one replaces it.

## Updates

When a newer mastercomfig is out, a line under the settings offers it. The update downloads it for this profile only; other profiles keep the version they have until you update them too.
