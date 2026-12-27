//! Turns compiled materials (`.vmat_c`) into what the interface draws with. The
//! names are explained in `hero.rs`.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use super::{files::compiled, texture};
use crate::deadlock::hideout::kv::{arr, floats, num, text};
use crate::deadlock::hideout::texture as pictures;
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};
use crate::scene::files::GameFiles;
use crate::scene::pack::Pack;

/// For the pictures seen up close.
const SHARP: u32 = 1024;
/// For masks.
const SOFT: u32 = 512;
/// Of one pack's pictures together.
const MAX_TEXTURE_BYTES: usize = 256 * 1024 * 1024;

/// Which picture of a material goes where.
struct Slot {
    name: &'static str,
    key: &'static str,
    side: u32,
    /// Pixels it needs for each metre of the hero.
    detail: f32,
    /// How many of its channels mean something.
    channels: usize,
}

const SLOTS: [Slot; 9] = [
    slot("g_tColor", "map", SHARP, 450.0, 4),
    slot("g_tNormalRoughness", "normal", SHARP, 225.0, 3),
    slot("g_tAmbientOcclusion", "ao", SOFT, 140.0, 1),
    slot("g_tMetalness", "metal", SOFT, 140.0, 1),
    slot("g_tTintMaskRimLightMask", "rim", SOFT, 140.0, 2),
    slot("g_tNprTransmissiveColor", "through", SOFT, 140.0, 3),
    slot("g_tSelfIllumMask", "glow", SOFT, 140.0, 1),
    slot("g_tNprOutlineMask", "line", SOFT, 140.0, 1),
    slot("g_tGlass", "glass", SOFT, 140.0, 1),
];

const fn slot(
    name: &'static str,
    key: &'static str,
    side: u32,
    detail: f32,
    channels: usize,
) -> Slot {
    Slot {
        name,
        key,
        side,
        detail,
        channels,
    }
}

impl Slot {
    /// The smallest side that is sharp enough where a picture repeats `often` times a metre.
    fn enough(&self, often: f32) -> u32 {
        let mut side = self.side;
        while side > 64 && (side / 2) as f32 * often >= self.detail {
            side /= 2;
        }
        side
    }
}

/// One picture of the pack, or its color when it has only one.
#[derive(Clone)]
enum Picture {
    Texture(usize),
    Plain([f32; 4]),
}

pub struct Materials<'a> {
    files: &'a GameFiles,
    pictures: HashMap<(String, u32), Option<Picture>>,
    made: HashMap<String, usize>,
    room: usize,
    /// Files that could not be found or read.
    pub missing: Vec<String>,
}

/// The settings of one material by name. The engine numbers the names of a
/// material's first layer, so `x` is also found as `x1`.
struct Settings<'a> {
    data: &'a Kv3Node,
}

impl<'a> Settings<'a> {
    fn find(&self, list: &str, name: &str) -> Option<&'a Kv3Node> {
        self.data.get(list).map(arr)?.iter().find(|p| {
            let own = text(p, "m_name");
            own == name || own.strip_suffix('1') == Some(name)
        })
    }
    fn flag(&self, name: &str) -> bool {
        self.find("m_intParams", name)
            .is_some_and(|p| num(p, "m_nValue") != 0.0)
    }
    fn number(&self, name: &str, or: f64) -> f64 {
        let value = self
            .find("m_floatParams", name)
            .map_or(or, |p| num(p, "m_flValue"));
        if value.is_finite() {
            round(value)
        } else {
            or
        }
    }
    fn vector<const N: usize>(&self, name: &str) -> Option<[f64; N]> {
        let list = floats(self.find("m_vectorParams", name)?, "m_value");
        let mut out = [0.0; N];
        for (i, v) in out.iter_mut().enumerate() {
            *v = round(f64::from(*list.get(i)?));
        }
        out.iter().all(|v| v.is_finite()).then_some(out)
    }
    fn picture(&self, name: &str) -> Option<&'a str> {
        let path = text(self.find("m_textureParams", name)?, "m_pValue");
        (!path.is_empty()).then(|| path.trim_end_matches("_c"))
    }
}

