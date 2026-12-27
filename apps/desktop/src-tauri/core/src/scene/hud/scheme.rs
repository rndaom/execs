//! `clientscheme.res`: colours, borders and fonts by name.

use std::cell::RefCell;
use std::collections::BTreeMap;

use serde::Serialize;

use super::font::FontFile;
use super::tree::{number, Block, Node, Reader};
use crate::scene::files::normalize;

pub type Color = [u8; 4];
pub const WHITE: Color = [255; 4];
/// Font sizes are picked as on a screen this tall.
pub const SCREEN: f64 = 1080.0;
const MAX_FONT_FILES: usize = 128;
/// In all font files together. HUDs have a few megabytes, and one font
/// with every Chinese and Japanese character has up to about 30.
const MAX_FONT_BYTES: usize = 256 * 1024 * 1024;
/// Named fonts drawn. HUDs use about 30.
const MAX_FACES: usize = 512;
/// The game loads these even when a HUD does not list them.
const GAME_FONTS: [&str; 8] = [
    "resource/tf2.ttf",
    "resource/tf2build.ttf",
    "resource/tf2secondary.ttf",
    "resource/tf2professor.ttf",
    "resource/tfd.ttf",
    "resource/tflogo.ttf",
    "resource/ocra.ttf",
    "resource/tf.ttf",
];

/// How one named font is drawn. Sizes are pixels on a 1080-line screen.
#[derive(Debug, Clone, Serialize)]
pub struct Face {
    /// Index of the font file; without one the computer's own `name` is used.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub px: i32,
    pub a: f64,
    pub d: f64,
    pub blur: i32,
    pub scan: i32,
    pub shadow: bool,
    pub outline: bool,
    pub bold: bool,
    pub italic: bool,
    /// Characters outside come from the computer's fallback font.
    pub range: [u32; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitmap: Option<Bitmap>,
}

/// A font kept as a picture. Glyphs are `[x, y, w, h, before, width, after]`.
#[derive(Debug, Clone, Serialize)]
pub struct Bitmap {
    #[serde(skip)]
    pub picture: String,
    pub tex: Option<usize>,
    pub scale: [f64; 2],
    pub glyphs: BTreeMap<char, [i16; 7]>,
}

pub const FILE: &str = "resource/clientscheme.res";

/// The drawing table of a font kept as a picture: its line height and glyphs.
type Glyphs = (i16, BTreeMap<char, [i16; 7]>);

/// One mention of a font file; a HUD may list the same one more than once.
struct Custom {
    /// Index in `files`.
    file: usize,
    alias: Option<String>,
    range: [u32; 2],
}

pub struct Scheme {
    pub tree: Block,
    files: Vec<FontFile>,
    custom: Vec<Custom>,
    bitmaps: BTreeMap<String, String>,
    /// The tables of those read so far, by path.
    tables: RefCell<BTreeMap<String, Option<Glyphs>>>,
    faces: RefCell<BTreeMap<String, Option<Face>>>,
}

/// `0x0000 0x017F`
fn range(text: Option<&str>) -> Option<[u32; 2]> {
    let mut parts = text?.split_whitespace().map(|p| {
        let hex = p.trim_start_matches("0x").trim_start_matches("0X");
        u32::from_str_radix(hex, 16).ok()
    });
    let (a, b) = (parts.next()??, parts.next()??);
    Some([a.min(b), a.max(b)])
}

/// The drawing table of a `.vbf` file.
fn glyphs(bytes: &[u8]) -> Option<Glyphs> {
    let short = |at: usize| {
        let pair = bytes.get(at..at + 2)?.try_into().ok()?;
        Some(i16::from_le_bytes(pair))
    };
    if bytes.get(..8)? != b"VFNT\x03\0\0\0" {
        return None;
    }
    let mut out = BTreeMap::new();
    for code in 0..=255u8 {
        let index = usize::from(*bytes.get(22 + usize::from(code))?);
        let mut glyph = [0; 7];
        for (k, value) in glyph.iter_mut().enumerate() {
            *value = short(278 + index * 14 + k * 2)?;
        }
        if glyph[2] > 0 && glyph[3] > 0 && (index > 0 || code == 0) {
            out.insert(char::from(code), glyph);
        }
    }
    Some((short(14)?, out))
}

impl Scheme {
    pub fn read(reader: &Reader) -> Self {
        // Sizes here follow Windows. The fonts and sizes a HUD lists for Linux make up for
        // the game measuring them differently there, so they would come out too small.
        let tree = reader.load_on(FILE, "windows").unwrap_or_default();
        let mut custom: Vec<Custom> = Vec::new();
        let mut files: Vec<FontFile> = Vec::new();
        let mut known: BTreeMap<String, Option<usize>> = BTreeMap::new();
        let mut room = MAX_FONT_BYTES;
        let mut add = |path: &str, alias: Option<&str>, limit: Option<[u32; 2]>| {
            if custom.len() >= MAX_FONT_FILES {
                return;
            }
            let Some(path) = normalize(path) else {
                return;
            };
            let read = |path: &String| {
                let bytes = reader.files.read(path)?;
                room = room.checked_sub(bytes.len())?;
                files.push(FontFile::read(bytes)?);
                Some(files.len() - 1)
            };
            let Some(file) = *known.entry(path).or_insert_with_key(read) else {
                return;
            };
            custom.push(Custom {
                file,
                alias: alias.map(|a| a.trim().to_lowercase()),
                // The game keeps a font to plain Latin letters unless told otherwise.
                range: limit.unwrap_or([0, 0xff]),
            });
        };
        if let Some(list) = tree.block("customfontfiles") {
            for (_, node) in list.entries().iter().take(MAX_FONT_FILES * 8) {
                match node {
                    Node::Text(text) => add(text, None, None),
                    Node::Block(b) => {
                        let limit = b.block("english").and_then(|e| range(e.get("range")));
                        add(b.get("font").unwrap_or_default(), b.get("name"), limit);
                    }
                }
            }
        }
        for path in GAME_FONTS {
            add(path, None, None);
        }
        let bitmaps = tree
            .block("bitmapfontfiles")
            .map(|b| {
                let entries = b.entries().iter().filter_map(|(name, node)| match node {
                    Node::Text(path) => Some((name.to_string(), path.clone())),
                    Node::Block(_) => None,
                });
                entries.collect()
            })
            .unwrap_or_default();
        Self {
            tree,
            files,
            custom,
            bitmaps,
            tables: RefCell::default(),
            faces: RefCell::default(),
        }
    }

