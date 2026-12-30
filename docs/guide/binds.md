# Binds

The keyboard and mouse show what each key does when TF2 starts. Click a key to choose something else for it. Keys you change are saved to the profile's `execs_binds.cfg` (in `tf/cfg/overrides/` with mastercomfig, otherwise `tf/cfg/`) and run every time TF2 starts.

- **An action**: pick it from the list, or type a part of its name. Only this key changes: an action can have several keys.
- **A command of your own**: type it in the same field and choose it. Separate several commands with a semicolon, for example `say gg; voicemenu 2 6`. The pencil opens it again.
- **Move to another key**: press or click the new key. The old key stops doing the action. If a cfg of yours runs your own command on the old key, that command works again.
- **Nothing**: the key does nothing any more. If `config.cfg` also binds it, execs writes an `unbind` so the old bind can't come back.

Point at a key to see which file sets it. Esc always opens TF2's menu, so it can't be changed.

## Find an action

Type an action, a command or a key. The keys it is on light up, and Enter goes to them. If it has no key yet, press or click the one you want; Esc cancels.

- **A key that already does something**: execs says what it does. **Use for** gives it the new action, **Keep** leaves it and waits for another key.
- **Mouse buttons**: press Mouse 4, Mouse 5, the middle or the right button, or turn the wheel. For Mouse 1, click it on the drawing.

## Other keys and layouts

- **Numpad, arrows, Insert and similar keys** show beside or below the keyboard once something is bound to them. To bind one, click a key that does it already, choose **Add another key** or **Move to another key**, and press it. For an action without a key, find it and press the one you want.
- **Other keyboard layouts**: TF2 names a key by its place on a US keyboard, so execs draws that one. On a French keyboard, for example, the key labelled A is Q here.
- **A key that a later cfg binds again** can't be changed here. execs says which file and line does it.

Every change saves on its own, and **Undo** at the top takes it back. **Copy to profiles…**, in the ⋯ menu, gives other profiles the same binds.

## Binds changed in TF2

If you rebind a key in TF2's own options, execs takes the new key into the profile after the game closes. Class cfgs, launch options and commands you type in the console can still change binds while you play.
