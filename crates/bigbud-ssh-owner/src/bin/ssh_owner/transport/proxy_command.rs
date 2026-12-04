//! U27 step 4: an approved "other" `ProxyCommand` as this target's connector.
//!
//! OpenSSH runs it with its own `sh -c` (the resolved absolute executable in
//! place of the first word) under the request deadline; the executable is
//! re-hashed before every SSH launch, and a changed digest refuses the launch
//! with `proxyCommandChanged`. A host key is observed through the command,
//! never by a direct keyscan.

use super::host_key::HostKey;
use super::{ErrorCode, Transport};
use crate::config::proxy_gate::ProxyCandidate;
use std::ffi::OsString;
use std::time::Instant;

impl Transport {
    pub(super) fn approved_proxy(&self) -> Option<&ProxyCandidate> {
        self.policy.as_ref()?.proxy.as_ref()
    }

    /// `ProxyCommand=<command>` for an SSH child, or `None` for no proxy.
    /// OpenSSH expands `%` again, so a literal `%` is doubled.
    pub(super) fn proxy_command_option(&self) -> Result<Option<OsString>, ErrorCode> {
        let Some(proxy) = self.approved_proxy() else {
            return Ok(None);
        };
        proxy.revalidate()?;
        Ok(Some(
            format!("ProxyCommand={}", proxy.command.replace('%', "%%")).into(),
        ))
    }

    pub(super) fn observe_via_proxy(&self, deadline: Instant) -> Result<Vec<HostKey>, ErrorCode> {
        let root = self.proxy_root.get().ok_or(ErrorCode::OwnerUnavailable)?;
        super::posix_master::jump::probe_production::probe_direct(self, root, deadline)
    }
}
