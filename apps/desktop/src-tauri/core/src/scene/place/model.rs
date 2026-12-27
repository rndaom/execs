//! Reads the still shape of a model: every detail level, in the vertex order
//! the baked light files of map props use.

use std::sync::atomic::AtomicUsize;
use std::sync::OnceLock;

use super::super::bsp::{f32_at, i32_at, index, rows, text_at, u16_at, u8_at, v3_at, V3};
use super::super::files::{take, GameFiles};

const MAX_LEVELS: usize = 8;
const MAX_VERTICES: usize = 400_000;
const MAX_INDICES: usize = 3_000_000;
const MAX_PARTS: usize = 256;
const MAX_MESHES: usize = 4096;

pub struct Mesh {
    pub material: usize,
    /// Only the first choice of each body part is drawn on map props.
    pub shown: bool,
    pub points: Vec<V3>,
    pub normals: Vec<V3>,
    pub uvs: Vec<[f32; 2]>,
    pub triangles: Vec<[u32; 3]>,
}

pub struct Model {
    mdl: Vec<u8>,
    vvd: Vec<u8>,
    vtx: Vec<u8>,
    pub mins: V3,
    pub maxs: V3,
    /// Where light is measured when none is baked.
    pub light_at: V3,
    textures: Vec<String>,
    folders: Vec<String>,
    skins: Vec<Vec<usize>>,
    /// The distance measure at which each level takes over.
    pub switches: Vec<f32>,
    levels: Vec<OnceLock<Vec<Mesh>>>,
}

impl Model {
    pub fn read(
        files: &GameFiles,
        path: &str,
        pak: impl Fn(&str) -> Option<Vec<u8>>,
    ) -> Option<Self> {
        let base = path.strip_suffix(".mdl")?;
        let get = |p: &str| pak(p).or_else(|| files.read(p));
        let vtx = get(&format!("{base}.dx90.vtx")).or_else(|| get(&format!("{base}.vtx")))?;
        Self::parse(get(path)?, get(&format!("{base}.vvd"))?, vtx)
    }

    pub fn parse(mdl: Vec<u8>, vvd: Vec<u8>, vtx: Vec<u8>) -> Option<Self> {
        if mdl.get(..4)? != b"IDST" || vvd.get(..4)? != b"IDSV" {
            return None;
        }
        let count = |at, step: usize| {
            usize::try_from(i32_at(&mdl, at))
                .unwrap_or(0)
                .min(mdl.len() / step)
        };
        let (textures, texture_at) = (count(204, 64), index(i32_at(&mdl, 208)));
        let (folders, folder_at) = (count(212, 4), index(i32_at(&mdl, 216)));
        let (across, down, skin_at) = (count(220, 2), count(224, 2), index(i32_at(&mdl, 228)));
        let skins = (0..down.min(256))
            .map(|r| {
                (0..across.min(256))
                    .map(|c| {
                        usize::from(u16_at(&mdl, skin_at.saturating_add((r * across + c) * 2)))
                    })
                    .collect()
            })
            .collect();
        let levels = usize::try_from(i32_at(&vtx, 20))
            .unwrap_or(0)
            .min(usize::try_from(i32_at(&vvd, 12)).unwrap_or(0))
            .clamp(1, MAX_LEVELS);
        // The first model of the first part tells where each level starts.
        let part = index(i32_at(&vtx, 32));
        let first = part.saturating_add(index(i32_at(&vtx, part.saturating_add(4))));
        let level = first.saturating_add(index(i32_at(&vtx, first.saturating_add(4))));
        Some(Self {
            mins: v3_at(&mdl, 104),
            maxs: v3_at(&mdl, 116),
            light_at: v3_at(&mdl, 92),
            textures: (0..textures.min(256))
                .map(|i| {
                    let at = texture_at.saturating_add(64 * i);
                    text_at(&mdl, at.saturating_add(index(i32_at(&mdl, at))), 260)
                })
                .collect(),
            folders: (0..folders.min(64))
                .map(|i| {
                    let at = i32_at(&mdl, folder_at.saturating_add(4 * i));
                    text_at(&mdl, index(at), 260)
                })
                .collect(),
            skins,
            switches: (0..levels)
                .map(|k| f32_at(&vtx, level.saturating_add(12 * k + 8)))
                .collect(),
            levels: (0..levels).map(|_| OnceLock::new()).collect(),
            mdl,
            vvd,
            vtx,
        })
    }

