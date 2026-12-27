//! Reads material files, following the `patch` materials maps and mods use.

use std::collections::BTreeMap;

use super::files::GameFiles;
use super::keyvalues::{decode, numbers, parse, Entry, Value};

/// The game's own have a few hundred bytes each.
pub const MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Material {
    /// Without `materials/` and `.vmt`.
    pub name: String,
    /// Lowercase; empty when the file is missing.
    pub shader: String,
    /// Lowercase keys, each still starting with `$` or `%`.
    pub values: BTreeMap<String, String>,
}

impl Material {
    pub fn text(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str)
    }

    pub fn number(&self, key: &str, or: f32) -> f32 {
        self.text(key)
            .and_then(|t| numbers(t).first().copied())
            .unwrap_or(or)
    }

    pub fn flag(&self, key: &str) -> bool {
        self.number(key, 0.0) != 0.0
    }

    pub fn vector(&self, key: &str, or: [f32; 3]) -> [f32; 3] {
        let Some(found) = self.text(key).map(numbers) else {
            return or;
        };
        match found[..] {
            [x, y, z, ..] => [x, y, z],
            [x] => [x; 3],
            _ => or,
        }
    }

    /// A colour in 0–1. `{255 128 0}` counts in 255ths, `[1 .5 0]` does not.
    pub fn color(&self, key: &str) -> [f32; 3] {
        let color = self.vector(key, [1.0; 3]);
        if self.text(key).is_some_and(|t| t.contains('{')) {
            color.map(|c| c / 255.0)
        } else {
            color
        }
    }

    /// A texture's path inside the game, or `None` for engine textures such as `env_cubemap`.
    pub fn texture(&self, key: &str) -> Option<String> {
        let name = self.text(key)?.trim().replace('\\', "/").to_lowercase();
        let name = name.trim_matches('/').trim_end_matches(".vtf");
        if name.is_empty() || name == "env_cubemap" || name.starts_with("_rt_") {
            return None;
        }
        Some(format!("materials/{name}.vtf"))
    }
}

/// Everything in one material file, by its whole path.
pub fn entries(files: &GameFiles, path: &str) -> Option<Vec<Entry>> {
    let bytes = files.read(path).filter(|b| b.len() <= MAX_BYTES)?;
    Some(parse(&decode(&bytes)))
}

/// `name` is a path without `materials/` and `.vmt`.
pub fn read(files: &GameFiles, name: &str) -> Option<Material> {
    read_at(files, name, 0)
}

fn collect(values: &mut BTreeMap<String, String>, entries: &[Entry]) {
    for entry in entries {
        if entry.condition.as_deref().is_some_and(|c| !c.contains('!')) {
            continue;
        }
        if let Value::Text(text) = &entry.value {
            values.insert(entry.key.clone(), text.clone());
        }
    }
    // Blocks such as `>=dx90` add to the rest on every card the game still runs on.
    for entry in entries.iter().filter(|e| e.key.starts_with(">=dx")) {
        collect(values, entry.value.block());
    }
}

fn read_at(files: &GameFiles, name: &str, depth: usize) -> Option<Material> {
    let name = name.replace('\\', "/").to_lowercase();
    let name = name.trim_matches('/').trim_end_matches(".vmt");
    let name = name.strip_prefix("materials/").unwrap_or(name);
    let root = entries(files, &format!("materials/{name}.vmt"))?
        .into_iter()
        .next()?;
    let body = root.value.block();
    if root.key == "patch" && depth < 8 {
        let include = super::keyvalues::get_text(body, "include")?;
        let mut base = read_at(files, include, depth + 1)?;
        for key in ["insert", "replace"] {
            if let Some(block) = super::keyvalues::get(body, key) {
                collect(&mut base.values, block.block());
            }
        }
        base.name = name.to_string();
        return Some(base);
    }
    let mut values = BTreeMap::new();
    collect(&mut values, body);
    Some(Material {
        name: name.to_string(),
        shader: root.key,
        values,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn follows_patches() {
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([
            (
                "materials/a.vmt".into(),
                b"VertexLitGeneric { $basetexture Models\\A $color2 \"{255 0 51}\" $phong 1 }"
                    .to_vec(),
            ),
            (
                "materials/b.vmt".into(),
                b"patch { include materials/a.vmt insert { $phong 0 } }".to_vec(),
            ),
        ]));
        let b = read(&files, "B").unwrap();
        assert_eq!(b.shader, "vertexlitgeneric");
        assert_eq!(b.texture("$basetexture").unwrap(), "materials/models/a.vtf");
        assert_eq!(b.color("$color2"), [1.0, 0.0, 0.2]);
        assert!(!b.flag("$phong"));
        assert!(read(&files, "missing").is_none());
    }

    #[test]
    fn a_material_has_a_limited_size() {
        let of = |size: usize| {
            let mut text = b"LightmappedGeneric { }".to_vec();
            text.resize(size, b' ');
            let mut files = GameFiles::default();
            files.put_memory_first([("materials/a.vmt".to_string(), text)].into());
            read(&files, "a").is_some()
        };
        assert_eq!([of(MAX_BYTES), of(MAX_BYTES + 1)], [true, false]);
    }

    #[test]
    fn uses_the_blocks_for_todays_cards() {
        let mut files = GameFiles::default();
        files.put_memory_first(HashMap::from([(
            "materials/a.vmt".into(),
            b"VertexLitGeneric { \"<dx90\" { $phong 0 } \">=DX90\" { $selfillum 1 $alpha .5 } $alpha 1 $phong 1 }"
                .to_vec(),
        )]));
        let a = read(&files, "a").unwrap();
        assert!(a.flag("$selfillum") && a.flag("$phong"));
        assert_eq!(a.number("$alpha", 1.0), 0.5);
    }
}
