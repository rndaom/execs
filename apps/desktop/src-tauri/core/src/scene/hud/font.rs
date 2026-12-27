//! Reads the TrueType and OpenType files a HUD brings, and trims them to the
//! characters a HUD shows. Only the tables that draw glyphs are written back,
//! so the interface's font checker has little to object to.

use std::collections::{BTreeMap, BTreeSet};

const KEPT: [&[u8; 4]; 7] = [
    b"OS/2", b"head", b"hhea", b"hmtx", b"maxp", b"CFF ", b"glyf",
];
/// Entries read from all character maps together. A font has at most 65,535
/// letters, listed in a few maps.
const MAX_CHARACTERS: usize = 0x8_0000;
/// Text of all names together.
const MAX_NAME_BYTES: usize = 0x4_0000;

/// A font file, checked enough to measure it.
#[derive(Debug, Clone)]
pub struct FontFile {
    data: Vec<u8>,
    tables: BTreeMap<[u8; 4], (usize, usize)>,
    /// Lowercase family and full names.
    pub names: BTreeSet<String>,
    pub weight: u16,
    /// Line height above and below the baseline, in ems.
    pub ascent: f64,
    pub descent: f64,
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(
        b.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}

fn i16_at(b: &[u8], at: usize) -> Option<i16> {
    u16_at(b, at).map(|v| v as i16)
}

fn u32_at(b: &[u8], at: usize) -> Option<usize> {
    let bytes = b.get(at..at.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_be_bytes(bytes) as usize)
}

/// Valve's `.vfont`: a TrueType file mixed with a rolling byte, whose start is
/// worked out from a few bytes kept at the end.
fn unwrap_vfont(raw: &[u8]) -> Option<Vec<u8>> {
    let end = raw.len().checked_sub(6)?;
    let salt = usize::from(*raw.get(end.checked_sub(1)?)?);
    if salt == 0 {
        return None;
    }
    let body = end.checked_sub(salt)?;
    let mut key = raw[body..end - 1]
        .iter()
        .fold(167u8, |key, b| key ^ b.wrapping_add(167));
    Some(
        raw[..body]
            .iter()
            .map(|&b| {
                let plain = b ^ key;
                key = b.wrapping_add(167);
                plain
            })
            .collect(),
    )
}

impl FontFile {
    pub fn read(raw: Vec<u8>) -> Option<Self> {
        let data = if raw.ends_with(b"VFONT1") {
            unwrap_vfont(&raw)?
        } else {
            raw
        };
        let start = if data.starts_with(b"ttcf") {
            u32_at(&data, 12)?
        } else {
            0
        };
        let mut tables = BTreeMap::new();
        for i in 0..usize::from(u16_at(&data, start.checked_add(4)?)?) {
            let at = start.checked_add(12 + i * 16)?;
            let tag: [u8; 4] = data.get(at..at + 4)?.try_into().ok()?;
            let (from, len) = (u32_at(&data, at + 8)?, u32_at(&data, at + 12)?);
            // Some shipped fonts say their last table is longer than the file.
            let len = len.min(data.len().saturating_sub(from));
            if len > 0 {
                tables.entry(tag).or_insert((from, len));
            }
        }
        let mut font = Self {
            data,
            tables,
            names: BTreeSet::new(),
            weight: 400,
            ascent: 0.0,
            descent: 0.0,
        };
        let em = f64::from(u16_at(font.table(b"head")?, 18)?);
        if !(16.0..=16384.0).contains(&em) {
            return None;
        }
        font.read_names();
        let hhea = font.table(b"hhea")?;
        let mut line = (f64::from(i16_at(hhea, 4)?), -f64::from(i16_at(hhea, 6)?));
        if let Some(os2) = font.table(b"OS/2") {
            let win = (u16_at(os2, 74), u16_at(os2, 76));
            if let (Some(up), Some(down)) = win {
                if u32::from(up) + u32::from(down) > 0 {
                    line = (f64::from(up), f64::from(down));
                }
            }
            font.weight = u16_at(os2, 4).unwrap_or(400);
        }
        // A line shorter than the em counts as one em, with the rest split evenly.
        let gap = (em - line.0 - line.1).max(0.0) / 2.0;
        font.ascent = (line.0 + gap) / em;
        font.descent = (line.1 + gap) / em;
        Some(font)
    }

