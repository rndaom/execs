//! Reads the game's compiled models: skeleton, meshes, faces and animations.
//! Layouts follow Valve's published `studio.h` and `optimize.h`. Models come
//! from mods too, so every offset is checked and every count is limited.

use std::cell::Cell;
use std::collections::{BTreeMap, HashSet, VecDeque};

use super::files::GameFiles;

const MAX_BONES: usize = 256;
const MAX_RECORDS: usize = 8192;
const MAX_FRAMES: i32 = 3000;
const MAX_CORNERS: usize = 3_000_000;
const MAX_VERTICES: usize = 1_000_000;
const MAX_INCLUDES: usize = 48;
const MAX_MESHES: usize = 1024;
const MAX_TEXTURES: usize = 1024;
const MAX_FOLDERS: usize = 64;
/// Vertices moved by all face shapes of a model together.
const MAX_MOVES: usize = 1_000_000;
/// Of a skeleton's animations together.
const MAX_LIBRARY_BYTES: usize = 512 * 1024 * 1024;
/// Steps through packed frames for one skeleton, a bone of a layer counting as `BONE_STEPS`.
const MAX_STEPS: usize = 200_000_000;
const BONE_STEPS: usize = 16;

const SEQ_DELTA: i32 = 0x4;
const SEQ_POST: i32 = 0x10;
const SEQ_LOCAL: i32 = 0x200;
const SEQ_OVERRIDE: i32 = 0x800;
const LAYER_SPLINE: i32 = 0x40;
const LAYER_NO_BLEND: i32 = 0x200;
const LAYER_LOCAL: i32 = 0x1000;
const LAYER_POSE: i32 = 0x4000;

pub type Vec3 = [f32; 3];
/// x, y, z, w.
pub type Quat = [f32; 4];
/// Three rows of a rotation with the position in the last column.
pub type Mat = [[f32; 4]; 3];

pub fn dot3(a: Vec3, b: Vec3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn normalized(v: Vec3, or: Vec3) -> Vec3 {
    let len = dot3(v, v).sqrt();
    if len > 1e-6 && len.is_finite() {
        v.map(|c| c / len)
    } else {
        or
    }
}

fn lerp3(a: Vec3, b: Vec3, t: f32) -> Vec3 {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}

pub fn quat_dot(a: Quat, b: Quat) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
}

fn quat_normalized(q: Quat) -> Quat {
    let len = quat_dot(q, q).sqrt();
    if len > 1e-6 && len.is_finite() {
        q.map(|c| c / len)
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

fn quat_times(a: Quat, b: Quat) -> Quat {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

fn slerp(a: Quat, b: Quat, t: f32) -> Quat {
    let cos = quat_dot(a, b);
    let b = if cos < 0.0 { b.map(|c| -c) } else { b };
    let cos = cos.abs();
    let (u, v) = if cos > 0.9995 {
        (1.0 - t, t)
    } else {
        let angle = cos.acos();
        let sin = angle.sin();
        (((1.0 - t) * angle).sin() / sin, (t * angle).sin() / sin)
    };
    quat_normalized(std::array::from_fn(|i| a[i] * u + b[i] * v))
}

fn from_euler(r: Vec3) -> Quat {
    let (sr, cr) = (r[0] * 0.5).sin_cos();
    let (sp, cp) = (r[1] * 0.5).sin_cos();
    let (sy, cy) = (r[2] * 0.5).sin_cos();
    [
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    ]
}

pub fn matrix(q: Quat, p: Vec3) -> Mat {
    let [x, y, z, w] = q;
    [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y - w * z),
            2.0 * (x * z + w * y),
            p[0],
        ],
        [
            2.0 * (x * y + w * z),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z - w * x),
            p[1],
        ],
        [
            2.0 * (x * z - w * y),
            2.0 * (y * z + w * x),
            1.0 - 2.0 * (x * x + y * y),
            p[2],
        ],
    ]
}

fn rotation(m: &Mat) -> Quat {
    let trace = m[0][0] + m[1][1] + m[2][2];
    let q = if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        [
            (m[2][1] - m[1][2]) / s,
            (m[0][2] - m[2][0]) / s,
            (m[1][0] - m[0][1]) / s,
            s / 4.0,
        ]
    } else {
        let i = (0..3).fold(0, |i, k| if m[k][k] > m[i][i] { k } else { i });
        let (j, k) = ((i + 1) % 3, (i + 2) % 3);
        let s = (1.0 + m[i][i] - m[j][j] - m[k][k]).max(1e-9).sqrt() * 2.0;
        let mut q = [0.0; 4];
        q[i] = s / 4.0;
        q[j] = (m[j][i] + m[i][j]) / s;
        q[k] = (m[k][i] + m[i][k]) / s;
        q[3] = (m[k][j] - m[j][k]) / s;
        q
    };
    quat_normalized(q)
}

pub fn times(a: &Mat, b: &Mat) -> Mat {
    std::array::from_fn(|r| {
        std::array::from_fn(|c| {
            a[r][0] * b[0][c]
                + a[r][1] * b[1][c]
                + a[r][2] * b[2][c]
                + if c == 3 { a[r][3] } else { 0.0 }
        })
    })
}

pub fn apply(m: &Mat, p: Vec3) -> Vec3 {
    std::array::from_fn(|r| m[r][0] * p[0] + m[r][1] * p[1] + m[r][2] * p[2] + m[r][3])
}

pub fn turn(m: &Mat, v: Vec3) -> Vec3 {
    std::array::from_fn(|r| m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2])
}

/// The way back from a rotation and position.
pub fn inverse(m: &Mat) -> Mat {
    let p = [m[0][3], m[1][3], m[2][3]];
    std::array::from_fn(|r| {
        let axis = [m[0][r], m[1][r], m[2][r]];
        [axis[0], axis[1], axis[2], -dot3(axis, p)]
    })
}

/// The triangle lists a model may come with, best first.
const STRIPS: [&str; 4] = ["dx90.vtx", "dx80.vtx", "sw.vtx", "vtx"];

#[derive(Clone, Copy)]
struct Bytes<'a>(&'a [u8]);

