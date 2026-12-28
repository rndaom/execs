//! Movements of heroes (`.vnmclip_c`). They are packed like those of the Esoterica
//! engine, which Source 2's new animation system is based on.

use super::skeleton::{normalized, product, Place, MAX_BONES};
use crate::deadlock::hideout::kv::{arr, boolean, floats, num, text};
use crate::deadlock::kv3::{Kv3Node, Kv3Value};

const MAX_FRAMES: usize = 20_000;
/// Farther than anything in the game, in inches.
const FAR: f32 = 1e5;

/// A number that changes within a range, or stays at its start.
#[derive(Clone, Copy, Default)]
struct Range {
    from: f32,
    length: f32,
}

impl Range {
    fn read(node: Option<&Kv3Node>) -> Self {
        let part = |key: &str| {
            let v = node.map_or(0.0, |n| num(n, key) as f32);
            if v.abs() < FAR {
                v
            } else {
                0.0
            }
        };
        Self {
            from: part("m_flRangeStart"),
            length: part("m_flRangeLength"),
        }
    }

    fn at(self, word: u16) -> f32 {
        self.from + f32::from(word) / f32::from(u16::MAX) * self.length
    }
}

struct Track {
    at: [Range; 3],
    size: Range,
    turn: [f32; 4],
    still_turn: bool,
    still_at: bool,
    still_size: bool,
    /// Where its words start within a frame.
    start: usize,
}

impl Track {
    fn words(&self) -> usize {
        usize::from(!self.still_turn) * 3
            + usize::from(!self.still_at) * 3
            + usize::from(!self.still_size)
    }
}

pub struct Clip {
    /// Path of the skeleton its bones are numbered by, without the `_c` suffix.
    pub skeleton: String,
    pub frames: usize,
    pub seconds: f32,
    /// It says how to change another pose instead of being one.
    pub additive: bool,
    tracks: Vec<Track>,
    starts: Vec<usize>,
    words: Vec<u16>,
}

impl Clip {
    /// From the DATA block of the file.
    pub fn read(data: &Kv3Node) -> Result<Self, String> {
        let list = data
            .get("m_trackCompressionSettings")
            .map(arr)
            .unwrap_or_default();
        if list.is_empty() || list.len() > MAX_BONES {
            return Err("The clip moves no bones or too many.".into());
        }
        let tracks: Vec<Track> = list
            .iter()
            .map(|t| {
                let turn = floats(t, "m_constantRotation");
                Track {
                    at: ["X", "Y", "Z"]
                        .map(|a| Range::read(t.get(&format!("m_translationRange{a}")))),
                    size: Range::read(t.get("m_scaleRange")),
                    turn: turn.try_into().map_or(Place::STILL.turn, normalized),
                    still_turn: boolean(t, "m_bIsRotationStatic"),
                    still_at: boolean(t, "m_bIsTranslationStatic"),
                    still_size: boolean(t, "m_bIsScaleStatic"),
                    start: num(t, "m_nTrackReadOffset") as usize,
                }
            })
            .collect();
        let bytes: &[u8] = match data.get("m_compressedPoseData").map(|n| &n.value) {
            Some(Kv3Value::BinaryBlob(bytes)) => bytes,
            _ => &[],
        };
        let words: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes(*b))
            .collect();
        let frames = num(data, "m_nNumFrames") as usize;
        if frames == 0 || frames > MAX_FRAMES {
            return Err("The clip has no frames or too many.".into());
        }
        let mut starts: Vec<usize> = data
            .get("m_compressedPoseOffsets")
            .map(arr)
            .unwrap_or_default()
            .iter()
            .take(frames)
            .map(|n| n.as_f64().unwrap_or(0.0) as usize)
            .collect();
        starts.resize(frames, starts.last().copied().unwrap_or(0));
        let moving = tracks.iter().filter(|t| t.words() > 0);
        let end = moving.map(|t| t.start.saturating_add(t.words())).max();
        let last = starts.iter().copied().max().unwrap_or(0);
        if end.is_some_and(|end| last.saturating_add(end) > words.len()) {
            return Err("The clip is cut short.".into());
        }
        let seconds = num(data, "m_flDuration") as f32;
        Ok(Self {
            skeleton: text(data, "m_skeleton").trim_end_matches("_c").to_string(),
            frames,
            seconds: if (0.0..3600.0).contains(&seconds) {
                seconds
            } else {
                0.0
            },
            additive: boolean(data, "m_bIsAdditive"),
            tracks,
            starts,
            words,
        })
    }

    /// How every bone lies on its parent. Past the end it is the last frame.
    pub fn frame(&self, frame: usize) -> Vec<Place> {
        let start = self.starts[frame.min(self.frames - 1)];
        self.tracks
            .iter()
            .map(|t| {
                let mut from = start.saturating_add(t.start);
                let mut next = || {
                    let word = self.words.get(from).copied().unwrap_or(0);
                    from = from.saturating_add(1);
                    word
                };
                let turn = if t.still_turn {
                    t.turn
                } else {
                    turned([next(), next(), next()])
                };
                let at = if t.still_at {
                    t.at.map(|r| r.from)
                } else {
                    t.at.map(|r| r.at(next()))
                };
                let size = if t.still_size {
                    t.size.from
                } else {
                    t.size.at(next())
                };
                Place { turn, at, size }
            })
            .collect()
    }
}

