//! Writes a binary glTF (`.glb`) file with embedded PNG textures.

use serde_json::{json, Value};
use std::io::Write;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AlphaMode {
    Opaque,
    Mask,
    Blend,
}

pub struct Material {
    pub name: String,
    pub base_color: [f32; 4],
    /// Index into [`Scene::images`].
    pub image: Option<usize>,
    pub alpha: AlphaMode,
    pub alpha_cutoff: f32,
    pub double_sided: bool,
    pub unlit: bool,
}

#[derive(Default)]
pub struct Primitive {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    pub colors: Option<Vec<[u8; 4]>>,
    pub indices: Vec<u32>,
    pub material: usize,
}

pub struct Mesh {
    pub name: String,
    pub primitives: Vec<Primitive>,
}

#[derive(Default)]
pub struct Scene {
    pub meshes: Vec<Mesh>,
    pub materials: Vec<Material>,
    /// PNG files.
    pub images: Vec<Vec<u8>>,
}

const ARRAY_BUFFER: u32 = 34962;
const ELEMENT_ARRAY_BUFFER: u32 = 34963;
const FLOAT: u32 = 5126;
const UNSIGNED_BYTE: u32 = 5121;
const UNSIGNED_SHORT: u32 = 5123;
const UNSIGNED_INT: u32 = 5125;

