//! What Steam says about the installed Deadlock: whether it is updating it, and
//! the checksum it lists for the game's own `gameinfo.gi`.
//!
//! `appmanifest_1422450.acf` names the installed version of each depot, and
//! Steam keeps the file list of that version in its `depotcache` folder. Both
//! are only read. Whatever is missing or damaged counts as not known.

use std::path::{Path, PathBuf};

use crate::hash::{read_small_file_bounded, read_small_text_bounded};
use crate::launch::DEADLOCK_APP;
use crate::vdf::{parse_vdf, VdfMap, VdfValue};

const MAX_APPMANIFEST_BYTES: usize = 1024 * 1024;
const MAX_FILE_LIST_BYTES: usize = 64 * 1024 * 1024;
const MAX_STEAM_INF_BYTES: usize = 64 * 1024;
const MAX_DEPOTS: usize = 32;

const GAMEINFO: &str = "game/citadel/gameinfo.gi";
const STEAM_INF: &str = "game/citadel/steam.inf";

/// Bits of `StateFlags` while Steam works on the game's files. An update that
/// only waits, or a paused download, leaves them alone.
const WORKING_ON_FILES: u32 = (1 << 8) // running
    | (1 << 16) // reconfiguring
    | (1 << 17) // validating
    | (1 << 18) // adding files
    | (1 << 19) // preallocating
    | (1 << 20) // downloading
    | (1 << 21) // staging
    | (1 << 22) // committing
    | (1 << 23); // stopping

pub(super) type SteamSha1 = [u8; 20];

fn app_state(root: &Path) -> Option<VdfMap> {
    let steamapps = root.parent()?.parent()?;
    let path = steamapps.join(format!("appmanifest_{DEADLOCK_APP}.acf"));
    let text = read_small_text_bounded(&path, MAX_APPMANIFEST_BYTES).ok()?;
    Some(parse_vdf(&text).ok()?.get("AppState")?.as_obj()?.clone())
}

pub(super) fn steam_is_updating(root: &Path) -> bool {
    app_state(root)
        .and_then(|state| state.get("StateFlags")?.as_str()?.parse::<u32>().ok())
        .is_some_and(|flags| flags & WORKING_ON_FILES != 0)
}

/// The checksum Steam lists for the `gameinfo.gi` of the installed version.
///
/// Only known while the list is about the files that are there: its checksum of
/// `steam.inf`, which every update changes, has to match the installed one.
pub(super) fn listed_gameinfo(root: &Path, steam_roots: &[PathBuf]) -> Option<SteamSha1> {
    let state = app_state(root)?;
    let depots = state.get("InstalledDepots")?.as_obj()?;
    let (mut gameinfo, mut steam_inf) = (None, None);
    for (depot, installed) in depots.entries.iter().take(MAX_DEPOTS) {
        let Some(version) = installed
            .as_obj()
            .and_then(|depot| depot.get("manifest"))
            .and_then(VdfValue::as_str)
        else {
            continue;
        };
        if ![depot.as_str(), version].into_iter().all(is_number) {
            continue;
        }
        let name = format!("{depot}_{version}.manifest");
        let Some(list) = steam_roots.iter().find_map(|steam| {
            read_small_file_bounded(&steam.join("depotcache").join(&name), MAX_FILE_LIST_BYTES).ok()
        }) else {
            continue;
        };
        let Some([listed_gameinfo, listed_inf]) = listed_checksums(&list, [GAMEINFO, STEAM_INF])
        else {
            continue;
        };
        gameinfo = gameinfo.or(listed_gameinfo);
        steam_inf = steam_inf.or(listed_inf);
    }
    let installed_inf = read_small_file_bounded(&root.join(STEAM_INF), MAX_STEAM_INF_BYTES).ok()?;
    if steam_inf? != steam_sha1(&installed_inf) {
        return None;
    }
    gameinfo
}

/// Names the installed version, to tell whether it changed since.
pub(super) fn installed_version(root: &Path) -> Option<String> {
    let inf = read_small_file_bounded(&root.join(STEAM_INF), MAX_STEAM_INF_BYTES).ok()?;
    Some(crate::hash::sha256_hex(&inf))
}

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.len() <= 20 && text.bytes().all(|b| b.is_ascii_digit())
}

