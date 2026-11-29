//! SSH client failure text to a typed owner error. Matched on OpenSSH's own
//! fixed diagnostics only; the order puts security signals first.

use crate::v1::ErrorCode;

pub(crate) fn ssh_failure(stderr: &[u8]) -> ErrorCode {
    let stderr = String::from_utf8_lossy(stderr);
    // A host-key failure is a security signal: it wins over every other text.
    if stderr.contains("Host key verification failed")
        || stderr.contains("no matching host key type found")
    {
        ErrorCode::HostKeyChanged
    // A jump host that refuses to forward (`AllowTcpForwarding no`, `PermitOpen`, a
    // refused `-W`): the same "administratively prohibited" text, but the connection to
    // the destination never started. A route refusal, not capacity: retrying cannot help.
    } else if jump_forward_refused(&stderr) {
        ErrorCode::RouteUnavailable
    // A destination `MaxSessions` refusal is a quota condition, not an
    // authentication failure, even when the same message also mentions auth.
    } else if stderr.contains("open failed: administratively prohibited")
        || stderr.contains("MaxSessions")
        || stderr.contains("Too many sessions")
    {
        ErrorCode::SessionQuota
    // A key target's fallback dial after a refused mux session still reports
    // its own failed authentication.
    } else if stderr.contains("Permission denied (") {
        ErrorCode::AuthRequired
    // The master refused a mux session; nothing else went wrong.
    } else if stderr.contains("Session open refused by peer") {
        ErrorCode::SessionQuota
    // The host could not be reached at all (connect phase, before any key exchange).
    } else if let Some(unreachable) = crate::ssh_unreachable::unreachable_failure(&stderr) {
        unreachable
    } else {
        ErrorCode::TransportLost
    }
}

/// The fixed line openings of OpenSSH's own client diagnostics. A remote command may also
/// exit 255 on its own, and its stderr may mention "Connection refused" anywhere: only a
/// line that *starts* like OpenSSH's own makes an exit 255 an SSH failure.
const SSH_LINE_PREFIXES: &[&str] = &[
    "ssh: ",
    "kex_exchange_identification:",
    "ssh_exchange_identification:",
    "banner exchange:",
    "Connection closed by ",
    "Connection reset by ",
    "Connection timed out during banner exchange",
    "Connection to ",
    "Host key verification failed",
    "Unable to negotiate with ",
    "Permission denied (",
    "stdio forwarding failed",
    "session request failed:",
    "mux_client",
    "muxclient:",
    "Control socket ",
    "ControlSocket ",
    "client_loop:",
    "packet_write_wait:",
    "ssh_dispatch_run_fatal:",
    "Timeout, server ",
    "Received disconnect from ",
    "Disconnected from ",
];

/// One stderr line OpenSSH itself wrote: a fixed opening, `channel <n>: open failed:`, or
/// `<user>@<host>: Permission denied (`.
fn is_ssh_line(line: &str) -> bool {
    if SSH_LINE_PREFIXES
        .iter()
        .any(|prefix| line.starts_with(prefix))
    {
        return true;
    }
    if let Some(rest) = line.strip_prefix("channel ") {
        let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        if after.len() < rest.len() && after.starts_with(": open failed:") {
            return true;
        }
    }
    line.split_once(": Permission denied (")
        .is_some_and(|(who, _)| who.contains('@') && !who.contains(char::is_whitespace))
}

/// Only OpenSSH's own lines of `stderr`, in order (a provider's own text is dropped).
fn ssh_lines(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr)
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .filter(|line| is_ssh_line(line))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Whether an exit 255's stderr is SSH's own failure rather than the remote command's.
pub(crate) fn is_ssh_diagnostic(stderr: &[u8]) -> bool {
    String::from_utf8_lossy(stderr)
        .lines()
        .any(|line| is_ssh_line(line.trim_end_matches('\r')))
}

/// A provider command's exit status. Only SSH's own diagnostics make an exit 255 an SSH
/// failure (and so possibly a lost connection); a provider that exits 255 by itself is a
/// typed provider failure (its non-zero code), never a reconnect. The failure is classified
/// on SSH's own lines only, so provider text never decides it.
pub(crate) fn provider_exit(status: Option<i32>, stderr: &[u8]) -> Result<i32, ErrorCode> {
    match status {
        Some(255) if is_ssh_diagnostic(stderr) => Err(ssh_failure(ssh_lines(stderr).as_bytes())),
        Some(code @ 0..=255) => Ok(code),
        _ => Err(ErrorCode::TransportLost),
    }
}