struct Builder {
    bin: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Builder {
    fn view(&mut self, bytes: &[u8], target: Option<u32>) -> usize {
        while !self.bin.len().is_multiple_of(4) {
            self.bin.push(0);
        }
        let mut view =
            json!({ "buffer": 0, "byteOffset": self.bin.len(), "byteLength": bytes.len() });
        if let Some(target) = target {
            view["target"] = json!(target);
        }
        self.bin.extend_from_slice(bytes);
        self.views.push(view);
        self.views.len() - 1
    }

    fn accessor(&mut self, bytes: &[u8], target: u32, accessor: Value) -> usize {
        let view = self.view(bytes, Some(target));
        let mut accessor = accessor;
        accessor["bufferView"] = json!(view);
        self.accessors.push(accessor);
        self.accessors.len() - 1
    }

    fn floats<const N: usize>(&mut self, values: &[[f32; N]], kind: &str) -> usize {
        let bytes: Vec<u8> = values
            .iter()
            .flatten()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let mut accessor = json!({ "componentType": FLOAT, "count": values.len(), "type": kind });
        if kind == "VEC3" {
            let mut min = [f32::MAX; 3];
            let mut max = [f32::MIN; 3];
            for v in values {
                for i in 0..3 {
                    min[i] = min[i].min(v[i]);
                    max[i] = max[i].max(v[i]);
                }
            }
            accessor["min"] = json!(min);
            accessor["max"] = json!(max);
        }
        self.accessor(&bytes, ARRAY_BUFFER, accessor)
    }

    fn primitive(&mut self, p: &Primitive) -> Value {
        let mut attributes = json!({
            "POSITION": self.floats(&p.positions, "VEC3"),
            "NORMAL": self.floats(&p.normals, "VEC3"),
            "TEXCOORD_0": self.floats(&p.uvs, "VEC2"),
        });
        if let Some(colors) = &p.colors {
            let bytes: Vec<u8> = colors.iter().flatten().copied().collect();
            attributes["COLOR_0"] = json!(self.accessor(
                &bytes,
                ARRAY_BUFFER,
                json!({ "componentType": UNSIGNED_BYTE, "normalized": true, "count": colors.len(), "type": "VEC4" }),
            ));
        }
        let (bytes, kind): (Vec<u8>, u32) = if p.positions.len() <= usize::from(u16::MAX) {
            (
                p.indices
                    .iter()
                    .flat_map(|&i| (i as u16).to_le_bytes())
                    .collect(),
                UNSIGNED_SHORT,
            )
        } else {
            (
                p.indices.iter().flat_map(|i| i.to_le_bytes()).collect(),
                UNSIGNED_INT,
            )
        };
        let indices = self.accessor(
            &bytes,
            ELEMENT_ARRAY_BUFFER,
            json!({ "componentType": kind, "count": p.indices.len(), "type": "SCALAR" }),
        );
        json!({ "attributes": attributes, "indices": indices, "material": p.material })
    }
}

fn material_json(m: &Material) -> Value {
    let mut pbr = json!({
        "baseColorFactor": m.base_color,
        "metallicFactor": 0.0,
        "roughnessFactor": 0.9,
    });
    if let Some(image) = m.image {
        pbr["baseColorTexture"] = json!({ "index": image });
    }
    let mut out = json!({
        "name": m.name,
        "pbrMetallicRoughness": pbr,
        "doubleSided": m.double_sided,
    });
    match m.alpha {
        AlphaMode::Opaque => {}
        AlphaMode::Mask => {
            out["alphaMode"] = json!("MASK");
            out["alphaCutoff"] = json!(m.alpha_cutoff);
        }
        AlphaMode::Blend => out["alphaMode"] = json!("BLEND"),
    }
    if m.unlit {
        out["extensions"] = json!({ "KHR_materials_unlit": {} });
    }
    out
}

pub fn write(scene: &Scene) -> Vec<u8> {
    let mut b = Builder {
        bin: Vec::new(),
        views: Vec::new(),
        accessors: Vec::new(),
    };
    let mut meshes = Vec::new();
    let mut nodes = Vec::new();
    for mesh in &scene.meshes {
        let primitives: Vec<Value> = mesh.primitives.iter().map(|p| b.primitive(p)).collect();
        nodes.push(json!({ "name": mesh.name, "mesh": meshes.len() }));
        meshes.push(json!({ "name": mesh.name, "primitives": primitives }));
    }
    let images: Vec<Value> = scene
        .images
        .iter()
        .map(|png| json!({ "bufferView": b.view(png, None), "mimeType": "image/png" }))
        .collect();
    let textures: Vec<Value> = (0..images.len())
        .map(|i| json!({ "source": i, "sampler": 0 }))
        .collect();
    let mut doc = json!({
        "asset": { "version": "2.0", "generator": "execs" },
        "scene": 0,
        "scenes": [{ "nodes": (0..nodes.len()).collect::<Vec<_>>() }],
        "nodes": nodes,
        "meshes": meshes,
        "materials": scene.materials.iter().map(material_json).collect::<Vec<_>>(),
        "accessors": b.accessors,
        "bufferViews": b.views,
        "buffers": [{ "byteLength": b.bin.len() }],
    });
    if !images.is_empty() {
        doc["images"] = json!(images);
        doc["textures"] = json!(textures);
        doc["samplers"] = json!([{ "magFilter": 9729, "minFilter": 9987 }]);
    }
    if scene.materials.iter().any(|m| m.unlit) {
        doc["extensionsUsed"] = json!(["KHR_materials_unlit"]);
    }

    let mut text = doc.to_string().into_bytes();
    while !text.len().is_multiple_of(4) {
        text.push(b' ');
    }
    let mut bin = b.bin;
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let total = 12 + 8 + text.len() + 8 + bin.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(text.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&text);
    out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    out.extend_from_slice(&bin);
    out
}

/// Encodes 8-bit RGBA pixels as a PNG, dropping the alpha channel when `alpha` is false.
pub fn png(width: u32, height: u32, rgba: &[u8], alpha: bool) -> Vec<u8> {
    let channels = if alpha { 4 } else { 3 };
    let row = width as usize * channels;
    let mut prev = vec![0u8; row];
    let mut cur = vec![0u8; row];
    let mut filtered = Vec::with_capacity((row + 1) * height as usize);
    let mut candidate = vec![0u8; row];
    let mut best = vec![0u8; row];
    for y in 0..height as usize {
        let src = &rgba[y * width as usize * 4..(y + 1) * width as usize * 4];
        for (d, s) in cur.chunks_exact_mut(channels).zip(src.as_chunks::<4>().0) {
            d.copy_from_slice(&s[..channels]);
        }
        // Pick the row filter with the smallest sum of absolute values.
        let mut best_kind = 0u8;
        let mut best_score = u64::MAX;
        for kind in 0..5u8 {
            for x in 0..row {
                let a = if x >= channels { cur[x - channels] } else { 0 };
                let b = prev[x];
                let c = if x >= channels { prev[x - channels] } else { 0 };
                let predictor = match kind {
                    0 => 0,
                    1 => a,
                    2 => b,
                    3 => ((u16::from(a) + u16::from(b)) / 2) as u8,
                    _ => paeth(a, b, c),
                };
                candidate[x] = cur[x].wrapping_sub(predictor);
            }
            let score: u64 = candidate
                .iter()
                .map(|&v| u64::from((v as i8).unsigned_abs()))
                .sum();
            if score < best_score {
                best_score = score;
                best_kind = kind;
                best.copy_from_slice(&candidate);
            }
        }
        filtered.push(best_kind);
        filtered.extend_from_slice(&best);
        std::mem::swap(&mut prev, &mut cur);
    }
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
    let _ = z.write_all(&filtered);
    let idat = z.finish().unwrap_or_default();

    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, if alpha { 6 } else { 2 }, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &idat);
    chunk(&mut out, b"IEND", &[]);
    out
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i16::from(a) + i16::from(b) - i16::from(c);
    let (pa, pb, pc) = (
        (p - i16::from(a)).abs(),
        (p - i16::from(b)).abs(),
        (p - i16::from(c)).abs(),
    );
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc = crc32fast::Hasher::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(&crc.finalize().to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn chunk(glb: &[u8], at: usize) -> (u32, &[u8]) {
        let len = u32::from_le_bytes(glb[at..at + 4].try_into().unwrap()) as usize;
        let kind = u32::from_le_bytes(glb[at + 4..at + 8].try_into().unwrap());
        (kind, &glb[at + 8..at + 8 + len])
    }

    #[test]
    fn writes_a_valid_glb() {
        let image = png(1, 1, &[10, 20, 30, 255], false);
        let scene = Scene {
            meshes: vec![Mesh {
                name: "tri".into(),
                primitives: vec![Primitive {
                    positions: vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0]],
                    normals: vec![[0.0, 0.0, 1.0]; 3],
                    uvs: vec![[0.0, 0.0]; 3],
                    colors: Some(vec![[255, 0, 0, 255]; 3]),
                    indices: vec![0, 1, 2],
                    material: 0,
                }],
            }],
            materials: vec![Material {
                name: "m".into(),
                base_color: [1.0; 4],
                image: Some(0),
                alpha: AlphaMode::Mask,
                alpha_cutoff: 0.5,
                double_sided: true,
                unlit: true,
            }],
            images: vec![image.clone()],
        };
        let glb = write(&scene);
        assert_eq!(&glb[0..4], b"glTF");
        assert_eq!(u32::from_le_bytes(glb[4..8].try_into().unwrap()), 2);
        assert_eq!(
            u32::from_le_bytes(glb[8..12].try_into().unwrap()) as usize,
            glb.len()
        );
        assert_eq!(glb.len() % 4, 0);

