//! The GameBanana categories that hold mods for each class and weapon.

/// Skins for a class's own model.
pub fn of_class(class: &str) -> Option<u64> {
    Some(match class {
        "scout" => 7963,
        "soldier" => 7961,
        "pyro" => 7957,
        "demoman" => 7969,
        "heavy" => 7955,
        "engineer" => 7959,
        "medic" => 7965,
        "sniper" => 7967,
        "spy" => 7953,
        _ => return None,
    })
}

/// Skins for a weapon by its item number. `None` for the few that share a
/// broader category, where a search by name finds more.
pub fn of_weapon(class: &str, item: u32) -> Option<u64> {
    if item == BASE_JUMPER && class == "soldier" {
        return Some(8177);
    }
    let at = WEAPONS.binary_search_by_key(&item, |(own, _)| *own).ok()?;
    Some(WEAPONS[at].1)
}

/// Everything the Engineer builds with his toolbox.
const BUILDABLES: u64 = 7998;

/// Sentry guns, dispensers, teleporters, and sets of all three.
const BUILDINGS: [u64; 4] = [16439, 16440, 16441, 16442];

/// Whether asking for `category` also brings mods filed under `other`.
pub fn includes(category: u64, other: u64) -> bool {
    category == other || (category == BUILDABLES && BUILDINGS.contains(&other))
}

/// Filed under Soldier and again under Multi Class.
const BASE_JUMPER: u32 = 1101;

/// Item number, category; sorted by item.
#[rustfmt::skip]
const WEAPONS: [(u32, u64); 206] = [
    (0, 7983), (1, 7984), (2, 7975), (3, 7986), (4, 7976), (5, 7992), (6, 7996), (7, 7990),
    (8, 7988), (9, 7971), (10, 7971), (11, 7971), (12, 7971), (13, 7972), (14, 7985),
    (15, 7974), (16, 7991), (17, 7989), (18, 7973), (19, 7977), (20, 7978), (21, 7982),
    (22, 7979), (23, 7979), (24, 7980), (25, 8146), (26, 8146), (27, 7997), (28, BUILDABLES), (29, 7999),
    (30, 8181), (35, 8002), (36, 8001), (37, 8003), (38, 8006), (39, 8004), (40, 8005),
    (41, 8007), (42, 8008), (43, 8009), (44, 8014), (45, 8012), (46, 8013), (56, 8022),
    (57, 8020), (58, 8021), (59, 8017), (60, 8179), (61, 8016), (127, 8028), (128, 8026),
    (129, 8027), (130, 8030), (131, 8029), (132, 8025), (133, 8024), (140, 8040), (141, 8039),
    (142, 8042), (153, 8033), (154, 8032), (155, 8041), (159, 8031), (160, 8094), (161, 8034),
    (163, 8036), (171, 8038), (172, 8037), (173, 8114), (214, 8080), (215, 8046), (220, 8054),
    (221, 8048), (222, 8050), (224, 8052), (225, 8058), (226, 8045), (228, 8047), (230, 8057),
    (231, 8083), (232, 8056), (237, 8139), (239, 8059), (264, 8055), (265, 8118), (266, 8060),
    (297, 8180), (298, 8063), (304, 8069), (305, 8070), (307, 8065), (308, 8077), (310, 8064),
    (311, 8086), (312, 8068), (317, 8071), (325, 8084), (326, 8066), (327, 8067), (329, 8085),
    (331, 8072), (348, 8078), (349, 8079), (351, 8081), (354, 8076), (355, 8075), (356, 8074),
    (357, 8073), (401, 8117), (402, 8102), (404, 8113), (405, 16223), (406, 8106), (411, 8152),
    (412, 8095), (413, 8091), (414, 8105), (415, 8121), (416, 8120), (423, 8122), (424, 8089),
    (425, 8099), (426, 8096), (433, 8082), (441, 8103), (442, 8104), (444, 8100), (447, 8116),
    (448, 8092), (449, 8093), (450, 8097), (452, 8108), (457, 8101), (460, 8088), (461, 8090),
    (466, 8098), (474, 8132), (482, 8119), (513, 8107), (525, 8110), (526, 8112), (527, 8111),
    (528, 8115), (572, 8150), (574, 8136), (587, 8125), (588, 8131), (589, 8130), (593, 8134),
    (594, 8137), (595, 8127), (608, 8200), (609, 8124), (638, 8126), (642, 8138), (648, 8133),
    (649, 8128), (656, 8129), (727, 8135), (730, 8141), (735, 7987), (739, 8144), (740, 8143),
    (741, 8142), (751, 8145), (752, 8147), (772, 8148), (773, 8140), (775, 8149), (810, 8157),
    (811, 8153), (812, 8154), (813, 8166), (851, 8155), (863, 8008), (880, 8159), (933, 8167),
    (939, 8158), (947, 8182), (996, 8161), (997, 8160), (998, 8165), (1013, 8168),
    (1092, 8171), (1098, 8173), (1099, 8174), (1100, 8185), (1101, 39126), (1103, 8176),
    (1104, 8175), (1121, 8210), (1123, 8184), (1127, 22387), (1150, 8188), (1151, 8186),
    (1153, 8187), (1178, 8214), (1179, 8215), (1180, 8217), (1181, 8216), (1190, 8213),
    (30474, 8190), (30665, 8197), (30666, 8196), (30667, 8199), (30758, 8198),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weapons_have_a_category_of_their_own() {
        assert!(WEAPONS.windows(2).all(|pair| pair[0].0 < pair[1].0));
        assert_eq!(of_weapon("scout", 13), Some(7972));
        assert_eq!(of_weapon("scout", 23), Some(7979));
        assert_eq!(of_weapon("engineer", 22), Some(7979));
        assert_eq!(of_weapon("soldier", 1101), Some(8177));
        assert_eq!(of_weapon("demoman", 1101), Some(39126));
        assert_eq!(of_weapon("engineer", 25), of_weapon("engineer", 26));
        assert_ne!(of_weapon("engineer", 25), of_weapon("engineer", 28));
        assert_eq!(of_weapon("scout", 954), None);
        // One item for every class, or a copy of a listed weapon, may share a
        // category; the classes themselves never do.
        let classes = super::super::loadout::CLASSES;
        let mut own: Vec<u64> = classes.iter().filter_map(|c| of_class(c)).collect();
        own.sort_unstable();
        own.dedup();
        assert_eq!(own.len(), classes.len());
        assert!(own
            .iter()
            .all(|id| WEAPONS.iter().all(|(_, other)| other != id)));
    }
}
