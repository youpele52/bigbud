//! Inspect a bounded amount of local OpenSSH diagnostic output after failure.
//! An unavailable or ambiguous diagnostic never changes the transport outcome.

use super::{ErrorCode, LOST, UNAVAILABLE};
use std::{os::fd::OwnedFd, os::unix::net::UnixDatagram, process::Stdio};

pub(in crate::transport::posix_master) struct Diagnostics(UnixDatagram);

impl Diagnostics {
    pub(super) fn new() -> Result<(Self, Stdio), ErrorCode> {
        let (reader, writer) = UnixDatagram::pair().map_err(|_| UNAVAILABLE)?;
        reader.set_nonblocking(true).map_err(|_| UNAVAILABLE)?;
        // Diagnostics must never keep the SSH child blocked, even if it or
        // the remote sends more text than the kernel buffer can hold.
        writer.set_nonblocking(true).map_err(|_| UNAVAILABLE)?;
        Ok((Self(reader), Stdio::from(OwnedFd::from(writer))))
    }

    /// Discards every diagnostic already received, so the next inspection reads only what
    /// this leg's master writes from now on (an older refusal never decides a later loss).
    pub(in crate::transport::posix_master) fn drain(&self) {
        let mut bytes = [0; 2048];
        // Bounded: a non-blocking socket ends at `WouldBlock`; a flooding child cannot pin us.
        for _ in 0..1024 {
            if self.0.recv(&mut bytes).is_err() {
                return;
            }
        }
    }

    /// This leg's master refused to forward to the next leg: the jump host's own
    /// `AllowTcpForwarding no` or `PermitOpen` refusal, which OpenSSH reports as
    /// "administratively prohibited". A destination that is merely unreachable
    /// ("connect failed") is not a refusal.
    pub(in crate::transport::posix_master) fn forward_refused(&self) -> bool {
        let mut bytes = [0; 2048];
        for _ in 0..16 {
            let Ok(count) = self.0.recv(&mut bytes) else {
                return false;
            };
            let Some(data) = bytes.get(..count) else {
                return false;
            };
            const REFUSED: &[u8] = b"administratively prohibited";
            if data.windows(REFUSED.len()).any(|window| window == REFUSED) {
                return true;
            }
        }
        false
    }

    pub(super) fn classify(&self, error: ErrorCode) -> ErrorCode {
        if error != LOST {
            return error;
        }
        let mut bytes = [0; 2048];
        for _ in 0..16 {
            let Ok(count) = self.0.recv(&mut bytes) else {
                break;
            };
            let Some(data) = bytes.get(..count) else {
                break;
            };
            // Stock C-locale client, strict checking and an existing exact
            // Ed25519 pin. Never treat banners or status as auth acceptance.
            if data.split(|&b| b == b'\n').any(|line| {
                line == b"Host key verification failed.\r"
                    || line == b"Host key verification failed."
            }) {
                return ErrorCode::HostKeyChanged;
            }
        }
        error
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn leg_printing(text: &str) -> Diagnostics {
        let (diagnostics, stderr) = Diagnostics::new().unwrap();
        let status = Command::new("/bin/sh")
            .args(["-c", "printf '%s\\n' \"$1\" >&2", "sh", text])
            .stderr(stderr)
            .status()
            .unwrap();
        assert!(status.success());
        diagnostics
    }

    #[test]
    fn a_jump_host_refusing_to_forward_is_told_from_an_unreachable_destination() {
        assert!(
            leg_printing("channel 2: open failed: administratively prohibited: open failed")
                .forward_refused()
        );
        assert!(
            !leg_printing("channel 2: open failed: connect failed: Connection refused")
                .forward_refused()
        );
        assert!(!Diagnostics::new().unwrap().0.forward_refused());
    }

    #[test]
    fn a_drained_refusal_never_decides_a_later_forward() {
        let (reader, writer) = UnixDatagram::pair().unwrap();
        reader.set_nonblocking(true).unwrap();
        let diagnostics = Diagnostics(reader);
        writer
            .send(b"channel 2: open failed: administratively prohibited: open failed\n")
            .unwrap();
        diagnostics.drain();
        // The earlier refusal is gone: a later loss is not a route refusal.
        assert!(!diagnostics.forward_refused());
        // Text written after the drain is still read.
        writer
            .send(b"channel 3: open failed: administratively prohibited: open failed\n")
            .unwrap();
        assert!(diagnostics.forward_refused());
    }
}
