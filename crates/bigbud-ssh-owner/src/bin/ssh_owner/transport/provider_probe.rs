use std::time::{Duration, Instant};

use super::{ErrorCode, Transport, process, provider_exit};
use crate::v1::OwnerProviderVersion;

// W2 T-prov production probe and lease constructor (kept beside the proof
// probe so `transport.rs` does not grow).
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "provider_lease.rs"]
mod provider_lease;

impl Transport {
    /// Caller must supply only the command from the startup-bound provider recipe.
    pub(in super::super) fn probe_bound_provider(
        &self,
        recipe: &str,
        timeout: Duration,
        stream_limit: usize,
    ) -> Result<OwnerProviderVersion, ErrorCode> {
        self.revalidate_policy()?;
        let deadline = Instant::now() + timeout;
        let mut pinned = self.pinned_ssh("-T")?;
        pinned.command.args(["-n", "--", self.host(), recipe]);
        let output =
            process::run_with_combined_output_limit(pinned.command, deadline, 2 * stream_limit)
                .map_err(|failure| match failure {
                    process::Failure::TimedOut | process::Failure::Io => ErrorCode::TransportLost,
                    process::Failure::Spawn => ErrorCode::OwnerUnavailable,
                })?;
        if output.truncated
            || output.stdout.len() > stream_limit
            || output.stderr.len() > stream_limit
        {
            return Err(ErrorCode::InvalidOperands);
        }
        let code = provider_exit(output.status.code(), &output.stderr)?;
        Ok(OwnerProviderVersion {
            code: Some(code),
            stdout: String::from_utf8(output.stdout).map_err(|_| ErrorCode::ListInvalidOutput)?,
            stderr: String::from_utf8(output.stderr).map_err(|_| ErrorCode::ListInvalidOutput)?,
        })
    }
}
