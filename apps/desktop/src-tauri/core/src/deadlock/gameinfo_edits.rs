//! Tells the player's own changes to `gameinfo.gi` from what execs wrote into it,
//! and carries them over to the file of a newer Deadlock.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::gameinfo::{
    patch_addons_search_path, EXECS_CONVARS_BEGIN, EXECS_CONVARS_END, EXECS_PERF_MARKER,
};
use super::kv::{
    apply_edits, canonical_kv_value, child_indent, closing_insert_point, line_start_of, newline_of,
    scan_kv, set_block_values, KvSpan, TextEdit,
};
use super::perf::{is_pgi_checked_section, PGI_CHECKED_SECTIONS};
use crate::profile::ProfileError;

const CONVARS: [&str; 2] = ["GameInfo", "ConVars"];
const ROOT: &str = "GameInfo";
const VERSION_KEY: &str = "PGIVersion";

/// Something the player's `gameinfo.gi` has different from Deadlock's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockGameinfoChange {
    pub section: String,
    pub key: String,
    /// `None` when the player took it out.
    pub yours: Option<String>,
    pub game: Option<String>,
    /// Whether it can be put into the game's file as it is now.
    pub fits: bool,
}

/// Whether this is the file execs wrote, with or without changes to it.
pub(super) fn has_execs_marks(text: &str) -> bool {
    text.lines().any(is_mark)
}

fn is_mark(line: &str) -> bool {
    let line = line.trim().trim_start_matches('\u{feff}');
    line.starts_with(EXECS_PERF_MARKER) || line == EXECS_CONVARS_BEGIN || line == EXECS_CONVARS_END
}

/// The text without the comment lines execs puts around its own.
pub(super) fn without_marks(text: &str) -> String {
    let (bom, body) = match text.strip_prefix('\u{feff}') {
        Some(body) => ("\u{feff}", body),
        None => ("", text),
    };
    let kept = body.split_inclusive('\n').filter(|line| !is_mark(line));
    std::iter::once(bom).chain(kept).collect()
}

/// Every ConVar the file sets, by its name in lower case.
pub(super) fn convar_values(text: &str) -> Result<BTreeMap<String, String>, ProfileError> {
    let root = scan_kv(text)?;
    let entries = root.path(&CONVARS).and_then(|b| b.children.as_deref());
    let mut values = BTreeMap::new();
    for entry in entries.unwrap_or(&[]) {
        let value = match &entry.value {
            Some(value) => Some(value),
            None => entry.find("default").first().and_then(|d| d.value.as_ref()),
        };
        if let Some(value) = value {
            values.insert(entry.key.to_ascii_lowercase(), value.clone());
        }
    }
    Ok(values)
}

/// The names of the ConVars between the marks of execs, in lower case.
pub(super) fn fenced_convars(text: &str) -> Vec<String> {
    let mark = |mark: &str| text.find(mark).unwrap_or(text.len());
    let (begin, end) = (mark(EXECS_CONVARS_BEGIN), mark(EXECS_CONVARS_END));
    let root = scan_kv(text).ok();
    let entries = root
        .as_ref()
        .and_then(|root| root.path(&CONVARS)?.children.as_deref());
    let inside = |entry: &&KvSpan| (begin..end).contains(&entry.key_start);
    let entries = entries.unwrap_or(&[]).iter().filter(inside);
    entries
        .map(|entry| entry.key.to_ascii_lowercase())
        .collect()
}

/// What became of the ConVars execs set.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct ConvarChanges {
    /// Still as execs wrote them.
    pub ours: Vec<String>,
    /// Changed by the player; `None` when the line is gone.
    pub theirs: BTreeMap<String, Option<String>>,
}

/// Compares `text` with the `convars` execs last wrote over `base`. A file that
/// didn't begin as the one execs wrote says nothing about a value it leaves out
/// or has as Deadlock does.
pub(super) fn convar_changes(
    text: &str,
    base: Option<&str>,
    convars: &[(String, String)],
    began_as_ours: bool,
) -> Result<ConvarChanges, ProfileError> {
    let now = convar_values(text)?;
    let before = base.map(convar_values).transpose()?.unwrap_or_default();
    let mut changes = ConvarChanges::default();
    for (name, written) in convars {
        let name = name.to_ascii_lowercase();
        match now.get(&name) {
            Some(value) if same_value(value, written) => changes.ours.push(name),
            None if !began_as_ours => {}
            Some(value)
                if !began_as_ours && before.get(&name).is_some_and(|b| same_value(b, value)) => {}
            value => {
                changes.theirs.insert(name, value.cloned());
            }
        }
    }
    Ok(changes)
}

