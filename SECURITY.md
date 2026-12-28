# Security

execs writes into Team Fortress 2 and Deadlock installs. A bug that writes the
wrong file, writes while the game is running, or bypasses the lock is a
security report, not a public issue.

**Do not open a public GitHub issue** for anything that could damage an
install, write outside the documented surface, or skip the write lock:

- **Team Fortress 2:** `tf/custom/`, `tf/cfg/overrides/` (or the vanilla user
  cfg files), the Steam Cloud `config.cfg` copy, Steam `localconfig.vdf` (app
  `440`, only while Steam is closed), and the documented Casual setup
  `gameinfo.txt` / `tf2_misc_*.vpk` exception.
- **Deadlock:** `game/citadel/addons/`, `game/citadel/gameinfo.gi`,
  `game/citadel/cfg/`, `video.txt`, `machine_convars.vcfg`,
  `user_convars*.vcfg`, `user_keys*.vcfg`, `citadel_hero_settings.lst` and
  `citadelkeys_personal.lst` (in Steam userdata, its Cloud folder or
  `game/citadel/cfg/`), and Steam `localconfig.vdf` (app
  `1422450`, only while Steam is closed).

Use [Report a vulnerability](https://github.com/rndaom/execs/security/advisories/new)
on this repository to send the report privately to the maintainers.

Please include the execs version (App settings, or the footer before 0.2.0), the OS, and
whether you have a crash log
(`%AppData%\execs\logs\panic.log` or `~/.local/share/execs/logs/panic.log`).

The in-app updater is signed with minisign. Installers are not
Authenticode-signed yet, so Windows SmartScreen may warn when you run a new
version.
Verify the SHA-256 listed on the GitHub release if you want to check the
file before you run it.