fn round(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

impl<'a> Materials<'a> {
    pub fn new(files: &'a GameFiles) -> Self {
        Self {
            files,
            pictures: HashMap::new(),
            made: HashMap::new(),
            room: MAX_TEXTURE_BYTES,
            missing: Vec::new(),
        }
    }

    fn picture(&mut self, pack: &mut Pack, path: &str, side: u32) -> Option<Picture> {
        let key = (path.to_ascii_lowercase(), side);
        if let Some(found) = self.pictures.get(&key) {
            return found.clone();
        }
        let made = self.read(pack, path, side);
        if made.is_none() {
            self.missing.push(path.to_string());
        }
        self.pictures.insert(key, made.clone());
        made
    }

    fn read(&mut self, pack: &mut Pack, path: &str, side: u32) -> Option<Picture> {
        if self.room == 0 {
            return None;
        }
        let raw = self.files.read(&compiled(path))?;
        let header = pictures::header(&raw)?;
        // The game writes one color as a picture four pixels wide.
        if header.width <= 4 && header.height <= 4 {
            let rgba = pictures::decode(&raw, 4)?.rgba;
            let color = rgba.first_chunk::<4>()?;
            return Some(Picture::Plain(color.map(|v| f32::from(v) / 255.0)));
        }
        let texture = texture::read(&raw, side).ok()?;
        let size = texture.mips.iter().map(Vec::len).sum();
        let left = self.room.checked_sub(size);
        self.room = left.unwrap_or(0);
        left?;
        Some(Picture::Texture(pack.texture(&texture)))
    }

    /// The material's number in the pack, which is added the first time it is asked for.
    /// Its pictures repeat `often` times on each metre of what it covers.
    pub fn add(&mut self, pack: &mut Pack, path: &str, often: f32) -> usize {
        let key = path.to_ascii_lowercase();
        if let Some(&at) = self.made.get(&key) {
            return at;
        }
        let data = self.files.read(&compiled(path)).and_then(|raw| {
            let res = Source2Resource::parse(&raw).ok()?;
            Some(decode_kv3(res.block(b"DATA")?).ok()?.root)
        });
        let material = match &data {
            Some(data) => self.describe(pack, &Settings { data }, often),
            None => {
                self.missing.push(path.to_string());
                json!({ "extras": { "mapValue": [0.5, 0.5, 0.5, 0.0] } })
            }
        };
        let mut material = material;
        let name = path.rsplit('/').next().unwrap_or(path);
        material["name"] = name.trim_end_matches(".vmat").into();
        pack.materials.push(material);
        self.made.insert(key, pack.materials.len() - 1);
        pack.materials.len() - 1
    }

    fn describe(&mut self, pack: &mut Pack, m: &Settings, often: f32) -> Value {
        let mut e = Map::new();
        let glows = m.flag("F_SELF_ILLUM");
        let solid = !(m.flag("F_ALPHA_TEST") || m.flag("F_TRANSLUCENT"));
        for slot in &SLOTS {
            // Solid surfaces keep their metalness in the color picture's alpha.
            let used = match slot.key {
                "glow" => glows,
                "metal" => !solid,
                "glass" => m.flag("F_GLASS"),
                _ => true,
            };
            if !used {
                continue;
            }
            let path = m.picture(slot.name).or_else(|| {
                (slot.key == "rim")
                    .then(|| m.picture("g_tTintMask"))
                    .flatten()
            });
            let Some(path) = path else { continue };
            match self.picture(pack, path, slot.enough(often)) {
                Some(Picture::Texture(at)) => {
                    e.insert(slot.key.into(), at.into());
                }
                Some(Picture::Plain(color)) if slot.key == "normal" => {
                    e.insert("roughness".into(), short(color[2]));
                }
                Some(Picture::Plain(color)) => {
                    let value = if slot.channels == 1 {
                        short(color[0])
                    } else {
                        color[..slot.channels].iter().map(|&c| short(c)).collect()
                    };
                    e.insert(format!("{}Value", slot.key), value);
                }
                None => {}
            }
        }
        if glows {
            let tint = m.vector::<3>("g_vSelfIllumTint").unwrap_or([1.0; 3]);
            e.insert("glowTint".into(), json!(tint));
            e.insert(
                "glowScale".into(),
                m.number("g_flSelfIllumScale", 1.0).into(),
            );
            let part = m.number("g_flSelfIllumAlbedoFactor", 0.0);
            e.insert("glowAlbedo".into(), part.into());
        }
        if m.flag("F_SOLID_COLOR_OUTLINE") {
            let tint = m.vector::<3>("g_vSolidOutlineTint").unwrap_or([0.0; 3]);
            e.insert("lineTint".into(), json!(tint));
        }
        let mut differs = |key: &str, value: Option<Value>, usual: Value| {
            if let Some(value) = value.filter(|v| *v != usual) {
                e.insert(key.into(), value);
            }
        };
        let vector3 = |name: &str| m.vector::<3>(name).map(|v| json!(v));
        differs("tint", vector3("g_vColorTint"), json!([1.0, 1.0, 1.0]));
        differs(
            "adjust",
            vector3("g_vAlbedoContrastSaturationBrightness"),
            json!([1.0, 1.0, 1.0]),
        );
        let scroll = |name: &str| m.vector::<2>(name).map(|v| json!(v));
        differs("scroll", scroll("g_vAlbedoScrollSpeed"), json!([0.0, 0.0]));
        differs(
            "glowScroll",
            scroll("g_vSelfIllumScrollSpeed").filter(|_| glows),
            json!([0.0, 0.0]),
        );
        if m.flag("F_VERTEX_COLOR") {
            let share = m.number("g_fVertexColorStrength", 1.0);
            differs("vertexColor", Some(share.into()), json!(0.0));
        }
        if m.flag("F_ALPHA_TEST") {
            let least = m.number("g_flAlphaTestReference", 0.5);
            e.insert("alphatest".into(), least.into());
        }
        if m.flag("F_TRANSLUCENT") {
            let opacity = m.number("g_flOpacityScale", 1.0);
            e.insert("opacity".into(), opacity.into());
        }
        if !solid {
            let fade = m.number("g_flAlphaAnglePower", 0.0);
            if fade != 0.0 {
                e.insert("fade".into(), fade.into());
            }
        }
        for (key, flag) in [
            ("translucent", "F_TRANSLUCENT"),
            ("additive", "F_ADDITIVE_BLEND"),
            ("unlit", "F_UNLIT"),
            ("noLine", "F_DISABLE_NPR_OUTLINE"),
        ] {
            if m.flag(flag) {
                e.insert(key.into(), true.into());
            }
        }
        json!({ "extras": e, "doubleSided": m.flag("F_RENDER_BACKFACES") })
    }
}

fn short(v: f32) -> Value {
    round(f64::from(v)).into()
}