const FILE_LIST: u32 = 0x71F6_17D0;
const ABOUT: u32 = 0x1F48_12BE;
const SIGNATURE: u32 = 0x1B81_B817;
const END: u32 = 0x32C4_15AB;

/// The checksums of the `wanted` files in one of Steam's file lists; `None` when
/// the list can't be read or its names are encrypted.
pub fn listed_checksums<const N: usize>(
    list: &[u8],
    wanted: [&str; N],
) -> Option<[Option<[u8; 20]>; N]> {
    let mut found = [None; N];
    let mut rest = list;
    let (mut files, mut about) = (false, false);
    while let Some((magic, after)) = take_u32(rest) {
        if magic == END {
            break;
        }
        let (len, after) = take_u32(after)?;
        let len = usize::try_from(len).ok()?;
        let body = after.get(..len)?;
        rest = &after[len..];
        match magic {
            FILE_LIST => {
                files = true;
                let mut fields = Fields(body);
                while let Some(field) = fields.read()? {
                    if let (1, Value::Bytes(file)) = field {
                        read_file(file, &wanted, &mut found)?;
                    }
                }
            }
            ABOUT => {
                about = true;
                let mut fields = Fields(body);
                while let Some(field) = fields.read()? {
                    if matches!(field, (4, Value::Number(encrypted)) if encrypted != 0) {
                        return None;
                    }
                }
            }
            SIGNATURE => {}
            _ => return None,
        }
    }
    (files && about).then_some(found)
}

fn read_file<const N: usize>(
    file: &[u8],
    wanted: &[&str; N],
    found: &mut [Option<[u8; 20]>; N],
) -> Option<()> {
    let (mut name, mut sha1) = (None, None);
    let mut fields = Fields(file);
    while let Some(field) = fields.read()? {
        match field {
            (1, Value::Bytes(bytes)) => name = Some(bytes),
            (5, Value::Bytes(bytes)) => sha1 = <[u8; 20]>::try_from(bytes).ok(),
            _ => {}
        }
    }
    let name = name.unwrap_or_default();
    for (path, slot) in wanted.iter().zip(found) {
        let same = name.len() == path.len()
            && name.iter().zip(path.bytes()).all(|(&a, b)| {
                let a = if a == b'\\' { b'/' } else { a };
                a.eq_ignore_ascii_case(&b)
            });
        if same {
            *slot = sha1;
        }
    }
    Some(())
}

fn take_u32(bytes: &[u8]) -> Option<(u32, &[u8])> {
    let (head, rest) = bytes.split_first_chunk::<4>()?;
    Some((u32::from_le_bytes(*head), rest))
}

enum Value<'a> {
    Number(u64),
    Bytes(&'a [u8]),
    Fixed,
}

/// The fields of one protobuf message.
struct Fields<'a>(&'a [u8]);

impl<'a> Fields<'a> {
    /// `None` when the message is damaged, `Some(None)` at its end.
    fn read(&mut self) -> Option<Option<(u64, Value<'a>)>> {
        if self.0.is_empty() {
            return Some(None);
        }
        let tag = self.number()?;
        let value = match tag & 7 {
            0 => Value::Number(self.number()?),
            1 => {
                self.take(8)?;
                Value::Fixed
            }
            2 => {
                let len = usize::try_from(self.number()?).ok()?;
                Value::Bytes(self.take(len)?)
            }
            5 => {
                self.take(4)?;
                Value::Fixed
            }
            _ => return None,
        };
        Some(Some((tag >> 3, value)))
    }

    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let taken = self.0.get(..len)?;
        self.0 = &self.0[len..];
        Some(taken)
    }

    fn number(&mut self) -> Option<u64> {
        let mut value = 0u64;
        for at in 0..10 {
            let (&byte, rest) = self.0.split_first()?;
            self.0 = rest;
            value |= u64::from(byte & 0x7F) << (7 * at);
            if byte & 0x80 == 0 {
                return Some(value);
            }
        }
        None
    }
}

