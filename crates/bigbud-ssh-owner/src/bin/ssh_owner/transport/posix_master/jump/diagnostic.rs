//! Inspect a bounded amount of local OpenSSH diagnostic output after failure.
//! An unavailable or ambiguous diagnostic never changes the transport outcome.

use super::{ErrorCode, LOST, UNAVAILABLE};
use std::{os::fd::OwnedFd, os::unix::net::UnixDatagram, process::Stdio};

pub(in crate::transport::posix_master) struct Diagnostics(UnixDatagram);

impl Diagnostics {
    pub(in crate::transport::posix_master) fn new() -> Result<(Self, Stdio), ErrorCode> {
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

    /// Up to 16 diagnostics received so far (bounded: at most 32 KiB), as text.
    fn received(&self) -> String {
        let mut bytes = [0; 2048];
        let mut text = String::new();
        for _ in 0..16 {
            let Ok(count) = self.0.recv(&mut bytes) else {
                break;
            };
            let Some(data) = bytes.get(..count) else {
                break;
            };
            text.push_str(&String::from_utf8_lossy(data));
            if !text.ends_with('\n') {
                text.push('\n');
            }
        }
        text
    }

    /// This leg's master refused to forward to the next leg: the jump host's own
    /// `AllowTcpForwarding no` or `PermitOpen` refusal, which OpenSSH reports as
    /// "administratively prohibited". A destination that is merely unreachable
    /// ("connect failed") is not a refusal.
    #[cfg(test)]
    pub(in crate::transport::posix_master) fn forward_refused(&self) -> bool {
        self.forward_failure() == Some(ErrorCode::RouteUnavailable)
    }

    /// Why this leg's jump host did not open the forward to the next hop: its refusal
    /// (`route_unavailable`), or the next hop being unreachable from it (that hop's cause).
    pub(in crate::transport::posix_master) fn forward_failure(&self) -> Option<ErrorCode> {
        let text = self.received();
        if text.contains("administratively prohibited") {
            return Some(ErrorCode::RouteUnavailable);
        }
        crate::ssh_unreachable::forward_failure(&text)
    }

    /// A lost dial as the host's own unreachable cause, when OpenSSH reported one (connect
    /// phase: timed out, refused, no route, or a name that did not resolve). A line about
    /// another host than `target` (a ProxyCommand's hop) is the jump host's. Any other
    /// error, or a loss without such a line, is returned unchanged.
    pub(in crate::transport::posix_master) fn unreachable(
        &self,
        error: ErrorCode,
        target: &str,
    ) -> ErrorCode {
        if error != LOST {
            return error;
        }
        crate::ssh_unreachable::unreachable_failure_for(&self.received(), Some(target))
            .unwrap_or(error)
    }

    /// A leg's lost dial: a host-key failure first, else why its host could not be reached.
    /// A `hop` leg's host is a jump host, never the target.
    pub(super) fn classify(&self, error: ErrorCode, hop: bool) -> ErrorCode {
        if error != LOST {
            return error;
        }
        let text = self.received();
        // Stock C-locale client, strict checking and an existing exact
        // Ed25519 pin. Never treat banners or status as auth acceptance.
        if text
            .lines()
            .any(|line| line.trim_end_matches('\r') == "Host key verification failed.")
        {
            return ErrorCode::HostKeyChanged;
        }
        match crate::ssh_unreachable::unreachable_failure(&text) {
            Some(code) if hop => crate::ssh_unreachable::as_hop(code),
            Some(code) => code,
            None => error,
        }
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
    fn a_lost_dial_keeps_the_unreachable_cause_and_a_host_key_failure_wins() {
        let lost = leg_printing("ssh: connect to host 10.0.0.5 port 22: Operation timed out");
        let target = "10.0.0.5";
        assert_eq!(
            lost.unreachable(LOST, target),
            ErrorCode::TargetUnreachableTimedOut
        );
        let lost = leg_printing("ssh: connect to host 10.0.0.5 port 22: No route to host");
        assert_eq!(
            lost.classify(LOST, false),
            ErrorCode::TargetUnreachableNoRoute
        );
        // A jump leg's own host is a jump host, never the target.
        let hop = leg_printing("ssh: connect to host 10.0.0.7 port 22: Operation timed out");
        assert_eq!(hop.classify(LOST, true), ErrorCode::JumpHostUnreachable);
        // A ProxyCommand hop's line names another host than the target.
        let proxied = leg_printing("ssh: connect to host 10.0.0.7 port 22: Operation timed out");
        assert_eq!(
            proxied.unreachable(LOST, target),
            ErrorCode::JumpHostUnreachable
        );
        // Only a lost dial is explained; another error is returned unchanged.
        let refused = leg_printing("ssh: connect to host 10.0.0.5 port 22: Connection refused");
        assert_eq!(refused.unreachable(UNAVAILABLE, target), UNAVAILABLE);
        let kex = leg_printing("kex_exchange_identification: x");
        assert_eq!(kex.unreachable(LOST, target), LOST);
        // A host-key failure wins over an unreachable line.
        let both = leg_printing(
            "ssh: connect to host 10.0.0.5 port 22: Connection refused\nHost key verification failed.",
        );
        assert_eq!(both.classify(LOST, false), ErrorCode::HostKeyChanged);
        // A jump host that could not reach the next hop names that hop's cause.
        let forward = leg_printing("channel 2: open failed: connect failed: Connection refused");
        assert_eq!(
            forward.forward_failure(),
            Some(ErrorCode::TargetUnreachableRefused)
        );
    }

    /// The real client against a closed loopback port, through the master's own capture:
    /// refused at once, and named so, instead of an unexplained loss after the ready bound.
    #[test]
    fn real_ssh_to_a_closed_loopback_port_is_refused_at_once() {
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let (diagnostics, stderr) = Diagnostics::new().unwrap();
        let started = std::time::Instant::now();
        let status = Command::new("/usr/bin/ssh")
            .args([
                "-F",
                "/dev/null",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=8",
            ])
            .args([
                "-o",
                "UserKnownHostsFile=/dev/null",
                "-o",
                "ConnectionAttempts=1",
            ])
            .args(["-p", &port.to_string(), "127.0.0.1", "true"])
            .env_clear()
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(stderr)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(255));
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(
            diagnostics.unreachable(LOST, "127.0.0.1"),
            ErrorCode::TargetUnreachableRefused
        );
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
