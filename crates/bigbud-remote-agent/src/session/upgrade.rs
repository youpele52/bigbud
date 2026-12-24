//! A terminal host's state across an in-place upgrade (terminal engine plan, Phase 3). The old
//! program calls [`AgentSession::export_host`] while terminals are frozen; the new one calls
//! [`AgentSession::restore_host`] before it accepts anyone.

use std::os::fd::{OwnedFd, RawFd};

use bigbud_protocol::handoff::{self as wire, HANDOFF_FORMAT, HostHandoff, decode_message};

use super::pty_handlers::{PtyPaneIdentity, PtySession};
use super::pty_lifecycle::EXPORT_BUDGET;
use super::*;
use crate::pty::{PtyHandle, PtyJob, PtyTransfer, TransferError};

#[path = "upgrade.codec.rs"]
pub(in crate::session) mod codec;

fn remaining_ms(at: Instant, now: Instant) -> u64 {
    u64::try_from(at.saturating_duration_since(now).as_millis()).unwrap_or(u64::MAX)
}

fn after(now: Instant, remaining_ms: u64) -> Instant {
    now.checked_add(Duration::from_millis(remaining_ms))
        .unwrap_or(now)
}

/// The descriptors an upgraded host must find open, in the order they are claimed.
pub(crate) struct HostExport {
    pub handoff: HostHandoff,
    pub masters: Vec<RawFd>,
}

/// A validated handoff: everything decodes, so only the system itself can still fail.
pub(crate) struct DecodedHost {
    handoff: HostHandoff,
    ptys: Vec<PtyTransfer>,
}

impl DecodedHost {
    pub(crate) fn decode(mut handoff: HostHandoff) -> Result<Self, &'static str> {
        if handoff.format != HANDOFF_FORMAT {
            return Err("unsupported handoff format");
        }
        if handoff.agent_epoch.is_empty() {
            return Err("missing epoch");
        }
        decode_message::<v1::HostPolicy>(&handoff.host_policy).ok_or("host policy")?;
        for notice in &handoff.notices {
            decode_message::<v1::PtyLifecycleNotice>(notice).ok_or("notice")?;
        }
        let ptys = handoff
            .terminals
            .iter_mut()
            .map(codec::pty_from_wire)
            .collect::<Option<Vec<_>>>()
            .ok_or("terminal record")?;
        for lifecycle in handoff
            .terminals
            .iter()
            .filter_map(|terminal| terminal.lifecycle.as_ref())
        {
            if lifecycle.activity.is_none() || lifecycle.responder.is_none() {
                return Err("terminal lifecycle record");
            }
            if let Some(screen) = &lifecycle.screen {
                crate::terminal_screen::ScreenModel::restore(screen)
                    .map_err(|_| "terminal screen")?;
            }
        }
        Ok(Self { handoff, ptys })
    }

    pub(crate) fn epoch(&self) -> &str {
        &self.handoff.agent_epoch
    }

    pub(crate) fn listener_fd(&self) -> RawFd {
        self.handoff.listener_fd
    }

    /// One entry per terminal: its master descriptor while it runs.
    pub(crate) fn master_fds(&self) -> Vec<Option<RawFd>> {
        self.handoff
            .terminals
            .iter()
            .map(|terminal| terminal.master_fd)
            .collect()
    }

    pub(crate) fn exit_when_orphaned_and_empty(&self) -> bool {
        self.handoff.exit_when_orphaned_and_empty
    }
}

