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
    decode_cached_mono_wav, encode_mono_44100_wav, encode_pcm16_mono_wav, process_hitsound_samples,
    samples_duration_ms, DeadlockHitsoundSlotKind, DEADLOCK_SAMPLE_RATE, DEFAULT_WAVEFORM_BUCKETS,
    MAX_GAIN_DB, MAX_PITCH_PCT, MIN_GAIN_DB, MIN_PITCH_PCT,
};

pub const EXECS_DEADLOCK_HITSOUNDS_MOD_ID: &str = "execs-deadlock-hitsounds";
pub const EXECS_DEADLOCK_HITSOUNDS_TITLE: &str = "execs Custom Sounds";
pub const EXECS_DEADLOCK_HITSOUNDS_FILE_NAME: &str = "execs-custom-sounds.vpk";

const MAX_CUSTOM_AUDIO_NAME_BYTES: usize = 160;
const MAX_CACHED_WAV_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockHitsoundSource {
    #[default]
    Stock,
    Custom {
        sha256: String,
        name: String,
    },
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
            },
            #[serde(other)]
            LegacyOther,
        }
        match RawSource::deserialize(deserializer)? {
            RawSource::Custom { sha256, name } => Ok(Self::Custom { sha256, name }),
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
#[serde(rename_all = "camelCase")]
pub struct DeadlockHitsoundConfig {
    #[serde(default)]
    pub body: DeadlockHitsoundSlot,
    #[serde(default)]
    pub headshot: DeadlockHitsoundSlot,
    #[serde(default)]
    pub kill: DeadlockHitsoundSlot,
    #[serde(default)]
    pub death: DeadlockHitsoundSlot,
    #[serde(default)]
    pub heavy_melee: DeadlockHitsoundSlot,
    #[serde(default)]
    pub parry: DeadlockHitsoundSlot,
    #[serde(default)]
    pub soul_orb: DeadlockHitsoundSlot,
}

impl DeadlockHitsoundConfig {
    pub fn all_slots(&self) -> [(DeadlockHitsoundSlotKind, &DeadlockHitsoundSlot); 7] {
        [
            (DeadlockHitsoundSlotKind::Body, &self.body),
            (DeadlockHitsoundSlotKind::Headshot, &self.headshot),
            (DeadlockHitsoundSlotKind::Kill, &self.kill),
            (DeadlockHitsoundSlotKind::Death, &self.death),
            (DeadlockHitsoundSlotKind::HeavyMelee, &self.heavy_melee),
            (DeadlockHitsoundSlotKind::Parry, &self.parry),
            (DeadlockHitsoundSlotKind::SoulOrb, &self.soul_orb),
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
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("custom.wav")
        .trim();
    let mut cleaned = String::new();
    for ch in base.chars().filter(|ch| !ch.is_control()) {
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
        DeadlockHitsoundSource::Custom { sha256, name } => {
            if !is_valid_sha256_hex(sha256) {
                return Err(ProfileError::Io("Invalid sound audio blob hash.".into()));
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
    let wav = encode_mono_44100_wav(&samples);
    let sha = sha256_hex(&wav);
    let blobs_dir = deadlock_blobs_dir(data_dir);
    let dest = audio_blob_path(data_dir, &sha)?;
    if !dest.exists() {
        write_atomic_within(&blobs_dir, &dest, &wav)
            .map_err(|err| ProfileError::Io(err.to_string()))?;
    }
    let waveform = waveform_for_samples(&samples);
    Ok(DeadlockHitsoundAssetInfo {
        sha256: sha,
        name: sanitize_audio_display_name(file_name),
        waveform,
    })
}

fn load_source_samples_in(
    data_dir: &Path,
    source: &DeadlockHitsoundSource,
) -> Result<Option<Vec<f32>>, ProfileError> {
    match source {
        DeadlockHitsoundSource::Stock => Ok(None),
        DeadlockHitsoundSource::Custom { sha256, .. } => {
            let blobs_dir = deadlock_blobs_dir(data_dir);
            let path = audio_blob_path(data_dir, sha256)?;
            validate_file_within(&blobs_dir, &path)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            let wav = read_small_file_bounded(&path, MAX_CACHED_WAV_BYTES)
                .map_err(|err| ProfileError::Io(err.to_string()))?;
            let samples = decode_cached_mono_wav(&wav)?;
            Ok(Some(samples))
        }
    }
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
    Ok(Some(encode_pcm16_mono_wav(&pcm, DEADLOCK_SAMPLE_RATE)))
}

/// Compile all active (non-Stock) slots in `config` into a ready-to-mount
/// Source 2 Deadlock addon `.vpk`. Returns `Ok(None)` if every slot is Stock.
pub fn build_hitsound_pack_bytes_in(
    data_dir: &Path,
    config: &DeadlockHitsoundConfig,
) -> Result<Option<Vec<u8>>, ProfileError> {
    validate_hitsound_config(config)?;
    let mut rendered: Vec<(DeadlockHitsoundSlotKind, Vec<i16>)> = Vec::new();
    for (kind, slot) in config.all_slots() {
        let Some(samples) = load_source_samples_in(data_dir, &slot.source)? else {
            continue;
        };
        let pcm = process_hitsound_samples(
            &samples,
            slot.trim_start_ms,
            slot.trim_end_ms,
            slot.gain_db,
            slot.pitch_pct,
        )?;
        rendered.push((kind, pcm));
    }

    Ok(build_hitsound_vpk(&rendered))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::vsnd::{
        test_sine_wave, BODY_HIT_PATHS, DEATH_PATHS, HEAVY_MELEE_PATHS, PARRY_PATHS,
    };
    use crate::vpk::read_vpk_dir_bytes;

    #[test]
    fn imports_audio_blob_inspects_waveform_renders_preview_and_packs_vpk() {
        let data_dir = crate::test_temp_dir();
        let raw_wav = encode_mono_44100_wav(&test_sine_wave(1100.0, 140));

        let asset = import_hitsound_audio_in(&data_dir, "my-ding.wav", &raw_wav).unwrap();
        assert_eq!(asset.name, "my-ding.wav");
        assert!(asset.waveform.duration_ms >= 135);
        assert_eq!(asset.waveform.peaks.len(), DEFAULT_WAVEFORM_BUCKETS);

        let custom_slot = DeadlockHitsoundSlot {
            source: DeadlockHitsoundSource::Custom {
                sha256: asset.sha256.clone(),
                name: asset.name.clone(),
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

        // Legacy saved preset sources deserialize cleanly as Stock.
        let legacy: DeadlockHitsoundSource =
            serde_json::from_str(r#"{"kind":"preset","id":"crisp-tick"}"#).unwrap();
        assert_eq!(legacy, DeadlockHitsoundSource::Stock);

        std::fs::remove_dir_all(data_dir).unwrap();
    }
}
