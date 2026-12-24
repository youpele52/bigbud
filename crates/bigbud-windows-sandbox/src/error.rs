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
/// `code` values are Win32 error codes (or HRESULTs where noted).
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SandboxError {
    #[error("this platform has no Windows sandbox")]
    PlatformUnsupported,
    #[error("the launcher is running elevated; run it as a standard user")]
    Elevated,
    #[error("AppContainer profile could not be created or derived (HRESULT {0:#010x})")]
    AppContainerUnavailable(u32),
    #[error("sandbox setup failed at {stage} (Windows error {code})")]
    Setup { stage: &'static str, code: u32 },
    #[error("probe precondition failed: {0}")]
    ProbeInvalid(&'static str),
}

impl SandboxError {
    pub fn reason(&self) -> &'static str {
        match self {
            Self::PlatformUnsupported => "platform-unsupported",
            Self::Elevated => "elevated",
            Self::AppContainerUnavailable(_) => "appcontainer-unavailable",
            Self::Setup { .. } => "setup-failed",
            Self::ProbeInvalid(_) => "probe-invalid",
        }
    }
}