    /// Material names to try for a mesh, best first.
    pub fn materials(&self, skin: usize, material: usize) -> impl Iterator<Item = String> + '_ {
        let row = self
            .skins
            .get(skin)
            .or_else(|| self.skins.first())
            .and_then(|row| row.get(material))
            .copied()
            .unwrap_or(material);
        let name = self
            .textures
            .get(row)
            .or_else(|| self.textures.get(material));
        name.into_iter().flat_map(|name| {
            let folders = self.folders.iter().map(String::as_str).chain([""]);
            folders.map(move |f| {
                let f = f.trim_matches('/');
                format!("{f}/{name}").trim_start_matches('/').to_string()
            })
        })
    }

    /// The level the game picks when one unit covers `pixels` on the screen.
    pub fn level_for(&self, pixels: f32) -> usize {
        let measure = 100.0 / pixels.max(1e-6);
        (1..self.switches.len())
            .rev()
            .find(|&k| self.switches[k] >= 0.0 && self.switches[k] <= measure)
            .unwrap_or(0)
    }

    /// The simplest level that is still meant to be seen.
    pub fn last_level(&self) -> usize {
        (1..self.switches.len())
            .rev()
            .find(|&k| self.switches[k] >= 0.0)
            .unwrap_or(0)
    }

    /// Empty when it is damaged or takes more bytes than are `left` for all models.
    pub fn level(&self, k: usize, left: &AtomicUsize) -> &[Mesh] {
        let k = k.min(self.levels.len() - 1);
        self.levels[k].get_or_init(|| {
            let size = |m: &Mesh| m.points.len() * 32 + m.triangles.len() * 12;
            self.read_level(k)
                .filter(|meshes| take(left, meshes.iter().map(size).sum()))
                .unwrap_or_default()
        })
    }

    fn read_level(&self, k: usize) -> Option<Vec<Mesh>> {
        let (m, x, v) = (&self.mdl[..], &self.vtx[..], &self.vvd[..]);
        let vertex_at = index(i32_at(v, 56));
        let stored = v.len().checked_sub(vertex_at)? / 48;
        // Simpler levels reuse part of the vertices, listed as runs.
        let runs = usize::try_from(i32_at(v, 48)).unwrap_or(0).min(4096);
        let mut picked: Vec<u32> = Vec::new();
        if runs > 0 {
            let at = index(i32_at(v, 52));
            for i in 0..runs {
                let row = v.get(at.checked_add(12 * i)?..)?.get(..12)?;
                if i32_at(row, 0) < k as i32 {
                    continue;
                }
                let (from, n) = (index(i32_at(row, 4)), index(i32_at(row, 8)));
                if from.checked_add(n)? > stored || picked.len() + n > MAX_VERTICES {
                    return None;
                }
                picked.extend(from as u32..(from + n) as u32);
            }
        } else {
            picked.extend(0..stored.min(MAX_VERTICES) as u32);
        }
        let mut out = Vec::new();
        let mut base = 0usize;
        let mut total = 0usize;
        let mut indices = 0usize;
        let (parts, part_at) = (i32_at(m, 232), index(i32_at(m, 236)));
        let strip_parts = index(i32_at(x, 32));
        for p in 0..usize::try_from(parts).unwrap_or(0).min(MAX_PARTS) {
            let part = part_at.checked_add(16 * p)?;
            let models = usize::try_from(i32_at(m, part + 4)).unwrap_or(0);
            let model_at = part.checked_add(index(i32_at(m, part + 12)))?;
            let xp = strip_parts.checked_add(8 * p)?;
            let xm = xp.checked_add(index(i32_at(x, xp + 4)))?;
            for q in 0..models.min(MAX_PARTS) {
                let model = model_at.checked_add(148 * q)?;
                let meshes = usize::try_from(i32_at(m, model + 72)).unwrap_or(0);
                let mesh_at = model.checked_add(index(i32_at(m, model + 76)))?;
                let xq = xm.checked_add(8 * q)?;
                let xl = xq
                    .checked_add(index(i32_at(x, xq + 4)))?
                    .checked_add(12 * k)?;
                let xe = xl.checked_add(index(i32_at(x, xl + 4)))?;
                let mut offset = 0usize;
                for e in 0..meshes.min(MAX_PARTS) {
                    if out.len() >= MAX_MESHES {
                        return None;
                    }
                    let mesh = mesh_at.checked_add(116 * e)?;
                    let mut made = Mesh {
                        material: index(i32_at(m, mesh)),
                        shown: q == 0,
                        points: Vec::new(),
                        normals: Vec::new(),
                        uvs: Vec::new(),
                        triangles: Vec::new(),
                    };
                    let groups = xe.checked_add(9 * e)?;
                    let group_at = groups.checked_add(index(i32_at(x, groups + 4)))?;
                    for g in 0..usize::try_from(i32_at(x, groups)).unwrap_or(0).min(64) {
                        let g = group_at.checked_add(25 * g)?;
                        let n = index(i32_at(x, g));
                        let from = g.checked_add(index(i32_at(x, g + 4)))?;
                        let data = x.get(from..from.checked_add(n.checked_mul(9)?)?)?;
                        total += n;
                        if total > MAX_VERTICES {
                            return None;
                        }
                        let first = made.points.len() as u32;
                        for row in rows::<9, _>(data) {
                            let id = usize::from(u16_at(row, 4)) + base + offset;
                            let at = *picked.get(id)? as usize * 48 + vertex_at;
                            made.points.push(v3_at(v, at + 16));
                            made.normals.push(v3_at(v, at + 28));
                            made.uvs.push([f32_at(v, at + 40), f32_at(v, at + 44)]);
                        }
                        let n = index(i32_at(x, g + 8));
                        let from = g.checked_add(index(i32_at(x, g + 12)))?;
                        let data = x.get(from..from.checked_add(n.checked_mul(2)?)?)?;
                        indices += n;
                        if indices > MAX_INDICES {
                            return None;
                        }
                        let end = made.points.len() as u32;
                        made.triangles.extend(rows::<6, _>(data).filter_map(|t| {
                            let t = [0, 2, 4].map(|i| u32::from(u16_at(t, i)) + first);
                            t.iter().all(|&i| i < end).then_some(t)
                        }));
                    }
                    out.push(made);
                    offset += index(i32_at(m, mesh + 52 + 4 * k)).min(MAX_VERTICES);
                }
                base += offset;
            }
        }
        Some(out)
    }
}

