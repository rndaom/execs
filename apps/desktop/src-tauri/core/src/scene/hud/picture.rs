//! Turns HUD materials into plain pictures. The material's own effects are
//! worked in here, so the interface only has to put the picture in place.

use std::io::Write;
use std::sync::atomic::AtomicUsize;

use crate::scene::files::{take, GameFiles};
use crate::scene::material::{self, Material};
use crate::scene::texture;

pub struct Picture {
    pub png: Vec<u8>,
    /// The texture's own size, which corner sizes and unscaled pictures refer to.
    pub width: u32,
    pub height: u32,
    /// The part that is not see-through: left, top, right, bottom, from 0 to 1.
    pub bounds: [f32; 4],
}

/// A texture without smaller levels is unpacked whole, sixteen bytes to a pixel.
pub struct Room<'a> {
    /// The most pixels one texture may have.
    pub each: usize,
    /// Pixels left for all of them.
    pub left: &'a AtomicUsize,
}

struct Pixels {
    w: usize,
    h: usize,
    /// Red, green, blue and alpha from 0 to 1.
    data: Vec<[f32; 4]>,
}

fn load(
    files: &GameFiles,
    material: &Material,
    key: &str,
    side: u32,
    room: &Room,
) -> Option<(Pixels, [u32; 2])> {
    let bytes = files.read(&material.texture(key)?)?;
    let frame = material.number("$frame", 0.0).max(0.0) as u32;
    let texture = texture::read(&bytes, side, frame).ok()?;
    let (w, h) = (texture.width, texture.height);
    let size = w as usize * h as usize;
    if size > room.each || !take(room.left, size) {
        return None;
    }
    let plain = texture::decode(texture.format, w, h, texture.mips.first()?)?;
    let side = |at: usize| {
        Some(u32::from(u16::from_le_bytes([
            *bytes.get(at)?,
            *bytes.get(at + 1)?,
        ])))
    };
    let data = plain
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| p.map(|v| f32::from(v) / 255.0))
        .collect();
    let pixels = Pixels {
        w: w as usize,
        h: h as usize,
        data,
    };
    Some((pixels, [side(16)?, side(18)?]))
}

impl Pixels {
    /// Smoothly enlarged, for masks whose edge is found by a threshold.
    fn enlarged(&self, w: usize, h: usize) -> Self {
        let cubic = |t: f32| {
            let t = t.abs();
            if t < 1.0 {
                (1.5 * t - 2.5) * t * t + 1.0
            } else if t < 2.0 {
                ((-0.5 * t + 2.5) * t - 4.0) * t + 2.0
            } else {
                0.0
            }
        };
        let taps = |to: usize, from: usize| -> Vec<[(usize, f32); 4]> {
            (0..to)
                .map(|i| {
                    let at = (i as f32 + 0.5) * from as f32 / to as f32 - 0.5;
                    let base = at.floor();
                    std::array::from_fn(|k| {
                        let near = base + k as f32 - 1.0;
                        (
                            near.clamp(0.0, from as f32 - 1.0) as usize,
                            cubic(at - near),
                        )
                    })
                })
                .collect()
        };
        let mix = |tap: &[(usize, f32); 4], read: &dyn Fn(usize) -> [f32; 4]| {
            let mut out = [0.0; 4];
            for (at, share) in tap {
                let p = read(*at);
                for k in 0..4 {
                    out[k] += p[k] * share;
                }
            }
            out
        };
        let (across, down) = (taps(w, self.w), taps(h, self.h));
        let mut rows = Vec::with_capacity(w * self.h);
        for y in 0..self.h {
            rows.extend(
                across
                    .iter()
                    .map(|t| mix(t, &|x| self.data[y * self.w + x])),
            );
        }
        let mut data = Vec::with_capacity(w * h);
        for tap in &down {
            for x in 0..w {
                data.push(mix(tap, &|y| rows[y * w + x]).map(|v| v.clamp(0.0, 1.0)));
            }
        }
        Self { w, h, data }
    }
}

