//! Source 2 `.vsnd_c` v5 encoder, audio DSP (trim, pitch, gain, auto-trim,
//! waveform peaks), original synthesized presets, and Deadlock hitsound `.vpk`
//! pack builder.
//!
//! Deadlock plays six variants per combat hit indicator:
//! - Body hit: `sounds/hit_indicators/damage_send_default_01..06.vsnd_c`
//! - Headshot: `sounds/hit_indicators/damage_send_crit_01..06.vsnd_c`
//! - Kill:     `sounds/hit_indicators/damage_send_lethal_01..06.vsnd_c`
//!
//! Each `.vsnd_c` is encoded as a canonical Source 2 Resource v12 / Sound v5
//! file with an uncompressed binary KV3 v5 `CTRL` block (`CVoiceContainerDefault`
//! with `m_nFormat = "PCM16"`) followed by raw 44.1 kHz mono 16-bit little-endian
//! PCM samples.

use std::collections::BTreeMap;
use std::f32::consts::PI;

use serde::{Deserialize, Serialize};

use crate::audio_decode::decode_to_wav;
use crate::hitsound::{encode_pcm16, inspect_wav, prepare_hitsound_wav, HITSOUND_MAX_BYTES};
use crate::profile::ProfileError;
use crate::vpk::write_vpk_v2;

pub const DEADLOCK_SAMPLE_RATE: u32 = 44_100;
pub const MIN_TRIM_DURATION_MS: u32 = 10;
pub const MAX_HITSOUND_OUTPUT_MS: u32 = 5_000;
pub const MIN_GAIN_DB: i8 = -18;
pub const MAX_GAIN_DB: i8 = 12;
pub const MIN_PITCH_PCT: u16 = 50;
pub const MAX_PITCH_PCT: u16 = 200;
pub const DEFAULT_WAVEFORM_BUCKETS: usize = 120;

const RESOURCE_HEADER_VERSION: u16 = 12;
const VSND_RESOURCE_VERSION: u16 = 5;
const KV3_MAGIC_V5: [u8; 4] = [0x05, b'3', b'V', b'K'];
/// `KV3_FORMAT_GENERIC` (`{7412167C-06E9-4698-AFF2-E63EB59037E7}`).
const KV3_FORMAT_GENERIC_GUID: [u8; 16] = [
    0x7c, 0x16, 0x12, 0x74, 0xe9, 0x06, 0x98, 0x46, 0xaf, 0xf2, 0xe6, 0x3e, 0xb5, 0x90, 0x37, 0xe7,
];
const KV3_END_MARKER: u32 = 0xFF_EE_DD_00;

// KV3 binary node types (ValveResourceFormat BinaryKV3.NodeType).
const KV3_TYPE_DOUBLE: u8 = 5;
const KV3_TYPE_STRING: u8 = 6;
const KV3_TYPE_BINARY_BLOB: u8 = 7;
const KV3_TYPE_ARRAY: u8 = 8;
const KV3_TYPE_OBJECT: u8 = 9;
const KV3_TYPE_INT32: u8 = 11;
const KV3_TYPE_UINT32: u8 = 12;
const KV3_TYPE_INT64_ZERO: u8 = 15;

pub const BODY_HIT_PATHS: [&str; 6] = [
    "sounds/hit_indicators/damage_send_default_01.vsnd_c",
    "sounds/hit_indicators/damage_send_default_02.vsnd_c",
    "sounds/hit_indicators/damage_send_default_03.vsnd_c",
    "sounds/hit_indicators/damage_send_default_04.vsnd_c",
    "sounds/hit_indicators/damage_send_default_05.vsnd_c",
    "sounds/hit_indicators/damage_send_default_06.vsnd_c",
];

pub const HEADSHOT_HIT_PATHS: [&str; 6] = [
    "sounds/hit_indicators/damage_send_crit_01.vsnd_c",
    "sounds/hit_indicators/damage_send_crit_02.vsnd_c",
    "sounds/hit_indicators/damage_send_crit_03.vsnd_c",
    "sounds/hit_indicators/damage_send_crit_04.vsnd_c",
    "sounds/hit_indicators/damage_send_crit_05.vsnd_c",
    "sounds/hit_indicators/damage_send_crit_06.vsnd_c",
];

