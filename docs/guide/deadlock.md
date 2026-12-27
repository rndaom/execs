# Deadlock

Use the game switcher in the header to move between Team Fortress 2 and Deadlock. Deadlock has its own profiles, mods and settings, kept apart from your TF2 ones.

execs changes Deadlock's files only while the game is closed. You can still look around and prepare changes while it runs; close Deadlock to apply them.

## Profiles

The **Profile** menu next to the game switcher holds your Deadlock setups:

- **Save current as…** saves what you have now, mods and settings included.
- **New empty profile…** starts from stock Deadlock.
- **Import setup…** brings in a setup from another mod manager or a shared pack (see [Importing a setup](#importing-a-setup)).
- **Rename…** and **Delete…** work on the profile you pick.

A change you just made is saved before execs switches profile or game, imports over the active profile, launches Deadlock, changes the install or closes. It asks only when something can't be saved, or when Files has unsaved text.

## How changes work

A setting you haven't touched shows the value Deadlock has now, and execs leaves it alone. Once you change one, it belongs to the profile and gets an orange dot and a reset button.

execs edits your existing settings files instead of replacing them and backs up the originals first. Changes you make later in Deadlock's own menus stay, and a reset puts back only what execs changed. Each Steam account on the computer keeps its own originals.

execs never deletes a mod it did not install. When a change would replace mods it finds in `game/citadel/addons/`, it saves them first and tells you where they went:

- **No active profile:** your whole current setup is saved as a profile named **Previous setup**. Switch to it to get everything back.
- **Active profile:** mods you added by hand join that profile, turned on, after your other mods. When you switch, they stay with the profile you are leaving.
- **A mod file you replaced by hand:** your new file takes its place, and the old version stays in the list, turned off.

Your cfgs are kept the same way. If you delete the active profile, its mods and cfgs stay in the game until your next change, which saves them as **Previous setup** first.

If a file cannot be saved, execs names it and changes nothing. Saved mods take disk space until you remove them or delete the profile.

If a switch fails partway, execs puts your previous setup back. If Deadlock was opened during the switch, close it and switch again.

## Performance

- **Overview** has three presets. **Stock** undoes execs's changes. **Competitive** favours clarity and FPS and changes only your settings files. **Competitive+** also edits `gameinfo.gi`, using only settings that matchmaking allows. Below them, **Aspect ratio** changes your field of view, with a preview.
- **Performance mods** are built from your own Deadlock files and listed with your other mods. After a Deadlock update, execs tells you when they need a rebuild.
  - **Sound update cap** updates 3D sound 60 times a second instead of every frame.
  - **Particle pruning** removes glow, smoke, sparks and haze but keeps ability shapes and warnings. **Reduced tracers** also thins out bullet tracers.
  - **Brighter lighting** removes the vignette, bloom and lamp glow and brightens shadows. Status effects still show.
  - **Low detail map** shrinks the textures of walls and buildings, which saves video memory.
- **Visuals** covers render scale, upscaling (FSR, DLSS, XeSS), textures, shadows, lighting, color correction, flashing effects and brightness. **Preview** shows before and after.
- **Engine & pacing** covers cloth, ragdolls, health bar ticks, frame rate limits, latency and network rate.
- **Import & cleanup** reads settings from someone else's `gameinfo.gi`, `video.txt`, `.cfg` or `.zip` pack and lets you review them first; anything matchmaking checks is left out. **Clean up** removes lines in `video.txt` that Deadlock ignores.

## Binds

- **Quick cast & alternate cast**: pick **Default**, **Quick**, **Instant** or **Confirm** for each ability and for active items, and how alternate cast works. execs warns you when **Quick** clashes with **Press & hold**, since both act on releasing the key.
- **Keys**: click a key to record a new one: keyboard, mouse button, scroll wheel or a combination such as `Alt + 1`. `Esc` cancels. Most actions can have a second key. If the key is already used, execs asks whether to replace it.
- **Custom console binds**: put any console command on a key, such as `disconnect`. execs asks first if the key is already used.

**Reset all** gives every bind back to Deadlock. If the pane says so, launch Deadlock once first so Steam creates the files your binds are saved in.

## Gameplay

- **Mouse & aim**: sensitivity, vertical scaling, zoom sensitivity and inverted Y-axis.
- **Camera & comfort**: camera FOV (70° to 110°), less camera shake, less flashing.
- **Controls & movement**: toggle zoom and crouch, cancel with the ability key, auto-fire, auto-mantle and alternate-cast timing.
- **Combat, HUD & shop**: damage numbers, names and numbers on health bars, unit distance, a speedometer, Quickbuy and automatic buying.
- **Telemetry & interface**: FPS, ping and network readouts, a narrower HUD for ultrawide screens, streamer mode, muting in the background and the developer console.

Reset one setting with its own button, or all of them with **Reset all**.

## HUD

### HP Bars

Change the health bars above heroes. The preview shows Wraith in the Hideout with your bar above her head, as an enemy, ally or neutral: drag to turn, scroll to zoom, and click her to test damage. Switch between 900 and 3,200 HP to see how crowded the ticks get.

execs builds that scene from your own Deadlock install the first time you open the page, which takes a few seconds, and again after a Deadlock update. If it can't, you get a flat preview instead.

Start from a preset, then set the shape, size, outline and colors, tick spacing, HP numbers, names, damage feedback and stamina pips. **Apply HP bars** adds a mod called **execs HP Bars** to the profile. **Reset to stock** removes it. After a Deadlock update, or an execs update that improves the pack, the page says it is out of date: press **Apply HP bars** again to rebuild it.

There is a preset for colorblind players. **jcStani style** is inspired by [jcStani's HP bar builder](https://deadlockconfig.com/docs/hpbars/): small flat bars, yellow enemies, white allies and no ticks.

If another HUD mod also changes health bars, the one higher in your mod list wins. **Move above** puts execs HP Bars back on top.

### Crosshair

Design your crosshair on a bright, dark, busy or neutral background, at 1x or 2x zoom. Click the preview to test firing spread and the hitmarker. You can change the lines, dot, borders and colors, whether it moves when you fire, whether heroes keep their own crosshairs, and how long the hitmarker shows (0 hides it).

**Copy code** and **Paste code** share a design. Paste also accepts crosshair lines copied from a Deadlock settings file. **Reset to stock** brings Deadlock's crosshair back.

### HUD mods

Browse and install HUD mods from GameBanana. They appear in **Mods → Installed mods** like any other mod.

## Sounds

- **Browse sound mods**: search GameBanana's Deadlock sounds, listen on the card and install. This is the place for abilities, voice lines and music.
- **Custom audio**: replace the body hit, headshot, kill, death, heavy melee, parry and soul orb sounds with your own WAV, MP3 or OGG (up to 8 MB) or a clip from comfig.app. Trim the ends, set the volume and pitch, and test with **Play** or **Rapid fire ×5**.

**Save sounds** packs them into one mod, **execs Custom Sounds**. Setting every sound back to stock removes it.

## Mods

**Browse** installs mods and sounds from GameBanana, up to 4 GB each. When a mod has several files, such as colors or extras, you can pick more than one; **Files…** on an installed mod gets the others later. **Import mod…** installs a VPK, ZIP, 7z or RAR you already have.

### Order and problems

**Installed mods** lists your mods in load order. When two change the same file, the one with the lower slot number wins, and execs shows which mod wins and which loses.

It also warns about mods made for another Deadlock version. The serious case is a HUD mod missing parts that Deadlock's current HUD needs: turn it off or update it before you play.

### Importing a setup

**Import** never changes the other mod manager's files. Pick what to bring in and whether it goes into a new profile or the active one.

- **Mod managers on this PC** finds Deadlock Mod Manager and Grimoire and reads their profiles, mods, load order and crosshair.
- **Files, archives, and community setups** opens exported setups (`mod-interchange.json`, `.modprofile.json`) and shared packs as a folder, ZIP, 7z or RAR, with their mods, settings, crosshair and binds.
- **Portable share code** takes a Grimoire `mp1:` code. execs finds each mod on GameBanana and says whether it's the same file, a newer one or gone. Console commands in the code are left out unless you check them.

### Mod setup

Deadlock loads mods only when its `gameinfo.gi` file says so. With **Stock (managed)**, execs switches that on when the profile has mods enabled and off when it doesn't. If you use an edited `gameinfo.gi`, the profile keeps yours as **Custom (captured)**.

When a Deadlock update changes the file, a profile with a custom one can't be switched until you choose:

- **Adopt live gameinfo.gi** saves the file that is in Deadlock now.
- **Reset to stock + addons** goes back to Valve's version with mods on. If execs has no clean copy to go back to, it tells you and keeps yours; verify Deadlock's files in Steam, then try again.

Stock is the copy of `gameinfo.gi` that execs saved the first time it saw this version of the file. If yours was already edited then and only its settings differed, execs can't tell, and **Reset to stock** brings that edited copy back. For a clean one, verify Deadlock's files in Steam, then press **Adopt live custom file** here.

The folder execs uses and **Change install…** are here too.

## Files

Write and edit your own cfgs, such as `autoexec.cfg`, with the same problem checks as TF2's. Deadlock's own settings files and Valve's cfgs are listed too, but read-only. You can also edit a cfg in another program: execs shows the change and saves it into the active profile.

## Launch

Each profile has its own launch options. Add common ones with **Add option** or type them yourself. `-autoconfig`, `-default` and `+quit` are removed when you save, because they reset your settings or close the game.

If Steam has different options, **Write to Steam** sends the profile's (close Steam first) and **Use Steam’s options** takes Steam's.

After you press **Launch Deadlock**, changes wait until the game opens. If you cancel the launch in Steam, press **Release launch wait** to unlock them; otherwise they unlock after ten minutes.
