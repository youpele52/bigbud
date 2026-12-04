//! Direct SSH terminal hook relay: one lease per target and generation.
//!
//! The owner compiles one fixed remote script that execs the target's managed
//! agent (`$HOME/.bigbud/agent/bin/current --terminal-hook-relay`), publishes a
//! private socket like the Git upload lease, and relays bytes without reading
//! them. The lease lives in the target's lanes, so a stale generation or another
//! target cannot observe or close it, and target retirement reaps it.
use super::{
    ErrorCode, Outcome, Owner,
    lease_worker::{Signals, Worker},
};
use crate::{
    Token,
    owner_git_upload::{self, Outcome as WorkerOutcome},
    v1::{TerminalHookRelayOpen, TerminalHookRelayPhase as Phase, TerminalHookRelayState},
};

/// Exit 12: no managed agent; anything else is the relay's own exit status.
const SCRIPT: &str = r#"set -u
binary="$HOME/.bigbud/agent/bin/current"
test -x "$binary" || exit 12
exec "$binary" --terminal-hook-relay"#;

pub(crate) struct Lease {
    token: Token,
    socket_path: String,
    worker: Worker<WorkerOutcome>,
}

impl Lease {
    fn reply(&mut self) -> Outcome {
        let mut socket_path = None;
        let mut exit_code = None;
        let phase = match self.worker.settled() {
            Some(WorkerOutcome::Exited(code)) => match u32::try_from(code) {
                Ok(code) if code <= 254 => {
                    exit_code = Some(code);
                    Phase::Exited
                }
                _ => Phase::Lost,
            },
            Some(WorkerOutcome::Cancelled) => Phase::Closed,
            Some(WorkerOutcome::Lost) => Phase::Lost,
            Some(WorkerOutcome::Rejected(_)) => Phase::Rejected,
            Some(WorkerOutcome::Unconfirmed) => Phase::Unconfirmed,
            None if self.worker.is_streaming() => Phase::Streaming,
            None => {
                socket_path = Some(self.socket_path.clone());
                Phase::Listening
            }
        };
        Outcome::TerminalHookRelay(TerminalHookRelayState {
            lease: self.token.to_vec(),
            phase: phase.into(),
            socket_path,
            exit_code,
        })
    }

    pub(super) fn settled_cleanly(&mut self) -> bool {
        self.worker
            .settled()
            .is_some_and(|outcome| !matches!(outcome, WorkerOutcome::Unconfirmed))
    }

    pub(crate) fn retire(&mut self) -> Result<(), ErrorCode> {
        match self.worker.retire() {
            Some(WorkerOutcome::Unconfirmed) | None => Err(ErrorCode::OutcomeUnknown),
            Some(_) => Ok(()),
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if self.worker.settled().is_none() {
            let _ = self.retire();
        }
    }
}

impl Owner {
    /// One live relay per target on the target's own pinned trust policy. The
    /// request selects no command, argument, environment or socket path.
    pub(super) fn open_terminal_hook_relay(
        &mut self,
        request: TerminalHookRelayOpen,
    ) -> Result<Outcome, ErrorCode> {
        let token: Token = *<&Token>::try_from(request.lease.as_slice())
            .map_err(|_| ErrorCode::InvalidOperands)?;
        if self
            .lanes
            .terminal_hook_relay
            .as_mut()
            .is_some_and(|lease| !lease.settled_cleanly())
        {
            return Err(ErrorCode::OperationDenied);
        }
        // The relay is optional and opens before its pane reserves a terminal slot.
        if self.shares_one_master()
            && self.master_sessions_in_use() + 2 > super::master_budget::LONG_LIVED_SESSIONS
        {
            return Err(ErrorCode::SessionQuota);
        }
        self.lanes.terminal_hook_relay = None;
        let transport = super::present(&self.transport)?;
        let host = transport.host().to_owned();
        let pinned = transport.pinned_git_upload_ssh()?;
        let command = format!("/bin/sh -c {}", owner_git_upload::quote(SCRIPT));
        let (socket, listener) =
            owner_git_upload::listen().map_err(|_| ErrorCode::OwnerUnavailable)?;
        let socket_path = socket
            .path()
            .to_str()
            .ok_or(ErrorCode::OwnerUnavailable)?
            .to_owned();
        let worker = Worker::spawn(
            "bigbud-terminal-hook-relay",
            WorkerOutcome::Unconfirmed,
            move |signals: Signals| {
                // The relay lives as long as the terminals it observes: no stream cap.
                owner_git_upload::run_until(
                    pinned,
                    &host,
                    &command,
                    socket,
                    listener,
                    || signals.cancelled(),
                    || signals.streaming(),
                    None,
                )
            },
        )
        .map_err(|_| ErrorCode::OwnerUnavailable)?;
        let mut lease = Lease {
            token,
            socket_path,
            worker,
        };
        let outcome = lease.reply();
        self.lanes.terminal_hook_relay = Some(lease);
        Ok(outcome)
    }

    pub(super) fn observe_terminal_hook_relay(
        &mut self,
        token: &[u8],
        close: bool,
    ) -> Result<Outcome, ErrorCode> {
        let lease = self
            .lanes
            .terminal_hook_relay
            .as_mut()
            .filter(|lease| lease.token.as_slice() == token)
            .ok_or(ErrorCode::OperationDenied)?;
        if close {
            lease.retire()?;
        }
        let reply = lease.reply();
        if let Some(WorkerOutcome::Rejected(code)) = lease.worker.settled() {
            return Err(code);
        }
        Ok(reply)
    }
}

#[cfg(test)]
#[path = "terminal_hook_relay.tests.rs"]
mod lease_tests;

#[cfg(test)]
mod tests {
    use super::SCRIPT;

    #[test]
    fn remote_script_is_fixed_and_execs_only_the_managed_agent_relay() {
        assert!(SCRIPT.contains(r#"binary="$HOME/.bigbud/agent/bin/current""#));
        assert!(SCRIPT.ends_with(r#"exec "$binary" --terminal-hook-relay"#));
        assert!(!SCRIPT.contains('\''));
    }
}
