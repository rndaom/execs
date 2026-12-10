//! Local Deadlock performance `.vpk` builders generated directly from the
//! player's installed `game/citadel/pak01_dir.vpk`.
//!
//! Each pack is built in pure Rust without external tools or vendored assets:
//! - **Sound update cap:** patches `soundstacks/soundstacks_citadel_base_3d.vsndstck_c`
//!   so active spatial audio updates run on a staggered 15–17 ms (~60 Hz) timer
//!   instead of every rendered frame.
//! - **Particle pruning:** replaces cosmetic glow, smoke, spark, dust, and map
//!   haze `.vpcf_c` layers with stock `particles/empty.vpcf_c` while keeping core
//!   ability shapes, warnings, and gameplay indicators intact (with an optional
//!   reduced-tracers tier).
//! - **Brighter lighting:** disables vignette, base bloom, local exposure, local
//!   contrast, and dark LUTs in world `postprocessing/*.vpost_c` files, lifts
//!   shadow tonemapping, and neutralizes ambient lamp/storm glow particles while
//!   leaving `postprocessing/gamestate/*` status effects untouched.
//! - **Low detail map:** truncates high mip levels on architectural/world
//!   `.vtex_c` textures down to 64×64 without touching heroes, HUD, or gameplay
//!   indicators.

use std::collections::BTreeMap;
use std::path::Path;

use crate::finder::read_deadlock_client_version;
use crate::profile::ProfileError;
use crate::vpk::{
    list_vpk_member_paths_filtered, read_vpk_dir_file_filtered_bounded,
    read_vpk_dir_file_prefixes_filtered, write_vpk_v2,
};

use super::citadel_dir;
use super::kv3::{decode_kv3, encode_kv3_v5, Kv3Node, Source2Resource};
use super::perf::DeadlockParticlePruning;

pub const EXECS_PERF_SOUND_CAP_MOD_ID: &str = "execs-perf-sound-cap";
pub const EXECS_PERF_PARTICLES_MOD_ID: &str = "execs-perf-particles";
pub const EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID: &str = "execs-perf-brighter-lighting";
pub const EXECS_PERF_LOW_DETAIL_MAP_MOD_ID: &str = "execs-perf-low-detail-map";

const SOUNDSTACK_BASE_3D_PATH: &str = "soundstacks/soundstacks_citadel_base_3d.vsndstck_c";
const EMPTY_PARTICLE_PATH: &str = "particles/empty.vpcf_c";
const SOUND_CAP_RAND_OP: &str = "execs_update_cap_rand";
const SOUND_CAP_WAIT_OP: &str = "execs_update_cap_wait";

const LOW_DETAIL_TARGET_MAX_DIM: u16 = 64;
const LOW_DETAIL_MIN_SOURCE_DIM: u16 = 256;
// 64x64 BC7/DXT5 full mip chain is 5,488 B + ~2.5 KB resource header => 32 KB is plenty.
const LOW_DETAIL_PREFIX_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeadlockPerfModPack {
    SoundUpdateCap,
    ParticlePruning(DeadlockParticlePruning),
    BrighterLighting,
    LowDetailMap,
}

impl DeadlockPerfModPack {
    pub fn mod_id(self) -> &'static str {
        match self {
            Self::SoundUpdateCap => EXECS_PERF_SOUND_CAP_MOD_ID,
            Self::ParticlePruning(_) => EXECS_PERF_PARTICLES_MOD_ID,
            Self::BrighterLighting => EXECS_PERF_BRIGHTER_LIGHTING_MOD_ID,
            Self::LowDetailMap => EXECS_PERF_LOW_DETAIL_MAP_MOD_ID,
        }
    }

    pub fn pack_id(self) -> &'static str {
        match self {
            Self::SoundUpdateCap => "sound_update_cap",
            Self::ParticlePruning(DeadlockParticlePruning::ReducedTracers) => {
                "particle_pruning_reduced"
            }
            Self::ParticlePruning(_) => "particle_pruning_standard",
            Self::BrighterLighting => "brighter_lighting",
            Self::LowDetailMap => "low_detail_map",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::SoundUpdateCap => "execs Sound update cap",
            Self::ParticlePruning(DeadlockParticlePruning::ReducedTracers) => {
                "execs Particle pruning (Reduced tracers)"
            }
            Self::ParticlePruning(_) => "execs Particle pruning",
            Self::BrighterLighting => "execs Brighter lighting",
            Self::LowDetailMap => "execs Low detail map",
        }
    }

    pub fn file_name(self) -> &'static str {
        match self {
            Self::SoundUpdateCap => "execs-sound-update-cap.vpk",
            Self::ParticlePruning(_) => "execs-particle-pruning.vpk",
            Self::BrighterLighting => "execs-brighter-lighting.vpk",
            Self::LowDetailMap => "execs-low-detail-map.vpk",
        }
    }

    pub fn version(self) -> &'static str {
        match self {
            Self::BrighterLighting => "2",
            Self::SoundUpdateCap | Self::ParticlePruning(_) | Self::LowDetailMap => "1",
        }
    }
}

pub fn stock_pak01_path(deadlock_root: &Path) -> std::path::PathBuf {
    citadel_dir(deadlock_root).join("pak01_dir.vpk")
}

fn modinfo_json(title: &str, version: &str) -> Vec<u8> {
    let mut obj = serde_json::Map::new();
    obj.insert("title".into(), serde_json::Value::String(title.to_string()));
    obj.insert("author".into(), serde_json::Value::String("execs".into()));
    obj.insert(
        "version".into(),
        serde_json::Value::String(version.to_string()),
    );
    serde_json::to_vec_pretty(&serde_json::Value::Object(obj)).unwrap_or_default()
}

fn addoninfo_txt(title: &str, version: &str, client_version: Option<&str>) -> Vec<u8> {
    let mut out = String::from("\"AddonInfo\"\n{\n");
    out.push_str(&format!(
        "\t\"addontitle\"\t\t\"{}\"\n",
        title.replace('"', "")
    ));
    out.push_str("\t\"addonauthor\"\t\t\"execs\"\n");
    out.push_str(&format!(
        "\t\"addonversion\"\t\t\"{}\"\n",
        version.replace('"', "")
    ));
    if let Some(ver) = client_version.filter(|v| !v.trim().is_empty()) {
        out.push_str(&format!("\t\"builtforclient\"\t\t\"{}\"\n", ver.trim()));
    }
    out.push_str("}\n");
    out.into_bytes()
}

