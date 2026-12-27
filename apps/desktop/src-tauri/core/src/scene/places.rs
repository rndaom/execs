//! The places a scene can be set in: where the camera and the characters stand.
//! Everything else, light included, is read from the map itself.

/// Metres, y up. `yaw` is in radians about y; 0 faces +z.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    pub class: &'static str,
    pub pos: [f32; 3],
    pub yaw: f32,
}

/// `fov` is vertical, in degrees. Line-ups need a wider one in windows narrower than 1.72:1,
/// or the ends of the row are cut off.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera {
    pub pos: [f32; 3],
    pub target: [f32; 3],
    pub fov: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// All nine classes in a line-up.
    Team,
    /// What the player sees in a match.
    View,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Team => "team",
            Self::View => "view",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Place {
    pub id: &'static str,
    pub name: &'static str,
    /// The map's file name without `.bsp`.
    pub map: &'static str,
    pub kind: Kind,
    pub camera: Camera,
    pub spots: &'static [Spot],
}

const fn spot(class: &'static str, pos: [f32; 3], yaw: f32) -> Spot {
    Spot { class, pos, yaw }
}

/// The first place of each kind is the default.
pub const PLACES: &[Place] = &[
    Place {
        id: "hoodoo",
        name: "Hoodoo",
        map: "pl_hoodoo_final",
        kind: Kind::Team,
        camera: Camera {
            pos: [16.5, 4.654, 76.25],
            target: [13.936, 4.534, 70.826],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [9.016, 3.276, 71.603], 1.015),
            spot("soldier", [10.108, 3.252, 71.197], 0.952),
            spot("pyro", [11.503, 3.251, 70.814], 0.643),
            spot("demoman", [12.506, 3.251, 70.174], 0.382),
            spot("heavy", [13.69, 3.251, 69.891], 0.336),
            spot("engineer", [14.613, 3.251, 69.455], 0.321),
            spot("medic", [15.54, 3.251, 68.685], -0.224),
            spot("sniper", [16.725, 3.251, 67.903], 0.173),
            spot("spy", [18.005, 3.251, 67.575], -0.122),
        ],
    },
    Place {
        id: "2fort",
        name: "2Fort",
        map: "ctf_2fort",
        kind: Kind::Team,
        camera: Camera {
            pos: [-4.314, 1.405, 20.612],
            target: [-3.067, 1.285, 14.743],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [-7.451, 0.0, 12.38], 0.364),
            spot("soldier", [-6.337, 0.003, 12.719], 0.301),
            spot("pyro", [-4.995, 0.024, 13.26], -0.008),
            spot("demoman", [-3.809, 0.01, 13.358], -0.27),
            spot("heavy", [-2.696, 0.011, 13.851], -0.315),
            spot("engineer", [-1.698, 0.009, 14.063], -0.33),
            spot("medic", [-0.494, -0.008, 14.012], -0.875),
            spot("sniper", [0.923, -0.002, 14.109], -0.478),
            spot("spy", [2.14, 0.0, 14.623], -0.773),
        ],
    },
    Place {
        id: "harvest",
        name: "Harvest",
        map: "koth_harvest_final",
        kind: Kind::Team,
        camera: Camera {
            pos: [-13.513, 1.401, -16.603],
            target: [-8.985, 1.281, -12.667],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [-4.792, 0.0, -15.356], -1.713),
            spot("soldier", [-5.629, 0.0, -14.545], -1.776),
            spot("pyro", [-6.753, 0.0, -13.634], -2.085),
            spot("demoman", [-7.414, 0.0, -12.645], -2.346),
            spot("heavy", [-8.384, 0.0, -11.91], -2.392),
            spot("engineer", [-9.053, 0.0, -11.139], -2.407),
            spot("medic", [-9.593, 0.0, -10.062], -2.952),
            spot("sniper", [-10.364, 0.01, -8.87], -2.555),
            spot("spy", [-11.404, 0.0, -8.055], -2.85),
        ],
    },
    Place {
        id: "lakeside",
        name: "Lakeside",
        map: "koth_lakeside_final",
        kind: Kind::Team,
        camera: Camera {
            pos: [-26.538, 0.986, 38.517],
            target: [-26.538, 0.866, 32.517],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [-31.318, -0.406, 31.117], 0.574),
            spot("soldier", [-30.157, -0.406, 31.217], 0.51),
            spot("pyro", [-28.732, -0.438, 31.467], 0.202),
            spot("demoman", [-27.552, -0.439, 31.317], -0.06),
            spot("heavy", [-26.361, -0.411, 31.567], -0.105),
            spot("engineer", [-25.34, -0.406, 31.567], -0.121),
            spot("medic", [-24.173, -0.406, 31.267], -0.665),
            spot("sniper", [-22.767, -0.406, 31.067], -0.269),
            spot("spy", [-21.47, -0.406, 31.317], -0.563),
        ],
    },
    Place {
        id: "viaduct",
        name: "Viaduct",
        map: "koth_viaduct",
        kind: Kind::Team,
        camera: Camera {
            pos: [-23.538, 1.402, 66.017],
            target: [-28.329, 1.282, 62.406],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [-32.324, 0.0, 65.381], 1.498),
            spot("soldier", [-31.546, 0.0, 64.514], 1.435),
            spot("pyro", [-30.488, 0.009, 63.527], 1.127),
            spot("demoman", [-29.898, 0.037, 62.494], 0.865),
            spot("heavy", [-28.982, 0.021, 61.693], 0.82),
            spot("engineer", [-28.367, 0.012, 60.878], 0.804),
            spot("medic", [-27.904, 0.011, 59.765], 0.26),
            spot("sniper", [-27.218, -0.025, 58.522], 0.656),
            spot("spy", [-26.238, -0.044, 57.637], 0.362),
        ],
    },
    Place {
        id: "swiftwater",
        name: "Swiftwater",
        map: "pl_swiftwater_final1",
        kind: Kind::Team,
        camera: Camera {
            pos: [23.062, -23.851, 109.221],
            target: [27.854, -23.971, 105.611],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [26.096, -25.197, 100.951], -0.351),
            spot("soldier", [26.715, -25.197, 101.938], -0.415),
            spot("pyro", [27.372, -25.171, 103.226], -0.723),
            spot("demoman", [28.202, -25.197, 104.079], -0.985),
            spot("heavy", [28.719, -25.238, 105.18], -1.03),
            spot("engineer", [29.334, -25.288, 105.996], -1.046),
            spot("medic", [30.276, -25.333, 106.747], -1.59),
            spot("sniper", [31.282, -25.33, 107.749], -1.194),
            spot("spy", [31.863, -25.304, 108.936], -1.488),
        ],
    },
    Place {
        id: "hightower",
        name: "Hightower",
        map: "plr_hightower",
        kind: Kind::Team,
        camera: Camera {
            pos: [281.859, -9.621, -171.518],
            target: [276.611, -9.741, -174.427],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [273.07, -10.991, -170.925], 1.638),
            spot("soldier", [273.72, -10.965, -171.892], 1.575),
            spot("pyro", [274.629, -10.967, -173.017], 1.266),
            spot("demoman", [275.07, -10.992, -174.122], 1.005),
            spot("heavy", [275.866, -11.001, -175.042], 0.959),
            spot("engineer", [276.361, -11.02, -175.935], 0.944),
            spot("medic", [276.665, -11.055, -177.101], 0.399),
            spot("sniper", [277.171, -11.093, -178.428], 0.796),
            spot("spy", [278.019, -11.107, -179.441], 0.501),
        ],
    },
    Place {
        id: "suijin",
        name: "Suijin",
        map: "koth_suijin",
        kind: Kind::Team,
        camera: Camera {
            pos: [43.895, 17.43, 89.036],
            target: [38.352, 17.31, 86.74],
            fov: 48.6,
        },
        spots: &[
            spot("scout", [35.229, 16.009, 90.621], 1.752),
            spot("soldier", [35.766, 16.031, 89.586], 1.688),
            spot("pyro", [36.542, 16.034, 88.365], 1.38),
            spot("demoman", [36.855, 16.02, 87.218], 1.118),
            spot("heavy", [37.542, 16.05, 86.213], 1.073),
            spot("engineer", [37.933, 16.017, 85.27], 1.057),
            spot("medic", [38.102, 16.003, 84.077], 0.513),
            spot("sniper", [38.455, 16.054, 82.701], 0.909),
            spot("spy", [39.183, 16.053, 81.599], 0.615),
        ],
    },
    Place {
        id: "swiftwater-view",
        name: "Swiftwater",
        map: "pl_swiftwater_final1",
        kind: Kind::View,
        camera: Camera {
            pos: [42.156, -24.317, 97.914],
            target: [47.909, -24.497, 99.618],
            fov: 73.74,
        },
        spots: &[
            spot("heavy", [46.599, -26.089, 98.761], -1.879),
            spot("medic", [47.213, -26.04, 100.559], -1.453),
        ],
    },
    Place {
        id: "2fort-view",
        name: "2Fort",
        map: "ctf_2fort",
        kind: Kind::View,
        camera: Camera {
            pos: [-4.814, 1.754, -15.888],
            target: [-9.057, 1.573, -11.645],
            fov: 73.74,
        },
        spots: &[
            spot("heavy", [-7.219, 0.076, -11.787], 2.491),
            spot("medic", [-9.305, 0.08, -12.459], 2.823),
        ],
    },
];
