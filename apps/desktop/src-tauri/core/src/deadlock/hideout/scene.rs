//! Turns the Hideout world and the Wraith model into one preview scene.

use super::glb::{self, AlphaMode};
use super::material::{read_material, Material};
use super::model::{read_model, Mesh, Primitive};
use super::texture;
use super::world::{determinant, read_world, Affine, IDENTITY};
use crate::vpk::{map_vpk_entries, read_vpk_entry, VpkEntryLocation};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const WORLD_NODE: &str = "maps/dl_hideout/worldnodes/n0.vwnod";
const HERO_MODEL: &str = "models/heroes_staging/wraith/wraith.vmdl";
/// Source 2 units are inches; the scene is in metres.
const SCALE: f32 = 0.0254;
/// Where the hero stands in the Hideout, in scene coordinates.
const ORIGIN: [f32; 3] = [-156.25, -8.65, 296.15];
/// Half extents of the part of the room kept around the hero.
const CROP: [f32; 3] = [10.0, 7.0, 12.0];
const ROOM_TEXTURE_SIZE: u32 = 512;
const HERO_TEXTURE_SIZE: u32 = 1024;

/// Reads files from the map's own archive first, then from the game's main archive.
struct Files {
    archives: Vec<(PathBuf, BTreeMap<String, VpkEntryLocation>)>,
}

impl Files {
    fn open(citadel: &Path) -> Result<Self, String> {
        let mut archives = Vec::new();
        for rel in ["maps/dl_hideout.vpk", "pak01_dir.vpk"] {
            let path = citadel.join(rel);
            let entries =
                map_vpk_entries(&path).map_err(|e| format!("{}: {e:?}", path.display()))?;
            archives.push((path, entries));
        }
        Ok(Self { archives })
    }

    fn read(&self, rel: &str) -> Option<Vec<u8>> {
        let rel = format!("{rel}_c");
        self.archives
            .iter()
            .find_map(|(path, entries)| entries.get(&rel).map(|e| read_vpk_entry(path, e)))
            .and_then(Result::ok)
    }
}

/// Room meshes are named after the model they come from, which the preview uses
/// to recognise a few materials.
fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(c: f32) -> f32 {
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// Linear base color for a draw call, from the placement's gamma tint, the draw call's
/// linear tint and alpha, and the material's own tint settings.
fn base_color(parent: [f32; 4], draw: [f32; 4], material: &Material) -> [f32; 4] {
    let mut c = [0.0; 4];
    for i in 0..3 {
        c[i] = srgb_to_linear(parent[i] * linear_to_srgb(draw[i].max(0.0)));
    }
    c[3] = parent[3] * draw[3];
    if let Some(amount) = material.model_tint_amount {
        for v in c.iter_mut().take(3) {
            *v = 1.0 + (*v - 1.0) * amount;
        }
    }
    if let Some(tint) = material.color_tint {
        for i in 0..3 {
            c[i] *= srgb_to_linear(tint[i]);
        }
        c[3] = 1.0;
    }
    c.map(|v| v.clamp(0.0, 1.0))
}

struct Builder<'a> {
    files: &'a Files,
    models: HashMap<String, Option<Vec<Mesh>>>,
    materials: HashMap<String, Option<Material>>,
    /// (material path, quantised color) -> output material.
    out_materials: HashMap<(String, [u16; 4]), usize>,
    /// (texture path, keeps alpha) -> output image.
    images: HashMap<(String, bool), Option<usize>>,
    scene: glb::Scene,
}

