//! Deadlock custom sound profile configuration, content-addressed audio blob
//! storage, waveform inspection, preview rendering, and managed addon pack
//! compilation.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};

use crate::hash::{read_small_file_bounded, sha256_hex, validate_file_within, write_atomic_within};
use crate::hitsound::HITSOUND_MAX_BYTES;
use crate::profile::ProfileError;

use super::deadlock_blobs_dir;
use super::vsnd::{
    auto_trim_bounds_ms, build_hitsound_vpk, compute_waveform_peaks, decode_audio_to_mono_44100,
    decode_cached_mono_wav, decode_vsnd_to_mono_44100, encode_mono_44100_wav,
    encode_pcm16_mono_wav, process_hitsound_samples, samples_duration_ms, DeadlockHitsoundSlotKind,
    DEADLOCK_SAMPLE_RATE, DEFAULT_WAVEFORM_BUCKETS, MAX_GAIN_DB, MAX_PITCH_PCT, MIN_GAIN_DB,
    MIN_PITCH_PCT, MIN_TRIM_DURATION_MS,
};

pub const EXECS_DEADLOCK_HITSOUNDS_MOD_ID: &str = "execs-deadlock-hitsounds";
pub const EXECS_DEADLOCK_HITSOUNDS_TITLE: &str = "execs Custom Sounds";
pub const EXECS_DEADLOCK_HITSOUNDS_FILE_NAME: &str = "execs-custom-sounds.vpk";