    pub fn file(&self, index: usize) -> &FontFile {
        &self.files[index]
    }

    /// `255 128 0 255`, or a name from the scheme.
    pub fn color(&self, name: Option<&str>) -> Option<Color> {
        let mut name = name?.trim().to_lowercase();
        for _ in 0..8 {
            if let Some(color) = plain_color(&name) {
                return Some(color);
            }
            name = ["colors", "basesettings"]
                .iter()
                .find_map(|list| self.tree.block(list)?.get(&name))?
                .trim()
                .to_lowercase();
        }
        None
    }

    pub fn has_base(&self, name: &str) -> bool {
        self.tree
            .block("basesettings")
            .is_some_and(|b| b.get(name).is_some())
    }

    pub fn border(&self, name: &str) -> Option<&Block> {
        let borders = self.tree.block("borders")?;
        let mut name = name.trim().to_lowercase();
        for _ in 0..8 {
            match borders.node(&name)? {
                Node::Block(border) => return Some(border),
                Node::Text(other) => name = other.trim().to_lowercase(),
            }
        }
        None
    }

    /// The name the font is known by afterwards; unknown names get the default font.
    pub fn font(&self, reader: &Reader, name: Option<&str>) -> Option<String> {
        let fonts = self.tree.block("fonts")?;
        let asked = name.unwrap_or("default").trim().to_lowercase();
        let key = if fonts.block(&asked).is_some() {
            asked
        } else {
            "default".into()
        };
        let mut faces = self.faces.borrow_mut();
        if faces.len() >= MAX_FACES && !faces.contains_key(&key) {
            return None;
        }
        let face = faces
            .entry(key.clone())
            .or_insert_with(|| self.face(reader, fonts.block(&key)?));
        face.is_some().then_some(key)
    }

    pub fn face_of(&self, key: &str) -> Option<Face> {
        self.faces.borrow().get(key)?.clone()
    }