/// Baked light of one prop at one level: a colour per vertex, per mesh.
pub fn baked(raw: &[u8], level: usize) -> Vec<Vec<[u8; 3]>> {
    let step = index(i32_at(raw, 12));
    let meshes = usize::try_from(i32_at(raw, 20))
        .unwrap_or(0)
        .min(MAX_MESHES)
        .min(raw.len() / 28);
    let mut left = MAX_VERTICES;
    if i32_at(raw, 0) != 2 || !(step == 4 || step == 12) {
        return Vec::new();
    }
    (0..meshes)
        .map(|i| 40 + 28 * i)
        .filter(|&row| i32_at(raw, row) == level as i32)
        .map(|row| {
            let (n, at) = (index(i32_at(raw, row + 4)), index(i32_at(raw, row + 8)));
            let data = Some(n)
                .filter(|&n| n <= left)
                .and_then(|n| n.checked_mul(step))
                .and_then(|len| raw.get(at..at.checked_add(len)?))
                .unwrap_or_default();
            left -= data.len() / step;
            data.chunks_exact(step)
                .map(|c| {
                    // Three directions are averaged; colours are stored blue first.
                    [2, 1, 0].map(|i| {
                        let sum: u32 = c.iter().skip(i).step_by(4).map(|&v| u32::from(v)).sum();
                        (sum / (step as u32 / 4)) as u8
                    })
                })
                .collect()
        })
        .collect()
}

