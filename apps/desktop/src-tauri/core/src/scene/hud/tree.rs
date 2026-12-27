//! KeyValues as HUDs use them: `#base` files merged in and platform conditions settled.

use std::cell::{Cell, OnceCell};
use std::collections::HashMap;
use std::ops::Range;
use std::rc::Rc;

use crate::scene::files::GameFiles;

const MAX_DEPTH: usize = 48;
const MAX_FILES: usize = 256;
const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024;
/// In all files of a HUD together. Large HUDs have about 12,000.
const MAX_ENTRIES: usize = 500_000;
/// Values are copied into every control that names them.
pub const MAX_WORD_BYTES: usize = 2048;
/// Looking through this many names is quicker than keeping an index of them.
const NARROW: usize = 32;

#[derive(Debug, Clone)]
pub enum Node {
    Text(String),
    Block(Block),
}

/// Ordered entries; the first one with a name wins, as in the game.
#[derive(Debug, Clone, Default)]
pub struct Block {
    entries: Vec<(Rc<str>, Node)>,
    /// Where each name comes first, made when a wide block is first asked.
    index: OnceCell<HashMap<Rc<str>, usize>>,
}

impl Block {
    fn find(&self, key: &str) -> Option<usize> {
        if self.entries.len() <= NARROW {
            return self.entries.iter().position(|(k, _)| **k == *key);
        }
        let index = self.index.get_or_init(|| {
            let mut index = HashMap::with_capacity(self.entries.len());
            for (i, (key, _)) in self.entries.iter().enumerate() {
                index.entry(key.clone()).or_insert(i);
            }
            index
        });
        index.get(key).copied()
    }

    pub fn entries(&self) -> &[(Rc<str>, Node)] {
        &self.entries
    }

    pub fn node(&self, key: &str) -> Option<&Node> {
        self.find(key).map(|i| &self.entries[i].1)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        match self.node(key)? {
            Node::Text(text) => Some(text),
            Node::Block(_) => None,
        }
    }

    pub fn block(&self, key: &str) -> Option<&Block> {
        match self.node(key)? {
            Node::Block(block) => Some(block),
            Node::Text(_) => None,
        }
    }

    pub fn blocks(&self) -> impl Iterator<Item = (&str, &Block)> {
        self.entries.iter().filter_map(|(k, n)| match n {
            Node::Block(block) => Some((&**k, block)),
            Node::Text(_) => None,
        })
    }

    pub fn number(&self, key: &str, or: f64) -> f64 {
        number(self.get(key), or)
    }

    pub fn whole(&self, key: &str, or: i32) -> i32 {
        number(self.get(key), f64::from(or)) as i32
    }

    pub fn flag(&self, key: &str) -> bool {
        self.number(key, 0.0) != 0.0
    }

    /// Adds an entry at the end, where one of the same name earlier on hides it.
    pub fn push(&mut self, key: Rc<str>, node: Node) {
        if let Some(index) = self.index.get_mut() {
            index.entry(key.clone()).or_insert(self.entries.len());
        }
        self.entries.push((key, node));
    }

    pub fn put(&mut self, key: Rc<str>, node: Node) {
        match self.find(&key) {
            Some(i) => self.entries[i].1 = node,
            None => self.push(key, node),
        }
    }

    /// What is already here wins; blocks merge into each other.
    pub fn merge(&mut self, other: Block) {
        for (key, node) in other.entries {
            match self.find(&key) {
                Some(i) => {
                    if let (Node::Block(mine), Node::Block(theirs)) = (&mut self.entries[i].1, node)
                    {
                        mine.merge(theirs);
                    }
                }
                None => self.push(key, node),
            }
        }
    }

    /// Lays `block` over the one called `key`: what it says wins.
    pub fn put_over(&mut self, key: Rc<str>, mut block: Block) {
        if let Some(Node::Block(own)) = self.find(&key).map(|i| &mut self.entries[i].1) {
            block.merge(std::mem::take(own));
        }
        self.put(key, Node::Block(block));
    }

    fn take_block(&mut self, key: &str) -> Option<Block> {
        self.block(key)?;
        let i = self.find(key)?;
        self.index.take();
        match self.entries.remove(i).1 {
            Node::Block(block) => Some(block),
            Node::Text(_) => None,
        }
    }
}