fn smooth(from: f32, to: f32, x: f32) -> f32 {
    let width = if from == to { 1e-6 } else { to - from };
    let t = ((x - from) / width).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn mix4(a: [f32; 4], b: [f32; 4], share: f32) -> [f32; 4] {
    std::array::from_fn(|k| a[k] * (1.0 - share) + b[k] * share)
}

/// Shapes stored as a distance to their edge, with optional soft edge, outline and glow.
fn from_distance(
    files: &GameFiles,
    m: &Material,
    base: &Pixels,
    side: u32,
    room: &Room,
) -> Option<Pixels> {
    let detail = if m.flag("$distancealphafromdetail") {
        Some(load(files, m, "$detail", side, room)?.0)
    } else {
        None
    };
    let mask = detail.as_ref().unwrap_or(base);
    let (w, h) = ((mask.w * 2).clamp(256, 1024), (mask.h * 2).clamp(256, 1024));
    let mask = mask.enlarged(w, h);
    let mut out = base.enlarged(w, h);
    let number = |key: &str| m.number(key, 0.0);
    // Edges sharpen with the screen's height when the material asks for it.
    let edge = |from: &str, to: &str, flag: &str| {
        let (a, b) = (number(from), number(to));
        let share = if m.flag(flag) { 0.711 } else { 1.0 };
        let mid = (a + b) / 2.0;
        (mid + (a - mid) * share, mid + (b - mid) * share)
    };
    let outline = "$scaleoutlinesoftnessbasedonscreenres";
    let (a0, a1) = edge("$outlinestart0", "$outlinestart1", outline);
    let (b0, b1) = edge("$outlineend0", "$outlineend1", outline);
    let (lo, hi) = edge(
        "$edgesoftnessend",
        "$edgesoftnessstart",
        "$scaleedgesoftnessbasedonscreenres",
    );
    let [r, g, b] = m.color("$outlinecolor").map(|c| c.max(0.0).powf(1.0 / 2.2));
    let glow = if m.text("$glowcolor").is_some() {
        m.color("$glowcolor")
    } else {
        [0.0; 3]
    };
    let shift =
        |key: &str, size: usize| (number(key).clamp(-1.0, 1.0) * size as f32).round() as isize;
    let (gx, gy) = (shift("$glowx", w), shift("$glowy", h));
    for y in 0..h {
        for x in 0..w {
            let at = y * w + x;
            let d = mask.data[at][3];
            let mut p = out.data[at];
            if m.flag("$outline") && d >= a0 && d <= b1 {
                let k = if d <= a1 {
                    smooth(a0, a1, d)
                } else {
                    1.0 - smooth(b0, b1, d)
                };
                p = mix4(p, [r, g, b, 1.0], k * m.number("$outlinealpha", 1.0));
            }
            let inside = if m.flag("$softedges") {
                smooth(lo, hi, d)
            } else {
                f32::from(d >= 0.5)
            };
            p[3] *= inside;
            if m.flag("$glow") {
                let from = |v: usize, by: isize, size: usize| {
                    (v as isize + by).rem_euclid(size as isize) as usize
                };
                let there = mask.data[from(y, gy, h) * w + from(x, gx, w)][3];
                let k = smooth(number("$glowstart"), number("$glowend"), there)
                    * m.number("$glowalpha", 1.0);
                p = mix4([glow[0], glow[1], glow[2], k], p, inside);
            }
            out.data[at] = p;
        }
    }
    Some(out)
}

fn apply(
    files: &GameFiles,
    m: &Material,
    mut pixels: Pixels,
    side: u32,
    room: &Room,
) -> Option<Pixels> {
    if m.flag("$distancealpha") {
        pixels = from_distance(files, m, &pixels, side, room)?;
    } else if m.flag("$additive") {
        for p in &mut pixels.data {
            let light = p[0].max(p[1]).max(p[2]);
            *p = [p[0], p[1], p[2], 0.0].map(|v| v / light.max(1e-4));
            p[3] = light;
        }
    } else if m.flag("$alphatest") && !m.flag("$translucent") {
        let limit = m.number("$alphatestreference", 0.5);
        pixels
            .data
            .iter_mut()
            .for_each(|p| p[3] = f32::from(p[3] >= limit));
    } else if !m.flag("$translucent") && !m.flag("$vertexalpha") {
        pixels.data.iter_mut().for_each(|p| p[3] = 1.0);
    }
    let [r, g, b] = m.color("$color");
    let tint = [r, g, b, m.number("$alpha", 1.0)];
    if tint != [1.0; 4] {
        for p in &mut pixels.data {
            *p = std::array::from_fn(|k| (p[k] * tint[k]).clamp(0.0, 1.0));
        }
    }
    Some(pixels)
}

const STEPS: usize = 4096;
const BACKDROPS: [f32; 7] = [
    0.06, 0.158_333, 0.256_667, 0.355, 0.453_333, 0.551_667, 0.65,
];
const MIDDLE: f32 = 0.355;

/// The game mixes see-through pictures in linear light and a canvas does not.
/// This finds the colour and alpha that come closest to the game's result over
/// backgrounds from dark to fairly bright.
struct Blend {
    to_srgb: Vec<f32>,
    backdrops: [f32; 7],
    spread: f32,
    last: ([u8; 4], [u8; 4]),
}

fn to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

impl Blend {
    fn new() -> Self {
        let to_srgb = (0..=STEPS)
            .map(|i| {
                let c = i as f32 / STEPS as f32;
                if c <= 0.003_130_8 {
                    c * 12.92
                } else {
                    1.055 * c.powf(1.0 / 2.4) - 0.055
                }
            })
            .collect();
        Self {
            to_srgb,
            backdrops: BACKDROPS.map(to_linear),
            spread: BACKDROPS.iter().map(|b| (b - MIDDLE).powi(2)).sum(),
            last: ([0; 4], [0; 4]),
        }
    }

    fn pixel(&mut self, p: [f32; 4]) -> [u8; 4] {
        let plain = p.map(|v| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8);
        if plain[3] == 0 || plain[3] == 255 {
            return plain;
        }
        if plain == self.last.0 {
            return self.last.1;
        }
        let a = p[3];
        let mut slope = 0.0;
        let level: [f32; 3] = std::array::from_fn(|k| {
            let light = a * to_linear(p[k].clamp(0.0, 1.0));
            let seen = self.backdrops.map(|b| {
                let v = light + (1.0 - a) * b;
                self.to_srgb[(v * STEPS as f32) as usize]
            });
            let mid = seen.iter().sum::<f32>() / 7.0;
            let lean: f32 = seen
                .iter()
                .zip(BACKDROPS)
                .map(|(s, b)| (b - MIDDLE) * (s - mid))
                .sum();
            slope += lean / self.spread / 3.0;
            mid
        });
        let alpha = (1.0 - slope).clamp(0.004, 1.0);
        let color = level.map(|v| (v - (1.0 - alpha) * MIDDLE) / alpha);
        let out =
            [color[0], color[1], color[2], alpha].map(|v| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8);
        self.last = (plain, out);
        out
    }
}

pub(crate) fn png(w: usize, h: usize, data: &[u8]) -> Option<Vec<u8>> {
    let mut packer = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(4));
    let row = w * 4;
    let mut lines = [vec![0; row], vec![0; row], vec![0; row]];
    for y in 0..h {
        let line = &data[y * row..(y + 1) * row];
        for x in 0..row {
            let left = if x < 4 { 0 } else { line[x - 4] };
            let up = if y == 0 { 0 } else { data[(y - 1) * row + x] };
            lines[0][x] = line[x];
            lines[1][x] = line[x].wrapping_sub(left);
            lines[2][x] = line[x].wrapping_sub(up);
        }
        let cost = |l: &Vec<u8>| {
            l.iter()
                .map(|&v| u32::from((v as i8).unsigned_abs()))
                .sum::<u32>()
        };
        let best = (0..3).min_by_key(|&i| cost(&lines[i]))?;
        packer.write_all(&[best as u8]).ok()?;
        packer.write_all(&lines[best]).ok()?;
    }
    let mut head = Vec::new();
    head.extend((w as u32).to_be_bytes());
    head.extend((h as u32).to_be_bytes());
    head.extend([8, 6, 0, 0, 0]);
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    for (kind, body) in [
        (b"IHDR", head),
        (b"IDAT", packer.finish().ok()?),
        (b"IEND", vec![]),
    ] {
        out.extend((body.len() as u32).to_be_bytes());
        let from = out.len();
        out.extend(kind);
        out.extend(body);
        let sum = crc32fast::hash(&out[from..]);
        out.extend(sum.to_be_bytes());
    }
    Some(out)
}