        let (kind, json) = chunk(&glb, 12);
        assert_eq!(kind, 0x4E4F_534A);
        let bin_at = 20 + json.len();
        let json: Value = serde_json::from_slice(json).unwrap();
        let (kind, bin) = chunk(&glb, bin_at);
        assert_eq!(kind, 0x004E_4942);
        // The BIN chunk is padded to 4 bytes past the buffer's length.
        let length = json["buffers"][0]["byteLength"].as_u64().unwrap() as usize;
        assert_eq!(length.next_multiple_of(4), bin.len());

        let prim = &json["meshes"][0]["primitives"][0];
        let position =
            &json["accessors"][prim["attributes"]["POSITION"].as_u64().unwrap() as usize];
        assert_eq!(position["count"], 3);
        assert_eq!(position["max"], json!([1.0, 2.0, 0.0]));
        assert!(prim["attributes"]["COLOR_0"].is_u64());
        let indices = &json["accessors"][prim["indices"].as_u64().unwrap() as usize];
        assert_eq!(indices["componentType"], UNSIGNED_SHORT);

        let material = &json["materials"][0];
        assert_eq!(material["alphaMode"], "MASK");
        assert_eq!(material["doubleSided"], true);
        assert!(material["extensions"]["KHR_materials_unlit"].is_object());

