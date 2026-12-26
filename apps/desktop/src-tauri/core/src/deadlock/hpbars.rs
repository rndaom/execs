//! Deadlock overhead HP bar builder: profile configuration, validation,
//! match-safe `gameinfo.gi` ConVar derivation, vector `.vsvg_c` mask/border
//! synthesis, stock `unit_status_v2.vcss_c` patching, and managed `.vpk` pack
//! compilation.
//!
//! When active, execs reads the player's own installed
//! `panorama/styles/unit_status_v2.vcss_c` from `<deadlock>/game/citadel/pak01_dir.vpk`,
//! appends deterministic Panorama CSS overrides, generates matching vector
//! `.vsvg_c` masks for non-stock shapes, and packs them into a profile-managed
//! `execs HP Bars` addon VPK (`execs-hpbars.vpk`). Zero Valve assets are
//! vendored in the repository, and resetting to Stock removes the pack and
//! ConVars cleanly.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::finder::read_deadlock_client_version;
use crate::profile::ProfileError;
use crate::vpk::{read_vpk_dir_file_filtered_bounded, write_vpk_v2};

use super::citadel_dir;

pub const EXECS_DEADLOCK_HPBARS_MOD_ID: &str = "execs-deadlock-hpbars";
pub const EXECS_DEADLOCK_HPBARS_TITLE: &str = "execs HP Bars";
pub const EXECS_DEADLOCK_HPBARS_FILE_NAME: &str = "execs-hpbars.vpk";
/// Raise this when the same settings produce a different pack, so applied packs show as out of date.
pub const HP_BARS_PACK_VERSION: &str = "1";

pub const UNIT_STATUS_VCSS_PATH: &str = "panorama/styles/unit_status_v2.vcss_c";
pub const HEALTHBAR_MASK_VSVG_PATH: &str =
    "panorama/images/hud/healthbar/healthbar_backer_horiz_mask_flipped.vsvg_c";
pub const HEALTHBAR_BORDER_VSVG_PATH: &str =
    "panorama/images/hud/healthbar/healthbar_backer_horiz_border.vsvg_c";

pub const MIN_WIDTH_PCT: u16 = 80;
pub const MAX_WIDTH_PCT: u16 = 145;
pub const MIN_HEIGHT_PCT: u16 = 70;
pub const MAX_HEIGHT_PCT: u16 = 160;
pub const MAX_BORDER_PX: u8 = 3;

const RESOURCE_HEADER_VERSION: u16 = 12;
const VCSS_RESOURCE_VERSION: u16 = 3;
const VSVG_RESOURCE_VERSION: u16 = 2;

const MAX_STOCK_VCSS_ENTRY_BYTES: u64 = 2 * 1024 * 1024;
const MAX_STOCK_VCSS_TOTAL_BYTES: u64 = 4 * 1024 * 1024;

const KV3_MAGIC_V5: [u8; 4] = [0x05, b'3', b'V', b'K'];
const KV3_FORMAT_GENERIC_GUID: [u8; 16] = [
    0x7c, 0x16, 0x12, 0x74, 0xe9, 0x06, 0x98, 0x46, 0xaf, 0xf2, 0xe6, 0x3e, 0xb5, 0x90, 0x37, 0xe7,
];
const KV3_TYPE_OBJECT: u8 = 9;
const KV3_END_MARKER: u32 = 0xFF_EE_DD_00;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockHpBarShape {
    #[default]
    Stock,
    Flat,
    Beveled,
    Slanted,
    Rounded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockHpBarTickStyle {
    #[default]
    Stock,
    Full,
    Subtle,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockHpValueMode {
    #[default]
    OnDamage,
    Always,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockHeroNameMode {
    #[default]
    Player,
    Hero,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockDamageTrailSpeed {
    #[default]
    Stock,
    Fast,
    Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeadlockCriticalPulse {
    #[default]
    Stock,
    Steady,
    Off,
}

fn default_scale_pct() -> u16 {
    100
}

fn default_border_px() -> u8 {
    1
}

fn default_border_color() -> String {
    "#100F12".to_string()
}

fn default_enemy_color() -> String {
    "#FD4949".to_string()
}

fn default_ally_color() -> String {
    "#FFEFD7".to_string()
}

fn default_neutral_color() -> String {
    "#5BEFB5".to_string()
}

fn default_shield_color() -> String {
    "#FCB43D".to_string()
}

fn default_damage_delta_color() -> String {
    "#FFE55B".to_string()
}

fn default_healing_color() -> String {
    "#5FFF80".to_string()
}

fn default_missing_bg_color() -> String {
    "#181518".to_string()
}

fn default_tick_amount() -> u32 {
    250
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockHpBarConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub shape: DeadlockHpBarShape,
    #[serde(default)]
    pub flat_fill: bool,
    #[serde(default = "default_scale_pct")]
    pub width_pct: u16,
    #[serde(default = "default_scale_pct")]
    pub height_pct: u16,
    #[serde(default = "default_border_px")]
    pub border_px: u8,
    #[serde(default = "default_border_color")]
    pub border_color: String,
    #[serde(default = "default_enemy_color")]
    pub enemy_color: String,
    #[serde(default = "default_ally_color")]
    pub ally_color: String,
    #[serde(default = "default_neutral_color")]
    pub neutral_color: String,
    #[serde(default = "default_shield_color")]
    pub shield_color: String,
    #[serde(default = "default_damage_delta_color")]
    pub damage_delta_color: String,
    #[serde(default = "default_healing_color")]
    pub healing_color: String,
    #[serde(default = "default_missing_bg_color")]
    pub missing_bg_color: String,
    #[serde(default = "default_tick_amount")]
    pub tick_amount: u32,
    #[serde(default)]
    pub tick_style: DeadlockHpBarTickStyle,
    #[serde(default)]
    pub hp_value_mode: DeadlockHpValueMode,
    #[serde(default)]
    pub show_ally_hp_value: bool,
    #[serde(default)]
    pub hero_name_mode: DeadlockHeroNameMode,
    #[serde(default = "default_true")]
    pub damage_wiggle: bool,
    #[serde(default)]
    pub damage_trail_speed: DeadlockDamageTrailSpeed,
    #[serde(default)]
    pub critical_pulse: DeadlockCriticalPulse,
    #[serde(default = "default_true")]
    pub show_stamina_pips: bool,
}

impl Default for DeadlockHpBarConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            shape: DeadlockHpBarShape::Stock,
            flat_fill: false,
            width_pct: default_scale_pct(),
            height_pct: default_scale_pct(),
            border_px: default_border_px(),
            border_color: default_border_color(),
            enemy_color: default_enemy_color(),
            ally_color: default_ally_color(),
            neutral_color: default_neutral_color(),
            shield_color: default_shield_color(),
            damage_delta_color: default_damage_delta_color(),
            healing_color: default_healing_color(),
            missing_bg_color: default_missing_bg_color(),
            tick_amount: default_tick_amount(),
            tick_style: DeadlockHpBarTickStyle::Stock,
            hp_value_mode: DeadlockHpValueMode::OnDamage,
            show_ally_hp_value: false,
            hero_name_mode: DeadlockHeroNameMode::Player,
            damage_wiggle: true,
            damage_trail_speed: DeadlockDamageTrailSpeed::Stock,
            critical_pulse: DeadlockCriticalPulse::Stock,
            show_stamina_pips: true,
        }
    }
}

fn validate_hex_color(label: &str, raw: &str) -> Result<String, ProfileError> {
    let trimmed = raw.trim();
    let hex = trimmed
        .strip_prefix('#')
        .ok_or_else(|| ProfileError::Io(format!("{label} must be a #RRGGBB hex color.")))?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ProfileError::Io(format!(
            "{label} must be a 6-digit #RRGGBB hex color."
        )));
    }
    Ok(format!("#{}", hex.to_ascii_uppercase()))
}