    fn table(&self, tag: &[u8; 4]) -> Option<&[u8]> {
        let (from, len) = *self.tables.get(tag)?;
        self.data.get(from..from.checked_add(len)?)
    }

    fn read_names(&mut self) {
        let mut names = BTreeSet::new();
        let mut left = MAX_NAME_BYTES;
        if let Some(table) = self.table(b"name") {
            let texts = usize::from(u16_at(table, 4).unwrap_or(0));
            for i in 0..usize::from(u16_at(table, 2).unwrap_or(0)) {
                let field = |k: usize| u16_at(table, 6 + i * 12 + k).map(usize::from);
                let (Some(platform), Some(id), Some(len), Some(from)) =
                    (field(0), field(6), field(8), field(10))
                else {
                    break;
                };
                if ![1, 4, 16].contains(&id) {
                    continue;
                }
                let Some(bytes) = table.get(texts + from..texts + from + len) else {
                    continue;
                };
                // Records may all point at the same text.
                let Some(rest) = left.checked_sub(len) else {
                    break;
                };
                left = rest;
                let name = if platform == 1 {
                    bytes.iter().map(|&b| char::from(b)).collect()
                } else {
                    let units: Vec<u16> = bytes
                        .as_chunks()
                        .0
                        .iter()
                        .map(|c| u16::from_be_bytes(*c))
                        .collect();
                    String::from_utf16_lossy(&units)
                };
                names.insert(name.trim().to_lowercase());
            }
        }
        self.names = names;
    }

    fn glyph_count(&self) -> Option<usize> {
        u16_at(self.table(b"maxp")?, 4).map(usize::from)
    }

    /// Characters and their glyphs.
    fn characters(&self) -> BTreeMap<u32, u16> {
        let mut out = BTreeMap::new();
        let Some(cmap) = self.table(b"cmap") else {
            return out;
        };
        let mut found: Vec<(u8, bool, usize)> = Vec::new();
        for i in 0..usize::from(u16_at(cmap, 2).unwrap_or(0)) {
            let at = 4 + i * 8;
            let (Some(platform), Some(encoding), Some(from)) =
                (u16_at(cmap, at), u16_at(cmap, at + 2), u32_at(cmap, at + 4))
            else {
                break;
            };
            let rank = match (platform, encoding) {
                (3, 10) => 0,
                (0, 0..=4 | 6) => 1,
                (3, 1) => 2,
                (3, 0) => 3,
                (1, 0) => 4,
                _ => continue,
            };
            found.push((rank, platform == 3 && encoding == 0, from));
        }
        found.sort_unstable();
        let mut left = MAX_CHARACTERS;
        for (_, symbol, from) in found {
            let table = cmap.get(from..).unwrap_or_default();
            let mut chars = BTreeMap::new();
            read_map(table, &mut chars, &mut left);
            for (code, glyph) in chars {
                out.entry(code).or_insert(glyph);
                // Symbol fonts keep their characters 0xF000 higher.
                if symbol && (0xf020..=0xf0ff).contains(&code) {
                    out.entry(code - 0xf000).or_insert(glyph);
                }
            }
        }
        let count = self.glyph_count().unwrap_or(0);
        out.retain(|_, g| *g != 0 && usize::from(*g) < count);
        out
    }

    /// A smaller copy with only the glyphs `wanted` keeps. The whole file when it
    /// is built in a way that cannot be trimmed.
    pub fn trimmed(&self, wanted: impl Fn(u32) -> bool) -> Vec<u8> {
        self.rebuild(wanted).unwrap_or_else(|| self.data.clone())
    }

