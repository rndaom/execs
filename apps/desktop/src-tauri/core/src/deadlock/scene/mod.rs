//! Draws the installed Deadlock: heroes and places read from the player's own
//! files, with their mods on top, packed for the interface. Read-only.

pub mod categories;
mod clip;
mod cloth;
pub mod files;
pub mod hero;
pub mod heroes;
mod material;
mod movements;
pub mod place;
pub mod places;
mod skeleton;
pub mod state;
#[cfg(test)]
mod testing;
mod texture;
pub mod touches;

/// Raise when any pack's content changes, so cached packs are rebuilt.
pub const BUILDER_VERSION: u32 = 1;