/// The text with these ConVars as they are in `base`, and without execs' marks.
pub(super) fn give_back_convars<'a>(
    text: &str,
    base: Option<&str>,
    names: impl Iterator<Item = &'a String>,
) -> Result<String, ProfileError> {
    let before = base.map(convar_values).transpose()?.unwrap_or_default();
    let now = convar_values(text)?;
    let names: Vec<&String> = names.collect();
    let sets: Vec<(&str, &str)> = names
        .iter()
        .filter_map(|name| Some((name.as_str(), before.get(*name)?.as_str())))
        .collect();
    let mut out = text.to_string();
    if !sets.is_empty() {
        let edits = set_block_values(&out, &CONVARS, &sets, Some("default"), None)?;
        out = apply_edits(&out, edits)?;
    }
    for name in names {
        if before.contains_key(name) || !now.contains_key(name) {
            continue;
        }
        let root = scan_kv(&out)?;
        let entries = root
            .path(&CONVARS)
            .map(|b| b.find(name))
            .unwrap_or_default();
        let edits = entries.into_iter().map(|e| removal(&out, e)).collect();
        out = apply_edits(&out, edits)?;
    }
    Ok(without_marks(&out))
}

pub(super) fn same_value(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    a == b || {
        let (a, b) = (canonical_kv_value(a), canonical_kv_value(b));
        a == b && a.parse::<f64>().is_ok()
    }
}

/// Takes an entry out with its line, unless something else is on that line.
fn removal(text: &str, entry: &KvSpan) -> TextEdit {
    let start = line_start_of(text, entry.key_start);
    let end = text[entry.value_end..]
        .find('\n')
        .map_or(text.len(), |at| entry.value_end + at + 1);
    let after = text[entry.value_end..end].trim();
    let alone = text[start..entry.key_start].trim().is_empty()
        && (after.is_empty() || after.starts_with("//"));
    let (start, end) = if alone {
        (start, end)
    } else {
        (entry.key_start, entry.value_end)
    };
    TextEdit {
        start,
        end,
        replacement: String::new(),
    }
}

/// Whether both set the same, apart from comments, layout and the addons folder.
pub(super) fn same_settings(a: &str, b: &str) -> bool {
    let leaves = |text: &str| -> Option<Leaves> {
        let text = patch_addons_search_path(text, false).ok()?;
        Some(leaves_of(&scan_kv(&text).ok()?))
    };
    matches!((leaves(a), leaves(b)), (Some(a), Some(b)) if same_leaves(&a, &b))
}

/// Whether both are the same text, apart from white space and the addons folder.
pub(super) fn same_text(a: &str, b: &str) -> bool {
    let lines = |text: &str| -> Option<Vec<String>> {
        let text = patch_addons_search_path(text, false).ok()?;
        let words = |line: &str| line.split_whitespace().collect::<Vec<_>>().join(" ");
        Some(text.lines().map(words).filter(|l| !l.is_empty()).collect())
    };
    matches!((lines(a), lines(b)), (Some(a), Some(b)) if a == b)
}

/// The sections matchmaking checks in which `text` differs from `game`.
pub(super) fn changed_checked_sections(text: &str, game: &str) -> Vec<String> {
    let (Ok(ours), Ok(theirs)) = (scan_kv(text), scan_kv(game)) else {
        return Vec::new();
    };
    let leaves = |root: &KvSpan, section: &str| {
        root.path(&[ROOT, section])
            .map(leaves_of)
            .unwrap_or_default()
    };
    PGI_CHECKED_SECTIONS
        .iter()
        .filter(|section| !same_leaves(&leaves(&ours, section), &leaves(&theirs, section)))
        .map(|section| (*section).to_string())
        .collect()
}

/// The game's file with the player's changes in it.
#[derive(Debug)]
pub(super) struct Carried {
    pub text: String,
    pub changes: Vec<DeadlockGameinfoChange>,
}