    fn rebuild(&self, wanted: impl Fn(u32) -> bool) -> Option<Vec<u8>> {
        let mut chars = self.characters();
        chars.retain(|&code, _| wanted(code));
        // Tables that share bytes would come out many times as large.
        let lens = KEPT.iter().filter_map(|tag| self.table(tag));
        if lens.map(<[u8]>::len).sum::<usize>() > self.data.len() {
            return None;
        }
        let mut tables: Vec<([u8; 4], Vec<u8>)> = Vec::new();
        for tag in KEPT {
            if let Some(table) = self.table(tag) {
                tables.push((*tag, table.to_vec()));
            }
        }
        if let Some((glyphs, places)) = self.glyphs(chars.values().copied().collect()) {
            for (tag, table) in &mut tables {
                if tag == b"glyf" {
                    table.clone_from(&glyphs);
                } else if tag == b"head" {
                    // Glyph places are written as whole numbers of bytes.
                    table.get_mut(50..52)?.copy_from_slice(&[0, 1]);
                }
            }
            tables.push((*b"loca", places));
        } else {
            self.table(b"CFF ")?;
        }
        tables.push((*b"cmap", write_map(&chars)));
        tables.push((*b"name", write_names()));
        let mut post = vec![0; 32];
        post[1] = 3;
        tables.push((*b"post", post));
        tables.sort_by_key(|t| t.0);
        let kind = if self.table(b"CFF ").is_some() {
            *b"OTTO"
        } else {
            [0, 1, 0, 0]
        };
        Some(write_file(kind, &tables))
    }

