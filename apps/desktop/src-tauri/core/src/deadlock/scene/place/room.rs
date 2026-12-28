//! Fits a spot to the map as it is now. Maps change with the seasons: snow
//! raises a floor, and a new crate may stand where the camera looks.

use std::collections::HashMap;

use crate::scene::bsp::{add, cross, dot, length, mul, rows, sub, unit, V3};

/// How far the floor may have moved.
const REACH: f32 = 0.9;
/// Things smaller than this are left out when they stand in the way.
const LOOSE: f32 = 4.0;
/// Half the width kept free, at the camera and around the hero.
const FREE: [f32; 2] = [0.12, 0.6];
const TALL: f32 = 2.0;

pub struct Shape<'s> {
    pub points: &'s [V3],
    pub triangles: &'s [u32],
    /// Hides what is behind it.
    pub solid: bool,
}

/// How much higher the floor is at a spot than expected; `None` without a floor.
pub fn rise(shapes: &[Shape], spot: V3) -> Option<f32> {
    let around = [
        [0.0, 0.0],
        [0.25, 0.0],
        [-0.25, 0.0],
        [0.0, 0.25],
        [0.0, -0.25],
    ];
    let mut floors = [f32::MIN; 5];
    for shape in shapes.iter().filter(|s| s.solid) {
        for t in rows::<3, _>(shape.triangles) {
            let [a, b, c] = t.map(|i| sub(shape.points[i as usize], spot));
            let near = |i: usize| a[i].min(b[i]).min(c[i]) < 0.3 && a[i].max(b[i]).max(c[i]) > -0.3;
            if !near(0) || !near(2) {
                continue;
            }
            let normal = unit(cross(sub(b, a), sub(c, a)));
            if normal[1].abs() < 0.5 {
                continue;
            }
            for (floor, by) in floors.iter_mut().zip(around) {
                let y =
                    a[1] + ((a[0] - by[0]) * normal[0] + (a[2] - by[1]) * normal[2]) / normal[1];
                if y.abs() <= REACH && inside([a, b, c], by) {
                    *floor = floor.max(y);
                }
            }
        }
    }
    // One of the five may be on something thin.
    floors.sort_by(f32::total_cmp);
    (floors[2] > f32::MIN).then_some(floors[2])
}

fn inside(t: [V3; 3], p: [f32; 2]) -> bool {
    let side = |a: V3, b: V3| (b[0] - a[0]) * (p[1] - a[2]) - (b[2] - a[2]) * (p[0] - a[0]);
    let s = [side(t[0], t[1]), side(t[1], t[2]), side(t[2], t[0])];
    s.iter().all(|v| *v >= 0.0) || s.iter().all(|v| *v <= 0.0)
}

/// The space between a camera and a hero, up to just behind them.
struct Way {
    eye: V3,
    ahead: V3,
    right: V3,
    far: f32,
    feet: f32,
}

impl Way {
    fn new(eye: V3, hero: V3) -> Self {
        let flat = [hero[0] - eye[0], 0.0, hero[2] - eye[2]];
        let ahead = unit(flat);
        Self {
            eye,
            ahead,
            right: cross(ahead, [0.0, 1.0, 0.0]),
            far: length(flat).max(0.1),
            feet: hero[1],
        }
    }

    fn holds(&self, p: V3) -> bool {
        let v = sub(p, self.eye);
        let along = dot(v, self.ahead) / self.far;
        if !(0.0..=1.0 + FREE[1] / self.far).contains(&along) {
            return false;
        }
        let k = along.min(1.0);
        let wide = FREE[0] + (FREE[1] - FREE[0]) * k;
        // From the camera down to the shins and up over the head.
        let low = (self.eye[1] - FREE[0]) * (1.0 - k) + (self.feet + 0.25) * k;
        let high = (self.eye[1] + FREE[0]) * (1.0 - k) + (self.feet + TALL) * k;
        dot(v, self.right).abs() <= wide && (low..=high).contains(&p[1])
    }

    fn crosses(&self, [a, b, c]: [V3; 3]) -> bool {
        let half = |a: V3, b: V3| mul(add(a, b), 0.5);
        let middle = mul(add(add(a, b), c), 1.0 / 3.0);
        [a, b, c, half(a, b), half(b, c), half(c, a), middle]
            .iter()
            .any(|p| self.holds(*p))
    }
}

/// The triangles that belong to loose things in the way, per shape.
pub fn in_the_way(shapes: &[Shape], eye: V3, hero: V3) -> Vec<Vec<bool>> {
    let way = Way::new(eye, hero);
    let look = |s: &Shape| {
        let corners = |t: &[u32; 3]| t.map(|i| s.points[i as usize]);
        let mut out = vec![false; s.triangles.len() / 3];
        if !rows::<3, _>(s.triangles).any(|t| way.crosses(corners(t))) {
            return out;
        }
        let part = connected(s.points, s.triangles);
        // Bounds of every connected thing, and whether it is in the way.
        let mut things: HashMap<u32, (V3, V3, bool)> = HashMap::new();
        for t in rows::<3, _>(s.triangles) {
            let corners = corners(t);
            let thing = things.entry(part[t[0] as usize]);
            let thing = thing.or_insert(([f32::MAX; 3], [f32::MIN; 3], false));
            for p in corners {
                thing.0 = [0, 1, 2].map(|i| thing.0[i].min(p[i]));
                thing.1 = [0, 1, 2].map(|i| thing.1[i].max(p[i]));
            }
            thing.2 |= way.crosses(corners);
        }
        for (out, t) in out.iter_mut().zip(rows::<3, _>(s.triangles)) {
            let (low, high, hit) = things[&part[t[0] as usize]];
            *out = hit && length(sub(high, low)) < LOOSE;
        }
        out
    };
    shapes.iter().map(look).collect()
}

