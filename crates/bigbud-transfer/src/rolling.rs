/// Computes rsync's 32-bit rolling checksum for one window.
pub fn weak_checksum(bytes: &[u8]) -> u32 {
    let (a, b) = bytes
        .iter()
        .enumerate()
        .fold((0u32, 0u32), |(a, b), (index, byte)| {
            let value = u32::from(*byte);
            let weight = ((bytes.len() - index) & 0xffff) as u32;
            (
                a.wrapping_add(value),
                b.wrapping_add(weight.wrapping_mul(value)),
            )
        });
    (b & 0xffff) << 16 | (a & 0xffff)
}

/// Slides a checksum over a window by removing its first byte and adding the next.
pub fn roll(checksum: u32, outgoing: u8, incoming: u8, window_len: usize) -> u32 {
    let a = checksum & 0xffff;
    let b = checksum >> 16;
    let out = u32::from(outgoing);
    let next_a = a.wrapping_sub(out).wrapping_add(u32::from(incoming)) & 0xffff;
    let width = (window_len & 0xffff) as u32;
    let next_b = b.wrapping_sub(width.wrapping_mul(out)).wrapping_add(next_a) & 0xffff;
    (next_b << 16) | next_a
}
