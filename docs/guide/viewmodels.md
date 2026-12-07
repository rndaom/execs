# Viewmodels

Viewmodels has two tabs: **In game** and **Per weapon**.

## In game

The live preview updates as you change any of these settings. Switch between **In-game capture** and **3D model** to inspect weapons across all nine classes directly from your local TF2 files (with `RED`/`BLU` skins, **All / Hands / Off** parts, and **First-person** or **Orbit** camera):

- **Viewmodel FOV**: your weapon's perspective, separate from world FOV.
- **Draw viewmodel**, **Min viewmodels** (compact weapon placement) and **Left-handed viewmodels**. TF2 won't change left-handed while you are connected to a server.
- **Transparent viewmodels** is mastercomfig's addon; it needs DirectX 9 and a HUD that supports it, and turns off anti-aliasing.

These save on their own, like Gameplay.

## Per weapon

Each class is one table: a row per weapon slot, then inspect animations. Choose **Shown**, **Hidden** or **Hands only** for a whole slot. To set one weapon differently from its slot, open **Customize weapons** under the table; it opens by itself when a weapon is already set on its own. Changing a slot moves the weapons that follow it; a weapon you set on its own keeps its choice. Your choices wait in a bar at the bottom of the page until you press **Apply changes**, or **Discard changes** to go back. Applying builds `tf/custom/execs-viewmodels.vpk` from your own TF2 files; only your first-person view changes, and nothing is written until you apply.

**Set every class…** applies one choice to the whole profile (show all, hide all, or keep melee visible) and shows exactly what changes first.

Some weapons share animations. A weapon you leave shown always stays fully visible, so a hidden weapon that shares animations with it stays partly visible; execs names these under the class. For example, Soldier's Concheror reuses the Shovel's swings, so hiding Secondary while keeping melee leaves those swings on screen. Weapons that share animations can't be set to Hidden and Hands only at the same time.

If your built pack is out of date, its choices come back as unbuilt choices; apply again to update it.

If TF2 updates its files while you have choices waiting, execs keeps them but can't apply them to the new files. Discard them to load the new weapons.

## Packs you already have

**Use your own VPK…** installs a viewmodel VPK instead of the one execs builds. It must hold only viewmodel files; a VPK with anything else is refused with **Open Mods**, where such packs are imported. Showing every weapon again and applying removes the pack; **Remove pack** does that directly. Profile exports carry the build recipe, not the built model files, so whoever imports the profile builds it from their own TF2.

Custom viewmodels on Valve Casual need the profile's preload launch option; see [Mods → Casual setup](mods.md#casual-setup).
