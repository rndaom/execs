# Contributing

execs is a single-maintainer project. **Players install published
[releases](https://github.com/rndaom/execs/releases/latest).** Development
(`main`, drafts, local builds) is not a supported install path.

[Bug reports](https://github.com/rndaom/execs/issues/new?template=bug.yml)
and [discussions](https://github.com/rndaom/execs/discussions) are welcome.
A request is considered for a future monthly release; it is not a promise.
Security reports go to [SECURITY.md](SECURITY.md), not a public issue.

Please open an issue before sending a pull request. Unsolicited changes
to the write surface, the updater, or the profile format are declined.

How releases are cut, versioned, and scheduled: [docs/RELEASE.md](docs/RELEASE.md).

## Setup

You need Node 24, pnpm 9 and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)
(Rust stable; WebView2 on Windows, webkit2gtk 4.1 on Linux).

```
pnpm install
pnpm desktop:dev
```

`pnpm dev` runs the frontend alone in a browser with fixture data; append
`?preview=settings-comfig` (or any state listed in `apps/desktop/src/lib/preview.ts`)
to the URL to jump to a screen. The Vite port defaults to 1420; set
`EXECS_DEV_PORT` and pass the matching `devUrl` to Tauri if it is taken.

## Checks

CI runs these on every pull request. Changes to the guide pages alone skip them.

```
pnpm audit
pnpm test
pnpm check
pnpm --filter @execs/desktop build
cargo fmt --all --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --workspace --all-targets --locked -- -D warnings
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --workspace --locked
cargo fmt --manifest-path tools/inventory-probe/Cargo.toml --check
cargo clippy --manifest-path tools/inventory-probe/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path tools/inventory-probe/Cargo.toml --locked
cargo audit --file apps/desktop/src-tauri/Cargo.lock --deny unsound
cargo audit --file tools/inventory-probe/Cargo.lock --deny unsound
node scripts/verify-pinned-huds.mjs
python3 tools/proxy-probe.py
```

`cargo audit` needs `cargo install cargo-audit`. The pinned HUD check downloads the
pinned HUD archives. The proxy probe runs on Linux and needs Python's `cryptography`.

## Ground rules

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) is the product spec. The rules under
"Integrity rules" are not negotiable: the app writes only the documented
Team Fortress 2 surface (`tf/custom/`, `tf/cfg/overrides/` or the vanilla user
cfg files, the Steam Cloud copy of `config.cfg`, Steam `localconfig.vdf` app
`440` while Steam is closed, plus the documented Casual setup exception) and the
documented Deadlock surface (`game/citadel/addons/`, `game/citadel/gameinfo.gi`,
`game/citadel/cfg/`, `video.txt`, `machine_convars.vcfg`, `user_convars*.vcfg`,
`user_keys*.vcfg`, `citadel_hero_settings.lst`, `citadelkeys_personal.lst`, and Steam
`localconfig.vdf` app `1422450` while Steam is closed), never while the
respective game (or Steam for `localconfig.vdf`) is running.

Anything that installs third-party content must credit the source in the UI
and in `THIRD_PARTY.md`, and must fetch it pinned to a release or commit rather
than vendoring it.

User-facing changes add a line under `CHANGELOG.md` `[Unreleased]` in the
same commit.

## Commits

Commit under your own git identity, one change per pull request, with a
description that says what broke, why, and what changed.

## Releases

The playbook is `docs/RELEASE.md`. In short: write the changelog section,
bump `version` in `apps/desktop/package.json`, `src-tauri/tauri.conf.json`,
`src-tauri/Cargo.toml` and `src-tauri/core/Cargo.toml`, then push a
`vX.Y.Z` tag. The workflow builds both platforms, fills the release body
from the changelog, verifies the updater manifest, and publishes.