/// A number per corner that is the same all over a connected thing.
fn connected(points: &[V3], triangles: &[u32]) -> Vec<u32> {
    let mut of: Vec<u32> = (0..points.len() as u32).collect();
    let mut same: HashMap<[i32; 3], u32> = HashMap::with_capacity(points.len());
    for (i, p) in points.iter().enumerate() {
        let cell = p.map(|v| (v * 500.0).round() as i32);
        of[i] = *same.entry(cell).or_insert(i as u32);
    }
    for t in rows::<3, _>(triangles) {
        let a = super::light::root(&mut of, t[0]);
        for &i in &t[1..] {
            let b = super::light::root(&mut of, i);
            of[b as usize] = a;
        }
    }
    (0..points.len() as u32)
        .map(|i| super::light::root(&mut of, i))
        .collect()
}

/// Whether something still hides much of the hero.
pub fn hidden(shapes: &[Shape], eye: V3, hero: V3) -> bool {
    let right = Way::new(eye, hero).right;
    let body = [0.5, 1.0, 1.4, 1.7].map(|y| [-0.2, 0.2].map(|x| (x, y)));
    let hidden = body.as_flattened().iter().filter(|(x, y)| {
        let to = add(add(hero, mul(right, *x)), [0.0, *y, 0.0]);
        shapes.iter().filter(|s| s.solid).any(|s| {
            let mut all = rows::<3, _>(s.triangles);
            all.any(|t| hits(t.map(|i| s.points[i as usize]), eye, sub(to, eye)))
        })
    });
    hidden.count() > 2
}

/// Whether a triangle lies between a point and the end of a line from it.
fn hits([a, b, c]: [V3; 3], from: V3, way: V3) -> bool {
    let (ab, ac) = (sub(b, a), sub(c, a));
    let p = cross(way, ac);
    let det = dot(ab, p);
    if det.abs() < 1e-9 {
        return false;
    }
    let v = sub(from, a);
    let u = dot(v, p) / det;
    let q = cross(v, ab);
    let w = dot(way, q) / det;
    let along = dot(ac, q) / det;
    u >= 0.0 && w >= 0.0 && u + w <= 1.0 && (0.001..0.98).contains(&along)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EYE: V3 = [0.0, 1.2, 5.0];
    const HERO: V3 = [0.0, 0.0, 0.0];

    /// A flat board from corner to corner, standing across z or lying level.
    fn board(low: V3, high: V3) -> Vec<V3> {
        let level = low[1] == high[1];
        let turn = |x: usize, y: usize| {
            let ends = [low, high];
            if level {
                [ends[x][0], low[1], ends[y][2]]
            } else {
                [ends[x][0], ends[y][1], low[2]]
            }
        };
        vec![turn(0, 0), turn(1, 0), turn(1, 1), turn(0, 1)]
    }

    const SQUARE: [u32; 6] = [0, 1, 2, 0, 2, 3];

    fn shape(points: &[V3]) -> Shape<'_> {
        Shape {
            points,
            triangles: &SQUARE,
            solid: true,
        }
    }

    #[test]
    fn stands_on_the_floor_that_is_there() {
        let floor = board([-9.0, 0.4, -9.0], [9.0, 0.4, 9.0]);
        let deeper = board([-9.0, -0.2, -9.0], [9.0, -0.2, 9.0]);
        let post = board([-0.05, 0.7, -0.05], [0.05, 0.7, 0.05]);
        let all = [shape(&floor), shape(&deeper), shape(&post)];
        let up = rise(&all, HERO).unwrap();
        assert!((up - 0.4).abs() < 1e-3, "{up}");
        assert_eq!(rise(&all, [0.0, 5.0, 0.0]), None);
        assert_eq!(rise(&[], HERO), None);
    }

    #[test]
    fn leaves_out_only_loose_things_in_the_way() {
        let sign = board([-0.5, 0.0, 2.0], [0.5, 1.5, 2.0]);
        let beside = board([2.0, 0.0, 2.0], [3.0, 1.5, 2.0]);
        let behind = board([-0.5, 0.0, -2.0], [0.5, 1.5, -2.0]);
        let wall = board([-9.0, 0.0, 2.0], [9.0, 4.0, 2.0]);
        let all = [&sign, &beside, &behind, &wall].map(|b| shape(b));
        let found = in_the_way(&all, EYE, HERO);
        assert_eq!(found, [[true; 2], [false; 2], [false; 2], [false; 2]]);
        assert!(hidden(&all[3..], EYE, HERO));
        assert!(!hidden(&all[1..3], EYE, HERO));
    }
}
