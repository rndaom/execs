//! Byte-preserving edits to the small cfg surface shared by settings panes.

use crate::profile::ProfileError;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ManagedCfgScope {
    Gameplay,
    Crosshair,
    Sounds,
    Viewmodels,
}

impl ManagedCfgScope {
    fn owns(self, name: &[u8]) -> bool {
        let name = name.to_ascii_lowercase();
        match self {
            Self::Gameplay => matches!(
                name.as_slice(),
                b"fov_desired"
                    | b"r_drawtracers"
                    | b"cl_autoreload"
                    | b"hud_fastswitch"
                    | b"sensitivity"
                    | b"zoom_sensitivity_ratio"
                    | b"tf_medigun_autoheal"
                    | b"hud_combattext"
                    | b"hud_combattext_batching"
                    | b"hud_combattext_healing"
            ),
            // Same file as Gameplay; the weapon panel writes these lines.
            Self::Viewmodels => matches!(
                name.as_slice(),
                b"viewmodel_fov"
                    | b"tf_use_min_viewmodels"
                    | b"r_drawviewmodel"
                    | b"cl_flipviewmodels"
                    | b"r_drawtracers_firstperson"
            ),
            Self::Crosshair => matches!(
                name.as_slice(),
                b"cl_crosshair_file"
                    | b"cl_crosshair_scale"
                    | b"cl_crosshair_red"
                    | b"cl_crosshair_green"
                    | b"cl_crosshair_blue"
            ),
            Self::Sounds => matches!(
                name.as_slice(),
                b"tf_dingalingaling"
                    | b"tf_dingalingaling_lasthit"
                    | b"tf_dingaling_pitchmindmg"
                    | b"tf_dingaling_pitchmaxdmg"
                    | b"tf_dingalingaling_effect"
                    | b"tf_dingaling_lasthit_pitchmindmg"
                    | b"tf_dingaling_lasthit_pitchmaxdmg"
                    | b"tf_dingalingaling_last_effect"
                    | b"tf_dingaling_volume"
                    | b"tf_dingaling_lasthit_volume"
                    | b"tf_dingalingaling_repeat_delay"
                    // TF2's Game volume and Music volume, kept per profile so
                    // a replaced config.cfg cannot reset them.
                    | b"volume"
                    | b"snd_musicvolume"
            ),
        }
    }
}

/// A cvar one of the settings panels writes, whatever its scope.
pub(crate) fn is_managed_cvar(name: &str) -> bool {
    [
        ManagedCfgScope::Gameplay,
        ManagedCfgScope::Crosshair,
        ManagedCfgScope::Sounds,
        ManagedCfgScope::Viewmodels,
    ]
    .into_iter()
    .any(|scope| scope.owns(name.as_bytes()))
}

/// Each command of a cfg as written, without separators and comments.
pub(crate) fn commands(text: &[u8]) -> impl Iterator<Item = &[u8]> {
    (Commands { remaining: text }).map(|command| command.body)
}

struct Command<'a> {
    body: &'a [u8],
    trailer: &'a [u8],
}

/// Retain separators and comments as slices; a semicolon-heavy file must not
/// amplify into an allocated vector of commands.
struct Commands<'a> {
    remaining: &'a [u8],
}

impl<'a> Iterator for Commands<'a> {
    type Item = Command<'a>;
    fn next(&mut self) -> Option<Self::Item> {
        let input = self.remaining;
        if input.is_empty() {
            return None;
        }
        let mut quoted = false;
        let mut end = input.len();
        let mut consumed = input.len();
        for (i, &byte) in input.iter().enumerate() {
            if byte == b'"' {
                quoted = !quoted;
            }
            if !quoted && (byte == b';' || byte == b'\n' || byte == b'\r') {
                end = i;
                consumed = i + 1;
                if byte == b'\r' && input.get(i + 1) == Some(&b'\n') {
                    consumed += 1;
                }
                break;
            }
            if !quoted && byte == b'/' && input.get(i + 1) == Some(&b'/') {
                end = i;
                consumed = input[i..]
                    .iter()
                    .position(|b| *b == b'\n')
                    .map_or(input.len(), |n| i + n + 1);
                break;
            }
        }
        self.remaining = &input[consumed..];
        Some(Command {
            body: &input[..end],
            trailer: &input[end..consumed],
        })
    }
}

