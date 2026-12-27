//! Finds out what the camera really sees, so that only those surfaces get
//! large pictures. Walls hide most of a map, and a map only knows that by room.

use super::super::bsp::{add, cross, dot, mul, rows, spread, sub, unit, V3};
use super::super::places::Camera;

pub const WIDE: usize = 800;
pub const TALL: usize = 360;
const NEAR: f32 = 0.1;
/// Pixels looked at for one view. Whatever is left then counts as seen.
pub const MAX_PIXELS: usize = 1_000_000_000;

pub struct Shape<'s> {
    pub points: &'s [V3],
    pub triangles: &'s [u32],
    /// Hides what is behind it.
    pub solid: bool,
    /// Drawn behind everything else, however close.
    pub behind: bool,
}

pub struct View {
    eye: V3,
    axes: [V3; 3],
    scale: [f32; 2],
}

/// The cameras, of which the first may also drift to the side by `step`.
pub fn views(cameras: &[Camera], step: f32) -> Vec<View> {
    let mut views = Vec::new();
    for (i, camera) in cameras.iter().enumerate() {
        let steps = [[0.0, 0.0], [1.0, 0.0], [-1.0, 0.0], [0.0, 0.6], [0.0, -0.3]];
        let steps = &steps[..if i == 0 { 5 } else { 1 }];
        views.extend(steps.iter().map(|&by| view(camera, by.map(|v| v * step))));
    }
    views
}

/// Which triangles show up from any of the cameras, per shape.
pub fn seen(shapes: &[Shape], cameras: &[Camera], step: f32) -> Vec<Vec<bool>> {
    let views = views(cameras, step);
    let mut found = spread(&views, |v| look(shapes, v, MAX_PIXELS)).into_iter();
    let mut out = found.next().unwrap_or_default();
    for more in found {
        for (a, b) in out.iter_mut().flatten().zip(more.iter().flatten()) {
            *a |= b;
        }
    }
    out
}

fn view(camera: &Camera, [x, y]: [f32; 2]) -> View {
    let ahead = unit(sub(camera.target, camera.pos));
    let right = unit(cross(ahead, [0.0, 1.0, 0.0]));
    let up = cross(right, ahead);
    // Wide enough for the widest screens, with room to look around a little.
    let tall = (camera.fov.clamp(5.0, 120.0) / 2.0).to_radians().tan() * 1.25;
    let wide = tall * 2.4;
    View {
        eye: add(camera.pos, add(mul(right, x), [0.0, y, 0.0])),
        axes: [right, up, ahead],
        scale: [WIDE as f32 / 2.0 / wide, TALL as f32 / 2.0 / tall],
    }
}

impl View {
    /// Where a point is on the screen, and its closeness. That is below zero
    /// for whatever isn't in front.
    pub fn project(&self, p: V3) -> V3 {
        let p = sub(p, self.eye);
        let z = dot(p, self.axes[2]);
        if z < NEAR {
            return [0.0, 0.0, -1.0];
        }
        [
            WIDE as f32 / 2.0 + dot(p, self.axes[0]) / z * self.scale[0],
            TALL as f32 / 2.0 - dot(p, self.axes[1]) / z * self.scale[1],
            1.0 / z,
        ]
    }
}

fn look(shapes: &[Shape], view: &View, mut left: usize) -> Vec<Vec<bool>> {
    let screens: Vec<Vec<V3>> = shapes
        .iter()
        .map(|s| s.points.iter().map(|&p| view.project(p)).collect())
        .collect();
    let mut depth = vec![0f32; WIDE * TALL];
    for (shape, screen) in shapes.iter().zip(&screens) {
        if shape.solid && !shape.behind {
            for t in rows::<3, _>(shape.triangles) {
                let c = corners(screen, t);
                left = left.saturating_sub(pixels(c));
                if left == 0 {
                    break;
                }
                draw(c, |i, z| {
                    depth[i] = depth[i].max(z);
                    false
                });
            }
        }
    }
    shapes
        .iter()
        .zip(&screens)
        .map(|(shape, screen)| {
            let triangles = rows::<3, _>(shape.triangles);
            triangles
                .map(|t| {
                    let c = corners(screen, t);
                    let cut = c.iter().filter(|p| p[2] < 0.0).count();
                    if cut > 0 {
                        // Reaches behind the camera, so it is right beside it.
                        return cut < 3;
                    }
                    left = left.saturating_sub(pixels(c));
                    if left == 0 {
                        return true;
                    }
                    draw(c, |i, z| {
                        if shape.behind {
                            depth[i] == 0.0
                        } else {
                            z * 1.01 >= depth[i]
                        }
                    })
                })
                .collect()
        })
        .collect()
}

pub fn corners(screen: &[V3], t: &[u32]) -> [V3; 3] {
    [t[0], t[1], t[2]].map(|i| screen[i as usize])
}

/// The most pixels `draw` may go through for a triangle.
pub fn pixels([a, b, c]: [V3; 3]) -> usize {
    let side = |i: usize, top: usize| {
        let low = a[i].min(b[i]).min(c[i]).clamp(0.0, top as f32);
        let high = a[i].max(b[i]).max(c[i]).clamp(0.0, top as f32);
        (high - low) as usize + 1
    };
    let beside = |i: usize, top: usize| {
        let all = [a[i], b[i], c[i]];
        all.iter().all(|v| *v < 0.0) || all.iter().all(|v| *v > top as f32)
    };
    let behind = [a, b, c].iter().any(|p| p[2] < 0.0);
    if behind || beside(0, WIDE) || beside(1, TALL) {
        return 1;
    }
    side(0, WIDE) * side(1, TALL)
}

