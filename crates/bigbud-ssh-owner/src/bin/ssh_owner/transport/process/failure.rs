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
    } else {
        ErrorCode::TransportLost
    }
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
}
