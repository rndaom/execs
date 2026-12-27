//! Writes one binary glTF per thing drawn. Geometry, skeletons and animations
//! are plain glTF. Textures stay as the game stores them, so they are listed in
//! `extras.textures` instead of `images`, and materials name them by number in
//! their own `extras`.

use serde_json::{json, Map, Value};

use super::texture::Texture;

pub const VERTICES: u32 = 34962;
pub const INDICES: u32 = 34963;

pub struct Pack {
    bin: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
    textures: Vec<Value>,
    pub nodes: Vec<Value>,
    pub meshes: Vec<Value>,
    pub materials: Vec<Value>,
    pub skins: Vec<Value>,
    pub animations: Vec<Value>,
    /// Extra facts for the interface, next to `textures`.
    pub extras: Map<String, Value>,
}

impl Default for Pack {
    fn default() -> Self {
        Self::new()
    }
}

impl Pack {
    pub fn new() -> Self {
        Self {
            bin: Vec::new(),
            views: Vec::new(),
            accessors: Vec::new(),
            textures: Vec::new(),
            nodes: Vec::new(),
            meshes: Vec::new(),
            materials: Vec::new(),
            skins: Vec::new(),
            animations: Vec::new(),
            extras: Map::new(),
        }
    }

    /// Any bytes, reachable from the interface by the number returned.
    pub fn view(&mut self, data: &[u8], target: Option<u32>) -> usize {
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        let mut view =
            json!({ "buffer": 0, "byteOffset": self.bin.len(), "byteLength": data.len() });
        if let Some(target) = target {
            view["target"] = target.into();
        }
        self.bin.extend_from_slice(data);
        self.views.push(view);
        self.views.len() - 1
    }

    fn accessor(&mut self, view: usize, component: u32, kind: &str, count: usize) -> usize {
        self.accessors.push(
            json!({ "bufferView": view, "componentType": component, "type": kind, "count": count }),
        );
        self.accessors.len() - 1
    }

    /// Numbers in groups of `N` (1 to 4, or 16 for matrices).
    pub fn floats<const N: usize>(&mut self, data: &[[f32; N]], target: Option<u32>) -> usize {
        let bytes: Vec<u8> = data
            .iter()
            .flatten()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let view = self.view(&bytes, target);
        let kind = match N {
            1 => "SCALAR",
            2 => "VEC2",
            3 => "VEC3",
            4 => "VEC4",
            _ => "MAT4",
        };
        let at = self.accessor(view, 5126, kind, data.len());
        let edge = |pick: fn(f32, f32) -> f32, from: f32| -> Vec<f32> {
            (0..N)
                .map(|i| data.iter().fold(from, |m, v| pick(m, v[i])))
                .collect()
        };
        if !data.is_empty() {
            self.accessors[at]["min"] = json!(edge(f32::min, f32::MAX));
            self.accessors[at]["max"] = json!(edge(f32::max, f32::MIN));
        }
        at
    }

    pub fn bytes4(&mut self, data: &[[u8; 4]], normalized: bool) -> usize {
        let view = self.view(data.as_flattened(), Some(VERTICES));
        let at = self.accessor(view, 5121, "VEC4", data.len());
        if normalized {
            self.accessors[at]["normalized"] = true.into();
        }
        at
    }