pub fn build_perf_mod_vpk(
    deadlock_root: &Path,
    pack: DeadlockPerfModPack,
) -> Result<Vec<u8>, ProfileError> {
    let pak_path = stock_pak01_path(deadlock_root);
    if !pak_path.is_file() {
        return Err(ProfileError::Io(
            "Could not find Deadlock's game/citadel/pak01_dir.vpk to build performance packs."
                .into(),
        ));
    }
    let client_version = read_deadlock_client_version(deadlock_root);
    let mut files = match pack {
        DeadlockPerfModPack::SoundUpdateCap => build_sound_update_cap_files(&pak_path)?,
        DeadlockPerfModPack::ParticlePruning(mode) => {
            if mode == DeadlockParticlePruning::Off {
                return Err(ProfileError::Io("Particle pruning is disabled.".into()));
            }
            build_particle_pruning_files(&pak_path, mode)?
        }
        DeadlockPerfModPack::BrighterLighting => build_brighter_lighting_files(&pak_path)?,
        DeadlockPerfModPack::LowDetailMap => build_low_detail_map_files(&pak_path)?,
    };
    files.insert(
        "modinfo.json".to_string(),
        modinfo_json(pack.title(), pack.version()),
    );
    files.insert(
        "addoninfo.txt".to_string(),
        addoninfo_txt(pack.title(), pack.version(), client_version.as_deref()),
    );
    Ok(write_vpk_v2(&files))
}

// ---------------------------------------------------------------------------
// 1. Sound stack update cap
// ---------------------------------------------------------------------------

fn build_sound_update_cap_files(
    pak_path: &Path,
) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    let archive = read_vpk_dir_file_filtered_bounded(
        pak_path,
        &|rel| rel.eq_ignore_ascii_case(SOUNDSTACK_BASE_3D_PATH),
        2 * 1024 * 1024,
        4 * 1024 * 1024,
    )
    .map_err(|err| ProfileError::Io(err.message()))?;

    let raw = archive.files.get(SOUNDSTACK_BASE_3D_PATH).ok_or_else(|| {
        ProfileError::Io(format!(
            "Stock Deadlock pak01_dir.vpk is missing {SOUNDSTACK_BASE_3D_PATH}."
        ))
    })?;

    let patched = patch_soundstack_base_3d_bytes(raw)?;
    let mut out = BTreeMap::new();
    out.insert(SOUNDSTACK_BASE_3D_PATH.to_string(), patched);
    Ok(out)
}

pub fn patch_soundstack_base_3d_bytes(raw: &[u8]) -> Result<Vec<u8>, ProfileError> {
    let mut res = Source2Resource::parse(raw)?;
    let data_bytes = res
        .block(b"DATA")
        .ok_or_else(|| ProfileError::Io("Soundstack resource is missing DATA block.".into()))?;
    let mut doc = decode_kv3(data_bytes)?;

    let stack = doc.root.get_mut("citadel_base_3d").ok_or_else(|| {
        ProfileError::Io("Soundstack DATA is missing citadel_base_3d definition.".into())
    })?;
    let ops = stack
        .get_mut("operators")
        .and_then(Kv3Node::as_array_mut)
        .ok_or_else(|| {
            ProfileError::Io("citadel_base_3d soundstack is missing operators array.".into())
        })?;

    // Remove any prior execs operators to keep patching idempotent.
    ops.retain(|op| {
        let name = op.get("name").and_then(Kv3Node::as_str).unwrap_or("");
        name != SOUND_CAP_RAND_OP && name != SOUND_CAP_WAIT_OP
    });

    let rand_op = Kv3Node::object(vec![
        ("name".into(), Kv3Node::string(SOUND_CAP_RAND_OP)),
        ("operator".into(), Kv3Node::string("math_random_float")),
        ("execute_once".into(), Kv3Node::string("true")),
        ("input_min".into(), Kv3Node::string("0.015000")),
        ("input_max".into(), Kv3Node::string("0.017000")),
        ("round_to_int".into(), Kv3Node::string("0")),
    ]);
    let wait_op = Kv3Node::object(vec![
        ("name".into(), Kv3Node::string(SOUND_CAP_WAIT_OP)),
        ("operator".into(), Kv3Node::string("soundevent_control")),
        (
            "input_execute".into(),
            Kv3Node::string("@get_event_info.output_unstopped"),
        ),
        (
            "input_wait_time".into(),
            Kv3Node::string(format!("@{SOUND_CAP_RAND_OP}.output")),
        ),
    ]);

    // Insert right before `set_output_opvar_distance` so active audible sounds
    // complete their frame-0 spatialization first, while culled sounds that
    // `sos_goto` directly to `set_output_opvar_distance` keep their longer
    // distance-culling sleep timer.
    let insert_pos = ops
        .iter()
        .position(|op| {
            op.get("name")
                .and_then(Kv3Node::as_str)
                .is_some_and(|n| n == "set_output_opvar_distance")
        })
        .unwrap_or(ops.len());
    ops.insert(insert_pos, wait_op);
    ops.insert(insert_pos, rand_op);

    let encoded = encode_kv3_v5(&doc);
    res.set_block(b"DATA", encoded);
    Ok(res.serialize())
}

// ---------------------------------------------------------------------------
// 2. Brighter lighting
// ---------------------------------------------------------------------------

pub fn is_brighter_lighting_vpost(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    if !low.starts_with("postprocessing/") || !low.ends_with(".vpost_c") {
        return false;
    }
    // Never touch gameplay status-effect overlays (blinded, darkness, death,
    // Doorman hotel, Shiv/Yamato effects) or UI/tool scenes.
    if low.starts_with("postprocessing/gamestate/") {
        return false;
    }
    let stem = low
        .strip_prefix("postprocessing/")
        .and_then(|s| s.strip_suffix(".vpost_c"))
        .unwrap_or("");
    !matches!(
        stem,
        "hero_select"
            | "main_menu"
            | "post_game_portrait"
            | "character_picker_glyph_bg"
            | "test_neutral"
            | "toolscene"
            | "toolscene_deadlock"
    )
}

