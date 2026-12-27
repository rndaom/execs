//! What a character holds, worked out from the game's own item list.

use serde::{Deserialize, Serialize};

/// How a class stands with a weapon; the names the game's animations end in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Hold {
    Primary,
    Secondary,
    Melee,
    Item1,
    Item2,
    Item3,
    Item4,
    Building,
    Pda,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Weapon {
    /// The number the game's item list gives it.
    pub item: u32,
    /// The English name players know.
    pub name: String,
    /// `primary`, `secondary`, `melee`, `pda`, `pda2` or `building`.
    pub slot: String,
    pub hold: Hold,
    /// The model held in third person and by the first-person hands.
    pub model: String,
    /// Shown on the body or beside the weapon, such as a shield or a medigun's backpack.
    pub extra: Vec<String>,
    /// Material family for the RED team.
    pub skin: u32,
    /// Comes with the class, before any item is equipped.
    pub stock: bool,
}
