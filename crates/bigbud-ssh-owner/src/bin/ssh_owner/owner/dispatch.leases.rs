//! Production lease and peer verbs, split from `dispatch.rs` by concern. Each
//! lane keeps its own module; non-POSIX owners refuse every one of them.

use super::super::{ErrorCode, Operation, Outcome, Owner};

impl Owner {
    pub(in crate::owner) fn dispatch_production_lease(
        &mut self,
        operation: Operation,
    ) -> Result<Outcome, ErrorCode> {
        match operation {
            // W2 T-backend production leases (owner/backend.rs).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::DeploymentStepOpen(_)
            | Operation::DeploymentStepStatus(_)
            | Operation::DeploymentStepCancel(_)
            | Operation::ClientRelayLeaseOpen(_)
            | Operation::ClientRelayLeaseStatus(_)
            | Operation::ClientRelayLeaseClose(_)) => self.dispatch_backend(operation),
            // U25 remote-agent control leases (owner/agent_control.rs).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::AgentControlOpen(_)
            | Operation::AgentControlStatus(_)
            | Operation::AgentControlCancel(_)
            | Operation::AgentProxyLeaseOpen(_)
            | Operation::AgentProxyLeaseStatus(_)
            | Operation::AgentProxyLeaseClose(_)) => self.dispatch_agent_control(operation),
            // In-app password and key passphrase (owner/credential.rs).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::InspectCredential(_)
            | Operation::CredentialUnlockOpen(_)
            | Operation::CredentialUnlockCommit(_)
            | Operation::CredentialLock(_)
            | Operation::KeyboardInteractiveBegin(_)
            | Operation::KeyboardInteractiveAnswer(_)
            | Operation::KeyboardInteractiveCancel(_)) => self.execute_credential(operation),
            // W2 T-prov production provider leases (owner/provider_lease.rs).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::ProbeProvider(_)
            | Operation::ProviderLeaseOpen(_)
            | Operation::ProviderLeaseStatus(_)
            | Operation::ProviderLeaseClose(_)) => self.execute_provider_lease(operation),
            // W2 T-shell production exec leases (see `owner/shell_lease.rs`).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::RunThreadShell(_)
            | Operation::RunProviderWorkspaceShell(_)
            | Operation::RunAcpCommand(_)
            | Operation::RunAcpShell(_)
            | Operation::ShellStatus(_)
            | Operation::ShellClose(_)) => self.dispatch_shell(operation),
            // U24 production peer enrollment and relay (owner-wide).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::EnsurePeerCoordinatorKey(_)
            | Operation::InspectPeerHostKey(_)
            | Operation::ApprovePeerPin(_)
            | Operation::RevokePeerPin(_)) => self.dispatch_peer_enrollment(operation),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::PeerRelayOpen(_)
            | Operation::PeerRelayStatus(_)
            | Operation::PeerRelayClose(_)) => self.dispatch_peer_relay(operation),
            // Non-POSIX owners: every lease and peer verb is refused.
            _ => Err(ErrorCode::OperationDenied),
        }
    }
}
