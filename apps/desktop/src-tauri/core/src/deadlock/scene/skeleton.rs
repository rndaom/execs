//! Skeletons of Source 2 models and of the clips that move them. The two are
//! separate files that agree on bone names only.

use std::collections::HashMap;

use crate::deadlock::hideout::kv::{arr, floats};
use crate::deadlock::kv3::Kv3Node;
use crate::scene::studio::{Quat, Vec3};

pub const MAX_BONES: usize = 2048;
/// Sizes and places outside of this are mistakes.
const SIZES: std::ops::Range<f32> = 1e-3..1e3;
const FAR: f32 = 1e5;
/// Models write a few dozen kilobytes.
const MAX_SETTINGS: usize = 1024 * 1024;

/// How far a bone is turned, moved and grown from its parent, or from the ground.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    pub turn: Quat,
    pub at: Vec3,
    pub size: f32,
}

impl Place {
    pub const STILL: Self = Self {
        turn: [0.0, 0.0, 0.0, 1.0],
        at: [0.0; 3],
        size: 1.0,
    };

    /// Where something placed `within` this ends up.
    pub fn then(&self, within: &Self) -> Self {
        Self {
            turn: normalized(product(self.turn, within.turn)),
            at: self.point(within.at),
            size: self.size * within.size,
        }
    }

    pub fn point(&self, p: Vec3) -> Vec3 {
        let turned = rotate(self.turn, p.map(|v| v * self.size));
        std::array::from_fn(|i| self.at[i] + turned[i])
    }

    /// The way back: `a.back().then(&a)` stays where it was.
    pub fn back(&self) -> Self {
        let size = if self.size.abs() > 1e-6 {
            1.0 / self.size
        } else {
            1.0
        };
        let turn = conjugate(self.turn);
        Self {
            turn,
            at: rotate(turn, self.at.map(|v| -v * size)),
            size,
        }
    }
}

pub fn conjugate(q: Quat) -> Quat {
    [-q[0], -q[1], -q[2], q[3]]
}

pub fn normalized(q: Quat) -> Quat {
    let len = q.iter().map(|v| v * v).sum::<f32>().sqrt();
    if len > 1e-6 && len.is_finite() {
        q.map(|v| v / len)
    } else {
        Place::STILL.turn
    }
}

