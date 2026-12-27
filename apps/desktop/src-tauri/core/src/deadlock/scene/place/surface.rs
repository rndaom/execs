//! Reads what a map's materials say about their look. Each of the game's
//! shaders names its settings differently; here they become a few layers.

use std::collections::HashMap;

use super::model::{list, main_block, Budget};
use super::picture::{self, Picture};
use crate::deadlock::hideout::kv::{floats, num, text};
use crate::deadlock::kv3::Kv3Node;
use crate::deadlock::scene::files::compiled;
use crate::scene::bsp::{add, mix, mul, V3};
use crate::scene::files::GameFiles;

pub type Uv = [f32; 6];

/// Stands in for materials that are black by name.
pub const BLACK: V3 = [0.0; 3];

pub fn linear(gamma: f32) -> f32 {
    if gamma <= 0.04045 {
        gamma.max(0.0) / 12.92
    } else {
        ((gamma + 0.055) / 1.055).powf(2.4)
    }
}

/// Files may hold any number, and JSON has none for infinity.
pub fn sane(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(-1e6, 1e6)
    } else {
        0.0
    }
}

pub struct Layer {
    pub map: String,
    pub normal: Option<String>,
    /// Tints only where the picture's alpha says so.
    pub masked: bool,
    /// How much of the vertex colour it takes.
    pub paint: f32,
    pub tint: V3,
    /// Rows of red, green and blue, each with an offset.
    pub matrix: Option<[f32; 12]>,
    pub uv: Option<Uv>,
    /// Laid over the world by position, one repeat in this many units.
    pub planar: Option<f32>,
}

pub struct Reveal {
    pub map: String,
    pub second: bool,
    pub uv: Option<Uv>,
    pub invert: bool,
    pub offset: f32,
    pub soft: f32,
}