/// Three of a quaternion's numbers in fifteen bits each. The spare bits name the
/// largest one, which follows from the others.
fn turned(words: [u16; 3]) -> [f32; 4] {
    const HALF: f32 = std::f32::consts::FRAC_1_SQRT_2;
    let most = usize::from(words[0] >> 14 & 2 | words[1] >> 15);
    let small = words.map(|w| f32::from(w & 0x7fff) / 32767.0 * 2.0 * HALF - HALF);
    let mut out = [0.0; 4];
    let mut rest = small.iter();
    for (i, v) in out.iter_mut().enumerate() {
        *v = if i == most {
            (1.0 - small.iter().map(|v| v * v).sum::<f32>())
                .max(0.0)
                .sqrt()
        } else {
            rest.next().copied().unwrap_or(0.0)
        };
    }
    normalized(out)
}

/// Lays an additive pose over a full one.
pub fn over(pose: &[Place], change: &[Place]) -> Vec<Place> {
    let all = pose.iter().zip(change);
    all.map(|(base, add)| Place {
        turn: normalized(product(base.turn, add.turn)),
        at: std::array::from_fn(|i| base.at[i] + add.at[i]),
        size: base.size + add.size,
    })
    .collect()
}

#[cfg(test)]
pub mod testing {
    use super::*;

    fn f(v: f64) -> Kv3Node {
        Kv3Node::double(v)
    }
    fn list(v: Vec<Kv3Node>) -> Kv3Node {
        Kv3Node::plain(Kv3Value::Array(v))
    }
    fn range(from: f64, length: f64) -> Kv3Node {
        Kv3Node::object(vec![
            ("m_flRangeStart".into(), f(from)),
            ("m_flRangeLength".into(), f(length)),
        ])
    }

    /// Two frames of one still bone and one that turns and moves.
    pub fn clip(skeleton: &str, words: &[u16]) -> Kv3Node {
        let track = |still: bool| {
            Kv3Node::object(vec![
                ("m_translationRangeX".into(), range(1.0, 2.0)),
                ("m_translationRangeY".into(), range(0.0, 0.0)),
                ("m_translationRangeZ".into(), range(0.0, 0.0)),
                ("m_scaleRange".into(), range(1.0, 0.0)),
                (
                    "m_constantRotation".into(),
                    list(vec![f(0.0), f(0.0), f(0.0), f(1.0)]),
                ),
                ("m_bIsRotationStatic".into(), Kv3Node::bool(still)),
                ("m_bIsTranslationStatic".into(), Kv3Node::bool(still)),
                ("m_bIsScaleStatic".into(), Kv3Node::bool(true)),
                ("m_nTrackReadOffset".into(), f(0.0)),
            ])
        };
        Kv3Node::object(vec![
            ("m_skeleton".into(), Kv3Node::string(skeleton)),
            ("m_nNumFrames".into(), f(2.0)),
            ("m_flDuration".into(), f(0.5)),
            (
                "m_compressedPoseData".into(),
                Kv3Node::blob(words.iter().flat_map(|w| w.to_le_bytes()).collect()),
            ),
            (
                "m_trackCompressionSettings".into(),
                list(vec![track(true), track(false)]),
            ),
            ("m_compressedPoseOffsets".into(), list(vec![f(0.0), f(6.0)])),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIDDLE: u16 = 0x4000;
    /// No turn: the largest number is the last, the other three are about zero.
    const WORDS: [u16; 12] = [
        0x8000 | MIDDLE,
        0x8000 | MIDDLE,
        MIDDLE,
        0,
        0,
        0,
        0x8000 | MIDDLE,
        0x8000 | MIDDLE,
        0x7fff,
        0xffff,
        0,
        0,
    ];

    #[test]
    fn reads_still_and_moving_bones() {
        let clip = Clip::read(&testing::clip("a.vnmskel", &WORDS)).unwrap();
        assert_eq!((clip.frames, clip.skeleton.as_str()), (2, "a.vnmskel"));
        let (first, last) = (clip.frame(0), clip.frame(9));
        assert_eq!(first[0].at, [1.0, 0.0, 0.0]);
        assert_eq!(first[1].at, [1.0, 0.0, 0.0]);
        assert!(first[1].turn[3] > 0.999);
        assert_eq!(last[1].at, [3.0, 0.0, 0.0]);
        assert!((last[1].turn[2] - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-3);
    }

    #[test]
    fn refuses_a_clip_without_all_of_its_frames() {
        for cut in 0..WORDS.len() {
            assert!(Clip::read(&testing::clip("a", &WORDS[..cut])).is_err());
        }
        assert!(Clip::read(&Kv3Node::object(Vec::new())).is_err());
    }
}