/// Puts what the player changed from `old` to `theirs` into `new`. What `new`
/// changed as well, and what matchmaking checks, stays as it is there. When
/// `old` isn't known, what only `new` has counts as new in it.
pub(super) fn carry_over(
    old: Option<&str>,
    theirs: &str,
    new: &str,
) -> Result<Carried, ProfileError> {
    let knows_old = old.is_some();
    let old = patch_addons_search_path(old.unwrap_or(new), false)?;
    let theirs = patch_addons_search_path(&without_marks(theirs), false)?;
    let new = patch_addons_search_path(new, false)?;
    let (old_root, their_root, new_root) = (scan_kv(&old)?, scan_kv(&theirs)?, scan_kv(&new)?);
    let block = |root: &KvSpan| -> Result<KvSpan, ProfileError> {
        let found = root.path(&[ROOT]).cloned();
        found.ok_or_else(|| ProfileError::Io("gameinfo.gi has no GameInfo block.".into()))
    };
    let mut carry = Carry {
        theirs: &theirs,
        new: &new,
        newline: newline_of(&new),
        knows_old,
        edits: Vec::new(),
        changes: Vec::new(),
    };
    carry.blocks(
        "",
        &block(&old_root)?,
        &block(&their_root)?,
        &block(&new_root)?,
    );
    let text = apply_edits(&new, carry.edits)?;
    let changes = carry.changes;
    let merged = scan_kv(&text)?;
    for section in PGI_CHECKED_SECTIONS {
        let leaves = |root: &KvSpan| root.path(&[ROOT, section]).map(leaves_of);
        let same = match (leaves(&merged), leaves(&new_root)) {
            (Some(a), Some(b)) => same_leaves(&a, &b),
            (None, None) => true,
            _ => false,
        };
        if !same {
            return Err(ProfileError::Io(format!(
                "Refusing gameinfo.gi: the section '{section}', which matchmaking checks, would change."
            )));
        }
    }
    Ok(Carried { text, changes })
}

/// The values below a block in file order, by their path in lower case.
type Leaves = BTreeMap<String, (String, Vec<String>)>;

fn leaves_of(block: &KvSpan) -> Leaves {
    let mut leaves = Leaves::new();
    for (path, value) in block.flatten_block("") {
        let entry = leaves.entry(path.to_ascii_lowercase());
        entry.or_insert_with(|| (path, Vec::new())).1.push(value);
    }
    leaves
}

fn same_leaves(a: &Leaves, b: &Leaves) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|((name, (_, ours)), (other, (_, theirs)))| {
                name == other && same_values(ours, theirs)
            })
}

fn same_values(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_value(a, b))
}

/// All entries of a block that have one name.
type Group<'a> = Vec<&'a KvSpan>;

fn group_leaves(group: &Group) -> Vec<Leaves> {
    let leaves = |entry: &&KvSpan| match &entry.value {
        Some(value) => Leaves::from([(String::new(), (String::new(), vec![value.clone()]))]),
        None => {
            let mut leaves = leaves_of(entry);
            // An empty block is something else than no block.
            leaves.insert("/".into(), (String::new(), Vec::new()));
            leaves
        }
    };
    group.iter().map(leaves).collect()
}

fn same_group(a: &Group, b: &Group) -> bool {
    let (a, b) = (group_leaves(a), group_leaves(b));
    a.len() == b.len() && a.iter().zip(&b).all(|(a, b)| same_leaves(a, b))
}

struct Carry<'a> {
    theirs: &'a str,
    new: &'a str,
    newline: &'static str,
    knows_old: bool,
    edits: Vec<TextEdit>,
    changes: Vec<DeadlockGameinfoChange>,
}

