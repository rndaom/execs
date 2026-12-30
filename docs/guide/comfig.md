# Graphics

Graphics sets how TF2 looks and performs through [mastercomfig](https://comfig.app). Click the scenery in your view, or **Graphics** in Home's bottom row. execs downloads mastercomfig's own release packages; it is not affiliated with mastercomfig.

## Quality

| Choice | What it's for |
|---|---|
| TF2's own | No mastercomfig. TF2's own video settings. |
| Ultra | Highest fidelity. Most demanding. |
| High | High quality for modern systems. |
| Medium | Balanced quality and performance. |
| Low | Fewer effects, higher performance. |
| Custom | No preset. Shown only in a profile that already uses it. |

Point at one to see it in your view, click to use it. **Compare presets in game** shows pictures from TF2 side by side. Profiles that still use a retired preset (Medium High, Medium Low, Destitute) keep it until you pick another one.

## Adding and removing mastercomfig

Picking a preset in a profile without mastercomfig adds it to that profile. Your cfgs keep working: the ones TF2 starts on its own move to `tf/cfg/overrides`, where mastercomfig runs them, and everything that calls them follows, including binds and launch options.

**TF2's own** takes mastercomfig out again and moves your cfgs back. That restores the settings the profile had before. A setting you changed yourself since stays, unless its value is the same as mastercomfig's. A profile that was made with mastercomfig has no earlier settings, so only its graphics settings go back to TF2's own.

Both can be undone with **Undo**, and both save a [restore point](profiles.md#restore-points) first. If execs can't move something without changing what it does, such as a pack with its own `autoexec.cfg` or a bind that uses a mastercomfig command, it says which one and changes nothing.

A profile whose mastercomfig files were changed outside execs is left as it is.

## Settings

Under the presets are the settings most players change: textures, anti-aliasing, shadows, motion blur, water, ragdolls, the FPS cap and VSync. The arrow beside one goes back to the preset's level. Point at a visual one to see a before/after picture.

The preset decides everything else. If your profile sets another mastercomfig module differently, it shows under **Also changed** so you can change it or take it back. To set more modules, use the [comfig.app](https://comfig.app/app/) customizer (see [Add-ons](#add-ons)) or edit `modules.cfg` in [Files](files.md).

## Add-ons

The names say what they do. The less obvious ones:

- **Low memory**: for PCs with little memory.
- **Null-canceling movement**: holding both directions moves the way you pressed last.
- **Flat mouse**: raw input, no acceleration.

mastercomfig's transparent weapons are an add-on too, but their switch, **Transparent**, is in [Weapon](viewmodels.md#all-weapons). While it is on, a line here says so.

The [comfig.app](https://comfig.app/app/) customizer saves extra settings as a `comfig-custom` folder. **Open comfig.app** opens it, and **Import…** copies that folder into this profile.

## Updates

When a newer mastercomfig is out, a line under the settings offers it. The update downloads it for this profile only; other profiles keep the version they have until you update them too.
