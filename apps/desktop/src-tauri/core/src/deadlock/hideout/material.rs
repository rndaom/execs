//! Reads the parts of a compiled material (`.vmat_c`) the preview draws with.

use super::kv::{arr, floats, num, text};
use crate::deadlock::kv3::{decode_kv3, Kv3Node, Source2Resource};

#[derive(Debug, Clone, Default)]
pub struct Material {
    /// Color texture path without the `_c` suffix.
    pub color: Option<String>,
    pub translucent: bool,
    /// Alpha test cutoff, when the material uses alpha testing.
    pub alpha_cutoff: Option<f32>,
    pub double_sided: bool,
    pub unlit: bool,
    /// Gamma-space color tint.
    pub color_tint: Option<[f32; 3]>,
    pub model_tint_amount: Option<f32>,
    /// Editor-only materials (clips, triggers, nodraw) are never drawn.
    pub tools: bool,
}

fn params<'a>(data: &'a Kv3Node, key: &str) -> impl Iterator<Item = (&'a str, &'a Kv3Node)> {
    data.get(key)
        .map(arr)
        .unwrap_or_default()
        .iter()
        .map(|p| (text(p, "m_name"), p))
}

pub fn read_material(raw: &[u8]) -> Result<Material, String> {
    let res = Source2Resource::parse(raw).map_err(|e| format!("material: {e:?}"))?;
    let data = res
        .block(b"DATA")
        .ok_or("material has no DATA block")
        .and_then(|b| decode_kv3(b).map_err(|_| "material DATA is not readable"))?
        .root;
    let mut m = Material::default();
    let int = |name: &str| {
        params(&data, "m_intParams")
            .find(|(n, _)| *n == name)
            .map(|(_, p)| num(p, "m_nValue"))
            .unwrap_or(0.0)
    };
    // Overlay shaders keep their coverage in the color texture's alpha.
    m.translucent = int("F_TRANSLUCENT") != 0.0
        || int("F_BLEND_MODE") != 0.0
        || text(&data, "m_shaderName").contains("overlay");
    m.double_sided = int("F_RENDER_BACKFACES") != 0.0;
    m.unlit = int("F_UNLIT") != 0.0;
    m.tools = params(&data, "m_intAttributes").any(|(n, _)| n == "tools.toolsmaterial");
    if int("F_ALPHA_TEST") != 0.0 {
        let cutoff = params(&data, "m_floatParams")
            .find(|(n, _)| *n == "g_flAlphaTestReference" || *n == "g_flAlphaTestReference1")
            .map(|(_, p)| num(p, "m_flValue") as f32)
            .unwrap_or(0.5);
        m.alpha_cutoff = Some(cutoff);
    }
    m.model_tint_amount = params(&data, "m_floatParams")
        .find(|(n, _)| *n == "g_flModelTintAmount")
        .map(|(_, p)| num(p, "m_flValue") as f32);
    m.color_tint = params(&data, "m_vectorParams")
        .find(|(n, _)| *n == "g_vColorTint")
        .map(|(_, p)| floats(p, "m_value"))
        .filter(|v| v.len() >= 3)
        .map(|v| [v[0], v[1], v[2]]);
    for wanted in ["g_tColor", "g_tColor1", "g_tColorA", "g_tColor0"] {
        if let Some((_, p)) = params(&data, "m_textureParams").find(|(n, _)| *n == wanted) {
            let path = text(p, "m_pValue");
            if !path.is_empty() {
                m.color = Some(path.trim_end_matches("_c").to_string());
                break;
            }
        }
    }
    Ok(m)
}