    fn face(&self, reader: &Reader, sizes: &Block) -> Option<Face> {
        let mut fitting = sizes.blocks().map(|(_, b)| b).filter(|b| {
            let mut lines = b.get("yres").unwrap_or_default().split_whitespace();
            let from = number(lines.next(), 0.0);
            let to = number(lines.next(), from);
            from == 0.0 || (from..=to.max(from)).contains(&SCREEN)
        });
        let first = fitting.next()?;
        // An entry made for other letters gives way to the first that has digits.
        let digits =
            |b: &&Block| range(b.get("range")).is_none_or(|r| r[0] <= 0x34 && 0x34 <= r[1]);
        let pick = if digits(&first) {
            first
        } else {
            fitting.find(digits).unwrap_or(first)
        };
        let name = pick.get("name").unwrap_or("Tahoma").trim();
        if pick.flag("bitmap") {
            return self.bitmap(reader, name, pick);
        }
        let scale = if number(pick.get("yres"), 0.0) == 0.0 {
            SCREEN / 480.0
        } else {
            1.0
        };
        let size = |key: &str| (pick.number(key, 0.0) * scale) as i32;
        let weight = pick.whole("weight", 0);
        let wanted = if weight >= 600 { 700 } else { 400 };
        let lower = name.to_lowercase();
        let file = self
            .custom
            .iter()
            .map(|c| (c, &self.files[c.file]))
            .filter(|(c, file)| file.names.contains(&lower) || c.alias.as_ref() == Some(&lower))
            .min_by_key(|(_, file)| (i32::from(file.weight) - wanted).abs());
        Some(Face {
            file: file.map(|f| f.0.file),
            name: file.is_none().then(|| name.to_string()),
            px: size("tall").clamp(1, 127),
            a: file.map_or(0.0, |f| f.1.ascent),
            d: file.map_or(0.0, |f| f.1.descent),
            blur: size("blur").clamp(0, 32),
            scan: size("scanlines").clamp(0, 64),
            shadow: pick.flag("dropshadow"),
            outline: pick.flag("outline"),
            bold: weight >= 600 && file.is_none_or(|f| f.1.weight < 550),
            italic: pick.flag("italic"),
            range: file.map_or([0, 0x10_ffff], |f| f.0.range),
            bitmap: None,
        })
    }