/// SHA-1, only to compare a file with the checksum in Steam's list. It is no
/// protection against a file made to match.
pub(super) fn steam_sha1(bytes: &[u8]) -> SteamSha1 {
    let mut state: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let (chunks, rest) = bytes.as_chunks::<64>();
    for chunk in chunks {
        sha1_block(&mut state, chunk);
    }
    let mut last = [0u8; 128];
    last[..rest.len()].copy_from_slice(rest);
    last[rest.len()] = 0x80;
    let used = if rest.len() < 56 { 64 } else { 128 };
    last[used - 8..used].copy_from_slice(&(bytes.len() as u64).wrapping_mul(8).to_be_bytes());
    for chunk in last[..used].as_chunks::<64>().0 {
        sha1_block(&mut state, chunk);
    }
    let mut out = [0u8; 20];
    for (part, word) in out.as_chunks_mut::<4>().0.iter_mut().zip(state) {
        *part = word.to_be_bytes();
    }
    out
}

fn sha1_block(state: &mut [u32; 5], block: &[u8; 64]) {
    let mut words = [0u32; 80];
    for (word, bytes) in words.iter_mut().zip(block.as_chunks::<4>().0) {
        *word = u32::from_be_bytes(*bytes);
    }
    for at in 16..80 {
        words[at] =
            (words[at - 3] ^ words[at - 8] ^ words[at - 14] ^ words[at - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = *state;
    for (at, word) in words.into_iter().enumerate() {
        let (mix, add) = match at {
            0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
            20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
            40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
            _ => (b ^ c ^ d, 0xCA62_C1D6_u32),
        };
        let next = a
            .rotate_left(5)
            .wrapping_add(mix)
            .wrapping_add(e)
            .wrapping_add(add)
            .wrapping_add(word);
        (a, b, c, d, e) = (next, a, b.rotate_left(30), c, d);
    }
    for (old, new) in state.iter_mut().zip([a, b, c, d, e]) {
        *old = old.wrapping_add(new);
    }
}

#[cfg(test)]
pub(super) mod testing {
    use super::*;
    use std::fs;

    fn number(mut value: u64, out: &mut Vec<u8>) {
        while value > 0x7F {
            out.push((value as u8 & 0x7F) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    }

    fn bytes(field: u64, value: &[u8], out: &mut Vec<u8>) {
        number((field << 3) | 2, out);
        number(value.len() as u64, out);
        out.extend_from_slice(value);
    }

    /// A file list as Steam keeps it.
    pub fn file_list(files: &[(&str, &[u8])], encrypted: bool) -> Vec<u8> {
        let mut list = Vec::new();
        for (name, content) in files {
            let mut file = Vec::new();
            bytes(1, name.as_bytes(), &mut file);
            number(2 << 3, &mut file);
            number(content.len() as u64, &mut file);
            bytes(5, &steam_sha1(content), &mut file);
            bytes(1, &file, &mut list);
        }
        let mut about = Vec::new();
        number(1 << 3, &mut about);
        number(1_422_456, &mut about);
        number(4 << 3, &mut about);
        number(u64::from(encrypted), &mut about);
        let mut out = Vec::new();
        for (magic, body) in [(FILE_LIST, list), (ABOUT, about), (SIGNATURE, Vec::new())] {
            out.extend_from_slice(&magic.to_le_bytes());
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend_from_slice(&body);
        }
        out.extend_from_slice(&END.to_le_bytes());
        out
    }

    /// Has Steam install `version`, with `gameinfo` as the game's own file.
    pub fn install(root: &Path, steam: &Path, version: u64, gameinfo: &str) {
        let inf = format!("appID=1422450\nProductName=citadel\nClientVersion={version}\n");
        fs::write(root.join(STEAM_INF), &inf).unwrap();
        fs::write(root.join(GAMEINFO), gameinfo).unwrap();
        let list = file_list(
            &[
                ("game\\citadel\\cfg\\boot.cfg", b"boot"),
                ("game\\citadel\\gameinfo.gi", gameinfo.as_bytes()),
                ("game\\citadel\\steam.inf", inf.as_bytes()),
            ],
            false,
        );
        fs::create_dir_all(steam.join("depotcache")).unwrap();
        fs::write(list_path(steam, version), list).unwrap();
        set_flags(root, version, 4);
    }

    pub fn list_path(steam: &Path, version: u64) -> PathBuf {
        steam.join(format!("depotcache/1422456_{version}.manifest"))
    }

    pub fn set_flags(root: &Path, version: u64, flags: u32) {
        let steamapps = root.parent().unwrap().parent().unwrap();
        fs::write(
            steamapps.join("appmanifest_1422450.acf"),
            format!(
                "\"AppState\"\n{{\n\t\"appid\"\t\"1422450\"\n\t\"StateFlags\"\t\"{flags}\"\n\t\"InstalledDepots\"\n\t{{\n\t\t\"1422456\"\n\t\t{{\n\t\t\t\"manifest\"\t\"{version}\"\n\t\t}}\n\t}}\n}}\n"
            ),
        )
        .unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn hex(bytes: [u8; 20]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn sha1_gives_the_published_values() {
        // The examples of FIPS 180 and RFC 3174.
        let eights = "0123456701234567012345670123456701234567012345670123456701234567";
        for (text, expected) in [
            (
                "abc".to_string(),
                "a9993e364706816aba3e25717850c26c9cd0d89d",
            ),
            (
                "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".to_string(),
                "84983e441c3bd26ebaae4aa1f95129e5e54670f1",
            ),
            (
                "a".repeat(1_000_000),
                "34aa973cd4c4daa4f61eeb2bdbad27316534016f",
            ),
            (
                eights.repeat(10),
                "dea356a2cddd90c7a7ecedc5ebb563934f460452",
            ),
            (String::new(), "da39a3ee5e6b4b0d3255bfef95601890afd80709"),
        ] {
            assert_eq!(hex(steam_sha1(text.as_bytes())), expected);
        }
    }

    fn game() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("library/steamapps/common/Deadlock");
        let steam = dir.path().join("Steam");
        fs::create_dir_all(root.join("game/citadel")).unwrap();
        (dir, root, steam)
    }

    #[test]
    fn finds_the_checksum_of_the_installed_gameinfo() {
        let (_dir, root, steam) = game();
        testing::install(&root, &steam, 7001, "own");
        let roots = [PathBuf::from("/nowhere"), steam];
        assert_eq!(listed_gameinfo(&root, &roots), Some(steam_sha1(b"own")));
        assert!(!steam_is_updating(&root));
    }

    #[test]
    fn a_list_about_other_files_is_not_used() {
        let (_dir, root, steam) = game();
        testing::install(&root, &steam, 7001, "own");
        let roots = [steam.clone()];
        fs::write(root.join(STEAM_INF), "ClientVersion=7002\n").unwrap();
        assert_eq!(listed_gameinfo(&root, &roots), None);

        testing::install(&root, &steam, 7001, "own");
        fs::remove_file(testing::list_path(&steam, 7001)).unwrap();
        assert_eq!(listed_gameinfo(&root, &roots), None);
        assert_eq!(listed_gameinfo(Path::new("/"), &roots), None);
    }

    #[test]
    fn an_update_that_waits_is_not_one_that_runs() {
        let (_dir, root, steam) = game();
        testing::install(&root, &steam, 7001, "own");
        // Installed, update needed, begun and paused.
        for waits in [4, 6, 1026, 1538] {
            testing::set_flags(&root, 7001, waits);
            assert!(!steam_is_updating(&root), "{waits}");
        }
        for runs in [1286, 131_078, 2_097_158, 4_194_310] {
            testing::set_flags(&root, 7001, runs);
            assert!(steam_is_updating(&root), "{runs}");
        }
        fs::remove_file(root.join("../../appmanifest_1422450.acf")).unwrap();
        assert!(!steam_is_updating(&root));
    }

    #[test]
    fn a_damaged_or_encrypted_list_is_no_list() {
        let names = [GAMEINFO, STEAM_INF];
        let files: &[(&str, &[u8])] = &[
            ("game\\citadel\\gameinfo.gi", b"own"),
            ("game\\citadel\\steam.inf", b"inf"),
        ];
        let encrypted = testing::file_list(files, true);
        assert_eq!(listed_checksums(&encrypted, names), None);
        let good = testing::file_list(files, false);
        let expected = Some([Some(steam_sha1(b"own")), Some(steam_sha1(b"inf"))]);
        assert_eq!(listed_checksums(&good, names), expected);
        // The signature and the end mark, 12 bytes, say nothing about the files.
        for len in 0..good.len() - 12 {
            assert_eq!(listed_checksums(&good[..len], names), None, "{len}");
        }
        for at in 0..good.len() {
            for value in [0, 1, 0x7F, 0x80, 0xFF] {
                let mut bad = good.clone();
                bad[at] = value;
                let _ = listed_checksums(&bad, names);
            }
        }
    }
}