    /// The glyph table with only `used` glyphs and the parts they are built from, without hinting.
    fn glyphs(&self, mut queue: Vec<u16>) -> Option<(Vec<u8>, Vec<u8>)> {
        let (glyf, loca) = (self.table(b"glyf")?, self.table(b"loca")?);
        let long = u16_at(self.table(b"head")?, 50)? != 0;
        let place = |i: usize| {
            if long {
                u32_at(loca, i * 4)
            } else {
                u16_at(loca, i * 2).map(|v| usize::from(v) * 2)
            }
        };
        let count = self.glyph_count()?;
        // Glyphs lie one after the other, so together they fit in their table.
        let mut left = glyf.len();
        let mut kept: Vec<Option<Vec<u8>>> = vec![None; count];
        queue.push(0);
        while let Some(id) = queue.pop() {
            let id = usize::from(id);
            if id >= count || kept[id].is_some() {
                continue;
            }
            let glyph = place(id)
                .zip(place(id + 1))
                .and_then(|(from, to)| glyf.get(from..to));
            left = left.checked_sub(glyph.map_or(0, <[u8]>::len))?;
            kept[id] = Some(match glyph {
                Some(glyph) if glyph.len() > 10 => {
                    plain_glyph(glyph, &mut queue).unwrap_or_default()
                }
                _ => Vec::new(),
            });
        }
        let mut out = Vec::new();
        let mut places = Vec::with_capacity((count + 1) * 4);
        for glyph in kept {
            places.extend(u32::try_from(out.len()).ok()?.to_be_bytes());
            out.extend(glyph.unwrap_or_default());
            while out.len() % 4 != 0 {
                out.push(0);
            }
        }
        places.extend(u32::try_from(out.len()).ok()?.to_be_bytes());
        if out.is_empty() {
            out.push(0);
        }
        Some((out, places))
    }
}

/// A copy of one glyph without its hinting; parts of a composite join the queue.
fn plain_glyph(glyph: &[u8], queue: &mut Vec<u16>) -> Option<Vec<u8>> {
    let contours = i16_at(glyph, 0)?;
    if contours >= 0 {
        let at = 10 + usize::try_from(contours).ok()? * 2;
        let hints = usize::from(u16_at(glyph, at)?);
        let mut out = glyph.get(..at)?.to_vec();
        out.extend([0, 0]);
        out.extend(glyph.get(at + 2 + hints..)?);
        return Some(out);
    }
    let mut out = glyph.to_vec();
    let mut at = 10;
    loop {
        let flags = u16_at(glyph, at)?;
        queue.push(u16_at(glyph, at + 2)?);
        out[at] &= !1; // the "has hinting" bit
        at += 4 + if flags & 1 != 0 { 4 } else { 2 };
        at += match flags {
            f if f & 0x08 != 0 => 2,
            f if f & 0x40 != 0 => 4,
            f if f & 0x80 != 0 => 8,
            _ => 0,
        };
        if flags & 0x20 == 0 {
            break;
        }
    }
    out.get(..at).map(<[u8]>::to_vec)
}

/// Takes what it reads off `left`, and stops there.
fn read_map(t: &[u8], out: &mut BTreeMap<u32, u16>, left: &mut usize) -> Option<()> {
    let mut take = |count: usize| {
        *left = left.checked_sub(count)?;
        Some(())
    };
    match u16_at(t, 0)? {
        0 => {
            take(256)?;
            for (code, &glyph) in t.get(6..262)?.iter().enumerate() {
                out.insert(code as u32, u16::from(glyph));
            }
        }
        4 => {
            let double = usize::from(u16_at(t, 6)?) & !1;
            for i in (0..double).step_by(2) {
                take(1)?;
                let end = u16_at(t, 14 + i)?;
                let start = u16_at(t, 16 + double + i)?;
                let shift = u16_at(t, 16 + 2 * double + i)?;
                let base = 16 + 3 * double + i;
                let offset = usize::from(u16_at(t, base)?);
                for code in start..=end {
                    if code == 0xffff {
                        break;
                    }
                    take(1)?;
                    let glyph = if offset == 0 {
                        code.wrapping_add(shift)
                    } else {
                        match u16_at(t, base + offset + usize::from(code - start) * 2) {
                            Some(0) | None => continue,
                            Some(glyph) => glyph.wrapping_add(shift),
                        }
                    };
                    out.insert(u32::from(code), glyph);
                }
            }
        }
        6 => {
            let first = u32::from(u16_at(t, 6)?);
            for i in 0..usize::from(u16_at(t, 8)?) {
                take(1)?;
                out.insert(first + i as u32, u16_at(t, 10 + i * 2)?);
            }
        }
        12 => {
            for i in 0..u32_at(t, 12)? {
                take(1)?;
                let at = 16 + i * 12;
                let (from, to) = (u32_at(t, at)? as u32, u32_at(t, at + 4)? as u32);
                let glyph = u32_at(t, at + 8)? as u32;
                for code in from..=to {
                    take(1)?;
                    let glyph = glyph.saturating_add(code - from);
                    out.insert(code, u16::try_from(glyph).unwrap_or(0));
                }
            }
        }
        _ => {}
    }
    Some(())
}

/// One Windows map for the characters below 0x10000.
fn write_map(chars: &BTreeMap<u32, u16>) -> Vec<u8> {
    let mut runs: Vec<(u16, u16, u16)> = Vec::new();
    for (&code, &glyph) in chars {
        let Ok(code) = u16::try_from(code) else {
            continue;
        };
        let shift = glyph.wrapping_sub(code);
        match runs.last_mut() {
            Some(run) if run.1.checked_add(1) == Some(code) && run.2 == shift => run.1 = code,
            _ => runs.push((code, code, shift)),
        }
    }
    runs.retain(|run| run.1 != 0xffff);
    runs.truncate(4000);
    runs.push((0xffff, 0xffff, 1));
    let n = runs.len() as u16;
    let power = n.ilog2();
    let search = 2u16 << power;
    let mut out = Vec::new();
    let mut put = |values: &[u16]| out.extend(values.iter().flat_map(|v| v.to_be_bytes()));
    put(&[0, 1, 3, 1, 0, 12]);
    put(&[
        4,
        16 + n * 8,
        0,
        n * 2,
        search,
        power as u16,
        n * 2 - search,
    ]);
    put(&runs.iter().map(|r| r.1).collect::<Vec<_>>());
    put(&[0]);
    put(&runs.iter().map(|r| r.0).collect::<Vec<_>>());
    put(&runs.iter().map(|r| r.2).collect::<Vec<_>>());
    put(&vec![0; runs.len()]);
    out
}

fn write_names() -> Vec<u8> {
    let texts: [(u16, &str); 4] = [(1, "HUD"), (2, "Regular"), (4, "HUD"), (6, "HUD")];
    let mut out: Vec<u8> = [0u16, 4, 6 + 4 * 12]
        .iter()
        .flat_map(|v| v.to_be_bytes())
        .collect();
    let mut at = 0;
    for (id, text) in texts {
        let len = text.len() as u16 * 2;
        out.extend(
            [3u16, 1, 0x409, id, len, at]
                .iter()
                .flat_map(|v| v.to_be_bytes()),
        );
        at += len;
    }
    for (_, text) in texts {
        out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
    }
    out
}

fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0, |sum, chunk| {
        let mut word = [0; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

fn write_file(kind: [u8; 4], tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
    let count = tables.len() as u16;
    let power = count.ilog2();
    let search = 16u16 << power;
    let mut out = kind.to_vec();
    for v in [count, search, power as u16, count * 16 - search] {
        out.extend(v.to_be_bytes());
    }
    let mut at = 12 + tables.len() * 16;
    for (tag, table) in tables {
        out.extend(tag);
        out.extend(checksum(table).to_be_bytes());
        out.extend((at as u32).to_be_bytes());
        out.extend((table.len() as u32).to_be_bytes());
        at += table.len().next_multiple_of(4);
    }
    for (_, table) in tables {
        out.extend(table);
        while out.len() % 4 != 0 {
            out.push(0);
        }
    }
    out
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// Three glyphs: an empty box, `A`, and `B` built from `A`.
    pub fn font() -> Vec<u8> {
        let mut head = vec![0; 54];
        head[18..20].copy_from_slice(&1000u16.to_be_bytes());
        let mut hhea = vec![0; 36];
        hhea[4..6].copy_from_slice(&800i16.to_be_bytes());
        hhea[6..8].copy_from_slice(&(-200i16).to_be_bytes());
        hhea[34..36].copy_from_slice(&3u16.to_be_bytes());
        let mut maxp = vec![0; 32];
        maxp[1] = 1;
        maxp[5] = 3;
        let mut simple = vec![0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 9, 9, 9, 1, 0, 0];
        simple.resize(20, 0);
        let mut both = vec![0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0];
        both.extend([0, 1, 7, 0]);
        let glyf = [simple, both].concat();
        let loca: Vec<u8> = [0u16, 0, 10, 20]
            .iter()
            .flat_map(|v| v.to_be_bytes())
            .collect();
        let chars = BTreeMap::from([(65, 1), (66, 2)]);
        let mut name = write_names();
        name[6 + 48 + 1] = b'h';
        write_file(
            [0, 1, 0, 0],
            &[
                (*b"cmap", write_map(&chars)),
                (*b"glyf", glyf),
                (*b"head", head),
                (*b"hhea", hhea),
                (*b"hmtx", vec![0; 12]),
                (*b"loca", loca),
                (*b"maxp", maxp),
                (*b"name", name),
            ],
        )
    }

    #[test]
    fn trims_to_the_characters_asked_for() {
        let font = FontFile::read(font()).unwrap();
        assert!(font.names.contains("hud"));
        assert_eq!((font.ascent, font.descent), (0.8, 0.2));
        assert_eq!(font.characters().len(), 2);
        let none = FontFile::read(font.trimmed(|_| false)).unwrap();
        assert!(none.characters().is_empty());
        let b = FontFile::read(font.trimmed(|c| c == 66)).unwrap();
        assert_eq!(b.characters(), BTreeMap::from([(66, 2)]));
        // `B` keeps `A`'s shape, and both lose their hinting.
        let loca = b.table(b"loca").unwrap();
        assert_eq!(u32_at(loca, 8).unwrap(), 20);
        assert_eq!(b.table(b"glyf").unwrap()[12..14], [0, 0]);
        assert_eq!(b.table(b"glyf").unwrap()[30], 0);
    }

    #[test]
    fn unwraps_valves_fonts() {
        let plain = font();
        let salt = [5u8, 6, 7];
        let mut key = salt.iter().fold(167u8, |k, b| k ^ b.wrapping_add(167));
        let mut packed = Vec::new();
        for b in &plain {
            packed.push(b ^ key);
            key = packed[packed.len() - 1].wrapping_add(167);
        }
        packed.extend(salt);
        packed.push(4);
        packed.extend(b"VFONT1");
        assert_eq!(FontFile::read(packed).unwrap().data, plain);
        assert!(FontFile::read(b"VFONT1".to_vec()).is_none());
    }

    /// `font()` with these tables put in place of its own.
    fn with_tables(new: &[([u8; 4], Vec<u8>)]) -> FontFile {
        let plain = FontFile::read(font()).unwrap();
        let mut tables: BTreeMap<[u8; 4], Vec<u8>> = plain
            .tables
            .keys()
            .map(|tag| (*tag, plain.table(tag).unwrap().to_vec()))
            .collect();
        tables.extend(new.iter().cloned());
        let tables: Vec<_> = tables.into_iter().collect();
        FontFile::read(write_file([0, 1, 0, 0], &tables)).unwrap()
    }

    #[test]
    fn glyphs_that_share_bytes_do_not_multiply() {
        // Every glyph starts at the beginning and reaches to the end.
        let count = 2000u16;
        let mut maxp = vec![0; 32];
        maxp[4..6].copy_from_slice(&count.to_be_bytes());
        let ends = |i: u16| if i % 2 == 0 { 0u16 } else { 0x7fff };
        let loca = (0..=count).flat_map(|i| ends(i).to_be_bytes()).collect();
        let chars = (0..count).map(|i| (u32::from(i) + 32, i)).collect();
        let shared = with_tables(&[
            (*b"cmap", write_map(&chars)),
            (*b"glyf", vec![0; 0xfffe]),
            (*b"loca", loca),
            (*b"maxp", maxp),
        ]);
        assert!(shared.glyphs((0..count).collect()).is_none());
        assert_eq!(shared.trimmed(|_| true), shared.data);
        // One of them alone is fine.
        assert!(shared.trimmed(|c| c == 32).len() < shared.data.len() + 0x8000);
    }

    #[test]
    fn tables_that_share_bytes_do_not_multiply() {
        let mut font = FontFile::read(font()).unwrap();
        let whole = (0, font.data.len());
        for tag in [b"hmtx", b"maxp", b"CFF "] {
            font.tables.insert(*tag, whole);
        }
        assert_eq!(font.trimmed(|_| true), font.data);
    }

    #[test]
    fn records_that_share_a_table_do_not_multiply() {
        let count = 60_000u16;
        // Names that all are the same long text.
        let text = 0xfffeu16;
        let mut name: Vec<u8> = [0, 5000, 6 + 5000 * 12]
            .iter()
            .flat_map(|v: &u16| v.to_be_bytes())
            .collect();
        for _ in 0..5000 {
            let record = [3, 1, 0x409, 1, text, 0];
            name.extend(record.iter().flat_map(|v: &u16| v.to_be_bytes()));
        }
        name.extend(vec![0x61; usize::from(text)]);
        // Character maps that all are the same map of a million characters.
        let mut cmap = [0, count].map(u16::to_be_bytes).concat();
        let at = 4 + u32::from(count) * 8;
        for _ in 0..count {
            cmap.extend([0, 3, 0, 10]);
            cmap.extend(at.to_be_bytes());
        }
        cmap.extend([0, 12, 0, 0]);
        for v in [28u32, 0, 1, 0, 1_000_000, 1] {
            cmap.extend(v.to_be_bytes());
        }
        let font = with_tables(&[(*b"cmap", cmap), (*b"name", name)]);
        assert_eq!(font.names.len(), 1);
        assert_eq!(font.characters().len(), 2);
    }

    #[test]
    fn survives_damaged_fonts() {
        let good = font();
        for cut in 0..good.len() {
            if let Some(font) = FontFile::read(good[..cut].to_vec()) {
                font.trimmed(|_| true);
            }
            for value in [0, 1, 0x7f, 0xff] {
                let mut bad = good.clone();
                bad[cut] = value;
                if let Some(font) = FontFile::read(bad) {
                    font.trimmed(|c| c < 256);
                }
            }
        }
    }
}
