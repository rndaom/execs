//! Decoders for meshoptimizer's vertex (v0/v1) and index (v0/v1) codecs, which Source 2
//! uses for compressed mesh buffers. Ported from meshoptimizer
//! (https://github.com/zeux/meshoptimizer), Copyright (c) 2016-2026 Arseny Kapoulkine, MIT license.

const VERTEX_HEADER: u8 = 0xa0;
const INDEX_HEADER: u8 = 0xe0;
const BLOCK_SIZE_BYTES: usize = 8192;
const BLOCK_MAX_SIZE: usize = 256;
const GROUP_SIZE: usize = 16;
const GROUP_DECODE_LIMIT: usize = 24;
const BITS_V0: [u8; 4] = [0, 2, 4, 8];
const BITS_V1: [u8; 5] = [0, 1, 2, 4, 8];

fn bad() -> String {
    "Mesh buffer is damaged.".into()
}

pub fn decode_vertex_buffer(count: usize, size: usize, src: &[u8]) -> Result<Vec<u8>, String> {
    if size == 0 || size > 256 || !size.is_multiple_of(4) {
        return Err(bad());
    }
    let (&header, rest) = src.split_first().ok_or_else(bad)?;
    if header & 0xf0 != VERTEX_HEADER || header & 0x0f > 1 {
        return Err(bad());
    }
    let version = header & 0x0f;
    let tail_size = size + if version == 0 { 0 } else { size / 4 };
    let tail_pad = tail_size.max(if version == 0 { 32 } else { 24 });
    if rest.len() < tail_pad {
        return Err(bad());
    }
    let tail = &rest[rest.len() - tail_size..];
    let mut last = [0u8; 256];
    last[..size].copy_from_slice(&tail[..size]);
    let channels = &tail[size..];
    let block = ((BLOCK_SIZE_BYTES / size) & !(GROUP_SIZE - 1)).min(BLOCK_MAX_SIZE);
    let mut out = vec![0u8; count.checked_mul(size).ok_or_else(bad)?];
    let end = rest.len() - tail_pad;
    let mut pos = 0usize;
    let mut offset = 0usize;
    while offset < count {
        let n = block.min(count - offset);
        pos = decode_vertex_block(
            rest,
            pos,
            rest.len(),
            &mut out[offset * size..(offset + n) * size],
            n,
            size,
            &mut last,
            channels,
            version,
        )?;
        offset += n;
    }
    if pos != end {
        return Err(bad());
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn decode_vertex_block(
    data: &[u8],
    mut pos: usize,
    end: usize,
    target: &mut [u8],
    count: usize,
    size: usize,
    last: &mut [u8; 256],
    channels: &[u8],
    version: u8,
) -> Result<usize, String> {
    let aligned = (count + GROUP_SIZE - 1) & !(GROUP_SIZE - 1);
    let mut buffer = [0u8; BLOCK_MAX_SIZE * 4];
    let control_size = if version == 0 { 0 } else { size / 4 };
    if end - pos < control_size {
        return Err(bad());
    }
    let control = pos;
    pos += control_size;
    for k in (0..size).step_by(4) {
        let ctrl_byte = if version == 0 {
            0
        } else {
            data[control + k / 4]
        };
        for j in 0..4 {
            let ctrl = (ctrl_byte >> (j * 2)) & 3;
            let dst = &mut buffer[j * count..(j + 1) * count];
            match ctrl {
                3 => {
                    if end - pos < count {
                        return Err(bad());
                    }
                    dst.copy_from_slice(&data[pos..pos + count]);
                    pos += count;
                }
                2 => dst.fill(0),
                _ => {
                    let bits: &[u8] = if version == 0 {
                        &BITS_V0
                    } else {
                        &BITS_V1[ctrl as usize..]
                    };
                    let mut tmp = [0u8; BLOCK_MAX_SIZE];
                    pos = decode_bytes(data, pos, end, &mut tmp[..aligned], bits)?;
                    dst.copy_from_slice(&tmp[..count]);
                }
            }
        }
        let channel = if version == 0 {
            0
        } else {
            *channels.get(k / 4).ok_or_else(bad)?
        };
        let prev = &last[k..k + 4];
        match channel & 3 {
            0 => {
                for byte in 0..4 {
                    let mut p = prev[byte];
                    for i in 0..count {
                        let v = unzigzag8(buffer[byte * count + i]).wrapping_add(p);
                        target[i * size + k + byte] = v;
                        p = v;
                    }
                }
            }
            1 => {
                for half in 0..2 {
                    let mut p = u16::from_le_bytes([prev[half * 2], prev[half * 2 + 1]]);
                    let base = half * 2 * count;
                    for i in 0..count {
                        let raw = u16::from(buffer[base + i])
                            | (u16::from(buffer[base + count + i]) << 8);
                        let v = unzigzag16(raw).wrapping_add(p);
                        target[i * size + k + half * 2..i * size + k + half * 2 + 2]
                            .copy_from_slice(&v.to_le_bytes());
                        p = v;
                    }
                }
            }
            2 => {
                let rot = (32 - u32::from(channel >> 4)) & 31;
                let mut p = u32::from_le_bytes(prev.try_into().unwrap());
                for i in 0..count {
                    let raw = u32::from(buffer[i])
                        | (u32::from(buffer[count + i]) << 8)
                        | (u32::from(buffer[2 * count + i]) << 16)
                        | (u32::from(buffer[3 * count + i]) << 24);
                    let v = raw.rotate_left(rot) ^ p;
                    target[i * size + k..i * size + k + 4].copy_from_slice(&v.to_le_bytes());
                    p = v;
                }
            }
            _ => return Err(bad()),
        }
    }
    last[..size].copy_from_slice(&target[(count - 1) * size..count * size]);
    Ok(pos)
}

fn unzigzag8(v: u8) -> u8 {
    (0u8.wrapping_sub(v & 1)) ^ (v >> 1)
}

fn unzigzag16(v: u16) -> u16 {
    (0u16.wrapping_sub(v & 1)) ^ (v >> 1)
}

fn decode_bytes(
    data: &[u8],
    mut pos: usize,
    end: usize,
    buffer: &mut [u8],
    bits: &[u8],
) -> Result<usize, String> {
    let header_size = (buffer.len() / GROUP_SIZE).div_ceil(4);
    if end - pos < header_size {
        return Err(bad());
    }
    let header = pos;
    pos += header_size;
    for (group, out) in buffer
        .as_chunks_mut::<GROUP_SIZE>()
        .0
        .iter_mut()
        .enumerate()
    {
        if end - pos < GROUP_DECODE_LIMIT {
            return Err(bad());
        }
        let selector = (data[header + group / 4] >> ((group % 4) * 2)) & 3;
        pos = decode_group(data, pos, out, bits[selector as usize]);
    }
    Ok(pos)
}

fn decode_group(data: &[u8], pos: usize, out: &mut [u8], bits: u8) -> usize {
    match bits {
        0 => {
            out.fill(0);
            pos
        }
        8 => {
            out.copy_from_slice(&data[pos..pos + GROUP_SIZE]);
            pos + GROUP_SIZE
        }
        _ => {
            let bits = usize::from(bits);
            let header_bytes = GROUP_SIZE * bits / 8;
            let per_byte = 8 / bits;
            let sentinel = (1u8 << bits) - 1;
            let mut extra = pos + header_bytes;
            for (i, slot) in out.iter_mut().enumerate() {
                let byte = data[pos + i / per_byte];
                let shift = if bits == 1 {
                    // 1-bit groups store values from the lowest bit up.
                    i % 8
                } else {
                    8 - bits * (i % per_byte + 1)
                };
                let enc = (byte >> shift) & sentinel;
                if enc == sentinel {
                    *slot = data[extra];
                    extra += 1;
                } else {
                    *slot = enc;
                }
            }
            extra
        }
    }
}

pub fn decode_index_buffer(count: usize, src: &[u8]) -> Result<Vec<u32>, String> {
    if !count.is_multiple_of(3) || src.len() < 1 + count / 3 + 16 {
        return Err(bad());
    }
    if src[0] & 0xf0 != INDEX_HEADER || src[0] & 0x0f > 1 {
        return Err(bad());
    }
    let version = src[0] & 0x0f;
    let fecmax = if version >= 1 { 13 } else { 15 };
    let mut edges = [[u32::MAX; 2]; 16];
    let mut verts = [u32::MAX; 16];
    let (mut eo, mut vo) = (0usize, 0usize);
    let (mut next, mut last) = (0u32, 0u32);
    let code_end = 1 + count / 3;
    let safe_end = src.len() - 16;
    let aux = &src[safe_end..];
    let mut data = code_end;
    let mut out = Vec::with_capacity(count);

    fn push_vertex(fifo: &mut [u32; 16], off: &mut usize, v: u32, cond: bool) {
        fifo[*off] = v;
        *off = (*off + usize::from(cond)) & 15;
    }
    fn push_edge(fifo: &mut [[u32; 2]; 16], off: &mut usize, a: u32, b: u32) {
        fifo[*off] = [a, b];
        *off = (*off + 1) & 15;
    }
    fn vbyte(src: &[u8], pos: &mut usize) -> Result<u32, String> {
        let mut result = 0u32;
        for i in 0..5 {
            let byte = *src.get(*pos).ok_or_else(bad)?;
            *pos += 1;
            result |= u32::from(byte & 127) << (7 * i);
            if byte < 128 {
                break;
            }
        }
        Ok(result)
    }
    fn index(src: &[u8], pos: &mut usize, last: u32) -> Result<u32, String> {
        let v = vbyte(src, pos)?;
        let d = (v >> 1) ^ 0u32.wrapping_sub(v & 1);
        Ok(last.wrapping_add(d))
    }

    for &codetri in &src[1..code_end] {
        if codetri < 0xf0 {
            let fe = usize::from(codetri >> 4);
            let [a, b] = edges[(eo + 15 - fe) & 15];
            let fec = codetri & 15;
            let c;
            if fec < fecmax {
                let cf = verts[(vo + 15 - usize::from(fec)) & 15];
                c = if fec == 0 { next } else { cf };
                next += u32::from(fec == 0);
                push_vertex(&mut verts, &mut vo, c, fec == 0);
            } else {
                if data > safe_end {
                    return Err(bad());
                }
                c = if fec != 15 {
                    last.wrapping_add((i32::from(fec) * 2 - 27) as u32)
                } else {
                    index(src, &mut data, last)?
                };
                last = c;
                push_vertex(&mut verts, &mut vo, c, true);
            }
            push_edge(&mut edges, &mut eo, c, b);
            push_edge(&mut edges, &mut eo, a, c);
            out.extend_from_slice(&[a, b, c]);
        } else if codetri < 0xfe {
            let codeaux = aux[usize::from(codetri & 15)];
            let feb = usize::from(codeaux >> 4);
            let fec = usize::from(codeaux & 15);
            let a = next;
            next += 1;
            let b = if feb == 0 {
                next
            } else {
                verts[(vo + 16 - feb) & 15]
            };
            next += u32::from(feb == 0);
            let c = if fec == 0 {
                next
            } else {
                verts[(vo + 16 - fec) & 15]
            };
            next += u32::from(fec == 0);
            out.extend_from_slice(&[a, b, c]);
            push_vertex(&mut verts, &mut vo, a, true);
            push_vertex(&mut verts, &mut vo, b, feb == 0);
            push_vertex(&mut verts, &mut vo, c, fec == 0);
            push_edge(&mut edges, &mut eo, b, a);
            push_edge(&mut edges, &mut eo, c, b);
            push_edge(&mut edges, &mut eo, a, c);
        } else {
            if data > safe_end {
                return Err(bad());
            }
            let codeaux = src[data];
            data += 1;
            let fea = if codetri == 0xfe { 0 } else { 15 };
            let feb = usize::from(codeaux >> 4);
            let fec = usize::from(codeaux & 15);
            if codeaux == 0 {
                next = 0;
            }
            let mut a = if fea == 0 {
                next += 1;
                next - 1
            } else {
                0
            };
            let mut b = if feb == 0 {
                next += 1;
                next - 1
            } else {
                verts[(vo + 16 - feb) & 15]
            };
            let mut c = if fec == 0 {
                next += 1;
                next - 1
            } else {
                verts[(vo + 16 - fec) & 15]
            };
            if fea == 15 {
                a = index(src, &mut data, last)?;
                last = a;
            }
            if feb == 15 {
                b = index(src, &mut data, last)?;
                last = b;
            }
            if fec == 15 {
                c = index(src, &mut data, last)?;
                last = c;
            }
            out.extend_from_slice(&[a, b, c]);
            push_vertex(&mut verts, &mut vo, a, true);
            push_vertex(&mut verts, &mut vo, b, feb == 0 || feb == 15);
            push_vertex(&mut verts, &mut vo, c, fec == 0 || fec == 15);
            push_edge(&mut edges, &mut eo, b, a);
            push_edge(&mut edges, &mut eo, c, b);
            push_edge(&mut edges, &mut eo, a, c);
        }
    }
    if data != safe_end {
        return Err(bad());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{decode_index_buffer, decode_vertex_buffer};

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    // Encoded with the meshoptimizer reference encoder from the data below.
    const VERTEX_V0: &str = concat!(
        "a055150000800080008000800080008000800080008000800080008000000055",
        "1500808080808080808080808080808080808080808080808080000000551502",
        "088208820882088208820882088208820882088208820882000000aa2a044545",
        "4434544545645454456544545465454454344545443454454564545445654454",
        "5465454454344545443454454564540000000000005515008080808080808080",
        "8080808080808080808080808080808000000055150208820882088208820882",
        "0882088208820882088208820882000000551500008000800080008000800080",
        "008000800080008000800080000000aa2a044565443454654564543445654434",
        "5465456454344565443454654564543445654434546545645434456544345465",
        "4564540000000000005515020882088208820882088208820882088208820882",
        "0882088200000055150000800080008000800080008000800080008000800080",
        "0080000000551500808080808080808080808080808080808080808080808080",
        "000000aa2a044345643456456564565465654654346543443434434564345645",
        "6564565465654654346543443434434564345645656456000000000000000000",
        "0000000000000000000000000000000000000000000000000000000000",
    );
    const VERTEX_V1: &str = concat!(
        "a155555500000001020101020201010202010102020101020201010202010002",
        "5505008080808080808080808080808080808080808080808080010002551502",
        "088208820882088208820882088208820882088208820882000000aa0a044545",
        "4434544545645454456544545465454454344545443454454564545445654454",
        "546545445434454544345445450f000604050455050080808080808080808080",
        "8080808080808080808080808001000255150208820882088208820882088208",
        "8208820882088208820882000000000000010201010202010102020101020201",
        "01020201010202010002aa0a0445654434546545645434456544345465456454",
        "344565443454654564543445654434546545645434456544345465450f000604",
        "0504551502088208820882088208820882088208820882088208820882000000",
        "0000000102010102020101020201010202010102020101020201000255050080",
        "80808080808080808080808080808080808080808080010002aa0a0443456434",
        "5645656456546565465434654344343443456434564565645654656546543465",
        "43443434434564345645650f0006040506000000000000000000000000000000",
        "000000000000000000",
    );
    const INDEX_V0: &str = concat!(
        "e0fe1f100f100f100f100f100f100f100f100ffe1f100f100f100f100f100f10",
        "0f100f100ffe1f100f100f100f100f100f100f100f100ffe1f100f100f100f10",
        "0f100f100f100f100ffe1f100f100f100f100f100f100f100f100ffe1f100f10",
        "0f100f100f100f100f100f100ffe1f100f100f100f100f100f100f100f100ffe",
        "1f100f100f100f100f100f100f100f100ffe1f100f100f100f100f100f100f10",
        "0f100f0f140202020202020202020f020202020202020202020f020202020202",
        "020202020f020202020202020202020f020202020202020202020f0202020202",
        "02020202020f020202020202020202020f020202020202020202020f02020202",
        "020202020202007687566778a9866589689801690000",
    );
    const INDEX_V1: &str = concat!(
        "e1fe1e100e100e100e100e100e100e100e100efe1e100e100e100e100e100e10",
        "0e100e100efe1e100e100e100e100e100e100e100e100efe1e100e100e100e10",
        "0e100e100e100e100efe1e100e100e100e100e100e100e100e100efe1e100e10",
        "0e100e100e100e100e100e100efe1e100e100e100e100e100e100e100e100efe",
        "1e100e100e100e100e100e100e100e100efe1e100e100e100e100e100e100e10",
        "0e100e0f140f020f020f020f020f020f020f020f02007687566778a986658968",
        "9801690000",
    );

    fn vertices() -> Vec<u8> {
        let mut out = Vec::new();
        for i in 0..100usize {
            for k in 0..12usize {
                let wobble = if k % 4 == 3 { (i * 7) % 5 } else { 0 };
                out.push((i * (k % 3 + 1) / 8 + wobble) as u8);
            }
        }
        out
    }

    fn grid() -> Vec<u32> {
        let mut out = Vec::new();
        for y in 0..9 {
            for x in 0..9 {
                let a = y * 10 + x;
                out.extend([a, a + 1, a + 10, a + 1, a + 11, a + 10]);
            }
        }
        out
    }

    #[test]
    fn decodes_vertex_buffers() {
        for encoded in [VERTEX_V0, VERTEX_V1] {
            assert_eq!(
                decode_vertex_buffer(100, 12, &unhex(encoded)).unwrap(),
                vertices()
            );
        }
    }

    /// The encoder may rotate each triangle's corners, keeping its winding.
    fn canonical(indices: &[u32]) -> Vec<[u32; 3]> {
        indices
            .chunks(3)
            .map(|t| {
                let r = (0..3).min_by_key(|&i| t[i]).unwrap();
                [t[r], t[(r + 1) % 3], t[(r + 2) % 3]]
            })
            .collect()
    }

    #[test]
    fn decodes_index_buffers() {
        for encoded in [INDEX_V0, INDEX_V1] {
            assert_eq!(
                canonical(&decode_index_buffer(486, &unhex(encoded)).unwrap()),
                canonical(&grid())
            );
        }
    }

    #[test]
    fn rejects_damaged_buffers() {
        let mut damaged = unhex(VERTEX_V1);
        damaged.truncate(damaged.len() / 2);
        assert!(decode_vertex_buffer(100, 12, &damaged).is_err());
        let mut damaged = unhex(INDEX_V1);
        damaged[0] = 0;
        assert!(decode_index_buffer(486, &damaged).is_err());
    }
}