/// The number a value starts with, as the game reads it.
pub fn number(text: Option<&str>, or: f64) -> f64 {
    let Some(text) = text.map(str::trim_start) else {
        return or;
    };
    let sign = usize::from(text.starts_with(['-', '+']));
    let mut dot = false;
    let end = text[sign..]
        .find(|c: char| !(c.is_ascii_digit() || c == '.' && !std::mem::replace(&mut dot, true)))
        .map_or(text.len(), |i| i + sign);
    match text[..end].trim_end_matches('.').parse::<f64>() {
        Ok(n) if n.is_finite() => n.clamp(-1e6, 1e6),
        _ => or,
    }
}

pub fn decode(bytes: &[u8]) -> String {
    let wide = |read: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].as_chunks().0.iter().map(|c| read(*c)).collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ => {
            let plain = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            match std::str::from_utf8(plain) {
                Ok(text) => text.to_string(),
                // Old files with single accented bytes.
                Err(_) => bytes.iter().map(|&b| char::from(b)).collect(),
            }
        }
    }
}

/// `[$WIN32]`, `[!$X360]`, `[$WIN32||$LINUX]`. `$WIN32` means any computer.
pub fn holds(condition: &str) -> bool {
    holds_on(condition, std::env::consts::OS)
}

fn holds_on(condition: &str, os: &str) -> bool {
    let is = |name: &str| match name {
        "$WIN32" | "$PC" => true,
        "$WINDOWS" => os == "windows",
        "$LINUX" => os == "linux",
        "$OSX" => os == "macos",
        "$POSIX" => os != "windows",
        _ => false,
    };
    let inner = condition
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']');
    inner.split("||").any(|part| {
        part.split("&&").all(|term| {
            let term = term.trim();
            let name = term.trim_start_matches('!').trim().to_uppercase();
            is(&name) != term.starts_with('!')
        })
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Word,
    Condition,
    Open,
    Close,
}

type Token = (Kind, Range<usize>);

struct Tokens<'a> {
    text: &'a str,
    pos: usize,
    peeked: Option<Option<Token>>,
}

impl Tokens<'_> {
    fn next(&mut self) -> Option<Token> {
        if let Some(token) = self.peeked.take() {
            return token;
        }
        let b = self.text.as_bytes();
        loop {
            let c = *b.get(self.pos)?;
            if c.is_ascii_whitespace() || c == 0 {
                self.pos += 1;
            } else if b[self.pos..].starts_with(b"//") {
                self.pos = line_end(b, self.pos);
            } else if b[self.pos..].starts_with(b"/*") {
                let end = self.text[self.pos..].find("*/");
                self.pos = end.map_or(b.len(), |i| self.pos + i + 2);
            } else {
                break;
            }
        }
        let from = self.pos;
        let find = |start: usize, end: usize, stop: &dyn Fn(u8) -> bool| {
            b[start..end]
                .iter()
                .position(|&c| stop(c))
                .map(|n| start + n)
        };
        match b[from] {
            b'{' | b'}' => {
                self.pos += 1;
                let kind = if b[from] == b'{' {
                    Kind::Open
                } else {
                    Kind::Close
                };
                Some((kind, from..from + 1))
            }
            b'"' => {
                let end = find(from + 1, b.len(), &|c| c == b'"').unwrap_or(b.len());
                self.pos = (end + 1).min(b.len());
                Some((Kind::Word, from + 1..end))
            }
            b'[' => {
                let end = find(from, b.len(), &|c| matches!(c, b']' | b'\n'));
                self.pos = end.map_or(b.len(), |n| n + usize::from(b[n] == b']'));
                Some((Kind::Condition, from..self.pos))
            }
            _ => {
                let stop = |c: u8| c.is_ascii_whitespace() || matches!(c, b'{' | b'}' | b'"');
                self.pos = find(from, b.len(), &stop).unwrap_or(b.len());
                Some((Kind::Word, from..self.pos))
            }
        }
    }

    fn peek(&mut self) -> Option<Kind> {
        if self.peeked.is_none() {
            self.peeked = Some(self.next());
        }
        self.peeked.as_ref()?.as_ref().map(|t| t.0)
    }

    fn condition(&mut self, into: &mut Option<String>) {
        while self.peek() == Some(Kind::Condition) {
            if let Some((_, at)) = self.next() {
                *into = Some(self.text[at].to_string());
            }
        }
    }
}

