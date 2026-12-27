# App settings

## Appearance

**Follow system** respects your device's reduced-motion setting. **Reduce** turns off execs' transitions even if your device allows them.

## Updates

execs checks for updates on startup (you can turn that off) and installs one only when you click. Updates come from execs' GitHub releases.

## App data

- **Profiles**: your saved profiles and their files.
- **Restore points**: kept until you delete them or newer ones replace them.
- **Downloads**: HUD catalog, HUDs you tried (up to 500 MB), HUD option schemas, the figures and maps Home has prepared, small pictures of your custom packs, Inventory art, comfig.app sounds, Casual setup files and Deadlock caches. **Clear downloads** removes them; they download again when needed.
- **Retired downloads**: left over from features execs no longer has. Safe to clear (**Clear downloads** removes these too).
- **Logs**: crash logs and recent activity, for bug reports.
- **Recovery and sources**: recovery data, original game files execs needs to undo changes, sounds you added and the HUDs execs kept. **Clear downloads** never removes these; under **Kept HUDs** you can save a HUD's files to a folder or delete it.
- **Settings and other files**: app preferences and other files in the data folder.

**Tidy up again** removes leftovers from older versions of execs. Packs, your own files and hand edits are never touched.

## Health

Checks your TF2 folder, the active cfg loader, interrupted changes, every profile's saved files, Steam Cloud's copy of `config.cfg` and what works offline. It changes nothing.

execs keeps Steam's local copy of `config.cfg` up to date; Steam uploads it when it syncs, which execs can't confirm.

## Support

**Copy diagnostics** copies a short report for a bug report. It includes your TF2 folder's path and active profile name, and never your file contents or passwords.

## Credits

The community projects execs builds on. **Read full notices** opens every credit and licence.

## Uninstall

Uninstalling execs leaves your TF2 setup as it is: cfg files, HUD and custom files stay in TF2.

If Casual setup changed TF2's own files, **Restore TF2's own files** puts them back first. **Also delete execs data** removes profiles, restore points, downloads and settings; export any profiles you want to keep. It's available only after TF2's own files are restored, because execs keeps the original game files in its data. It also deletes the original Deadlock files execs saved, so revert any Deadlock changes you don't want first, and close both games.

execs is a fan project and is not affiliated with Valve Corporation or Steam. Team Fortress and Steam are trademarks of Valve Corporation.