/// Turning by `b`, then by `a`.
pub fn product(a: Quat, b: Quat) -> Quat {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

pub fn rotate(q: Quat, v: Vec3) -> Vec3 {
    let cross = |a: Vec3, b: Vec3| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    let axis = [q[0], q[1], q[2]];
    let t = cross(axis, v).map(|c| c * 2.0);
    let u = cross(axis, t);
    std::array::from_fn(|i| v[i] + q[3] * t[i] + u[i])
}

/// From `a` to `b` along the shorter way.
pub fn between(a: Quat, b: Quat, t: f32) -> Quat {
    let cos: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let b = if cos < 0.0 { b.map(|v| -v) } else { b };
    let cos = cos.abs().min(1.0);
    let (u, v) = if cos > 0.9995 {
        (1.0 - t, t)
    } else {
        let angle = cos.acos();
        let sin = angle.sin();
        (((1.0 - t) * angle).sin() / sin, (t * angle).sin() / sin)
    };
    normalized(std::array::from_fn(|i| a[i] * u + b[i] * v))
}

#[derive(Debug, Clone)]
pub struct Bone {
    pub name: String,
    /// Always an earlier bone.
    pub parent: Option<usize>,
    /// How it rests on its parent.
    pub rest: Place,
}

#[derive(Debug, Clone, Default)]
pub struct Skeleton {
    pub bones: Vec<Bone>,
    /// By lower-case name.
    names: HashMap<String, usize>,
}

fn strings(node: &Kv3Node, key: &str) -> Vec<String> {
    let list = node.get(key).map(arr).unwrap_or_default();
    list.iter()
        .take(MAX_BONES + 1)
        .map(|n| n.as_str().unwrap_or("").to_string())
        .collect()
}

fn vector<const N: usize>(node: Option<&Kv3Node>) -> Option<[f32; N]> {
    let list = arr(node?);
    if list.len() < N {
        return None;
    }
    let mut out = [0.0; N];
    for (o, v) in out.iter_mut().zip(list) {
        *o = Some(v.as_f64()? as f32).filter(|v| v.abs() < FAR)?;
    }
    Some(out)
}

impl Skeleton {
    pub fn new(bones: Vec<Bone>) -> Result<Self, String> {
        if bones.is_empty() || bones.len() > MAX_BONES {
            return Err("The skeleton has no bones or too many.".into());
        }
        if bones
            .iter()
            .enumerate()
            .any(|(i, b)| b.parent.is_some_and(|p| p >= i))
        {
            return Err("The skeleton's bones are out of order.".into());
        }
        let mut names = HashMap::new();
        for (i, bone) in bones.iter().enumerate() {
            names.entry(bone.name.to_ascii_lowercase()).or_insert(i);
        }
        Ok(Self { bones, names })
    }

    /// The skeleton in a model's DATA block.
    pub fn of_model(data: &Kv3Node) -> Result<Self, String> {
        let list = data
            .get("m_modelSkeleton")
            .ok_or("The model has no skeleton.")?;
        let array = |key: &str| list.get(key).map(arr).unwrap_or_default();
        let parents = array("m_nParent");
        let (at, turn) = (array("m_bonePosParent"), array("m_boneRotParent"));
        let size = floats(list, "m_boneScaleParent");
        Self::new(
            strings(list, "m_boneName")
                .into_iter()
                .enumerate()
                .map(|(i, name)| Bone {
                    name,
                    parent: parent(parents.get(i)),
                    rest: Place {
                        turn: normalized(vector(turn.get(i)).unwrap_or(Place::STILL.turn)),
                        at: vector(at.get(i)).unwrap_or_default(),
                        size: usable(size.get(i).copied().unwrap_or(1.0)),
                    },
                })
                .collect(),
        )
    }

    /// The skeleton of a `.vnmskel_c` file's DATA block.
    pub fn of_clips(data: &Kv3Node) -> Result<Self, String> {
        let parents = data.get("m_parentIndices").map(arr).unwrap_or_default();
        let rest = data
            .get("m_parentSpaceReferencePose")
            .map(arr)
            .unwrap_or_default();
        Self::new(
            strings(data, "m_boneIDs")
                .into_iter()
                .enumerate()
                .map(|(i, name)| Bone {
                    name,
                    parent: parent(parents.get(i)),
                    rest: vector::<8>(rest.get(i)).map_or(Place::STILL, |v| Place {
                        turn: normalized([v[4], v[5], v[6], v[7]]),
                        at: [v[0], v[1], v[2]],
                        size: usable(v[3]),
                    }),
                })
                .collect(),
        )
    }

    pub fn find(&self, name: &str) -> Option<usize> {
        self.names.get(&name.to_ascii_lowercase()).copied()
    }

    pub fn rest(&self) -> Vec<Place> {
        self.bones.iter().map(|b| b.rest).collect()
    }

    /// Where every bone is, from how each lies on its parent.
    pub fn stand(&self, pose: &[Place]) -> Vec<Place> {
        let mut out: Vec<Place> = Vec::with_capacity(self.bones.len());
        for (bone, place) in self.bones.iter().zip(pose) {
            out.push(match bone.parent {
                Some(p) => out[p].then(place),
                None => *place,
            });
        }
        out
    }
}

fn usable(size: f32) -> f32 {
    if SIZES.contains(&size) {
        size
    } else {
        1.0
    }
}

fn parent(node: Option<&Kv3Node>) -> Option<usize> {
    let at = node.and_then(Kv3Node::as_f64).unwrap_or(-1.0);
    (at >= 0.0).then_some(at as usize)
}

/// Lays the pose of one skeleton on another by bone names.
pub struct Fit {
    /// For each bone, the bone it follows and whether both hang on the same parent.
    from: Vec<Option<(usize, bool)>>,
}

impl Fit {
    pub fn new(clip: &Skeleton, model: &Skeleton) -> Self {
        let name = |s: &Skeleton, i: usize| {
            s.bones[i]
                .parent
                .map(|p| s.bones[p].name.to_ascii_lowercase())
        };
        let from = model.bones.iter().enumerate().map(|(i, bone)| {
            let at = clip.find(&bone.name)?;
            Some((at, name(clip, at) == name(model, i)))
        });
        Self {
            from: from.collect(),
        }
    }

    /// How many of the model's bones the clip's skeleton knows.
    pub fn shared(&self) -> usize {
        self.from.iter().flatten().count()
    }

    /// Bones the clip does not know keep resting on their parents.
    pub fn pose(&self, clip: &Skeleton, model: &Skeleton, pose: &[Place]) -> Vec<Place> {
        let stand = clip.stand(pose);
        let mut out: Vec<Place> = Vec::with_capacity(model.bones.len());
        let mut whole: Vec<Place> = Vec::with_capacity(model.bones.len());
        for (bone, from) in model.bones.iter().zip(&self.from) {
            let up = bone.parent.map(|p| whole[p]);
            let place = match *from {
                Some((at, true)) => pose[at],
                Some((at, false)) => up.map_or(stand[at], |up| up.back().then(&stand[at])),
                None => bone.rest,
            };
            whole.push(up.map_or(place, |up| up.then(&place)));
            out.push(place);
        }
        out
    }
}

/// The bones a model turns by itself to follow others, such as the halves of a
/// forearm that spread the turn of the wrist.
pub struct Helpers(Vec<Twist>);

struct Twist {
    bone: usize,
    follows: usize,
    /// Undoes how the followed bone rests.
    rest: Quat,
    share: f32,
    follows_axis: usize,
    axis: usize,
}

impl Helpers {
    /// `text` is the model's own list of settings, in the KV3 text format.
    pub fn new(text: &str, skeleton: &Skeleton) -> Self {
        let mut out = Vec::new();
        let hashes: HashMap<u32, usize> = skeleton
            .bones
            .iter()
            .enumerate()
            .map(|(i, b)| (token(&b.name), i))
            .collect();
        let text = if text.len() > MAX_SETTINGS { "" } else { text };
        let settings = text::read(text);
        let list = settings
            .get("BoneConstraintList")
            .and_then(|l| l.as_array());
        for item in list.into_iter().flatten() {
            if item["_class"] != "CTiltTwistConstraint" {
                continue;
            }
            let bone = |node: &serde_json::Value| {
                let hash = u32::try_from(node["m_nBoneHash"].as_u64()?).ok()?;
                hashes.get(&hash).copied()
            };
            let (slave, target) = (&item["m_slaves"][0], &item["m_targets"][0]);
            let axis = |key: &str| (item[key].as_u64().unwrap_or(0) as usize).min(2);
            let (Some(at), Some(follows)) = (bone(slave), bone(target)) else {
                continue;
            };
            let rest = std::array::from_fn(|i| {
                let v = target["m_qOffset"][i].as_f64();
                v.unwrap_or(if i == 3 { 1.0 } else { 0.0 }) as f32
            });
            out.push(Twist {
                bone: at,
                follows,
                rest: conjugate(normalized(rest)),
                share: slave["m_flWeight"].as_f64().unwrap_or(1.0).clamp(-4.0, 4.0) as f32,
                follows_axis: axis("m_nTargetAxis"),
                axis: axis("m_nSlaveAxis"),
            });
            if out.len() >= MAX_BONES {
                break;
            }
        }
        Self(out)
    }

    pub fn settle(&self, pose: &mut [Place]) {
        for t in &self.0 {
            let turned = product(t.rest, pose[t.follows].turn);
            let mut angle = 2.0 * turned[t.follows_axis].atan2(turned[3]);
            if angle > std::f32::consts::PI {
                angle -= std::f32::consts::TAU;
            } else if angle < -std::f32::consts::PI {
                angle += std::f32::consts::TAU;
            }
            let (sin, cos) = (angle * t.share * 0.5).sin_cos();
            let mut turn = [0.0, 0.0, 0.0, cos];
            turn[t.axis] = sin;
            pose[t.bone].turn = turn;
        }
    }
}

/// The number Source 2 stores in place of a name: MurmurHash2 of its lower case.
pub fn token(name: &str) -> u32 {
    const M: u32 = 0x5bd1_e995;
    let name = name.to_ascii_lowercase();
    let mut hash = 0x3141_5926 ^ name.len() as u32;
    let (words, rest) = name.as_bytes().as_chunks::<4>();
    for word in words {
        let mut k = u32::from_le_bytes(*word).wrapping_mul(M);
        k = (k ^ (k >> 24)).wrapping_mul(M);
        hash = hash.wrapping_mul(M) ^ k;
    }
    if !rest.is_empty() {
        for (i, &b) in rest.iter().enumerate() {
            hash ^= u32::from(b) << (8 * i);
        }
        hash = hash.wrapping_mul(M);
    }
    hash = (hash ^ (hash >> 13)).wrapping_mul(M);
    hash ^ (hash >> 15)
}

/// KV3 written as text, as models keep their settings.
mod text {
    use serde_json::{Map, Value};

    const MAX_DEPTH: usize = 32;

    struct Reader<'a> {
        text: &'a str,
        at: usize,
    }

    /// Whatever could be read before the first mistake.
    pub fn read(text: &str) -> Value {
        Reader { text, at: 0 }.value(0).unwrap_or(Value::Null)
    }

    impl<'a> Reader<'a> {
        fn rest(&self) -> &'a str {
            self.text.get(self.at..).unwrap_or("")
        }

        fn space(&mut self) {
            loop {
                let rest = self.rest();
                let trimmed = rest.trim_start();
                self.at += rest.len() - trimmed.len();
                let end = [("//", "\n"), ("/*", "*/"), ("<!--", "-->")]
                    .iter()
                    .find(|(open, _)| trimmed.starts_with(open))
                    .map(|(_, close)| {
                        trimmed
                            .find(close)
                            .map_or(trimmed.len(), |i| i + close.len())
                    });
                match end {
                    Some(end) => self.at += end,
                    None => return,
                }
            }
        }

        fn eat(&mut self, mark: &str) -> bool {
            self.space();
            let found = self.rest().starts_with(mark);
            if found {
                self.at += mark.len();
            }
            found
        }

        fn quoted(&mut self) -> Option<String> {
            if self.eat("\"\"\"") {
                let end = self.rest().find("\"\"\"")?;
                let text = self.rest()[..end].trim_matches(['\r', '\n']).to_string();
                self.at += end + 3;
                return Some(text);
            }
            if !self.eat("\"") {
                return None;
            }
            let mut out = String::new();
            let mut chars = self.rest().char_indices();
            while let Some((i, c)) = chars.next() {
                match c {
                    '"' => {
                        self.at += i + 1;
                        return Some(out);
                    }
                    '\\' => out.push(chars.next()?.1),
                    c => out.push(c),
                }
            }
            None
        }

        fn word(&mut self) -> &'a str {
            self.space();
            let rest = self.rest();
            let end = rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || "_.+-".contains(c)))
                .unwrap_or(rest.len());
            self.at += end;
            &rest[..end]
        }

        fn value(&mut self, depth: usize) -> Option<Value> {
            if depth > MAX_DEPTH {
                return None;
            }
            if self.eat("{") {
                let mut map = Map::new();
                while !self.eat("}") {
                    self.space();
                    let key = if self.rest().starts_with('"') {
                        self.quoted()?
                    } else {
                        self.word().to_string()
                    };
                    if key.is_empty() || !self.eat("=") {
                        return Some(Value::Object(map));
                    }
                    map.insert(key, self.value(depth + 1)?);
                    self.eat(",");
                }
                return Some(Value::Object(map));
            }
            if self.eat("[") {
                let mut list = Vec::new();
                while !self.eat("]") {
                    list.push(self.value(depth + 1)?);
                    self.eat(",");
                }
                return Some(Value::Array(list));
            }
            if self.rest().starts_with('"') {
                return self.quoted().map(Value::String);
            }
            let word = self.word();
            if word.is_empty() {
                return None;
            }
            // A note on what the text names, such as `resource:"x"`.
            if self.rest().starts_with(':') {
                self.at += 1;
                return self.value(depth + 1);
            }
            Some(match word {
                "true" => true.into(),
                "false" => false.into(),
                "null" => Value::Null,
                _ => match word.parse::<u64>() {
                    Ok(v) => v.into(),
                    Err(_) => word.parse::<f64>().ok()?.into(),
                },
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bone(name: &str, parent: Option<usize>, at: Vec3) -> Bone {
        Bone {
            name: name.into(),
            parent,
            rest: Place { at, ..Place::STILL },
        }
    }

    fn near(a: Vec3, b: Vec3) -> bool {
        a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-3)
    }

    const HALF: f32 = std::f32::consts::FRAC_1_SQRT_2;
    const QUARTER: Quat = [0.0, 0.0, HALF, HALF];

    #[test]
    fn places_add_up_and_go_back() {
        let a = Place {
            turn: QUARTER,
            at: [1.0, 2.0, 3.0],
            size: 2.0,
        };
        let b = a.then(&Place {
            at: [1.0, 0.0, 0.0],
            ..Place::STILL
        });
        assert!(near(b.at, [1.0, 4.0, 3.0]));
        let back = a.back().then(&a);
        assert!(near(back.at, [0.0; 3]) && (back.size - 1.0).abs() < 1e-5);
        assert!(near(
            between(Place::STILL.turn, QUARTER, 1.0)[..3]
                .try_into()
                .unwrap(),
            [0.0, 0.0, HALF]
        ));
    }

    #[test]
    fn a_pose_follows_names_across_different_skeletons() {
        let clip = Skeleton::new(vec![
            bone("root_motion", None, [0.0; 3]),
            bone("Pelvis", Some(0), [0.0, 0.0, 10.0]),
            bone("hand", Some(1), [5.0, 0.0, 0.0]),
        ])
        .unwrap();
        let model = Skeleton::new(vec![
            bone("pelvis", None, [0.0, 0.0, 9.0]),
            bone("arm", Some(0), [1.0, 0.0, 0.0]),
            bone("hand", Some(1), [1.0, 0.0, 0.0]),
            bone("ribbon", Some(2), [0.0, 1.0, 0.0]),
        ])
        .unwrap();
        let fit = Fit::new(&clip, &model);
        assert_eq!(fit.shared(), 2);
        let mut pose = clip.rest();
        pose[0].at = [0.0, 0.0, 1.0];
        let stand = model.stand(&fit.pose(&clip, &model, &pose));
        assert!(near(stand[0].at, [0.0, 0.0, 11.0]));
        assert!(near(stand[2].at, [5.0, 0.0, 11.0]));
        assert!(near(stand[3].at, [5.0, 1.0, 11.0]));
    }

    #[test]
    fn helpers_take_a_share_of_the_turn() {
        assert_eq!(token("arm_lower_L_TWIST"), 2_728_902_531);
        assert_eq!(token("hand_L"), 2_305_728_263);
        let skeleton = Skeleton::new(vec![
            bone("arm_lower_L", None, [0.0; 3]),
            bone("hand_L", Some(0), [1.0, 0.0, 0.0]),
            bone("arm_lower_L_TWIST", Some(0), [0.5, 0.0, 0.0]),
        ])
        .unwrap();
        let text = r#"<!-- kv3 encoding:text -->
        { other = resource:"x.vdata" // note
          BoneConstraintList = [ {
            _class = "CTiltTwistConstraint"
            m_slaves = [ { m_nBoneHash = 2728902531 m_flWeight = 0.5 }, ]
            m_targets = [ { m_qOffset = [ 0.0, 0.0, 0.0, 1.0 ] m_nBoneHash = 2305728263 } ]
            m_nTargetAxis = 0
            m_nSlaveAxis = 0
          }, ] }"#;
        let helpers = Helpers::new(text, &skeleton);
        let mut pose = skeleton.rest();
        let (sin, cos) = 0.4f32.sin_cos();
        pose[1].turn = [sin, 0.0, 0.0, cos];
        helpers.settle(&mut pose);
        assert!((pose[2].turn[0] - 0.2f32.sin()).abs() < 1e-5);
        for cut in 0..text.len() {
            if text.is_char_boundary(cut) {
                Helpers::new(&text[..cut], &skeleton);
            }
        }
    }

    #[test]
    fn refuses_bones_before_their_parents() {
        assert!(Skeleton::new(vec![bone("a", Some(0), [0.0; 3])]).is_err());
        assert!(Skeleton::new(Vec::new()).is_err());
    }
}