pub fn is_brighter_lighting_glow_particle(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    if !low.starts_with("particles/environmental/") || !low.ends_with(".vpcf_c") {
        return false;
    }
    let stem = low
        .strip_prefix("particles/environmental/")
        .and_then(|s| s.strip_suffix(".vpcf_c"))
        .unwrap_or("");
    stem.starts_with("lamp_glow")
        || stem.starts_with("street_light_glow")
        || stem.starts_with("storm_glow")
        || stem.starts_with("storm_amber")
        || stem.starts_with("factory_pollution_glow")
        || stem.starts_with("base_glow")
        || stem.starts_with("campus_fireflies")
        || stem.starts_with("broken_winter_glow")
}

fn build_brighter_lighting_files(
    pak_path: &Path,
) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    let archive = read_vpk_dir_file_filtered_bounded(
        pak_path,
        &|rel| is_brighter_lighting_vpost(rel) || rel.eq_ignore_ascii_case(EMPTY_PARTICLE_PATH),
        4 * 1024 * 1024,
        32 * 1024 * 1024,
    )
    .map_err(|err| ProfileError::Io(err.message()))?;

    let mut out = BTreeMap::new();
    for (rel, bytes) in &archive.files {
        if is_brighter_lighting_vpost(rel) {
            let patched = patch_brighter_vpost_bytes(bytes)?;
            out.insert(rel.clone(), patched);
        }
    }

    if out.is_empty() {
        return Err(ProfileError::Io(
            "No world postprocessing/*.vpost_c files were found in pak01_dir.vpk.".into(),
        ));
    }

    if let Some(empty_vpcf) = archive.files.get(EMPTY_PARTICLE_PATH) {
        let glow_paths =
            list_vpk_member_paths_filtered(pak_path, &is_brighter_lighting_glow_particle, 512)
                .map_err(|err| ProfileError::Io(err.message()))?;
        for path in glow_paths {
            out.insert(path, empty_vpcf.clone());
        }
    }

    Ok(out)
}

const COLOR_CORRECTION_LUT_DIM: usize = 32;
const COLOR_CORRECTION_LUT_BYTES: usize =
    COLOR_CORRECTION_LUT_DIM * COLOR_CORRECTION_LUT_DIM * COLOR_CORRECTION_LUT_DIM * 4;

/// Build a canonical 32×32×32 RGBA identity 3D color-correction LUT matching
/// Valve's stock `postprocessing/*.vpost_c` layout. Source 2 expects a valid
/// 3D LUT blob even when `m_bHasColorCorrection` is false; an empty blob causes
/// the post-process pass to bind the black-and-magenta error texture.
pub fn identity_color_correction_lut_32() -> Vec<u8> {
    let mut out = Vec::with_capacity(COLOR_CORRECTION_LUT_BYTES);
    for z in 0..COLOR_CORRECTION_LUT_DIM {
        let b = ((z * 255) / (COLOR_CORRECTION_LUT_DIM - 1)) as u8;
        for y in 0..COLOR_CORRECTION_LUT_DIM {
            let g = ((y * 255) / (COLOR_CORRECTION_LUT_DIM - 1)) as u8;
            for x in 0..COLOR_CORRECTION_LUT_DIM {
                let r = ((x * 255) / (COLOR_CORRECTION_LUT_DIM - 1)) as u8;
                out.extend_from_slice(&[r, g, b, 255]);
            }
        }
    }
    out
}

pub fn patch_brighter_vpost_bytes(raw: &[u8]) -> Result<Vec<u8>, ProfileError> {
    let mut res = Source2Resource::parse(raw)?;
    let data_bytes = res
        .block(b"DATA")
        .ok_or_else(|| ProfileError::Io("Postprocess resource is missing DATA block.".into()))?;
    let mut doc = decode_kv3(data_bytes)?;

    doc.root
        .set_field("m_bHasVignetteParams", Kv3Node::bool(false));
    doc.root
        .set_field("m_bHasBloomParams", Kv3Node::bool(false));
    doc.root
        .set_field("m_bHasLocalContrastParams", Kv3Node::bool(false));
    if doc.root.get("m_bHasLocalExposureParams").is_some() {
        doc.root
            .set_field("m_bHasLocalExposureParams", Kv3Node::bool(false));
    }
    if doc.root.get("m_bHasFogScatteringParams").is_some() {
        doc.root
            .set_field("m_bHasFogScatteringParams", Kv3Node::bool(false));
    }
    doc.root
        .set_field("m_bHasColorCorrection", Kv3Node::bool(false));
    doc.root.set_field(
        "m_nColorCorrectionVolumeDim",
        Kv3Node::int32(COLOR_CORRECTION_LUT_DIM as i32),
    );
    doc.root.set_field(
        "m_colorCorrectionVolumeData",
        Kv3Node::blob(identity_color_correction_lut_32()),
    );

    doc.root
        .set_field("m_bHasTonemapParams", Kv3Node::bool(true));
    if let Some(tm) = doc.root.get_mut("m_toneMapParams") {
        let orig_exp = tm
            .get("m_flExposureBias")
            .and_then(Kv3Node::as_f64)
            .unwrap_or(0.0);
        let lifted_exp = (orig_exp + 0.35).clamp(0.45, 1.35);
        tm.set_field("m_flExposureBias", Kv3Node::double(lifted_exp));
        tm.set_field("m_flExposureBiasShadows", Kv3Node::double(0.25));
        tm.set_field("m_flShoulderStrength", Kv3Node::double(0.20));
        tm.set_field("m_flLinearStrength", Kv3Node::double(0.50));
        tm.set_field("m_flLinearAngle", Kv3Node::double(0.15));
        tm.set_field("m_flToeStrength", Kv3Node::double(0.15));
        tm.set_field("m_flWhitePoint", Kv3Node::double(4.0));
    }

    let encoded = encode_kv3_v5(&doc);
    res.set_block(b"DATA", encoded);
    Ok(res.serialize())
}

// ---------------------------------------------------------------------------
// 3. Particle pruning
// ---------------------------------------------------------------------------

