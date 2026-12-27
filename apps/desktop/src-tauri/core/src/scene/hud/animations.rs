//! HUD animation scripts, reduced to what each event leaves on screen.

use std::collections::{BTreeMap, HashMap, HashSet};

use super::tree::{holds, number, Node, Reader};

/// `(panel, value name)` to value, all lowercase but the value.
pub type Looks = BTreeMap<(String, String), String>;

/// When it starts, how long it takes, and the value it ends on.
type Step = (f64, f64, String);

#[derive(Debug, Clone)]
enum Command {
    Set {
        panel: String,
        what: String,
        value: String,
        start: f64,
        length: f64,
    },
    Run {
        event: String,
        delay: f64,
    },
}

#[derive(Default)]
pub struct Animations {
    events: HashMap<String, Vec<Command>>,
}

fn words(line: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = line.trim_start();
    while !rest.is_empty() {
        let (word, after) = match rest.strip_prefix('"') {
            Some(inner) => inner.split_once('"').unwrap_or((inner, "")),
            None => {
                let end = rest
                    .find(|c: char| c.is_whitespace() || c == '"')
                    .unwrap_or(rest.len());
                rest.split_at(end)
            }
        };
        out.push(word);
        rest = after.trim_start();
    }
    out
}

fn command(line: &str) -> Option<Command> {
    let w = words(line);
    let at = |i: usize| number(w.get(i).copied(), 0.0);
    let lower = |i: usize| w.get(i).map(|t| t.to_lowercase());
    let set = |what: &str, value: usize, start: f64, length: f64| {
        Some(Command::Set {
            panel: lower(1)?,
            what: what.into(),
            value: w.get(value)?.to_string(),
            start,
            length,
        })
    };
    match lower(0)?.as_str() {
        "animate" => {
            // Some ways of easing take a number of their own.
            let extra = match lower(4)?.as_str() {
                "pulse" | "flicker" | "gain" | "bias" => 1,
                _ => 0,
            };
            set(&lower(2)?, 3, at(5 + extra), at(6 + extra))
        }
        "setvisible" => set("visible", 2, at(3), 0.0),
        "setfont" | "setstring" | "settexture" => set(&lower(2)?, 3, at(4), 0.0),
        "runevent" => Some(Command::Run {
            event: lower(1)?,
            delay: at(2),
        }),
        _ => None,
    }
}

impl Animations {
    pub fn read(reader: &Reader) -> Self {
        let mut files = Vec::new();
        if let Some(text) = reader.text("scripts/hudanimations_manifest.txt") {
            for (_, block) in reader.parse(&text).blocks() {
                files.extend(block.entries().iter().filter_map(|(key, node)| match node {
                    Node::Text(file) if **key == *"file" => Some(file.clone()),
                    _ => None,
                }));
            }
        }
        if files.is_empty() {
            files = ["scripts/hudanimations.txt", "scripts/hudanimations_tf.txt"]
                .map(String::from)
                .into();
        }
        let mut out = Self::default();
        for path in files {
            if let Some(text) = reader.text(&path) {
                out.add(&text);
            }
        }
        out
    }

    /// The first script to define an event wins.
    fn add(&mut self, text: &str) {
        let mut open: Option<(String, Vec<Command>)> = None;
        let mut named: Option<String> = None;
        for line in text.lines() {
            let line = line.split("//").next().unwrap_or_default();
            let mut rest = line.trim();
            while !rest.is_empty() {
                if open.is_some() {
                    let (inside, after) = match rest.split_once('}') {
                        Some((inside, after)) => (inside, Some(after)),
                        None => (rest, None),
                    };
                    let (plain, kept) = without_condition(inside);
                    if let (true, Some((_, list))) = (kept, &mut open) {
                        list.extend(command(&plain));
                    }
                    let Some(after) = after else { break };
                    if let Some((name, list)) = open.take() {
                        self.events.entry(name).or_insert(list);
                    }
                    rest = after.trim_start();
                } else if let Some((before, after)) = rest.split_once('{') {
                    if let Some(name) = event_name(before).or(named.take()) {
                        open = Some((name, Vec::new()));
                    }
                    rest = after.trim_start();
                } else {
                    named = event_name(rest).or(named);
                    break;
                }
            }
        }
    }

    /// What an event leaves behind once it has run.
    pub fn after(&self, event: &str) -> Looks {
        let mut out = Looks::new();
        let (sets, _) = self.collect(event);
        for (_, _, panel, what, value) in sets {
            out.insert((panel, what), value);
        }
        out
    }

