//! Draws the installed game: reads characters, weapons, maps and HUDs from the
//! player's own TF2 files, with their mods on top, and packs them for the
//! interface. Read-only; nothing here writes to the game or a profile.

pub mod bsp;
pub mod cache;
pub mod cast;
pub mod categories;
pub mod draw;
pub mod files;
pub mod hud;
pub mod keyvalues;
pub mod loadout;
pub mod looks;
pub mod material;
pub mod pack;
pub mod place;
pub mod places;
pub mod studio;
pub mod texture;
pub mod weapon;

/// Game units (inches) to metres.
pub const SCALE: f32 = 0.0254;

/// Building a scene frees hundreds of megabytes, which glibc keeps for later
/// unless told otherwise. Call before other threads start.
pub fn return_freed_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: mallopt only sets the allocator's own limits.
    unsafe {
        libc::mallopt(libc::M_ARENA_MAX, 2);
        libc::mallopt(libc::M_TRIM_THRESHOLD, 1 << 20);
        libc::mallopt(libc::M_MMAP_THRESHOLD, 256 << 10);
    }
}

/// What is freed between memory still in use stays with the process until this.
fn return_scattered_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim only gives unused pages back.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Raise when any pack's content changes, so cached packs are rebuilt.
pub const BUILDER_VERSION: u32 = 3;
