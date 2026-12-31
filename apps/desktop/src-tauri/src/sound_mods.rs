//! GameBanana's sounds for both games, by the game sound they are for.
//!
//! GameBanana doesn't say which files an upload has or which of Deadlock's
//! sounds a mod replaces; only the files do. `data/deadlock-sounds.json` and
//! `data/tf2-sounds.json` hold what was found in them, so a page can offer the
//! right ones for one sound. The sounds themselves are downloaded from their
//! author's page when a player asks for one.

use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use execs_core::archive::{extract_archive, ArchiveLimits};
use execs_core::{DeadlockHitsoundSlotKind, HitsoundKind, ProfileError};

use crate::gamebanana::{
    self, FileUse, GameBananaSection, DEADLOCK_GAME_ID, DEADLOCK_MOD_MAX_BYTES, MOD_MAX_BYTES,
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

/// One hit or kill sound for TF2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HitSound {
    pub id: u64,
    pub name: String,
    /// What tells it apart from the others of the same upload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    pub author: String,
    pub downloads: u64,
    pub file: u64,
    /// The sound in that file, through the VPK it may be in.
    pub path: String,
    pub sound: HitsoundKind,
}

impl HitSound {
    pub fn title(&self) -> String {
        match &self.variant {
            Some(variant) => format!("{} ({variant})", self.name),
            None => self.name.clone(),
        }
    }

    /// Kept with a chosen sound, so the page knows it again.
    pub fn origin(&self) -> String {
        format!("gamebanana:{}:{}", self.file, self.path)
    }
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
        .ok_or(NOT_LISTED)?;
    kept(format!("{file}:{pack}:{sound:?}"), || {
        download(listed, sound)
    })
}

pub fn hit_sounds() -> &'static [HitSound] {
    static SOUNDS: OnceLock<Vec<HitSound>> = OnceLock::new();
    SOUNDS.get_or_init(|| {
        serde_json::from_str(include_str!("../data/tf2-sounds.json"))
            .expect("the bundled list of hit sounds is valid")
    })
}

/// The listed sound a saved one came from.
pub fn hit_sound_from(origin: &str) -> Option<&'static HitSound> {
    hit_sounds().iter().find(|entry| entry.origin() == origin)
}

/// One of TF2's listed sounds and its file as uploaded.
pub fn hit_sound(file: u64, path: &str) -> Result<(&'static HitSound, Clips), String> {
    let listed = hit_sounds()
        .iter()
        .find(|entry| entry.file == file && entry.path == path)
        .ok_or(NOT_LISTED)?;
    let clip = kept(listed.origin(), || Ok(vec![download_hit_sound(listed)?]))?;
    Ok((listed, clip))
}

/// The sounds of a TF2 upload, also those in its VPKs, by their path in it.
pub fn audio_files(files: Vec<(String, Vec<u8>)>) -> Vec<(String, Vec<u8>)> {
    let mut audio = Vec::new();
    for (path, bytes) in files {
        if gamebanana::is_audio_file(&path) {
            audio.push((path, bytes));
        } else if path.to_ascii_lowercase().ends_with(".vpk") {
            let read = execs_core::vpk::read_vpk_dir_bytes_filtered(&bytes, &|member| {
                gamebanana::is_audio_file(member)
            });
            // A pack that can't be read has no sound to offer.
            for (member, bytes) in read.map(|vpk| vpk.files).unwrap_or_default() {
                audio.push((format!("{path}/{member}"), bytes));
            }
        }
    }
    audio
}

const NOT_LISTED: &str = "That sound is not in the library.";