pub fn validate_and_normalize_hp_bars_config(
    config: &DeadlockHpBarConfig,
) -> Result<DeadlockHpBarConfig, ProfileError> {
    if !(MIN_WIDTH_PCT..=MAX_WIDTH_PCT).contains(&config.width_pct) {
        return Err(ProfileError::Io(format!(
            "HP bar width must be between {MIN_WIDTH_PCT}% and {MAX_WIDTH_PCT}%."
        )));
    }
    if !(MIN_HEIGHT_PCT..=MAX_HEIGHT_PCT).contains(&config.height_pct) {
        return Err(ProfileError::Io(format!(
            "HP bar height must be between {MIN_HEIGHT_PCT}% and {MAX_HEIGHT_PCT}%."
        )));
    }
    if config.border_px > MAX_BORDER_PX {
        return Err(ProfileError::Io(format!(
            "HP bar outline thickness must be between 0 and {MAX_BORDER_PX} px."
        )));
    }
    if !matches!(config.tick_amount, 0 | 100 | 250 | 500 | 1000) {
        return Err(ProfileError::Io(
            "HP bar tick spacing must be Off, 100, 250, 500, or 1000 HP.".into(),
        ));
    }

    Ok(DeadlockHpBarConfig {
        enabled: config.enabled,
        shape: config.shape,
        flat_fill: config.flat_fill,
        width_pct: config.width_pct,
        height_pct: config.height_pct,
        border_px: config.border_px,
        border_color: validate_hex_color("Outline color", &config.border_color)?,
        enemy_color: validate_hex_color("Enemy color", &config.enemy_color)?,
        ally_color: validate_hex_color("Ally color", &config.ally_color)?,
        neutral_color: validate_hex_color("Neutral color", &config.neutral_color)?,
        shield_color: validate_hex_color("Shield color", &config.shield_color)?,
        damage_delta_color: validate_hex_color("Damage flash color", &config.damage_delta_color)?,
        healing_color: validate_hex_color("Healing color", &config.healing_color)?,
        missing_bg_color: validate_hex_color("Empty bar color", &config.missing_bg_color)?,
        tick_amount: config.tick_amount,
        tick_style: config.tick_style,
        hp_value_mode: config.hp_value_mode,
        show_ally_hp_value: config.show_ally_hp_value,
        hero_name_mode: config.hero_name_mode,
        damage_wiggle: config.damage_wiggle,
        damage_trail_speed: config.damage_trail_speed,
        critical_pulse: config.critical_pulse,
        show_stamina_pips: config.show_stamina_pips,
    })
}

/// Verified match-safe `GameInfo/ConVars` emitted when the HP Bar pack is active.
/// Every key is confirmed client-side and outside Valve's PGI-checked sections.
pub fn resolve_hp_bars_gameinfo_convars(config: &DeadlockHpBarConfig) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if !config.enabled {
        return out;
    }

    if config.tick_style == DeadlockHpBarTickStyle::Hidden || config.tick_amount == 0 {
        out.insert(
            "citadel_unit_status_breakpoint_line_small_amt".to_string(),
            "1000000".to_string(),
        );
        out.insert(
            "citadel_unit_status_breakpoint_line_large_amt".to_string(),
            "1000000".to_string(),
        );
    } else if config.tick_amount != 250 {
        let large = (config.tick_amount * 4).max(1000);
        out.insert(
            "citadel_unit_status_breakpoint_line_small_amt".to_string(),
            config.tick_amount.to_string(),
        );
        out.insert(
            "citadel_unit_status_breakpoint_line_large_amt".to_string(),
            large.to_string(),
        );
    }

    match config.damage_trail_speed {
        DeadlockDamageTrailSpeed::Stock => {}
        DeadlockDamageTrailSpeed::Fast => {
            out.insert(
                "citadel_unit_status_delta_decay_delay".to_string(),
                "0.12".to_string(),
            );
            out.insert(
                "citadel_unit_status_delta_decay_rate".to_string(),
                "8".to_string(),
            );
            out.insert(
                "citadel_unit_status_healthbar_highlight_speed".to_string(),
                "25".to_string(),
            );
        }
        DeadlockDamageTrailSpeed::Instant => {
            out.insert(
                "citadel_unit_status_delta_decay_delay".to_string(),
                "0.02".to_string(),
            );
            out.insert(
                "citadel_unit_status_delta_decay_rate".to_string(),
                "30".to_string(),
            );
            out.insert(
                "citadel_unit_status_healthbar_highlight_speed".to_string(),
                "100".to_string(),
            );
        }
    }

    match config.hero_name_mode {
        DeadlockHeroNameMode::Player => {}
        DeadlockHeroNameMode::Hero => {
            out.insert(
                "citadel_unit_status_hero_name_mode".to_string(),
                "1".to_string(),
            );
        }
        DeadlockHeroNameMode::Hidden => {
            out.insert(
                "citadel_unit_status_hero_name_mode".to_string(),
                "2".to_string(),
            );
        }
    }

    if config.hp_value_mode == DeadlockHpValueMode::Hidden {
        out.insert(
            "citadel_unit_status_show_health_value".to_string(),
            "false".to_string(),
        );
        out.insert(
            "citadel_unit_status_show_ally_health_value".to_string(),
            "false".to_string(),
        );
    }
    if config.show_ally_hp_value && config.hp_value_mode != DeadlockHpValueMode::Hidden {
        out.insert(
            "citadel_unit_status_show_ally_health_value".to_string(),
            "true".to_string(),
        );
    }
    if config.critical_pulse == DeadlockCriticalPulse::Off {
        out.insert(
            "citadel_unit_status_show_critical_state".to_string(),
            "false".to_string(),
        );
    }

    out
}

