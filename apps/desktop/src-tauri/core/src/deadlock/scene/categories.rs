//! The GameBanana category with each hero's skins.

pub fn of_hero(id: &str) -> Option<u64> {
    let at = SKINS.binary_search_by_key(&id, |(hero, _)| *hero).ok()?;
    Some(SKINS[at].1)
}

/// By the game's name for the hero, with the one players know.
#[rustfmt::skip]
const SKINS: [(&str, u64); 44] = [
    ("hero_artist", 49631), // Violet
    ("hero_astro", 36472), // Holliday
    ("hero_atlas", 33306), // Abrams
    ("hero_baba", 49632), // Baba
    ("hero_bebop", 33307), // Bebop
    ("hero_bookworm", 39672), // Paige
    ("hero_chessmaster", 49634), // Solomon
    ("hero_chrono", 33320), // Paradox
    ("hero_deadpack", 49630), // Deadman Danny
    ("hero_doorman", 40060), // The Doorman
    ("hero_drifter", 41492), // Drifter
    ("hero_dynamo", 33308), // Dynamo
    ("hero_familiar", 42675), // Rem
    ("hero_fencer", 42673), // Apollo
    ("hero_forge", 33317), // McGinnis
    ("hero_frank", 39980), // Victor
    ("hero_ghost", 33315), // Lady Geist
    ("hero_gigawatt", 33322), // Seven
    ("hero_haze", 33311), // Haze
    ("hero_hornet", 33324), // Vindicta
    ("hero_inferno", 33312), // Infernus
    ("hero_kelvin", 33314), // Kelvin
    ("hero_krill", 33319), // Mo & Krill
    ("hero_lash", 33316), // Lash
    ("hero_magician", 36529), // Sinclair
    ("hero_mirage", 33318), // Mirage
    ("hero_nano", 41649), // Calico
    ("hero_necro", 42674), // Graves
    ("hero_nurse", 49633), // Nurse Harrow
    ("hero_orion", 33310), // Grey Talon
    ("hero_priest", 42676), // Venator
    ("hero_punkgoat", 41491), // Billy
    ("hero_ratking", 49629), // Rat King
    ("hero_shiv", 33323), // Shiv
    ("hero_synth", 33321), // Pocket
    ("hero_tengu", 33313), // Ivy
    ("hero_unicorn", 42672), // Celeste
    ("hero_vampirebat", 41313), // Mina
    ("hero_viper", 33330), // Vyper
    ("hero_viscous", 33325), // Viscous
    ("hero_warden", 33326), // Warden
    ("hero_werewolf", 42671), // Silver
    ("hero_wraith", 33327), // Wraith
    ("hero_yamato", 33328), // Yamato
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_hero_has_a_category_of_its_own() {
        assert!(SKINS.windows(2).all(|pair| pair[0].0 < pair[1].0));
        let mut own = SKINS.map(|(_, category)| category);
        own.sort_unstable();
        assert!(own.windows(2).all(|pair| pair[0] < pair[1]));
        assert_eq!(of_hero("hero_inferno"), Some(33312));
        assert_eq!(of_hero("hero_yamato"), Some(33328));
        assert_eq!(of_hero("hero_base"), None);
    }
}