const MAX_CUSTOM_AUDIO_NAME_BYTES: usize = 160;
/// As many as the sound with the most files in the game.
const MAX_CLIPS: usize = 14;
const MAX_FROM_BYTES: usize = 400;
const MAX_CACHED_WAV_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockHitsoundSource {
    #[default]
    Stock,
    Custom {
        sha256: String,
        name: String,
        /// More clips that take turns with the first one.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        more: Vec<String>,
        /// The entry of the sound library it came from.
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
}

impl DeadlockHitsoundSource {
    /// The stored clips it plays.
    pub fn clips(&self) -> impl Iterator<Item = &String> {
        let (first, more) = match self {
            Self::Stock => (None, [].as_slice()),
            Self::Custom { sha256, more, .. } => (Some(sha256), more.as_slice()),
        };
        first.into_iter().chain(more)
    }
}

impl<'de> Deserialize<'de> for DeadlockHitsoundSource {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "camelCase")]
        enum RawSource {
            Stock,
            Custom {
                sha256: String,
                name: String,
                #[serde(default)]
                more: Vec<String>,
                #[serde(default)]
                from: Option<String>,
            },
            #[serde(other)]
            LegacyOther,
        }
        match RawSource::deserialize(deserializer)? {
            RawSource::Custom {
                sha256,
                name,
                more,
                from,
            } => Ok(Self::Custom {
                sha256,
                name,
                more,
                from,
            }),
            RawSource::Stock | RawSource::LegacyOther => Ok(Self::Stock),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockHitsoundSlot {
    #[serde(default)]
    pub source: DeadlockHitsoundSource,
    #[serde(default)]
    pub trim_start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim_end_ms: Option<u32>,
    #[serde(default)]
    pub gain_db: i8,
    #[serde(default = "default_pitch_pct")]
    pub pitch_pct: u16,
}

fn default_pitch_pct() -> u16 {
    100
}

impl Default for DeadlockHitsoundSlot {
    fn default() -> Self {
        Self {
            source: DeadlockHitsoundSource::Stock,
            trim_start_ms: 0,
            trim_end_ms: None,
            gain_db: 0,
            pitch_pct: default_pitch_pct(),
        }
    }
}

impl DeadlockHitsoundSlot {
    pub fn is_stock(&self) -> bool {
        matches!(self.source, DeadlockHitsoundSource::Stock)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "SavedHitsoundConfig")]
pub struct DeadlockHitsoundConfig {
    pub body: DeadlockHitsoundSlot,
    pub headshot: DeadlockHitsoundSlot,
    pub last_hit: DeadlockHitsoundSlot,
    pub kill: DeadlockHitsoundSlot,
    pub death: DeadlockHitsoundSlot,
    pub teammate_death: DeadlockHitsoundSlot,
    pub heavy_melee: DeadlockHitsoundSlot,
    pub parry: DeadlockHitsoundSlot,
    pub soul_orb: DeadlockHitsoundSlot,
    pub soul_deny: DeadlockHitsoundSlot,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SavedHitsoundConfig {
    body: DeadlockHitsoundSlot,
    headshot: DeadlockHitsoundSlot,
    /// `kill` was this one too before they were apart.
    last_hit: Option<DeadlockHitsoundSlot>,
    kill: DeadlockHitsoundSlot,
    death: DeadlockHitsoundSlot,
    /// `death` was this one too.
    teammate_death: Option<DeadlockHitsoundSlot>,
    heavy_melee: DeadlockHitsoundSlot,
    parry: DeadlockHitsoundSlot,
    soul_orb: DeadlockHitsoundSlot,
    soul_deny: DeadlockHitsoundSlot,
}

impl From<SavedHitsoundConfig> for DeadlockHitsoundConfig {
    fn from(saved: SavedHitsoundConfig) -> Self {
        Self {
            body: saved.body,
            headshot: saved.headshot,
            last_hit: saved.last_hit.unwrap_or_else(|| saved.kill.clone()),
            kill: saved.kill,
            teammate_death: saved.teammate_death.unwrap_or_else(|| saved.death.clone()),
            death: saved.death,
            heavy_melee: saved.heavy_melee,
            parry: saved.parry,
            soul_orb: saved.soul_orb,
            soul_deny: saved.soul_deny,
        }
    }
}

impl DeadlockHitsoundConfig {
    pub fn all_slots(&self) -> [(DeadlockHitsoundSlotKind, &DeadlockHitsoundSlot); 10] {
        [
            (DeadlockHitsoundSlotKind::Body, &self.body),
            (DeadlockHitsoundSlotKind::Headshot, &self.headshot),
            (DeadlockHitsoundSlotKind::LastHit, &self.last_hit),
            (DeadlockHitsoundSlotKind::Kill, &self.kill),
            (DeadlockHitsoundSlotKind::Death, &self.death),
            (
                DeadlockHitsoundSlotKind::TeammateDeath,
                &self.teammate_death,
            ),
            (DeadlockHitsoundSlotKind::HeavyMelee, &self.heavy_melee),
            (DeadlockHitsoundSlotKind::Parry, &self.parry),
            (DeadlockHitsoundSlotKind::SoulOrb, &self.soul_orb),
            (DeadlockHitsoundSlotKind::SoulDeny, &self.soul_deny),
        ]
    }

    pub fn is_all_stock(&self) -> bool {
        self.all_slots().iter().all(|(_, slot)| slot.is_stock())
    }

    pub fn custom_slot_count(&self) -> usize {
        self.all_slots()
            .iter()
            .filter(|(_, slot)| !slot.is_stock())
            .count()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockHitsoundWaveform {
    pub duration_ms: u32,
    pub suggested_trim_start_ms: u32,
    pub suggested_trim_end_ms: u32,
    pub peaks: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockHitsoundAssetInfo {
    pub sha256: String,
    pub name: String,
    pub more: Vec<String>,
    pub waveform: DeadlockHitsoundWaveform,
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn audio_blob_path(data_dir: &Path, sha256: &str) -> Result<PathBuf, ProfileError> {
    if !is_valid_sha256_hex(sha256) {
        return Err(ProfileError::Io("Invalid sound audio blob hash.".into()));
    }
    Ok(deadlock_blobs_dir(data_dir).join(format!("audio-{sha256}.wav")))
}

fn sanitize_audio_display_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("custom.wav");
    clean_display_name(base)
}

fn clean_display_name(raw: &str) -> String {
    let mut cleaned = String::new();
    for ch in raw.trim().chars().filter(|ch| !ch.is_control()) {
        if cleaned.len() + ch.len_utf8() > MAX_CUSTOM_AUDIO_NAME_BYTES {
            break;
        }
        cleaned.push(ch);
    }
    if cleaned.trim().is_empty() {
        "custom.wav".into()
    } else {
        cleaned
    }
}

pub fn validate_hitsound_slot(slot: &DeadlockHitsoundSlot) -> Result<(), ProfileError> {
    if !(MIN_GAIN_DB..=MAX_GAIN_DB).contains(&slot.gain_db) {
        return Err(ProfileError::Io(format!(
            "Sound volume must be between {MIN_GAIN_DB} dB and +{MAX_GAIN_DB} dB."
        )));
    }
    if !(MIN_PITCH_PCT..=MAX_PITCH_PCT).contains(&slot.pitch_pct) {
        return Err(ProfileError::Io(format!(
            "Sound pitch must be between {MIN_PITCH_PCT}% and {MAX_PITCH_PCT}%."
        )));
    }
    if let Some(end_ms) = slot.trim_end_ms {
        if slot.trim_start_ms >= end_ms {
            return Err(ProfileError::Io(
                "Trim start must be earlier than trim end.".into(),
            ));
        }
    }
    match &slot.source {
        DeadlockHitsoundSource::Stock => Ok(()),
        source @ DeadlockHitsoundSource::Custom {
            name, more, from, ..
        } => {
            if more.len() > MAX_CLIPS || !source.clips().all(|clip| is_valid_sha256_hex(clip)) {
                return Err(ProfileError::Io("Invalid sound audio blob hash.".into()));
            }
            if from.as_ref().is_some_and(|from| {
                from.len() > MAX_FROM_BYTES || from.chars().any(char::is_control)
            }) {
                return Err(ProfileError::Io("Sound library entry is invalid.".into()));
            }
            if name.trim().is_empty() || name.len() > MAX_CUSTOM_AUDIO_NAME_BYTES {
                return Err(ProfileError::Io("Sound audio file name is invalid.".into()));
            }
            Ok(())
        }
    }
}

pub fn validate_hitsound_config(config: &DeadlockHitsoundConfig) -> Result<(), ProfileError> {
    for (_, slot) in config.all_slots() {
        validate_hitsound_slot(slot)?;
    }
    Ok(())
}

/// Decode a user-picked `.wav`/`.mp3`/`.ogg` audio clip (or a `comfig.app` WAV),
/// normalize it to 44.1 kHz mono 16-bit PCM WAV in
/// `<data dir>/deadlock/blobs/audio-<sha>.wav`, and return its hash and waveform.
pub fn import_hitsound_audio_in(
    data_dir: &Path,
    file_name: &str,
    bytes: &[u8],
) -> Result<DeadlockHitsoundAssetInfo, ProfileError> {
    if bytes.len() > HITSOUND_MAX_BYTES {
        return Err(ProfileError::Io(
            "Audio files must be 8 MB or smaller.".into(),
        ));
    }
    let samples = decode_audio_to_mono_44100(bytes, file_name)?;
    Ok(DeadlockHitsoundAssetInfo {
        sha256: store_clip_in(data_dir, &samples)?,
        name: sanitize_audio_display_name(file_name),
        more: Vec::new(),
        waveform: waveform_for_samples(&samples),
    })
}

/// Keep the clips a mod has for one sound, as they come out of its VPK.
pub fn import_mod_clips_in(
    data_dir: &Path,
    name: &str,
    clips: &[Vec<u8>],
) -> Result<DeadlockHitsoundAssetInfo, ProfileError> {
    let decoded = clips
        .iter()
        .take(MAX_CLIPS)
        .map(|clip| decode_vsnd_to_mono_44100(clip))
        .collect::<Result<Vec<_>, _>>()?;
    let first = decoded
        .first()
        .ok_or_else(|| ProfileError::Io("That mod doesn't have this sound.".into()))?;
    let mut stored = decoded
        .iter()
        .map(|samples| store_clip_in(data_dir, samples))
        .collect::<Result<Vec<_>, _>>()?;
    let more = stored.split_off(1);
    Ok(DeadlockHitsoundAssetInfo {
        sha256: stored.remove(0),
        name: clean_display_name(name),
        more,
        waveform: waveform_for_samples(first),
    })
}

/// The first of a mod's clips as a WAV to listen to.
pub fn deadlock_mod_clip_wav(clip: &[u8]) -> Result<Vec<u8>, ProfileError> {
    encode_mono_44100_wav(&decode_vsnd_to_mono_44100(clip)?)
}

fn store_clip_in(data_dir: &Path, samples: &[f32]) -> Result<String, ProfileError> {
    let wav = encode_mono_44100_wav(samples)?;
    if wav.len() > MAX_CACHED_WAV_BYTES {
        return Err(ProfileError::Io("That sound is too long.".into()));
    }
    let sha = sha256_hex(&wav);
    let blobs_dir = deadlock_blobs_dir(data_dir);
    let dest = audio_blob_path(data_dir, &sha)?;
    write_atomic_within(&blobs_dir, &dest, &wav)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    Ok(sha)
}

fn load_clip_in(data_dir: &Path, sha256: &str) -> Result<Vec<f32>, ProfileError> {
    let blobs_dir = deadlock_blobs_dir(data_dir);
    let path = audio_blob_path(data_dir, sha256)?;
    validate_file_within(&blobs_dir, &path).map_err(|err| ProfileError::Io(err.to_string()))?;
    let wav = read_small_file_bounded(&path, MAX_CACHED_WAV_BYTES)
        .map_err(|err| ProfileError::Io(err.to_string()))?;
    decode_cached_mono_wav(&wav)
}

/// The clip the editor shows and plays.
fn load_source_samples_in(
    data_dir: &Path,
    source: &DeadlockHitsoundSource,
) -> Result<Option<Vec<f32>>, ProfileError> {
    source
        .clips()
        .next()
        .map(|sha256| load_clip_in(data_dir, sha256))
        .transpose()
}

fn waveform_for_samples(samples: &[f32]) -> DeadlockHitsoundWaveform {
    let duration_ms = samples_duration_ms(samples.len(), DEADLOCK_SAMPLE_RATE);
    let (suggested_trim_start_ms, suggested_trim_end_ms) =
        auto_trim_bounds_ms(samples, DEADLOCK_SAMPLE_RATE);
    let peaks = compute_waveform_peaks(samples, DEFAULT_WAVEFORM_BUCKETS);
    DeadlockHitsoundWaveform {
        duration_ms,
        suggested_trim_start_ms,
        suggested_trim_end_ms,
        peaks,
    }
}

/// Inspect waveform peaks and suggested auto-trim bounds for an imported custom
/// audio blob.
pub fn inspect_hitsound_source_in(
    data_dir: &Path,
    source: &DeadlockHitsoundSource,
) -> Result<Option<DeadlockHitsoundWaveform>, ProfileError> {
    let Some(samples) = load_source_samples_in(data_dir, source)? else {
        return Ok(None);
    };
    Ok(Some(waveform_for_samples(&samples)))
}

/// Render a playable 44.1 kHz mono 16-bit PCM WAV matching the exact processed
/// audio (trim + pitch + gain) that will be compiled into `.vsnd_c`.
pub fn render_hitsound_preview_wav_in(
    data_dir: &Path,
    slot: &DeadlockHitsoundSlot,
) -> Result<Option<Vec<u8>>, ProfileError> {
    validate_hitsound_slot(slot)?;
    let Some(samples) = load_source_samples_in(data_dir, &slot.source)? else {
        return Ok(None);
    };
    let pcm = process_hitsound_samples(
        &samples,
        slot.trim_start_ms,
        slot.trim_end_ms,
        slot.gain_db,
        slot.pitch_pct,
    )?;
    encode_pcm16_mono_wav(&pcm, DEADLOCK_SAMPLE_RATE).map(Some)
}

/// Compile all active (non-Stock) slots in `config` into a ready-to-mount
/// Source 2 Deadlock addon `.vpk`. Returns `Ok(None)` if every slot is Stock.
pub fn build_hitsound_pack_bytes_in(
    data_dir: &Path,
    config: &DeadlockHitsoundConfig,
) -> Result<Option<Vec<u8>>, ProfileError> {
    validate_hitsound_config(config)?;
    let mut rendered: Vec<(DeadlockHitsoundSlotKind, Vec<Vec<i16>>)> = Vec::new();
    for (kind, slot) in config.all_slots() {
        let mut first = None;
        let clips = slot
            .source
            .clips()
            .map(|sha256| {
                let samples = load_clip_in(data_dir, sha256)?;
                let length = samples_duration_ms(samples.len(), DEADLOCK_SAMPLE_RATE);
                let (start, end) = match first {
                    None => {
                        first = Some(length);
                        (slot.trim_start_ms, slot.trim_end_ms)
                    }
                    Some(first) => trim_like_first(slot, first, length),
                };
                process_hitsound_samples(&samples, start, end, slot.gain_db, slot.pitch_pct)
            })
            .collect::<Result<Vec<_>, _>>()?;
        if !clips.is_empty() {
            rendered.push((kind, clips));
        }
    }

    Ok(build_hitsound_vpk(&rendered))
}

/// The trim is set on the first clip. The others lose as much at both ends, or
/// stay whole when nothing would be left.
fn trim_like_first(slot: &DeadlockHitsoundSlot, first: u32, length: u32) -> (u32, Option<u32>) {
    let cut = slot.trim_end_ms.map_or(0, |end| first.saturating_sub(end));
    let end = length.saturating_sub(cut);
    if slot.trim_start_ms.saturating_add(MIN_TRIM_DURATION_MS) <= end {
        (slot.trim_start_ms, (cut > 0).then_some(end))
    } else {
        (0, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::vsnd::{
        mod_clips, test_sine_wave, BODY_HIT_PATHS, DEATH_PATHS, HEAVY_MELEE_PATHS, PARRY_PATHS,
    };
    use crate::vpk::read_vpk_dir_bytes;

    #[test]
    fn imports_audio_blob_inspects_waveform_renders_preview_and_packs_vpk() {
        let data_dir = crate::test_temp_dir();
        let raw_wav = encode_mono_44100_wav(&test_sine_wave(1100.0, 140)).unwrap();

        let asset = import_hitsound_audio_in(&data_dir, "my-ding.wav", &raw_wav).unwrap();
        assert_eq!(asset.name, "my-ding.wav");
        assert!(asset.waveform.duration_ms >= 135);
        assert_eq!(asset.waveform.peaks.len(), DEFAULT_WAVEFORM_BUCKETS);

        let custom_slot = DeadlockHitsoundSlot {
            source: DeadlockHitsoundSource::Custom {
                sha256: asset.sha256.clone(),
                name: asset.name.clone(),
                more: Vec::new(),
                from: None,
            },
            trim_start_ms: 0,
            trim_end_ms: Some(120),
            gain_db: 3,
            pitch_pct: 110,
        };
        let config = DeadlockHitsoundConfig {
            body: custom_slot.clone(),
            heavy_melee: custom_slot.clone(),
            parry: custom_slot,
            ..Default::default()
        };
        assert_eq!(config.custom_slot_count(), 3);

        let preview = render_hitsound_preview_wav_in(&data_dir, &config.body)
            .unwrap()
            .expect("preview wav");
        assert!(preview.starts_with(b"RIFF"));

        let vpk_bytes = build_hitsound_pack_bytes_in(&data_dir, &config)
            .unwrap()
            .expect("vpk bytes");
        let archive = read_vpk_dir_bytes(&vpk_bytes).unwrap();
        for &p in BODY_HIT_PATHS {
            assert!(archive.files.contains_key(p));
        }
        for &p in HEAVY_MELEE_PATHS {
            assert!(archive.files.contains_key(p));
        }
        for &p in PARRY_PATHS {
            assert!(archive.files.contains_key(p));
        }
        for &p in DEATH_PATHS {
            assert!(!archive.files.contains_key(p));
        }

        // A profile from before these were apart keeps the sounds it plays.
        let slot = |sha: &str| serde_json::json!({ "source": { "kind": "custom", "sha256": sha, "name": "a.wav" } });
        let earlier: DeadlockHitsoundConfig =
            serde_json::from_value(serde_json::json!({ "kill": slot("k"), "death": slot("d") }))
                .unwrap();
        assert_eq!(earlier.last_hit, earlier.kill);
        assert_eq!(earlier.teammate_death, earlier.death);
        assert!(earlier.soul_deny.is_stock());
        let mut later = earlier.clone();
        later.last_hit = DeadlockHitsoundSlot::default();
        let saved = serde_json::to_value(&later).unwrap();
        assert_eq!(
            serde_json::from_value::<DeadlockHitsoundConfig>(saved).unwrap(),
            later
        );

        // Legacy saved preset sources deserialize cleanly as Stock.
        let legacy: DeadlockHitsoundSource =
            serde_json::from_str(r#"{"kind":"preset","id":"crisp-tick"}"#).unwrap();
        assert_eq!(legacy, DeadlockHitsoundSource::Stock);

        std::fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn a_sound_from_a_mod_keeps_its_clips_and_a_trim_never_empties_one() {
        let data_dir = crate::test_temp_dir();
        let vpk = {
            let clip = |ms| {
                let samples = test_sine_wave(900.0, ms);
                process_hitsound_samples(&samples, 0, None, 0, 100).unwrap()
            };
            let clips = vec![clip(300), clip(40), clip(500)];
            build_hitsound_vpk(&[(DeadlockHitsoundSlotKind::Body, clips)]).unwrap()
        };
        let clips = mod_clips(&vpk, DeadlockHitsoundSlotKind::Body).unwrap();
        assert!(deadlock_mod_clip_wav(&clips[0])
            .unwrap()
            .starts_with(b"RIFF"));
        assert!(import_mod_clips_in(&data_dir, "None", &[]).is_err());
        let asset = import_mod_clips_in(&data_dir, "Trooper/Creep Killsound", &clips).unwrap();
        assert_eq!(asset.name, "Trooper/Creep Killsound");
        assert_eq!(asset.more.len(), 2);

        let config = DeadlockHitsoundConfig {
            soul_deny: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Custom {
                    sha256: asset.sha256,
                    name: asset.name,
                    more: asset.more,
                    from: Some("gamebanana:1:pak01_dir.vpk".into()),
                },
                trim_start_ms: 100,
                trim_end_ms: Some(200),
                ..Default::default()
            },
            ..Default::default()
        };
        let pack = build_hitsound_pack_bytes_in(&data_dir, &config)
            .unwrap()
            .unwrap();
        let built = mod_clips(&pack, DeadlockHitsoundSlotKind::SoulDeny).unwrap();
        let lengths: Vec<u32> = built
            .iter()
            .map(|clip| {
                let samples = decode_vsnd_to_mono_44100(clip).unwrap();
                samples_duration_ms(samples.len(), DEADLOCK_SAMPLE_RATE)
            })
            .collect();
        assert_eq!(lengths, [100, 40, 300]);

        std::fs::remove_dir_all(data_dir).unwrap();
    }
}