/// Generate deterministic Panorama CSS overrides appended to Deadlock's
/// `panorama/styles/unit_status_v2.vcss_c`.
pub fn generate_hp_bar_override_css(config: &DeadlockHpBarConfig) -> String {
    let container_w = ((79.0 * f64::from(config.width_pct)) / 100.0).round() as u32;
    let container_h = ((18.0 * f64::from(config.height_pct)) / 100.0).round() as u32;
    let status_w = (container_w + 26).max(100);
    let status_h = (container_h + 22).max(40);
    let border_px = config.border_px;

    let mut css = String::with_capacity(2048);
    css.push_str("\n/* execs HP Bars overrides */\n");

    // Outer status frame expands cleanly so wider/taller bars never clip.
    css.push_str(&format!(
        "#UnitStatus {{ width: {status_w}px; height: {status_h}px; }}\n"
    ));

    // Geometry, mask, and frame.
    match config.shape {
        DeadlockHpBarShape::Stock => {
            let inner_w = ((69.0 * f64::from(config.width_pct)) / 100.0).round() as u32;
            let inner_h = ((12.0 * f64::from(config.height_pct)) / 100.0).round() as u32;
            let inner_top = ((3.5 * f64::from(config.height_pct)) / 100.0).max(1.0);
            let inner_left = ((6.0 * f64::from(config.width_pct)) / 100.0).max(2.0);
            let lines_w = ((74.0 * f64::from(config.width_pct)) / 100.0).round() as u32;
            css.push_str(&format!(
                ".UnitHealthbarContainer, .enemy .UnitHealthbarContainer, .friend .UnitHealthbarContainer, .team_neutral .UnitHealthbarContainer {{ width: {container_w}px; height: {container_h}px; background-color: {missing}; }}\n\
                 #UnitHealthbarInner {{ width: {inner_w}px; height: {inner_h}px; margin-top: {inner_top:.1}px; margin-left: {inner_left:.1}px; background-color: {missing}; }}\n\
                 #UnitHealthbarLines {{ width: {lines_w}px; height: {container_h}px; }}\n",
                missing = config.missing_bg_color
            ));
            if border_px == 0 {
                css.push_str(".healthbar_border { opacity: 0; }\n");
            } else {
                css.push_str(&format!(
                    ".healthbar_border, .enemy .healthbar_border, .friend .healthbar_border, .team_neutral .healthbar_border {{ wash-color: {border}; opacity: 1; }}\n",
                    border = config.border_color
                ));
            }
        }
        DeadlockHpBarShape::Flat | DeadlockHpBarShape::Rounded => {
            let radius = if config.shape == DeadlockHpBarShape::Rounded {
                (container_h / 2).min(9)
            } else {
                0
            };
            let inner_radius = radius.saturating_sub(u32::from(border_px));
            let border_rule = if border_px == 0 {
                "border: 0px solid transparent;".to_string()
            } else {
                format!("border: {border_px}px solid {};", config.border_color)
            };
            css.push_str(&format!(
                ".UnitHealthbarContainer, .enemy .UnitHealthbarContainer, .friend .UnitHealthbarContainer, .team_neutral .UnitHealthbarContainer {{ width: {container_w}px; height: {container_h}px; opacity-mask: url(\"s2r://panorama/images/masks/no_mask_png.vtex\"); background-color: {missing}; border-radius: {radius}px; {border_rule} }}\n\
                 #UnitHealthbarInner {{ width: 100%; height: 100%; margin: 0px; opacity-mask: url(\"s2r://panorama/images/masks/no_mask_png.vtex\"); background-color: {missing}; border-radius: {inner_radius}px; }}\n\
                 #UnitHealthbarLines {{ width: 100%; height: 100%; margin: 0px; opacity-mask: url(\"s2r://panorama/images/masks/no_mask_png.vtex\"); }}\n\
                 .healthbar_border {{ visibility: collapse; }}\n",
                missing = config.missing_bg_color
            ));
        }
        DeadlockHpBarShape::Beveled | DeadlockHpBarShape::Slanted => {
            let inset = u32::from(border_px);
            let inner_w = container_w.saturating_sub(inset * 2).max(16);
            let inner_h = container_h.saturating_sub(inset * 2).max(6);
            css.push_str(&format!(
                ".UnitHealthbarContainer, .enemy .UnitHealthbarContainer, .friend .UnitHealthbarContainer, .team_neutral .UnitHealthbarContainer {{ width: {container_w}px; height: {container_h}px; background-color: {missing}; }}\n\
                 #UnitHealthbarInner {{ width: {inner_w}px; height: {inner_h}px; margin-top: {inset}px; margin-left: {inset}px; background-color: {missing}; }}\n\
                 #UnitHealthbarLines {{ width: {inner_w}px; height: {inner_h}px; margin-top: {inset}px; margin-left: {inset}px; }}\n",
                missing = config.missing_bg_color
            ));
            if border_px == 0 {
                css.push_str(".healthbar_border { visibility: collapse; }\n");
            } else {
                css.push_str(&format!(
                    ".healthbar_border, .enemy .healthbar_border, .friend .healthbar_border, .team_neutral .healthbar_border {{ background-size: 100% 100%; wash-color: {border}; opacity: 1; }}\n",
                    border = config.border_color
                ));
            }
        }
    }

    // Fill texture vs solid flat color + team/combat colors.
    if config.flat_fill {
        css.push_str(&format!(
            "#unit_healthbar_missing {{ background-image: none; background-color: {missing}; }}\n\
             #unit_healthbar_lagging, #unit_healthbar_delta, #unit_healthbar_healing, #unit_healthbar_deferred {{ background-image: none; }}\n\
             #unit_healthbar_deferred {{ background-color: #E87F3D; wash-color: #FFFFFF; }}\n\
             .enemy #unit_healthbar_lagging {{ background-color: {enemy}; wash-color: #FFFFFF; }}\n\
             .friend #unit_healthbar_lagging {{ background-color: {ally}; wash-color: #FFFFFF; }}\n\
             .team_neutral #unit_healthbar_lagging, .friend.team_neutral #unit_healthbar_lagging, .enemy.team_neutral #unit_healthbar_lagging {{ background-color: {neutral}; wash-color: #FFFFFF; }}\n\
             #unit_healthbar_delta, .enemy #unit_healthbar_delta, .friend #unit_healthbar_delta, .team_neutral #unit_healthbar_delta {{ background-color: {delta}; wash-color: #FFFFFF; }}\n\
             #unit_healthbar_healing {{ background-color: {heal}; wash-color: #FFFFFF; }}\n",
            missing = config.missing_bg_color,
            enemy = config.enemy_color,
            ally = config.ally_color,
            neutral = config.neutral_color,
            delta = config.damage_delta_color,
            heal = config.healing_color,
        ));
    } else {
        css.push_str(&format!(
            "#unit_healthbar_missing {{ background-color: {missing}; }}\n\
             .enemy #unit_healthbar_lagging {{ wash-color: {enemy}; }}\n\
             .friend #unit_healthbar_lagging {{ wash-color: {ally}; }}\n\
             .team_neutral #unit_healthbar_lagging, .friend.team_neutral #unit_healthbar_lagging, .enemy.team_neutral #unit_healthbar_lagging {{ wash-color: {neutral}; }}\n\
             #unit_healthbar_delta, .enemy #unit_healthbar_delta, .friend #unit_healthbar_delta, .team_neutral #unit_healthbar_delta {{ wash-color: {delta}; }}\n\
             #unit_healthbar_healing {{ wash-color: {heal}; }}\n",
            missing = config.missing_bg_color,
            enemy = config.enemy_color,
            ally = config.ally_color,
            neutral = config.neutral_color,
            delta = config.damage_delta_color,
            heal = config.healing_color,
        ));
    }

    // Shield / barrier overlay.
    css.push_str(&format!(
        "#unit_healthbar_bullet_shield, .enemy #unit_healthbar_bullet_shield, .friend #unit_healthbar_bullet_shield {{ background-color: {shield}; box-shadow: none; }}\n",
        shield = config.shield_color
    ));

    // Breakpoint tick styling.
    match config.tick_style {
        DeadlockHpBarTickStyle::Hidden => {
            css.push_str("#UnitHealthbarLines { visibility: collapse; }\n");
        }
        DeadlockHpBarTickStyle::Stock => {
            if config.tick_amount == 0 {
                css.push_str("#UnitHealthbarLines { visibility: collapse; }\n");
            } else {
                css.push_str(&format!(
                    ".enemy #UnitHealthbarLines .line_large, .enemy #UnitHealthbarLines .line_small, .friend #UnitHealthbarLines .line_large, .friend #UnitHealthbarLines .line_small, .team_neutral #UnitHealthbarLines .line_large, .team_neutral #UnitHealthbarLines .line_small {{ wash-color: {border}; opacity: 0.72; }}\n",
                    border = config.border_color
                ));
            }
        }
        DeadlockHpBarTickStyle::Full => {
            if config.tick_amount == 0 {
                css.push_str("#UnitHealthbarLines { visibility: collapse; }\n");
            } else {
                css.push_str(&format!(
                    "#UnitHealthbarLines .line_small.line_small, .health_total_lg #UnitHealthbarLines .line_small.line_small {{ width: 1.5px; height: 100%; vertical-align: top; }}\n\
                     #UnitHealthbarLines .line_large.line_large, .health_total_lg #UnitHealthbarLines .line_large.line_large {{ width: 2.5px; height: 100%; vertical-align: top; }}\n\
                     .enemy #UnitHealthbarLines .line_large, .enemy #UnitHealthbarLines .line_small, .friend #UnitHealthbarLines .line_large, .friend #UnitHealthbarLines .line_small, .team_neutral #UnitHealthbarLines .line_large, .team_neutral #UnitHealthbarLines .line_small {{ wash-color: {border}; opacity: 0.82; }}\n",
                    border = config.border_color
                ));
            }
        }
        DeadlockHpBarTickStyle::Subtle => {
            if config.tick_amount == 0 {
                css.push_str("#UnitHealthbarLines { visibility: collapse; }\n");
            } else {
                css.push_str(&format!(
                    "#UnitHealthbarLines .line_small.line_small, .health_total_lg #UnitHealthbarLines .line_small.line_small {{ width: 1px; height: 50%; vertical-align: bottom; }}\n\
                     #UnitHealthbarLines .line_large.line_large, .health_total_lg #UnitHealthbarLines .line_large.line_large {{ width: 1.5px; height: 100%; vertical-align: top; }}\n\
                     .enemy #UnitHealthbarLines .line_large, .enemy #UnitHealthbarLines .line_small, .friend #UnitHealthbarLines .line_large, .friend #UnitHealthbarLines .line_small, .team_neutral #UnitHealthbarLines .line_large, .team_neutral #UnitHealthbarLines .line_small {{ wash-color: {border}; opacity: 0.44; }}\n",
                    border = config.border_color
                ));
            }
        }
    }

    // HP numeric readout.
    match config.hp_value_mode {
        DeadlockHpValueMode::OnDamage => {
            if config.show_ally_hp_value {
                css.push_str(".friend #UnitHealthbarValue { visibility: visible; }\n");
            }
        }
        DeadlockHpValueMode::Always => {
            css.push_str(
                ".enemy #UnitHealthbarValue, .team_neutral #UnitHealthbarValue { visibility: visible; opacity: 1; transition-delay: 0s; }\n",
            );
            if config.show_ally_hp_value {
                css.push_str(
                    ".friend #UnitHealthbarValue { visibility: visible; opacity: 1; transition-delay: 0s; }\n",
                );
            }
        }
        DeadlockHpValueMode::Hidden => {
            css.push_str(
                ".ShowHealthValue #UnitHealthbarValue, .ShowAllyHealthValue #UnitHealthbarValue, .ShowAllyHealthValue.active_damage #UnitHealthbarValue, .active_damage_by_local_player #UnitHealthbarValue, #UnitHealthbarValue { visibility: collapse; opacity: 0; }\n",
            );
        }
    }

    // Hero nameplates.
    if config.hero_name_mode == DeadlockHeroNameMode::Hidden {
        css.push_str(".player #name, .GameStatePreGame.player #name { visibility: collapse; }\n");
    }

    // Damage wiggle toggle.
    if !config.damage_wiggle {
        css.push_str(".active_damage #UnitStatus { animation-name: none; }\n");
    }

    // Critical low-HP state.
    let uses_css_border = matches!(
        config.shape,
        DeadlockHpBarShape::Flat | DeadlockHpBarShape::Rounded
    ) && border_px > 0;
    match config.critical_pulse {
        DeadlockCriticalPulse::Stock => {
            if uses_css_border {
                css.push_str(
                    ".enemy.health_critical .ShowCriticalState .UnitHealthbarContainer, .friend.health_critical .ShowCriticalState .UnitHealthbarContainer { border-color: #FF4D4D; }\n",
                );
            }
        }
        DeadlockCriticalPulse::Steady => {
            css.push_str(
                ".enemy.health_critical .ShowCriticalState #UnitHealthbarsContainer { animation-name: none; pre-transform-scale2d: 1; }\n\
                 .health_critical .ShowCriticalState #unit_healthbar_lagging { animation-name: none; }\n\
                 .health_critical .ShowCriticalState #unit_healthbar_bg { animation-name: none; }\n\
                 .health_critical .ShowCriticalState .healthbar_border, .enemy.health_critical .ShowCriticalState .healthbar_border, .friend.health_critical .ShowCriticalState .healthbar_border { animation-name: none; wash-color: #FF4D4D; }\n",
            );
            if uses_css_border {
                css.push_str(
                    ".enemy.health_critical .ShowCriticalState .UnitHealthbarContainer, .friend.health_critical .ShowCriticalState .UnitHealthbarContainer { border-color: #FF4D4D; }\n",
                );
            }
        }
        DeadlockCriticalPulse::Off => {
            css.push_str(
                ".enemy.health_critical .ShowCriticalState #UnitHealthbarsContainer { animation-name: none; pre-transform-scale2d: 1; }\n\
                 .health_critical .ShowCriticalState #unit_healthbar_lagging { animation-name: none; }\n\
                 .health_critical .ShowCriticalState #unit_healthbar_bg { animation-name: none; }\n\
                 .health_critical .ShowCriticalState .healthbar_border, .enemy.health_critical .ShowCriticalState .healthbar_border, .friend.health_critical .ShowCriticalState .healthbar_border { animation-name: none; }\n\
                 .health_critical .ShowCriticalState #CriticalIndicator, #CriticalIndicator { visibility: collapse; }\n",
            );
        }
    }

    // Stamina pips.
    if !config.show_stamina_pips {
        css.push_str("#StaminaContainer { visibility: collapse; }\n");
    }

    css
}