fn line_end(b: &[u8], from: usize) -> usize {
    b[from..]
        .iter()
        .position(|&c| c == b'\n')
        .map_or(b.len(), |n| from + n)
}

struct Parser<'a> {
    text: &'a str,
    os: &'a str,
    tokens: Tokens<'a>,
    names: HashMap<String, Rc<str>>,
    /// The files named with `#base` and `#include`.
    bases: Vec<String>,
    /// How many more entries are read.
    left: &'a Cell<usize>,
}

impl Parser<'_> {
    fn block(&mut self, depth: usize) -> Block {
        let mut out = Block::default();
        while let Some((kind, at)) = self.tokens.next() {
            match kind {
                Kind::Close if depth > 0 => break,
                Kind::Close | Kind::Open | Kind::Condition => continue,
                Kind::Word => {}
            }
            let Some(left) = self.left.get().checked_sub(1) else {
                break;
            };
            self.left.set(left);
            let key = &self.text[at];
            let mut condition = None;
            self.tokens.condition(&mut condition);
            let node = match self.tokens.peek() {
                Some(Kind::Open) => {
                    self.tokens.next();
                    if depth >= MAX_DEPTH {
                        continue;
                    }
                    Node::Block(self.block(depth + 1))
                }
                Some(Kind::Word) => {
                    let Some((_, at)) = self.tokens.next() else {
                        break;
                    };
                    if at.len() > MAX_WORD_BYTES {
                        continue;
                    }
                    Node::Text(self.text[at].to_string())
                }
                _ => continue,
            };
            self.tokens.condition(&mut condition);
            if key.len() > MAX_WORD_BYTES {
                continue;
            }
            let key = key.to_lowercase();
            if let (0, "#base" | "#include", Node::Text(text)) = (depth, key.as_str(), &node) {
                if self.bases.len() < MAX_FILES {
                    self.bases.push(text.clone());
                }
                continue;
            }
            if condition.is_none_or(|c| holds_on(&c, self.os)) {
                let known = self.names.entry(key);
                let key = known.or_insert_with_key(|k| Rc::from(k.as_str())).clone();
                out.push(key, node);
            }
        }
        out
    }
}

/// Reads HUD files, following the files they name.
pub struct Reader<'a> {
    pub files: &'a GameFiles,
    /// Files and bytes read so far.
    read: Cell<(usize, usize)>,
    /// Entries still to be read at most.
    left: Cell<usize>,
}

impl<'a> Reader<'a> {
    pub fn new(files: &'a GameFiles) -> Self {
        Self {
            files,
            read: Cell::new((0, 0)),
            left: Cell::new(MAX_ENTRIES),
        }
    }

    /// `None` when the file is missing, or the HUD names more than any real one does.
    pub fn text(&self, path: &str) -> Option<String> {
        let (count, bytes) = self.read.get();
        if count >= MAX_FILES || bytes >= MAX_TOTAL_BYTES {
            return None;
        }
        let data = self.files.read(path)?;
        self.read.set((count + 1, bytes + data.len()));
        (data.len() <= MAX_FILE_BYTES).then(|| decode(&data))
    }

    /// The entries of one file, and the files it names.
    fn parse_on(&self, text: &str, os: &str) -> (Block, Vec<String>) {
        let mut parser = Parser {
            text,
            os,
            tokens: Tokens {
                text,
                pos: 0,
                peeked: None,
            },
            names: HashMap::new(),
            bases: Vec::new(),
            left: &self.left,
        };
        let root = parser.block(0);
        (root, parser.bases)
    }

    pub fn parse(&self, text: &str) -> Block {
        self.parse_on(text, std::env::consts::OS).0
    }

    /// What is inside the file's root key, with every `#base` file merged in below it.
    pub fn load(&self, path: &str) -> Option<Block> {
        self.load_on(path, std::env::consts::OS)
    }

    /// The same, with the values meant for another system.
    pub fn load_on(&self, path: &str, os: &str) -> Option<Block> {
        self.load_at(path, os, &mut Vec::new())
    }

