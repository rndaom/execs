# Binds

Click an action, then press a key or mouse button: it replaces the key the action has. Esc cancels. **Your binds** has the basic actions and everything that has a key. The other tabs have every action of their kind, and the search finds any of them by name or by key. Keys you add are saved to the profile's `execs_binds.cfg` (in `tf/cfg/overrides/` with mastercomfig, otherwise `tf/cfg/`) and run every time TF2 starts.

- **Mouse buttons**: right and middle click record as `mouse2` and `mouse3`; Mouse 4 and 5 record without the side buttons navigating the app.
- **Keys TF2 names differently**: `;` `'` `,` `.` `/` `\` `-` `=`, Right Shift, Pause and similar keys are saved with TF2's own key names.
- **A key that already does something**: execs says what it is bound to. **Use here** gives it the new action, **Keep** leaves it.
- **A second key**: point at the action and click **+**. With several keys, click the one you want to change; clicking the action itself changes the first.
- **The old key** stops doing the action. If a cfg of yours runs your own command on it, that command works again. If a cfg that runs later binds the old key again, execs says which one.
- **Removing a key** (the × on it) leaves it doing nothing. If `config.cfg` also binds that key, execs writes an `unbind` so the old bind can't come back.

## Custom commands

In **Custom**, type a command, then record a key. Separate several commands with a semicolon, for example `say gg; voicemenu 2 6`.

Every change saves on its own, and **Undo** at the top takes it back. **Copy to profiles…** gives other profiles the same binds.

## Binds changed in TF2

If you rebind a key in TF2's own options, execs takes the new key into the profile after the game closes. Class cfgs, launch options and commands you type in the console can still change binds while you play.