/// A forwarding channel the jump host refused, before any key exchange with the
/// destination: OpenSSH's own `stdio forwarding failed`, or an "administratively
/// prohibited" channel refusal followed by the destination stream closing pre-kex.
fn jump_forward_refused(stderr: &str) -> bool {
    stderr.contains("stdio forwarding failed")
        || (stderr.contains("open failed: administratively prohibited")
            && (stderr.contains("kex_exchange_identification")
                || stderr.contains("Connection closed by UNKNOWN")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_sessions_maps_to_quota_never_auth() {
        for stderr in [
            b"open failed: administratively prohibited: open failed".as_slice(),
            b"Received disconnect from 127.0.0.1: Too many sessions".as_slice(),
            b"sshd: error: MaxSessions exceeded".as_slice(),
            b"Permission denied (publickey). open failed: administratively prohibited".as_slice(),
            // A refused mux session whose fallback cannot dial (shared-master target).
            b"session request failed: Session open refused by peer\r\nConnection closed by UNKNOWN port 65535".as_slice(),
        ] {
            assert!(matches!(ssh_failure(stderr), ErrorCode::SessionQuota));
        }
        // Mixed output: a host-key failure and a fallback's failed authentication
        // are never hidden behind the mux refusal.
        assert!(matches!(
            ssh_failure(b"session request failed: Session open refused by peer\r\nHost key verification failed."),
            ErrorCode::HostKeyChanged
        ));
        assert!(matches!(
            ssh_failure(b"session request failed: Session open refused by peer\r\nPermission denied (publickey)."),
            ErrorCode::AuthRequired
        ));
        assert!(matches!(
            ssh_failure(b"MaxSessions\r\nHost key verification failed."),
            ErrorCode::HostKeyChanged
        ));
        assert!(matches!(
            ssh_failure(b"Permission denied (publickey)."),
            ErrorCode::AuthRequired
        ));
    }

    #[test]
    fn a_jump_host_refusing_to_forward_is_a_route_refusal_not_capacity() {
        for stderr in [
            b"channel 0: open failed: administratively prohibited: open failed\r\nstdio forwarding failed\r\nkex_exchange_identification: Connection closed by remote host\r\nConnection closed by UNKNOWN port 65535".as_slice(),
            b"stdio forwarding failed".as_slice(),
            b"channel 0: open failed: administratively prohibited: open failed\r\nkex_exchange_identification: Connection closed by remote host".as_slice(),
        ] {
            assert!(matches!(ssh_failure(stderr), ErrorCode::RouteUnavailable));
        }
        // A destination `MaxSessions` refusal after key exchange stays capacity.
        assert!(matches!(
            ssh_failure(b"channel 1: open failed: administratively prohibited: open failed"),
            ErrorCode::SessionQuota
        ));
        // A host-key failure still wins.
        assert!(matches!(
            ssh_failure(b"stdio forwarding failed\r\nHost key verification failed."),
            ErrorCode::HostKeyChanged
        ));
    }

    #[test]
    fn an_unreachable_host_is_typed_but_never_hides_a_more_specific_failure() {
        assert_eq!(
            ssh_failure(b"ssh: connect to host 10.0.0.5 port 22: Operation timed out\r\n"),
            ErrorCode::TargetUnreachableTimedOut
        );
        assert_eq!(
            provider_exit(
                Some(255),
                b"ssh: connect to host 10.0.0.5 port 22: Connection refused"
            ),
            Err(ErrorCode::TargetUnreachableRefused)
        );
        // A refused mux session whose fallback cannot dial stays capacity.
        assert_eq!(
            ssh_failure(b"session request failed: Session open refused by peer\nssh: connect to host 10.0.0.5 port 22: Connection refused"),
            ErrorCode::SessionQuota
        );
        assert_eq!(
            ssh_failure(b"ssh: connect to host 10.0.0.5 port 22: Connection refused\nHost key verification failed."),
            ErrorCode::HostKeyChanged
        );
    }

    #[test]
    fn only_ssh_text_makes_an_exit_255_an_ssh_failure() {
        assert!(is_ssh_diagnostic(
            b"client_loop: send disconnect: Broken pipe"
        ));
        assert!(is_ssh_diagnostic(
            b"ssh: connect to host 10.0.0.1 port 22: Connection refused"
        ));
        assert!(!is_ssh_diagnostic(b"codex: error: unknown flag --version"));
        assert!(!is_ssh_diagnostic(b""));
        // Line-anchored: OpenSSH's phrases inside a provider's own text are not SSH's.
        for provider in [
            b"Error: Connection refused (127.0.0.1:4096)".as_slice(),
            b"fetch failed: Connection reset by peer".as_slice(),
            b"warn: Broken pipe\nretrying: Operation timed out".as_slice(),
            b"open /tmp/x: Permission denied (os error 13)".as_slice(),
            b"note: MaxSessions is a server setting".as_slice(),
        ] {
            assert!(!is_ssh_diagnostic(provider));
        }
        for ssh in [
            b"kex_exchange_identification: read: Connection reset by peer".as_slice(),
            b"Connection closed by 10.0.0.1 port 22\r\n".as_slice(),
            b"dev@box: Permission denied (publickey,password).".as_slice(),
            b"channel 0: open failed: administratively prohibited: open failed".as_slice(),
            b"mux_client_request_session: session request failed: Session open refused by peer"
                .as_slice(),
            b"provider log line\nReceived disconnect from 10.0.0.1 port 22:2: Too many sessions"
                .as_slice(),
        ] {
            assert!(is_ssh_diagnostic(ssh));
        }
    }

    #[test]
    fn a_provider_exit_255_is_a_lost_connection_only_with_ssh_text() {
        assert_eq!(provider_exit(Some(255), b"codex: error: bad flag"), Ok(255));
        assert_eq!(
            provider_exit(Some(255), b"client_loop: send disconnect: Broken pipe"),
            Err(ErrorCode::TransportLost)
        );
        assert_eq!(
            provider_exit(Some(255), b"Error: Connection refused (127.0.0.1:4096)"),
            Ok(255)
        );
        // A provider's own "Permission denied (" never turns a lost connection into a sign-in.
        assert_eq!(
            provider_exit(
                Some(255),
                b"open /x: Permission denied (os error 13)\nclient_loop: send disconnect: Broken pipe"
            ),
            Err(ErrorCode::TransportLost)
        );
        assert_eq!(
            provider_exit(Some(255), b"dev@box: Permission denied (publickey)."),
            Err(ErrorCode::AuthRequired)
        );
        assert_eq!(provider_exit(Some(3), b""), Ok(3));
        assert_eq!(provider_exit(None, b""), Err(ErrorCode::TransportLost));
    }
}