    fn bitmap(&self, reader: &Reader, name: &str, entry: &Block) -> Option<Face> {
        let path = self.bitmaps.get(&name.to_lowercase())?;
        let mut tables = self.tables.borrow_mut();
        let table = tables
            .entry(path.clone())
            .or_insert_with(|| glyphs(&reader.files.read(path)?));
        let (tall, glyphs) = table.clone()?;
        let scale = [entry.number("scalex", 1.0), entry.number("scaley", 1.0)];
        let picture = path.to_lowercase().replace('\\', "/");
        let picture = picture.trim_start_matches("materials/");
        Some(Face {
            file: None,
            name: None,
            px: ((f64::from(tall) * scale[1]) as i32).clamp(1, 512),
            a: 1.0,
            d: 0.0,
            blur: 0,
            scan: 0,
            shadow: false,
            outline: false,
            bold: false,
            italic: false,
            range: [0, 255],
            bitmap: Some(Bitmap {
                picture: picture.trim_end_matches(".vbf").to_string(),
                tex: None,
                scale,
                glyphs,
            }),
        })
    }
}

fn plain_color(text: &str) -> Option<Color> {
    let mut out = [0; 4];
    let mut parts = text.split_whitespace();
    for (i, slot) in out.iter_mut().enumerate() {
        match parts.next().and_then(|p| p.parse::<f64>().ok()) {
            Some(n) => *slot = n.clamp(0.0, 255.0) as u8,
            None if i == 3 => {}
            None => return None,
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::super::font;
    use super::*;
    use crate::scene::files::GameFiles;
    use std::collections::HashMap;

    fn read(scheme: &str, mut files: HashMap<String, Vec<u8>>) -> Scheme {
        files.insert(FILE.into(), scheme.into());
        let mut all = GameFiles::default();
        all.put_memory_first(files);
        Scheme::read(&Reader::new(&all))
    }

    #[test]
    fn a_font_listed_again_is_read_once() {
        let list: String = (0..100)
            .map(|n| {
                format!(
                    "{n} {{ font \"{}resource/a.ttf\" name N{n} }} ",
                    "./".repeat(n)
                )
            })
            .collect();
        let scheme = format!(
            "S {{ CustomFontFiles {{ {list} }} Fonts {{ A {{ 1 {{ name N7 }} }} B {{ 1 {{ name hud }} }} }} }}"
        );
        let scheme = read(
            &scheme,
            [("resource/a.ttf".into(), font::tests::font())].into(),
        );
        assert_eq!((scheme.files.len(), scheme.custom.len()), (1, 100));
        let files = GameFiles::default();
        for name in ["a", "b"] {
            let key = scheme.font(&Reader::new(&files), Some(name)).unwrap();
            assert_eq!(scheme.face_of(&key).unwrap().file, Some(0));
        }
    }

    #[test]
    fn fonts_past_the_limit_are_left_out() {
        let mut large = font::tests::font();
        large.resize(MAX_FONT_BYTES / 2, 0);
        let files = [
            ("resource/a.ttf", large.clone()),
            ("resource/b.ttf", large),
            ("resource/c.ttf", font::tests::font()),
        ];
        let files = files.map(|(path, bytes)| (path.to_string(), bytes)).into();
        let list = "1 resource/a.ttf 2 resource/b.ttf 3 resource/c.ttf";
        let scheme = read(&format!("S {{ CustomFontFiles {{ {list} }} }}"), files);
        assert_eq!(scheme.files.len(), 2);
    }

    #[test]
    fn resolves_colours_fonts_and_ranges() {
        let mut vbf = b"VFNT\x03\0\0\0\0\x01@\0 \0 \0\x80\0\0\0\x02\0".to_vec();
        vbf.resize(278, 0);
        vbf[22 + 65] = 1;
        vbf.extend([0; 14]);
        for v in [32i16, 0, 32, 32, 0, 32, 0] {
            vbf.extend(v.to_le_bytes());
        }
        let scheme = br#"Scheme {
            Colors { Red "255 0 0 255" Alias Red Loop Loop NoAlpha "1 2 3" }
            BaseSettings { Label.TextColor Alias }
            Borders { A B B { bordertype image } C C }
            BitmapFontFiles { Buttons "materials/vgui/fonts/b.vbf" }
            CustomFontFiles { 1 "resource/a.ttf" 2 { font "resource/none.ttf" [$POSIX] font "resource/b.ttf" [$WINDOWS] name Icons english { range "0x0000 0xFFFF" } } }
            Fonts {
                Default { 1 { name Verdana tall 14 yres "480 1079" } 2 { name Verdana tall 9 } }
                Big { 1 { name HUD tall 200 weight 900 dropshadow 1 } }
                Fixed { 1 { name icons tall 40 [$POSIX] tall 30 [!$POSIX] yres 1080 } }
                Keys { 1 { bitmap 1 name Buttons scaley 0.5 } }
            } }"#;
        let mut files = GameFiles::default();
        files.put_memory_first(
            [
                ("resource/clientscheme.res", scheme.to_vec()),
                ("resource/a.ttf", font::tests::font()),
                ("resource/b.ttf", font::tests::font()),
                ("materials/vgui/fonts/b.vbf", vbf),
            ]
            .map(|(k, v)| (k.to_string(), v))
            .into(),
        );
        let reader = Reader::new(&files);
        let scheme = Scheme::read(&reader);
        assert_eq!(
            scheme.color(Some("label.textcolor")),
            Some([255, 0, 0, 255])
        );
        assert_eq!(scheme.color(Some("noalpha")), Some([1, 2, 3, 0]));
        assert_eq!(scheme.color(Some("loop")), None);
        assert!(scheme.border("a").is_some() && scheme.border("c").is_none());
        let face = |name| {
            let key = scheme.font(&reader, Some(name)).unwrap();
            scheme.face_of(&key).unwrap()
        };
        let default = face("missing");
        assert_eq!((default.name.as_deref(), default.px), (Some("Verdana"), 20));
        let big = face("BIG");
        assert_eq!((big.px, big.bold, big.range), (127, true, [0, 255]));
        assert_eq!(big.file, Some(0));
        let fixed = face("fixed");
        assert_eq!((fixed.px, fixed.range[1]), (30, 0xffff));
        let keys = face("keys");
        assert_eq!(keys.px, 16);
        assert_eq!(keys.bitmap.unwrap().glyphs[&'A'][0], 32);
    }
}
