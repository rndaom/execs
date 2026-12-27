//! Turns the reflections baked into a map, and its light, into the
//! shared-exponent format graphics cards read directly.

use super::super::bsp::{i32_at, index, u16_at, u8_at, V3};

pub struct Cube {
    pub size: u32,
    /// Six faces (+x, -x, +y, -y, +z, -z in map axes), each largest level first.
    pub faces: Vec<Vec<Vec<u8>>>,
}

impl Cube {
    pub fn bytes(&self) -> usize {
        self.faces.iter().flatten().map(Vec::len).sum()
    }
}

/// Linear light to nine bits a channel with one shared exponent.
pub fn shared_exponent(c: V3) -> [u8; 4] {
    let c = c.map(|v| v.clamp(0.0, 65_408.0));
    let top = c[0].max(c[1]).max(c[2]);
    if top < 1e-6 {
        return [0; 4];
    }
    let mut e = (top.log2().floor() as i32 + 1).max(-15);
    if (top / (e as f32 - 9.0).exp2()).round() >= 512.0 {
        e += 1;
    }
    let scale = (9.0 - e as f32).exp2();
    let [r, g, b] = c.map(|v| ((v * scale).round() as u32).min(511));
    (r | g << 9 | b << 18 | ((e + 15) as u32) << 27).to_le_bytes()
}

fn half(v: u16) -> f32 {
    let sign = if v >> 15 == 1 { -1.0 } else { 1.0 };
    let (e, m) = (i32::from(v >> 10 & 31), f32::from(v & 1023));
    sign * match e {
        0 => m * (-24f32).exp2(),
        31 => 65_504.0,
        _ => (1.0 + m / 1024.0) * ((e - 15) as f32).exp2(),
    }
}

/// `None` when the file is not a cube this can read.
pub fn read(b: &[u8]) -> Option<Cube> {
    if b.get(..4)? != b"VTF\0" || i32_at(b, 20) & 0x4000 == 0 {
        return None;
    }
    let (size, format) = (u32::from(u16_at(b, 16)), i32_at(b, 52));
    let step = match format {
        24 => 8,
        0 | 12 | 16 => 4,
        3 => 3,
        _ => return None,
    };
    if size == 0 || size > 512 || u32::from(u16_at(b, 18)) != size {
        return None;
    }
    let minor = i32_at(b, 8);
    let mut at = index(i32_at(b, 12));
    if minor >= 3 {
        for i in 0..index(i32_at(b, 68)).min(64) {
            if b.get(80 + i * 8..83 + i * 8)? == [0x30, 0, 0] {
                at = index(i32_at(b, 84 + i * 8));
            }
        }
    }
    let faces = if minor < 5 && u16_at(b, 26) != 0xffff {
        7
    } else {
        6
    };
    let levels = u32::from(u8_at(b, 56)).clamp(1, 10);
    let mut out = vec![Vec::new(); 6];
    for level in (0..levels).rev() {
        let side = (size >> level).max(1) as usize;
        let one = side * side * step;
        for face in 0..faces {
            let data = b.get(at..at.checked_add(one)?)?;
            at += one;
            let Some(list) = out.get_mut(face) else {
                continue;
            };
            let gamma = |v: u8| (f32::from(v) / 255.0).powf(2.2);
            let level: Vec<u8> = data
                .chunks_exact(step)
                .flat_map(|p| {
                    shared_exponent(match format {
                        24 => [0, 2, 4].map(|i| half(u16_at(p, i))),
                        0 => [0, 1, 2].map(|i| gamma(p[i])),
                        _ => [2, 1, 0].map(|i| gamma(p[i])),
                    })
                })
                .collect();
            list.push(level);
        }
    }
    for face in &mut out {
        face.reverse();
    }
    Some(Cube { size, faces: out })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_exponent_keeps_the_light() {
        for c in [
            [1.0, 0.5, 0.0],
            [6.5, 3.0, 0.2],
            [0.002, 0.001, 0.0],
            [511.9, 1.0, 0.0],
        ] {
            let v = u32::from_le_bytes(shared_exponent(c));
            let scale = ((v >> 27) as f32 - 24.0).exp2();
            for (i, want) in c.into_iter().enumerate() {
                let got = (v >> (9 * i) & 511) as f32 * scale;
                assert!((got - want).abs() <= c[0] / 400.0, "{c:?} {i} {got}");
            }
        }
        assert_eq!(shared_exponent([f32::NAN; 3]).len(), 4);
    }

    #[test]
    fn reads_every_level_of_a_cube() {
        let mut b = vec![0u8; 80];
        b[..4].copy_from_slice(b"VTF\0");
        b[8] = 2;
        b[12] = 80;
        b[16] = 2;
        b[18] = 2;
        b[21] = 0x40;
        b[52] = 12;
        b[56] = 2;
        // Seven faces of one pixel, then seven of four.
        b.extend([255u8, 0, 0, 255].repeat(7 * 5));
        let cube = read(&b).unwrap();
        assert_eq!((cube.size, cube.faces.len()), (2, 6));
        assert_eq!(
            cube.faces[5].iter().map(Vec::len).collect::<Vec<_>>(),
            [16, 4]
        );
        assert_eq!(cube.faces[0][1], shared_exponent([0.0, 0.0, 1.0]));
        for end in 0..b.len() {
            assert!(read(&b[..end]).is_none());
        }
    }
}
