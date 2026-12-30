# Profiles

A profile is your whole TF2 customization: your cfg files, `config.cfg`, everything in `tf/custom` (HUD, mods, sounds, crosshair pack), and your launch options. execs keeps each profile in its own data folder and puts one of them into TF2 at a time.

## First run

execs finds TF2 through your Steam libraries. You can also choose the folder yourself; execs only accepts a folder whose `tf/steam.inf` says it is Team Fortress 2.

- **If TF2 already has customization**, execs saves it as your first profile. Your files are copied, not moved, and nothing in TF2 changes.
- **If TF2 is unused**, execs builds a first profile from a mastercomfig preset.

If TF2 has not been played on this PC for a while, its `config.cfg` may exist only in Steam Cloud's copy. execs saves that copy into the profile and reads it until TF2 writes its own file.

## Switching

Switching replaces the whole live setup with the chosen profile, exactly. Files from the old profile are removed only if they are unchanged, then the new profile's files are written. If a switch is ever cut off, execs lists it under [To check](#to-check) and lets you finish it.

**Compare with active…** shows what a switch would change before you make it: HUD, sounds, packs, cfg files, settings and launch options. It never shows saved passwords.

## Changes made in TF2

When TF2 closes, execs takes changes you made in the game (binds, options, `config.cfg`) into the active profile automatically. If a pack appears in or disappears from `tf/custom`, it asks what to do with each one under [To check](#to-check).

For a new pack:

- **Add it to** your profile saves it there.
- **Leave it in TF2** keeps it there without saving it. You can't switch profiles until you add it or remove it from TF2.

For a missing pack:

- **Put it back** copies the saved one into TF2.
- **Leave it out for now** keeps the saved copy but leaves it out of TF2 until you switch away and back.
- **Delete** your profile's **copy** deletes it from the profile for good.

If several saved cfg files go missing from `tf/cfg` together, for example after reinstalling TF2, execs asks once for all of them. A single cfg you delete is removed from the profile without asking.

## To check

When something needs your attention, **To check** appears beside the launch button with the number of things. Click it to see them all in one list: new and missing packs, a profile with more than one HUD, folders TF2 can't load, damaged packs, a switch that was cut off, and launch options that differ from Steam's. Deadlock has the same list for its own problems.

Each one says what is wrong and has a button for every way to settle it. **Details** shows the files. One click settles it: it leaves the list, and a line at the bottom says what was done, with **Undo** when it can be taken back. Something that would be gone for good asks for a second click. With three or more of the same kind, one button settles all of them.

Nothing happens to what you leave in the list. While the game runs you can read it, but most answers have to wait until you close it.

## New profiles

**New profile** can start from your **Active profile** (its binds, audio and other in-game settings) or from **TF2's own**. Pick a graphics preset and add-ons, then **Create** to add it without switching, or **Create and switch**.

To try mastercomfig on a setup that doesn't use it, you don't need a new profile: pick a preset in [Graphics](comfig.md#adding-and-removing-mastercomfig), and **Undo** or **TF2's own** takes it out again. Leaving restores your earlier settings; a setting you changed yourself since stays, unless its value is the same as mastercomfig's.

## Rename, duplicate, delete

- **Rename** changes only the name.
- **Duplicate** makes an inactive copy of a saved profile.
- **Delete** removes the profile from execs. It offers to export first, and never removes files from TF2. Deleting the active profile asks whether to switch to another one first or leave TF2 as it is.

## Export and import

**Export** writes the profile to a ZIP you can keep or share. Before you share it, the review lists anything that may contain saved passwords, such as `rcon_password` in a cfg.

**Import** accepts a profile ZIP from execs, or a creator ZIP with `cfg/` and `custom/` folders. The review counts the files, notes anything left out, and flags cfg commands before you trust the creator. An import never switches to the new profile.

## Restore points

A restore point is a saved copy of a profile on this PC. **Restore** adds it as a new profile; TF2 doesn't change until you switch to it. execs keeps 3, 5 or 10 of your points per profile (5 by default) and removes the oldest when you save a new one.

execs also saves one itself before it adds mastercomfig to a profile or takes it out. It keeps the last of each, and they don't count toward your number.
