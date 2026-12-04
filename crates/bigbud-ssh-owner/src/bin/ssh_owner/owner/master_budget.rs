//! One session budget per SSH master.
//!
//! sshd allows `MaxSessions` (default 10) sessions per connection. Every
//! long-lived session of a target that rides its master (terminals, shell
//! leases, providers, OpenCode, Git upload/receive, backend steps and relays,
//! agent control and proxies) counts against one budget, which keeps headroom
//! for one-shot commands (Git status, file reads, folder lists, inspections).
//!
//! A target whose sessions must all ride one master (password, key passphrase
//! or a jump route) refuses past the budget before anything starts: a terminal
//! is `terminal_limit`, any other lease `session_quota` (the client waits for
//! capacity within its deadline). A key target never refuses for the budget: its
//! terminals past it dial their own connection, and OpenSSH falls back to an own
//! connection for any other session the server refuses.

use super::{ErrorCode, Operation, Owner};

/// sshd's default `MaxSessions`.
pub(crate) const MASTER_SESSIONS: usize = 10;
/// Kept free for one-shot commands on the same master.
pub(crate) const ONE_SHOT_HEADROOM: usize = 2;
/// Long-lived sessions one master carries.
pub(crate) const LONG_LIVED_SESSIONS: usize = MASTER_SESSIONS - ONE_SHOT_HEADROOM;

/// Operations that open a long-lived session on the target's master.
pub(super) fn opens_master_session(operation: &Operation) -> bool {
    if let Operation::WorkspaceRead(read) = operation {
        return matches!(
            read.read,
            Some(crate::v1::workspace_read::Read::PreviewStreamOpen(_))
        );
    }
    matches!(
        operation,
        Operation::RunThreadShell(_)
            | Operation::RunProviderWorkspaceShell(_)
            | Operation::RunAcpCommand(_)
            | Operation::RunAcpShell(_)
            | Operation::ProviderLeaseOpen(_)
            | Operation::PiOpen(_)
            | Operation::CodexOpen(_)
            | Operation::OpencodeOpen(_)
            | Operation::GitUploadOpen(_)
            | Operation::TerminalHookRelayOpen(_)
            | Operation::GitReceiveOpen(_)
            | Operation::DeploymentStepOpen(_)
            | Operation::ClientRelayOpen(_)
            | Operation::ClientRelayLeaseOpen(_)
            | Operation::AgentControlOpen(_)
            | Operation::AgentProxyOpen(_)
            | Operation::AgentProxyLeaseOpen(_)
    )
}

impl Owner {
    /// Long-lived sessions on the bound target's master, pending terminal
    /// reservations included (each becomes one).
    pub(super) fn master_sessions_in_use(&mut self) -> usize {
        self.lanes.master_sessions() + self.lanes.terminals.reservation_count()
    }

    /// Whether every session of the bound target must ride its one master.
    pub(super) fn shares_one_master(&self) -> bool {
        self.production
            && self
                .transport
                .as_ref()
                .is_some_and(crate::transport::Transport::terminal_shares_master)
    }

    /// Room for one more long-lived session on a shared-master target.
    pub(super) fn admit_master_session(&mut self, refusal: ErrorCode) -> Result<(), ErrorCode> {
        if self.shares_one_master() && self.master_sessions_in_use() >= LONG_LIVED_SESSIONS {
            return Err(refusal);
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "master_budget.tests.rs"]
mod tests;
