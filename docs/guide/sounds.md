# Sounds

Sounds has two tabs. **Hit and kill sound** holds the two sounds you use and the volume sliders; **Sound library** is where you search for and pick a sound. **Browse** on a sound opens the library for it. Every change saves on its own.

## Game and music volume

The **Game volume** and **Music volume** sliders save with the profile, so each profile keeps its own levels and a replaced `config.cfg` can't reset TF2 to full volume. If you change the volume in TF2's own options, execs keeps the new levels after the game closes. A profile that has never had a volume set in execs uses whatever TF2 last saved.

## Hit and kill sounds

Turn each on with **Play on hits** and **Play on kills**. Each plays one of TF2's built-in effects, a [comfig.app](https://comfig.app/hits/) community upload, a GameBanana hit or kill sound, or your own file. **Import…** is beside the page's title when the library is open: your clips can be WAV, MP3 or Ogg Vorbis, up to 30 seconds; execs converts them to a format TF2 plays.

Custom hit and kill sounds play on Valve Casual: TF2 exempts these two file names from sv_pure.

- **Boost** (+6 or +12 dB) makes your own file or a comfig.app sound louder, since TF2 caps hit sound volume at 100%. It shows only for sounds that can be boosted.
- **Trim** shows the waveform of your own, comfig.app or GameBanana clip. Drag its start and end, or let **Auto-trim silence** cut the quiet parts.
- **Pitch on big hits**: **Same**, **Lower** or **Higher** the more damage you do. **Hear it** plays a small hit, a normal shot, a crit and a rapid burst. A pitch your profile set another way shows as **Custom** and stays until you pick one of the three.
- **Repeat delay** (hit sound) shows only if your profile has one. **Every hit** plays a sound for each hit.
- **Preview volume** only affects previews in execs. TF2 plays each sound at its slot's volume.

In the library, **Choosing for** says which of the two you are picking. Click a sound to use it, its play button to hear it, or its star to keep it under **Favorites**. Favorites are saved in execs itself, not in a profile.

## GameBanana hit and kill sounds

In **Mods → Browse → Sounds**, hit and kill sound uploads say **Open in Sounds**. That downloads the upload and lists every sound in it here; nothing is installed until you click one to use it.

## Messages you may see

- **A sound file changed outside execs**: its saved name may no longer describe the audio. Pick both sounds again, or delete the files with **Delete…** under **Sound files**.
- **Other packs also replace TF2's hit or kill sound**: TF2 may play theirs, depending on which pack loads first. **Show in Mods** opens Custom packs on that pack, where you can turn it off or remove it.
- **This profile has its own file for a sound**, while a built-in effect plays: **Use it** switches back to your file.
- **A sound from a retired catalog**: it still plays and stays in your profile; choosing another sound replaces it.

## Credits

comfig.app sounds are community uploads from the comfig.app hits library; each clip belongs to its creator.
