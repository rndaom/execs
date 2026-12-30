# Launch options

Launch options are saved with the profile. Click one to turn it on or off; the ones in use are lit. Point at one to see what it does. **More** shows the rest, and options you wrote yourself stand at the end.

Resolution, refresh rate and monitor ask for a number first. Windowed and Fullscreen replace each other. Below the options is the full launch string, which you can edit directly.

## Getting them into Steam

Steam keeps its own copy of TF2's launch options and only reads it while closed.

When they differ, Steam's options show below yours and you can choose:

- **Use this profile's options** writes this profile's options to Steam. Steam has to be closed; with Steam open, close it and press **Refresh**, or use **Launch TF2** and pick the profile's options there: execs closes Steam, writes them, then starts Steam and TF2.
- **Use Steam's options** keeps Steam's options and saves them to this profile instead.
- To paste them yourself, copy the launch string, then open **Properties → General → Launch Options** for TF2 in your Steam Library.
- Copying the options to the clipboard never marks Steam as updated.

While they differ, [To check](profiles.md#to-check) lists it with the same two choices, and **Launch TF2** asks which ones to use.

## Options TF2 remembers

Some options, such as `-w`/`-h` or `-console`, are saved by TF2 into its own settings. They stay in effect after you turn them off or switch profiles, and execs says where to change them back in TF2.

For resolution, prefer TF2's video settings. Launch flags can set a video mode your screen doesn't support. Heights below 480 px need `-small`.

## Options execs removes

`-autoconfig`, `-default`, `-dxlevel` and `+quit` reset or close the game, so execs never saves them on a profile. Anything before `%command%`, such as `gamemoderun`, `mangohud` or an environment variable, is kept exactly as written.
