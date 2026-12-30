# Weapon

Click the weapon in your view, or **Weapon** in Home's bottom row. Pick a class, a slot and a weapon at the top; **View** sets how weapons are shown, **Mods** lists the mods for the one in your hands. Every choice saves on its own and can be undone.

## This weapon

- **In your hands**: **Shown**, **Hands only** or **Hidden**.
- **Shown while inspecting** keeps a hidden weapon visible for its inspect animation.
- **Same for others** copies the choice to that slot, the whole class, the slot in every class, or every weapon.

Some weapons share animations, and the panel says what that means for the one in your hands:

- **Hiding it also hides** names the weapons that would go along with it because they move the same way.
- **Always the same for** names the weapons that went along with it.
- **Partly visible** means it still shares some animations with a weapon you left shown, which always stays fully visible. For example, Soldier's Concheror reuses the Shovel's swings, so hiding it while keeping the Shovel leaves those swings on screen. **Same for that** beside it sets the other weapon the same.

Weapons that share animations can't be Hidden and Hands only at the same time, and a few can't be hidden on their own at all.

Hiding weapons builds `tf/custom/execs-viewmodels.vpk` from your own TF2 files; only your first-person view changes. Showing every weapon again removes it. After a TF2 update changes those files, or when the pack was changed outside execs, **Repair** builds it again.

## All weapons

- **Distance** is the viewmodel FOV, separate from the world FOV in [Gameplay](gameplay.md).
- **Weapons on screen** hides every weapon at once, whatever each one is set to. While they are hidden, the choice for a single weapon is off; **Turn weapons on** brings them back.
- **Size**: **Minimized** is TF2's compact placement.
- **Side**: right- or left-handed. TF2 won't change it while you are connected to a server.
- **Transparent** is mastercomfig's add-on. It needs mastercomfig, DirectX 9 and a HUD that supports it, and turns off anti-aliasing. This is the only place to switch it.
- **Bullet tracers** from your own weapon. TF2 refuses the all-tracers setting from cfgs, so execs doesn't offer it.

## Your own VPK

**Import…** installs a viewmodel VPK instead of the one execs builds. It must hold only viewmodel files; a VPK with anything else belongs in Mods. From then on that VPK decides what shows, for every weapon, so execs asks first when it would replace weapons you have hidden. execs keeps no copy of it: replacing or deleting it asks first too, and can't be undone.

Profile exports carry your choices, not the built model files, so whoever imports the profile builds them from their own TF2.

Custom viewmodels on Valve Casual need **Show mods in Casual**; see [Mods → Casual setup](mods.md#casual-setup).
