//! Why a host key scan reached nothing: `ssh-keyscan` stays silent about a failed
//! connect, so a scan that found no key asks the kernel directly with one bounded TCP
//! connect to the same address and port. Carries no host; never logs one.

use super::ErrorCode;
use std::{
    io::ErrorKind,
    net::{SocketAddr, TcpStream},
    time::{Duration, Instant},
};

/// The longest extra wait for the probe. A refused or unroutable host answers at once; a host
/// that drops packets runs this out, which is itself the answer.
const PROBE_LIMIT: Duration = Duration::from_secs(2);

/// The unreachable cause of a failed scan of `address` that started at `started` with a
/// `scan_timeout`, or `TransportLost` when the host accepts TCP (the scan failed otherwise).
/// The probe always asks (within what is left of `deadline`); only when no time is left does
/// a scan that ran out its own bound count as timed out.
pub(super) fn scan_failure(
    address: SocketAddr,
    started: Instant,
    scan_timeout: Duration,
    deadline: Instant,
) -> ErrorCode {
    let limit = PROBE_LIMIT.min(deadline.saturating_duration_since(Instant::now()));
    if !limit.is_zero() {
        return connect_failure(address, limit);
    }
    if started.elapsed() + Duration::from_millis(500) >= scan_timeout {
        ErrorCode::TargetUnreachableTimedOut
    } else {
        ErrorCode::TransportLost
    }
}

/// One bounded TCP connect as the owner's error: refused, timed out or no route; reachable is
/// `TransportLost` (the caller's failure was not about reaching the host).
pub(super) fn connect_failure(address: SocketAddr, limit: Duration) -> ErrorCode {
    match TcpStream::connect_timeout(&address, limit) {
        Ok(_) => ErrorCode::TransportLost,
        Err(error) => match error.kind() {
            ErrorKind::ConnectionRefused => ErrorCode::TargetUnreachableRefused,
            ErrorKind::TimedOut | ErrorKind::WouldBlock => ErrorCode::TargetUnreachableTimedOut,
            ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => {
                ErrorCode::TargetUnreachableNoRoute
            }
            _ if error.raw_os_error() == Some(libc::EHOSTDOWN) => {
                ErrorCode::TargetUnreachableNoRoute
            }
            _ => ErrorCode::TransportLost,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, TcpListener};

    fn closed_loopback_port() -> SocketAddr {
        // Bind then drop: the port is free and nothing listens on it.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.local_addr().unwrap()
    }

    #[test]
    fn a_closed_port_is_refused_at_once() {
        let address = closed_loopback_port();
        let started = Instant::now();
        assert_eq!(
            connect_failure(address, Duration::from_secs(2)),
            ErrorCode::TargetUnreachableRefused
        );
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_listening_port_is_not_unreachable() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert_eq!(
            connect_failure(listener.local_addr().unwrap(), Duration::from_secs(2)),
            ErrorCode::TransportLost
        );
    }

    #[test]
    fn a_scan_that_ran_out_its_bound_is_still_probed_while_time_is_left() {
        let ran_out = Instant::now().checked_sub(Duration::from_secs(10)).unwrap();
        let later = Instant::now() + Duration::from_secs(5);
        // A host that answers is not "timed out" just because the scan was slow.
        assert_eq!(
            scan_failure(
                closed_loopback_port(),
                ran_out,
                Duration::from_secs(10),
                later
            ),
            ErrorCode::TargetUnreachableRefused
        );
        // No time left: the scan's own bound decides, without a probe.
        let now = Instant::now();
        assert_eq!(
            scan_failure(
                closed_loopback_port(),
                ran_out,
                Duration::from_secs(10),
                now
            ),
            ErrorCode::TargetUnreachableTimedOut
        );
        assert_eq!(
            scan_failure(closed_loopback_port(), now, Duration::from_secs(10), now),
            ErrorCode::TransportLost
        );
    }

    #[test]
    fn a_quick_scan_failure_is_classified_by_the_probe_within_its_bound() {
        let deadline = Instant::now() + Duration::from_secs(5);
        assert_eq!(
            scan_failure(
                closed_loopback_port(),
                Instant::now(),
                Duration::from_secs(10),
                deadline
            ),
            ErrorCode::TargetUnreachableRefused
        );
        // A blackholed address (TEST-NET-1, never routed) ends within the probe bound.
        let started = Instant::now();
        let code = scan_failure(
            SocketAddr::from(([192, 0, 2, 1], 22)),
            started,
            Duration::from_secs(10),
            deadline,
        );
        assert!(started.elapsed() < PROBE_LIMIT + Duration::from_millis(500));
        assert!(
            matches!(
                code,
                ErrorCode::TargetUnreachableTimedOut | ErrorCode::TargetUnreachableNoRoute
            ),
            "{code:?}"
        );
    }
}