/// `name` is a path below `materials`, which may contain `..`; `side` is as many
/// pixels as the picture ever covers.
pub fn read(files: &GameFiles, name: &str, side: u32, room: &Room) -> Option<Picture> {
    let name = settle(name)?;
    let material = material::read(files, &name).or_else(|| {
        // Picture fonts name a texture that has no material.
        name.contains("/fonts/").then(|| Material {
            name: name.clone(),
            shader: String::new(),
            values: [("$basetexture", name.as_str()), ("$translucent", "1")]
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .into(),
        })
    })?;
    let (pixels, [width, height]) = load(files, &material, "$basetexture", side, room)?;
    let pixels = apply(files, &material, pixels, side, room)?;
    let (w, h) = (pixels.w, pixels.h);
    let mut blend = Blend::new();
    let data: Vec<u8> = pixels.data.iter().flat_map(|p| blend.pixel(*p)).collect();
    let mut edge = [w, h, 0, 0];
    for (i, p) in data.as_chunks::<4>().0.iter().enumerate() {
        if p[3] > 48 {
            let (x, y) = (i % w, i / w);
            edge = [
                edge[0].min(x),
                edge[1].min(y),
                edge[2].max(x + 1),
                edge[3].max(y + 1),
            ];
        }
    }
    let bounds = if edge[2] == 0 {
        [0.0; 4]
    } else {
        let of = |v: usize, size: usize| v as f32 / size as f32;
        [
            of(edge[0], w),
            of(edge[1], h),
            of(edge[2], w),
            of(edge[3], h),
        ]
    };
    Some(Picture {
        png: png(w, h, &data)?,
        width,
        height,
        bounds,
    })
}