        let view = &json["bufferViews"][json["images"][0]["bufferView"].as_u64().unwrap() as usize];
        let start = view["byteOffset"].as_u64().unwrap_or(0) as usize;
        let end = start + view["byteLength"].as_u64().unwrap() as usize;
        assert_eq!(&bin[start..end], image.as_slice());
    }

    /// Reads back the pixels of a PNG written by [`png`].
    fn unpng(file: &[u8]) -> (u32, u32, usize, Vec<u8>) {
        assert_eq!(&file[..8], b"\x89PNG\r\n\x1a\n");
        let (mut at, mut idat, mut header) = (8, Vec::new(), (0, 0, 0));
        while at < file.len() {
            let len = u32::from_be_bytes(file[at..at + 4].try_into().unwrap()) as usize;
            let kind = &file[at + 4..at + 8];
            let body = &file[at + 8..at + 8 + len];
            let crc = u32::from_be_bytes(file[at + 8 + len..at + 12 + len].try_into().unwrap());
            assert_eq!(crc, crc32fast::hash(&file[at + 4..at + 8 + len]));
            match kind {
                b"IHDR" => {
                    let w = u32::from_be_bytes(body[0..4].try_into().unwrap());
                    let h = u32::from_be_bytes(body[4..8].try_into().unwrap());
                    header = (w, h, if body[9] == 6 { 4 } else { 3 });
                }
                b"IDAT" => idat.extend_from_slice(body),
                _ => {}
            }
            at += 12 + len;
        }
        let mut raw = Vec::new();
        flate2::read::ZlibDecoder::new(idat.as_slice())
            .read_to_end(&mut raw)
            .unwrap();
        let (w, h, bpp) = header;
        let stride = w as usize * bpp;
        let mut out = vec![0u8; stride * h as usize];
        for y in 0..h as usize {
            let filter = raw[y * (stride + 1)];
            for x in 0..stride {
                let v = raw[y * (stride + 1) + 1 + x];
                let a = if x >= bpp {
                    out[y * stride + x - bpp] as i16
                } else {
                    0
                };
                let b = if y > 0 {
                    out[(y - 1) * stride + x] as i16
                } else {
                    0
                };
                let c = if x >= bpp && y > 0 {
                    out[(y - 1) * stride + x - bpp] as i16
                } else {
                    0
                };
                let pred = match filter {
                    0 => 0,
                    1 => a,
                    2 => b,
                    3 => (a + b) / 2,
                    4 => {
                        let p = a + b - c;
                        let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
                        if pa <= pb && pa <= pc {
                            a
                        } else if pb <= pc {
                            b
                        } else {
                            c
                        }
                    }
                    _ => panic!("bad filter {filter}"),
                };
                out[y * stride + x] = v.wrapping_add(pred as u8);
            }
        }
        (w, h, bpp, out)
    }

    #[test]
    fn png_round_trips() {
        let (w, h) = (7u32, 5u32);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 37 % 251) as u8).collect();
        let (rw, rh, bpp, pixels) = unpng(&png(w, h, &rgba, true));
        assert_eq!((rw, rh, bpp), (w, h, 4));
        assert_eq!(pixels, rgba);
        let (_, _, bpp, pixels) = unpng(&png(w, h, &rgba, false));
        assert_eq!(bpp, 3);
        let rgb: Vec<u8> = rgba.chunks(4).flat_map(|p| p[..3].to_vec()).collect();
        assert_eq!(pixels, rgb);
    }
}