/// Glass with a blind and a room painted behind it.
pub struct Window {
    pub mask: String,
    pub depth: [f32; 2],
    pub limit: [f32; 2],
    pub second: [bool; 2],
    pub behind: String,
    /// Corrects the room's colour, as in `Layer`.
    pub matrix: Option<[f32; 12]>,
    pub glow: [V3; 2],
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mix {
    Solid,
    Alpha,
    Add,
}

pub struct Surface {
    pub layers: Vec<Layer>,
    pub reveal: Option<Reveal>,
    pub window: Option<Window>,
    /// A texture whose red channel says where tints apply.
    pub mask: Option<String>,
    pub glow: Option<(String, V3)>,
    pub mix: Mix,
    pub cutoff: Option<f32>,
    pub opacity: f32,
    pub two_sided: bool,
    pub unlit: bool,
    /// Lies on another surface.
    pub over: bool,
    /// Vertices say how much they shine.
    pub painted_glow: bool,
    pub tag: Option<&'static str>,
    /// The material couldn't be read: one colour stands in for it.
    pub plain: Option<V3>,
}

impl Default for Surface {
    fn default() -> Self {
        Self {
            layers: Vec::new(),
            reveal: None,
            window: None,
            mask: None,
            glow: None,
            mix: Mix::Solid,
            cutoff: None,
            opacity: 1.0,
            two_sided: false,
            unlit: false,
            over: false,
            painted_glow: false,
            tag: None,
            plain: None,
        }
    }
}

impl Surface {
    /// Products of what a file says may be too large to write down.
    fn tidy(&mut self) {
        let keep = |v: &mut f32| *v = sane(*v);
        for layer in &mut self.layers {
            layer.tint.iter_mut().for_each(keep);
            layer.matrix.iter_mut().flatten().for_each(keep);
            layer.uv.iter_mut().flatten().for_each(keep);
            layer.planar.iter_mut().for_each(keep);
            keep(&mut layer.paint);
        }
        if let Some(reveal) = &mut self.reveal {
            reveal.uv.iter_mut().flatten().for_each(keep);
            keep(&mut reveal.offset);
            keep(&mut reveal.soft);
        }
        if let Some(window) = &mut self.window {
            window.glow.iter_mut().flatten().for_each(keep);
            window.matrix.iter_mut().flatten().for_each(keep);
            window.depth.iter_mut().for_each(keep);
            window.limit.iter_mut().for_each(keep);
        }
        if let Some((_, glow)) = &mut self.glow {
            glow.iter_mut().for_each(keep);
        }
        self.cutoff.iter_mut().for_each(keep);
    }
}

struct Params {
    all: HashMap<String, Kv3Node>,
}

impl Params {
    fn number(&self, key: &str, or: f32) -> f32 {
        let found = self.all.get(key).and_then(|p| {
            let value = p.get("m_flValue").or_else(|| p.get("m_nValue"))?;
            Some(value.as_f64()? as f32)
        });
        found.filter(|v| v.is_finite()).unwrap_or(or)
    }
    fn is(&self, key: &str, or: bool) -> bool {
        self.number(key, f32::from(u8::from(or))) != 0.0
    }
    fn vector(&self, key: &str) -> Option<[f32; 4]> {
        let v: [f32; 4] = floats(self.all.get(key)?, "m_value").try_into().ok()?;
        v.iter().all(|v| v.is_finite()).then_some(v)
    }
    fn color(&self, key: &str) -> V3 {
        self.vector(key)
            .map_or([1.0; 3], |v| [v[0], v[1], v[2]].map(linear))
    }
    fn picture(&self, key: &str) -> Option<String> {
        picture::path(self.all.get(key)?)
    }
    /// Scale, turn in degrees, then an offset, as rows of a 2x3 matrix.
    fn uv(&self, key: &str) -> Option<Uv> {
        let [scale, turn, u, v] = self.vector(key)?;
        if [scale, turn, u, v] == [1.0, 0.0, 0.0, 0.0] {
            return None;
        }
        let (s, c) = turn.to_radians().sin_cos();
        let by = if scale == 0.0 { 1.0 } else { scale };
        let (u, v) = (u / by, v / by);
        Some([c, -s, c * u - s * v, s, c, s * u + c * v].map(|n| n * scale))
    }
}

/// Contrast, saturation and brightness around the picture's average colour.
fn correction(by: [f32; 4], average: V3) -> Option<[f32; 12]> {
    let [contrast, saturation, brightness, _] = by;
    if [contrast, saturation, brightness] == [1.0; 3] {
        return None;
    }
    let change = |c: V3| -> V3 {
        let c = mix(average, c, contrast);
        let gray = c[0] * 0.2125 + c[1] * 0.7154 + c[2] * 0.0721;
        mul(mix([gray; 3], c, saturation), brightness)
    };
    let none = change([0.0; 3]);
    let axis = |i: usize| {
        let mut one = [0.0; 3];
        one[i] = 1.0;
        add(change(one), mul(none, -1.0))
    };
    let (r, g, b) = (axis(0), axis(1), axis(2));
    let row = |i: usize| [r[i], g[i], b[i], none[i]];
    let all = [row(0), row(1), row(2)];
    all.as_flattened().try_into().ok()
}

/// Materials that are only there for the people who make maps.
fn hidden(path: &str) -> bool {
    path.is_empty() || path.contains("/tools/") || path.contains("/editor/")
}

/// Nothing for materials the game doesn't show.
pub fn read(files: &GameFiles, path: &str, budget: &Budget) -> Option<Surface> {
    if hidden(path) {
        return None;
    }
    let data = files
        .read(&compiled(path))
        .and_then(|raw| budget.values(main_block(&raw)?));
    let Some(data) = data else {
        return Some(stand_in(path));
    };
    // Bends the light that comes through and has no colour of its own.
    if text(&data, "m_shaderName") == "cosmic_veil.vfx" {
        return None;
    }
    let tool =
        |a: &Kv3Node| text(a, "m_name") == "tools.toolsmaterial" && num(a, "m_nValue") != 0.0;
    if list(&data, "m_intAttributes").iter().any(tool) {
        return None;
    }
    Some(describe(files, &data).unwrap_or_else(|| stand_in(path)))
}

fn stand_in(path: &str) -> Surface {
    let name = path.rsplit('/').next().unwrap_or(path);
    let dark = name.starts_with("black");
    Surface {
        layers: vec![Layer {
            map: String::new(),
            normal: None,
            masked: false,
            paint: 0.0,
            tint: [1.0; 3],
            matrix: None,
            uv: None,
            planar: None,
        }],
        plain: Some(if dark { BLACK } else { [0.2; 3] }),
        ..Surface::default()
    }
}

fn describe(files: &GameFiles, data: &Kv3Node) -> Option<Surface> {
    let shader = text(data, "m_shaderName").trim_end_matches(".vfx");
    let mut p = Params {
        all: HashMap::new(),
    };
    for key in [
        "m_intParams",
        "m_floatParams",
        "m_vectorParams",
        "m_textureParams",
    ] {
        for one in list(data, key) {
            p.all.insert(text(one, "m_name").to_string(), one.clone());
        }
    }
    let matrix = |key: &str, map: &str| {
        let by = p.vector(key)?;
        let average = Picture::open(files, map).map_or([0.2; 3], |p| p.average);
        correction(by, average)
    };
    let layer = |n: &str| {
        let map = p.picture(&format!("g_tColor{n}"))?;
        let planar = p.is(&format!("F_LAYER{n}_BIPLANAR"), false);
        let modelled = p.is(&format!("g_bModelTint{n}"), true);
        let strength = p.number(&format!("g_fVertexColorStrength{n}"), 1.0);
        Some(Layer {
            normal: p.picture(&format!("g_tNormalRoughness{n}")),
            masked: p.is(&format!("g_bMaskColorTint{n}"), true),
            paint: if modelled { strength } else { 0.0 },
            tint: p.color(&format!("g_vColorTint{n}")),
            matrix: matrix(&format!("g_vAlbedoContrastSaturationBrightness{n}"), &map),
            uv: p.uv(&format!("g_vScaleRotationTranslation{n}")),
            planar: planar.then(|| p.number(&format!("g_flBiPlanarTiling{n}"), 196.0)),
            map,
        })
    };
    let plain = |map: String| Layer {
        map,
        normal: p.picture("g_tNormalRoughness"),
        masked: false,
        paint: 1.0,
        tint: [1.0; 3],
        matrix: None,
        uv: None,
        planar: None,
    };
    let mut out = Surface {
        two_sided: p.is("F_RENDER_BACKFACES", false),
        unlit: p.is("F_UNLIT", false),
        ..Surface::default()
    };
    let default = |map: &str| map.contains("materials/default/");
    match shader {
        "environment_layer" => out.layers.extend(layer("1")),
        "environment_blend" => {
            out.layers.extend(layer("1"));
            let second = layer("2");
            if let (Some(second), Some(map)) = (second, p.picture("g_tRevealMask2")) {
                out.layers.push(second);
                out.reveal = Some(Reveal {
                    map,
                    second: p.is("g_bRevealUseSecondaryUv2", false),
                    uv: p.uv("g_vRevealScaleRotationTranslation2"),
                    invert: p.is("g_bRevealInvert2", false),
                    offset: p.number("g_flRevealOffset2", 0.0),
                    soft: p.number("g_flRevealSoftness2", 0.125),
                });
            }
        }
        "environment_simple" => {
            let mut only = plain(p.picture("g_tColor")?);
            only.masked = true;
            out.layers.push(only);
            out.painted_glow = true;
        }
        "environment_parallax_layered" => {
            for (map, n) in [("g_tColor", 1), ("g_tColor2", 2)] {
                let mut one = plain(p.picture(map)?);
                one.paint = p.number(&format!("g_fVertexColorStrength{n}"), 1.0);
                let by = format!("g_vAlbedoContrastSaturationBrightness{n}");
                one.matrix = matrix(&by, &one.map);
                out.layers.push(one);
            }
            let glow = |n: u32| {
                let level = p.number(&format!("g_flEmissiveLevel{n}"), 0.0);
                let tint = p.color(&format!("g_vEmissiveTint{n}"));
                mul(tint, level * level.clamp(-10.0, 10.0).exp2())
            };
            let behind = p.picture("g_tColor3")?;
            out.window = Some(Window {
                mask: p.picture("g_tMask")?,
                depth: [2, 3].map(|n| p.number(&format!("g_flLayer{n}Offset"), 0.0) / 1024.0),
                limit: [2, 3].map(|n| p.number(&format!("g_flParallaxViewAngleLimit{n}"), 0.5)),
                second: [2, 3].map(|n| p.is(&format!("g_bLayer{n}UseSecondaryUV"), false)),
                matrix: matrix("g_vAlbedoContrastSaturationBrightness3", &behind),
                behind,
                glow: [glow(2), glow(3)],
            });
            out.reveal = p.picture("g_tMask2").map(|map| Reveal {
                map,
                second: false,
                uv: None,
                invert: false,
                offset: 0.0,
                soft: 0.0,
            });
            out.tag = Some("glass");
        }
        "citadel_overlay" => {
            let mut only = plain(p.picture("g_tColor")?);
            only.tint = p.color("g_vColorTint");
            out.layers.push(only);
            out.over = true;
            out.mix = Mix::Alpha;
        }
        "pbr" => {
            let mut only = plain(p.picture("g_tColor")?);
            only.tint = p.color("g_vColorTint1");
            only.paint = p.number("g_fVertexColorStrength1", 1.0);
            only.matrix = matrix("g_vAlbedoContrastSaturationBrightness1", &only.map);
            out.layers.push(only);
            if p.is("g_bMaskColorTint1", true) || p.is("g_bMaskVertexColorTint1", true) {
                out.mask = p.picture("g_tTintMask").filter(|m| !default(m));
            }
            let shine = p.number("g_flSelfIllumScale1", 0.0);
            if p.is("F_SELF_ILLUM", false) && shine > 0.0 {
                let map = p.picture("g_tSelfIllumMask");
                out.glow = map.map(|map| (map, mul(p.color("g_vSelfIllumTint1"), shine)));
            }
        }
        _ => {
            let maps = ["g_tColor", "g_tColor1", "g_tColorA"];
            out.layers
                .push(plain(maps.iter().find_map(|key| p.picture(key))?));
        }
    }
    if out.layers.is_empty() {
        return None;
    }
    if p.is("F_ADDITIVE_BLEND", false) {
        out.mix = Mix::Add;
    } else if p.is("F_TRANSLUCENT", false) || p.is("F_GLASS", false) {
        out.mix = Mix::Alpha;
    }
    if out.mix != Mix::Solid && !out.over {
        out.opacity = p.number("g_flOpacityScale1", 1.0).clamp(0.0, 1.0);
        out.tag = Some("glass");
    }
    if p.is("F_ALPHA_TEST", false) {
        out.cutoff = Some(p.number("g_flAlphaTestReference1", 0.5));
    }
    if p.is("F_HAS_SPHERICAL_TREE_NORMALS", false) || p.is("F_JITTER_VERTICES", false) {
        out.tag = Some("plant");
    }
    out.tidy();
    Some(out)
}