/// Synthesize matching vector mask & border SVGs for non-CSS shapes (`Beveled`,
/// `Slanted`). Returns `None` for `Stock`, `Flat`, and `Rounded`.
pub fn generate_custom_shape_svgs(
    shape: DeadlockHpBarShape,
    border_px: u8,
) -> Option<(String, String)> {
    let b = f64::from(border_px.clamp(1, MAX_BORDER_PX)) * 4.0;
    match shape {
        DeadlockHpBarShape::Beveled => {
            let cut = 18.0;
            let mask = format!(
                "<svg width=\"76\" height=\"18\" viewBox=\"0 0 304 72\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\
                 <polygon points=\"{cut},0 304,0 304,{h_cut} {w_cut},72 0,72 0,{cut}\" fill=\"white\"/>\
                 </svg>",
                h_cut = 72.0 - cut,
                w_cut = 304.0 - cut,
            );
            let bi = b;
            let ci = (cut + b * 0.42).min(30.0);
            let border = format!(
                "<svg width=\"76\" height=\"18\" viewBox=\"0 0 304 72\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\
                 <path fill-rule=\"evenodd\" clip-rule=\"evenodd\" d=\"\
                 M{cut} 0 L304 0 L304 {h_cut} L{w_cut} 72 L0 72 L0 {cut} Z \
                 M{ci} {bi} L{w_bi} {bi} L{w_bi} {h_ci} L{w_ci} {h_bi} L{bi} {h_bi} L{bi} {ci} Z\" fill=\"white\"/>\
                 </svg>",
                h_cut = 72.0 - cut,
                w_cut = 304.0 - cut,
                w_bi = 304.0 - bi,
                h_bi = 72.0 - bi,
                h_ci = 72.0 - ci,
                w_ci = 304.0 - ci,
            );
            Some((mask, border))
        }
        DeadlockHpBarShape::Slanted => {
            let skew = 22.0;
            let mask = format!(
                "<svg width=\"76\" height=\"18\" viewBox=\"0 0 304 72\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\
                 <polygon points=\"{skew},0 304,0 {w_sk},72 0,72\" fill=\"white\"/>\
                 </svg>",
                w_sk = 304.0 - skew,
            );
            let bi = b;
            let sx = skew * (bi / 72.0);
            let border = format!(
                "<svg width=\"76\" height=\"18\" viewBox=\"0 0 304 72\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\
                 <path fill-rule=\"evenodd\" clip-rule=\"evenodd\" d=\"\
                 M{skew} 0 L304 0 L{w_sk} 72 L0 72 Z \
                 M{x0:.1} {bi:.1} L{x1:.1} {bi:.1} L{x2:.1} {y1:.1} L{x3:.1} {y1:.1} Z\" fill=\"white\"/>\
                 </svg>",
                w_sk = 304.0 - skew,
                x0 = skew + bi * 1.05 - sx,
                x1 = 304.0 - bi * 1.05 - sx,
                x2 = (304.0 - skew) - bi * 1.05 + sx,
                x3 = bi * 1.05 + sx,
                y1 = 72.0 - bi,
            );
            Some((mask, border))
        }
        DeadlockHpBarShape::Stock | DeadlockHpBarShape::Flat | DeadlockHpBarShape::Rounded => None,
    }
}