struct Tokens<'a> {
    remaining: &'a [u8],
}
impl Iterator for Tokens<'_> {
    type Item = Vec<u8>;
    fn next(&mut self) -> Option<Vec<u8>> {
        let input = self.remaining.trim_ascii_start();
        if input.is_empty() {
            self.remaining = input;
            return None;
        }
        let mut token = Vec::new();
        let mut quoted = false;
        for (i, &byte) in input.iter().enumerate() {
            if byte == b'"' {
                quoted = !quoted;
                continue;
            }
            if !quoted && byte.is_ascii_whitespace() {
                self.remaining = &input[i + 1..];
                return Some(token);
            }
            token.push(byte);
        }
        self.remaining = &[];
        Some(token)
    }
}

pub(crate) fn scalar(text: &[u8], name: &str) -> Option<String> {
    let mut value = None;
    for command in (Commands { remaining: text }) {
        let mut tokens = Tokens {
            remaining: command.body,
        };
        if tokens
            .next()
            .is_some_and(|token| token.eq_ignore_ascii_case(name.as_bytes()))
        {
            value = tokens
                .next()
                .and_then(|token| String::from_utf8(token).ok());
        }
    }
    value
}

/// `existing` with the lines of `scope` as `submitted` has them. A line it
/// doesn't have goes; one that stays keeps its place and its comment.
pub(crate) fn merge_scope(
    existing: &[u8],
    submitted: &[u8],
    scope: ManagedCfgScope,
) -> Result<Vec<u8>, ProfileError> {
    validate_quotes(existing)?;
    validate_quotes(submitted)?;
    let name_of = |body| {
        let name = Tokens { remaining: body }.next()?;
        Some(name.to_ascii_lowercase())
    };
    let mut wanted: Vec<(Vec<u8>, &[u8])> = Vec::new();
    for body in commands(submitted) {
        if let Some(name) = name_of(body).filter(|name| scope.owns(name)) {
            wanted.retain(|(other, _)| *other != name);
            wanted.push((name, body.trim_ascii()));
        }
    }
    // The last line for a cvar decides, unless a cfg run after it may set it again.
    let mut places: BTreeMap<Vec<u8>, usize> = BTreeMap::new();
    for (index, body) in commands(existing).enumerate() {
        match name_of(body) {
            Some(name) if name == b"exec" => places.clear(),
            Some(name) if scope.owns(&name) => {
                places.insert(name, index);
            }
            _ => {}
        }
    }
    let mut result = Vec::new();
    for (index, command) in (Commands {
        remaining: existing,
    })
    .enumerate()
    {
        let body = command.body;
        let leading = &body[..body.len() - body.trim_ascii_start().len()];
        if let Some(name) = name_of(body).filter(|name| scope.owns(name)) {
            let stays = places.get(&name) == Some(&index);
            if let Some(at) = wanted.iter().position(|(other, _)| stays && *other == name) {
                let (_, line) = wanted.remove(at);
                if (Tokens { remaining: line }).eq(Tokens { remaining: body }) {
                    result.extend_from_slice(body);
                } else {
                    result.extend_from_slice(leading);
                    result.extend_from_slice(line);
                    result.extend_from_slice(&body[body.trim_ascii_end().len()..]);
                }
            } else if matches!(command.trailer, b"\n" | b"\r" | b"\r\n" | b"") {
                continue;
            } else {
                // Leave the author's comment, separator and leading whitespace.
                result.extend_from_slice(leading);
            }
        } else {
            result.extend_from_slice(body);
        }
        result.extend_from_slice(command.trailer);
    }
    for (_, line) in wanted {
        if !result.is_empty() && !result.ends_with(b"\n") {
            result.push(b'\n');
        }
        result.extend_from_slice(line);
        result.push(b'\n');
    }
    Ok(result)
}

/// Remove every standalone `name …` command that ends its line, the same
/// lines a scope merge would replace. `None` when there is none.
pub(crate) fn drop_standalone_command(existing: &[u8], name: &str) -> Option<Vec<u8>> {
    let mut result = Vec::with_capacity(existing.len());
    let mut dropped = false;
    for command in (Commands {
        remaining: existing,
    }) {
        let matches = (Tokens {
            remaining: command.body,
        })
        .next()
        .is_some_and(|token| token.eq_ignore_ascii_case(name.as_bytes()));
        if matches && matches!(command.trailer, b"\n" | b"\r" | b"\r\n" | b"") {
            dropped = true;
            continue;
        }
        result.extend_from_slice(command.body);
        result.extend_from_slice(command.trailer);
    }
    dropped.then_some(result)
}