impl Carry<'_> {
    fn blocks(&mut self, section: &str, old: &KvSpan, theirs: &KvSpan, new: &KvSpan) {
        let mut seen = BTreeSet::new();
        let entries = [theirs, old]
            .into_iter()
            .flat_map(|b| b.children.iter().flatten());
        for entry in entries {
            let name = entry.key.to_ascii_lowercase();
            if (section.is_empty() && name.eq_ignore_ascii_case(VERSION_KEY)) || !seen.insert(name)
            {
                continue;
            }
            let was = old.find(&entry.key);
            let wanted = theirs.find(&entry.key);
            let is = new.find(&entry.key);
            if same_group(&was, &wanted) || same_group(&wanted, &is) {
                continue;
            }
            let checked = section.is_empty() && is_pgi_checked_section(&entry.key);
            if !self.knows_old && wanted.is_empty() {
                continue;
            }
            let look_inside = !self.knows_old && wanted.len() == 1 && wanted[0].is_block();
            if same_group(&was, &is)
                && !checked
                && !(look_inside && is.len() == 1 && is[0].is_block())
            {
                self.replace(new, &wanted, &is);
                self.list(section, &entry.key, &was, &wanted, &is, true);
                continue;
            }
            match (&was[..], &wanted[..], &is[..]) {
                ([was], [wanted], [is])
                    if !checked && was.is_block() && wanted.is_block() && is.is_block() =>
                {
                    self.blocks(&below(section, &entry.key), was, wanted, is);
                }
                _ => self.list(section, &entry.key, &was, &wanted, &is, false),
            }
        }
    }

    /// Puts `wanted` in the place of `is` in the block `new`.
    fn replace(&mut self, new: &KvSpan, wanted: &Group, is: &Group) {
        if wanted.len() == is.len() {
            for (wanted, is) in wanted.iter().zip(is) {
                let value = &self.theirs[wanted.value_start..wanted.value_end];
                self.edits.push(TextEdit {
                    start: is.value_start,
                    end: is.value_end,
                    replacement: self.lines(value),
                });
            }
            return;
        }
        let (mut at, mut lead) = (closing_insert_point(self.new, new), "");
        if at <= new.value_start {
            (at, lead) = (new.value_end.saturating_sub(1), self.newline);
        }
        for (index, entry) in is.iter().enumerate() {
            let edit = removal(self.new, entry);
            if index == 0 && edit.end > entry.value_end {
                (at, lead) = (edit.start, "");
            }
            self.edits.push(edit);
        }
        if wanted.is_empty() {
            return;
        }
        let indent = child_indent(self.new, new);
        let added = wanted.iter().map(|entry| {
            let text = &self.theirs[entry.key_start..entry.value_end];
            format!("{indent}{}{}", self.lines(text), self.newline)
        });
        let replacement = format!("{lead}{}", added.collect::<String>());
        self.edits.push(TextEdit {
            start: at,
            end: at,
            replacement,
        });
    }

    fn lines(&self, text: &str) -> String {
        let text = text.replace("\r\n", "\n");
        match self.newline {
            "\n" => text,
            newline => text.replace('\n', newline),
        }
    }

    fn list(
        &mut self,
        section: &str,
        key: &str,
        was: &Group,
        wanted: &Group,
        is: &Group,
        fits: bool,
    ) {
        let leaves = |group: &Group| -> Leaves {
            let mut all = Leaves::new();
            for entry in group {
                let own = match &entry.value {
                    Some(value) => vec![(key.to_string(), value.clone())],
                    None => entry.flatten_block(key),
                };
                for (path, value) in own {
                    let slot = all.entry(path.to_ascii_lowercase());
                    slot.or_insert_with(|| (path, Vec::new())).1.push(value);
                }
            }
            all
        };
        let (was, wanted, is) = (leaves(was), leaves(wanted), leaves(is));
        let names: BTreeSet<&String> = was.keys().chain(wanted.keys()).collect();
        for name in names {
            let of = |leaves: &Leaves| leaves.get(name).map(|(_, v)| v.clone()).unwrap_or_default();
            let (was, yours, game) = (of(&was), of(&wanted), of(&is));
            if same_values(&was, &yours) || same_values(&yours, &game) {
                continue;
            }
            let path = wanted.get(name).or_else(|| is.get(name));
            let path = path.map_or(name.as_str(), |(path, _)| path.as_str());
            let (inside, key) = path.rsplit_once('/').unwrap_or(("", path));
            let shown = |values: Vec<String>| (!values.is_empty()).then(|| values.join(", "));
            self.changes.push(DeadlockGameinfoChange {
                section: below(section, inside),
                key: key.to_string(),
                yours: shown(yours),
                game: shown(game),
                fits,
            });
        }
    }
}

