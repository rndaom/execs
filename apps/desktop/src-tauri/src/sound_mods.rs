//! GameBanana's sound mods for Deadlock, by the sounds they have.
//!
//! GameBanana doesn't say which of the game's sounds a mod replaces; only its
//! files do. `data/deadlock-sounds.json` holds what was found in them, so a
//! page can offer the right mods for one sound. The sounds themselves are
//! downloaded from their author's page when a player asks for one.

use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use execs_core::archive::{extract_archive, ArchiveLimits};
use execs_core::{DeadlockHitsoundSlotKind, ProfileError};

use crate::gamebanana::{
    self, FileUse, GameBananaSection, DEADLOCK_GAME_ID, DEADLOCK_MOD_MAX_BYTES,
};

/// Mods whose sounds are kept for the moment, so using one after playing it
/// needs no second download.
const KEPT: usize = 24;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundMod {
    /// The GameBanana sound, whose page belongs to the author.
    pub id: u64,
    pub name: String,
    /// What tells it apart from the others of the same mod.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    pub author: String,
    pub downloads: u64,
    pub file: u64,
    /// The VPK in that file.
    pub pack: String,
    pub sounds: Vec<DeadlockHitsoundSlotKind>,
}

type Clips = Arc<Vec<Vec<u8>>>;
type Slot = Arc<Mutex<Option<Clips>>>;

pub fn all() -> &'static [SoundMod] {
    static MODS: OnceLock<Vec<SoundMod>> = OnceLock::new();
    MODS.get_or_init(|| {
        serde_json::from_str(include_str!("../data/deadlock-sounds.json"))
            .expect("the bundled list of sound mods is valid")
    })
}

/// What a mod has for one sound. Only listed mods are ever downloaded.
pub fn clips(file: u64, pack: &str, sound: DeadlockHitsoundSlotKind) -> Result<Clips, String> {
    let listed = all()
        .iter()
        .find(|entry| entry.file == file && entry.pack == pack && entry.sounds.contains(&sound))
        .ok_or("That sound is not in the library.")?;
    let slot = slot_for(format!("{file}:{pack}:{sound:?}"));
    // A second request for the same sound waits for the first one.
    let mut kept = slot.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(clips) = kept.as_ref() {
        return Ok(clips.clone());
    }
    let clips = Arc::new(download(listed, sound)?);
    *kept = Some(clips.clone());
    Ok(clips)
}

fn slot_for(key: String) -> Slot {
    static SLOTS: Mutex<Vec<(String, Slot)>> = Mutex::new(Vec::new());
    let mut slots = SLOTS.lock().unwrap_or_else(|err| err.into_inner());
    if let Some((_, slot)) = slots.iter().find(|(known, _)| *known == key) {
        return slot.clone();
    }
    if slots.len() >= KEPT {
        slots.remove(0);
    }
    let slot = Slot::default();
    slots.push((key, slot.clone()));
    slot
}

fn download(entry: &SoundMod, sound: DeadlockHitsoundSlotKind) -> Result<Vec<Vec<u8>>, String> {
    let pick = gamebanana::download_file_for_game(
        DEADLOCK_GAME_ID,
        GameBananaSection::Sound,
        entry.id,
        entry.file,
        FileUse::Pack,
    )?;
    clips_in_archive(&gamebanana::download_pick(&pick)?, &entry.pack, sound)
}

fn clips_in_archive(
    archive: &[u8],
    pack: &str,
    sound: DeadlockHitsoundSlotKind,
) -> Result<Vec<Vec<u8>>, String> {
    let limits = ArchiveLimits::new(20_000, DEADLOCK_MOD_MAX_BYTES, DEADLOCK_MOD_MAX_BYTES);
    let files = extract_archive(archive, limits).map_err(plain)?;
    let (_, vpk) = files
        .iter()
        .find(|(path, _)| path == pack)
        .ok_or("The author changed that mod. Get it from Sound mods.")?;
    let clips = execs_core::deadlock_mod_clips(vpk, sound).map_err(plain)?;
    if clips.is_empty() {
        return Err("That mod no longer has this sound.".into());
    }
    Ok(clips)
}

/// Only what went wrong with the sound; nothing of a profile was touched.
pub fn plain(err: ProfileError) -> String {
    match err {
        ProfileError::Io(message) => message,
        err => err.message(),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    #[test]
    fn the_bundled_list_is_complete_and_has_each_pack_once() {
        let mut packs = BTreeSet::new();
        for entry in all() {
            let at = format!("{} ({})", entry.name, entry.id);
            assert!(entry.id > 0 && entry.file > 0, "{at}");
            assert!(
                !entry.name.trim().is_empty() && !entry.author.trim().is_empty(),
                "{at}"
            );
            assert!(entry.pack.to_lowercase().ends_with(".vpk"), "{at}");
            assert!(!entry.sounds.is_empty(), "{at}");
            assert!(packs.insert((entry.file, &entry.pack)), "{at} twice");
        }
        assert!(packs.len() > 100);
        assert!(all().is_sorted_by(|a, b| a.downloads >= b.downloads));
    }

    #[test]
    fn only_a_listed_sound_is_downloaded() {
        let entry = &all()[0];
        let refused = clips(entry.file, "other.vpk", entry.sounds[0]).unwrap_err();
        assert!(refused.contains("not in the library"));
        assert!(clips(1, &entry.pack, entry.sounds[0]).is_err());
    }

    /// Downloads every listed mod and takes its sounds out as the app does.
    /// `SOUND_MODS_DIR` keeps the downloads, `SOUND_MODS_PART` is `i/n`.
    #[test]
    #[ignore = "network"]
    fn live_every_listed_sound_can_be_taken_out() {
        let dir = std::path::PathBuf::from(std::env::var("SOUND_MODS_DIR").unwrap());
        let part = std::env::var("SOUND_MODS_PART").unwrap_or("0/1".into());
        let (index, parts) = part.split_once('/').unwrap();
        let (index, parts): (usize, usize) = (index.parse().unwrap(), parts.parse().unwrap());
        let mut failed = Vec::new();
        for (_, entry) in all()
            .iter()
            .enumerate()
            .filter(|(at, _)| at % parts == index)
        {
            let kept = dir.join(entry.file.to_string());
            let result = std::fs::read(&kept).or_else(|_| {
                let pick = gamebanana::download_file_for_game(
                    DEADLOCK_GAME_ID,
                    GameBananaSection::Sound,
                    entry.id,
                    entry.file,
                    FileUse::Pack,
                )?;
                let bytes = gamebanana::download_pick(&pick)?;
                std::fs::write(&kept, &bytes).map_err(|err| err.to_string())?;
                Ok::<_, String>(bytes)
            });
            for sound in &entry.sounds {
                let found = result.clone().and_then(|bytes| {
                    clips_in_archive(&bytes, &entry.pack, *sound)?
                        .iter()
                        .try_for_each(|clip| {
                            execs_core::deadlock_mod_clip_wav(clip)
                                .map(|_| ())
                                .map_err(plain)
                        })
                });
                if let Err(why) = found {
                    println!("{}\t{}\t{sound:?}\t{why}", entry.file, entry.pack);
                    failed.push(entry.file);
                }
            }
        }
        assert!(failed.is_empty(), "{} failed", failed.len());
    }
}