pub(crate) fn validate_quotes(text: &[u8]) -> Result<(), ProfileError> {
    for command in (Commands { remaining: text }) {
        let mut quoted = false;
        for &byte in command.body {
            if byte == b'"' {
                quoted = !quoted;
            }
        }
        if quoted {
            return Err(ProfileError::Io(
                "A cfg has an unfinished quoted value. Fix it in Files before saving settings."
                    .into(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn ensure_exec(existing: &[u8], prefix: &str, stem: &str) -> Vec<u8> {
    let target = format!("{prefix}{stem}");
    let legacy = format!("overrides/{stem}");
    let canonical = format!("exec {target} // execs:managed");
    let mut result = Vec::new();
    let mut found = false;
    for command in (Commands {
        remaining: existing,
    }) {
        let mut tokens = Tokens {
            remaining: command.body,
        };
        let mut migrate = false;
        if tokens
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case(b"exec"))
        {
            if let Some(exec) = tokens.next() {
                if tokens.next().is_none() {
                    let exec = exec.strip_suffix(b".cfg").unwrap_or(&exec);
                    if exec == target.as_bytes() {
                        found = true;
                    } else if (exec == stem.as_bytes() || exec == legacy.as_bytes())
                        && command.trailer.trim_ascii() == b"// execs:managed"
                    {
                        migrate = true;
                        found = true;
                    }
                }
            }
        }
        if migrate {
            result.extend_from_slice(format!("exec {target} ").as_bytes());
        } else {
            result.extend_from_slice(command.body);
        }
        result.extend_from_slice(command.trailer);
    }
    if !found {
        if !result.is_empty() && !result.ends_with(b"\n") {
            result.push(b'\n');
        }
        result.extend_from_slice(canonical.as_bytes());
        result.push(b'\n');
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weapon_controls_share_gameplay_scope_without_overwriting_sibling_settings() {
        let original = b"// personal\ncl_autoreload 0\nhud_fastswitch 2\ncl_crosshair_scale 43\ntf_dingaling_volume 0.4\nbind r +reload\n";
        let changed = merge_scope(
            original,
            b"cl_autoreload 1\nhud_fastswitch 2\ncl_crosshair_scale 10\ntf_dingaling_volume 1\n",
            ManagedCfgScope::Gameplay,
        )
        .unwrap();
        assert_eq!(changed, b"// personal\ncl_autoreload 1\nhud_fastswitch 2\ncl_crosshair_scale 43\ntf_dingaling_volume 0.4\nbind r +reload\n");

        for scope in [ManagedCfgScope::Crosshair, ManagedCfgScope::Sounds] {
            let changed = merge_scope(
                original,
                b"cl_autoreload 1\nhud_fastswitch 1\ncl_crosshair_scale 50\ntf_dingaling_volume 0.8\n",
                scope,
            )
            .unwrap();
            assert_eq!(scalar(&changed, "cl_autoreload").as_deref(), Some("0"));
            assert_eq!(scalar(&changed, "hud_fastswitch").as_deref(), Some("2"));
        }
    }

    #[test]
    fn mouse_sensitivity_belongs_to_gameplay_and_keeps_its_exact_decimals() {
        let original = b"sensitivity 3
cl_crosshair_scale 43
tf_dingaling_volume 0.4
";
        let changed = merge_scope(
            original,
            b"sensitivity 2.3456
zoom_sensitivity_ratio 0.793471
cl_crosshair_scale 10
",
            ManagedCfgScope::Gameplay,
        )
        .unwrap();
        assert_eq!(scalar(&changed, "sensitivity").as_deref(), Some("2.3456"));
        assert_eq!(
            scalar(&changed, "zoom_sensitivity_ratio").as_deref(),
            Some("0.793471")
        );
        assert_eq!(
            scalar(&changed, "cl_crosshair_scale").as_deref(),
            Some("43")
        );
        assert_eq!(
            scalar(&changed, "tf_dingaling_volume").as_deref(),
            Some("0.4")
        );

        // Crosshair and Sounds saves never rewrite the player's sensitivity.
        for scope in [ManagedCfgScope::Crosshair, ManagedCfgScope::Sounds] {
            let changed = merge_scope(
                original,
                b"sensitivity 9
cl_crosshair_scale 50
tf_dingaling_volume 0.8
",
                scope,
            )
            .unwrap();
            assert_eq!(scalar(&changed, "sensitivity").as_deref(), Some("3"));
        }
    }

    #[test]
    fn game_and_music_volume_belong_to_the_sounds_scope_only() {
        let original = b"sensitivity 3\nvolume 0.4\nsnd_musicvolume 0.2\n";
        let changed = merge_scope(
            original,
            b"sensitivity 9\nvolume 0.015\nsnd_musicvolume 0\n",
            ManagedCfgScope::Sounds,
        )
        .unwrap();
        assert_eq!(scalar(&changed, "volume").as_deref(), Some("0.015"));
        assert_eq!(scalar(&changed, "snd_musicvolume").as_deref(), Some("0"));
        assert_eq!(scalar(&changed, "sensitivity").as_deref(), Some("3"));

        // Gameplay, Crosshair and Viewmodels saves never touch the volumes.
        for scope in [
            ManagedCfgScope::Gameplay,
            ManagedCfgScope::Crosshair,
            ManagedCfgScope::Viewmodels,
        ] {
            let changed = merge_scope(
                original,
                b"volume 1\nsnd_musicvolume 1\nsensitivity 2\nviewmodel_fov 70\ncl_crosshair_scale 40\n",
                scope,
            )
            .unwrap();
            assert_eq!(scalar(&changed, "volume").as_deref(), Some("0.4"));
            assert_eq!(scalar(&changed, "snd_musicvolume").as_deref(), Some("0.2"));
        }
    }

    #[test]
    fn viewmodel_lines_belong_to_the_viewmodels_scope_only() {
        let original = b"fov_desired 90\nviewmodel_fov 70\nr_drawviewmodel 1\ntf_use_min_viewmodels 0\ncl_flipviewmodels 0\n";
        let changed = merge_scope(
            original,
            b"fov_desired 75\nviewmodel_fov 54.5\nr_drawviewmodel 0\ntf_use_min_viewmodels 1\ncl_flipviewmodels 1\n",
            ManagedCfgScope::Viewmodels,
        )
        .unwrap();
        assert_eq!(scalar(&changed, "fov_desired").as_deref(), Some("90"));
        assert_eq!(scalar(&changed, "viewmodel_fov").as_deref(), Some("54.5"));
        assert_eq!(scalar(&changed, "r_drawviewmodel").as_deref(), Some("0"));
        assert_eq!(
            scalar(&changed, "tf_use_min_viewmodels").as_deref(),
            Some("1")
        );
        assert_eq!(scalar(&changed, "cl_flipviewmodels").as_deref(), Some("1"));

        // A Gameplay save never rewrites the viewmodel lines.
        let changed = merge_scope(
            original,
            b"fov_desired 75\nviewmodel_fov 10\nr_drawviewmodel 0\n",
            ManagedCfgScope::Gameplay,
        )
        .unwrap();
        assert_eq!(scalar(&changed, "fov_desired").as_deref(), Some("75"));
        assert_eq!(scalar(&changed, "viewmodel_fov").as_deref(), Some("70"));
        assert_eq!(scalar(&changed, "r_drawviewmodel").as_deref(), Some("1"));
    }

    #[test]
    fn comfort_toggles_belong_to_gameplay_only() {
        let original = b"tf_medigun_autoheal 0\nhud_combattext 1\nhud_combattext_batching 0\nhud_combattext_healing 1\n";
        let incoming = b"tf_medigun_autoheal 1\nhud_combattext 0\nhud_combattext_batching 1\nhud_combattext_healing 0\n";
        let changed = merge_scope(original, incoming, ManagedCfgScope::Gameplay).unwrap();
        assert_eq!(changed, incoming);
        // Crosshair and Sounds saves never rewrite them.
        let sibling = b"tf_medigun_autoheal 1\nhud_combattext 0\ncl_crosshair_scale 50\ntf_dingaling_volume 0.8\n";
        for scope in [ManagedCfgScope::Crosshair, ManagedCfgScope::Sounds] {
            let changed = merge_scope(original, sibling, scope).unwrap();
            assert_eq!(
                scalar(&changed, "tf_medigun_autoheal").as_deref(),
                Some("0")
            );
            assert_eq!(scalar(&changed, "hud_combattext").as_deref(), Some("1"));
        }
    }

    #[test]
    fn scoped_merge_preserves_other_commands_comments_and_quoted_separators() {
        let old = b"// custom \xff\r\nfov_desired 70; cl_crosshair_scale 40 // keep scale\r\necho \"a; // b\"; tf_dingaling_volume 0.2\r\n";
        let changed = merge_scope(
            old,
            b"fov_desired 90; cl_crosshair_scale 1; tf_dingaling_volume 1",
            ManagedCfgScope::Gameplay,
        )
        .unwrap();
        assert_eq!(changed, b"// custom \xff\r\nfov_desired 90; cl_crosshair_scale 40 // keep scale\r\necho \"a; // b\"; tf_dingaling_volume 0.2\r\n");
        let changed = merge_scope(
            &changed,
            b"fov_desired 10; cl_crosshair_scale 50",
            ManagedCfgScope::Crosshair,
        )
        .unwrap();
        assert!(changed
            .windows(b"fov_desired 90".len())
            .any(|w| w == b"fov_desired 90"));
        assert_eq!(
            scalar(&changed, "cl_crosshair_scale").as_deref(),
            Some("50")
        );
    }

    #[test]
    fn taking_a_change_back_leaves_the_file_as_it_was() {
        let merge = |old: &[u8], new: &[u8]| merge_scope(old, new, ManagedCfgScope::Viewmodels);
        let changed = b"viewmodel_fov 90\nr_drawviewmodel 0\ncl_flipviewmodels 1\n";
        for (original, lines) in [
            (&b"// mine\nfov_desired 90\n"[..], &b"// header\n"[..]),
            (b"", b""),
            (
                b"\tviewmodel_fov 70 // wide\r\nbind r +reload\ncl_flipviewmodels \"0\"\n",
                b"viewmodel_fov 70\ncl_flipviewmodels 0\n",
            ),
        ] {
            let there = merge(original, changed).unwrap();
            assert_eq!(scalar(&there, "viewmodel_fov").as_deref(), Some("90"));
            assert_eq!(scalar(&there, "r_drawviewmodel").as_deref(), Some("0"));
            let back = merge(&there, lines).unwrap();
            assert_eq!(
                String::from_utf8(back).unwrap().replace('"', ""),
                String::from_utf8(original.to_vec())
                    .unwrap()
                    .replace('"', "")
            );
            assert_eq!(merge(original, lines).unwrap(), original);
        }
    }

    #[test]
    fn a_line_before_an_exec_moves_behind_it_and_doubles_go() {
        let old = b"viewmodel_fov 60\nviewmodel_fov 70\nexec mine\n";
        let changed = merge_scope(old, b"viewmodel_fov 90", ManagedCfgScope::Viewmodels).unwrap();
        assert_eq!(changed, b"exec mine\nviewmodel_fov 90\n");
        let old = b"viewmodel_fov 60\nfov_desired 90\nviewmodel_fov 70\n";
        let changed = merge_scope(old, b"viewmodel_fov 80", ManagedCfgScope::Viewmodels).unwrap();
        assert_eq!(changed, b"fov_desired 90\nviewmodel_fov 80\n");
    }

    #[test]
    fn quoted_command_names_never_masquerade_as_exec() {
        let text = b"\"exec overrides/execs_binds\"\n";
        let result = ensure_exec(text, "overrides/", "execs_binds");
        assert!(result.starts_with(text));
        assert!(result.ends_with(b"exec overrides/execs_binds // execs:managed\n"));
        let multiline = b"alias quoted \"say hello\nexec overrides/execs_binds\n\"\n";
        let result = ensure_exec(multiline, "overrides/", "execs_binds");
        assert!(result.starts_with(multiline));
        assert!(result.ends_with(b"exec overrides/execs_binds // execs:managed\n"));
    }

    #[test]
    fn scoped_merge_is_stable_and_refuses_unfinished_quotes() {
        let input = b"// header\r\nfov_desired 70\r\ncl_crosshair_scale 40\r\n";
        let once = merge_scope(input, b"fov_desired 90\n", ManagedCfgScope::Gameplay).unwrap();
        assert_eq!(
            merge_scope(&once, b"fov_desired 90\n", ManagedCfgScope::Gameplay).unwrap(),
            once
        );
        assert!(merge_scope(
            b"echo \"broken",
            b"fov_desired 90",
            ManagedCfgScope::Gameplay
        )
        .is_err());
        // Source has no escapes: a backslash is the key, not part of a quote.
        let backslash = b"bind \"\\\" \"+jump\"\nunbind \"\\\"\nfov_desired 70\n";
        let merged = merge_scope(backslash, b"fov_desired 90", ManagedCfgScope::Gameplay).unwrap();
        assert!(merged.starts_with(b"bind \"\\\" \"+jump\"\nunbind \"\\\"\n"));
        assert_eq!(scalar(&merged, "fov_desired").as_deref(), Some("90"));
    }

    #[test]
    fn semicolon_heavy_autoexec_streams_without_losing_suffix_exec() {
        let mut text = b"x;".repeat(50_000);
        text.extend_from_slice(b"exec overrides/execs_binds.cfg\n");
        assert_eq!(ensure_exec(&text, "overrides/", "execs_binds"), text);
    }
}