fn below(section: &str, inside: &str) -> String {
    match (section, inside) {
        ("", inside) => inside.to_string(),
        (section, "") => section.to_string(),
        (section, inside) => format!("{section}/{inside}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deadlock::gameinfo::patch_gameinfo_convars;

    /// Made up, with the shape of the real file.
    const GAME: &str = "\"GameInfo\"\n{\n\tgame \"citadel\"\n\tPGIVersion \"9\"\n\tFileSystem\n\t{\n\t\tSearchPaths\n\t\t{\n\t\t\tGame\tcitadel\n\t\t\tGame\tcore\n\t\t}\n\t}\n\tMaterialSystem2\n\t{\n\t\tRenderModes\n\t\t{\n\t\t\t\"game\" \"Default\"\n\t\t\t\"game\" \"Depth\"\n\t\t}\n\t}\n\tSoundSystem\n\t{\n\t\t\"Steam\" \"1\"\n\t}\n\tConVars\n\t{\n\t\t\"rate\"\n\t\t{\n\t\t\t\"min\" \"98304\"\n\t\t\t\"default\" \"786432\"\n\t\t}\n\t\t\"cl_smooth\" \"1\" // smoothing\n\t}\n}\n";

    fn convars(values: &[(&str, &str)]) -> Vec<(String, String)> {
        let own = |(name, value): &(&str, &str)| (name.to_string(), value.to_string());
        values.iter().map(own).collect()
    }

    fn written(base: &str, values: &[(&str, &str)]) -> String {
        let with_addons = patch_addons_search_path(base, true).unwrap();
        patch_gameinfo_convars(&with_addons, &convars(values)).unwrap()
    }

    const OURS: &[(&str, &str)] = &[("rate", "1000000"), ("fog_enable", "0"), ("cl_smooth", "0")];

    fn separate(text: &str, began_as_ours: bool) -> (String, ConvarChanges) {
        let ours = convars(OURS);
        let changes = convar_changes(text, Some(GAME), &ours, began_as_ours).unwrap();
        let text = give_back_convars(text, Some(GAME), changes.ours.iter()).unwrap();
        (patch_addons_search_path(&text, false).unwrap(), changes)
    }

    #[test]
    fn an_untouched_file_separates_into_the_games_own() {
        let ours = written(GAME, OURS);
        assert!(has_execs_marks(&ours));
        let (theirs, changes) = separate(&ours, true);
        assert!(changes.theirs.is_empty(), "{changes:?}");
        assert!(!has_execs_marks(&theirs));
        assert!(same_settings(&theirs, GAME), "{theirs}");
        assert!(
            theirs.contains("\"cl_smooth\" \"1\" // smoothing"),
            "{theirs}"
        );
    }

    #[test]
    fn the_players_lines_stay_also_between_the_marks_of_execs() {
        let ours = written(GAME, OURS)
            .replace("\"1000000\"", "\"500000\"")
            .replace(
                EXECS_CONVARS_END,
                &format!("\"mine\" \"5\"\n\t\t{EXECS_CONVARS_END}"),
            );
        let fog = ours.lines().find(|l| l.contains("fog_enable")).unwrap();
        let ours = ours.replace(&format!("{fog}\n"), "");
        let (theirs, changes) = separate(&ours, true);
        assert_eq!(changes.ours, ["cl_smooth"]);
        let expected = BTreeMap::from([
            ("rate".to_string(), Some("500000".to_string())),
            ("fog_enable".to_string(), None),
        ]);
        assert_eq!(changes.theirs, expected);
        let values = convar_values(&theirs).unwrap();
        assert_eq!(values["mine"], "5");
        assert_eq!(values["rate"], "500000");
        assert_eq!(values["cl_smooth"], "1");
        assert!(!has_execs_marks(&theirs));
    }

    #[test]
    fn a_replaced_file_says_nothing_about_what_it_leaves_out() {
        let theirs = GAME.replace("\"cl_smooth\" \"1\" // smoothing", "\"fog_enable\" \"1\"");
        let (_, changes) = separate(&theirs.replace('\n', "\r\n"), false);
        assert_eq!(
            changes.theirs,
            BTreeMap::from([("fog_enable".to_string(), Some("1".to_string()))])
        );
        assert!(changes.ours.is_empty());
    }

    #[test]
    fn layout_comments_and_line_endings_are_no_change() {
        let other = GAME
            .replace('\n', "\r\n")
            .replace("\t\t\"Steam\"", "// note\r\n  \"steam\"");
        assert!(same_settings(GAME, &other));
        assert!(same_settings(
            GAME,
            &patch_addons_search_path(GAME, true).unwrap()
        ));
        assert!(!same_settings(
            GAME,
            &GAME.replace("\"98304\"", "\"98305\"")
        ));
        assert!(!same_settings(GAME, "not a file {"));
    }

    fn change(
        section: &str,
        key: &str,
        yours: Option<&str>,
        game: Option<&str>,
        fits: bool,
    ) -> DeadlockGameinfoChange {
        DeadlockGameinfoChange {
            section: section.into(),
            key: key.into(),
            yours: yours.map(str::to_string),
            game: game.map(str::to_string),
            fits,
        }
    }

    #[test]
    fn changes_move_into_the_file_of_a_newer_game() {
        let theirs = GAME
            .replace("\"786432\"", "\"900000\"")
            .replace(
                "\t\t\"cl_smooth\" \"1\" // smoothing\n",
                "\t\t\"mine\" \"5\"\n",
            )
            .replace(
                "\t\t\"Steam\" \"1\"\n",
                "\t\t\"Steam\" \"1\"\n\t\tExtra\n\t\t{\n\t\t\t\"a\" \"b\"\n\t\t}\n",
            );
        let new = GAME
            .replace("PGIVersion \"9\"", "PGIVersion \"10\"")
            .replace(
                "\t\t\"cl_smooth\" \"1\" // smoothing\n",
                "\t\t\"cl_smooth\" \"1\" // smoothing\n\t\t\"new\" \"1\"\n",
            )
            .replace('\n', "\r\n");
        let carried = carry_over(Some(GAME), &written(&theirs, &[]), &new).unwrap();
        let expected = [
            change("SoundSystem/Extra", "a", Some("b"), None, true),
            change(
                "ConVars/rate",
                "default",
                Some("900000"),
                Some("786432"),
                true,
            ),
            change("ConVars", "mine", Some("5"), None, true),
            change("ConVars", "cl_smooth", None, Some("1"), true),
        ];
        assert_eq!(carried.changes, expected);
        assert!(
            !carried.text.replace("\r\n", "").contains('\n'),
            "mixed line endings"
        );
        let values = convar_values(&carried.text).unwrap();
        assert_eq!(values["rate"], "900000");
        assert_eq!(values["new"], "1");
        assert_eq!(values["mine"], "5");
        assert!(!values.contains_key("cl_smooth"));
        assert!(carried.text.contains("PGIVersion \"10\""));
        // A second time, nothing is left to do.
        let again = carry_over(Some(GAME), &theirs, &carried.text).unwrap();
        assert!(again.changes.is_empty(), "{:?}", again.changes);
        assert_eq!(again.text, carried.text);
    }

    #[test]
    fn what_the_game_changed_too_or_matchmaking_checks_is_left_out_and_named() {
        let theirs = GAME
            .replace("\"786432\"", "\"900000\"")
            .replace("\"Depth\"", "\"Mine\"")
            .replace("\"98304\"", "\"1\"");
        let new = GAME.replace("\"786432\"", "\"800000\"");
        let carried = carry_over(Some(GAME), &theirs, &new).unwrap();
        assert_eq!(
            carried.changes,
            [
                change(
                    "MaterialSystem2/RenderModes",
                    "game",
                    Some("Default, Mine"),
                    Some("Default, Depth"),
                    false
                ),
                change("ConVars/rate", "min", Some("1"), Some("98304"), true),
                change(
                    "ConVars/rate",
                    "default",
                    Some("900000"),
                    Some("800000"),
                    false
                ),
            ]
        );
        assert_eq!(convar_values(&carried.text).unwrap()["rate"], "800000");
        assert!(changed_checked_sections(&carried.text, &new).is_empty());
        assert_eq!(changed_checked_sections(&theirs, GAME), ["MaterialSystem2"]);
    }

    #[test]
    fn repeated_and_missing_blocks_are_handled_as_one() {
        let theirs = GAME.replace("Game\tcore\n", "Game\tcore\n\t\t\tGame\tmine\n");
        let carried = carry_over(Some(GAME), &theirs, GAME).unwrap();
        assert_eq!(
            carried.changes,
            [change(
                "FileSystem/SearchPaths",
                "Game",
                Some("citadel, core, mine"),
                Some("citadel, core"),
                true
            )]
        );
        assert!(same_settings(&carried.text, &theirs), "{}", carried.text);
        let without = GAME.replace("\tSoundSystem\n\t{\n\t\t\"Steam\" \"1\"\n\t}\n", "");
        let carried = carry_over(Some(GAME), &without, GAME).unwrap();
        assert!(same_settings(&carried.text, &without), "{}", carried.text);
        let back = carry_over(Some(&without), GAME, &without).unwrap();
        assert!(same_settings(&back.text, GAME), "{}", back.text);
    }

    #[test]
    fn damaged_text_never_panics() {
        for at in 0..GAME.len() {
            let cut = &GAME[..at];
            let _ = carry_over(Some(cut), GAME, GAME);
            let _ = carry_over(Some(GAME), cut, GAME);
            let _ = carry_over(Some(GAME), GAME, cut);
            let _ = convar_changes(cut, Some(GAME), &convars(OURS), true);
        }
        let deep = "a{".repeat(100_000);
        assert!(carry_over(Some(&deep), GAME, GAME).is_err());
    }
}