/// Visits the pixels of a triangle with their closeness until `visit` says stop.
pub fn draw([a, b, c]: [V3; 3], mut visit: impl FnMut(usize, f32) -> bool) -> bool {
    if a[2] < 0.0 || b[2] < 0.0 || c[2] < 0.0 {
        return false;
    }
    let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let low = |i: usize, top: usize| {
        (a[i].min(b[i]).min(c[i]) - 0.5)
            .ceil()
            .clamp(0.0, top as f32) as usize
    };
    let high = |i: usize, top: usize| {
        (a[i].max(b[i]).max(c[i]) + 0.5)
            .floor()
            .clamp(0.0, top as f32) as usize
    };
    // Slivers and specks between pixels still count where they are.
    if area.abs() < 1.0 {
        let (x, y) = (low(0, WIDE), low(1, TALL));
        return x < WIDE && y < TALL && visit(y * WIDE + x, a[2].max(b[2]).max(c[2]));
    }
    let step = |p: V3, q: V3| [(p[1] - q[1]) / area, (q[0] - p[0]) / area];
    let (du, dv) = (step(b, c), step(c, a));
    let (across, down) = (low(0, WIDE)..high(0, WIDE), low(1, TALL)..high(1, TALL));
    if across.is_empty() {
        return false;
    }
    for y in down {
        let py = y as f32 + 0.5;
        for x in across.clone() {
            let px = x as f32 + 0.5;
            let u = (px - b[0]) * du[0] + (py - b[1]) * du[1];
            let v = (px - c[0]) * dv[0] + (py - c[1]) * dv[1];
            let w = 1.0 - u - v;
            if u >= 0.0
                && v >= 0.0
                && w >= 0.0
                && visit(y * WIDE + x, u * a[2] + v * b[2] + w * c[2])
            {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walls_hide_what_is_behind_them() {
        let square = |z: f32, half: f32| {
            [[-half, -half], [half, -half], [half, half], [-half, half]].map(|[x, y]| [x, y, z])
        };
        let triangles = [0, 1, 2, 0, 2, 3];
        let shape = |points, solid, behind| Shape {
            points,
            triangles: &triangles,
            solid,
            behind,
        };
        let (wall, hidden, wider) = (square(-5.0, 2.0), square(-9.0, 1.0), square(-9.0, 20.0));
        let back = square(4.0, 1.0);
        let camera = Camera {
            pos: [0.0; 3],
            target: [0.0, 0.0, -1.0],
            fov: 60.0,
        };
        let found = seen(
            &[
                shape(&wall, true, false),
                shape(&hidden, false, false),
                shape(&wider, true, false),
                shape(&back, true, false),
                shape(&hidden, true, true),
            ],
            &[camera],
            0.2,
        );
        assert_eq!(found[0], [true, true]);
        assert_eq!(found[1], [false, false]);
        assert_eq!(found[2], [true, true]);
        assert_eq!(found[3], [false, false]);
        assert_eq!(found[4], [false, false]);
    }

    #[test]
    fn triangles_that_are_not_drawn_take_no_pixels() {
        let square = |z: f32, half: f32| {
            [[-half, -half], [half, -half], [half, half], [-half, half]].map(|[x, y]| [x, y, z])
        };
        // One passes the camera on its right, the other is beside the picture.
        let passing = [[1.0, -1.0, 5.0], [1.0, 1.0, 5.0], [1.0, 0.0, -5.0]];
        let beside = [[90.0, -9.0, -5.0], [90.0, 9.0, -5.0], [99.0, 0.0, -5.0]];
        let (wall, hidden) = (square(-5.0, 2.0), square(-9.0, 1.0));
        let (many, two) = ([0, 1, 2].repeat(100), [0, 1, 2, 0, 2, 3]);
        let shape = |points, triangles| Shape {
            points,
            triangles,
            solid: true,
            behind: false,
        };
        let shapes = [
            shape(&passing, &many),
            shape(&beside, &many),
            shape(&wall, &two),
            shape(&hidden, &two),
        ];
        let camera = Camera {
            pos: [0.0; 3],
            target: [0.0, 0.0, -1.0],
            fov: 60.0,
        };
        let found = look(&shapes, &view(&camera, [0.0; 2]), 2 * WIDE * TALL);
        assert_eq!(found[1], [false; 100]);
        assert_eq!(found[2], [true, true]);
        assert_eq!(found[3], [false, false]);
    }

    #[test]
    fn too_much_to_look_through_counts_as_seen() {
        let square =
            |z: f32| [[-9.0, -9.0], [9.0, -9.0], [9.0, 9.0], [-9.0, 9.0]].map(|[x, y]| [x, y, z]);
        let walls = [square(-2.0), square(-3.0)];
        let triangles = [0, 1, 2, 0, 2, 3].repeat(10);
        let shapes = walls.each_ref().map(|points| Shape {
            points,
            triangles: &triangles,
            solid: true,
            behind: false,
        });
        let camera = Camera {
            pos: [0.0; 3],
            target: [0.0, 0.0, -1.0],
            fov: 60.0,
        };
        let hidden = |left: usize| {
            let found = look(&shapes, &view(&camera, [0.0; 2]), left);
            found[1].iter().filter(|seen| !**seen).count()
        };
        assert_eq!(hidden(MAX_PIXELS), 20);
        assert!((1..20).contains(&hidden(70 * WIDE * TALL)));
        assert_eq!(hidden(WIDE * TALL), 0);
    }
}