/// How strongly a material that bends what is behind it does so: its normal
/// map with the alpha as stored. `None` for any other material.
pub fn refraction(files: &GameFiles, name: &str, side: u32, room: &Room) -> Option<Picture> {
    let material = material::read(files, &settle(name)?)?;
    if material.shader != "refract" {
        return None;
    }
    let (pixels, [width, height]) = load(files, &material, "$normalmap", side, room)?;
    let bytes = |p: &[f32; 4]| p.map(|v| (v * 255.0).round() as u8);
    let data: Vec<u8> = pixels.data.iter().flat_map(bytes).collect();
    Some(Picture {
        png: png(pixels.w, pixels.h, &data)?,
        width,
        height,
        bounds: [0.0, 0.0, 1.0, 1.0],
    })
}

fn settle(name: &str) -> Option<String> {
    let name = name.trim().replace('\\', "/").to_lowercase();
    let name = name.strip_suffix(".vmt").unwrap_or(&name);
    let mut parts: Vec<&str> = Vec::new();
    for part in name.split('/') {
        match part.trim() {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::Read;

    pub fn left() -> AtomicUsize {
        AtomicUsize::new(1000)
    }

    pub fn all(left: &AtomicUsize) -> Room<'_> {
        Room { each: 100, left }
    }

    /// A plain red, green, blue, alpha texture.
    pub fn vtf(w: u16, h: u16, frames: &[&[u8]]) -> Vec<u8> {
        let mut b = vec![0; 80];
        b[..4].copy_from_slice(b"VTF\0");
        b[4] = 7;
        b[8] = 2;
        b[12] = 80;
        b[16..18].copy_from_slice(&w.to_le_bytes());
        b[18..20].copy_from_slice(&h.to_le_bytes());
        b[24] = frames.len() as u8;
        b[56] = 1;
        b[57..61].copy_from_slice(&(-1i32).to_le_bytes());
        frames.iter().for_each(|f| b.extend_from_slice(f));
        b
    }

    pub fn unpack(png: &[u8]) -> Vec<u8> {
        let from = png.windows(4).position(|w| w == b"IDAT").unwrap();
        let mut out = Vec::new();
        flate2::read::ZlibDecoder::new(&png[from + 4..])
            .read_to_end(&mut out)
            .unwrap();
        out
    }

    fn files(material: &str, texture: Vec<u8>) -> GameFiles {
        let mut files = GameFiles::default();
        files.put_memory_first(
            [
                (
                    "materials/hud/a.vmt".to_string(),
                    material.as_bytes().to_vec(),
                ),
                ("materials/hud/a.vtf".to_string(), texture),
            ]
            .into(),
        );
        files
    }

    #[test]
    fn pictures_share_their_room() {
        let files = files(
            "UnlitGeneric { $basetexture hud/a }",
            vtf(8, 8, &[&[9; 256]]),
        );
        let left = AtomicUsize::new(150);
        let each = |each: usize| read(&files, "hud/a", 64, &Room { each, left: &left }).is_some();
        assert_eq!(
            [each(63), each(64), each(64), each(64)],
            [false, true, true, false]
        );
    }

    #[test]
    fn keeps_the_first_frame_and_its_bounds() {
        let first = [0, 0, 0, 0, 255, 0, 0, 255];
        let files = files(
            "UnlitGeneric { $basetexture hud/a $translucent 1 }",
            vtf(2, 1, &[&first, &[9; 8]]),
        );
        let picture = read(&files, "vgui/../hud/A.vmt", 64, &all(&left())).unwrap();
        assert_eq!((picture.width, picture.height), (2, 1));
        assert_eq!(picture.bounds, [0.5, 0.0, 1.0, 1.0]);
        assert_eq!(unpack(&picture.png)[1..], first);
        assert!(read(&files, "../../a", 64, &all(&left())).is_none());
    }

    #[test]
    fn mixes_like_the_game() {
        let mut blend = Blend::new();
        assert_eq!(blend.pixel([1.0, 0.5, 0.0, 1.0]), [255, 128, 0, 255]);
        let half = blend.pixel([0.0, 0.0, 0.0, 0.5]);
        // Half black darkens less in linear light.
        assert!(half[3] < 100, "{half:?}");
    }

    #[test]
    fn draws_shapes_kept_as_distances() {
        let row = [0u8, 0, 0, 0, 255, 255, 255, 255];
        let files = files(
            "UnlitGeneric { $basetexture hud/a $distancealpha 1 $softedges 1 $edgesoftnessstart .6 $edgesoftnessend .5 $glow 1 $glowx .01 $glowend 1 $outline 1 }",
            vtf(2, 1, &[&row]),
        );
        let picture = read(&files, "hud/a", 64, &all(&left())).unwrap();
        let data = unpack(&picture.png);
        assert_eq!(data.len(), 256 * (256 * 4 + 1));
        assert!(picture.bounds[2] == 1.0);
    }
}