fn align_up(value: usize, align: usize) -> usize {
    (value + align - 1) & !(align - 1)
}

/// Parse all raw block payloads from a Source 2 Resource v12 buffer.
#[derive(Debug, Clone)]
pub struct ResourceV12Parsed {
    pub resource_version: u16,
    pub blocks: Vec<([u8; 4], Vec<u8>)>,
}

pub fn parse_resource_v12(bytes: &[u8]) -> Result<ResourceV12Parsed, ProfileError> {
    if bytes.len() < 16 {
        return Err(ProfileError::Io(
            "Truncated Source 2 resource header.".into(),
        ));
    }
    let file_size = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    let hdr_ver = u16::from_le_bytes(bytes[4..6].try_into().unwrap());
    let res_ver = u16::from_le_bytes(bytes[6..8].try_into().unwrap());
    let blk_off = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let blk_cnt = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;

    if hdr_ver != RESOURCE_HEADER_VERSION {
        return Err(ProfileError::Io(format!(
            "Unsupported Source 2 resource header version {hdr_ver}."
        )));
    }
    if file_size < 16 || file_size > bytes.len() || blk_cnt > 64 {
        return Err(ProfileError::Io(
            "Invalid Source 2 resource block header.".into(),
        ));
    }

    let dir_start = 8usize
        .checked_add(blk_off)
        .ok_or_else(|| ProfileError::Io("Resource block directory overflow.".into()))?;
    let mut blocks = Vec::with_capacity(blk_cnt);
    for i in 0..blk_cnt {
        let entry = i
            .checked_mul(12)
            .and_then(|off| dir_start.checked_add(off))
            .ok_or_else(|| ProfileError::Io("Resource block entry overflow.".into()))?;
        let entry_end = entry
            .checked_add(12)
            .ok_or_else(|| ProfileError::Io("Resource block entry overflow.".into()))?;
        if entry_end > file_size {
            return Err(ProfileError::Io(
                "Truncated Source 2 resource block entry.".into(),
            ));
        }
        let mut tag = [0u8; 4];
        tag.copy_from_slice(&bytes[entry..entry + 4]);
        let rel = u32::from_le_bytes(bytes[entry + 4..entry + 8].try_into().unwrap()) as usize;
        let sz = u32::from_le_bytes(bytes[entry + 8..entry + 12].try_into().unwrap()) as usize;
        let abs = (entry + 4)
            .checked_add(rel)
            .ok_or_else(|| ProfileError::Io("Resource block offset overflow.".into()))?;
        let end = abs
            .checked_add(sz)
            .ok_or_else(|| ProfileError::Io("Resource block size overflow.".into()))?;
        if end > file_size {
            return Err(ProfileError::Io(
                "Source 2 resource block exceeds file size.".into(),
            ));
        }
        blocks.push((tag, bytes[abs..end].to_vec()));
    }

    Ok(ResourceV12Parsed {
        resource_version: res_ver,
        blocks,
    })
}

/// Assemble a canonical 16-byte-aligned Source 2 Resource v12 file.
pub fn assemble_resource_v12(resource_version: u16, blocks: &[([u8; 4], &[u8])]) -> Vec<u8> {
    let dir_offset = 16usize;
    let dir_end = dir_offset + blocks.len() * 12;
    let mut cursor = align_up(dir_end, 16);
    let mut placements = Vec::with_capacity(blocks.len());
    for (_, data) in blocks {
        let start = cursor;
        cursor = align_up(start + data.len(), 16);
        placements.push((start, data.len()));
    }
    let total_size = placements
        .last()
        .map(|(start, len)| start + len)
        .unwrap_or(dir_end);

    let mut out = vec![0u8; total_size];
    out[0..4].copy_from_slice(&(total_size as u32).to_le_bytes());
    out[4..6].copy_from_slice(&RESOURCE_HEADER_VERSION.to_le_bytes());
    out[6..8].copy_from_slice(&resource_version.to_le_bytes());
    out[8..12].copy_from_slice(&((dir_offset - 8) as u32).to_le_bytes());
    out[12..16].copy_from_slice(&(blocks.len() as u32).to_le_bytes());

    for (idx, ((tag, data), (abs_start, len))) in blocks.iter().zip(placements.iter()).enumerate() {
        let entry = dir_offset + idx * 12;
        out[entry..entry + 4].copy_from_slice(tag);
        let rel = abs_start - (entry + 4);
        out[entry + 4..entry + 8].copy_from_slice(&(rel as u32).to_le_bytes());
        out[entry + 8..entry + 12].copy_from_slice(&(*len as u32).to_le_bytes());
        out[*abs_start..*abs_start + *len].copy_from_slice(data);
    }

    out
}

