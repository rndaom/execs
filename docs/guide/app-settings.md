# App settings

Most lines open when you click them and show more.

## Version and updates

**Check for updates** looks for a new version right away. With **Check for updates on startup** on, execs also looks each time it starts. It installs an update only when you click. Updates come from execs' GitHub releases.

**Reduce motion** turns off execs' transitions. With it off, execs follows your system's own setting.

## TF2 folder

Which Steam library TF2 is in. Open it to see the whole path, copy it or choose another folder.

## Storage

How much space execs uses:

- **Profiles**: your saved profiles and their files.
- **Restore points**: kept until you delete them or newer ones replace them.
- **Downloads**: HUD catalog, HUDs you tried (up to 500 MB), HUD option schemas, what Home has prepared to draw both games, small pictures of your custom packs, Inventory art, comfig.app sounds and Casual setup files. **Clear downloads** removes them; they download again when needed.
- **Everything else**: recovery data, original game files execs needs to undo changes, sounds you added, the HUDs execs kept, logs and app preferences. **Clear downloads** never removes these; under **Kept HUDs** you can save a HUD's files to a folder or delete it.

**Tidy up again** removes leftovers from older versions of execs. Packs, your own files and hand edits are never touched.

## Health

Checks your TF2 folder, the active cfg loader, interrupted changes, every profile's saved files and Steam Cloud's copy of `config.cfg`. It says **No problems found**, or opens by itself and lists what is wrong. It changes nothing.

execs keeps Steam's local copy of `config.cfg` up to date; Steam uploads it when it syncs, which execs can't confirm.

## Report a bug

**Copy diagnostics** copies a short report to add to a bug report. It includes your TF2 folder's path and active profile name, and never your file contents or passwords.

## Credits

The community projects execs builds on. **Read full notices** opens every credit and licence.

## Uninstall

Uninstalling execs leaves your TF2 setup as it is: cfg files, HUD and custom files stay in TF2.

If Casual setup changed TF2's own files, **Restore TF2's own files** puts them back first. **Also delete execs data** removes profiles, restore points, downloads and settings; export any profiles you want to keep. It's available only after TF2's own files are restored, because execs keeps the original game files in its data. It also deletes the original Deadlock files execs saved, so revert any Deadlock changes you don't want first, and close both games.

execs is a fan project and is not affiliated with Valve Corporation or Steam. Team Fortress and Steam are trademarks of Valve Corporation.