pub fn has_level(raw: &[u8], level: usize) -> bool {
    let meshes = usize::try_from(i32_at(raw, 20))
        .unwrap_or(0)
        .min(MAX_MESHES)
        .min(raw.len() / 28);
    u8_at(raw, 0) == 2 && (0..meshes).any(|i| i32_at(raw, 40 + 28 * i) == level as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(b: &mut Vec<u8>, at: usize, words: &[i32]) {
        b.resize(b.len().max(at + words.len() * 4), 0);
        for (i, w) in words.iter().enumerate() {
            b[at + i * 4..][..4].copy_from_slice(&w.to_le_bytes());
        }
    }

    /// One triangle, one material, one level.
    fn triangle() -> [Vec<u8>; 3] {
        let mut mdl = b"IDST".to_vec();
        put(&mut mdl, 204, &[1, 500, 1, 600, 1, 1, 640, 1, 260]);
        put(&mut mdl, 260, &[0, 1, 0, 16]);
        put(&mut mdl, 276 + 72, &[1, 148]);
        put(&mut mdl, 424, &[0; 29]);
        put(&mut mdl, 424 + 52, &[3]);
        put(&mut mdl, 500, &[64]);
        put(&mut mdl, 564, &[i32::from_le_bytes(*b"Wood"), 0]);
        put(&mut mdl, 600, &[610]);
        mdl.resize(640, 0);
        mdl[610..616].copy_from_slice(b"props\\");
        put(&mut mdl, 640, &[0]);
        let mut vvd = b"IDSV".to_vec();
        put(&mut vvd, 12, &[1, 3]);
        put(&mut vvd, 48, &[0, 0, 64]);
        for i in 0..3 {
            put(&mut vvd, 64 + 48 * i + 16, &[(i as f32).to_bits() as i32]);
        }
        vvd.resize(64 + 48 * 3, 0);
        let mut vtx = Vec::new();
        put(&mut vtx, 20, &[1, 0, 1, 36]);
        put(&mut vtx, 36, &[1, 8]);
        put(&mut vtx, 44, &[1, 8]);
        put(&mut vtx, 52, &[1, 12, 0]);
        vtx.extend([1i32, 9].iter().flat_map(|v| v.to_le_bytes()));
        vtx.push(0);
        vtx.extend([3i32, 25, 3, 52, 0, 0].iter().flat_map(|v| v.to_le_bytes()));
        vtx.push(0);
        for id in 0..3u8 {
            vtx.extend([0, 0, 0, 0, id, 0, 0, 0, 0]);
        }
        vtx.extend([0, 0, 1, 0, 2, 0]);
        [mdl, vvd, vtx]
    }

    #[test]
    fn reads_a_triangle() {
        let [mdl, vvd, vtx] = triangle();
        let model = Model::parse(mdl, vvd, vtx).unwrap();
        let names: Vec<String> = model.materials(0, 0).collect();
        assert_eq!(names, ["props/wood", "wood"]);
        let [mesh] = model.level(0, &AtomicUsize::new(1000)) else {
            panic!("one mesh")
        };
        assert_eq!(mesh.triangles, [[0, 1, 2]]);
        assert_eq!(mesh.points[2], [2.0, 0.0, 0.0]);
    }

    #[test]
    fn strips_that_share_their_corners_are_limited() {
        // The most groups a mesh may have, all listing the same corners.
        let meshes = |groups: usize, n: usize| {
            let [mdl, vvd, mut vtx] = triangle();
            let start = vtx.len();
            let at = |v: usize| (v as i32).to_le_bytes();
            vtx[64..68].copy_from_slice(&at(groups));
            vtx[68..72].copy_from_slice(&at(start - 64));
            let list = start + groups * 25;
            for i in 0..groups {
                let g = start + i * 25;
                vtx.extend([0, 0, n, list - g, 0, 0].iter().flat_map(|&v| at(v)));
                vtx.push(0);
            }
            vtx.resize(list + n * 2, 0);
            let model = Model::parse(mdl, vvd, vtx).unwrap();
            model.level(0, &AtomicUsize::new(1000)).len()
        };
        assert_eq!(meshes(60, MAX_INDICES / 60), 1);
        assert_eq!(meshes(64, MAX_INDICES / 60), 0);
    }

    #[test]
    fn models_share_one_limit() {
        let left = AtomicUsize::new(150);
        let level = || {
            let [mdl, vvd, vtx] = triangle();
            let model = Model::parse(mdl, vvd, vtx).unwrap();
            model.level(0, &left).len()
        };
        assert_eq!([level(), level()], [1, 0]);
    }

    #[test]
    fn damaged_models_are_survived() {
        let whole = triangle();
        for file in 0..3 {
            for at in 0..whole[file].len() {
                for value in [0, 1, 0xff, 0x7f] {
                    let mut files = whole.clone();
                    files[file][at] = value;
                    let [mdl, vvd, vtx] = files;
                    if let Some(m) = Model::parse(mdl, vvd, vtx) {
                        m.level(0, &AtomicUsize::new(1000));
                        m.materials(0, 0).count();
                    }
                }
                let mut files = whole.clone();
                files[file].truncate(at);
                let [mdl, vvd, vtx] = files;
                if let Some(m) = Model::parse(mdl, vvd, vtx) {
                    m.level(0, &AtomicUsize::new(1000));
                }
            }
        }
    }

    #[test]
    fn baked_light_is_red_first() {
        let mut raw = Vec::new();
        put(&mut raw, 0, &[2, 0, 0, 4, 1, 1]);
        put(&mut raw, 40, &[0, 1, 68]);
        raw.resize(68, 0);
        raw.extend([10, 20, 30, 255]);
        assert_eq!(baked(&raw, 0), [[[30, 20, 10]]]);
        assert!(has_level(&raw, 0) && !has_level(&raw, 1));
        raw.truncate(70);
        assert_eq!(baked(&raw, 0), [[[0u8; 3]; 0]]);
    }
}