/// Minimal valid uncompressed KV3 v5 `RED2` empty-object block used when no
/// stock `RED2` block is available (e.g. unit tests without a game install).
fn minimal_empty_red2_kv3() -> Vec<u8> {
    // Buffer 1: empty string table (4-byte count = 0).
    let b1 = 0u32.to_le_bytes();
    // Buffer 2: 1 root object (0 members -> 4-byte count 0), 1 type byte
    // (OBJECT), and the mandatory 4-byte KV3 v5 end marker (0xFFEEDD00).
    let mut b2 = Vec::with_capacity(9);
    b2.extend_from_slice(&0u32.to_le_bytes());
    b2.push(KV3_TYPE_OBJECT);
    b2.extend_from_slice(&KV3_END_MARKER.to_le_bytes());

    let uncomp_total = (b1.len() + b2.len()) as u32;
    let mut out = Vec::with_capacity(120 + b1.len() + b2.len());
    out.extend_from_slice(&KV3_MAGIC_V5);
    out.extend_from_slice(&KV3_FORMAT_GENERIC_GUID);
    out.extend_from_slice(&0u32.to_le_bytes()); // compression_method = Uncompressed
    out.extend_from_slice(&0u16.to_le_bytes()); // dict_id
    out.extend_from_slice(&0u16.to_le_bytes()); // frame_size
    out.extend_from_slice(&0u32.to_le_bytes()); // string_bytes_len
    out.extend_from_slice(&1u32.to_le_bytes()); // countBytes4 in buffer1 (string count)
    out.extend_from_slice(&0u32.to_le_bytes()); // countBytes8 in buffer1
    out.extend_from_slice(&1u32.to_le_bytes()); // count_types
    out.extend_from_slice(&1u16.to_le_bytes()); // count_objects u16
    out.extend_from_slice(&0u16.to_le_bytes()); // count_arrays u16
    out.extend_from_slice(&uncomp_total.to_le_bytes());
    out.extend_from_slice(&uncomp_total.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // count_blobs
    out.extend_from_slice(&0u32.to_le_bytes()); // blobs_bytes
    out.extend_from_slice(&0u32.to_le_bytes()); // countBytes2 in buffer1
    out.extend_from_slice(&0u32.to_le_bytes()); // sizeBlockCompressedSizesBytes
    out.extend_from_slice(&(b1.len() as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(b2.len() as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // b1_cnt
    out.extend_from_slice(&0u32.to_le_bytes()); // b2_cnt
    out.extend_from_slice(&0u32.to_le_bytes()); // b4_cnt
    out.extend_from_slice(&0u32.to_le_bytes()); // b8_cnt
    out.extend_from_slice(&1u32.to_le_bytes()); // count_nodes
    out.extend_from_slice(&1u32.to_le_bytes()); // count_objects
    out.extend_from_slice(&0u32.to_le_bytes()); // count_arrays
    out.extend_from_slice(&0u32.to_le_bytes()); // count_array_elements
    debug_assert_eq!(out.len(), 120);
    out.extend_from_slice(&b1);
    out.extend_from_slice(&b2);
    out
}

/// Find the byte offset where UTF-8 CSS/SVG text begins inside a Panorama `DATA`
/// block (`[u32 crc32][u16 ref_count][ref_count * (cstr + 8 bytes)][payload]`).
pub fn panorama_data_payload_offset(data: &[u8]) -> Result<usize, ProfileError> {
    if data.len() < 6 {
        return Err(ProfileError::Io("Truncated Panorama DATA block.".into()));
    }
    let count = u16::from_le_bytes(data[4..6].try_into().unwrap()) as usize;
    let mut pos = 6usize;
    for _ in 0..count {
        let rel_nul = data[pos..]
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| ProfileError::Io("Unterminated Panorama reference path.".into()))?;
        pos = pos
            .checked_add(rel_nul + 1 + 8)
            .ok_or_else(|| ProfileError::Io("Panorama reference table overflow.".into()))?;
        if pos > data.len() {
            return Err(ProfileError::Io(
                "Truncated Panorama reference entry in DATA block.".into(),
            ));
        }
    }
    Ok(pos)
}

/// Patch a stock Source 2 `.vcss_c` resource by appending `extra_css` while
/// preserving its `RERL`, `RED2`, and Panorama reference table intact.
pub fn patch_vcss_resource(
    stock_vcss_bytes: &[u8],
    extra_css: &str,
) -> Result<Vec<u8>, ProfileError> {
    let parsed = parse_resource_v12(stock_vcss_bytes)?;
    let mut rerl: Option<Vec<u8>> = None;
    let mut red2: Option<Vec<u8>> = None;
    let mut data: Option<Vec<u8>> = None;

    for (tag, payload) in parsed.blocks {
        match &tag {
            b"RERL" => rerl = Some(payload),
            b"RED2" => red2 = Some(payload),
            b"DATA" => data = Some(payload),
            _ => {}
        }
    }

    let stock_data = data.ok_or_else(|| {
        ProfileError::Io("Stock unit_status_v2.vcss_c is missing its DATA block.".into())
    })?;
    let payload_offset = panorama_data_payload_offset(&stock_data)?;
    let header_and_refs = &stock_data[4..payload_offset];
    let existing_css = &stock_data[payload_offset..];

    let mut new_css = Vec::with_capacity(existing_css.len() + extra_css.len());
    new_css.extend_from_slice(existing_css);
    new_css.extend_from_slice(extra_css.as_bytes());

    let new_crc = crc32fast::hash(&new_css);
    let mut new_data = Vec::with_capacity(4 + header_and_refs.len() + new_css.len());
    new_data.extend_from_slice(&new_crc.to_le_bytes());
    new_data.extend_from_slice(header_and_refs);
    new_data.extend_from_slice(&new_css);

    let fallback_red2 = minimal_empty_red2_kv3();
    let red2_slice = red2.as_deref().unwrap_or(&fallback_red2);
    let mut blocks: Vec<([u8; 4], &[u8])> = Vec::with_capacity(3);
    if let Some(ref rerl_bytes) = rerl {
        blocks.push((*b"RERL", rerl_bytes.as_slice()));
    }
    blocks.push((*b"RED2", red2_slice));
    blocks.push((*b"DATA", new_data.as_slice()));

    Ok(assemble_resource_v12(parsed.resource_version, &blocks))
}

/// Compile standalone Panorama CSS into a canonical Source 2 `.vcss_c` (used
/// only when a synthetic test Deadlock root lacks `pak01_dir.vpk`).
pub fn compile_standalone_vcss(css: &str) -> Vec<u8> {
    let css_bytes = css.as_bytes();
    let crc = crc32fast::hash(css_bytes);
    let mut data = Vec::with_capacity(6 + css_bytes.len());
    data.extend_from_slice(&crc.to_le_bytes());
    data.extend_from_slice(&0u16.to_le_bytes());
    data.extend_from_slice(css_bytes);

    let red2 = minimal_empty_red2_kv3();
    let blocks: [([u8; 4], &[u8]); 2] = [(*b"RED2", red2.as_slice()), (*b"DATA", data.as_slice())];
    assemble_resource_v12(VCSS_RESOURCE_VERSION, &blocks)
}

/// Compile a raw SVG string into a canonical Source 2 `.vsvg_c` resource,
/// reusing the stock `RED2` block when available.
pub fn compile_vsvg_resource(svg: &str, stock_vsvg_bytes: Option<&[u8]>) -> Vec<u8> {
    let svg_bytes = svg.as_bytes();
    let crc = crc32fast::hash(svg_bytes);
    let mut data = Vec::with_capacity(6 + svg_bytes.len());
    data.extend_from_slice(&crc.to_le_bytes());
    data.extend_from_slice(&0u16.to_le_bytes());
    data.extend_from_slice(svg_bytes);

    let stock_red2 = stock_vsvg_bytes
        .and_then(|raw| parse_resource_v12(raw).ok())
        .and_then(|parsed| {
            parsed
                .blocks
                .into_iter()
                .find(|(tag, _)| tag == b"RED2")
                .map(|(_, bytes)| bytes)
        });
    let fallback_red2 = minimal_empty_red2_kv3();
    let red2_slice = stock_red2.as_deref().unwrap_or(&fallback_red2);

    let blocks: [([u8; 4], &[u8]); 2] = [(*b"RED2", red2_slice), (*b"DATA", data.as_slice())];
    assemble_resource_v12(VSVG_RESOURCE_VERSION, &blocks)
}

#[derive(Debug, Default)]
struct StockHpBarAssets {
    unit_status_vcss: Option<Vec<u8>>,
    mask_vsvg: Option<Vec<u8>>,
    border_vsvg: Option<Vec<u8>>,
}

fn read_stock_hpbar_assets(root: &Path) -> Result<StockHpBarAssets, ProfileError> {
    read_stock_hpbar_assets_inner(root, cfg!(test))
}

fn read_stock_hpbar_assets_inner(
    root: &Path,
    allow_missing_pak: bool,
) -> Result<StockHpBarAssets, ProfileError> {
    let pak_dir = citadel_dir(root).join("pak01_dir.vpk");
    if !pak_dir.is_file() {
        if allow_missing_pak {
            return Ok(StockHpBarAssets::default());
        }
        return Err(ProfileError::Io(
            "Could not find Deadlock's game/citadel/pak01_dir.vpk to build custom health bars. Verify your Deadlock game files in Steam and try again."
                .into(),
        ));
    }

    let archive = read_vpk_dir_file_filtered_bounded(
        &pak_dir,
        &|rel| {
            rel.eq_ignore_ascii_case(UNIT_STATUS_VCSS_PATH)
                || rel.eq_ignore_ascii_case(HEALTHBAR_MASK_VSVG_PATH)
                || rel.eq_ignore_ascii_case(HEALTHBAR_BORDER_VSVG_PATH)
        },
        MAX_STOCK_VCSS_ENTRY_BYTES,
        MAX_STOCK_VCSS_TOTAL_BYTES,
    )
    .map_err(|err| {
        ProfileError::Io(format!(
            "Could not read stock Deadlock health bar styles from pak01_dir.vpk: {}",
            err.message()
        ))
    })?;

    let mut out = StockHpBarAssets::default();
    for (path, bytes) in archive.files {
        if path.eq_ignore_ascii_case(UNIT_STATUS_VCSS_PATH) {
            out.unit_status_vcss = Some(bytes);
        } else if path.eq_ignore_ascii_case(HEALTHBAR_MASK_VSVG_PATH) {
            out.mask_vsvg = Some(bytes);
        } else if path.eq_ignore_ascii_case(HEALTHBAR_BORDER_VSVG_PATH) {
            out.border_vsvg = Some(bytes);
        }
    }

    if out.unit_status_vcss.is_none() {
        return Err(ProfileError::Io(
            "Installed Deadlock pak01_dir.vpk does not contain panorama/styles/unit_status_v2.vcss_c."
                .into(),
        ));
    }

    Ok(out)
}

/// Build the managed `execs HP Bars` addon `.vpk` bytes for `config` against
/// `root`. Returns `Ok(None)` when `config.enabled` is `false`.
pub fn build_hp_bars_pack_bytes_for_root(
    root: &Path,
    config: &DeadlockHpBarConfig,
) -> Result<Option<Vec<u8>>, ProfileError> {
    let normalized = validate_and_normalize_hp_bars_config(config)?;
    if !normalized.enabled {
        return Ok(None);
    }

    let stock = read_stock_hpbar_assets(root)?;
    let override_css = generate_hp_bar_override_css(&normalized);

    let vcss_bytes = if let Some(ref stock_vcss) = stock.unit_status_vcss {
        patch_vcss_resource(stock_vcss, &override_css)?
    } else if cfg!(test) {
        compile_standalone_vcss(&override_css)
    } else {
        return Err(ProfileError::Io(
            "Installed Deadlock pak01_dir.vpk did not provide panorama/styles/unit_status_v2.vcss_c."
                .into(),
        ));
    };

    let client_version = read_deadlock_client_version(root);
    let mut addoninfo = String::from(concat!(
        "\"AddonInfo\"\n",
        "{\n",
        "\t\"addonTitle\"\t\t\"execs HP Bars\"\n",
        "\t\"addonAuthor\"\t\t\"execs\"\n",
        "\t\"addonVersion\"\t\t\"1.0\"\n",
    ));
    if let Some(ver) = client_version.as_deref().filter(|v| !v.trim().is_empty()) {
        addoninfo.push_str(&format!("\t\"builtforclient\"\t\t\"{}\"\n", ver.trim()));
    }
    addoninfo.push_str("}\n");

    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    files.insert("addoninfo.txt".to_string(), addoninfo.into_bytes());
    files.insert(
        "modinfo.json".to_string(),
        b"{\"title\":\"execs HP Bars\",\"author\":\"execs\",\"version\":\"1.0\"}\n".to_vec(),
    );
    files.insert(UNIT_STATUS_VCSS_PATH.to_string(), vcss_bytes);

    if let Some((mask_svg, border_svg)) =
        generate_custom_shape_svgs(normalized.shape, normalized.border_px)
    {
        files.insert(
            HEALTHBAR_MASK_VSVG_PATH.to_string(),
            compile_vsvg_resource(&mask_svg, stock.mask_vsvg.as_deref()),
        );
        files.insert(
            HEALTHBAR_BORDER_VSVG_PATH.to_string(),
            compile_vsvg_resource(&border_svg, stock.border_vsvg.as_deref()),
        );
    }

    let vpk_bytes = write_vpk_v2(&files);
    Ok(Some(vpk_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::vpk_meta::inspect_vpk_bytes;
    use crate::vpk::read_vpk_dir_bytes_filtered;

    fn sample_stock_vcss_with_refs() -> Vec<u8> {
        let css = b"@import url(\"s2r://panorama/styles/citadel_base_styles.vcss\");.UnitHealthbarContainer{width:79px;}";
        let ref_path = b"panorama/images/hud/healthbar/healthbar_backer_horiz_border.vsvg\0";
        let mut data = Vec::new();
        data.extend_from_slice(&crc32fast::hash(css).to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(ref_path);
        data.extend_from_slice(&0u32.to_le_bytes()); // dims
        data.extend_from_slice(&0x9653_5731u32.to_le_bytes()); // id
        data.extend_from_slice(css);

        let rerl = b"FAKE_RERL_PAYLOAD_0123456789";
        let red2 = minimal_empty_red2_kv3();
        let srma = b"OPTIONAL_SOURCE_MAP_BYTES";
        let blocks: [([u8; 4], &[u8]); 4] = [
            (*b"RERL", rerl.as_slice()),
            (*b"RED2", red2.as_slice()),
            (*b"DATA", data.as_slice()),
            (*b"SrMa", srma.as_slice()),
        ];
        assemble_resource_v12(VCSS_RESOURCE_VERSION, &blocks)
    }

    #[test]
    fn patch_vcss_preserves_rerl_refs_and_updates_crc() {
        let stock = sample_stock_vcss_with_refs();
        let patched = patch_vcss_resource(&stock, "\n/* test */ .enemy { opacity: 1; }").unwrap();
        let parsed = parse_resource_v12(&patched).unwrap();
        assert_eq!(parsed.resource_version, VCSS_RESOURCE_VERSION);
        let tags: Vec<[u8; 4]> = parsed.blocks.iter().map(|(t, _)| *t).collect();
        assert_eq!(tags, vec![*b"RERL", *b"RED2", *b"DATA"]);
        assert_eq!(parsed.blocks[0].1, b"FAKE_RERL_PAYLOAD_0123456789");

        let data = &parsed.blocks[2].1;
        let payload_off = panorama_data_payload_offset(data).unwrap();
        let css = std::str::from_utf8(&data[payload_off..]).unwrap();
        assert!(css.starts_with("@import url(\"s2r://panorama/styles/citadel_base_styles.vcss\");"));
        assert!(css.contains("/* test */ .enemy { opacity: 1; }"));
        let stored_crc = u32::from_le_bytes(data[0..4].try_into().unwrap());
        assert_eq!(stored_crc, crc32fast::hash(&data[payload_off..]));
    }

    #[test]
    fn compile_vsvg_produces_valid_crc_and_svg_payload() {
        let (mask_svg, border_svg) =
            generate_custom_shape_svgs(DeadlockHpBarShape::Beveled, 2).unwrap();
        let compiled_mask = compile_vsvg_resource(&mask_svg, None);
        let parsed = parse_resource_v12(&compiled_mask).unwrap();
        assert_eq!(parsed.resource_version, VSVG_RESOURCE_VERSION);
        let data = parsed
            .blocks
            .iter()
            .find(|(t, _)| t == b"DATA")
            .unwrap()
            .1
            .as_slice();
        let off = panorama_data_payload_offset(data).unwrap();
        assert_eq!(off, 6);
        let svg_text = std::str::from_utf8(&data[off..]).unwrap();
        assert!(svg_text.starts_with("<svg "));
        assert!(svg_text.contains("<polygon "));
        let crc = u32::from_le_bytes(data[0..4].try_into().unwrap());
        assert_eq!(crc, crc32fast::hash(svg_text.as_bytes()));

        let compiled_border = compile_vsvg_resource(&border_svg, None);
        assert!(parse_resource_v12(&compiled_border).is_ok());
    }

    #[test]
    fn rectangular_bars_override_all_three_tapered_masks() {
        for shape in [DeadlockHpBarShape::Flat, DeadlockHpBarShape::Rounded] {
            let cfg = DeadlockHpBarConfig {
                enabled: true,
                shape,
                ..Default::default()
            };
            let css = generate_hp_bar_override_css(&cfg);
            for selector in [
                ".UnitHealthbarContainer",
                "#UnitHealthbarInner",
                "#UnitHealthbarLines",
            ] {
                let rule = css.lines().find(|line| line.starts_with(selector)).unwrap();
                assert!(rule.contains(
                    r#"opacity-mask: url("s2r://panorama/images/masks/no_mask_png.vtex")"#
                ));
            }
            assert!(css.contains(".healthbar_border { visibility: collapse; }"));
        }
    }

    #[test]
    fn a_changed_generator_needs_a_new_pack_version() {
        let mut generated = String::new();
        for shape in [
            DeadlockHpBarShape::Flat,
            DeadlockHpBarShape::Rounded,
            DeadlockHpBarShape::Beveled,
            DeadlockHpBarShape::Slanted,
        ] {
            let cfg = DeadlockHpBarConfig {
                enabled: true,
                shape,
                ..Default::default()
            };
            generated.push_str(&generate_hp_bar_override_css(&cfg));
            if let Some((mask, border)) = generate_custom_shape_svgs(shape, cfg.border_px) {
                generated.push_str(&mask);
                generated.push_str(&border);
            }
        }
        let hash = crate::hash::sha256_hex(generated.as_bytes());
        assert_eq!(
            (HP_BARS_PACK_VERSION, &hash[..16]),
            ("1", "ea6b542ef4df726d"),
            "raise HP_BARS_PACK_VERSION, then update both values here"
        );
    }

    #[test]
    fn disabled_config_produces_no_vpk_and_no_convars() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = DeadlockHpBarConfig::default();
        assert!(build_hp_bars_pack_bytes_for_root(dir.path(), &cfg)
            .unwrap()
            .is_none());
        assert!(resolve_hp_bars_gameinfo_convars(&cfg).is_empty());
    }

    #[test]
    fn enabled_beveled_pack_bundles_vcss_and_both_vsvg_masks() {
        let dir = tempfile::tempdir().unwrap();
        let citadel = dir.path().join("game/citadel");
        std::fs::create_dir_all(&citadel).unwrap();
        std::fs::write(citadel.join("steam.inf"), "ClientVersion=6905\n").unwrap();
        let cfg = DeadlockHpBarConfig {
            enabled: true,
            shape: DeadlockHpBarShape::Beveled,
            flat_fill: true,
            width_pct: 115,
            height_pct: 110,
            border_px: 2,
            enemy_color: "#ff3355".to_string(),
            tick_amount: 500,
            hp_value_mode: DeadlockHpValueMode::Always,
            damage_wiggle: false,
            damage_trail_speed: DeadlockDamageTrailSpeed::Fast,
            ..Default::default()
        };

        let vpk_bytes = build_hp_bars_pack_bytes_for_root(dir.path(), &cfg)
            .unwrap()
            .expect("pack built");
        let info = inspect_vpk_bytes(&vpk_bytes).unwrap();
        assert_eq!(info.title.as_deref(), Some(EXECS_DEADLOCK_HPBARS_TITLE));
        assert_eq!(info.built_for_client.as_deref(), Some("6905"));
        assert!(info.entry_paths.iter().any(|p| p == UNIT_STATUS_VCSS_PATH));
        assert!(info
            .entry_paths
            .iter()
            .any(|p| p == HEALTHBAR_MASK_VSVG_PATH));
        assert!(info
            .entry_paths
            .iter()
            .any(|p| p == HEALTHBAR_BORDER_VSVG_PATH));

        let archive = read_vpk_dir_bytes_filtered(&vpk_bytes, &|_| true).unwrap();
        let vcss = archive.files.get(UNIT_STATUS_VCSS_PATH).unwrap();
        let parsed = parse_resource_v12(vcss).unwrap();
        let data = &parsed.blocks.iter().find(|(t, _)| t == b"DATA").unwrap().1;
        let off = panorama_data_payload_offset(data).unwrap();
        let css = std::str::from_utf8(&data[off..]).unwrap();
        assert!(css.contains("#FF3355"));
        assert!(css.contains(".active_damage #UnitStatus { animation-name: none; }"));

        let convars = resolve_hp_bars_gameinfo_convars(&cfg);
        assert_eq!(
            convars
                .get("citadel_unit_status_breakpoint_line_small_amt")
                .map(String::as_str),
            Some("500")
        );
        assert_eq!(
            convars
                .get("citadel_unit_status_breakpoint_line_large_amt")
                .map(String::as_str),
            Some("2000")
        );
        assert_eq!(
            convars
                .get("citadel_unit_status_delta_decay_rate")
                .map(String::as_str),
            Some("8")
        );
    }

    #[test]
    fn rejects_invalid_hex_and_out_of_range_bounds() {
        let bad_hex = DeadlockHpBarConfig {
            enabled: true,
            enemy_color: "red".to_string(),
            ..Default::default()
        };
        assert!(validate_and_normalize_hp_bars_config(&bad_hex).is_err());

        let bad_width = DeadlockHpBarConfig {
            enabled: true,
            width_pct: 200,
            ..Default::default()
        };
        assert!(validate_and_normalize_hp_bars_config(&bad_width).is_err());

        let bad_tick = DeadlockHpBarConfig {
            enabled: true,
            tick_amount: 333,
            ..Default::default()
        };
        assert!(validate_and_normalize_hp_bars_config(&bad_tick).is_err());
    }

    #[test]
    fn css_specificity_deferred_fill_kv3_marker_and_strict_pak_checks() {
        // KV3 v5 fallback RED2 must terminate with 0xFFEEDD00.
        let red2 = minimal_empty_red2_kv3();
        assert_eq!(
            &red2[red2.len() - 4..],
            &KV3_END_MARKER.to_le_bytes(),
            "KV3 v5 RED2 must end with 0xFFEEDD00"
        );

        // Production asset reader rejects a Deadlock root missing pak01_dir.vpk.
        let empty_dir = tempfile::tempdir().unwrap();
        assert!(read_stock_hpbar_assets_inner(empty_dir.path(), false).is_err());

        // parse_resource_v12 rejects file_size < 16 and overflowing blk_off.
        let mut tiny_header = [0u8; 16];
        tiny_header[0..4].copy_from_slice(&8u32.to_le_bytes());
        tiny_header[4..6].copy_from_slice(&RESOURCE_HEADER_VERSION.to_le_bytes());
        assert!(parse_resource_v12(&tiny_header).is_err());

        let mut overflow_header = [0u8; 16];
        overflow_header[0..4].copy_from_slice(&16u32.to_le_bytes());
        overflow_header[4..6].copy_from_slice(&RESOURCE_HEADER_VERSION.to_le_bytes());
        overflow_header[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        overflow_header[12..16].copy_from_slice(&1u32.to_le_bytes());
        assert!(parse_resource_v12(&overflow_header).is_err());

        // Stock shape uses team-qualified container selectors and Full ticks beat Valve's double-class rules.
        let stock_cfg = DeadlockHpBarConfig {
            enabled: true,
            shape: DeadlockHpBarShape::Stock,
            flat_fill: true,
            tick_style: DeadlockHpBarTickStyle::Full,
            hp_value_mode: DeadlockHpValueMode::Hidden,
            critical_pulse: DeadlockCriticalPulse::Off,
            ..Default::default()
        };
        let css = generate_hp_bar_override_css(&stock_cfg);
        assert!(css.contains(".enemy .UnitHealthbarContainer"));
        assert!(css.contains("#unit_healthbar_deferred { background-color: #E87F3D;"));
        assert!(css.contains(".health_total_lg #UnitHealthbarLines .line_small.line_small"));
        assert!(css.contains(".health_total_lg #UnitHealthbarLines .line_large.line_large"));
        assert!(css.contains(".ShowAllyHealthValue #UnitHealthbarValue"));
        assert!(css.contains(".health_critical .ShowCriticalState #CriticalIndicator"));
        assert!(css.contains(".friend.health_critical .ShowCriticalState .healthbar_border"));

        let convars = resolve_hp_bars_gameinfo_convars(&stock_cfg);
        assert_eq!(
            convars
                .get("citadel_unit_status_show_health_value")
                .map(String::as_str),
            Some("false")
        );
        assert_eq!(
            convars
                .get("citadel_unit_status_show_ally_health_value")
                .map(String::as_str),
            Some("false")
        );

        // Flat + Steady styles border-color on UnitHealthbarContainer since .healthbar_border is collapsed.
        let flat_steady = DeadlockHpBarConfig {
            enabled: true,
            shape: DeadlockHpBarShape::Flat,
            border_px: 2,
            critical_pulse: DeadlockCriticalPulse::Steady,
            ..Default::default()
        };
        let flat_css = generate_hp_bar_override_css(&flat_steady);
        assert!(flat_css.contains(
            ".enemy.health_critical .ShowCriticalState .UnitHealthbarContainer, .friend.health_critical .ShowCriticalState .UnitHealthbarContainer { border-color: #FF4D4D; }"
        ));
    }
}