pub const KILL_HIT_PATHS: [&str; 6] = [
    "sounds/hit_indicators/damage_send_lethal_01.vsnd_c",
    "sounds/hit_indicators/damage_send_lethal_02.vsnd_c",
    "sounds/hit_indicators/damage_send_lethal_03.vsnd_c",
    "sounds/hit_indicators/damage_send_lethal_04.vsnd_c",
    "sounds/hit_indicators/damage_send_lethal_05.vsnd_c",
    "sounds/hit_indicators/damage_send_lethal_06.vsnd_c",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlockHitsoundSlotKind {
    Body,
    Headshot,
    Kill,
}

impl DeadlockHitsoundSlotKind {
    pub fn target_paths(self) -> &'static [&'static str; 6] {
        match self {
            Self::Body => &BODY_HIT_PATHS,
            Self::Headshot => &HEADSHOT_HIT_PATHS,
            Self::Kill => &KILL_HIT_PATHS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinHitsoundPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub detail: &'static str,
}

pub const BUILTIN_PRESETS: &[BuiltinHitsoundPreset] = &[
    BuiltinHitsoundPreset {
        id: "crisp-tick",
        label: "Crisp tick",
        detail: "Short dry tick for rapid fire.",
    },
    BuiltinHitsoundPreset {
        id: "soft-pop",
        label: "Soft pop",
        detail: "Warm rounded pop with quick decay.",
    },
    BuiltinHitsoundPreset {
        id: "bell-ping",
        label: "Bell ping",
        detail: "Bright metallic ping.",
    },
    BuiltinHitsoundPreset {
        id: "glass-chime",
        label: "Glass chime",
        detail: "High crystalline chime for headshots.",
    },
    BuiltinHitsoundPreset {
        id: "heavy-thud",
        label: "Heavy thud",
        detail: "Deep punchy low-end hit for kills.",
    },
    BuiltinHitsoundPreset {
        id: "sharp-snap",
        label: "Sharp snap",
        detail: "Tight dual-transient snap.",
    },
];

pub fn is_valid_builtin_preset(id: &str) -> bool {
    BUILTIN_PRESETS.iter().any(|p| p.id == id)
}

/// Generate a deterministic 44.1 kHz mono floating-point waveform (`-1.0..=1.0`)
/// for one of the built-in original presets.
pub fn synth_builtin_preset(id: &str) -> Option<Vec<f32>> {
    let sr = DEADLOCK_SAMPLE_RATE as f32;
    match id {
        "crisp-tick" => {
            let len = (sr * 0.040) as usize;
            let mut out = Vec::with_capacity(len);
            for i in 0..len {
                let t = i as f32 / sr;
                let attack = (t / 0.0012).min(1.0);
                let env = attack * (-t * 95.0).exp();
                let s = 0.65 * (2.0 * PI * 1880.0 * t).sin() + 0.35 * (2.0 * PI * 3620.0 * t).sin();
                out.push((s * env * 0.85).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        "soft-pop" => {
            let len = (sr * 0.055) as usize;
            let mut out = Vec::with_capacity(len);
            let mut phase = 0.0f32;
            for i in 0..len {
                let t = i as f32 / sr;
                let freq = 240.0 + 380.0 * (-t * 65.0).exp();
                phase += 2.0 * PI * freq / sr;
                let attack = (t / 0.002).min(1.0);
                let env = attack * (-t * 58.0).exp();
                out.push((phase.sin() * env * 0.88).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        "bell-ping" => {
            let len = (sr * 0.145) as usize;
            let mut out = Vec::with_capacity(len);
            for i in 0..len {
                let t = i as f32 / sr;
                let attack = (t / 0.0015).min(1.0);
                let env1 = attack * (-t * 24.0).exp();
                let env2 = attack * (-t * 42.0).exp();
                let s = 0.58 * (2.0 * PI * 1568.0 * t).sin() * env1
                    + 0.28 * (2.0 * PI * 3136.0 * t).sin() * env2
                    + 0.14 * (2.0 * PI * 4704.0 * t).sin() * env2;
                out.push((s * 0.85).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        "glass-chime" => {
            let len = (sr * 0.165) as usize;
            let mut out = Vec::with_capacity(len);
            for i in 0..len {
                let t = i as f32 / sr;
                let attack = (t / 0.0012).min(1.0);
                let env1 = attack * (-t * 20.0).exp();
                let env2 = attack * (-t * 36.0).exp();
                let s = 0.52 * (2.0 * PI * 2349.3 * t).sin() * env1
                    + 0.30 * (2.0 * PI * 3520.0 * t).sin() * env2
                    + 0.18 * (2.0 * PI * 5274.0 * t).sin() * env2;
                out.push((s * 0.84).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        "heavy-thud" => {
            let len = (sr * 0.130) as usize;
            let mut out = Vec::with_capacity(len);
            let mut phase = 0.0f32;
            for i in 0..len {
                let t = i as f32 / sr;
                let freq = 62.0 + 150.0 * (-t * 48.0).exp();
                phase += 2.0 * PI * freq / sr;
                let attack = (t / 0.002).min(1.0);
                let body = phase.sin() * attack * (-t * 22.0).exp();
                let click = (2.0 * PI * 980.0 * t).sin() * attack * (-t * 140.0).exp();
                out.push(((0.78 * body + 0.28 * click) * 0.90).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        "sharp-snap" => {
            let len = (sr * 0.052) as usize;
            let mut out = Vec::with_capacity(len);
            let mut lfsr = 0x5A3Cu32;
            for i in 0..len {
                let t = i as f32 / sr;
                let attack = (t / 0.0008).min(1.0);
                let env = attack * (-t * 78.0).exp();
                let noise_env = attack * (-t * 220.0).exp();
                // Deterministic pseudo-noise burst for transient snap.
                lfsr ^= lfsr << 13;
                lfsr ^= lfsr >> 17;
                lfsr ^= lfsr << 5;
                let noise = ((lfsr & 0xFFFF) as f32 / 32768.0) - 1.0;
                let tone =
                    0.55 * (2.0 * PI * 2450.0 * t).sin() + 0.30 * (2.0 * PI * 4900.0 * t).sin();
                out.push(((tone * env + 0.25 * noise * noise_env) * 0.85).clamp(-1.0, 1.0));
            }
            Some(out)
        }
        _ => None,
    }
}

fn looks_like_mp3(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
}

fn looks_like_ogg(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS")
}

/// Decode a WAV, MP3, or Ogg Vorbis upload into normalized 44.1 kHz mono `f32`
/// samples (`-1.0..=1.0`).
pub fn decode_audio_to_mono_44100(bytes: &[u8], file_name: &str) -> Result<Vec<f32>, ProfileError> {
    if bytes.is_empty() {
        return Err(ProfileError::Io("That audio file is empty.".into()));
    }
    if bytes.len() > HITSOUND_MAX_BYTES {
        return Err(ProfileError::Io(
            "Audio files must be 8 MB or smaller.".into(),
        ));
    }

    let ext = file_name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();

    let wav_bytes = if ext == "mp3" || (ext != "wav" && looks_like_mp3(bytes)) {
        decode_to_wav(bytes, "mp3").map_err(ProfileError::Io)?
    } else if ext == "ogg" || ext == "oga" || (ext != "wav" && looks_like_ogg(bytes)) {
        decode_to_wav(bytes, "ogg").map_err(ProfileError::Io)?
    } else {
        bytes.to_vec()
    };

    let (clean_wav, info) = prepare_hitsound_wav(&wav_bytes).map_err(ProfileError::Io)?;
    let mono = decode_clean_pcm16_wav_to_mono(&clean_wav, info.channels as usize)?;
    if mono.is_empty() {
        return Err(ProfileError::Io("That audio clip has no samples.".into()));
    }
    let resampled = if info.sample_rate == DEADLOCK_SAMPLE_RATE {
        mono
    } else {
        resample_linear(&mono, info.sample_rate as f64 / DEADLOCK_SAMPLE_RATE as f64)
    };
    if resampled.is_empty() {
        return Err(ProfileError::Io("That audio clip is too short.".into()));
    }
    Ok(resampled)
}

/// Decode a canonical 44.1 kHz mono 16-bit PCM WAV stored in the Deadlock blob
/// cache back to `f32` samples.
pub fn decode_cached_mono_wav(wav_bytes: &[u8]) -> Result<Vec<f32>, ProfileError> {
    let info = inspect_wav(wav_bytes).map_err(ProfileError::Io)?;
    if info.bits_per_sample != 16 || info.format_tag != 1 {
        return Err(ProfileError::Io(
            "Cached hitsound blob is not 16-bit PCM WAV.".into(),
        ));
    }
    let mono = decode_clean_pcm16_wav_to_mono(wav_bytes, info.channels as usize)?;
    if info.sample_rate == DEADLOCK_SAMPLE_RATE {
        Ok(mono)
    } else {
        Ok(resample_linear(
            &mono,
            info.sample_rate as f64 / DEADLOCK_SAMPLE_RATE as f64,
        ))
    }
}

pub fn encode_mono_44100_wav(samples: &[f32]) -> Vec<u8> {
    encode_pcm16(&[samples.to_vec()], DEADLOCK_SAMPLE_RATE)
}

pub fn encode_pcm16_mono_wav(pcm: &[i16], sample_rate: u32) -> Vec<u8> {
    let floats: Vec<f32> = pcm.iter().map(|&s| f32::from(s) / 32768.0).collect();
    encode_pcm16(&[floats], sample_rate)
}

fn decode_clean_pcm16_wav_to_mono(
    wav_bytes: &[u8],
    channels: usize,
) -> Result<Vec<f32>, ProfileError> {
    if !(1..=2).contains(&channels) {
        return Err(ProfileError::Io("Use a mono or stereo audio clip.".into()));
    }
    let data = find_wav_data_chunk(wav_bytes)
        .ok_or_else(|| ProfileError::Io("That WAV has no audio data.".into()))?;
    let frame_bytes = channels * 2;
    let frame_count = data.len() / frame_bytes;
    let mut mono = Vec::with_capacity(frame_count);
    for frame in data.chunks_exact(frame_bytes) {
        if channels == 1 {
            let s = i16::from_le_bytes([frame[0], frame[1]]);
            mono.push(f32::from(s) / 32768.0);
        } else {
            let l = f32::from(i16::from_le_bytes([frame[0], frame[1]])) / 32768.0;
            let r = f32::from(i16::from_le_bytes([frame[2], frame[3]])) / 32768.0;
            mono.push((l + r) * 0.5);
        }
    }
    Ok(mono)
}

fn find_wav_data_chunk(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut at = 12usize;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let len = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().ok()?) as usize;
        let start = at + 8;
        let end = start.checked_add(len)?;
        if end > bytes.len() {
            return None;
        }
        if id == b"data" {
            return Some(&bytes[start..end]);
        }
        at = end.checked_add(len & 1)?;
    }
    None
}

fn resample_linear(samples: &[f32], ratio: f64) -> Vec<f32> {
    if samples.is_empty() || !ratio.is_finite() || ratio <= 0.0 {
        return Vec::new();
    }
    let out_len = ((samples.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    let last = samples.len() - 1;
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos.floor() as usize).min(last);
        let next = (idx + 1).min(last);
        let frac = (pos - idx as f64) as f32;
        out.push(samples[idx] * (1.0 - frac) + samples[next] * frac);
    }
    out
}

pub fn samples_duration_ms(sample_count: usize, sample_rate: u32) -> u32 {
    if sample_rate == 0 {
        return 0;
    }
    ((sample_count as u64 * 1000) / u64::from(sample_rate)) as u32
}

/// Detect leading and trailing silence bounds (in ms) using a `-36 dB`
/// threshold relative to peak amplitude, with small lead-in/tail padding.
pub fn auto_trim_bounds_ms(samples: &[f32], sample_rate: u32) -> (u32, u32) {
    let total_ms = samples_duration_ms(samples.len(), sample_rate);
    if samples.is_empty() || total_ms <= MIN_TRIM_DURATION_MS {
        return (0, total_ms);
    }
    let peak = samples.iter().fold(0.0f32, |acc, &s| acc.max(s.abs()));
    if peak < 1e-4 {
        return (0, total_ms);
    }
    let threshold = (peak * 0.0158).max(0.004);
    let first = samples.iter().position(|&s| s.abs() >= threshold);
    let last = samples.iter().rposition(|&s| s.abs() >= threshold);
    let (Some(first), Some(last)) = (first, last) else {
        return (0, total_ms);
    };
    let lead_pad = (sample_rate as usize * 2) / 1000;
    let tail_pad = (sample_rate as usize * 10) / 1000;
    let start_idx = first.saturating_sub(lead_pad);
    let end_idx = (last + 1 + tail_pad).min(samples.len());
    let start_ms = samples_duration_ms(start_idx, sample_rate);
    let mut end_ms = samples_duration_ms(end_idx, sample_rate).min(total_ms);
    if end_ms.saturating_sub(start_ms) < MIN_TRIM_DURATION_MS {
        end_ms = (start_ms + MIN_TRIM_DURATION_MS).min(total_ms);
    }
    (start_ms, end_ms)
}

/// Compute `buckets` normalized peak amplitudes (`0..=100`) for waveform UI display.
pub fn compute_waveform_peaks(samples: &[f32], buckets: usize) -> Vec<u8> {
    if samples.is_empty() || buckets == 0 {
        return vec![0; buckets];
    }
    let overall_peak = samples
        .iter()
        .fold(0.0f32, |acc, &s| acc.max(s.abs()))
        .max(1e-4);
    let mut out = Vec::with_capacity(buckets);
    for b in 0..buckets {
        let start = (b * samples.len()) / buckets;
        let end = (((b + 1) * samples.len()) / buckets)
            .max(start + 1)
            .min(samples.len());
        let local_peak = samples[start..end]
            .iter()
            .fold(0.0f32, |acc, &s| acc.max(s.abs()));
        let pct = ((local_peak / overall_peak) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u8;
        out.push(pct);
    }
    out
}

/// Slice, pitch-shift, fade, gain-adjust, soft-limit, and quantize mono 44.1 kHz
/// samples into 16-bit PCM ready for `.vsnd_c` encoding and preview playback.
pub fn process_hitsound_samples(
    samples: &[f32],
    trim_start_ms: u32,
    trim_end_ms: Option<u32>,
    gain_db: i8,
    pitch_pct: u16,
) -> Result<Vec<i16>, ProfileError> {
    if samples.is_empty() {
        return Err(ProfileError::Io("That hitsound clip has no audio.".into()));
    }
    if !(MIN_GAIN_DB..=MAX_GAIN_DB).contains(&gain_db) {
        return Err(ProfileError::Io(format!(
            "Hitsound volume must be between {MIN_GAIN_DB} dB and +{MAX_GAIN_DB} dB."
        )));
    }
    if !(MIN_PITCH_PCT..=MAX_PITCH_PCT).contains(&pitch_pct) {
        return Err(ProfileError::Io(format!(
            "Hitsound pitch must be between {MIN_PITCH_PCT}% and {MAX_PITCH_PCT}%."
        )));
    }

    let sr = DEADLOCK_SAMPLE_RATE as u64;
    let total_len = samples.len();
    let start_idx = ((u64::from(trim_start_ms) * sr) / 1000) as usize;
    let end_idx = match trim_end_ms {
        Some(end_ms) => ((u64::from(end_ms) * sr) / 1000).min(total_len as u64) as usize,
        None => total_len,
    };
    if start_idx >= end_idx {
        return Err(ProfileError::Io(
            "Trim start must be earlier than trim end.".into(),
        ));
    }
    let slice = &samples[start_idx..end_idx];
    let min_samples = ((u64::from(MIN_TRIM_DURATION_MS) * sr) / 1000) as usize;
    if slice.len() < min_samples {
        return Err(ProfileError::Io(format!(
            "Trimmed clip must be at least {MIN_TRIM_DURATION_MS} ms long."
        )));
    }

    let mut processed = if pitch_pct == 100 {
        slice.to_vec()
    } else {
        resample_linear(slice, f64::from(pitch_pct) / 100.0)
    };

    let max_samples = ((u64::from(MAX_HITSOUND_OUTPUT_MS) * sr) / 1000) as usize;
    if processed.len() > max_samples {
        processed.truncate(max_samples);
    }

    // Apply short fade-in (1.5 ms) and fade-out (4 ms) to prevent trim-edge clicks.
    let fade_in = ((sr * 3) / 2000).min((processed.len() / 4) as u64) as usize;
    for (i, sample) in processed.iter_mut().take(fade_in).enumerate() {
        *sample *= (i as f32) / (fade_in as f32);
    }
    let fade_out = ((sr * 4) / 1000).min((processed.len() / 4) as u64) as usize;
    let len = processed.len();
    for i in 0..fade_out {
        let factor = ((fade_out - 1 - i) as f32) / (fade_out as f32);
        processed[len - fade_out + i] *= factor;
    }

    let gain = 10.0f32.powf(f32::from(gain_db) / 20.0);
    let mut pcm = Vec::with_capacity(processed.len());
    for s in processed {
        let boosted = s * gain;
        let limited = if boosted.abs() > 0.95 {
            boosted.signum() * (0.95 + 0.05 * ((boosted.abs() - 0.95) / 0.05).tanh())
        } else {
            boosted
        };
        let q = (limited.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        pcm.push(q);
    }
    Ok(pcm)
}

/// Encode raw 16-bit mono PCM samples into a canonical Source 2 Resource v12 /
/// Sound v5 `.vsnd_c` file using uncompressed KV3 v5 `CTRL` metadata.
pub fn encode_vsnd_v5_pcm16(pcm: &[i16], sample_rate: u32) -> Vec<u8> {
    let streaming_size = (pcm.len() * 2) as u32;
    let sample_count = pcm.len() as u32;
    let duration = (pcm.len() as f64) / f64::from(sample_rate.max(1));

    let red2 = serialize_kv3_v5_empty_object();
    let ctrl =
        serialize_kv3_v5_voice_container_pcm16(sample_rate, sample_count, duration, streaming_size);

    // Resource header: 16 bytes + 3 block entries (3 * 12 = 36 bytes) = 52 bytes.
    // Pad header directory to 16-byte alignment (64 bytes), matching Valve's compiler.
    let red2_offset: usize = 64;
    let ctrl_offset: usize = align_up(red2_offset + red2.len(), 16);
    let file_size: usize = ctrl_offset + ctrl.len();

    let mut out = Vec::with_capacity(file_size + streaming_size as usize);
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&RESOURCE_HEADER_VERSION.to_le_bytes());
    out.extend_from_slice(&VSND_RESOURCE_VERSION.to_le_bytes());
    // Block directory offset relative to byte 8: 16 - 8 = 8.
    out.extend_from_slice(&8u32.to_le_bytes());
    out.extend_from_slice(&3u32.to_le_bytes());

    // Block entry 0: RED2 at byte 16 (offset field at byte 20).
    out.extend_from_slice(b"RED2");
    out.extend_from_slice(&((red2_offset - 20) as u32).to_le_bytes());
    out.extend_from_slice(&(red2.len() as u32).to_le_bytes());

    // Block entry 1: DATA (size 0, pointing at ctrl_offset like Valve's v5 compiler) at byte 28 (offset field at byte 32).
    out.extend_from_slice(b"DATA");
    out.extend_from_slice(&((ctrl_offset - 32) as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    // Block entry 2: CTRL at byte 40 (offset field at byte 44).
    out.extend_from_slice(b"CTRL");
    out.extend_from_slice(&((ctrl_offset - 44) as u32).to_le_bytes());
    out.extend_from_slice(&(ctrl.len() as u32).to_le_bytes());

    // Pad to red2_offset (64).
    out.resize(red2_offset, 0);
    out.extend_from_slice(&red2);
    // Pad to ctrl_offset.
    out.resize(ctrl_offset, 0);
    out.extend_from_slice(&ctrl);
    debug_assert_eq!(out.len(), file_size);

    // Append raw streaming PCM16 samples immediately at `file_size`.
    for &sample in pcm {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn align_up(n: usize, align: usize) -> usize {
    (n + (align - 1)) & !(align - 1)
}

fn push_align(buf: &mut Vec<u8>, align: usize) {
    let next = align_up(buf.len(), align);
    buf.resize(next, 0);
}

/// Serialize an uncompressed KV3 v5 empty root object `{}` for the `RED2` block.
fn serialize_kv3_v5_empty_object() -> Vec<u8> {
    let mut b1 = Vec::new();
    let string_bytes_len = 0u32;
    b1.extend_from_slice(&0u32.to_le_bytes()); // string count = 0

    let mut b2 = Vec::new();
    b2.extend_from_slice(&0u32.to_le_bytes()); // object[0] len = 0
    b2.push(KV3_TYPE_OBJECT); // root type = Object
    b2.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

    assemble_kv3_v5_uncompressed(
        string_bytes_len,
        &b1,
        &b2,
        1, // count_types
        1, // count_objects
        0, // count_arrays
        0, // count_array_elements
        1, // count_nodes
        0, // b1_cnt
        0, // b2_cnt
        0, // b4_cnt (excluding string count)
        0, // b8_cnt
        0, // count_blobs
        0, // blobs_bytes
    )
}

/// Serialize Deadlock's exact `CVoiceContainerDefault` KV3 v5 `CTRL` block
/// with `m_nFormat = "PCM16"` and uncompressed buffers.
fn serialize_kv3_v5_voice_container_pcm16(
    sample_rate: u32,
    sample_count: u32,
    duration: f64,
    streaming_size: u32,
) -> Vec<u8> {
    const STRINGS: [&str; 15] = [
        "_class",                 // 0
        "CVoiceContainerDefault", // 1
        "m_vSound",               // 2
        "m_nRate",                // 3
        "m_nFormat",              // 4
        "PCM16",                  // 5
        "m_nChannels",            // 6
        "m_nLoopStart",           // 7
        "m_nSampleCount",         // 8
        "m_flDuration",           // 9
        "m_Sentences",            // 10
        "m_nStreamingSize",       // 11
        "m_nSeekTable",           // 12
        "m_nLoopEnd",             // 13
        "m_encodedHeader",        // 14
    ];

    // Buffer 1: NUL-terminated UTF-8 strings, 4-byte aligned, then string count.
    let mut b1 = Vec::new();
    for s in STRINGS {
        b1.extend_from_slice(s.as_bytes());
        b1.push(0);
    }
    let string_bytes_len = b1.len() as u32;
    push_align(&mut b1, 4);
    b1.extend_from_slice(&(STRINGS.len() as u32).to_le_bytes());

    // Object member counts: root has 2 keys (_class, m_vSound); m_vSound has 11 keys.
    let obj_lens: [u32; 2] = [2, 11];

    // Bytes4 lane (keys + 4-byte values/string ids/array lengths):
    let bytes4: [u32; 22] = [
        0,              // key "_class"
        1,              // str "CVoiceContainerDefault"
        2,              // key "m_vSound"
        3,              // key "m_nRate"
        sample_rate,    // i32 sample_rate
        4,              // key "m_nFormat"
        5,              // str "PCM16"
        6,              // key "m_nChannels"
        1,              // u32 mono
        7,              // key "m_nLoopStart"
        (-1i32) as u32, // i32 -1
        8,              // key "m_nSampleCount"
        sample_count,   // u32 sample_count
        9,              // key "m_flDuration" (value in bytes8)
        10,             // key "m_Sentences"
        0,              // array len 0
        11,             // key "m_nStreamingSize"
        streaming_size, // u32 streaming_size
        12,             // key "m_nSeekTable"
        0,              // array len 0
        13,             // key "m_nLoopEnd" (value is INT64_ZERO)
        14,             // key "m_encodedHeader" (value is 0-byte BinaryBlob)
    ];

    // Bytes8 lane: m_flDuration as IEEE 754 f64.
    let bytes8: [u64; 1] = [duration.to_bits()];

    // Types lane (preorder traversal):
    let types: [u8; 14] = [
        KV3_TYPE_OBJECT,      // root
        KV3_TYPE_STRING,      // _class
        KV3_TYPE_OBJECT,      // m_vSound
        KV3_TYPE_INT32,       // m_nRate
        KV3_TYPE_STRING,      // m_nFormat
        KV3_TYPE_UINT32,      // m_nChannels
        KV3_TYPE_INT32,       // m_nLoopStart
        KV3_TYPE_UINT32,      // m_nSampleCount
        KV3_TYPE_DOUBLE,      // m_flDuration
        KV3_TYPE_ARRAY,       // m_Sentences
        KV3_TYPE_UINT32,      // m_nStreamingSize
        KV3_TYPE_ARRAY,       // m_nSeekTable
        KV3_TYPE_INT64_ZERO,  // m_nLoopEnd
        KV3_TYPE_BINARY_BLOB, // m_encodedHeader
    ];

    // Buffer 2: obj_lens, aligned bytes4, aligned bytes8, types, blob lengths, 0xFFEEDD00.
    let mut b2 = Vec::new();
    for len in obj_lens {
        b2.extend_from_slice(&len.to_le_bytes());
    }
    push_align(&mut b2, 4);
    for v in bytes4 {
        b2.extend_from_slice(&v.to_le_bytes());
    }
    push_align(&mut b2, 8);
    for v in bytes8 {
        b2.extend_from_slice(&v.to_le_bytes());
    }
    b2.extend_from_slice(&types);
    // Single 0-byte binary blob length for `m_encodedHeader`.
    b2.extend_from_slice(&0u32.to_le_bytes());
    b2.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

    assemble_kv3_v5_uncompressed(
        string_bytes_len,
        &b1,
        &b2,
        types.len() as u32,
        obj_lens.len() as u32,
        2,  // count_arrays (m_Sentences, m_nSeekTable)
        2,  // count_array_elements (each empty array counts as 1 allocation slot)
        14, // count_nodes (root + 2 + 11)
        0,  // b1_cnt
        0,  // b2_cnt
        bytes4.len() as u32,
        bytes8.len() as u32,
        1, // count_blobs (m_encodedHeader)
        0, // blobs_bytes
    )
}

#[allow(clippy::too_many_arguments)]
fn assemble_kv3_v5_uncompressed(
    string_bytes_len: u32,
    b1: &[u8],
    b2: &[u8],
    count_types: u32,
    count_objects: u32,
    count_arrays: u32,
    count_array_elements: u32,
    count_nodes: u32,
    b1_cnt: u32,
    b2_cnt: u32,
    b4_cnt: u32,
    b8_cnt: u32,
    count_blobs: u32,
    blobs_bytes: u32,
) -> Vec<u8> {
    let uncomp_total = (b1.len() + b2.len()) as u32;
    let mut out = Vec::with_capacity(120 + b1.len() + b2.len() + 4);
    out.extend_from_slice(&KV3_MAGIC_V5);
    out.extend_from_slice(&KV3_FORMAT_GENERIC_GUID);
    out.extend_from_slice(&0u32.to_le_bytes()); // compression_method = Uncompressed (0)
    out.extend_from_slice(&0u16.to_le_bytes()); // compression_dict_id = 0
    out.extend_from_slice(&0u16.to_le_bytes()); // compression_frame_size = 0
    out.extend_from_slice(&string_bytes_len.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes()); // countBytes4 in buffer 1 (string count)
    out.extend_from_slice(&0u32.to_le_bytes()); // countBytes8 in buffer 1
    out.extend_from_slice(&count_types.to_le_bytes());
    out.extend_from_slice(&(count_objects.min(u32::from(u16::MAX)) as u16).to_le_bytes());
    out.extend_from_slice(&(count_arrays.min(u32::from(u16::MAX)) as u16).to_le_bytes());
    out.extend_from_slice(&uncomp_total.to_le_bytes());
    out.extend_from_slice(&uncomp_total.to_le_bytes()); // compressed_total == uncomp_total
    out.extend_from_slice(&count_blobs.to_le_bytes());
    out.extend_from_slice(&blobs_bytes.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // countBytes2 in buffer 1
    out.extend_from_slice(&0u32.to_le_bytes()); // sizeBlockCompressedSizesBytes
    out.extend_from_slice(&(b1.len() as u32).to_le_bytes()); // buffer1_uncomp
    out.extend_from_slice(&0u32.to_le_bytes()); // buffer1_comp (0 when uncompressed)
    out.extend_from_slice(&(b2.len() as u32).to_le_bytes()); // buffer2_uncomp
    out.extend_from_slice(&0u32.to_le_bytes()); // buffer2_comp (0 when uncompressed)
    out.extend_from_slice(&b1_cnt.to_le_bytes());
    out.extend_from_slice(&b2_cnt.to_le_bytes());
    out.extend_from_slice(&b4_cnt.to_le_bytes());
    out.extend_from_slice(&b8_cnt.to_le_bytes());
    out.extend_from_slice(&count_nodes.to_le_bytes());
    out.extend_from_slice(&count_objects.to_le_bytes());
    out.extend_from_slice(&count_arrays.to_le_bytes());
    out.extend_from_slice(&count_array_elements.to_le_bytes());
    debug_assert_eq!(out.len(), 120);

    out.extend_from_slice(b1);
    out.extend_from_slice(b2);
    if count_blobs > 0 {
        out.extend_from_slice(&KV3_END_MARKER.to_le_bytes());
    }
    out
}

/// Parsed summary of a Source 2 `.vsnd_c` v5 PCM16 file for validation and tests.
#[derive(Debug, Clone, PartialEq)]
pub struct VsndV5Summary {
    pub resource_version: u16,
    pub format: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub sample_count: u32,
    pub duration: f64,
    pub streaming_size: u32,
    pub actual_tail_bytes: usize,
}

/// Validate and summarize an uncompressed Source 2 `.vsnd_c` v5 resource.
pub fn parse_vsnd_v5_summary(bytes: &[u8]) -> Result<VsndV5Summary, ProfileError> {
    if bytes.len() < 16 {
        return Err(ProfileError::Io("Truncated vsnd_c header.".into()));
    }
    let file_size = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    let hdr_ver = u16::from_le_bytes(bytes[4..6].try_into().unwrap());
    let res_ver = u16::from_le_bytes(bytes[6..8].try_into().unwrap());
    let blk_off = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let blk_cnt = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    if hdr_ver != RESOURCE_HEADER_VERSION || res_ver != VSND_RESOURCE_VERSION {
        return Err(ProfileError::Io("Unsupported vsnd_c version.".into()));
    }
    if file_size > bytes.len() {
        return Err(ProfileError::Io("vsnd_c file_size exceeds buffer.".into()));
    }
    let mut ctrl_slice: Option<&[u8]> = None;
    let dir_start = 8usize
        .checked_add(blk_off)
        .ok_or_else(|| ProfileError::Io("vsnd_c block directory overflow.".into()))?;
    for i in 0..blk_cnt {
        let entry = dir_start + i * 12;
        if entry + 12 > file_size {
            return Err(ProfileError::Io("Truncated vsnd_c block entry.".into()));
        }
        let tag = &bytes[entry..entry + 4];
        let rel = u32::from_le_bytes(bytes[entry + 4..entry + 8].try_into().unwrap()) as usize;
        let sz = u32::from_le_bytes(bytes[entry + 8..entry + 12].try_into().unwrap()) as usize;
        let abs = entry + 4 + rel;
        if abs + sz > file_size {
            return Err(ProfileError::Io("vsnd_c block exceeds file_size.".into()));
        }
        if tag == b"CTRL" {
            ctrl_slice = Some(&bytes[abs..abs + sz]);
        }
    }
    let ctrl = ctrl_slice.ok_or_else(|| ProfileError::Io("vsnd_c missing CTRL block.".into()))?;
    if ctrl.len() < 120 || ctrl[0..4] != KV3_MAGIC_V5 {
        return Err(ProfileError::Io("CTRL block is not KV3 v5.".into()));
    }
    let comp = u32::from_le_bytes(ctrl[20..24].try_into().unwrap());
    if comp != 0 {
        return Err(ProfileError::Io(
            "Only uncompressed KV3 v5 CTRL blocks are inspected.".into(),
        ));
    }
    let str_bytes_len = u32::from_le_bytes(ctrl[28..32].try_into().unwrap()) as usize;
    let b1_uncomp = u32::from_le_bytes(ctrl[72..76].try_into().unwrap()) as usize;
    let b2_uncomp = u32::from_le_bytes(ctrl[80..84].try_into().unwrap()) as usize;
    let b4_cnt = u32::from_le_bytes(ctrl[96..100].try_into().unwrap()) as usize;
    let b8_cnt = u32::from_le_bytes(ctrl[100..104].try_into().unwrap()) as usize;
    let cnt_obj = u32::from_le_bytes(ctrl[108..112].try_into().unwrap()) as usize;
    if 120 + b1_uncomp + b2_uncomp > ctrl.len() || str_bytes_len > b1_uncomp {
        return Err(ProfileError::Io("Truncated KV3 v5 buffers.".into()));
    }
    let b1 = &ctrl[120..120 + b1_uncomp];
    let b2 = &ctrl[120 + b1_uncomp..120 + b1_uncomp + b2_uncomp];
    let strings: Vec<&str> = b1[..str_bytes_len]
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| std::str::from_utf8(s).unwrap_or(""))
        .collect();
    let mut p = cnt_obj * 4;
    p = align_up(p, 4);
    if p + b4_cnt * 4 > b2.len() {
        return Err(ProfileError::Io("Truncated KV3 v5 bytes4 lane.".into()));
    }
    let mut vals4 = Vec::with_capacity(b4_cnt);
    for chunk in b2[p..p + b4_cnt * 4].as_chunks::<4>().0 {
        vals4.push(u32::from_le_bytes(*chunk));
    }
    p += b4_cnt * 4;
    p = align_up(p, 8);
    if p + b8_cnt * 8 > b2.len() {
        return Err(ProfileError::Io("Truncated KV3 v5 bytes8 lane.".into()));
    }
    let duration = if b8_cnt > 0 {
        f64::from_bits(u64::from_le_bytes(b2[p..p + 8].try_into().unwrap()))
    } else {
        0.0
    };
    if vals4.len() < 18 {
        return Err(ProfileError::Io(
            "CTRL bytes4 lane is shorter than CVoiceContainerDefault.".into(),
        ));
    }
    let fmt_idx = vals4[6] as usize;
    let format = strings.get(fmt_idx).copied().unwrap_or("").to_string();
    Ok(VsndV5Summary {
        resource_version: res_ver,
        format,
        sample_rate: vals4[4],
        channels: vals4[8],
        sample_count: vals4[12],
        duration,
        streaming_size: vals4[17],
        actual_tail_bytes: bytes.len() - file_size,
    })
}

/// Pack active hitsound slots into a single Deadlock addon `.vpk` (v2).
/// Returns `None` when every slot is Stock (nothing to mount).
pub fn build_hitsound_vpk(
    body: Option<&[i16]>,
    headshot: Option<&[i16]>,
    kill: Option<&[i16]>,
) -> Option<Vec<u8>> {
    if body.is_none() && headshot.is_none() && kill.is_none() {
        return None;
    }
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    files.insert(
        "addoninfo.txt".to_string(),
        concat!(
            "\"AddonInfo\"\n",
            "{\n",
            "\t\"addonTitle\"\t\t\"execs Hitsounds\"\n",
            "\t\"addonAuthor\"\t\t\"execs\"\n",
            "\t\"addonDescription\"\t\t\"Custom Deadlock hit, headshot, and kill sounds built by execs.\"\n",
            "}\n",
        )
        .as_bytes()
        .to_vec(),
    );

    if let Some(pcm) = body {
        let encoded = encode_vsnd_v5_pcm16(pcm, DEADLOCK_SAMPLE_RATE);
        for path in BODY_HIT_PATHS {
            files.insert(path.to_string(), encoded.clone());
        }
    }
    if let Some(pcm) = headshot {
        let encoded = encode_vsnd_v5_pcm16(pcm, DEADLOCK_SAMPLE_RATE);
        for path in HEADSHOT_HIT_PATHS {
            files.insert(path.to_string(), encoded.clone());
        }
    }
    if let Some(pcm) = kill {
        let encoded = encode_vsnd_v5_pcm16(pcm, DEADLOCK_SAMPLE_RATE);
        for path in KILL_HIT_PATHS {
            files.insert(path.to_string(), encoded.clone());
        }
    }

    Some(write_vpk_v2(&files))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vpk::read_vpk_dir_bytes;

    #[test]
    fn encodes_and_parses_canonical_vsnd_v5_pcm16() {
        let samples = synth_builtin_preset("crisp-tick").unwrap();
        let pcm = process_hitsound_samples(&samples, 0, None, 0, 100).unwrap();
        let bytes = encode_vsnd_v5_pcm16(&pcm, DEADLOCK_SAMPLE_RATE);
        let summary = parse_vsnd_v5_summary(&bytes).unwrap();
        assert_eq!(summary.resource_version, 5);
        assert_eq!(summary.format, "PCM16");
        assert_eq!(summary.sample_rate, DEADLOCK_SAMPLE_RATE);
        assert_eq!(summary.channels, 1);
        assert_eq!(summary.sample_count, pcm.len() as u32);
        assert_eq!(summary.streaming_size, (pcm.len() * 2) as u32);
        assert_eq!(summary.actual_tail_bytes, pcm.len() * 2);
        assert!((summary.duration - (pcm.len() as f64 / DEADLOCK_SAMPLE_RATE as f64)).abs() < 1e-6);
    }

    #[test]
    fn built_in_presets_all_synthesize_trim_pitch_and_pack_into_vpk() {
        for preset in BUILTIN_PRESETS {
            let samples = synth_builtin_preset(preset.id).expect("preset samples");
            assert!(!samples.is_empty());
            let (trim_s, trim_e) = auto_trim_bounds_ms(&samples, DEADLOCK_SAMPLE_RATE);
            assert!(trim_e > trim_s);
            let peaks = compute_waveform_peaks(&samples, 64);
            assert_eq!(peaks.len(), 64);
            assert!(peaks.iter().any(|&p| p >= 95));
        }

        let body_samples = synth_builtin_preset("crisp-tick").unwrap();
        let head_samples = synth_builtin_preset("glass-chime").unwrap();
        let body_pcm = process_hitsound_samples(&body_samples, 0, None, 6, 125).unwrap();
        let head_pcm = process_hitsound_samples(&head_samples, 0, Some(100), -3, 90).unwrap();
        // Pitching up shortens duration; pitching down lengthens it.
        assert!(body_pcm.len() < body_samples.len());
        assert!(head_pcm.len() > ((DEADLOCK_SAMPLE_RATE as usize * 100) / 1000));

        assert!(build_hitsound_vpk(None, None, None).is_none());
        let vpk_bytes = build_hitsound_vpk(Some(&body_pcm), Some(&head_pcm), None).unwrap();
        let archive = read_vpk_dir_bytes(&vpk_bytes).unwrap();
        assert!(archive.files.contains_key("addoninfo.txt"));
        for p in BODY_HIT_PATHS {
            assert!(archive.files.contains_key(p), "missing {p}");
        }
        for p in HEADSHOT_HIT_PATHS {
            assert!(archive.files.contains_key(p), "missing {p}");
        }
        for p in KILL_HIT_PATHS {
            assert!(!archive.files.contains_key(p), "unexpected {p}");
        }
    }

    #[test]
    fn decodes_wav_round_trip_and_auto_trims_leading_trailing_silence() {
        let mut padded = vec![0.0f32; 4410]; // 100 ms silence
        padded.extend(synth_builtin_preset("soft-pop").unwrap()); // ~55 ms tone
        padded.extend(vec![0.0f32; 8820]); // 200 ms silence

        let wav = encode_mono_44100_wav(&padded);
        let decoded = decode_audio_to_mono_44100(&wav, "custom.wav").unwrap();
        assert_eq!(decoded.len(), padded.len());

        let (start_ms, end_ms) = auto_trim_bounds_ms(&decoded, DEADLOCK_SAMPLE_RATE);
        assert!((90..=105).contains(&start_ms), "start_ms={start_ms}");
        assert!((145..=175).contains(&end_ms), "end_ms={end_ms}");
    }
}
