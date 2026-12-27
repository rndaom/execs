//! What a camera sees of a map that is too large to unpack at once. The closest
//! parts are drawn first, and nothing that they hide has to be read.

use std::sync::atomic::{AtomicI64, Ordering};

use crate::scene::bsp::{rows, V3};
use crate::scene::place::sight::{corners, draw, pixels, View, MAX_PIXELS, TALL, WIDE};

/// Pixels on a side of the squares that are looked at together.
const TILE: usize = 8;
const ACROSS: usize = WIDE.div_ceil(TILE);
/// Squares looked at for one view. After that nothing counts as hidden.
const MAX_TILES: i64 = 1 << 29;

pub struct Look {
    view: View,
    depth: Vec<f32>,
    /// The farthest that is seen in each square.
    tiles: Vec<f32>,
    screen: Vec<V3>,
    left: usize,
    tiles_left: AtomicI64,
}

impl Look {
    pub fn new(view: View) -> Self {
        Self {
            view,
            depth: vec![0.0; WIDE * TALL],
            tiles: vec![0.0; ACROSS * TALL.div_ceil(TILE)],
            screen: Vec::new(),
            left: MAX_PIXELS,
            tiles_left: MAX_TILES.into(),
        }
    }

    fn project(&mut self, points: &[V3]) {
        self.screen.clear();
        let all = points.iter().map(|&p| self.view.project(p));
        self.screen.extend(all);
    }

    /// Puts something solid in front of the camera. `hides` counts it in later.
    pub fn add(&mut self, points: &[V3], triangles: &[u32]) {
        self.project(points);
        for t in rows::<3, _>(triangles) {
            let c = corners(&self.screen, t);
            self.left = self.left.saturating_sub(pixels(c));
            if self.left == 0 {
                break;
            }
            draw(c, |i, z| {
                self.depth[i] = self.depth[i].max(z);
                false
            });
        }
    }

    pub fn added(&mut self) {
        self.tiles.fill(f32::MAX);
        for (y, row) in self.depth.chunks(WIDE).enumerate() {
            let tiles = &mut self.tiles[y / TILE * ACROSS..][..ACROSS];
            for (tile, some) in tiles.iter_mut().zip(row.chunks(TILE)) {
                *tile = some.iter().fold(*tile, |a, b| a.min(*b));
            }
        }
    }

    /// Whether nothing inside a box can be seen.
    pub fn hides(&self, low: V3, high: V3) -> bool {
        let ends = [low, high];
        let around = [0, 1, 2, 3, 4, 5, 6, 7].map(|i| {
            self.view
                .project([ends[i & 1][0], ends[i >> 1 & 1][1], ends[i >> 2][2]])
        });
        let behind = around.iter().filter(|p| p[2] < 0.0).count();
        if behind > 0 {
            return behind == 8;
        }
        let side = |k: usize, top: usize| {
            let low = around.iter().fold(f32::MAX, |a, p| a.min(p[k])) - 1.0;
            let high = around.iter().fold(f32::MIN, |a, p| a.max(p[k])) + 1.0;
            let tile = |v: f32| v.clamp(0.0, top as f32 - 1.0) as usize / TILE;
            (low < top as f32).then(|| tile(low)..=tile(high))
        };
        let (Some(x), Some(y)) = (side(0, WIDE), side(1, TALL)) else {
            return true;
        };
        let count = (x.clone().count() * y.clone().count()) as i64;
        if self.tiles_left.fetch_sub(count, Ordering::Relaxed) < count {
            return false;
        }
        // A little closer than it is, so that rounding never hides anything.
        let near = around.iter().fold(0f32, |a, p| a.max(p[2])) * 1.02;
        y.into_iter().all(|y| {
            self.tiles[y * ACROSS..][x.clone()]
                .iter()
                .all(|z| near < *z)
        })
    }

    /// Which triangles show up.
    pub fn seen(&mut self, points: &[V3], triangles: &[u32]) -> Vec<bool> {
        self.project(points);
        let triangles = rows::<3, _>(triangles);
        triangles
            .map(|t| {
                let c = corners(&self.screen, t);
                let cut = c.iter().filter(|p| p[2] < 0.0).count();
                if cut > 0 {
                    // Reaches behind the camera, so it is right beside it.
                    return cut < 3;
                }
                self.left = self.left.saturating_sub(pixels(c));
                self.left == 0 || draw(c, |i, z| z * 1.01 >= self.depth[i])
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::place::sight::views;
    use crate::scene::places::Camera;

    const SQUARE: [u32; 6] = [0, 1, 2, 0, 2, 3];

    fn look() -> Look {
        let camera = Camera {
            pos: [0.0; 3],
            target: [0.0, 0.0, -1.0],
            fov: 60.0,
        };
        Look::new(views(&[camera], 0.0).remove(0))
    }

    fn square(z: f32, half: f32) -> [V3; 4] {
        [[-half, -half], [half, -half], [half, half], [-half, half]].map(|[x, y]| [x, y, z])
    }

    #[test]
    fn only_what_is_behind_something_solid_is_hidden() {
        let mut look = look();
        let small = ([-1.0, -1.0, -12.0], [1.0, 1.0, -9.0]);
        look.added();
        assert!(!look.hides(small.0, small.1));
        look.add(&square(-5.0, 2.0), &SQUARE);
        look.added();
        assert!(look.hides(small.0, small.1));
        assert!(
            !look.hides([-1.0, -1.0, -12.0], [1.0, 1.0, -4.0]),
            "in front"
        );
        assert!(!look.hides([-9.0, -1.0, -12.0], [1.0, 1.0, -9.0]), "wider");
        assert!(look.hides([90.0, -1.0, -9.0], [92.0, 1.0, -8.0]), "beside");
        assert!(look.hides([-1.0, -1.0, 2.0], [1.0, 1.0, 5.0]), "behind");
        assert!(!look.hides([-1.0, -1.0, -9.0], [1.0, 1.0, 5.0]), "around");
        assert_eq!(look.seen(&square(-9.0, 1.0), &SQUARE), [false, false]);
        assert_eq!(look.seen(&square(-4.0, 1.0), &SQUARE), [true, true]);
    }

    #[test]
    fn too_many_questions_hide_nothing() {
        let mut look = look();
        look.add(&square(-5.0, 2.0), &SQUARE);
        look.added();
        let small = ([-1.0, -1.0, -12.0], [1.0, 1.0, -9.0]);
        look.tiles_left = 1000.into();
        assert!(look.hides(small.0, small.1));
        assert!((0..100).any(|_| !look.hides(small.0, small.1)));
        assert!(!look.hides(small.0, small.1));
    }

    #[test]
    fn strange_numbers_hide_nothing_else() {
        let mut look = look();
        for far in [f32::MAX, f32::MIN, f32::INFINITY, f32::NAN] {
            look.add(&[[far; 3], [far, 0.0, -5.0], [0.0, far, -5.0]], &[0, 1, 2]);
            look.seen(&[[far; 3], [far, 0.0, -5.0], [0.0, far, -5.0]], &[0, 1, 2]);
            look.hides([far; 3], [0.0; 3]);
        }
        look.added();
        assert!(!look.hides([-1.0, -1.0, -9.0], [1.0, 1.0, -8.0]));
    }
}