    /// Directions, from -1 to 1. The last number may say which way something is mirrored.
    pub fn directions(&mut self, data: &[[f32; 4]]) -> usize {
        let whole = |v: &f32| (v.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        let bytes: Vec<u8> = data
            .iter()
            .flatten()
            .flat_map(|v| whole(v).to_le_bytes())
            .collect();
        let view = self.view(&bytes, Some(VERTICES));
        let at = self.accessor(view, 5122, "VEC4", data.len());
        self.accessors[at]["normalized"] = true.into();
        at
    }

    /// Bones of each vertex, as bytes when their numbers fit.
    pub fn joints(&mut self, data: &[[u16; 4]]) -> usize {
        if data.iter().flatten().all(|&j| j < 256) {
            let small: Vec<[u8; 4]> = data.iter().map(|j| j.map(|j| j as u8)).collect();
            return self.bytes4(&small, false);
        }
        let bytes: Vec<u8> = data
            .iter()
            .flatten()
            .flat_map(|j| j.to_le_bytes())
            .collect();
        let view = self.view(&bytes, Some(VERTICES));
        self.accessor(view, 5123, "VEC4", data.len())
    }

    /// Directions, exact enough for shading in a byte per axis.
    pub fn small_directions(&mut self, data: &[[f32; 3]]) -> usize {
        let byte = |v: f32| (v.clamp(-1.0, 1.0) * 127.0).round() as i8 as u8;
        let four = |v: &[f32; 3]| [byte(v[0]), byte(v[1]), byte(v[2]), 0];
        let bytes: Vec<u8> = data.iter().flat_map(four).collect();
        let view = self.view(&bytes, Some(VERTICES));
        self.views[view]["byteStride"] = 4.into();
        let at = self.accessor(view, 5120, "VEC3", data.len());
        self.accessors[at]["normalized"] = true.into();
        at
    }

    /// Places in a picture, from 0 to 1.
    pub fn shares(&mut self, data: &[[f32; 2]]) -> usize {
        let short = |v: &f32| ((v.clamp(0.0, 1.0) * 65535.0).round() as u16).to_le_bytes();
        let bytes: Vec<u8> = data.as_flattened().iter().flat_map(short).collect();
        let view = self.view(&bytes, Some(VERTICES));
        let at = self.accessor(view, 5123, "VEC2", data.len());
        self.accessors[at]["normalized"] = true.into();
        at
    }

    pub fn indices(&mut self, data: &[u32]) -> usize {
        if data.iter().all(|&i| i < 0xffff) {
            let bytes: Vec<u8> = data
                .iter()
                .flat_map(|&i| (i as u16).to_le_bytes())
                .collect();
            let view = self.view(&bytes, Some(INDICES));
            self.accessor(view, 5123, "SCALAR", data.len())
        } else {
            let bytes: Vec<u8> = data.iter().flat_map(|i| i.to_le_bytes()).collect();
            let view = self.view(&bytes, Some(INDICES));
            self.accessor(view, 5125, "SCALAR", data.len())
        }
    }

    pub fn texture_side(&self, index: usize) -> u32 {
        let side = |key: &str| self.textures[index][key].as_u64().unwrap_or(0) as u32;
        side("width").max(side("height"))
    }

    pub fn texture(&mut self, texture: &Texture) -> usize {
        let mips: Vec<usize> = texture.mips.iter().map(|m| self.view(m, None)).collect();
        self.textures.push(json!({
            "format": texture.format.name(),
            "width": texture.width,
            "height": texture.height,
            "mips": mips,
            "clamp": texture.clamp,
        }));
        self.textures.len() - 1
    }

    /// `roots` are the nodes drawn; the rest hang below them.
    pub fn finish(mut self, roots: &[usize]) -> Vec<u8> {
        self.extras
            .insert("textures".into(), Value::Array(self.textures));
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        let mut root = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": roots, "extras": self.extras }],
            "buffers": [{ "byteLength": self.bin.len() }],
        });
        for (key, list) in [
            ("nodes", self.nodes),
            ("meshes", self.meshes),
            ("materials", self.materials),
            ("skins", self.skins),
            ("animations", self.animations),
            ("accessors", self.accessors),
            ("bufferViews", self.views),
        ] {
            if !list.is_empty() {
                root[key] = Value::Array(list);
            }
        }
        let mut text = root.to_string().into_bytes();
        while text.len() % 4 != 0 {
            text.push(b' ');
        }
        let total = 28 + text.len() + self.bin.len();
        let mut out = Vec::with_capacity(total);
        out.extend(b"glTF");
        out.extend(2u32.to_le_bytes());
        out.extend((total as u32).to_le_bytes());
        out.extend((text.len() as u32).to_le_bytes());
        out.extend(b"JSON");
        out.extend(text);
        out.extend((self.bin.len() as u32).to_le_bytes());
        out.extend(b"BIN\0");
        out.extend(self.bin);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_readable_file() {
        let mut pack = Pack::new();
        let points = pack.floats(&[[0.0, 1.0, 2.0], [3.0, -1.0, 0.0]], Some(VERTICES));
        let order = pack.indices(&[0, 1, 0]);
        pack.meshes.push(
            json!({ "primitives": [{ "attributes": { "POSITION": points }, "indices": order }] }),
        );
        pack.nodes.push(json!({ "mesh": 0 }));
        pack.extras.insert("map".into(), "x".into());
        let bytes = pack.finish(&[0]);
        assert_eq!(&bytes[..4], b"glTF");
        assert_eq!(bytes.len() % 4, 0);
        let len = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let json: Value = serde_json::from_slice(&bytes[20..20 + len]).unwrap();
        assert_eq!(json["accessors"][0]["min"], json!([0.0, -1.0, 0.0]));
        assert_eq!(json["scenes"][0]["extras"]["map"], "x");
        assert_eq!(json["accessors"][1]["componentType"], 5123);
    }

    #[test]
    fn directions_take_two_bytes_a_number() {
        let mut pack = Pack::new();
        pack.directions(&[[1.0, -1.0, 0.0, 7.0]]);
        assert_eq!(pack.accessors[0]["componentType"], 5122);
        assert_eq!(pack.accessors[0]["normalized"], true);
        assert_eq!(pack.bin, [0xff, 0x7f, 0x01, 0x80, 0, 0, 0xff, 0x7f]);
    }

    #[test]
    fn many_bones_take_two_bytes_each() {
        let mut pack = Pack::new();
        pack.joints(&[[1, 255, 0, 0]]);
        pack.joints(&[[1, 256, 0, 0]]);
        assert_eq!(pack.accessors[0]["componentType"], 5121);
        assert_eq!(pack.accessors[1]["componentType"], 5123);
        assert_eq!(pack.views[1]["byteLength"], 8);
    }
}
