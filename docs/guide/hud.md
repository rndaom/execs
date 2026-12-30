# HUD

Each profile has one HUD. **HUD** in Home's bottom row opens the list beside your view: **TF2's own**, the HUD you have, the copies execs kept, the last ones you looked at, and then every HUD in the catalog.

## Trying and using a HUD

Click a HUD to see it in your view, with your crosshair, weapon and mods as they are. Nothing in TF2 or your profile changes yet, so you can go through as many as you like, also with the Up and Down keys and while TF2 runs. **Use this HUD** puts it in your profile in place of the one you have. Click the HUD again, or close the panel, to go back to yours. While a HUD is being saved, its row says so and you can go on looking at others.

The first look downloads the HUD from its author; **Cancel** on its card stops that. execs keeps up to 500 MB of HUDs you tried, so looking again and installing are quick. These count as downloads in [App settings](app-settings.md#app-data).

Some authors only offer a page with several files. Those show the author's pictures and **Author's page**: download the one you want there and import it.

**Pictures** shows the author's own screenshots of a HUD. Escape closes them first, then the panel.

While TF2 runs you can only look: using, importing, updating and deleting HUDs and saving a copy's files wait until you close it.

## The catalog

It comes from [hud-db](https://github.com/mastercomfig/hud-db), with activity and popularity from [TF2 HUDs](https://tf2huds.dev/huds). Sorting by **Downloads**, **Views** or **Updated** leaves out HUDs that have no figure for it; **A to Z** shows them all. **Updated** is when a HUD's listing on TF2 HUDs last changed, not when the HUD was released.

A HUD that is on GameBanana but not in this list can be installed from Mods: find it under Browse and choose **Install**. It then appears here like an imported HUD.

## Importing

**Import…** takes a ZIP, 7z or RAR, or a folder you already extracted. execs checks that it is a TF2 HUD (its `info.vdf` declares UI version 3) before installing it. An archive with several HUDs inside asks you to import the one you want as a folder. If what you picked isn't a HUD at all, execs says so and offers **Open Mods**, where ordinary mods are imported.

An imported HUD that is also in the catalog offers **Get updates**. It ties your HUD to the catalog's, so execs can check it for updates; a folder named after a download (`rayshud-master`) is renamed to the catalog's name. **Update** appears when the author has a newer version.

## Going back

**Undo** brings the last HUD back with its options, from the copy execs kept or by downloading it again, also after an update, an import or a HUD you installed from Mods. If that fails, for example without an internet connection, you can press it again later. When more than one HUD was in TF2's folder, or what was there can't be installed again, execs says that Undo can't bring it back; the copies it kept are in the list. Changes to a HUD's options can be undone one by one.

When you leave a HUD, execs keeps a copy if you changed it or its options, or if it can't download the same version again. If you edited files in TF2's folder and execs can't download the original again, both are kept: your edited HUD and the original. In the list, **Your edited…** is the one with your edits in TF2's folder and **Copy of…** the one your profile had saved, each with its size and date. Click one to see it, then **Use this HUD** to put it back, **Save its files…** to copy it to a folder you choose, or the bin to delete it for good. Deleting asks first. App settings → Storage lists them too, under **Kept HUDs**.

To go back to TF2's own HUD, click **TF2's own** and then **Use this HUD**. That removes the profile's HUD and its option cfgs, and leaves everything else as it is.

## More than one HUD

TF2 uses one HUD at a time. If a profile has several, for example because you put another one into `tf/custom`, [To check](profiles.md#to-check) shows them and you pick the one to use. The others are kept, but TF2 doesn't load them. HUD options start afresh when you pick another HUD than the one they were made for.

## HUD options

HUDs with a [TF2HUD.Editor](https://github.com/CriticalFlaw/TF2HUD.Editor) schema have an **Options** tab, grouped the way the HUD's author grouped them. Every change saves on its own and shows in your view. Only what you change is written; everything else stays the way the HUD's author made it, and **Undo** brings back the files as they were. Some HUDs draw their own crosshair; that crosshair appears on top of TF2's, so it can show two at once. Click its line to see its shapes, drawn in the HUD's own font; if execs can't read that font, you see the letter that stands for each shape instead.

Options come from the editor's own list of HUDs, as of the execs release you have. A HUD installed from the catalog is matched by its repository; an imported one by its folder name (`rayshud-master` counts as rayshud). Some HUDs share one common set of options instead of having their own.

Each option is tried against the HUD's files before it is offered. One that does not fit, because the file or section it edits is not in the version you have, is left alone. These sit under one line below the other options; open it to see each one's reason. This happens when the HUD has changed since its options were written. Options that would write outside execs's own folders are unavailable too. A HUD where no option fits shows no options.

## Casual

HUDs work on Valve Casual servers. Custom materials that a HUD replaces may not.
