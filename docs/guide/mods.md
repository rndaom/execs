# Mods

Mods has three parts: **Browse** (GameBanana), **Custom packs** (the packs in this profile) and **Casual setup**.

## Browse

Listings and files come from [GameBanana](https://gamebanana.com/games/297); every mod belongs to its author.

- **Mods** and **Sounds** are GameBanana's two TF2 sections; each has its own categories. Sound cards with an audio sample play inline inside execs, with a shared preview volume slider above the results.
- **Downloads**, **Likes** and **Views** use GameBanana's all-time counts. **New** and **Updated** use the dates GameBanana shows. execs remembers your choice, also for the lists on [Home](home.md#team). With no category picked, totals are estimates, because execs hides categories it can't install (decal tools, prefabs, server weapons).
- **Maps** install into the pack's `maps` folder, with their bot navigation and MvM missions. Play one with `map` and the map's name in the console, offline or on a server you host.
- **HUDs** install as your profile's HUD, not as a custom pack. **Install** first shows the author's pictures and tells you which HUD it replaces; afterwards the card shows Installed and **Open HUD** takes you to [HUD](hud.md). Other GUI mods (menus, icons, fonts, loading screens) install like any mod. If a file you import or download from another category turns out to be a HUD, the file review offers **Install as HUD** for it; a HUD packed in a VPK has to be extracted and imported in HUD. An outdated HUD (one made for an older TF2 interface version) is greyed out in the file review; get an updated copy from its author.
- **Hit and kill sounds** open in Sounds instead of installing.

Click a mod to see its author's pictures without leaving execs. **Install** starts at once when there is one file execs can use. Otherwise the files are listed under the pictures with their sizes and dates, and you click the one you want. Split uploads (part 1, part 2…) are listed there too, but execs can't join them; follow the author's instructions and use **Import mod…** with the extracted files.

For large mods, execs downloads several parts of the file at once when the server supports it. If a part stalls, execs tries once to pick up where it left off. **Cancel** stops the whole download. If TF2 is open when a download finishes, execs keeps the file until you close execs. Close TF2 and install the mod again without another download.

## Installing and importing

**Import mod…** takes a VPK, a ZIP, 7z or RAR, or a folder you already extracted. Inside an archive, execs lists each VPK and content folder it can install, with its size and the author's readme. It also looks inside archives packed in that archive. A mod can be up to 1 GB, packed and unpacked. Each part you pick installs as its own pack; when the author offers alternatives (colours of the same thing, say), pick only one.

A part that would also replace TF2's hit or kill sound says so and isn't picked for you, since it would override your choice in Sounds. A split or unreadable VPK is greyed out with the reason; the rest of the archive still installs.

## Custom packs

Every pack you added is here, newest first, with its picture if it has one. With twelve or more you can search them and sort by **New**, **A to Z** or **Size**. Point at a pack for **Add to another profile…**, **GameBanana** and **Remove…**, or click it to see everything execs knows about it.

- Turn a pack's switch off to keep it in the profile without TF2 loading it.
- **Add to another profile…** copies the saved pack without downloading it again.
- **External** marks a pack that execs didn't install, such as one that was already in `tf/custom` when you first saved your setup. It can be turned off or removed like the others, but removing it may delete your only copy. HUDs, split VPKs and packs you kept out of the profile aren't listed here.
- **Damaged: part of the file is missing** marks a VPK such as a download that was cut off. [To check](profiles.md#to-check) offers to download it again if it came from GameBanana, or to remove it.
- **Check for updates** compares GameBanana packs with their listing.
- A pack used by Casual setup can't be turned off or removed until you change that selection.
- **Undo** at the top takes back turning a pack on or off, an install or an import, also of a HUD. Removing a pack can't be undone: download it again, or import your original file.

**File check** appears beside the list when packs share a file, mix a model's parts or replace TF2's sound scripts. When packs share a file, TF2 uses the pack whose name comes first alphabetically; maps and servers can still change what you see. Model parts from different packs may not fit together (broken ragdolls, for example), and an old copy of the sound scripts can leave newer weapons silent after a TF2 update.

## Casual setup

Valve's Casual servers use sv_pure, which normally blocks custom materials and particles. **Show mods in Casual**, the switch at the top, gets yours through. It does two things:

- TF2 opens the offline itemtest map once at startup to load your content, then returns to the menu. This belongs to the profile.
- One line in `gameinfo.txt` changes, so your mods' textures stay on during a match. The original is backed up first. This file is the same for all your profiles.

If only one of the two worked, the page says so and has a button that finishes it. If a TF2 update took the second one out, [To check](profiles.md#to-check) lists it and puts it back. If Steam doesn't have the launch option yet, close Steam and click **Try again**.

Below the switch is a picture of each thing you can turn on. Click one to turn it on or off:

- **Flat textures**: plain walls and floors, so players stand out.
- **Developer textures**: walls and floors become a grey grid.
- **No fire on screen**: no flames over your screen while you burn.
- **Clear sentry shield**: see through the shield of a wrangled sentry.
- **From your mods**: the particle files of your installed mods. Each shows the author's own picture from GameBanana. Mods without one are in a plain list below, with what they change.

Point at one of the first four to see normal TF2 beside it, and who made it.

Changes wait in a bar at the bottom of the page: **Apply changes** downloads the add-ons' verified author files, packs them into one pack of their own and patches TF2's particle files, and **Discard changes** goes back. Applying also makes TF2 load your content at startup; if the page then says that the part for textures is off, click **Turn it on**.

**Custom packs** says beside each pack when something keeps it from working on Casual servers.

Each particle file comes whole from one mod; overlapping files aren't merged. When two sources supply the same file, execs shows which one wins and lets you choose. Particles from your own mods always win over older choices.

If something else changed one of TF2's particle files, **Repair** lets Steam check TF2's files and then applies your choices again.

**Restore TF2's own files…** in the ⋯ menu puts back the original particle files and `gameinfo.txt` and removes the add-ons. Your mods stay in the profile. **Credits** in the same menu names the authors.

Choices saved from the old cueki library still show and can be removed. They reapply only while their original download is still on this PC; the library itself is retired.

### Credits

Flat textures is [Flat Textures](https://gamebanana.com/mods/295065) by flewvar, with textures credited to JarateKing. Developer textures is [Developer Textures Overhaul v2](https://gamebanana.com/mods/336110), reworked by FPS_Engineer from a pack reuploaded and continued by ayrtonSilna (the original creator is unidentified). No fire on screen and Clear sentry shield are No Burning Overlay and No Sentry Shield Overlay from [Square Series](https://gamebanana.com/mods/435309), submitted by ghytd. Casual setup is built on the ideas of [casual-pre-loader](https://github.com/cueki/casual-pre-loader).
