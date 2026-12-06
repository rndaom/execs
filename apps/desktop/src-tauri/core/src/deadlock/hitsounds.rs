//! Deadlock hitsound profile configuration, content-addressed audio blob
//! storage, waveform inspection, preview rendering, and managed addon pack
//! compilation.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::hash::{read_small_file_bounded, sha256_hex, validate_file_within, write_atomic_within};
use crate::hitsound::HITSOUND_MAX_BYTES;
use crate::profile::ProfileError;

use super::deadlock_blobs_dir;
use super::vsnd::{
    auto_trim_bounds_ms, build_hitsound_vpk, compute_waveform_peaks, decode_audio_to_mono_44100,
    decode_cached_mono_wav, encode_mono_44100_wav, encode_pcm16_mono_wav, is_valid_builtin_preset,
    process_hitsound_samples, samples_duration_ms, synth_builtin_preset, DEADLOCK_SAMPLE_RATE,
    DEFAULT_WAVEFORM_BUCKETS, MAX_GAIN_DB, MAX_PITCH_PCT, MIN_GAIN_DB, MIN_PITCH_PCT,
};

pub const EXECS_DEADLOCK_HITSOUNDS_MOD_ID: &str = "execs-deadlock-hitsounds";
pub const EXECS_DEADLOCK_HITSOUNDS_TITLE: &str = "execs Hitsounds";
pub const EXECS_DEADLOCK_HITSOUNDS_FILE_NAME: &str = "execs-hitsounds.vpk";

const MAX_CUSTOM_AUDIO_NAME_BYTES: usize = 160;
const MAX_CACHED_WAV_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DeadlockHitsoundSource {
    #[default]
    Stock,
    Preset {
        id: String,
    },
    Custom {
        sha256: String,
        name: String,
    },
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
}

impl DeadlockHitsoundConfig {
    pub fn is_all_stock(&self) -> bool {
        self.body.is_stock() && self.headshot.is_stock() && self.kill.is_stock()
    }

    pub fn custom_slot_count(&self) -> usize {
        usize::from(!self.body.is_stock())
            + usize::from(!self.headshot.is_stock())
            + usize::from(!self.kill.is_stock())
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
        return Err(ProfileError::Io("Invalid hitsound audio blob hash.".into()));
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
            "Hitsound volume must be between {MIN_GAIN_DB} dB and +{MAX_GAIN_DB} dB."
        )));
    }
    if !(MIN_PITCH_PCT..=MAX_PITCH_PCT).contains(&slot.pitch_pct) {
        return Err(ProfileError::Io(format!(
            "Hitsound pitch must be between {MIN_PITCH_PCT}% and {MAX_PITCH_PCT}%."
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
        DeadlockHitsoundSource::Preset { id } => {
            if !is_valid_builtin_preset(id) {
                return Err(ProfileError::Io(format!(
                    "Unknown built-in Deadlock hitsound preset '{id}'."
                )));
            }
            Ok(())
        }
        DeadlockHitsoundSource::Custom { sha256, name } => {
            if !is_valid_sha256_hex(sha256) {
                return Err(ProfileError::Io("Invalid hitsound audio blob hash.".into()));
            }
            if name.trim().is_empty() || name.len() > MAX_CUSTOM_AUDIO_NAME_BYTES {
                return Err(ProfileError::Io(
                    "Hitsound audio file name is invalid.".into(),
                ));
            }
            Ok(())
        }
    }
}

pub fn validate_hitsound_config(config: &DeadlockHitsoundConfig) -> Result<(), ProfileError> {
    validate_hitsound_slot(&config.body)?;
    validate_hitsound_slot(&config.headshot)?;
    validate_hitsound_slot(&config.kill)?;
    Ok(())
}

/// Decode a user-picked `.wav`/`.mp3`/`.ogg` audio clip, normalize it to
/// 44.1 kHz mono 16-bit PCM WAV in `<data dir>/deadlock/blobs/audio-<sha>.wav`,
/// and return its hash and waveform metrics.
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
        DeadlockHitsoundSource::Preset { id } => {
            synth_builtin_preset(id).map(Some).ok_or_else(|| {
                ProfileError::Io(format!("Unknown built-in Deadlock hitsound preset '{id}'."))
            })
        }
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

/// Inspect waveform peaks and suggested auto-trim bounds for a preset or
/// imported custom audio blob.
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
    let render_slot = |slot: &DeadlockHitsoundSlot| -> Result<Option<Vec<i16>>, ProfileError> {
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
        Ok(Some(pcm))
    };

    let body = render_slot(&config.body)?;
    let headshot = render_slot(&config.headshot)?;
    let kill = render_slot(&config.kill)?;

    Ok(build_hitsound_vpk(
        body.as_deref(),
        headshot.as_deref(),
        kill.as_deref(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::vsnd::{BODY_HIT_PATHS, HEADSHOT_HIT_PATHS, KILL_HIT_PATHS};
    use crate::vpk::read_vpk_dir_bytes;

    #[test]
    fn imports_audio_blob_inspects_waveform_renders_preview_and_packs_vpk() {
        let data_dir = crate::test_temp_dir();
        let raw_samples = synth_builtin_preset("bell-ping").unwrap();
        let raw_wav = encode_mono_44100_wav(&raw_samples);

        let asset = import_hitsound_audio_in(&data_dir, "my-ding.wav", &raw_wav).unwrap();
        assert_eq!(asset.name, "my-ding.wav");
        assert!(asset.waveform.duration_ms >= 135);
        assert_eq!(asset.waveform.peaks.len(), DEFAULT_WAVEFORM_BUCKETS);

        let config = DeadlockHitsoundConfig {
            body: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Preset {
                    id: "crisp-tick".into(),
                },
                trim_start_ms: 0,
                trim_end_ms: None,
                gain_db: 3,
                pitch_pct: 110,
            },
            headshot: DeadlockHitsoundSlot {
                source: DeadlockHitsoundSource::Custom {
                    sha256: asset.sha256.clone(),
                    name: asset.name.clone(),
                },
                trim_start_ms: 0,
                trim_end_ms: Some(120),
                gain_db: 0,
                pitch_pct: 100,
            },
            kill: DeadlockHitsoundSlot::default(),
        };

        let preview = render_hitsound_preview_wav_in(&data_dir, &config.headshot)
            .unwrap()
            .expect("preview wav");
        assert!(preview.starts_with(b"RIFF"));

        let vpk_bytes = build_hitsound_pack_bytes_in(&data_dir, &config)
            .unwrap()
            .expect("vpk bytes");
        let archive = read_vpk_dir_bytes(&vpk_bytes).unwrap();
        for p in BODY_HIT_PATHS {
            assert!(archive.files.contains_key(p));
        }
        for p in HEADSHOT_HIT_PATHS {
            assert!(archive.files.contains_key(p));
        }
        for p in KILL_HIT_PATHS {
            assert!(!archive.files.contains_key(p));
        }

        std::fs::remove_dir_all(data_dir).unwrap();
    }
}
