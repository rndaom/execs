//! Supported games managed by execs.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GameId {
    #[default]
    Tf2,
    Deadlock,
}

impl GameId {
    pub const ALL: [GameId; 2] = [GameId::Tf2, GameId::Deadlock];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tf2 => "tf2",
            Self::Deadlock => "deadlock",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Tf2 => "Team Fortress 2",
            Self::Deadlock => "Deadlock",
        }
    }

    pub fn short_name(self) -> &'static str {
        match self {
            Self::Tf2 => "TF2",
            Self::Deadlock => "Deadlock",
        }
    }

    pub fn steam_app_id(self) -> &'static str {
        match self {
            Self::Tf2 => "440",
            Self::Deadlock => "1422450",
        }
    }

    pub fn gamebanana_game_id(self) -> u64 {
        match self {
            Self::Tf2 => 297,
            Self::Deadlock => 20948,
        }
    }

    pub fn default_install_dir(self) -> &'static str {
        match self {
            Self::Tf2 => "Team Fortress 2",
            Self::Deadlock => "Deadlock",
        }
    }

    pub fn steam_rungame_url(self) -> &'static str {
        match self {
            Self::Tf2 => "steam://rungameid/440",
            Self::Deadlock => "steam://rungameid/1422450",
        }
    }

    /// Root data directory for a game. TF2 keeps the top-level data dir so
    /// existing profiles, restore points, and caches require no migration.
    pub fn data_dir(self, base: &Path) -> PathBuf {
        match self {
            Self::Tf2 => base.to_path_buf(),
            Self::Deadlock => base.join("deadlock"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_tf2_and_serde_uses_lowercase_ids() {
        assert_eq!(GameId::default(), GameId::Tf2);
        assert_eq!(serde_json::to_string(&GameId::Tf2).unwrap(), "\"tf2\"");
        assert_eq!(
            serde_json::to_string(&GameId::Deadlock).unwrap(),
            "\"deadlock\""
        );
        assert_eq!(
            serde_json::from_str::<GameId>("\"tf2\"").unwrap(),
            GameId::Tf2
        );
        assert_eq!(
            serde_json::from_str::<GameId>("\"deadlock\"").unwrap(),
            GameId::Deadlock
        );
    }

    #[test]
    fn metadata_and_data_dirs_match_spec() {
        assert_eq!(GameId::Tf2.as_str(), "tf2");
        assert_eq!(GameId::Tf2.display_name(), "Team Fortress 2");
        assert_eq!(GameId::Tf2.short_name(), "TF2");
        assert_eq!(GameId::Tf2.steam_app_id(), "440");
        assert_eq!(GameId::Tf2.gamebanana_game_id(), 297);
        assert_eq!(GameId::Tf2.default_install_dir(), "Team Fortress 2");
        assert_eq!(GameId::Tf2.steam_rungame_url(), "steam://rungameid/440");

        assert_eq!(GameId::Deadlock.as_str(), "deadlock");
        assert_eq!(GameId::Deadlock.display_name(), "Deadlock");
        assert_eq!(GameId::Deadlock.short_name(), "Deadlock");
        assert_eq!(GameId::Deadlock.steam_app_id(), "1422450");
        assert_eq!(GameId::Deadlock.gamebanana_game_id(), 20948);
        assert_eq!(GameId::Deadlock.default_install_dir(), "Deadlock");
        assert_eq!(
            GameId::Deadlock.steam_rungame_url(),
            "steam://rungameid/1422450"
        );

        let base = Path::new("/data/execs");
        assert_eq!(GameId::Tf2.data_dir(base), base);
        assert_eq!(GameId::Deadlock.data_dir(base), base.join("deadlock"));
    }
}
