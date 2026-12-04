//! A host that cannot be reached at all: OpenSSH's own connect-phase diagnostics,
//! before any key exchange or authentication, as a typed owner error.
//!
//! Matched on OpenSSH's fixed `ssh: connect to host <h> port <p>: <reason>` and
//! `ssh: Could not resolve hostname <h>: ...` lines only, anchored at the line start, so
//! a remote command's own text never decides it. The host is compared, never kept or logged.
//!
//! A line about a host other than the target came from a hop (a ProxyCommand's own `ssh`,
//! or a jump leg): that is `jump_host_unreachable`, never blamed on the target.

use crate::v1::ErrorCode;

/// The OS reasons OpenSSH appends to a failed `connect(2)`, and the cause each means.
const CONNECT_REASONS: &[(&str, ErrorCode)] = &[
    ("Operation timed out", ErrorCode::TargetUnreachableTimedOut),
    ("Connection timed out", ErrorCode::TargetUnreachableTimedOut),
    ("Connection refused", ErrorCode::TargetUnreachableRefused),
    ("No route to host", ErrorCode::TargetUnreachableNoRoute),
    (
        "Network is unreachable",
        ErrorCode::TargetUnreachableNoRoute,
    ),
    ("Host is down", ErrorCode::TargetUnreachableNoRoute),
];

/// Lines only an `ssh` whose transport is a proxy pipe writes after its proxy failed: with
/// one of them, a connect line came from the proxy (a hop), not from this `ssh`.
const PROXIED_MARKERS: &[&str] = &[
    "kex_exchange_identification:",
    "ssh_exchange_identification:",
    "banner exchange:",
    "Connection closed by UNKNOWN",
];

/// The unreachable cause OpenSSH reported in `stderr`, if any of its lines is a
/// connect-phase failure. A name that does not resolve is `target_host_unresolved`; a
/// failure behind a proxy pipe is `jump_host_unreachable`.
pub(crate) fn unreachable_failure(stderr: &str) -> Option<ErrorCode> {
    unreachable_failure_for(stderr, None)
}

/// As [`unreachable_failure`], and a line naming a host other than `target` (the address the
/// owner passed to `ssh`) is a hop's failure too.
pub(crate) fn unreachable_failure_for(stderr: &str, target: Option<&str>) -> Option<ErrorCode> {
    let lines = || stderr.lines().map(|line| line.trim_end_matches('\r'));
    let proxied = lines().any(|line| {
        PROXIED_MARKERS
            .iter()
            .any(|marker| line.starts_with(marker))
    });
    let (host, code) = lines().find_map(line_failure)?;
    let other_host = target.is_some_and(|target| !same_host(host, target));
    Some(if proxied || other_host {
        ErrorCode::JumpHostUnreachable
    } else {
        code
    })
}

/// A jump host's refusal to open the forward to the next hop because that hop could not be
/// reached from it (`channel <n>: open failed: connect failed: <reason>`), as that hop's cause.
#[cfg(any(unix, test))]
pub(crate) fn forward_failure(text: &str) -> Option<ErrorCode> {
    text.lines()
        .map(|line| line.trim_end_matches('\r'))
        .find_map(|line| {
            let (_, reason) = line.split_once(": open failed: connect failed: ")?;
            if line.starts_with("channel ") {
                reason_code(reason)
            } else {
                None
            }
        })
}

/// The cause as seen from a hop: a jump host that could not be reached is never the target.
#[cfg(any(unix, test))]
pub(crate) fn as_hop(code: ErrorCode) -> ErrorCode {
    if is_unreachable(code) || code == ErrorCode::TargetHostUnresolved {
        ErrorCode::JumpHostUnreachable
    } else {
        code
    }
}

fn line_failure(line: &str) -> Option<(&str, ErrorCode)> {
    if let Some(rest) = line.strip_prefix("ssh: Could not resolve hostname ") {
        let host = rest.split_once(": ").map_or(rest, |(host, _)| host);
        return Some((host, ErrorCode::TargetHostUnresolved));
    }
    // `ssh: connect to host <h> port <p>: <reason>`; the host may itself contain ':' (IPv6),
    // so the reason is what follows the port.
    let rest = line.strip_prefix("ssh: connect to host ")?;
    let (host, after_port) = rest.rsplit_once(" port ")?;
    let (port, reason) = after_port.split_once(": ")?;
    if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    reason_code(reason).map(|code| (host, code))
}

fn reason_code(reason: &str) -> Option<ErrorCode> {
    CONNECT_REASONS
        .iter()
        .find(|(text, _)| reason.trim() == *text)
        .map(|(_, code)| *code)
}

fn same_host(printed: &str, target: &str) -> bool {
    let bare = |host: &str| {
        host.trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase()
    };
    bare(printed) == bare(target)
}

/// Whether `code` says a host could not be reached (timed out, refused, no route, or a jump
/// host on the way): no connection to the target was made, so nothing ran on it.
#[cfg(any(unix, test))]
pub(crate) fn is_unreachable(code: ErrorCode) -> bool {
    matches!(
        code,
        ErrorCode::TargetUnreachableTimedOut
            | ErrorCode::TargetUnreachableRefused
            | ErrorCode::TargetUnreachableNoRoute
            | ErrorCode::JumpHostUnreachable
    )
}

#[cfg(test)]
#[path = "ssh_unreachable.tests.rs"]
mod tests;