/// What `get` found, kept for the moment. A second request for the same sound
/// waits for the first one.
fn kept(key: String, get: impl FnOnce() -> Result<Vec<Vec<u8>>, String>) -> Result<Clips, String> {
    let slot = slot_for(key);
    let mut kept = slot.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(clips) = kept.as_ref() {
        return Ok(clips.clone());
    }
    let clips = Arc::new(get()?);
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

fn download_hit_sound(entry: &HitSound) -> Result<Vec<u8>, String> {
    let pick = gamebanana::download_file_in(
        GameBananaSection::Sound,
        entry.id,
        entry.file,
        FileUse::Sound,
    )?;
    let bytes = gamebanana::download_pick(&pick)?;
    if gamebanana::is_audio_file(&pick.file_name) {
        return Ok(bytes);
    }
    hit_sound_in_archive(&bytes, &entry.path)
}

fn hit_sound_in_archive(archive: &[u8], path: &str) -> Result<Vec<u8>, String> {
    let limits = ArchiveLimits::new(20_000, MOD_MAX_BYTES, MOD_MAX_BYTES);
    let files = extract_archive(archive, limits).map_err(plain)?;
    audio_files(files)
        .into_iter()
        .find(|(found, _)| found.eq_ignore_ascii_case(path))
        .map(|(_, bytes)| bytes)
        .ok_or_else(|| "The author changed that sound. Get it from Mods.".into())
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

    #[test]
    fn the_bundled_hit_sounds_are_complete_and_listed_once() {
        let mut origins = BTreeSet::new();
        for entry in hit_sounds() {
            let at = format!("{} ({})", entry.name, entry.id);
            assert!(entry.id > 0 && entry.file > 0, "{at}");
            assert!(
                !entry.name.trim().is_empty() && !entry.author.trim().is_empty(),
                "{at}"
            );
            assert!(gamebanana::is_audio_file(&entry.path), "{at}");
            // A profile keeps both of these.
            assert!(
                entry.origin().len() <= 256 && entry.title().len() <= 200,
                "{at}"
            );
            assert!(
                !format!("{}{}", entry.title(), entry.origin())
                    .chars()
                    .any(char::is_control),
                "{at}"
            );
            assert!(origins.insert(entry.origin()), "{at} twice");
        }
        for sound in [HitsoundKind::Hit, HitsoundKind::Kill] {
            let made = hit_sounds().iter().filter(|entry| entry.sound == sound);
            assert!(made.count() > 100);
        }
        assert!(hit_sounds().is_sorted_by(|a, b| a.downloads >= b.downloads));
    }

    #[test]
    fn only_a_listed_hit_sound_is_downloaded() {
        let entry = &hit_sounds()[0];
        assert!(hit_sound(entry.file, "other.wav").is_err());
        assert!(hit_sound(1, &entry.path).is_err());
        assert_eq!(hit_sound_from(&entry.origin()), Some(entry));
        assert_eq!(hit_sound_from("gamebanana:1:other.wav"), None);
    }

    #[test]
    fn sounds_are_found_loose_and_inside_a_vpk() {
        let pack = std::collections::BTreeMap::from([
            ("sound/ui/hitsound.wav".to_string(), vec![1, 2]),
            ("addoninfo.txt".to_string(), vec![3]),
        ]);
        let found = audio_files(vec![
            ("a/quack.mp3".into(), vec![4]),
            ("a/readme.txt".into(), vec![5]),
            ("a/quack.vpk".into(), execs_core::vpk::write_vpk_v1(&pack)),
            ("a/broken.vpk".into(), vec![6]),
        ]);
        assert_eq!(
            found,
            [
                ("a/quack.mp3".to_string(), vec![4]),
                ("a/quack.vpk/sound/ui/hitsound.wav".to_string(), vec![1, 2]),
            ]
        );
    }

    /// Downloads every listed hit and kill sound and prepares it as the app
    /// does, with the same two variables as the test below.
    #[test]
    #[ignore = "network"]
    fn live_every_listed_hit_sound_can_be_used() {
        let dir = std::path::PathBuf::from(std::env::var("SOUND_MODS_DIR").unwrap());
        let part = std::env::var("SOUND_MODS_PART").unwrap_or("0/1".into());
        let (index, parts) = part.split_once('/').unwrap();
        let (index, parts): (usize, usize) = (index.parse().unwrap(), parts.parse().unwrap());
        let mut failed = 0;
        for (_, entry) in hit_sounds()
            .iter()
            .enumerate()
            .filter(|(at, _)| at % parts == index)
        {
            let kept = dir.join(entry.file.to_string());
            let file = match std::fs::read(&kept) {
                Ok(bytes) if bytes.starts_with(b"RIFF") || !entry.path.contains('/') => {
                    hit_sound_in_archive(&bytes, &entry.path).or(Ok(bytes))
                }
                Ok(bytes) => hit_sound_in_archive(&bytes, &entry.path),
                Err(_) => download_hit_sound(entry),
            };
            let used = file.and_then(|bytes| {
                crate::commands::hitsound::prepare_sound_file(&entry.path, &bytes)
                    .map_err(|err| err.message)
            });
            if let Err(why) = used {
                println!("{}\t{}\t{why}", entry.file, entry.path);
                failed += 1;
            }
        }
        assert_eq!(failed, 0);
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
