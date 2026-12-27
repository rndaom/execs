//! Which of a schema's edits a save makes. A schema lists a value for every
//! place it knows, and a HUD's own files often differ from its defaults, so
//! only the places that the player's own choices are about are written.
//!
//! Options can share a place. It then gets the value that applying the whole
//! schema in order gives it, whichever option that value comes from: the
//! schema's author saw exactly that result.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::expressions::{self, current_value, reference_len};
use super::{is_truthy, json_to_string, normalize_type, substitute, HudControl, HudSchema};
use crate::profile::ProfileError;

type Options = BTreeMap<String, String>;

/// One value in one HUD file. Includes and lines that are commented out belong
/// to the option that names them, so its name is part of their place.
type Place = Vec<String>;

/// The schema with only the edits that lead from a HUD that holds `applied` to
/// one that holds `wanted`. An option that is left out of `wanted` goes back
/// to the schema's default.
pub(super) fn changes(
    schema: &HudSchema,
    wanted: &Options,
    applied: &Options,
    blocked: &Options,
) -> Result<HudSchema, ProfileError> {
    let mut resolved = expressions::resolve_schema_except(schema, wanted, blocked)?;
    let now = values(&resolved, wanted, blocked);
    let chosen = places(schema, wanted, blocked);
    // Options saved for another version of the schema may not be readable any
    // more. They are written again then.
    let before = expressions::resolve_schema_except(schema, applied, blocked).ok();
    let nothing = Options::new();
    let applied = before.as_ref().map_or(&nothing, |_| applied);
    let before = before.map_or_else(BTreeMap::new, |schema| values(&schema, applied, blocked));
    let held = places(schema, applied, blocked);
    let text = |values: &BTreeMap<Place, (usize, String)>, place: &Place| {
        values.get(place).map(|(_, text)| text.clone())
    };
    let changed: BTreeSet<&Place> = chosen
        .iter()
        .filter(|place| !held.contains(*place) || text(&before, place) != text(&now, place))
        .chain(held.difference(&chosen))
        .collect();

    let mut at = 0;
    for controls in resolved.controls.values_mut() {
        controls.retain_mut(|control| {
            let own = at;
            at += 1;
            if blocked.contains_key(&control.name) {
                return false;
            }
            let is_chosen = wanted.contains_key(&control.name);
            if is_chosen && is_unknown_choice(control, wanted) {
                // Applying it says what is wrong.
                return true;
            }
            let moves = match (is_chosen, applied.contains_key(&control.name)) {
                (true, true) => current_value(control, wanted) != current_value(control, applied),
                (is_chosen, was_chosen) => is_chosen || was_chosen,
            };
            if !moves {
                without_moves(control);
            }
            let (name, edits) = (control.name.clone(), edits_mut(control, wanted));
            let edits_left = edits.is_some_and(|edits| {
                *edits = kept(edits, &name, &mut |place, _| {
                    changed.contains(place) && now.get(place).is_some_and(|(from, _)| *from == own)
                });
                edits.as_object().is_some_and(|files| !files.is_empty())
            });
            // Every cfg of the options is written again with each save.
            edits_left || (moves && has_moves(control)) || (is_chosen && has_cfg(control))
        });
    }
    Ok(resolved)
}

/// The value of every place a resolved schema writes, and which control it comes from.
fn values(
    schema: &HudSchema,
    options: &Options,
    blocked: &Options,
) -> BTreeMap<Place, (usize, String)> {
    let mut values = BTreeMap::new();
    for (at, control) in schema.controls.values().flatten().enumerate() {
        if blocked.contains_key(&control.name) {
            continue;
        }
        let Some((edits, value, toggle)) = edits(control, options) else {
            continue;
        };
        kept(edits, &control.name, &mut |place, edit| {
            values.insert(place.clone(), (at, text(edit, &value, toggle)));
            false
        });
    }
    values
}

/// The places that `options` are about: all that such an option writes, and
/// what another one writes with its value.
fn places(schema: &HudSchema, options: &Options, blocked: &Options) -> BTreeSet<Place> {
    let mut places = BTreeSet::new();
    for control in schema.controls.values().flatten() {
        if blocked.contains_key(&control.name) {
            continue;
        }
        let is_chosen = options.contains_key(&control.name);
        let Some((edits, ..)) = edits(control, options) else {
            continue;
        };
        kept(edits, &control.name, &mut |place, edit| {
            if is_chosen || refers_to(edit, options) {
                places.insert(place.clone());
            }
            false
        });
    }
    places
}