    fn load_at(&self, path: &str, os: &str, open: &mut Vec<String>) -> Option<Block> {
        if open.len() > 24 || open.iter().any(|p| p == path) {
            return None;
        }
        let (parsed, bases) = self.parse_on(&self.text(path)?, os);
        let mut root = Block::default();
        for (_, node) in parsed.entries {
            if let Node::Block(block) = node {
                root.merge(block);
            }
        }
        open.push(path.to_string());
        for base in bases {
            let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
            let found = [format!("{folder}/{base}"), base]
                .iter()
                .filter_map(|p| resolve(p))
                .find_map(|p| self.load_at(&p, os, open));
            if let Some(block) = found {
                root.merge(block);
            }
        }
        open.pop();
        Some(root)
    }
}

/// Settles `..` in a path. A HUD sits in `tf/custom/<name>`, so `../../cfg/a` is `tf/cfg/a`.
fn resolve(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    let mut above = 0;
    for part in path.split(['/', '\\']) {
        match part.trim() {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    above += 1;
                }
            }
            part => parts.push(part),
        }
    }
    match above {
        0 | 2 => {}
        3 if parts.first().is_some_and(|p| p.eq_ignore_ascii_case("tf")) => {
            parts.remove(0);
        }
        _ => return None,
    }
    (!parts.is_empty()).then(|| parts.join("/").to_lowercase())
}

