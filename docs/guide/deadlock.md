# Deadlock

Use the game switcher in the header to move between Team Fortress 2 and Deadlock. Deadlock has its own profiles, mods and settings, kept apart from your TF2 ones.

execs changes Deadlock's files only while the game is closed. While it runs you can still look around and browse GameBanana. Changes on Binds, Sounds and Launch options save as soon as you close it, and you can write in Files and save it then. Everything else is switched off until you close the game.

## Home

execs opens Deadlock on Home: a hero and your own view, drawn from your Deadlock files with the mods your profile has turned on. It works like [Home for TF2](home.md): the row at the bottom, **All settings** with its search, Escape and **Undo** are the same. Here the row has **Hero**, **Your view**, **HUD**, **Crosshair**, **Camera** and **Graphics**.

Undoing an install removes only what that install brought. Removing a mod can't be undone, so execs asks first. Importing a setup, launch options, changes to `gameinfo.gi` and cleaning up `video.txt` aren't in **Undo** either.

After a mod changes, Home reuses the scenery when its files are unchanged. If you install a mod on another page, the 3D preview updates when you return to Home.

If one hero can't be drawn, their portrait and name stand in their place.

## Hero

Pick a hero in the strip of portraits, with the mouse or the arrow keys. A small dot marks heroes you have mods for. Drag the hero to turn them. Click the hero, or the portrait again, to open their list:

- **Looks** and **Sounds** hold the mods you have for this hero. **Point at a look to try it**; nothing is saved, and moving away puts the old one back.
- **One click turns a mod on or off.** A mod that takes the place of another turns that one off, unless the other also changes something else. **Covered by** names the mod Deadlock uses instead; click the covered one to use it. **Deadlock's own** turns them all off.
- **GameBanana** shows the skins for this hero, and the sounds with the hero's name in them. Click one to see its author's pictures, then **Install**. If there are several files, you can choose more than one. **Cancel** stops the download. A sound has a play button if its author added a preview.
- The bin beside a mod removes it from the profile, after asking.

### Downloads

The list under the header shows the current speed and how much has downloaded. It follows you between heroes and pages. **Install** on another mod adds it to the queue. If an archive contains several mods, pick the ones you want and click **Install**, or click **Cancel** to skip that archive. The next download waits for your answer.

Use **Cancel** beside a name to stop a download or remove it from the queue. Closing execs lets you stop all downloads and close. If execs is already writing a mod to your profile, **Close after install** lets it finish the write and skips the queue. You still get a chance to save any edits in Files.

## Your view

What you see in a match: your hero from behind in Midtown with an enemy in front, and your crosshair, health bars, field of view and aspect ratio together.

Click the enemy or their health bar for **HUD**, the crosshair for **Crosshair**, your hero for **Camera** and the scenery for **Graphics**. Clicking the same thing again closes the panel.

The picture is close to Deadlock, not a copy of it. The camera stands about where the game puts it, and most Graphics settings can't be seen in it. The first time, your hero can still stand in the Hideout until Midtown is ready.

### HUD

This changes the bars above heroes and troopers. Pick one, then choose the name above it, health numbers and the enemy and ally colors. Point at a line and use its arrows, or click it to see the choices. Shape, size, ticks and the other colors come with the bar you picked. The play button beside the title shows a hit, a big hit, a shield, a heal, low health, an ally's bar and a trooper's, one after another.

- Your changes save by themselves as a mod called **execs HP Bars** in the profile. **Deadlock's own** removes it. If you only change names or numbers, execs uses Deadlock's own settings where it can and makes no mod.
- While that mod is on, it decides four settings: the name above the bars, health numbers, the health numbers of allies, and the ticks. The values you had before come back when it goes off.
- If another HUD mod covers the bars, **Move above** puts yours back on top. After a Deadlock update, **Repair** makes them again.