impl AgentSession {
    /// Work whose outcome only this program can settle. Stable codes, shown in logs.
    fn upgrade_blocker(&self) -> Option<&'static str> {
        let local = self
            .terminal_host
            .as_ref()
            .is_some_and(|host| host.local_desktop_host() && !host.terminal_helper());
        if !local {
            return Some("not-a-local-host");
        }
        if !self.accepting_work {
            return Some("stopping");
        }
        if self.process_operations.has_live_operations() {
            return Some("process-active");
        }
        if !self.transfer_sessions.is_empty()
            || !self.pending_transfer_files.is_empty()
            || !self.pending_transfer_ids.is_empty()
            || !self.patch_uploads.is_empty()
        {
            return Some("transfer-active");
        }
        if self.has_managed_service_account() {
            return Some("managed-service");
        }
        if !crate::pty::pending_cleanup_settled() {
            return Some("terminal-cleanup");
        }
        if crate::terminal_hook_remote::active() {
            return Some("agent-hooks-active");
        }
        None
    }

    /// Saves the host. Nothing changes here, so a refusal leaves the host as it was.
    pub(crate) fn export_host(
        &mut self,
        frozen: &pty::freeze::Frozen<'_>,
    ) -> Result<HostExport, &'static str> {
        if let Some(blocker) = self.upgrade_blocker() {
            return Err(blocker);
        }
        self.prune_pty_sessions();
        let host = self.terminal_host.clone().ok_or("not-a-local-host")?;
        let deadline = Instant::now() + EXPORT_BUDGET;
        // Screens first: they release the last query replies, which count as pending input.
        let mut screens = HashMap::new();
        for (id, session) in &self.pty_sessions {
            if let Some(lifecycle) = &session.lifecycle {
                let through = session
                    .handle
                    .snapshot()
                    .map_err(|_| "terminal-unavailable")?
                    .next_sequence
                    .saturating_sub(1);
                screens.insert(id.clone(), lifecycle.export_screen(through, deadline)?);
            }
        }
        while !crate::pty::input_idle() {
            if Instant::now() >= deadline {
                return Err("input-pending");
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        let now = Instant::now();
        let mut masters = Vec::new();
        let mut terminals = Vec::with_capacity(self.pty_sessions.len());
        for (id, session) in &self.pty_sessions {
            let (pty, master) = session.handle.export(frozen).map_err(|error| match error {
                TransferError::Closing => "terminal-closing",
                TransferError::InputPending => "input-pending",
                TransferError::Unavailable => "terminal-unavailable",
            })?;
            masters.extend(master);
            let mut terminal = codec::pty_to_wire(pty, master).ok_or("input-pending")?;
            if let Some(lifecycle) = &session.lifecycle {
                let mut record = lifecycle.export(deadline)?;
                record.screen = screens.remove(id).flatten();
                terminal.lifecycle = Some(record);
            }
            terminal.request_digest = session.request_digest.clone();
            terminal.remaining_ms = session.expires_at.map(|at| remaining_ms(at, now));
            terminal.pane = session
                .pane_identity
                .as_ref()
                .map(|pane| wire::PaneIdentity {
                    thread_id: pane.thread_id.clone(),
                    pane_id: pane.pane_id.clone(),
                    kind: pane.kind.clone(),
                });
            terminal.workspace_handle = session.workspace_handle.clone();
            terminals.push(terminal);
        }
        let mut workspaces = Vec::with_capacity(self.workspace_roots.len());
        for (handle, root) in &self.workspace_roots {
            workspaces.push(wire::Workspace {
                handle: handle.clone(),
                root: root.root().to_str().ok_or("workspace-path")?.to_owned(),
                references: self.workspace_ref_count(handle) as u64,
            });
        }
        let mut handoff = HostHandoff {
            format: HANDOFF_FORMAT,
            agent_epoch: self.agent_epoch.clone(),
            from_build_digest: crate::identity::build_digest().to_owned(),
            workspaces,
            terminals,
            create_failures: self
                .pty_create_failures
                .iter()
                .map(|(id, failure)| wire::CreateFailure {
                    pty_id: id.clone(),
                    request_digest: failure.request_digest.clone(),
                    error: failure.error.clone(),
                })
                .collect(),
            accepted_operations: self
                .accepted_operations
                .iter()
                .map(|(id, operation)| wire::AcceptedOperation {
                    operation_id: id.clone(),
                    request_digest: operation.request_digest.clone(),
                    remaining_ms: remaining_ms(operation.expires_at, now),
                    result_sha256: operation.result_sha256.clone(),
                })
                .collect(),
            ..Default::default()
        };
        host.export(&mut handoff);
        Ok(HostExport { handoff, masters })
    }

    /// Continues the host in the new program. `masters` holds one entry per terminal. A
    /// terminal that cannot be continued is logged and dropped; the others are unaffected.
    pub(crate) fn restore_host(
        &mut self,
        state_root: &std::path::Path,
        decoded: DecodedHost,
        masters: Vec<Option<OwnedFd>>,
    ) -> Vec<PtyJob> {
        let DecodedHost { handoff, ptys } = decoded;
        let options = HostOptions {
            local_desktop_host: true,
            ..HostOptions::default()
        };
        let host = HostLifecycle::resume(&self.agent_epoch, state_root, options, &handoff);
        self.terminal_host = Some(Arc::clone(&host));
        let now = Instant::now();
        for workspace in &handoff.workspaces {
            match WorkspaceRoot::open(&workspace.root) {
                Ok(root) => {
                    self.workspace_roots.insert(workspace.handle.clone(), root);
                }
                // The folder is gone; its terminals still run, and only reopening it fails.
                Err(error) => eprintln!("workspace folder not reopened: {error}"),
            }
        }
        for failure in handoff.create_failures {
            self.pty_create_failures.insert(
                failure.pty_id,
                pty_create::PtyCreateFailure {
                    request_digest: failure.request_digest,
                    error: failure.error,
                    created_at: now,
                },
            );
        }
        for operation in handoff.accepted_operations {
            self.accepted_operations.insert(
                operation.operation_id,
                AcceptedOperation {
                    request_digest: operation.request_digest,
                    expires_at: after(now, operation.remaining_ms),
                    result_sha256: operation.result_sha256,
                },
            );
        }
        let mut jobs = Vec::new();
        for ((terminal, pty), master) in handoff.terminals.into_iter().zip(ptys).zip(masters) {
            let id = terminal.id.clone();
            let through = pty.next_sequence.saturating_sub(1);
            let adopted = match PtyHandle::adopt(pty, master) {
                Ok(adopted) => adopted,
                Err(error) => {
                    eprintln!("terminal not carried over: {error}");
                    host.lose(&id);
                    continue;
                }
            };
            let lifecycle = terminal.lifecycle.as_ref().and_then(|record| {
                PtyLifecycle::adopt(
                    Arc::clone(&adopted.handle),
                    Arc::clone(&host),
                    record,
                    through,
                )
            });
            self.retain_workspace_ref(&terminal.workspace_handle);
            self.pty_sessions.insert(
                id,
                PtySession {
                    handle: Arc::clone(&adopted.handle),
                    request_digest: terminal.request_digest,
                    expires_at: terminal.remaining_ms.map(|left| after(now, left)),
                    pane_identity: terminal.pane.map(|pane| PtyPaneIdentity {
                        thread_id: pane.thread_id,
                        pane_id: pane.pane_id,
                        kind: pane.kind,
                    }),
                    lifecycle,
                    workspace_handle: terminal.workspace_handle,
                },
            );
            if let Some(reader) = adopted.reader {
                jobs.push(PtyJob {
                    handle: adopted.handle,
                    reader,
                });
            }
        }
        jobs
    }
}

#[cfg(test)]
#[path = "upgrade.tests.rs"]
mod tests;