    /// What an event that keeps repeating shows most of the time.
    pub fn during(&self, event: &str) -> Looks {
        let (sets, period) = self.collect(event);
        let mut steps: BTreeMap<(String, String), Vec<Step>> = BTreeMap::new();
        for (start, length, panel, what, value) in sets {
            steps
                .entry((panel, what))
                .or_default()
                .push((start, length, value));
        }
        steps
            .into_iter()
            .map(|(key, list)| {
                let held = |i: usize| {
                    let end = list.get(i + 1).map_or(period, |next| next.0);
                    (end - list[i].0 - list[i].1).max(0.0)
                };
                let mut best = 0;
                for i in 1..list.len() {
                    let gain = held(i) - held(best);
                    let brighter = key.1 == "alpha"
                        && number(Some(&list[i].2), 0.0) > number(Some(&list[best].2), 0.0);
                    // A pulse rests nowhere, so its first colour is its look.
                    if gain > 0.01 || gain > -0.01 && brighter {
                        best = i;
                    }
                }
                let value = list[best].2.clone();
                (key, value)
            })
            .collect()
    }

    /// Every value an event sets, in time order, and when it starts over.
    #[allow(clippy::type_complexity)]
    fn collect(&self, event: &str) -> (Vec<(f64, f64, String, String, String)>, f64) {
        let mut sets = Vec::new();
        let mut period = 1e6;
        let mut seen = HashSet::new();
        let mut queue = vec![event.to_lowercase()];
        let first = queue[0].clone();
        while let Some(name) = queue.pop() {
            if !seen.insert(name.clone()) {
                continue;
            }
            for command in self.events.get(&name).into_iter().flatten() {
                match command.clone() {
                    Command::Set {
                        panel,
                        what,
                        value,
                        start,
                        length,
                    } => sets.push((start, length, panel, what, value)),
                    Command::Run { event, delay } if delay < 0.05 => queue.push(event),
                    Command::Run { event, delay } if event.starts_with(&first) => {
                        period = delay.min(period);
                    }
                    Command::Run { .. } => {}
                }
            }
        }
        sets.sort_by(|a, b| a.0.total_cmp(&b.0));
        (sets, period)
    }
}

fn event_name(text: &str) -> Option<String> {
    let (plain, _) = without_condition(text);
    let words = words(&plain);
    let at = words.iter().position(|w| w.eq_ignore_ascii_case("event"))?;
    words.get(at + 1).map(|w| w.to_lowercase())
}

/// The line without its `[$X360]`, and whether the line counts here.
fn without_condition(line: &str) -> (String, bool) {
    let Some(from) = line.find("[$").or_else(|| line.find("[!")) else {
        return (line.to_string(), true);
    };
    let to = line[from..].find(']').map_or(line.len(), |i| from + i + 1);
    let plain = format!("{} {}", &line[..from], &line[to..]);
    (plain, holds(&line[from..to]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn looks(text: &str, event: &str) -> (Looks, Looks) {
        let mut animations = Animations::default();
        animations.add(text);
        (animations.during(event), animations.after(event))
    }

    #[test]
    fn finds_what_a_repeating_event_shows() {
        let text = r#"event Pulse // note
        {
            Animate A FgColor "Blue" Linear 0.0 0.075
            Animate A FgColor "Pale Blue" Linear 0.125 0.175
            Animate B Alpha 180 Linear 0.0 0.075
            Animate B Alpha 255 Pulse 2 0.125 0.075
            Animate C Alpha 255 Linear 0.0 0.35
            Animate C Alpha 0 Linear 0.35 0.35
            Animate D Alpha 1 Linear 0.0 0.0 [$X360]
            RunEvent PulseLoop 0.7
            RunEvent Other 0.0
        }
        event PulseLoop { RunEvent Pulse 0.0 }
        event Other { SetVisible E 1 0.0 } event Pulse { Animate A FgColor Red Linear 0 0 }"#;
        let (during, after) = looks(text, "pulse");
        let get = |looks: &Looks, panel: &str, what: &str| {
            looks.get(&(panel.into(), what.into())).cloned()
        };
        assert_eq!(get(&during, "a", "fgcolor").unwrap(), "Pale Blue");
        assert_eq!(get(&during, "b", "alpha").unwrap(), "255");
        assert_eq!(get(&during, "c", "alpha").unwrap(), "255");
        assert_eq!(get(&after, "c", "alpha").unwrap(), "0");
        assert_eq!(get(&during, "d", "alpha"), None);
        assert_eq!(get(&during, "e", "visible").unwrap(), "1");
    }

    #[test]
    fn survives_nonsense() {
        for text in [
            "event",
            "event {",
            "event a { Animate",
            "}{",
            "event a\n{\nAnimate x y z\n\"",
            "event a { RunEvent a 0 RunEvent }",
        ] {
            looks(text, "a");
        }
    }
}