const PROTECTED_PARTICLE_TOKENS: &[&str] = &[
    "heavy_melee",
    "melee",
    "parry",
    "warning",
    "indicator",
    "telegraph",
    "aoe",
    "ring",
    "wall",
    "shield",
    "barrier",
    "portal",
    "orb",
    "soul",
    "rejuv",
    "urn",
    "midboss",
    "lightning_ball",
    "time_wall",
    "beacon",
    "capture",
    "zip_line",
    "bounce_pad",
    "teleporter",
    "health_pack",
    "shop",
    "powerup",
    "death_ring",
    "bomb",
    "altar",
    "cast_range",
    "crosshair",
    "target",
    "tether",
    "outline",
    "overhead",
    "icon",
    "counter",
];

const COSMETIC_CHILD_SUFFIXES: &[&str] = &[
    "_glow",
    "_smoke",
    "_spark",
    "_sparks",
    "_flash",
    "_flare",
    "_embers",
    "_ember",
    "_dust",
    "_debris",
    "_steam",
    "_mist",
    "_haze",
    "_glare",
    "_light",
    "_smokebody",
    "_smokehead",
    "_bits",
    "_puff",
    "_puffs",
    "_sparkle",
    "_sparkles",
];

const DECORATIVE_ENV_PREFIXES: &[&str] = &[
    "plaza_fog",
    "industrial_smoke",
    "manhole_smoke",
    "push_smoke",
    "drop_tube_smoke",
    "candle_flame",
    "creep_campfire",
    "tree_bullet_",
    "vent_steam_screen_effect",
    "metal_recycler_scrap_",
    "metal_scrap_glow",
];

pub fn should_prune_particle(rel: &str, mode: DeadlockParticlePruning) -> bool {
    if mode == DeadlockParticlePruning::Off {
        return false;
    }
    let low = rel.to_ascii_lowercase();
    if !low.starts_with("particles/") || !low.ends_with(".vpcf_c") || low == EMPTY_PARTICLE_PATH {
        return false;
    }
    if low.starts_with("particles/ui/") || low.starts_with("particles/dev/") {
        return false;
    }
    let leaf = low
        .rsplit('/')
        .next()
        .and_then(|f| f.strip_suffix(".vpcf_c"))
        .unwrap_or("");
    if leaf.is_empty() {
        return false;
    }

    // Blood impacts & movement dust are always cosmetic.
    if low.starts_with("particles/blood_impact/")
        || leaf.starts_with("impact_blood")
        || leaf.contains("footstep")
        || leaf.contains("_slide_dust")
        || leaf.contains("_dash_dust")
    {
        return true;
    }

    // Reduced tracers tier also strips bullet impact debris, muzzle/shell
    // clutter, and secondary tracer glow/spark/smoke sub-layers.
    if mode == DeadlockParticlePruning::ReducedTracers {
        if low.starts_with("particles/impact_fx/")
            || (low.starts_with("particles/impact_") && !low.contains("ability"))
        {
            return true;
        }
        if low.starts_with("particles/weapon_fx/")
            && (leaf.contains("muzzle")
                || leaf.contains("shell")
                || leaf.contains("casing")
                || leaf.contains("impact")
                || leaf.contains("blood")
                || leaf.contains("headshot")
                || leaf.contains("spark")
                || leaf.contains("smoke")
                || leaf.contains("flash"))
        {
            return true;
        }
        if leaf.contains("tracer")
            && COSMETIC_CHILD_SUFFIXES
                .iter()
                .any(|suffix| leaf.ends_with(suffix))
        {
            return true;
        }
    }

    // Strictly decorative environment effects (keep street_steam_02/03 vent cues).
    if let Some(env_rest) = low.strip_prefix("particles/environment/") {
        let env_stem = env_rest.strip_suffix(".vpcf_c").unwrap_or(env_rest);
        if env_stem == "street_steam_01"
            || DECORATIVE_ENV_PREFIXES
                .iter()
                .any(|pref| env_stem.starts_with(pref))
        {
            return true;
        }
    }
    if is_brighter_lighting_glow_particle(&low) {
        return true;
    }

    // Protect gameplay-critical indicators, silhouettes, and objective cues.
    if PROTECTED_PARTICLE_TOKENS
        .iter()
        .any(|tok| leaf.contains(tok))
    {
        return false;
    }

    // Cosmetic child layers inside ability/item/upgrade/trooper/npc trees.
    let in_effect_tree = low.starts_with("particles/abilities/")
        || low.starts_with("particles/items/")
        || low.starts_with("particles/upgrades/")
        || low.starts_with("particles/generic/")
        || low.starts_with("particles/modifiers/")
        || low.starts_with("particles/trooper/")
        || low.starts_with("particles/npc/");

    in_effect_tree
        && COSMETIC_CHILD_SUFFIXES
            .iter()
            .any(|suffix| leaf.ends_with(suffix))
}

