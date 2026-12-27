//! Joins corners that fall on nearly the same pixel. Models are made to be
//! looked at closely; across a room most of their triangles are smaller than
//! anything the screen can show.

use std::collections::HashMap;

use super::model::Part;
use crate::scene::bsp::{length, rows, sub, V3};

/// Corners less than this many screen pixels apart may become one.
const PIXELS: f32 = 2.0;

/// `light` belongs to the corners. `eyes` are the cameras, each with how many
/// screen pixels a metre covers one metre away from it.
pub fn thin(part: &Part, light: &[V3], eyes: &[(V3, f32)]) -> (Part, Vec<V3>) {
    let mut near = 0f32;
    for p in &part.points {
        for (eye, pixels) in eyes {
            near = near.max(pixels / length(sub(*p, *eye)).max(0.5));
        }
    }
    // The same grid for everything about as far away, so that no gaps open.
    let cell = (PIXELS / near.max(1e-3)).log2().round().exp2();
    let mut places: HashMap<[i32; 3], u32> = HashMap::with_capacity(part.points.len());
    let mut corners: HashMap<(u32, [i8; 8]), u32> = HashMap::with_capacity(part.points.len());
    let mut order: Vec<usize> = Vec::new();
    let mut points = Vec::new();
    let mut to = Vec::with_capacity(part.points.len());
    for (i, p) in part.points.iter().enumerate() {
        let place = p.map(|v| (v / cell).floor() as i32);
        let place = *places.entry(place).or_insert(i as u32);
        // What differs visibly stays apart. Pictures may repeat, so only the
        // part of a uv value behind the point says where in the picture it is.
        let n = part.normals[i].map(|v| (v * 2.0).round() as i8);
        let uv = |all: &[[f32; 2]]| {
            let uv = all.get(i).copied().unwrap_or_default();
            uv.map(|v| (v * 16.0).floor().rem_euclid(128.0) as i8)
        };
        let ([u, v], [s, t]) = (uv(&part.uvs), uv(&part.second));
        let paint = part
            .paint
            .get(i)
            .map_or(0.0, |c| c[0] + c[1] * 5.0 + c[2] * 25.0);
        let key = (place, [n[0], n[1], n[2], u, v, s, t, (paint * 4.0) as i8]);
        to.push((
            place,
            *corners.entry(key).or_insert_with(|| {
                order.push(i);
                points.push(part.points[place as usize]);
                order.len() as u32 - 1
            }),
        ));
    }
    let mut triangles = Vec::with_capacity(part.triangles.len());
    for t in rows::<3, _>(&part.triangles) {
        let [a, b, c] = t.map(|i| to[i as usize]);
        if a.0 != b.0 && b.0 != c.0 && c.0 != a.0 {
            triangles.extend([a.1, b.1, c.1]);
        }
    }
    fn those<T: Copy>(from: &[T], order: &[usize]) -> Vec<T> {
        order.iter().filter_map(|&i| from.get(i).copied()).collect()
    }
    let part = Part {
        points,
        normals: those(&part.normals, &order),
        uvs: those(&part.uvs, &order),
        second: those(&part.second, &order),
        light: Vec::new(),
        paint: those(&part.paint, &order),
        blend: those(&part.blend, &order),
        triangles,
    };
    (part, those(light, &order))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A board one metre wide, a hundred squares across, `far` metres away.
    fn board(far: f32) -> Part {
        let mut part = Part::default();
        for y in 0..101 {
            for x in 0..101 {
                part.points.push([x as f32 / 100.0, y as f32 / 100.0, -far]);
                part.normals.push([0.0, 0.0, 1.0]);
                part.uvs.push([0.0; 2]);
            }
        }
        for y in 0..100 {
            for x in 0..100 {
                let a = y * 101 + x;
                part.triangles
                    .extend([a, a + 1, a + 102, a, a + 102, a + 101]);
            }
        }
        part
    }

    #[test]
    fn only_what_is_far_away_gets_thinner() {
        let eyes = [([0.0; 3], 1000.0)];
        let light = vec![[1.0; 3]; 101 * 101];
        let (close, _) = thin(&board(2.0), &light, &eyes);
        assert_eq!(close.triangles.len(), 60_000);
        let (far, light) = thin(&board(100.0), &light, &eyes);
        assert!(far.triangles.len() < 5_000 && !far.triangles.is_empty());
        assert_eq!(light.len(), far.points.len());
        let wide = far.points.iter().map(|p| p[0]).fold(0.0, f32::max);
        assert!(wide > 0.85, "{wide}");
    }
}
