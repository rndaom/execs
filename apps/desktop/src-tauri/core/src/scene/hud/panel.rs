//! One control of a HUD, reduced to what is needed to draw it.

use std::collections::BTreeMap;

use serde::Serialize;

use super::scheme::Color;

fn is_false(value: &bool) -> bool {
    !value
}

/// What an animation can change.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Look {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub w: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub back: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// The material, before pictures are numbered.
    #[serde(skip)]
    pub picture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tex: Option<usize>,
}

impl Look {
    /// Takes over whatever `other` sets.
    pub fn put(&mut self, other: &Self) {
        macro_rules! take {
            ($($field:ident),*) => {$(
                if other.$field.is_some() {
                    self.$field.clone_from(&other.$field);
                }
            )*};
        }
        take!(x, y, w, h, visible, alpha, color, back, font, picture);
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Panel,
    Label,
    Image,
    /// The health cross, filled from the bottom.
    Fill,
    Model,
    /// The class portraits beside the timer.
    Team,
}

/// When a part shows that the game switches on and off itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum When {
    Clip,
    NoClip,
    /// While hurt or overhealed, growing with how much.
    Health,
    LowAmmo,
}

/// Corner size in the texture, then on screen.
pub type Slices = [f64; 4];

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Border {
    #[serde(skip)]
    pub picture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tex: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slices: Option<Slices>,
    /// Lines from the outside in: left, right, top, bottom.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<[Vec<Color>; 4]>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Camera {
    pub fov: f64,
    pub angles: [f64; 3],
    pub origin: [f64; 3],
}

#[derive(Debug, Clone, Serialize)]
pub struct Health {
    /// How far the warning picture grows, in pixels.
    pub grow: i32,
    pub warn: f64,
    pub color: Color,
}

#[derive(Debug, Clone, Serialize)]
pub struct Points {
    /// Between icons, then below them.
    pub gap: [f64; 2],
    pub off: f64,
    pub icon: Box<Panel>,
    #[serde(skip)]
    pub pictures: BTreeMap<String, String>,
    pub tex: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    /// `west` or `east`.
    pub grow: String,
    pub from: String,
    pub span: f64,
    pub back: Color,
}

#[derive(Debug, Clone, Serialize)]
pub struct Team {
    pub max: f64,
    /// Between portraits with up to six players a side, and with more.
    pub gap: [f64; 2],
    pub blu: Row,
    pub red: Row,
    pub bar: Color,
    #[serde(skip)]
    pub pictures: BTreeMap<String, String>,
    pub tex: BTreeMap<String, usize>,
    pub panel: Box<Panel>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    pub name: String,
    pub kind: Kind,
    /// Its control class, lowercase.
    #[serde(skip)]
    pub class: String,
    #[serde(flatten)]
    pub look: Look,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub z: Option<i32>,
    /// Sizes and edges count in the parent instead of the screen.
    #[serde(skip_serializing_if = "is_false")]
    pub in_parent: bool,
    /// The sibling, this panel's corner, and the sibling's corner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin: Option<(String, usize, usize)>,
    /// Changes while health or ammo is `low` or health is `over`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub on: BTreeMap<String, Look>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<When>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border: Option<Border>,
    /// Which corners are round: 1 top left, 2 top right, 4 bottom left, 8 bottom right.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// 0 to 8, from the top left row by row.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inset: Option<[i32; 2]>,
    /// The inset is in HUD units instead of pixels.
    #[serde(skip_serializing_if = "is_false")]
    pub inset_scales: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub upper: bool,
    /// The picture is stretched to the panel.
    #[serde(skip_serializing_if = "is_false")]
    pub fit: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slices: Option<Slices>,
    /// The part of the texture used, in its pixels.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop: Option<[i32; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera: Option<Camera>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health: Option<Health>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub points: Option<Points>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub team: Option<Team>,
    /// The element the game puts this one in, whose box moves and cuts it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<Box<Panel>>,
    /// The part of a HUD element that keeps its place while the element is resized.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lead: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub kids: Vec<Panel>,
}

impl Panel {
    pub fn shown(&self) -> bool {
        self.look.visible != Some(false)
    }

    /// Whether it can appear at all, whatever the player's state.
    pub fn can_show(&self) -> bool {
        self.when.is_some()
            || self.shown() && (self.look.alpha != Some(0) || !self.on.is_empty())
            || self.on.values().any(|l| l.visible == Some(true))
    }

    pub fn every(&mut self, change: &mut impl FnMut(&mut Panel)) {
        change(self);
        if let Some(points) = &mut self.points {
            points.icon.every(change);
        }
        if let Some(team) = &mut self.team {
            team.panel.every(change);
        }
        for kid in &mut self.kids {
            kid.every(change);
        }
    }
}
