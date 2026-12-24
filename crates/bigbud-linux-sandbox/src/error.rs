//! Typed failures. `reason()` values are a stable contract read by the server.

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SpecError {
    #[error("usage: {0}")]
    Usage(&'static str),
    #[error("missing required flag {0}")]
    Missing(&'static str),
    #[error("flag {0} given more than once")]
    Duplicate(&'static str),
    #[error("invalid value for {0}")]
    Invalid(&'static str),
}

/// Why a sandbox could not be set up. Never a reason to launch with fewer layers.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SandboxError {
    #[error("this platform has no Linux sandbox")]
    PlatformUnsupported,
    #[error("unprivileged user namespaces are restricted on this host (errno {0})")]
    UsernsRestricted(i32),
    #[error("Landlock ABI {0} is too old or unavailable; ABI 3 or newer is required")]
    LandlockUnsupported(i64),
    /// procfs with `subset=pid` could not be mounted (EINVAL: the kernel predates
    /// 5.8; EPERM: the host's own procfs is partly masked, as in most containers).
    #[error("a pid-only procfs (subset=pid) could not be mounted (errno {0})")]
    ProcUnavailable(i32),
    #[error("sandbox setup failed at {stage} (errno {errno})")]
    Setup { stage: &'static str, errno: i32 },
    #[error("probe precondition failed: {0}")]
    ProbeInvalid(&'static str),
    /// A failure reported by a sandboxed child through the setup pipe.
    #[error("sandbox setup failed: {detail}")]
    Reported {
        reason: &'static str,
        detail: String,
    },
}

impl SandboxError {
    pub fn reason(&self) -> &'static str {
        match self {
            Self::PlatformUnsupported => "platform-unsupported",
            Self::UsernsRestricted(_) => "userns-restricted",
            Self::LandlockUnsupported(_) => "landlock-unsupported",
            Self::ProcUnavailable(_) => "proc-unavailable",
            Self::Setup { .. } => "setup-failed",
            Self::ProbeInvalid(_) => "probe-invalid",
            Self::Reported { reason, .. } => reason,
        }
    }

    /// Maps a reason read back from a child to its stable value.
    pub fn known_reason(text: &str) -> &'static str {
        match text {
            "userns-restricted" => "userns-restricted",
            "landlock-unsupported" => "landlock-unsupported",
            "probe-invalid" => "probe-invalid",
            "proc-unavailable" => "proc-unavailable",
            _ => "setup-failed",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::SandboxError;

    #[test]
    fn a_refused_procfs_keeps_its_typed_reason_across_the_setup_pipe() {
        // 22 is EINVAL: a kernel without `subset=pid`.
        let error = SandboxError::ProcUnavailable(22);
        assert_eq!(error.reason(), "proc-unavailable");
        assert_eq!(
            SandboxError::known_reason(error.reason()),
            "proc-unavailable"
        );
        assert_eq!(SandboxError::known_reason("anything-else"), "setup-failed");
    }
}
