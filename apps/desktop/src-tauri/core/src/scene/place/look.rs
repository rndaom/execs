//! What a material looks like, reduced to the parts the interface draws.

use serde_json::{json, Map, Value};

use super::super::bsp::V3;
use super::super::files::GameFiles;
use super::super::keyvalues::numbers;
use super::super::material::{self, Material};
use super::super::SCALE;

#[derive(Debug, Clone, PartialEq)]
pub struct Env {
    /// `None` takes the surroundings captured closest to the surface.
    pub cube: Option<String>,
    pub tint: V3,
    pub mask: Option<&'static str>,
    pub contrast: f32,
    pub saturation: f32,
    pub fresnel: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Water {
    pub color: V3,
    pub start: f32,
    pub end: f32,
    pub refract: f32,
    pub reflect: bool,
    pub cheap: bool,
    pub tint: V3,
    pub scale: [f32; 2],
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Look {
    pub name: String,
    pub tag: Option<&'static str>,
    pub unlit: bool,
    /// Drawn only as a light glow, never on a surface.
    pub sprite: bool,
    pub map: Option<String>,
    pub map2: Option<String>,
    pub blend_map: Option<String>,
    pub detail_map: Option<String>,
    pub normal_map: Option<String>,
    pub env_map: Option<String>,
    pub detail: [f32; 2],
    /// Moves texture coordinates before they are stored.
    pub shift: Option<[[f32; 3]; 2]>,
    pub alphatest: Option<f32>,
    pub translucent: bool,
    pub additive: bool,
    pub modulate: bool,
    pub double: bool,
    pub selfillum: bool,
    pub nofog: bool,
    pub ssbump: bool,
    pub decal_scale: f32,
    pub alpha: f32,
    pub color: V3,
    pub env: Option<Env>,
    pub water: Option<Water>,
}

fn linear(c: V3) -> V3 {
    c.map(|v| v.max(0.0).powf(2.2))
}

/// `center .5 .5 scale 4 4 rotate 45 translate 0 0`
fn shift(text: &str) -> Option<[[f32; 3]; 2]> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let after = |key: &str, or: [f32; 2]| {
        let Some(at) = words.iter().position(|w| *w == key) else {
            return or;
        };
        let get = |i: usize| words.get(at + i).and_then(|w| w.parse::<f32>().ok());
        let x = get(1).unwrap_or(or[0]);
        [x, get(2).unwrap_or(x)]
    };
    let (center, scale) = (after("center", [0.5; 2]), after("scale", [1.0; 2]));
    let (turn, moved) = (after("rotate", [0.0; 2])[0], after("translate", [0.0; 2]));
    let (sin, cos) = turn.to_radians().sin_cos();
    let rows = [
        [cos * scale[0], -sin * scale[1]],
        [sin * scale[0], cos * scale[1]],
    ];
    let made = [0, 1].map(|i| {
        let row: [f32; 2] = rows[i];
        let back = row[0] * center[0] + row[1] * center[1];
        [row[0], row[1], center[i] + moved[i] - back]
    });
    let same = made == [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    (!same && made.iter().flatten().all(|v| v.is_finite())).then_some(made)
}

fn tag(name: &str, surface: &str, see_through: bool, model: bool) -> Option<&'static str> {
    let has = |list: &[&str]| list.iter().any(|w| name.contains(w));
    let fence = [
        "chainlink",
        "chain_link",
        "chicken_wire",
        "fence",
        "metalrail",
        "railing",
        "metalgrate",
        "barbed",
        "wire",
    ];
    let plant = [
        "foliage", "tree", "leaf", "leaves", "bush", "grass", "ivy", "vine", "fern", "shrub",
        "hedge", "plant", "cattail", "corn", "pine", "branch", "flower",
    ];
    if see_through {
        if matches!(surface, "chainlink" | "metalgrate") || has(&fence) {
            return Some("fence");
        }
        if surface == "glass" || has(&["glass", "window"]) {
            return Some("glass");
        }
        if matches!(surface, "foliage" | "plant") || has(&plant) {
            return Some("plant");
        }
    }
    model.then_some("prop")
}

/// `None` for materials that draw nothing.
pub fn read(files: &GameFiles, name: &str, model: bool) -> Option<Look> {
    let m = material::read(files, name)?;
    if m.flag("%compilesky") || m.flag("%compilenodraw") || m.flag("$no_draw") {
        return None;
    }
    let shader = m.shader.as_str();
    if shader.contains("refract") {
        return None;
    }
    if shader.starts_with("water") {
        return water(&m);
    }
    let transition = shader.contains("transition") || shader.contains("4wayblend");
    let base = m.texture("$basetexture")?;
    let see_through = m.flag("$alphatest") || m.flag("$translucent") || m.flag("$additive");
    let surface = m.text("$surfaceprop").unwrap_or("").to_lowercase();
    let tint = m.color("$color");
    let tint2 = if model { m.color("$color2") } else { [1.0; 3] };
    let bump = m.texture("$bumpmap").or_else(|| m.texture("$normalmap"));
    let env = m.text("$envmap").filter(|_| !m.flag("$ignorez")).map(|_| {
        let mask = if m.texture("$envmapmask").is_some() {
            Some("map")
        } else if m.flag("$normalmapalphaenvmapmask") && bump.is_some() {
            Some("normal")
        } else if m.flag("$basealphaenvmapmask") {
            Some("base")
        } else {
            None
        };
        Env {
            cube: m.texture("$envmap"),
            tint: m.color("$envmaptint"),
            mask,
            contrast: m.number("$envmapcontrast", 0.0),
            saturation: m.number("$envmapsaturation", 1.0),
            fresnel: if model {
                m.number("$envmapfresnel", 0.0)
            } else {
                1.0 - m.number("$fresnelreflection", 1.0)
            },
        }
    });
    let env = env.filter(|e| e.tint.iter().any(|&v| v > 0.004));
    let detail_map = m
        .texture("$detail")
        .filter(|_| m.number("$detailblendmode", 0.0) == 0.0);
    // Baked light on models has no direction, so their bumps only shape reflections.
    let bumpy = !model || env.as_ref().is_some_and(|e| e.mask == Some("normal"));
    Some(Look {
        tag: tag(&m.name, &surface, see_through, model),
        unlit: shader.contains("unlit"),
        sprite: shader.contains("sprite"),
        map: Some(base),
        map2: m.texture("$basetexture2").filter(|_| transition),
        blend_map: m.texture("$blendmodulatetexture").filter(|_| transition),
        detail: [
            m.number("$detailscale", 4.0),
            m.number("$detailblendfactor", 1.0),
        ],
        detail_map,
        normal_map: bump.filter(|_| bumpy),
        env_map: m.texture("$envmapmask").filter(|_| env.is_some()),
        shift: m.text("$basetexturetransform").and_then(shift),
        alphatest: m
            .flag("$alphatest")
            .then(|| m.number("$alphatestreference", 0.5)),
        translucent: m.flag("$translucent") || (m.flag("$vertexalpha") && !model),
        additive: m.flag("$additive"),
        modulate: shader.starts_with("decalmodulate"),
        double: m.flag("$nocull"),
        selfillum: m.flag("$selfillum"),
        nofog: m.flag("$nofog"),
        ssbump: m.flag("$ssbump"),
        decal_scale: m.number("$decalscale", 1.0),
        alpha: m.number("$alpha", 1.0),
        color: linear([0, 1, 2].map(|i| tint[i] * tint2[i])),
        env,
        water: None,
        name: m.name,
    })
}

fn water(m: &Material) -> Option<Look> {
    if m.text("$abovewater").is_some() && !m.flag("$abovewater") {
        return None;
    }
    let color = m.color("$fogcolor");
    let scale = m.text("$scale").map(numbers).unwrap_or_default();
    Some(Look {
        name: m.name.clone(),
        tag: Some("water"),
        unlit: true,
        normal_map: m.texture("$normalmap").or_else(|| m.texture("$bumpmap")),
        translucent: true,
        alpha: 0.82,
        color,
        env: Some(Env {
            cube: m.texture("$envmap"),
            tint: m.color("$reflecttint"),
            mask: None,
            contrast: 0.0,
            saturation: 1.0,
            fresnel: 1.0,
        }),
        water: Some(Water {
            color: linear(color),
            start: m.number("$fogstart", 0.0) * SCALE,
            end: m.number("$fogend", 1000.0) * SCALE,
            refract: m.number("$refractamount", 0.0),
            reflect: m.text("$reflecttexture").is_some(),
            cheap: m.flag("$forcecheap"),
            tint: m.color("$refracttint"),
            scale: [
                scale.first().copied().unwrap_or(1.0),
                scale.get(1).copied().unwrap_or(1.0),
            ],
        }),
        ..Look::default()
    })
}

impl Look {
    pub fn shifted(&self, uv: [f32; 2]) -> [f32; 2] {
        match self.shift {
            Some(rows) => rows.map(|r| r[0] * uv[0] + r[1] * uv[1] + r[2]),
            None => uv,
        }
    }

    /// The facts that need no texture or place; the rest is added by the writer.
    pub fn extras(&self) -> Map<String, Value> {
        let mut out = Map::new();
        let mut put = |key: &str, on: bool, value: Value| {
            if on {
                out.insert(key.into(), value);
            }
        };
        put("tag", self.tag.is_some(), json!(self.tag));
        put("alphatest", self.alphatest.is_some(), json!(self.alphatest));
        put("translucent", self.translucent, true.into());
        put("additive", self.additive, true.into());
        put("modulate", self.modulate, true.into());
        put("nofog", self.nofog, true.into());
        put("selfillum", self.selfillum, true.into());
        put("alpha", self.alpha != 1.0, json!(self.alpha));
        put("color", self.color != [1.0; 3], json!(self.color));
        out
    }
}