impl Builder<'_> {
    fn model(&mut self, path: &str) -> Option<&Vec<Mesh>> {
        if !self.models.contains_key(path) {
            let meshes = self.files.read(path).and_then(|raw| read_model(&raw).ok());
            self.models.insert(path.to_string(), meshes);
        }
        self.models.get(path).and_then(Option::as_ref)
    }

    fn material(&mut self, path: &str) -> Option<Material> {
        if !self.materials.contains_key(path) {
            let material = self
                .files
                .read(path)
                .and_then(|raw| read_material(&raw).ok());
            self.materials.insert(path.to_string(), material);
        }
        self.materials.get(path).cloned().flatten()
    }

    fn image(&mut self, path: &str, alpha: bool, max_size: u32) -> Option<usize> {
        let key = (path.to_string(), alpha);
        if let Some(found) = self.images.get(&key) {
            return *found;
        }
        let image = self
            .files
            .read(path)
            .and_then(|raw| texture::decode(&raw, max_size));
        let index = image.map(|img| {
            self.scene
                .images
                .push(glb::png(img.width, img.height, &img.rgba, alpha));
            self.scene.images.len() - 1
        });
        self.images.insert(key, index);
        index
    }

    /// The output material for a draw call, or `None` when it is never drawn.
    fn out_material(
        &mut self,
        path: &str,
        parent: [f32; 4],
        draw: [f32; 4],
        max_size: u32,
    ) -> Option<usize> {
        let material = self.material(path).unwrap_or_default();
        if material.tools {
            return None;
        }
        let color = base_color(parent, draw, &material);
        let key = (path.to_string(), color.map(|v| (v * 1000.0).round() as u16));
        if let Some(&found) = self.out_materials.get(&key) {
            return Some(found);
        }
        let alpha = if material.translucent {
            AlphaMode::Blend
        } else if material.alpha_cutoff.is_some() {
            AlphaMode::Mask
        } else {
            AlphaMode::Opaque
        };
        let image = material
            .color
            .as_deref()
            .and_then(|tex| self.image(tex, alpha != AlphaMode::Opaque, max_size));
        self.scene.materials.push(glb::Material {
            name: stem(path).to_string(),
            base_color: color,
            image,
            alpha,
            alpha_cutoff: material.alpha_cutoff.unwrap_or(0.5),
            double_sided: material.double_sided,
            unlit: material.unlit,
        });
        let index = self.scene.materials.len() - 1;
        self.out_materials.insert(key, index);
        Some(index)
    }
}

/// Source 2 (x forward, y left, z up) to glTF (y up), in metres.
fn to_scene(v: [f32; 3]) -> [f32; 3] {
    [v[1], v[2], v[0]]
}

fn transform_point(m: &Affine, p: [f32; 3]) -> [f32; 3] {
    let mut out = [0.0; 3];
    for (r, row) in m.iter().enumerate() {
        out[r] = row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3];
    }
    out
}

/// Transforms a normal by the inverse transpose of the matrix's linear part.
fn transform_normal(m: &Affine, n: [f32; 3], det: f32) -> [f32; 3] {
    let a = |r: usize, c: usize| m[r][c];
    let cof = [
        [
            a(1, 1) * a(2, 2) - a(1, 2) * a(2, 1),
            a(1, 2) * a(2, 0) - a(1, 0) * a(2, 2),
            a(1, 0) * a(2, 1) - a(1, 1) * a(2, 0),
        ],
        [
            a(0, 2) * a(2, 1) - a(0, 1) * a(2, 2),
            a(0, 0) * a(2, 2) - a(0, 2) * a(2, 0),
            a(0, 1) * a(2, 0) - a(0, 0) * a(2, 1),
        ],
        [
            a(0, 1) * a(1, 2) - a(0, 2) * a(1, 1),
            a(0, 2) * a(1, 0) - a(0, 0) * a(1, 2),
            a(0, 0) * a(1, 1) - a(0, 1) * a(1, 0),
        ],
    ];
    let sign = det.signum();
    let mut out = [0.0; 3];
    for (r, row) in cof.iter().enumerate() {
        out[r] = sign * (row[0] * n[0] + row[1] * n[1] + row[2] * n[2]);
    }
    let len = (out[0] * out[0] + out[1] * out[1] + out[2] * out[2]).sqrt();
    if len > 0.0 {
        out.map(|v| v / len)
    } else {
        n
    }
}