/// `if_match { ... }` blocks replace their parent's values while the condition holds.
pub fn apply_conditions(block: &mut Block, conditions: &[&str]) {
    for (_, node) in &mut block.entries {
        if let Node::Block(inner) = node {
            apply_conditions(inner, conditions);
        }
    }
    for condition in conditions {
        let found = block.take_block(condition).unwrap_or_default();
        for (key, node) in found.entries {
            block.put(key, node);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(list: &[(&str, &[u8])]) -> GameFiles {
        let mut files = GameFiles::default();
        files.put_memory_first(
            list.iter()
                .map(|(path, bytes)| (path.to_string(), bytes.to_vec()))
                .collect(),
        );
        files
    }

    #[test]
    fn follows_base_files_and_keeps_the_strongest_value() {
        let wide: Vec<u8> = [0xff, 0xfe]
            .into_iter()
            .chain(
                "\"Root\" { \"A\" { \"tall\" \"9\" \"é\" \"2\" } }"
                    .encode_utf16()
                    .flat_map(u16::to_le_bytes),
            )
            .collect();
        let files = files(&[
            (
                "resource/ui/a.res",
                b"// top\n#base \"../base.res\"\n#include ..\\..\\resource/wide.res\nRoot { A { xpos 1 [$X360] xpos 5 [$OSX] xpos 2 [$WIN32] xpos 3 } }",
            ),
            (
                "resource/base.res",
                b"#base ui/a.res\nX { A { xpos 8 ypos \"c-5\" // note\n } B { v 1 } }",
            ),
            ("resource/wide.res", &wide),
        ]);
        let root = Reader::new(&files).load("resource/ui/a.res").unwrap();
        let a = root.block("a").unwrap();
        assert_eq!(a.get("xpos"), Some("2"));
        assert_eq!(a.get("ypos"), Some("c-5"));
        assert_eq!(a.get("tall"), Some("9"));
        assert_eq!(a.get("é"), Some("2"));
        assert!(root.block("b").unwrap().flag("v"));
    }

    #[test]
    fn settles_conditions_and_paths() {
        assert!(holds("[$WIN32]") && holds("[!$X360]") && !holds("[$X360||$GAMECONSOLE]"));
        assert!(!holds("[$WIN32&&$X360]"));
        assert!(holds_on("[$POSIX]", "linux") && !holds_on("[$OSX]", "linux"));
        assert_eq!(
            resolve("resource/ui/../../../../cfg/a.res").unwrap(),
            "cfg/a.res"
        );
        assert_eq!(resolve("a/../../b"), None);
        assert_eq!(number(Some(" -1.5x"), 0.0), -1.5);
        assert_eq!(number(Some("c5"), 7.0), 7.0);
        assert_eq!(number(Some("1.2.3"), 0.0), 1.2);
    }

    #[test]
    fn reads_text_however_it_is_stored() {
        for (bytes, text) in [
            (&b"plain"[..], "plain"),
            (b"\xef\xbb\xbfmarked", "marked"),
            (b"caf\xe9", "caf\u{e9}"),
            (&[0xff, 0xfe, 65, 0, 233, 0], "A\u{e9}"),
            (&[0xfe, 0xff, 0, 65, 0, 233], "A\u{e9}"),
        ] {
            assert_eq!(decode(bytes), text);
        }
    }

    fn parse(text: &str) -> Block {
        Reader::new(&GameFiles::default()).parse(text)
    }

    fn count(block: &Block) -> usize {
        block.entries.len() + block.blocks().map(|(_, b)| count(b)).sum::<usize>()
    }

    #[test]
    fn a_condition_hands_its_values_to_the_block_around_it() {
        let mut root = parse(
            "a { x 1 y 2 if_match { x 3 z 4 b { v 1 if_match { v 2 } } } x 9 if_mvm { x 5 } }",
        );
        apply_conditions(&mut root, &["if_match"]);
        let a = root.block("a").unwrap();
        assert_eq!(
            (a.get("x"), a.get("y"), a.get("z")),
            (Some("3"), Some("2"), Some("4"))
        );
        assert_eq!(a.block("b").unwrap().get("v"), Some("2"));
        assert!(a.block("if_match").is_none() && a.block("if_mvm").is_some());
        let names: Vec<&str> = a.entries.iter().map(|(k, _)| &**k).collect();
        assert_eq!(names, ["x", "y", "x", "if_mvm", "z", "b"]);
    }

    #[test]
    fn conditions_inside_each_other_do_not_multiply() {
        let deep = format!("{}v 1 {}", "a { if_match { ".repeat(23), "} } ".repeat(23));
        let mut root = parse(&deep);
        apply_conditions(&mut root, &["if_match"]);
        assert_eq!(count(&root), 24);
    }

    #[test]
    fn a_wide_block_is_looked_up_like_a_narrow_one() {
        let many: String = (0..100_000).map(|n| format!("k{n} {n} ")).collect();
        let mut root = parse(&format!(
            "a {{ {many} k5 again if_match {{ {many} k7 last }} }}"
        ));
        apply_conditions(&mut root, &["if_match"]);
        let mut a = root.take_block("a").unwrap();
        assert_eq!((a.get("k5"), a.get("k7")), (Some("5"), Some("last")));
        assert_eq!(a.get("k99999"), Some("99999"));
        a.put("new".into(), Node::Text("1".into()));
        a.merge(parse(&format!("{many} other 2 new 3")));
        assert_eq!((a.get("new"), a.get("other")), (Some("1"), Some("2")));
        assert_eq!(a.entries.len(), 100_003);
    }

    #[test]
    fn a_hud_has_a_limited_number_of_entries() {
        let files = files(&[("a.res", "a { b { c 1 } }".repeat(200_000).as_bytes())]);
        let reader = Reader::new(&files);
        let first = reader.parse(&"a 1 ".repeat(MAX_ENTRIES - 2));
        assert_eq!(first.entries.len(), MAX_ENTRIES - 2);
        assert_eq!(count(&reader.load("a.res").unwrap()), 1);
        assert_eq!(count(&reader.load("a.res").unwrap()), 0);
        let long = "x".repeat(MAX_WORD_BYTES + 1);
        assert_eq!(parse(&format!("a {long} {long} 1 b 2")).entries.len(), 1);
    }

    #[test]
    fn survives_nonsense() {
        for text in [
            "{", "}", "\"a", "a {{{", "a [$", "\\\"", "a \"b\\", "é \"ü", "#base", "/*", "a { b",
        ] {
            parse(text);
        }
        let deep = "a {".repeat(50_000);
        let wide = "#base x.res\n".repeat(5_000);
        let brackets = "[]".repeat(1_000_000);
        let files = files(&[
            ("x.res", deep.as_bytes()),
            ("y.res", wide.as_bytes()),
            ("z.res", brackets.as_bytes()),
        ]);
        Reader::new(&files).load("x.res");
        Reader::new(&files).load("y.res");
        Reader::new(&files).load("z.res");
    }
}
