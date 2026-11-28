use std::io::{Read, Write};

use super::{ErrorCode, Owner, Pipe, RunResult};
use crate::v1::{Connection, ConnectionState, reply::Outcome};

impl Owner {
    pub(super) fn revoke_network_leases(&mut self) -> Result<(), ErrorCode> {
        // E4c: cut-off patch uploads' staged files go while the master still runs (bounded,
        // best effort; anything left waits for the next request or the host's own sweep).
        if let Some(transport) = self.transport.as_ref() {
            self.lanes.workspace_patch.clean_up(transport);
        }
        // One failed local reap cannot skip the other owned transport's cleanup.
        let terminal = self.revoke_terminal();
        let agent = self.revoke_agent_proxy();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let opencode = self.revoke_opencode();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let opencode = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let shell = self.lanes.shell.revoke();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let shell = Ok(());
        let picker = self.retire_picker_master();
        // U27: the bound jump target's leg masters, last leg first.
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let route = self
            .transport
            .as_ref()
            .map_or(Ok(()), crate::transport::Transport::retire_jump_route);
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let route = Ok(());
        terminal
            .and(agent)
            .and(opencode)
            .and(shell)
            .and(picker)
            .and(route)
    }

    /// A writer handoff or a launcher retirement is owner-wide: every target's
    /// leases are torn down. A durable Disconnect stays per-target and uses
    /// [`Owner::revoke_network_leases`] for the bound target only.
    pub(super) fn revoke_all_network_leases(&mut self) -> Result<(), ErrorCode> {
        let active = self.revoke_network_leases();
        let cached = self.targets.revoke_cached_lanes();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let peer = self.peer.relays.revoke();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let peer = Ok(());
        active.and(cached).and(peer)
    }

    pub(super) fn transition<R: Read, W: Write>(
        &mut self,
        pipe: &mut Pipe<R, W>,
        id: &[u8],
        disconnected: bool,
    ) -> RunResult<Result<Outcome, ErrorCode>> {
        #[cfg(target_os = "linux")]
        if let Some(picker) = &mut self.jump_picker {
            picker.revoke_challenge();
        }
        // A fenced terminal start: confirm its child is gone first (or, unidentifiable,
        // forget it on the user's explicit Disconnect). Recorded, value-free.
        match self.lanes.settle_terminal_fence(disconnected) {
            Ok(Some(event)) => eprintln!(r#"{{"event":"{event}"}}"#),
            Ok(None) => {}
            Err(error) => return Ok(Err(error)),
        }
        if !disconnected {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if self.opencode_prevents_connect() {
                return Ok(Err(ErrorCode::OperationDenied));
            }
            // A redundant Connect must not orphan a live or retained lease by
            // changing its generation without first retiring it explicitly.
            if self.lanes.terminals.has_live() {
                return Ok(Err(ErrorCode::OperationDenied));
            }
            if let Some(proxy) = self.lanes.agent_proxy.as_mut() {
                match proxy.status() {
                    Ok(status) if status.closed => {}
                    Ok(_) => return Ok(Err(ErrorCode::OperationDenied)),
                    Err(_) => return Ok(Err(ErrorCode::OutcomeUnknown)),
                }
            }
        }
        if !disconnected && let Err(error) = self.retire_picker_master() {
            return Ok(Err(error));
        }
        let result = self
            .storage
            .transition(pipe, &self.target, id, disconnected)?;
        self.grants.revoke_pending();
        self.trust.revoke();
        self.lanes.terminals.clear_reservations();
        Ok(result.and_then(|generation| {
            // The durable transition already happened. Fence old requests even if
            // cleanup cannot positively confirm the reap; never acknowledge success then.
            self.generation = generation;
            self.reset_guarded_write();
            self.reconnect.reset();
            if disconnected {
                self.revoke_network_leases()?;
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if let Some(master) = &mut self.lanes.master {
                master.transition_committed();
            }
            #[cfg(target_os = "linux")]
            if let Some(picker) = &mut self.jump_picker {
                picker.transition_committed();
            }
            let state = if disconnected {
                ConnectionState::Disconnected
            } else {
                ConnectionState::Connected
            };
            Ok(Outcome::Connection(Connection {
                state: state.into(),
            }))
        }))
    }
}
