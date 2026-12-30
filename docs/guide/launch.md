# Launch options

Launch options are saved with the profile. The ones execs knows are listed by what they do, with the option itself beside it. **Add option** is a searchable list of the ones you don't have yet; you can also edit the full launch string directly.

## Getting them into Steam

Steam keeps its own copy of TF2's launch options and only reads it while closed.

When they differ, the **Steam** section shows Steam's and lets you choose:

- **Use this profile's options** writes this profile's options to Steam. Steam has to be closed; with Steam open, close it and press **Refresh**, or use **Launch TF2**, which offers **Restart Steam and launch**: execs closes Steam, writes the options, then starts Steam and TF2.
- **Use Steam's options** keeps Steam's options and saves them to this profile instead.
- To paste them yourself, press **Copy launch options**, then open **Properties → General → Launch Options** for TF2 in your Steam Library.
- Copying the options to the clipboard never marks Steam as updated.

The header warns when the active profile's options differ from Steam's copy.

## Options TF2 remembers

Some options, such as `-w`/`-h` or `-console`, are saved by TF2 into its own settings. They stay in effect after you remove them or switch profiles; change them back in TF2.

For resolution, prefer TF2's video settings. Launch flags can set a video mode your screen doesn't support. Heights below 480 px need `-small`.

## Options execs removes

`-autoconfig`, `-default`, `-dxlevel` and `+quit` reset or close the game, so execs never saves them on a profile. Anything before `%command%`, such as `gamemoderun`, `mangohud` or an environment variable, is kept exactly as written.
