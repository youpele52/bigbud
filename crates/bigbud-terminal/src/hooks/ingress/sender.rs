//! One-shot producer transport for the private local-socket ingress ABI.
use crate::hooks::frame::{FRAME_BYTES, Frame};
use crate::hooks::local_socket::LocalStream;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

const CAPABILITY_BYTES: usize = 32;
const CAPABILITY_HEX_BYTES: usize = CAPABILITY_BYTES * 2;
const SEND_DEADLINE: Duration = Duration::from_millis(100);

/// Send one normalized ingress frame using the lowercase-hex launch capability ABI.
///
/// Returns `Ok(true)` only when ingress admitted the frame, `Ok(false)` when it refused it,
/// and an I/O error when transport or framing failed. The operation is attempted once and has
/// one deadline covering connect, request write, half-close, and reply read.
pub fn send(socket_path: impl AsRef<Path>, capability_hex: &str, frame: Frame) -> io::Result<bool> {
    let capability = decode_capability(capability_hex)?;
    let deadline = Instant::now()
        .checked_add(SEND_DEADLINE)
        .ok_or_else(|| io::Error::other("terminal hook send deadline overflow"))?;

    let mut stream = LocalStream::connect(socket_path.as_ref(), deadline)?;
    let mut request = [0u8; CAPABILITY_BYTES + FRAME_BYTES];
    request[..CAPABILITY_BYTES].copy_from_slice(&capability);
    frame.write_to(&mut request[CAPABILITY_BYTES..])?;
    stream.write_all_before(&request, deadline)?;
    stream.shutdown_write()?;

    let mut reply = [0u8; 1];
    stream.read_exact_before(&mut reply, deadline)?;
    match reply[0] {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid terminal ingress reply",
        )),
    }
}

fn decode_capability(encoded: &str) -> io::Result<[u8; CAPABILITY_BYTES]> {
    let bytes = encoded.as_bytes();
    if bytes.len() != CAPABILITY_HEX_BYTES {
        return Err(invalid_capability());
    }
    let mut capability = [0u8; CAPABILITY_BYTES];
    for (index, pair) in bytes.chunks_exact(2).enumerate() {
        let Some(high) = pair.first().and_then(|digit| hex_digit(*digit)) else {
            return Err(invalid_capability());
        };
        let Some(low) = pair.get(1).and_then(|digit| hex_digit(*digit)) else {
            return Err(invalid_capability());
        };
        let Some(byte) = capability.get_mut(index) else {
            return Err(invalid_capability());
        };
        *byte = (high << 4) | low;
    }
    Ok(capability)
}

fn hex_digit(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        _ => None,
    }
}

fn invalid_capability() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "invalid terminal ingress capability",
    )
}

#[cfg(all(test, unix))]
#[path = "sender.tests.rs"]
mod tests;