impl Bytes<'_> {
    fn take<const N: usize>(self, at: usize) -> Option<[u8; N]> {
        self.0.get(at..at.checked_add(N)?)?.try_into().ok()
    }
    fn u8(self, at: usize) -> Option<u8> {
        self.0.get(at).copied()
    }
    fn i16(self, at: usize) -> Option<i16> {
        self.take(at).map(i16::from_le_bytes)
    }
    fn u16(self, at: usize) -> Option<u16> {
        self.take(at).map(u16::from_le_bytes)
    }
    fn i32(self, at: usize) -> Option<i32> {
        self.take(at).map(i32::from_le_bytes)
    }
    fn count(self, at: usize) -> Option<usize> {
        usize::try_from(self.i32(at)?).ok()
    }
    fn f32(self, at: usize) -> Option<f32> {
        let v = self.take(at).map(f32::from_le_bytes)?;
        Some(if v.is_finite() { v } else { 0.0 })
    }
    fn floats<const N: usize>(self, at: usize) -> Option<[f32; N]> {
        let mut out = [0.0; N];
        for (i, v) in out.iter_mut().enumerate() {
            *v = self.f32(at.checked_add(i * 4)?)?;
        }
        Some(out)
    }
    /// Follows an offset stored at `field`, counted from `base`.
    fn follow(self, base: usize, field: usize) -> Option<usize> {
        base.checked_add_signed(isize::try_from(self.i32(base.checked_add(field)?)?).ok()?)
    }
    /// A count and where its records start.
    fn list(self, base: usize, field: usize) -> Option<(usize, usize)> {
        let count = self.count(base.checked_add(field)?)?;
        Some((count.min(MAX_RECORDS), self.follow(base, field + 4)?))
    }
    fn text(self, at: usize) -> Option<String> {
        let rest = self.0.get(at..)?;
        let len = rest.iter().take(512).position(|&c| c == 0)?;
        Some(String::from_utf8_lossy(&rest[..len]).into_owned())
    }
    fn name(self, base: usize, field: usize) -> Option<String> {
        self.text(self.follow(base, field)?)
    }
    fn matrix(self, at: usize) -> Option<Mat> {
        Some([
            self.floats(at)?,
            self.floats(at + 16)?,
            self.floats(at + 32)?,
        ])
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Joint {
    pub q: Quat,
    pub p: Vec3,
}

const STILL: Joint = Joint {
    q: [0.0, 0.0, 0.0, 1.0],
    p: [0.0; 3],
};

#[derive(Debug, Clone)]
struct Trigger {
    /// Inverse of how far the control may be from `when`.
    tolerance: f32,
    when: Quat,
    then: Joint,
}

/// A bone the engine works out from another one, such as a forearm twist.
#[derive(Debug, Clone)]
struct Helper {
    control: usize,
    triggers: Vec<Trigger>,
}

#[derive(Debug, Clone)]
pub struct Bone {
    pub name: String,
    pub parent: Option<usize>,
    pub at: Joint,
    rot: Vec3,
    pos_scale: Vec3,
    rot_scale: Vec3,
    /// From the model's rest pose to this bone.
    pub to_bone: Mat,
    helper: Option<Helper>,
}

#[derive(Debug, Clone)]
pub struct Sequence {
    /// Lowercase.
    pub name: String,
    /// Uppercase.
    pub activity: String,
    flags: i32,
    at: usize,
}

#[derive(Debug, Clone)]
pub struct Attachment {
    /// Lowercase.
    pub name: String,
    pub bone: usize,
    pub at: Vec3,
}

#[derive(Debug, Clone, Copy)]
pub struct Eyeball {
    pub bone: usize,
    pub center: Vec3,
    pub up: Vec3,
    pub forward: Vec3,
    pub iris: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct Vertex {
    pub pos: Vec3,
    pub normal: Vec3,
    pub uv: [f32; 2],
    pub tangent: [f32; 4],
    pub bones: [u8; 4],
    pub weights: [f32; 4],
}

/// The vertices a face shape moves, and how far.
pub type Moves = Vec<(u32, Vec3)>;

#[derive(Debug, Clone)]
pub struct Mesh {
    /// Column of the skin table.
    pub material: usize,
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub eye: Option<Eyeball>,
    pub shapes: Vec<(String, Moves)>,
}

pub struct Model {
    pub path: String,
    bytes: Vec<u8>,
    /// Longer animations may sit in a file of their own.
    blocks: Vec<u8>,
    pub bones: Vec<Bone>,
    pub sequences: Vec<Sequence>,
    includes: Vec<String>,
    pub attachments: Vec<Attachment>,
    textures: Vec<String>,
    folders: Vec<String>,
    /// Rows are looks, columns are materials.
    skins: Vec<Vec<u16>>,
}

fn read_helper(b: Bytes, bone: usize, count: usize) -> Option<Helper> {
    if b.i32(bone + 164)? != 2 {
        return None;
    }
    let at = b.follow(bone, 168)?;
    let control = b.count(at)?;
    let (triggers, from) = b.list(at, 4)?;
    let triggers = (0..triggers.min(32))
        .map(|i| {
            let q = from.checked_add(i * 48)?;
            Some(Trigger {
                tolerance: b.f32(q)?,
                when: b.floats(q + 4)?,
                then: Joint {
                    p: b.floats(q + 20)?,
                    q: quat_normalized(b.floats(q + 32)?),
                },
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (!triggers.is_empty() && control < count).then_some(Helper { control, triggers })
}

fn read_bones(b: Bytes) -> Option<Vec<Bone>> {
    let count = b.count(156)?;
    if count > MAX_BONES {
        return None;
    }
    let from = b.follow(0, 160)?;
    (0..count)
        .map(|i| {
            let q = from.checked_add(i * 216)?;
            Some(Bone {
                name: b.name(q, 0)?,
                parent: usize::try_from(b.i32(q + 4)?).ok().filter(|&p| p < i),
                at: Joint {
                    q: quat_normalized(b.floats(q + 44)?),
                    p: b.floats(q + 32)?,
                },
                rot: b.floats(q + 60)?,
                pos_scale: b.floats(q + 72)?,
                rot_scale: b.floats(q + 84)?,
                to_bone: b.matrix(q + 96)?,
                helper: read_helper(b, q, count),
            })
        })
        .collect()
}

/// Resolves `a/../b`: models may climb out of their material folder.
fn folded(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts.join("/").to_lowercase()
}

fn parse(path: &str, bytes: &[u8]) -> Option<Model> {
    let b = Bytes(bytes);
    if bytes.get(..4)? != b"IDST" || !(44..=49).contains(&b.i32(4)?) {
        return None;
    }
    let bones = read_bones(b)?;
    let (count, from) = b.list(0, 188)?;
    let sequences = (0..count)
        .map_while(|i| {
            let q = from.checked_add(i * 212)?;
            Some(Sequence {
                name: b.name(q, 4)?.to_lowercase(),
                activity: b.name(q, 8)?.to_uppercase(),
                flags: b.i32(q + 12)?,
                at: q,
            })
        })
        .collect();
    let (count, from) = b.list(0, 204)?;
    let textures = (0..count.min(MAX_TEXTURES))
        .map_while(|i| b.name(from.checked_add(i * 64)?, 0))
        .collect();
    let (count, from) = b.list(0, 212)?;
    let folders = (0..count.min(MAX_FOLDERS))
        .map_while(|i| b.text(b.count(from.checked_add(i * 4)?)?))
        .collect();
    let columns = b.count(220)?.min(MAX_RECORDS);
    let (rows, from) = b.list(0, 224)?;
    let skins = (0..rows.min(256))
        .map_while(|row| {
            (0..columns)
                .map(|c| b.u16(from.checked_add((row * columns + c) * 2)?))
                .collect()
        })
        .collect();
    let (count, from) = b.list(0, 240)?;
    let attachments = (0..count)
        .map_while(|i| {
            let q = from.checked_add(i * 92)?;
            let m = b.matrix(q + 12)?;
            Some(Attachment {
                name: b.name(q, 0)?.to_lowercase(),
                bone: b.count(q + 8).filter(|&n| n < bones.len())?,
                at: [m[0][3], m[1][3], m[2][3]],
            })
        })
        .collect();
    let (count, from) = b.list(0, 336)?;
    let includes = (0..count)
        .map_while(|i| b.name(from.checked_add(i * 8)?, 4))
        .map(|p| folded(&p))
        .collect();
    Some(Model {
        path: path.to_string(),
        bytes: Vec::new(),
        blocks: Vec::new(),
        bones,
        sequences,
        includes,
        attachments,
        textures,
        folders,
        skins,
    })
}

impl Model {
    pub fn open(files: &GameFiles, path: &str) -> Result<Self, String> {
        let bytes = files
            .read(path)
            .ok_or_else(|| format!("{path} is missing."))?;
        let mut model = parse(path, &bytes).ok_or_else(|| format!("{path} could not be read."))?;
        let b = Bytes(&bytes);
        if b.i32(352).is_some_and(|n| n > 0) {
            if let Some(name) = b.count(348).and_then(|at| b.text(at)) {
                model.blocks = files.read(&folded(&name)).unwrap_or_default();
            }
        }
        model.bytes = bytes;
        Ok(model)
    }

    /// Whether a pack's version of this model belongs to other vertex files than
    /// the ones it meets. The game refuses to draw such a pair.
    pub fn is_outdated(&self, files: &GameFiles) -> bool {
        let stem = self.path.strip_suffix(".mdl").unwrap_or(&self.path);
        let sum = Bytes(&self.bytes).i32(8);
        let mut packed = files.pack_of(&self.path).is_some();
        let mut read = |end: &str| {
            let path = format!("{stem}.{end}");
            let bytes = files.read(&path)?;
            packed |= files.pack_of(&path).is_some();
            Some(bytes)
        };
        let vertices = read("vvd").is_some_and(|v| Bytes(&v).i32(8) != sum);
        let strips: Vec<bool> = STRIPS
            .iter()
            .filter_map(|end| Some(Bytes(&read(end)?).i32(16) != sum))
            .collect();
        packed && (vertices || (!strips.is_empty() && strips.iter().all(|&s| s)))
    }

    pub fn bone(&self, name: &str) -> Option<usize> {
        self.bones
            .iter()
            .position(|b| b.name.eq_ignore_ascii_case(name))
    }

    /// The material in a skin column, without `materials/` and `.vmt`.
    pub fn material(&self, files: &GameFiles, column: usize, skin: usize) -> String {
        let row = self.skins.get(skin).or(self.skins.first());
        let index = row
            .and_then(|r| r.get(column))
            .map_or(column, |&i| i.into());
        let Some(texture) = self.textures.get(index) else {
            return String::new();
        };
        self.folders
            .iter()
            .map(|folder| folded(&format!("{folder}/{texture}")))
            .find(|name| files.exists(&format!("materials/{name}.vmt")))
            .unwrap_or_else(|| folded(texture))
    }

    /// Each body group with how many pieces it can show.
    pub fn groups(&self) -> Vec<(String, usize)> {
        let b = Bytes(&self.bytes);
        let Some((count, from)) = b.list(0, 232) else {
            return Vec::new();
        };
        (0..count.min(64))
            .map_while(|i| {
                let q = from.checked_add(i * 16)?;
                Some((b.name(q, 0)?.to_lowercase(), b.count(q + 4)?))
            })
            .collect()
    }

    /// The most detailed meshes. `picks` chooses a piece for the body groups it
    /// names (lowercase); the others show their first.
    pub fn meshes(
        &self,
        files: &GameFiles,
        picks: &BTreeMap<String, usize>,
        wants_shape: &dyn Fn(&str) -> bool,
    ) -> Result<Vec<Mesh>, String> {
        let stem = self.path.strip_suffix(".mdl").unwrap_or(&self.path);
        let sum = Bytes(&self.bytes).i32(8);
        let vertices = files
            .read(&format!("{stem}.vvd"))
            .ok_or_else(|| format!("{stem}.vvd is missing."))?;
        // A mod may bring only some of these; the one made with this model wins.
        let mut strips: Vec<Vec<u8>> = STRIPS
            .iter()
            .filter_map(|end| files.read(&format!("{stem}.{end}")))
            .collect();
        if let Some(i) = strips.iter().position(|s| Bytes(s).i32(16) == sum) {
            strips.swap(0, i);
        }
        let strips = strips
            .first()
            .ok_or_else(|| format!("{stem}.dx90.vtx is missing."))?;
        // Files that hold only animations may do without bones, but whatever is drawn
        // hangs from one.
        if self.bones.is_empty() {
            return Err(format!("{stem} has no bones."));
        }
        let all = read_vertices(Bytes(&vertices))
            .ok_or_else(|| format!("{stem}.vvd could not be read."))?;
        self.read_meshes(Bytes(strips), &all, picks, wants_shape)
            .ok_or_else(|| format!("{stem} has damaged meshes."))
    }

    fn read_meshes(
        &self,
        x: Bytes,
        all: &[Vertex],
        picks: &BTreeMap<String, usize>,
        wants_shape: &dyn Fn(&str) -> bool,
    ) -> Option<Vec<Mesh>> {
        let b = Bytes(&self.bytes);
        let wide = b.i32(4)? >= 49;
        let from = b.follow(0, 236)?;
        let strip_parts = x.count(32)?;
        let mut out = Vec::new();
        let mut budget = MAX_CORNERS;
        let mut moves = MAX_MOVES;
        for (part, (name, pieces)) in self.groups().into_iter().enumerate() {
            if pieces == 0 {
                continue;
            }
            let q = from.checked_add(part * 16)?;
            let piece = picks.get(&name).copied().unwrap_or(0).min(pieces - 1);
            let model = b.follow(q, 12)?.checked_add(piece.checked_mul(148)?)?;
            let strip_part = strip_parts.checked_add(part * 8)?;
            let strip_model = x.follow(strip_part, 4)?.checked_add(piece * 8)?;
            let strip_level = x.follow(strip_model, 4)?;
            let strip_meshes = x.follow(strip_level, 4)?;
            let (meshes, first) = b.list(model, 72)?;
            let start = b.count(model + 84)? / 48;
            for i in 0..meshes.min(MAX_MESHES - out.len()) {
                let m = first.checked_add(i * 116)?;
                let base = start.checked_add(b.count(m + 12)?)?;
                let own = all.get(base..base.checked_add(b.count(m + 8)?)?)?;
                let corners = corners(x, strip_meshes.checked_add(i * 9)?, wide, &mut budget)?;
                if corners.is_empty() {
                    continue;
                }
                let eye = (b.i32(m + 24)? == 1)
                    .then(|| self.eyeball(model, b.count(m + 28)?))
                    .flatten();
                // Keep only the vertices this level of detail draws.
                let mut order = vec![u32::MAX; own.len().min(usize::from(u16::MAX) + 1)];
                let mut vertices = Vec::new();
                let mut indices = Vec::with_capacity(corners.len());
                for corner in corners {
                    let slot = order.get_mut(usize::from(corner))?;
                    if *slot == u32::MAX {
                        *slot = vertices.len() as u32;
                        vertices.push(own[usize::from(corner)]);
                    }
                    indices.push(*slot);
                }
                out.push(Mesh {
                    material: b.count(m)?,
                    vertices,
                    indices,
                    eye,
                    shapes: self
                        .shapes(m, &order, wants_shape, &mut moves)
                        .unwrap_or_default(),
                });
            }
        }
        Some(out)
    }

    fn eyeball(&self, model: usize, index: usize) -> Option<Eyeball> {
        let b = Bytes(&self.bytes);
        let (count, from) = b.list(model, 100)?;
        let q = from.checked_add((index < count).then_some(index)? * 172)?;
        Some(Eyeball {
            bone: b.count(q + 4).filter(|&n| n < self.bones.len())?,
            center: b.floats(q + 8)?,
            up: b.floats(q + 28)?,
            forward: b.floats(q + 40)?,
            iris: b.f32(q + 60)?,
        })
    }

    fn shapes(
        &self,
        mesh: usize,
        order: &[u32],
        wants: &dyn Fn(&str) -> bool,
        budget: &mut usize,
    ) -> Option<Vec<(String, Moves)>> {
        let b = Bytes(&self.bytes);
        let (count, from) = b.list(mesh, 16)?;
        let (names, name_from) = b.list(0, 260)?;
        let fixed = b.i32(152)? & 0x20_0000 != 0;
        let scale = if fixed { b.f32(392)? } else { 1.0 };
        let count = count.min(512);
        *budget = budget.checked_sub(count)?;
        let mut out = Vec::new();
        for i in 0..count {
            let q = from.checked_add(i * 60)?;
            let index = b.count(q).filter(|&n| n < names)?;
            let name = b.name(name_from.checked_add(index * 4)?, 0)?;
            if !wants(&name) {
                continue;
            }
            let at = b.follow(q, 24)?;
            let step = if b.u8(q + 32)? == 1 { 18 } else { 16 };
            let mut moves = Vec::new();
            let count = b.count(q + 20)?.min(order.len());
            *budget = budget.checked_sub(count)?;
            for k in 0..count {
                let r = at.checked_add(k * step)?;
                let mut delta = [0.0; 3];
                for (axis, v) in delta.iter_mut().enumerate() {
                    *v = if fixed {
                        f32::from(b.i16(r + 4 + axis * 2)?) * scale
                    } else {
                        half(b.u16(r + 4 + axis * 2)?)
                    };
                }
                match order.get(usize::from(b.u16(r)?)) {
                    Some(&to) if to != u32::MAX => moves.push((to, delta)),
                    _ => {}
                }
            }
            out.push((name, moves));
        }
        Some(out)
    }

    /// The animation a sequence shows with every control in the middle.
    fn animation(&self, sequence: &Sequence) -> Option<usize> {
        let b = Bytes(&self.bytes);
        let q = sequence.at;
        let cell = |axis: usize| -> Option<(usize, usize)> {
            let count = b.count(q + 68 + axis * 4)?.clamp(1, 64);
            let (from, to) = (b.f32(q + 84 + axis * 4)?, b.f32(q + 92 + axis * 4)?);
            let at = if (to - from).abs() > 1e-6 {
                (-from / (to - from)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            Some(((at * (count - 1) as f32).round() as usize, count))
        };
        let ((x, across), (y, _)) = (cell(0)?, cell(1)?);
        let index = b.i16(b.follow(q, 60)?.checked_add((y * across + x) * 2)?)?;
        let (count, from) = b.list(0, 180)?;
        let index = usize::try_from(index).ok().filter(|&i| i < count)?;
        from.checked_add(index * 100)
    }

    /// Frames, and frames per second.
    fn length(&self, sequence: &Sequence) -> (i32, f32) {
        let b = Bytes(&self.bytes);
        let read = || {
            let a = self.animation(sequence)?;
            Some((b.i32(a + 16)?, b.f32(a + 8)?))
        };
        let (frames, fps) = read().unwrap_or((1, 30.0));
        let fps = if (0.1..=1000.0).contains(&fps) {
            fps
        } else {
            30.0
        };
        (frames.clamp(1, MAX_FRAMES), fps)
    }
}

fn read_vertices(v: Bytes) -> Option<Vec<Vertex>> {
    if v.0.get(..4)? != b"IDSV" {
        return None;
    }
    let count = v.count(16)?.min(MAX_VERTICES);
    let (fixes, fix_at) = (v.count(48)?, v.count(52)?);
    let (at, tangents) = (v.count(56)?, v.count(60)?);
    let read = |i: usize| -> Option<Vertex> {
        let q = at.checked_add(i.checked_mul(48)?)?;
        let used = usize::from(v.u8(q.checked_add(15)?)?);
        let mut weights: [f32; 4] = [0.0; 4];
        let mut bones = [0; 4];
        for k in 0..used.min(3) {
            weights[k] = v.f32(q + k * 4)?.max(0.0);
            if weights[k] > 0.0 {
                bones[k] = v.u8(q + 12 + k)?;
            }
        }
        let sum: f32 = weights.iter().sum();
        if sum > 1e-6 {
            weights = weights.map(|w| w / sum);
        } else {
            weights = [1.0, 0.0, 0.0, 0.0];
        }
        let t: [f32; 4] = tangents
            .checked_add(i * 16)
            .filter(|_| tangents > at)
            .and_then(|t| v.floats(t))
            .unwrap_or([1.0, 0.0, 0.0, 1.0]);
        let side = normalized([t[0], t[1], t[2]], [1.0, 0.0, 0.0]);
        Some(Vertex {
            pos: v.floats(q + 16)?,
            normal: normalized(v.floats(q + 28)?, [0.0, 0.0, 1.0]),
            uv: v.floats(q + 40)?,
            tangent: [
                side[0],
                side[1],
                side[2],
                if t[3] < 0.0 { -1.0 } else { 1.0 },
            ],
            bones,
            weights,
        })
    };
    if fixes == 0 {
        return (0..count).map(read).collect();
    }
    let mut out = Vec::new();
    for i in 0..fixes.min(MAX_RECORDS) {
        let q = fix_at.checked_add(i * 12)?;
        let (from, len) = (v.count(q + 4)?, v.count(q + 8)?);
        if out.len().checked_add(len)? > MAX_VERTICES {
            return None;
        }
        for k in from..from.checked_add(len)? {
            out.push(read(k)?);
        }
    }
    Some(out)
}

/// Every triangle corner of one mesh, as numbers into the mesh's own vertices.
fn corners(x: Bytes, mesh: usize, wide: bool, budget: &mut usize) -> Option<Vec<u16>> {
    let (groups, from) = x.list(mesh, 0)?;
    let fits = |step: usize| {
        (0..groups).all(|i| {
            from.checked_add(i * step).is_some_and(|q| {
                [0, 8, 16].iter().all(|&field| {
                    x.list(q, field)
                        .is_some_and(|(n, at)| at.saturating_add(n) <= x.0.len())
                })
            })
        })
    };
    // Later compilers added two fields to every group and strip.
    let (step, strip_step) = if wide && fits(33) { (33, 35) } else { (25, 27) };
    let mut out = Vec::new();
    for i in 0..groups {
        let q = from.checked_add(i * step)?;
        let (vertices, vertex_at) = (x.count(q)?, x.follow(q, 4)?);
        let (indices, index_at) = (x.count(q + 8)?, x.follow(q, 12)?);
        *budget = budget.checked_sub(indices.checked_add(1)?)?;
        let corner = |k: usize| -> Option<u16> {
            let v = usize::from(x.u16(index_at.checked_add(k * 2)?)?);
            x.u16(vertex_at.checked_add((v < vertices).then_some(v)? * 9 + 4)?)
        };
        // The game winds triangles the other way round.
        let triangle = |a: usize, b: usize, c: usize| Some([corner(c)?, corner(b)?, corner(a)?]);
        let (strips, strip_at) = x.list(q, 16)?;
        *budget = budget.checked_sub(strips)?;
        let mut runs = Vec::new();
        for s in 0..strips {
            let r = strip_at.checked_add(s * strip_step)?;
            runs.push((x.count(r)?, x.count(r + 4)?, x.u8(r + 18)? & 2 != 0));
        }
        if !runs.iter().any(|r| r.2) {
            runs = vec![(indices, 0, false)];
        }
        for (count, first, is_strip) in runs {
            if first.checked_add(count)? > indices {
                return None;
            }
            *budget = budget.checked_sub(count.checked_mul(3)?)?;
            if is_strip {
                for t in 0..count.saturating_sub(2) {
                    let odd = t % 2;
                    out.extend(triangle(
                        first + t,
                        first + t + 1 + odd,
                        first + t + 2 - odd,
                    )?);
                }
            } else {
                for t in (0..count / 3).map(|t| first + t * 3) {
                    out.extend(triangle(t, t + 1, t + 2)?);
                }
            }
        }
    }
    Some(out)
}

fn half(v: u16) -> f32 {
    let sign = if v >> 15 != 0 { -1.0 } else { 1.0 };
    let (e, m) = (i32::from(v >> 10 & 31), f32::from(v & 1023) / 1024.0);
    sign * match e {
        0 => m * 2f32.powi(-14),
        31 => 65504.0,
        _ => (1.0 + m) * 2f32.powi(e - 15),
    }
}

/// One run-length packed animation channel. Every run it passes takes one off `left`.
fn channel(b: Bytes, base: usize, field: usize, frame: i32, left: &Cell<usize>) -> Option<f32> {
    let offset = usize::try_from(b.i16(field)?).ok()?;
    if offset == 0 {
        return Some(0.0);
    }
    let mut at = base.checked_add(offset)?;
    let mut frame = usize::try_from(frame).ok()?;
    loop {
        left.set(left.get().checked_sub(1)?);
        let (valid, total) = (usize::from(b.u8(at)?), usize::from(b.u8(at + 1)?));
        if total == 0 {
            return Some(0.0);
        }
        if frame < total {
            let k = if valid > frame { frame + 1 } else { valid };
            return Some(f32::from(b.i16(at + k * 2)?));
        }
        frame -= total;
        at += (valid + 1) * 2;
    }
}

fn channels(b: Bytes, at: usize, frame: i32, left: &Cell<usize>) -> Option<Vec3> {
    Some([
        channel(b, at, at, frame, left)?,
        channel(b, at, at + 2, frame, left)?,
        channel(b, at, at + 4, frame, left)?,
    ])
}

/// A turn packed into 6 or 8 bytes, and which of the two it was.
fn packed_turn(b: Bytes, at: usize, small: bool) -> Option<(Quat, usize)> {
    let (v, negative, size) = if small {
        let (x, y, z) = (b.u16(at)?, b.u16(at + 2)?, b.u16(at + 4)?);
        let v = [
            (f32::from(x) - 32768.0) / 32768.0,
            (f32::from(y) - 32768.0) / 32768.0,
            (f32::from(z & 0x7fff) - 16384.0) / 16384.0,
        ];
        (v, z >> 15 != 0, 6)
    } else {
        let v = u64::from_le_bytes(b.take(at)?);
        let part = |shift: u32| ((v >> shift & 0x1f_ffff) as f32 - 1_048_576.0) / 1_048_576.5;
        ([part(0), part(21), part(42)], v >> 63 != 0, 8)
    };
    let w = (1.0 - dot3(v, v)).max(0.0).sqrt();
    let q = [v[0], v[1], v[2], if negative { -w } else { w }];
    Some((quat_normalized(q), size))
}

impl Model {
    /// One frame of an animation, for this model's own bones.
    fn frame(&self, animation: usize, frame: i32, delta: bool, left: &Cell<usize>) -> Vec<Joint> {
        let mut out: Vec<Joint> = if delta {
            vec![STILL; self.bones.len()]
        } else {
            self.bones.iter().map(|b| b.at).collect()
        };
        // Damaged data leaves the remaining bones at rest.
        let _ = self.read_frame(animation, frame, &mut out, left);
        let _ = self.regroup(animation, frame, &mut out, left);
        out
    }

    fn read_frame(
        &self,
        animation: usize,
        frame: i32,
        out: &mut [Joint],
        left: &Cell<usize>,
    ) -> Option<()> {
        let b = Bytes(&self.bytes);
        let frames = b.i32(animation + 16)?.clamp(1, MAX_FRAMES);
        let mut frame = frame.clamp(0, frames - 1);
        let (mut block, mut offset) = (b.count(animation + 52)?, b.i32(animation + 56)?);
        let every = b.i32(animation + 84)?;
        if every > 0 {
            let section = if frames > every && frame == frames - 1 {
                frame = 0;
                frames / every + 1
            } else {
                let section = frame / every;
                frame -= section * every;
                section
            };
            let q = b
                .follow(animation, 80)?
                .checked_add(usize::try_from(section).ok()? * 8)?;
            (block, offset) = (b.count(q)?, b.i32(q + 4)?);
        }
        let offset = isize::try_from(offset).ok()?;
        let (b, mut p) = if block == 0 {
            (b, animation.checked_add_signed(offset)?)
        } else {
            let start = b.count(b.count(356)?.checked_add(block.checked_mul(8)?)?)?;
            (Bytes(&self.blocks), start.checked_add_signed(offset)?)
        };
        for _ in 0..self.bones.len() {
            let (index, flags) = (usize::from(b.u8(p)?), b.u8(p.checked_add(1)?)?);
            let next = usize::from(b.u16(p + 2)?);
            let Some(bone) = self.bones.get(index).filter(|_| index != 255) else {
                break;
            };
            let delta = flags & 16 != 0;
            let mut d = p + 4;
            let mut joint = if delta { STILL } else { bone.at };
            if flags & 0x22 != 0 {
                let (q, size) = packed_turn(b, d, flags & 2 != 0)?;
                joint.q = q;
                d += size;
            } else if flags & 8 != 0 {
                let mut r = channels(b, d, frame, left)?;
                for (axis, v) in r.iter_mut().enumerate() {
                    *v *= bone.rot_scale[axis];
                    if !delta {
                        *v += bone.rot[axis];
                    }
                }
                joint.q = from_euler(r);
                d += 6;
            }
            if flags & 1 != 0 {
                joint.p = [half(b.u16(d)?), half(b.u16(d + 2)?), half(b.u16(d + 4)?)];
            } else if flags & 4 != 0 {
                let v = channels(b, d, frame, left)?;
                for axis in 0..3 {
                    joint.p[axis] += v[axis] * bone.pos_scale[axis];
                }
            }
            out[index] = joint;
            if next == 0 {
                break;
            }
            p += next;
        }
        Some(())
    }

    fn world(&self, joints: &[Joint], bone: usize) -> Mat {
        let mut m = matrix(joints[bone].q, joints[bone].p);
        let mut at = bone;
        while let Some(parent) = self.bones[at].parent {
            m = times(&matrix(joints[parent].q, joints[parent].p), &m);
            at = parent;
        }
        m
    }

    /// Bones that follow another parent for part of an animation, such as a
    /// weapon changing hands.
    fn regroup(
        &self,
        animation: usize,
        frame: i32,
        out: &mut [Joint],
        left: &Cell<usize>,
    ) -> Option<()> {
        let b = Bytes(&self.bytes);
        let (count, from) = b.list(animation, 72)?;
        let last = b.i32(animation + 16)?.clamp(1, MAX_FRAMES) - 1;
        for i in 0..count.min(32) {
            let q = from.checked_add(i * 48)?;
            let bone = b.count(q).filter(|&n| n < out.len())?;
            let parent = b.count(q + 4).filter(|&n| n < out.len());
            let [start, peak, tail, end] = b.floats(q + 8)?;
            let mut at = frame as f32 / last.max(1) as f32;
            if end > 1.0 && at < start {
                at += 1.0;
            }
            let weight = ramp(at, start, peak, tail, end);
            if weight <= 0.0 {
                continue;
            }
            let data = b.follow(q, 28)?;
            let scale: [f32; 6] = b.floats(data)?;
            let frame = frame.saturating_sub(b.i32(q + 24)?).max(0);
            let mut v = [0.0; 6];
            for (axis, value) in v.iter_mut().enumerate() {
                *value = channel(b, data, data + 24 + axis * 2, frame, left)? * scale[axis];
            }
            let mut to = matrix(from_euler([v[3], v[4], v[5]]), [v[0], v[1], v[2]]);
            if let Some(parent) = parent {
                to = times(&self.world(out, parent), &to);
            }
            if let Some(parent) = self.bones[bone].parent {
                to = times(&inverse(&self.world(out, parent)), &to);
            }
            out[bone] = Joint {
                q: slerp(out[bone].q, rotation(&to), weight),
                p: lerp3(out[bone].p, [to[0][3], to[1][3], to[2][3]], weight),
            };
        }
        Some(())
    }
}

/// Rises from `start` to `peak`, holds until `tail`, and falls to `end`.
fn ramp(at: f32, start: f32, peak: f32, tail: f32, end: f32) -> f32 {
    if start == end {
        1.0
    } else if at < start || at > end {
        0.0
    } else if at < peak && peak > start {
        (at - start) / (peak - start)
    } else if at > tail && end > tail {
        (end - at) / (end - tail)
    } else {
        1.0
    }
}

/// The animations a skeleton can play: its model's own, then those of the files
/// it includes. Included files are opened only once something in them is needed.
pub struct Library<'a> {
    files: &'a GameFiles,
    /// Lowercase bone names of the skeleton being posed.
    names: Vec<String>,
    open: Vec<(Model, Vec<Option<usize>>)>,
    waiting: VecDeque<String>,
    seen: HashSet<String>,
    /// Bytes that may still be opened.
    room: usize,
    left: Cell<usize>,
}

/// A sequence inside a `Library`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    model: usize,
    sequence: usize,
}

impl<'a> Library<'a> {
    /// `more` are models to look in once the skeleton's own have nothing.
    pub fn new(files: &'a GameFiles, skeleton: &Model, more: &[String]) -> Self {
        let mut library = Self {
            files,
            names: skeleton
                .bones
                .iter()
                .map(|b| b.name.to_lowercase())
                .collect(),
            open: Vec::new(),
            waiting: VecDeque::new(),
            seen: HashSet::new(),
            room: MAX_LIBRARY_BYTES,
            left: Cell::new(MAX_STEPS),
        };
        library.wait_for(&skeleton.path);
        for path in more {
            library.wait_for(path);
        }
        library
    }

    fn wait_for(&mut self, path: &str) {
        if self.seen.len() < MAX_INCLUDES && self.seen.insert(path.to_lowercase()) {
            self.waiting.push_back(path.to_string());
        }
    }

    fn open_next(&mut self) -> bool {
        let Some(path) = self.waiting.pop_front() else {
            return false;
        };
        let opened = Model::open(self.files, &path).ok().and_then(|model| {
            let room = self
                .room
                .checked_sub(model.bytes.len() + model.blocks.len())?;
            Some((model, room))
        });
        if let Some((model, room)) = opened {
            self.room = room;
            let later = std::mem::take(&mut self.waiting);
            for include in &model.includes {
                self.wait_for(include);
            }
            self.waiting.extend(later);
            let map = model
                .bones
                .iter()
                .map(|b| {
                    let name = b.name.to_lowercase();
                    self.names.iter().position(|n| *n == name)
                })
                .collect();
            self.open.push((model, map));
        }
        true
    }

    pub fn find(&mut self, wanted: impl Fn(&Sequence) -> bool) -> Option<Found> {
        for model in 0.. {
            while model >= self.open.len() {
                if !self.open_next() {
                    return None;
                }
            }
            let hit = self.open[model].0.sequences.iter().position(|s| {
                // Placeholders stand in for what an included file supplies.
                s.flags & SEQ_OVERRIDE == 0 && wanted(s)
            });
            if let Some(sequence) = hit {
                return Some(Found { model, sequence });
            }
        }
        None
    }

    pub fn sequence(&self, found: Found) -> &Sequence {
        &self.open[found.model].0.sequences[found.sequence]
    }

    /// Frames, and frames per second.
    pub fn length(&self, found: Found) -> (i32, f32) {
        self.open[found.model].0.length(self.sequence(found))
    }

    /// How long a sequence takes to blend in and out, in seconds.
    pub fn fades(&self, found: Found) -> (f32, f32) {
        let b = Bytes(&self.open[found.model].0.bytes);
        let at = self.sequence(found).at;
        let read = |field| b.f32(at + field).unwrap_or(0.0).clamp(0.0, 2.0);
        (read(104), read(108))
    }

    /// Lays a sequence over a pose. `cycle` runs from 0 to 1.
    pub fn add(&self, pose: &mut [Joint], found: Found, cycle: f32, weight: f32) {
        self.layer(pose, found, cycle.clamp(0.0, 1.0), weight, 0);
    }

    fn layer(&self, pose: &mut [Joint], found: Found, cycle: f32, weight: f32, depth: usize) {
        let (model, map) = &self.open[found.model];
        // Layers may have layers of their own, so there can be thousands to a frame.
        let cost = (model.bones.len() + pose.len()) * BONE_STEPS;
        let Some(left) = self.left.get().checked_sub(cost) else {
            return;
        };
        self.left.set(left);
        let sequence = &model.sequences[found.sequence];
        let b = Bytes(&model.bytes);
        let delta = sequence.flags & SEQ_DELTA != 0;
        if let Some(animation) = model.animation(sequence) {
            let at = cycle * (model.length(sequence).0 - 1) as f32;
            let part = at.fract();
            let mut own = model.frame(animation, at as i32, delta, &self.left);
            if part > 1e-3 {
                let next = model.frame(animation, at as i32 + 1, delta, &self.left);
                for (a, b) in own.iter_mut().zip(next) {
                    *a = Joint {
                        q: slerp(a.q, b.q, part),
                        p: lerp3(a.p, b.p, part),
                    };
                }
            }
            if sequence.flags & SEQ_LOCAL != 0 {
                let mut inner = pose.to_vec();
                for (joint, to) in own.iter().zip(map) {
                    if let Some(to) = to {
                        inner[*to] = *joint;
                    }
                }
                self.layers(&mut inner, found, cycle, 1.0, depth, true);
                for (joint, to) in own.iter_mut().zip(map) {
                    if let Some(to) = to {
                        *joint = inner[*to];
                    }
                }
            }
            let shares = b.follow(sequence.at, 156);
            for (i, joint) in own.iter().enumerate() {
                let share = shares.and_then(|w| b.f32(w.checked_add(i * 4)?));
                let s = (weight * share.unwrap_or(1.0)).min(1.0);
                let Some(to) = map[i].filter(|_| s > 0.0) else {
                    continue;
                };
                let at = &mut pose[to];
                if delta {
                    let q = slerp(STILL.q, joint.q, s);
                    at.q = quat_normalized(if sequence.flags & SEQ_POST != 0 {
                        quat_times(at.q, q)
                    } else {
                        quat_times(q, at.q)
                    });
                    for axis in 0..3 {
                        at.p[axis] += joint.p[axis] * s;
                    }
                } else {
                    at.q = slerp(at.q, joint.q, s);
                    at.p = lerp3(at.p, joint.p, s);
                }
            }
        }
        self.layers(pose, found, cycle, weight, depth, false);
    }

    fn layers(
        &self,
        pose: &mut [Joint],
        found: Found,
        cycle: f32,
        weight: f32,
        depth: usize,
        local: bool,
    ) {
        let model = &self.open[found.model].0;
        let b = Bytes(&model.bytes);
        let Some((count, from)) = b.list(self.sequence(found).at, 148) else {
            return;
        };
        for i in 0..count.min(8) {
            let read = || {
                let q = from.checked_add(i * 24)?;
                let sequence = usize::try_from(b.i16(q)?).ok()?;
                Some((sequence, b.i32(q + 4)?, b.floats::<4>(q + 8)?))
            };
            let Some((sequence, flags, [start, peak, tail, end])) = read() else {
                return;
            };
            if (flags & LAYER_LOCAL != 0) != local
                || sequence >= model.sequences.len()
                || depth >= 3
            {
                continue;
            }
            let (mut cycle, mut weight) = (cycle, weight);
            if start != end {
                let posed = flags & LAYER_POSE != 0;
                let mut s = ramp(if posed { 0.0 } else { cycle }, start, peak, tail, end);
                if s <= 0.0 {
                    continue;
                }
                if flags & LAYER_SPLINE != 0 {
                    s = s * s * (3.0 - 2.0 * s);
                }
                weight = if flags & LAYER_NO_BLEND != 0 {
                    s
                } else {
                    weight * s
                };
                if !posed {
                    cycle = ((cycle - start) / (end - start)).clamp(0.0, 1.0);
                }
            }
            let next = Found {
                model: found.model,
                sequence,
            };
            self.layer(pose, next, cycle, weight, depth + 1);
        }
    }
}

/// Puts the bones that answer to another bone where the engine would.
pub fn settle_helpers(bones: &[Bone], pose: &mut [Joint]) {
    for (i, bone) in bones.iter().enumerate() {
        let Some(helper) = &bone.helper else { continue };
        let control = pose[helper.control].q;
        let weight = |t: &Trigger| {
            let apart = 2.0 * quat_dot(t.when, control).abs().min(1.0).acos();
            (1.0 - apart * t.tolerance).max(0.0)
        };
        let total: f32 = helper.triggers.iter().map(weight).sum();
        if total <= 0.001 {
            pose[i] = helper.triggers[0].then;
            continue;
        }
        let mut sum = Joint {
            q: [0.0; 4],
            p: [0.0; 3],
        };
        for t in &helper.triggers {
            let s = weight(t) / total;
            let side = if quat_dot(sum.q, t.then.q) < 0.0 {
                -s
            } else {
                s
            };
            for axis in 0..4 {
                sum.q[axis] += t.then.q[axis] * side;
            }
            for axis in 0..3 {
                sum.p[axis] += t.then.p[axis] * s;
            }
        }
        pose[i] = Joint {
            q: quat_normalized(sum.q),
            p: sum.p,
        };
    }
}

/// Where every bone ends up in the model's own space.
pub fn places(bones: &[Bone], pose: &[Joint]) -> Vec<Mat> {
    let mut out: Vec<Mat> = Vec::with_capacity(bones.len());
    for (bone, joint) in bones.iter().zip(pose) {
        let own = matrix(joint.q, joint.p);
        out.push(match bone.parent {
            Some(parent) => times(&out[parent], &own),
            None => own,
        });
    }
    out
}

/// Tiny models written field by field, for tests here and in `cast`.
#[cfg(test)]
pub(super) mod sample {
    use std::collections::HashMap;

    pub struct Out(pub Vec<u8>);

    impl Out {
        pub fn new(size: usize) -> Self {
            Self(vec![0; size])
        }
        pub fn bytes(&mut self, at: usize, b: &[u8]) {
            self.0[at..at + b.len()].copy_from_slice(b);
        }
        pub fn int(&mut self, at: usize, v: usize) {
            self.bytes(at, &(v as i32).to_le_bytes());
        }
        pub fn float(&mut self, at: usize, v: f32) {
            self.bytes(at, &v.to_le_bytes());
        }
        /// Room at the end for `size` more bytes.
        pub fn room(&mut self, size: usize) -> usize {
            let at = self.0.len();
            self.0.resize(at + size, 0);
            at
        }
        /// Writes a text at the end and its distance from `base` into `field`.
        pub fn text(&mut self, base: usize, field: usize, text: &str) {
            let at = self.room(text.len() + 1);
            self.bytes(at, text.as_bytes());
            self.int(base + field, at - base);
        }
        /// A count, the offset after it, and room for the records.
        pub fn list(&mut self, base: usize, field: usize, count: usize, size: usize) -> usize {
            let at = self.room(count * size);
            self.int(base + field, count);
            self.int(base + field + 4, at - base);
            at
        }
    }

    pub const BONES: [(&str, i32); 4] = [
        ("root", -1),
        ("bip_foot_L", 0),
        ("bip_foot_R", 0),
        ("weapon_bone", 0),
    ];

    /// One triangle, and a two frame animation that slides the root along x.
    pub fn mdl(sum: usize, activity: &str) -> Vec<u8> {
        let mut o = Out::new(408);
        o.bytes(0, b"IDST");
        o.int(4, 48);
        o.int(8, sum);
        let bones = o.list(0, 156, BONES.len(), 216);
        for (i, (name, parent)) in BONES.iter().enumerate() {
            let q = bones + i * 216;
            o.text(q, 0, name);
            o.bytes(q + 4, &parent.to_le_bytes());
            o.float(q + 56, 1.0);
            o.float(q + 72, 0.5);
            for axis in 0..3 {
                o.float(q + 96 + axis * 20, 1.0);
            }
        }
        let a = o.list(0, 180, 1, 100);
        o.float(a + 8, 10.0);
        o.int(a + 16, 2);
        let data = o.room(20);
        o.int(a + 56, data - a);
        // Bone 0, position channels; x holds 2 then 6, y and z hold nothing.
        o.bytes(data, &[0, 4, 0, 0, 6, 0, 0, 0, 0, 0, 2, 2, 2, 0, 6, 0]);
        let s = o.list(0, 188, 1, 212);
        o.text(s, 4, "stand");
        o.text(s, 8, activity);
        let table = o.room(2);
        o.int(s + 60, table - s);
        o.int(s + 68, 1);
        o.int(s + 72, 1);
        let shares = o.room(16);
        (0..4).for_each(|i| o.float(shares + i * 4, 1.0));
        o.int(s + 156, shares - s);
        let t = o.list(0, 204, 1, 64);
        o.text(t, 0, "skin");
        let c = o.list(0, 212, 1, 4);
        o.text(0, c, "models\\tiny\\");
        o.int(220, 1);
        o.int(224, 1);
        let skins = o.room(2);
        o.int(228, skins);
        let p = o.list(0, 232, 1, 16);
        o.text(p, 0, "Body");
        o.int(p + 4, 1);
        let m = o.room(148);
        o.int(p + 12, m - p);
        let mesh = o.list(m, 72, 1, 116);
        o.int(mesh + 8, 3);
        o.0
    }

    pub fn vvd(sum: usize) -> Vec<u8> {
        let mut o = Out::new(64 + 3 * 48);
        o.bytes(0, b"IDSV");
        o.int(4, 4);
        o.int(8, sum);
        o.int(16, 3);
        o.int(56, 64);
        for i in 0..3 {
            let q = 64 + i * 48;
            o.float(q, 1.0);
            o.bytes(q + 12, &[i as u8, 0, 0, 1]);
            o.float(q + 16, i as f32);
            o.float(q + 24, if i == 0 { 10.0 } else { -3.0 });
            o.float(q + 36, 1.0);
        }
        o.0
    }

    pub fn vtx(sum: usize) -> Vec<u8> {
        let mut o = Out::new(36);
        o.int(0, 7);
        o.int(16, sum);
        let part = o.list(0, 28, 1, 8);
        let model = o.list(part, 0, 1, 8);
        let level = o.list(model, 0, 1, 12);
        let mesh = o.list(level, 0, 1, 9);
        let group = o.list(mesh, 0, 1, 25);
        let vertices = o.list(group, 0, 3, 9);
        (0..3).for_each(|i| o.bytes(vertices + i * 9 + 4, &[i as u8, 0]));
        let indices = o.list(group, 8, 3, 2);
        (0..3).for_each(|i| o.bytes(indices + i * 2, &[i as u8, 0]));
        let strip = o.list(group, 16, 1, 27);
        o.int(strip, 3);
        o.bytes(strip + 18, &[1]);
        o.0
    }

    pub fn model(stem: &str, sum: usize, activity: &str) -> HashMap<String, Vec<u8>> {
        HashMap::from([
            (format!("{stem}.mdl"), mdl(sum, activity)),
            (format!("{stem}.vvd"), vvd(sum)),
            (format!("{stem}.dx90.vtx"), vtx(sum)),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> GameFiles {
        let mut files = GameFiles::default();
        let mut list = sample::model("models/a", 7, "ACT_MP_STAND_PRIMARY");
        list.insert("materials/models/tiny/skin.vmt".into(), Vec::new());
        files.put_memory_first(list);
        files
    }

    #[test]
    fn reads_a_model() {
        let files = game();
        let model = Model::open(&files, "models/a.mdl").unwrap();
        assert_eq!(model.bones[3].parent, Some(0));
        assert_eq!(model.groups(), [("body".to_string(), 1)]);
        assert_eq!(model.material(&files, 0, 0), "models/tiny/skin");
        let meshes = model.meshes(&files, &BTreeMap::new(), &|_| false).unwrap();
        assert_eq!(meshes[0].vertices.len(), 3);
        let first = meshes[0].indices[0] as usize;
        assert_eq!(meshes[0].vertices[first].pos, [2.0, 0.0, -3.0]);
    }

    #[test]
    fn only_a_model_that_is_drawn_needs_a_bone() {
        let mut list = sample::model("models/a", 7, "A");
        list.get_mut("models/a.mdl").unwrap()[156..160].fill(0);
        let mut files = GameFiles::default();
        files.put_memory_first(list);
        let model = Model::open(&files, "models/a.mdl").unwrap();
        assert!(model.meshes(&files, &BTreeMap::new(), &|_| false).is_err());
        let mut library = Library::new(&files, &model, &[]);
        assert!(library.find(|s| s.name == "stand").is_some());
    }

    #[test]
    fn strips_without_triangles_cost_as_well() {
        // Every group lists the same empty strips.
        let mut o = sample::Out::new(9);
        let groups = o.list(0, 0, 100, 25);
        let strips = o.room(MAX_RECORDS * 27);
        for g in (0..100).map(|i| groups + i * 25) {
            o.int(g + 16, MAX_RECORDS);
            o.int(g + 20, strips - g);
        }
        let mut budget = 100 * (MAX_RECORDS + 1);
        assert!(corners(Bytes(&o.0), 0, false, &mut budget).is_some());
        assert_eq!(budget, 0);
        let mut budget = 99 * (MAX_RECORDS + 1);
        assert!(corners(Bytes(&o.0), 0, false, &mut budget).is_none());
    }

    #[test]
    fn face_shapes_share_one_limit() {
        // Forty shapes that all read the same thousand moves.
        let (shapes, moves) = (40, 1000);
        let mut o = sample::Out(sample::mdl(7, "A"));
        let names = o.list(0, 260, 1, 4);
        o.text(0, names, "smile");
        let mesh = o.room(24);
        let list = o.list(mesh, 16, shapes, 60);
        let from = o.room(moves * 16);
        for q in (0..shapes).map(|i| list + i * 60) {
            o.int(q + 20, moves);
            o.int(q + 24, from - q);
        }
        let mut files = GameFiles::default();
        files.put_memory_first([("models/a.mdl".to_string(), o.0)].into());
        let model = Model::open(&files, "models/a.mdl").unwrap();
        let order = vec![0; moves];
        let read = |budget: usize| {
            let mut left = budget;
            model.shapes(mesh, &order, &|_| true, &mut left)
        };
        let whole = shapes + shapes * moves;
        assert_eq!(read(whole).unwrap().len(), shapes);
        assert!(read(whole - 1).is_none());
    }

    #[test]
    fn a_skeleton_plays_a_limited_amount() {
        let files = game();
        let model = Model::open(&files, "models/a.mdl").unwrap();
        let mut library = Library::new(&files, &model, &[]);
        let found = library.find(|s| s.name == "stand").unwrap();
        let rest: Vec<Joint> = model.bones.iter().map(|b| b.at).collect();
        library.left.set(8 * BONE_STEPS + 1);
        let (mut first, mut second) = (rest.clone(), rest.clone());
        library.add(&mut first, found, 0.0, 1.0);
        library.add(&mut second, found, 0.0, 1.0);
        assert_eq!((first[0].p[0], second[0].p[0]), (1.0, rest[0].p[0]));
    }

    #[test]
    fn plays_packed_frames() {
        let files = game();
        let model = Model::open(&files, "models/a.mdl").unwrap();
        let mut library = Library::new(&files, &model, &[]);
        let found = library.find(|s| s.name == "stand").unwrap();
        assert_eq!(library.length(found), (2, 10.0));
        let at = |cycle: f32| {
            let mut pose: Vec<Joint> = model.bones.iter().map(|b| b.at).collect();
            library.add(&mut pose, found, cycle, 1.0);
            pose[0].p[0]
        };
        assert_eq!([at(0.0), at(0.5), at(1.0)], [1.0, 2.0, 3.0]);
    }

    #[test]
    fn knows_an_outdated_pack() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder.path().join("models")).unwrap();
        let mut files = game();
        for (sum, outdated) in [(8, true), (7, false)] {
            std::fs::write(folder.path().join("models/a.mdl"), sample::mdl(sum, "A")).unwrap();
            files = files.without_packs();
            assert!(files.put_first(folder.path()));
            let model = Model::open(&files, "models/a.mdl").unwrap();
            assert_eq!(model.is_outdated(&files), outdated);
        }
        // The game's own files are never the pack's fault.
        let mut own = GameFiles::default();
        let mut list = sample::model("models/a", 7, "A");
        list.insert("models/a.vvd".into(), sample::vvd(9));
        own.put_memory_first(list);
        let model = Model::open(&own, "models/a.mdl").unwrap();
        assert!(!model.is_outdated(&own));
    }

    #[test]
    fn damaged_models_do_no_harm() {
        let whole = sample::model("models/a", 7, "A");
        let run = |name: &str, bytes: Vec<u8>| {
            let mut list = whole.clone();
            list.insert(name.into(), bytes);
            let mut files = GameFiles::default();
            files.put_memory_first(list);
            let Ok(model) = Model::open(&files, "models/a.mdl") else {
                return;
            };
            let _ = model.meshes(&files, &BTreeMap::new(), &|_| true);
            let mut library = Library::new(&files, &model, &[]);
            if let Some(found) = library.find(|_| true) {
                let mut pose: Vec<Joint> = model.bones.iter().map(|b| b.at).collect();
                library.add(&mut pose, found, 0.7, 1.0);
                settle_helpers(&model.bones, &mut pose);
                places(&model.bones, &pose);
            }
        };
        for (name, bytes) in &whole {
            for at in 0..bytes.len() {
                run(name, bytes[..at].to_vec());
                for value in [0x01, 0x7f, 0x80, 0xff] {
                    let mut bad = bytes.clone();
                    bad[at] = value;
                    run(name, bad);
                }
            }
        }
    }

    #[test]
    fn ramps() {
        assert_eq!(ramp(0.5, 0.0, 0.0, 0.0, 0.0), 1.0);
        assert_eq!(ramp(0.25, 0.0, 0.5, 0.75, 1.0), 0.5);
        assert_eq!(ramp(2.0, 0.0, 0.5, 0.75, 1.0), 0.0);
        assert_eq!(folded("models/a/../B\\c"), "models/b/c");
    }
}