**Colorblind safe** has colors that are easier to tell apart. **jcStani style** is inspired by [jcStani's HP bar builder](https://deadlockconfig.com/docs/hpbars/): small flat bars and no ticks.

**HUD mods**, the last line, lists the ones you have; click one to turn it on or off. Below are GameBanana's, by kind. If one is partly covered by another, change that under **Order in Mods**.

### Crosshair

Pick one, then change the lines, the dot and the color. Hold an arrow to go faster, or type a number. Outlines, opacity, spread and the hitmarker come with the preset.

**Copy code** and **Paste code** in the ⋯ menu share a crosshair, with everything it sets. You can also paste the crosshair lines from someone's `citadel_hero_settings.lst`.

If the panel says that Deadlock has no settings on this Steam account yet, start the game once, then switch to the profile again.

### Camera

- **Field of view**: 75° to 90°, the range Deadlock allows; its own is 90°.
- **Aspect ratio**: shows more at the sides, and everything looks narrower. Its arrows go through the usual ones; you can type any from 16:9 (1.78) to 2.6.
- **Toggle zoom**: press once to zoom instead of holding.
- **Reduce camera shake** and **Reduce flashing effects**.

### Graphics

Start with one of three presets. **Deadlock's own** is what you set in the game. **Competitive** gives a clear picture and more frames, and changes only your settings files. **Competitive+** also edits `gameinfo.gi`, using only settings that matchmaking allows, and capes stop moving.

Below are the frame rate settings. The arrows of **Frame rate cap** go through the usual caps; you can type any from 60 to 1000.

**Details** has every other setting. A setting you changed gets a round arrow on its left that takes it back to the preset, and the one beside the title takes all of them back. Point at **Shadows**, **Render scale**, **Texture detail**, **Anti-aliasing**, **Ambient occlusion**, **Bloom** or **Cloth simulation** to see the game with it one way and the other.

**Add-ons**:

- Four mods are made from your own Deadlock files and listed with your other mods. After a Deadlock update the panel offers **Repair**.
  - **Low detail map** shrinks the textures of walls and buildings, which saves video memory.
  - **Brighter lighting** removes the vignette and lamp glow and brightens shadows.
  - **Sound update cap** updates sound 60 times a second instead of every frame.
  - **Particle pruning** removes glow, smoke, sparks and haze but keeps the shapes and warnings of abilities. **Fewer tracers** also thins out bullet tracers.
- **Someone's settings** reads the settings from someone else's `gameinfo.gi`, `video.txt`, `.cfg` or `.zip`. You see what it changes before you import it, can leave out mods, and see what Deadlock doesn't allow.
- **Clean up** appears when `video.txt` has lines that Deadlock ignores, and removes them.

## Profiles

The **Profile** menu in the header holds your Deadlock setups:

- **Save current as…** saves what you have now, mods and settings included.
- **New profile** starts an empty one.
- **Import setup…** brings in a setup from another mod manager or one that someone shared (see [Importing a setup](#importing-a-setup)).
- **Rename…** and **Delete…** are in the menu beside each profile.

A change you just made is saved before execs switches profile or game, imports over the active profile, launches Deadlock, changes the install or closes. It asks only when something can't be saved, or when Files has unsaved text. A change is saved only in the profile you made it in: if another one became active in the meantime, execs says that it wasn't saved.

### How changes work

A setting you haven't touched shows the value Deadlock has now, and execs leaves it alone. Once you change one, it belongs to the profile and gets an arrow that takes it back.

execs edits your existing settings files instead of replacing them and backs up the originals first. Changes you make later in Deadlock's own menus stay, and execs shows them when you come back to its window. Going back undoes only what execs changed. Each Steam account on the computer keeps its own originals.

You can change settings while Steam is open; it uploads them when you next start or close Deadlock. If you also changed settings on another computer, Steam may show **Cloud Conflict** when you press Play. **Local Save** keeps the settings on this computer, with what you just changed in execs. **Cloud Save** replaces them with the ones from the other computer, and Steam keeps no copy of yours.

execs never deletes a mod it did not install. When a change would replace mods it finds in `game/citadel/addons/`, it saves them first and tells you where they went:

- **No active profile:** your whole current setup is saved as a profile named **Previous setup**. Switch to it to get everything back.
- **Active profile:** mods you added by hand join that profile, turned on, after your other mods. When you switch, they stay with the profile you are leaving.
- **A mod file you replaced by hand:** your new file takes its place, and the old version stays in the list, turned off.

Cfgs you edited in another program are saved too, as soon as you come back to execs (see [Files](#files)). If you delete the active profile, its mods and cfgs stay in the game until your next change, which saves them as **Previous setup** first.

If a file cannot be saved, execs names it and changes nothing. Saved mods take disk space until you remove them or delete the profile.

If a switch fails partway, execs puts your previous setup back. If Deadlock was opened during the switch, close it and switch again. If execs or your computer stops in the middle of a change, execs finishes it when you open it again.

## Binds

The keyboard and mouse show what each key does in a match. What a key does while you hold `Alt`, `Shift` or `Ctrl` is in its corner. Click a key to change it.

- **An action**: pick it from the list, or type a part of its name. It takes the place of what the key did. An action can have two keys; with both in use, execs asks which one gives way.
- **A console command**: type it in the same field and choose it, for example `disconnect`. A key runs one command.
- **A key that does several things**: they are listed at the top of its menu, also what it does in the shop or while you spectate. Choose the one to change, or **+** to add another.
- **Move to another key**: press the new key, also with `Alt`, `Shift` or `Ctrl` held, or click it. If the key is already used, execs asks whether to use it for both.
- **Add another key**: the same, and the first key keeps it too. It isn't offered for an action that has two.
- **Nothing**: the key stops doing it.
- **Back to Deadlock's own**: for an action you changed.

**Find an action** lights the keys of an action or a command as you type. If it has no key yet, press or click the one you want; `Esc` cancels.

**Quick cast**, below the keys, is **Default**, **Quick**, **Instant** or **Confirm** for each ability and for active items. Next to it is how alternate cast works. execs warns you when **Quick** clashes with **Press & hold**, since both act on releasing the key.

Point at a key to see whether its binds come from execs or from Deadlock. Commands you bound in Deadlock's console can only be changed there. `Esc`, `\` and the right `Shift`, `Ctrl` and `Alt` can't be changed here.

**Reset all**, in the ⋯ menu, gives every bind back to Deadlock. Binds are saved in `user_keys_0_slot0.vcfg` and in Steam Cloud's copy of your settings. If the page says so, launch Deadlock once first so Steam creates those files.

## Gameplay

Type a sensitivity, or point at it and use its arrows. Click a word for damage numbers, FPS and ping, and click a pill to turn something on or off. Point at a pill to see what it does.

These are the settings most players change. If your profile changed another one, such as the speedometer or the alternate cast times, it shows here too. The arrow at the top right takes one setting, or all of them, back to Deadlock's own. Field of view and zoom are in **Camera**, names and health numbers in **HUD**.

## Sounds

- **Game sounds**: click a body hit, headshot, kill, death, heavy melee, parry or soul orb sound, then a clip from comfig.app below to use it there. **+** takes a WAV, MP3 or OGG up to 8 MB, or drop one on a sound. The line in between plays your sound and sets its volume and pitch; drag the ends of the bars to trim it. **Default** is Deadlock's own sound.
- **Sound mods**: GameBanana's Deadlock sounds, for abilities, voice lines and music. Listen first, then install.

Your own sounds become one mod, **execs Custom Sounds**. **Use Deadlock's own for all** in the **⋯** menu takes it out again.

## Mods

**Installed** shows your mods by hero, then those for several heroes, sounds, the HUD, the map and the rest. Click a hero's name, or **Find mods**, to go to that hero on Home. With eight mods or more there is a search.

**Browse** installs mods and sounds from GameBanana, up to 4 GB each. When a mod has several files, such as colors or extras, you can pick more than one and get the others later. **Import mod…** installs a VPK, ZIP, 7z or RAR you already have.

For large mods, execs downloads several parts of the file at once when the server supports it. If a part stalls, execs tries once to pick up where it left off. The percentage covers the whole file.

After the download, execs checks your saved mods and the copies in Deadlock's folder. It can check several at once before installing them in profile order.

### Order and problems

When two mods have the same files, only one of them can win. [To check](profiles.md#to-check) lists each pair: click the one that should win, also when it wins already, and execs doesn't ask about that pair again. **Details** shows the files. On this page, **Choose which wins** opens the list, and **Choose again** brings back pairs you settled. A mod you install on this page, on Sounds or on Home wins over the ones you had. The order of all other mods makes no difference.

execs marks mods made for another Deadlock build. A mod that is older than Deadlock's last update can break the game's menus. To check lists it, so you can turn it off before you play.

### Importing a setup

**Other managers** never changes the other mod manager's files. You see everything before it is imported, choose what to take, and whether it goes into a new profile or this one.

- **On this computer** finds Deadlock Mod Manager and Grimoire and reads their profiles, mods, load order and crosshair.
- **Shared setups** opens a setup someone exported or shared, as a file or a folder, with its mods, settings, crosshair and binds.
- **Share code** takes a Grimoire `mp1:` code. execs finds each mod on GameBanana and says whether it's the same file, a newer one or gone.

Cfgs run commands in Deadlock, so they are left out unless you choose them.

### Game files

Deadlock loads mods only when its `gameinfo.gi` file says so. execs switches that on when the profile has mods enabled and off when it doesn't. You can edit the file yourself in [Files](#files); the profile then keeps yours, and this page says **Your own**. **Use Deadlock's own** goes back to the game's file. It asks first, because your changes in it are lost; mods keep working.

The Deadlock folder execs uses, with **Change…**, and the build of the game are here too.

#### Mods stopped working after an update

A Deadlock update, or Steam's file check, puts the game's own `gameinfo.gi` back, and that one doesn't load mods. Your mods are still in the profile. To turn them back on, do one of these:

- Press **Launch Deadlock** in execs. It repairs the file first, then starts the game. If the repair fails, the game isn't started and execs tells you why.
- Open [To check](profiles.md#to-check) at the top and click **Turn them on again**.

Starting the game from Steam repairs nothing. Any change you save in execs turns the mods on too. If Steam is still updating Deadlock, wait until it's done.

Both also put back your settings and your own changes in the file. **Details** lists those changes first. A line that doesn't fit the new file is left out and stays in the list, so you can add it by hand in Files. If mods load but one of them breaks the game's menus, see [Order and problems](#order-and-problems).

#### Matchmaking and Deadlock's own file

If a section that matchmaking checks differs from Deadlock's own, To check says so, because you may not find matches with it.

If execs has no clean copy of Deadlock's own file, it asks you to verify Deadlock's files in Steam first.

## Files

Write and edit your own cfgs in `game/citadel/cfg`, such as `autoexec.cfg`, with the same problem checks as TF2's. **Game settings** and **Deadlock's own** list the game's settings files and Valve's cfgs, which are read-only. Files is the one page with a **Save** button.

`gameinfo.gi` is under **Your files** too. To add convars from a guide, paste them into its `ConVars` block, between `{` and `}`, and press **Save**. The lines for mods and those execs writes for you are in there as well; if you change one that is also a setting, the setting follows. **Problems** finds a missing bracket or quote, a name without a value and a missing `SearchPaths` block, and the file can be saved once they are fixed.

You can also edit a cfg or `gameinfo.gi` in another program. When you come back to execs, it saves the change into the active profile and tells you in one line; if you undo the edit by hand, it's undone in the profile too. While Deadlock runs or Steam updates it, execs waits and saves the change when you next come back.

If the edited `gameinfo.gi` has a mistake in it, execs leaves it as it is. Until you fix it in Files or choose **Use Deadlock's own**, other changes aren't saved and you can't switch profiles; the message you get then names the line.

## Launch options

Each profile has its own launch options. Click one to turn it on or off, or type them yourself. `-autoconfig`, `-default` and `+quit` are removed when you save, because they reset your settings or close the game.

If Steam has different options, To check lists it. On this page, **Use this profile's options** sends the profile's to Steam (close Steam first) and **Use Steam's options** takes Steam's.

If you press **Launch Deadlock** right after a change, execs saves it first and then starts the game. **Review changes** appears instead when something couldn't be saved or Files has unsaved text.

After you press **Launch Deadlock**, changes wait until the game opens. If you cancel the launch in Steam, press **Release launch wait** to unlock them; otherwise they unlock after ten minutes.