fn refers_to(edit: &Value, options: &Options) -> bool {
    edit.to_string()
        .split('$')
        .skip(1)
        .any(|rest| options.contains_key(&rest[..reference_len(rest)]))
}

fn choice_at(control: &HudControl, options: &Options) -> Option<usize> {
    let value = current_value(control, options);
    let choices = control.options.as_deref().unwrap_or_default();
    choices.iter().position(|choice| choice.value == value)
}

fn is_unknown_choice(control: &HudControl, options: &Options) -> bool {
    normalize_type(&control.control_type) == "combo" && choice_at(control, options).is_none()
}

/// The `Files` an option applies with its value, that value, and whether it is on or off.
fn edits<'a>(
    control: &'a HudControl,
    options: &Options,
) -> Option<(&'a Value, String, Option<bool>)> {
    let value = current_value(control, options);
    match normalize_type(&control.control_type) {
        "combo" => {
            let choice = &control.options.as_ref()?[choice_at(control, options)?];
            Some((choice.files.as_ref()?, choice.value.clone(), None))
        }
        "checkbox" => {
            let on = is_truthy(&value);
            Some((control.files.as_ref()?, value, Some(on)))
        }
        _ => Some((control.files.as_ref()?, value, None)),
    }
}

fn edits_mut<'a>(control: &'a mut HudControl, options: &Options) -> Option<&'a mut Value> {
    if normalize_type(&control.control_type) != "combo" {
        return control.files.as_mut();
    }
    let choice = choice_at(control, options)?;
    control.options.as_mut()?[choice].files.as_mut()
}

fn text(edit: &Value, value: &str, toggle: Option<bool>) -> String {
    let branch = toggle.and_then(|on| edit.get(if on { "true" } else { "false" }));
    match (branch, edit) {
        (None, Value::Array(_) | Value::Object(_)) => {
            format!("{toggle:?} {}", substitute(&edit.to_string(), value))
        }
        _ => substitute(&json_to_string(branch.unwrap_or(edit)), value),
    }
}

/// `files` with only the edits that `keep` wants.
fn kept(files: &Value, name: &str, keep: &mut dyn FnMut(&Place, &Value) -> bool) -> Value {
    let mut left = serde_json::Map::new();
    for (path, patch) in files.as_object().into_iter().flatten() {
        let parts = path.split(['/', '\\']).filter(|part| !part.is_empty());
        let file = parts.collect::<Vec<_>>().join("/").to_ascii_lowercase();
        let of_the_option = file.ends_with(".txt") || patch.get("#base").is_some();
        let mut place = vec![file];
        if of_the_option {
            place.push(name.to_string());
        }
        if let Some(patch) = kept_part(patch, &mut place, keep) {
            left.insert(path.clone(), patch);
        }
    }
    Value::Object(left)
}

fn kept_part(
    edit: &Value,
    place: &mut Place,
    keep: &mut dyn FnMut(&Place, &Value) -> bool,
) -> Option<Value> {
    let section = edit
        .as_object()
        .filter(|edit| !edit.contains_key("true") && !edit.contains_key("false"));
    let Some(section) = section else {
        return keep(place, edit).then(|| edit.clone());
    };
    let mut left = serde_json::Map::new();
    for (key, edit) in section {
        place.push(key.to_ascii_lowercase());
        if let Some(edit) = kept_part(edit, place, keep) {
            left.insert(key.clone(), edit);
        }
        place.pop();
    }
    (!left.is_empty()).then_some(Value::Object(left))
}

fn without_moves(control: &mut HudControl) {
    control.file_name = None;
    control.combo_files = None;
    control.combo_directories = None;
    control.rename_file = None;
    control.write_file = None;
    control.options.iter_mut().flatten().for_each(without_moves);
}

fn has_moves(control: &HudControl) -> bool {
    control.rename_file.is_some()
        || control.write_file.is_some()
        || super::fit::moves_files(control)
        || control.options.iter().flatten().any(has_moves)
}

fn has_cfg(control: &HudControl) -> bool {
    control.write_cfg.is_some() || control.options.iter().flatten().any(has_cfg)
}