/// Places one draw call in the scene, keeping only triangles that reach into `crop`.
fn place(
    prim: &Primitive,
    m: &Affine,
    offset: [f32; 3],
    crop: Option<[f32; 3]>,
    material: usize,
) -> Option<glb::Primitive> {
    if prim.indices.is_empty() {
        return None;
    }
    let det = determinant(m);
    let positions: Vec<[f32; 3]> = prim
        .positions
        .iter()
        .map(|&p| {
            let s = to_scene(transform_point(m, p));
            [
                s[0] * SCALE - offset[0],
                s[1] * SCALE - offset[1],
                s[2] * SCALE - offset[2],
            ]
        })
        .collect();
    let inside = |p: &[f32; 3]| crop.is_none_or(|c| (0..3).all(|i| p[i].abs() < c[i]));
    let mut remap = vec![u32::MAX; positions.len()];
    let mut out = glb::Primitive {
        material,
        colors: prim.colors.as_ref().map(|_| Vec::new()),
        ..glb::Primitive::default()
    };
    for tri in prim.indices.as_chunks::<3>().0 {
        let tri = if det < 0.0 {
            [tri[0], tri[2], tri[1]]
        } else {
            [tri[0], tri[1], tri[2]]
        };
        if !tri
            .iter()
            .any(|&i| positions.get(i as usize).is_some_and(inside))
        {
            continue;
        }
        for i in tri {
            let i = i as usize;
            if i >= positions.len() {
                return None;
            }
            if remap[i] == u32::MAX {
                remap[i] = out.positions.len() as u32;
                out.positions.push(positions[i]);
                let n = prim.normals.get(i).copied().unwrap_or([0.0, 0.0, 1.0]);
                out.normals.push(to_scene(transform_normal(m, n, det)));
                out.uvs.push(prim.uvs.get(i).copied().unwrap_or_default());
                if let (Some(dst), Some(src)) = (out.colors.as_mut(), prim.colors.as_ref()) {
                    let c = src.get(i).copied().unwrap_or([1.0; 4]);
                    dst.push(c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8));
                }
            }
            out.indices.push(remap[i]);
        }
    }
    (!out.indices.is_empty()).then_some(out)
}

/// Builds the preview scene as a `.glb` file from a Deadlock install's `game/citadel` folder.
pub fn build(citadel: &Path) -> Result<Vec<u8>, String> {
    let files = Files::open(citadel)?;
    let world = read_world(
        &files
            .read(WORLD_NODE)
            .ok_or("The Hideout map is missing.")?,
    )?;
    let mut b = Builder {
        files: &files,
        models: HashMap::new(),
        materials: HashMap::new(),
        out_materials: HashMap::new(),
        images: HashMap::new(),
        scene: glb::Scene::default(),
    };

    for object in &world.objects {
        let Some(meshes) = b.model(&object.model).cloned() else {
            continue;
        };
        let mut out = glb::Mesh {
            name: stem(&object.model).to_string(),
            primitives: Vec::new(),
        };
        let prims = meshes.iter().flat_map(|m| m.primitives.iter());
        for (index, prim) in prims.enumerate() {
            let path = object
                .material_overrides
                .iter()
                .find(|(i, _)| *i == index)
                .map_or(prim.material.as_str(), |(_, m)| m.as_str());
            let Some(material) = b.out_material(path, object.tint, prim.tint, ROOM_TEXTURE_SIZE)
            else {
                continue;
            };
            out.primitives
                .extend(place(prim, &object.transform, ORIGIN, Some(CROP), material));
        }
        if !out.primitives.is_empty() {
            b.scene.meshes.push(out);
        }
    }

    let mut counts: HashMap<&str, usize> = HashMap::new();
    for fragment in &world.fragments {
        let Some(prim) = b
            .model(&fragment.model)
            .and_then(|meshes| {
                meshes
                    .iter()
                    .flat_map(|m| m.primitives.iter())
                    .nth(fragment.draw_call)
            })
            .cloned()
        else {
            continue;
        };
        let n = counts.entry(&fragment.model).or_default();
        *n += 1;
        let name = format!("{}_fragment{n}", stem(&fragment.model));
        let Some(material) =
            b.out_material(&prim.material, fragment.tint, prim.tint, ROOM_TEXTURE_SIZE)
        else {
            continue;
        };
        if let Some(p) = place(&prim, &fragment.transform, ORIGIN, Some(CROP), material) {
            b.scene.meshes.push(glb::Mesh {
                name,
                primitives: vec![p],
            });
        }
    }

    let hero = files
        .read(HERO_MODEL)
        .ok_or("The Wraith model is missing.")?;
    for mesh in read_model(&hero)? {
        if mesh.name.contains("gun") || mesh.name.contains("card") {
            continue;
        }
        let mut out = glb::Mesh {
            name: format!("wraith.{}", mesh.name),
            primitives: Vec::new(),
        };
        for prim in &mesh.primitives {
            let Some(material) =
                b.out_material(&prim.material, [1.0; 4], prim.tint, HERO_TEXTURE_SIZE)
            else {
                continue;
            };
            out.primitives
                .extend(place(prim, &IDENTITY, [0.0; 3], None, material));
        }
        b.scene.meshes.push(out);
    }
    if !b.scene.meshes.iter().any(|m| m.name.starts_with("wraith.")) {
        return Err("The Wraith model could not be read.".into());
    }
    Ok(glb::write(&b.scene))
}
