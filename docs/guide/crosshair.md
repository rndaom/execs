# Crosshair

Click the crosshair in your view, or **Crosshair** in Home's bottom row. Every choice shows in your view, saves on its own and can be undone.

## Pick

**TF2's own** crosshairs, ready-made **Shapes**, and **Yours**: the ones you drew or imported. Point at one to try it, click to use it. A crosshair in a dark color is shown on a light tile. **Size** and color are at the bottom of every tab; color is one TF2 setting for all crosshairs.

**Import…** takes a PNG or a VTF. PNGs larger than 64 × 64 are fitted into 64 × 64, keeping their shape. VTFs can be up to 512 × 512.

The ones you drew can be edited on their picture, and all of yours can be deleted there. An imported VTF exists only in your profile, so execs asks before deleting it, and that can't be undone.

## Draw

Starts from the crosshair you have. The first change makes a new one of your own, so the original stays. Combine lines, gaps, rotation, a dot, an outline and a shadow. Point at a number and use its arrows, holding one to go faster, or type it. The outline is always black, so it reads on bright maps. **Copy code** shares a design; **Paste code** adds one as a new crosshair.

## Per weapon

Pick a class and a weapon, and that weapon is in your hands while you choose its crosshair. **Every primary** and the like set one for a whole slot in all classes. **Same for all** goes back to your main crosshair.

## What execs writes

One of TF2's own crosshairs for everything is just the `cl_crosshair_file` setting. Anything else is a small pack in `tf/custom/execs-crosshairs`, made from your own copy of TF2's weapon scripts; no Valve art is copied. Going back to TF2's own turns the pack off and keeps your crosshairs saved. **Delete custom crosshairs…** deletes them all, and can't be undone.

Custom crosshairs usually work on Valve Casual servers.

## Size on your screen

TF2 draws crosshairs in screen pixels and doesn't scale them with resolution. At size 32, a 64 px sprite covers 64 px whether you play at 1280 × 720 or 2560 × 1440, so it looks smaller at higher resolutions.

Your view shows it at the size it has in your game: execs reads the resolution from `-w`/`-h` in your launch options, then TF2's saved video setting, then your screen.

## Messages you may see

- **This crosshair is not saved yet**: **Try again** saves it, **Go back** returns to the one TF2 has.
- **Your custom crosshairs were changed outside execs**: they may not match what TF2 draws. **Repair** writes them again.
- **TF2 updated its weapon files**, or **Your crosshairs may not match this version of TF2**: **Repair** builds them again from the new files.
- **… replaces this crosshair's picture in TF2**: TF2 may show that pack's art instead. **Show in Mods** opens Custom packs on that pack.
- **… draws its own crosshair over this one**: that's your HUD's. **HUD options** is where you can turn it off.

## Not part of TF2's crosshair

Hit markers and team colours aren't TF2 crosshair features. Hit sounds are in **Sounds**, damage numbers in **Gameplay**, and some HUDs add hit markers in their own options.

## Credits

Previously installed Venom Crosshairs are by HbiVnm and their respective creators. TF2's own crosshairs are read from your own copy of TF2; Team Fortress 2 and its sprites are © Valve Corporation.