fn build_particle_pruning_files(
    pak_path: &Path,
    mode: DeadlockParticlePruning,
) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    let empty_archive = read_vpk_dir_file_filtered_bounded(
        pak_path,
        &|rel| rel.eq_ignore_ascii_case(EMPTY_PARTICLE_PATH),
        256 * 1024,
        256 * 1024,
    )
    .map_err(|err| ProfileError::Io(err.message()))?;

    let empty_vpcf = empty_archive
        .files
        .get(EMPTY_PARTICLE_PATH)
        .ok_or_else(|| {
            ProfileError::Io(format!(
                "Stock Deadlock pak01_dir.vpk is missing {EMPTY_PARTICLE_PATH}."
            ))
        })?;

    let targets =
        list_vpk_member_paths_filtered(pak_path, &|rel| should_prune_particle(rel, mode), 12_000)
            .map_err(|err| ProfileError::Io(err.message()))?;

    if targets.is_empty() {
        return Err(ProfileError::Io(
            "No matching cosmetic particle layers were found in pak01_dir.vpk.".into(),
        ));
    }

    let mut out = BTreeMap::new();
    for path in targets {
        out.insert(path, empty_vpcf.clone());
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 4. Low detail map (world & architecture `.vtex_c` mip truncation to 64×64)
// ---------------------------------------------------------------------------

const MAP_TEXTURE_PREFIXES: &[&str] = &[
    "materials/abstract/",
    "materials/architecture/",
    "materials/blends/",
    "materials/brick/",
    "materials/concrete/",
    "materials/flat/",
    "materials/glass/",
    "materials/marble/",
    "materials/megascans/",
    "materials/metal/",
    "materials/overlays/",
    "materials/signage/",
    "materials/stone/",
    "materials/tile/",
    "materials/window/",
    "materials/wood/",
    "models/architecture/",
    "models/foliage/materials/",
    "models/props_city/materials/",
    "models/props_market/materials/",
    "models/props_street/materials/",
    "models/props_structures/materials/",
    "models/props_vehicles/materials/",
];

pub fn is_low_detail_map_texture(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    if !low.ends_with(".vtex_c") {
        return false;
    }
    MAP_TEXTURE_PREFIXES.iter().any(|p| low.starts_with(p))
}

fn vtex_block_bytes(format: u8) -> Option<u64> {
    match format {
        1 | 17 | 27 => Some(8), // DXT1 / ATI1N / BC4-family (8 B per 4x4 block)
        2 | 18 | 19 | 20 | 21 | 28 => Some(16), // DXT5 / ATI2N / BC6H / BC7 (16 B per 4x4 block)
        _ => None,
    }
}

fn mip_chain_bytes(width: u16, height: u16, mips: u8, block_bytes: u64) -> u64 {
    let mut total = 0u64;
    for m in 0..u32::from(mips) {
        let mw = u64::from(width.checked_shr(m).unwrap_or(0).max(1));
        let mh = u64::from(height.checked_shr(m).unwrap_or(0).max(1));
        let bw = mw.div_ceil(4);
        let bh = mh.div_ceil(4);
        total = total.saturating_add(bw.saturating_mul(bh).saturating_mul(block_bytes));
    }
    total
}

/// Downscale a stock uncompressed block-compressed `.vtex_c` resource by
/// dropping the highest mip levels above `LOW_DETAIL_TARGET_MAX_DIM` (64×64).
/// Returns `Ok(None)` when a texture is already small, compressed-mip, cubemap,
/// sprite-sheet, or non-standard so it is safely left untouched.
pub fn downscale_vtex_prefix(
    prefix: &[u8],
    full_entry_len: u64,
) -> Result<Option<Vec<u8>>, ProfileError> {
    if prefix.len() < 16 {
        return Ok(None);
    }
    let file_size = u32::from_le_bytes(prefix[0..4].try_into().unwrap()) as usize;
    let hdr_ver = u16::from_le_bytes(prefix[4..6].try_into().unwrap());
    let blk_off = u32::from_le_bytes(prefix[8..12].try_into().unwrap()) as usize;
    let blk_cnt = u32::from_le_bytes(prefix[12..16].try_into().unwrap()) as usize;
    if hdr_ver != 12
        || blk_cnt > 32
        || file_size >= prefix.len()
        || (file_size as u64) >= full_entry_len
    {
        return Ok(None);
    }

    let dir_start = 8usize.saturating_add(blk_off);
    let mut data_abs: Option<(usize, usize)> = None;
    for i in 0..blk_cnt {
        let e = dir_start + i * 12;
        if e + 12 > file_size {
            return Ok(None);
        }
        if &prefix[e..e + 4] == b"DATA" {
            let rel = u32::from_le_bytes(prefix[e + 4..e + 8].try_into().unwrap()) as usize;
            let sz = u32::from_le_bytes(prefix[e + 8..e + 12].try_into().unwrap()) as usize;
            let abs = (e + 4).saturating_add(rel);
            if abs.checked_add(sz).is_some_and(|end| end <= file_size) && sz >= 40 {
                data_abs = Some((abs, sz));
            }
            break;
        }
    }
    let Some((data_off, data_sz)) = data_abs else {
        return Ok(None);
    };
    let vd = &prefix[data_off..data_off + data_sz];

    let vtex_ver = u16::from_le_bytes(vd[0..2].try_into().unwrap());
    let flags = u16::from_le_bytes(vd[2..4].try_into().unwrap());
    let width = u16::from_le_bytes(vd[20..22].try_into().unwrap());
    let height = u16::from_le_bytes(vd[22..24].try_into().unwrap());
    let depth = u16::from_le_bytes(vd[24..26].try_into().unwrap());
    let format = vd[26];
    let num_mips = vd[27];
    let extra_off = u32::from_le_bytes(vd[32..36].try_into().unwrap()) as usize;
    let extra_cnt = u32::from_le_bytes(vd[36..40].try_into().unwrap()) as usize;

    if vtex_ver != 1
        || flags != 0
        || depth != 1
        || !width.is_power_of_two()
        || !height.is_power_of_two()
        || width.max(height) < LOW_DETAIL_MIN_SOURCE_DIM
        || !(4..=16).contains(&num_mips)
    {
        return Ok(None);
    }
    let Some(block_bytes) = vtex_block_bytes(format) else {
        return Ok(None);
    };

    // Refuse textures with sprite sheets (2), fill-to-pow2 (4), or compressed mips (5).
    if extra_cnt > 16 {
        return Ok(None);
    }
    let extra_start = 32usize.saturating_add(extra_off);
    for i in 0..extra_cnt {
        let ep = extra_start + i * 12;
        if ep + 12 > data_sz {
            return Ok(None);
        }
        let etype = u32::from_le_bytes(vd[ep..ep + 4].try_into().unwrap());
        if matches!(etype, 2 | 4 | 5) {
            return Ok(None);
        }
    }

    let actual_stream = full_entry_len - (file_size as u64);
    let expected_stream = mip_chain_bytes(width, height, num_mips, block_bytes);
    if actual_stream != expected_stream {
        return Ok(None);
    }

    let mut drop_mips: u8 = 0;
    let mut new_w = width;
    let mut new_h = height;
    while new_w.max(new_h) > LOW_DETAIL_TARGET_MAX_DIM
        && new_w >= 8
        && new_h >= 8
        && num_mips.saturating_sub(drop_mips) > 1
    {
        new_w >>= 1;
        new_h >>= 1;
        drop_mips += 1;
    }
    if drop_mips == 0 {
        return Ok(None);
    }
    let new_mips = num_mips - drop_mips;
    let kept_stream = mip_chain_bytes(new_w, new_h, new_mips, block_bytes) as usize;
    let needed_total = file_size.saturating_add(kept_stream);
    if needed_total > prefix.len() {
        return Ok(None);
    }

    let mut out = prefix[..needed_total].to_vec();
    out[data_off + 20..data_off + 22].copy_from_slice(&new_w.to_le_bytes());
    out[data_off + 22..data_off + 24].copy_from_slice(&new_h.to_le_bytes());
    out[data_off + 27] = new_mips;
    out[data_off + 28..data_off + 32].copy_from_slice(&0u32.to_le_bytes()); // picmip0Res = 0
    Ok(Some(out))
}

fn build_low_detail_map_files(pak_path: &Path) -> Result<BTreeMap<String, Vec<u8>>, ProfileError> {
    let prefixes = read_vpk_dir_file_prefixes_filtered(
        pak_path,
        &is_low_detail_map_texture,
        LOW_DETAIL_PREFIX_BYTES,
        8_000,
    )
    .map_err(|err| ProfileError::Io(err.message()))?;

    let mut out = BTreeMap::new();
    for (rel, (full_len, prefix)) in prefixes {
        if let Some(downscaled) = downscale_vtex_prefix(&prefix, full_len)? {
            out.insert(rel, downscaled);
        }
    }

    if out.is_empty() {
        return Err(ProfileError::Io(
            "No eligible map textures were found in pak01_dir.vpk.".into(),
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::kv3::{Kv3Document, Kv3Value, Source2Block, KV3_FORMAT_GENERIC_GUID};
    use crate::deadlock::vpk_meta::inspect_vpk_bytes;
    use crate::vpk::read_vpk_dir_bytes;

    fn sample_soundstack_resource() -> Vec<u8> {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![(
                "citadel_base_3d".into(),
                Kv3Node::object(vec![(
                    "operators".into(),
                    Kv3Node::plain(Kv3Value::Array(vec![
                        Kv3Node::object(vec![
                            ("name".into(), Kv3Node::string("speakers_spatialize")),
                            (
                                "operator".into(),
                                Kv3Node::string("calc_spatialize_speakers_hrtf"),
                            ),
                        ]),
                        Kv3Node::object(vec![
                            ("name".into(), Kv3Node::string("set_output_opvar_distance")),
                            ("operator".into(), Kv3Node::string("opvar_set_float")),
                        ]),
                    ])),
                )]),
            )]),
        };
        Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data: encode_kv3_v5(&doc),
            }],
            streaming_tail: Vec::new(),
        }
        .serialize()
    }

    fn sample_vpost_resource() -> Vec<u8> {
        let doc = Kv3Document {
            format_guid: KV3_FORMAT_GENERIC_GUID,
            root: Kv3Node::object(vec![
                ("m_bHasTonemapParams".into(), Kv3Node::bool(true)),
                (
                    "m_toneMapParams".into(),
                    Kv3Node::object(vec![
                        ("m_flExposureBias".into(), Kv3Node::double(0.0)),
                        ("m_flExposureBiasShadows".into(), Kv3Node::double(0.0)),
                        ("m_flToeStrength".into(), Kv3Node::double(0.7)),
                        ("m_flShoulderStrength".into(), Kv3Node::double(0.35)),
                        ("m_flLinearStrength".into(), Kv3Node::double(0.32)),
                        ("m_flLinearAngle".into(), Kv3Node::double(0.25)),
                        ("m_flWhitePoint".into(), Kv3Node::double(4.0)),
                    ]),
                ),
                ("m_bHasBloomParams".into(), Kv3Node::bool(true)),
                ("m_bHasVignetteParams".into(), Kv3Node::bool(true)),
                ("m_bHasLocalContrastParams".into(), Kv3Node::bool(true)),
                ("m_bHasLocalExposureParams".into(), Kv3Node::bool(true)),
                ("m_bHasColorCorrection".into(), Kv3Node::bool(true)),
                ("m_nColorCorrectionVolumeDim".into(), Kv3Node::int32(32)),
                (
                    "m_colorCorrectionVolumeData".into(),
                    Kv3Node::blob(vec![7u8; 256]),
                ),
            ]),
        };
        Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data: encode_kv3_v5(&doc),
            }],
            streaming_tail: Vec::new(),
        }
        .serialize()
    }

    fn sample_vtex_resource(width: u16, height: u16, mips: u8, format: u8) -> Vec<u8> {
        let mut data = vec![0u8; 40];
        data[0..2].copy_from_slice(&1u16.to_le_bytes()); // version = 1
        data[20..22].copy_from_slice(&width.to_le_bytes());
        data[22..24].copy_from_slice(&height.to_le_bytes());
        data[24..26].copy_from_slice(&1u16.to_le_bytes()); // depth = 1
        data[26] = format;
        data[27] = mips;
        let bpb = vtex_block_bytes(format).unwrap();
        let stream_len = mip_chain_bytes(width, height, mips, bpb) as usize;
        let mut tail = Vec::with_capacity(stream_len);
        for i in 0..stream_len {
            tail.push((i % 251) as u8);
        }
        Source2Resource {
            header_version: 12,
            resource_version: 1,
            blocks: vec![Source2Block {
                kind: *b"DATA",
                data,
            }],
            streaming_tail: tail,
        }
        .serialize()
    }

    #[test]
    fn patches_soundstack_base_3d_idempotently_before_output_opvar() {
        let raw = sample_soundstack_resource();
        let once = patch_soundstack_base_3d_bytes(&raw).unwrap();
        let twice = patch_soundstack_base_3d_bytes(&once).unwrap();

        let parsed = Source2Resource::parse(&twice).unwrap();
        let doc = decode_kv3(parsed.block(b"DATA").unwrap()).unwrap();
        let ops = match &doc
            .root
            .get("citadel_base_3d")
            .unwrap()
            .get("operators")
            .unwrap()
            .value
        {
            Kv3Value::Array(items) => items,
            _ => panic!("expected operators array"),
        };
        let names: Vec<&str> = ops
            .iter()
            .map(|o| o.get("name").and_then(Kv3Node::as_str).unwrap())
            .collect();
        assert_eq!(
            names,
            vec![
                "speakers_spatialize",
                SOUND_CAP_RAND_OP,
                SOUND_CAP_WAIT_OP,
                "set_output_opvar_distance",
            ]
        );
    }

    #[test]
    fn patches_vpost_brighter_and_drops_lut_and_heavy_passes() {
        let raw = sample_vpost_resource();
        let patched = patch_brighter_vpost_bytes(&raw).unwrap();
        let parsed = Source2Resource::parse(&patched).unwrap();
        let doc = decode_kv3(parsed.block(b"DATA").unwrap()).unwrap();
        assert_eq!(
            doc.root.get("m_bHasVignetteParams"),
            Some(&Kv3Node::bool(false))
        );
        assert_eq!(
            doc.root.get("m_bHasBloomParams"),
            Some(&Kv3Node::bool(false))
        );
        assert_eq!(
            doc.root.get("m_bHasLocalExposureParams"),
            Some(&Kv3Node::bool(false))
        );
        assert_eq!(
            doc.root.get("m_bHasColorCorrection"),
            Some(&Kv3Node::bool(false))
        );
        assert_eq!(
            doc.root.get("m_nColorCorrectionVolumeDim"),
            Some(&Kv3Node::int32(COLOR_CORRECTION_LUT_DIM as i32))
        );
        let lut = identity_color_correction_lut_32();
        assert_eq!(lut.len(), COLOR_CORRECTION_LUT_BYTES);
        assert_eq!(&lut[0..4], &[0, 0, 0, 255]);
        assert_eq!(&lut[lut.len() - 4..], &[255, 255, 255, 255]);
        assert_eq!(
            doc.root.get("m_colorCorrectionVolumeData"),
            Some(&Kv3Node::blob(lut))
        );
        let tm = doc.root.get("m_toneMapParams").unwrap();
        assert_eq!(
            tm.get("m_flExposureBias").and_then(Kv3Node::as_f64),
            Some(0.45)
        );
        assert_eq!(
            tm.get("m_flExposureBiasShadows").and_then(Kv3Node::as_f64),
            Some(0.25)
        );
    }

    #[test]
    fn particle_pruning_protects_gameplay_cues_and_splits_reduced_tracers() {
        assert!(should_prune_particle(
            "particles/abilities/abrams/abrams_charge_glow.vpcf_c",
            DeadlockParticlePruning::Standard
        ));
        assert!(should_prune_particle(
            "particles/blood_impact/blood_splat_01.vpcf_c",
            DeadlockParticlePruning::Standard
        ));
        assert!(!should_prune_particle(
            "particles/abilities/abrams/abrams_heavy_melee_glow.vpcf_c",
            DeadlockParticlePruning::Standard
        ));
        assert!(!should_prune_particle(
            "particles/environment/street_steam_02.vpcf_c",
            DeadlockParticlePruning::Standard
        ));
        assert!(!should_prune_particle(
            "particles/impact_fx/impact_concrete.vpcf_c",
            DeadlockParticlePruning::Standard
        ));
        assert!(should_prune_particle(
            "particles/impact_fx/impact_concrete.vpcf_c",
            DeadlockParticlePruning::ReducedTracers
        ));
        assert!(!is_brighter_lighting_vpost(
            "postprocessing/gamestate/blinded.vpost_c"
        ));
        assert!(is_brighter_lighting_vpost("postprocessing/caldera.vpost_c"));
        assert!(is_brighter_lighting_glow_particle(
            "particles/environmental/broken_winter_glow.vpcf_c"
        ));
    }

    #[test]
    fn downscales_vtex_mip_chain_to_64x64_and_preserves_small_mips() {
        let raw = sample_vtex_resource(512, 512, 8, 20);
        let prefix = &raw[..raw.len().min(LOW_DETAIL_PREFIX_BYTES)];
        let downscaled = downscale_vtex_prefix(prefix, raw.len() as u64)
            .unwrap()
            .expect("expected 512x512 texture to downscale");
        let parsed = Source2Resource::parse(&downscaled).unwrap();
        let vd = parsed.block(b"DATA").unwrap();
        assert_eq!(u16::from_le_bytes(vd[20..22].try_into().unwrap()), 64);
        assert_eq!(u16::from_le_bytes(vd[22..24].try_into().unwrap()), 64);
        assert_eq!(vd[27], 5); // 64, 32, 16, 8, 4
        let expected_stream = mip_chain_bytes(64, 64, 5, 16) as usize;
        assert_eq!(parsed.streaming_tail.len(), expected_stream);
        // Kept mips match the exact smallest-first prefix of the stock stream.
        let stock = Source2Resource::parse(&raw).unwrap();
        assert_eq!(
            parsed.streaming_tail,
            stock.streaming_tail[..expected_stream]
        );
    }

    #[test]
    fn builds_all_four_performance_vpks_from_synthetic_stock_pak01() {
        let dir = crate::test_temp_dir();
        let citadel = dir.join("game/citadel");
        std::fs::create_dir_all(&citadel).unwrap();
        std::fs::write(citadel.join("steam.inf"), "ClientVersion=6897\n").unwrap();

        let mut stock_files = BTreeMap::new();
        stock_files.insert(SOUNDSTACK_BASE_3D_PATH.into(), sample_soundstack_resource());
        stock_files.insert(
            "postprocessing/caldera.vpost_c".into(),
            sample_vpost_resource(),
        );
        stock_files.insert(
            "postprocessing/gamestate/blinded.vpost_c".into(),
            sample_vpost_resource(),
        );
        stock_files.insert(EMPTY_PARTICLE_PATH.into(), b"EMPTY_VPCF_FIXTURE".to_vec());
        stock_files.insert(
            "particles/environmental/lamp_glow_01.vpcf_c".into(),
            b"LAMP".to_vec(),
        );
        stock_files.insert(
            "particles/abilities/abrams/abrams_charge_glow.vpcf_c".into(),
            b"GLOW".to_vec(),
        );
        stock_files.insert(
            "particles/impact_fx/impact_concrete.vpcf_c".into(),
            b"IMPACT".to_vec(),
        );
        stock_files.insert(
            "materials/brick/brick_wall_01.vtex_c".into(),
            sample_vtex_resource(512, 512, 8, 20),
        );
        std::fs::write(citadel.join("pak01_dir.vpk"), write_vpk_v2(&stock_files)).unwrap();

        for (pack, expected_entry) in [
            (DeadlockPerfModPack::SoundUpdateCap, SOUNDSTACK_BASE_3D_PATH),
            (
                DeadlockPerfModPack::BrighterLighting,
                "postprocessing/caldera.vpost_c",
            ),
            (
                DeadlockPerfModPack::ParticlePruning(DeadlockParticlePruning::Standard),
                "particles/abilities/abrams/abrams_charge_glow.vpcf_c",
            ),
            (
                DeadlockPerfModPack::LowDetailMap,
                "materials/brick/brick_wall_01.vtex_c",
            ),
        ] {
            let vpk_bytes = build_perf_mod_vpk(&dir, pack).unwrap();
            let info = inspect_vpk_bytes(&vpk_bytes).unwrap();
            assert_eq!(info.built_for_client.as_deref(), Some("6897"));
            assert_eq!(info.title.as_deref(), Some(pack.title()));
            let archive = read_vpk_dir_bytes(&vpk_bytes).unwrap();
            assert!(
                archive.files.contains_key(expected_entry),
                "pack {:?} missing {expected_entry}",
                pack
            );
            if matches!(pack, DeadlockPerfModPack::BrighterLighting) {
                assert!(!archive
                    .files
                    .contains_key("postprocessing/gamestate/blinded.vpost_c"));
                assert!(archive
                    .files
                    .contains_key("particles/environmental/lamp_glow_01.vpcf_c"));
            }
        }

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_malformed_vtex_with_out_of_range_mip_count() {
        let mut raw = sample_vtex_resource(512, 512, 8, 20);
        // Corrupt num_mips in DATA block (header 16 + 12 = 28 -> aligned 32, num_mips at +27).
        raw[32 + 27] = 24;
        assert_eq!(downscale_vtex_prefix(&raw, raw.len() as u64).unwrap(), None);
        assert!(mip_chain_bytes(512, 512, 24, 16) > 0);
    }

    #[test]
    #[ignore = "Set EXECS_REAL_DEADLOCK_ROOT to verify all four builders against a real Deadlock install"]
    fn verifies_all_perf_vpks_against_live_deadlock_install_readonly() {
        let root = std::path::PathBuf::from(
            std::env::var("EXECS_REAL_DEADLOCK_ROOT")
                .expect("EXECS_REAL_DEADLOCK_ROOT env var must point to a Deadlock install"),
        );
        // Verify decode_kv3 handles every stock .vpost_c including LZ4-compressed v4/v5 blobs.
        let pak01 = root.join("game").join("citadel").join("pak01_dir.vpk");
        let all_vpost = read_vpk_dir_file_filtered_bounded(
            &pak01,
            &|path| path.to_ascii_lowercase().ends_with(".vpost_c"),
            16 * 1024 * 1024,
            64 * 1024 * 1024,
        )
        .unwrap();
        assert!(!all_vpost.files.is_empty());
        for (path, raw) in &all_vpost.files {
            let parsed = Source2Resource::parse(raw)
                .unwrap_or_else(|e| panic!("Source2Resource::parse failed on {path}: {e:?}"));
            let data = parsed
                .block(b"DATA")
                .unwrap_or_else(|| panic!("missing DATA block in {path}"));
            decode_kv3(data).unwrap_or_else(|e| panic!("decode_kv3 failed on {path}: {e:?}"));
        }
        println!(
            "Decoded all {} stock .vpost_c files cleanly.",
            all_vpost.files.len()
        );
        for pack in [
            DeadlockPerfModPack::SoundUpdateCap,
            DeadlockPerfModPack::ParticlePruning(DeadlockParticlePruning::Standard),
            DeadlockPerfModPack::ParticlePruning(DeadlockParticlePruning::ReducedTracers),
            DeadlockPerfModPack::BrighterLighting,
            DeadlockPerfModPack::LowDetailMap,
        ] {
            let t0 = std::time::Instant::now();
            let vpk_bytes = build_perf_mod_vpk(&root, pack).unwrap();
            let elapsed = t0.elapsed();
            let info = inspect_vpk_bytes(&vpk_bytes).unwrap();
            assert!(info.entry_count > 0, "pack {:?} produced 0 entries", pack);
            let archive = read_vpk_dir_bytes(&vpk_bytes).unwrap();
            match pack {
                DeadlockPerfModPack::SoundUpdateCap => {
                    let raw = archive.files.get(SOUNDSTACK_BASE_3D_PATH).unwrap();
                    let parsed = Source2Resource::parse(raw).unwrap();
                    let doc = decode_kv3(parsed.block(b"DATA").unwrap()).unwrap();
                    assert!(doc.root.get("citadel_base_3d").is_some());
                }
                DeadlockPerfModPack::BrighterLighting => {
                    for (path, raw) in &archive.files {
                        if path.ends_with(".vpost_c") {
                            let parsed = Source2Resource::parse(raw).unwrap();
                            let doc = decode_kv3(parsed.block(b"DATA").unwrap()).unwrap();
                            assert_eq!(
                                doc.root.get("m_bHasVignetteParams"),
                                Some(&Kv3Node::bool(false))
                            );
                            assert_eq!(
                                doc.root.get("m_nColorCorrectionVolumeDim"),
                                Some(&Kv3Node::int32(COLOR_CORRECTION_LUT_DIM as i32))
                            );
                            assert_eq!(
                                doc.root.get("m_colorCorrectionVolumeData"),
                                Some(&Kv3Node::blob(identity_color_correction_lut_32()))
                            );
                        }
                    }
                }
                DeadlockPerfModPack::LowDetailMap => {
                    for (path, raw) in archive.files.iter().take(25) {
                        if path.ends_with(".vtex_c") {
                            let parsed = Source2Resource::parse(raw).unwrap();
                            let vd = parsed.block(b"DATA").unwrap();
                            let w = u16::from_le_bytes(vd[20..22].try_into().unwrap());
                            let h = u16::from_le_bytes(vd[22..24].try_into().unwrap());
                            assert!(w.max(h) <= LOW_DETAIL_TARGET_MAX_DIM);
                        }
                    }
                }
                DeadlockPerfModPack::ParticlePruning(_) => {}
            }
            println!(
                "{}: {} entries, {:.1} KB, built in {:?}",
                pack.title(),
                info.entry_count,
                vpk_bytes.len() as f64 / 1024.0,
                elapsed
            );
        }
    }
}
