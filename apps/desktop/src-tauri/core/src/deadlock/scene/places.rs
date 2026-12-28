//! The places a scene can be set in: which corner of which map, and where the
//! camera and the heroes stand. The rest is read from the map itself.

/// Metres, y up. `yaw` is in radians about y; 0 faces +z.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    pub pos: [f32; 3],
    pub yaw: f32,
}

/// `fov` is vertical, in degrees.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera {
    pub pos: [f32; 3],
    pub target: [f32; 3],
    pub fov: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Room for one hero in full.
    Hero,
    /// Over the hero's shoulder.
    View,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Hero => "hero",
            Self::View => "view",
        }
    }
}

/// Where the hero and his enemy stand when the camera looks over the hero's
/// shoulder. They face each other.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Duel {
    pub hero: [f32; 3],
    pub enemy: [f32; 3],
}

#[derive(Debug, Clone, Copy)]
pub struct Place {
    pub id: &'static str,
    pub name: &'static str,
    /// The map's file name without `.vpk`.
    pub map: &'static str,
    pub kind: Kind,
    pub camera: Camera,
    pub hero: Spot,
    pub duel: Option<Duel>,
}

/// The first place of each kind is the default.
pub const PLACES: &[Place] = &[
    Place {
        id: "hideout",
        name: "Hideout",
        map: "dl_hideout",
        kind: Kind::Hero,
        camera: Camera {
            pos: [-156.877, -7.81, 301.386],
            target: [-155.4, -7.51, 296.4],
            fov: 32.0,
        },
        hero: Spot {
            pos: [-155.4, -8.66, 296.4],
            yaw: -0.288,
        },
        duel: Some(Duel {
            hero: [-156.6, -8.66, 297.8],
            enemy: [-154.6, -8.66, 289.6],
        }),
    },
    Place {
        id: "midtown",
        name: "Midtown",
        map: "dl_midtown",
        kind: Kind::View,
        camera: Camera {
            pos: [35.512, 11.33, -5.99],
            target: [45.36, 10.77, -1.25],
            fov: 74.0,
        },
        hero: Spot {
            pos: [38.0, 9.55, -5.5],
            yaw: 1.047,
        },
        duel: Some(Duel {
            hero: [38.0, 9.55, -5.5],
            enemy: [45.36, 9.55, -1.25],
        }),
    },
];
