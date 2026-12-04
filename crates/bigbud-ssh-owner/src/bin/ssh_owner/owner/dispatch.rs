use super::{ErrorCode, Operation, Outcome, Owner, Pipe, RunResult};
use crate::owner_agent_proxy::{ProviderKind, ScopedDuplex};
use std::io::{Read, Write};

impl Owner {
    pub(super) fn execute<R: Read, W: Write>(
        &mut self,
        pipe: &mut Pipe<R, W>,
        id: &[u8],
        operation: Operation,
    ) -> RunResult<Result<Outcome, ErrorCode>> {
        // Connect and Disconnect are how a fenced target recovers (`transition`).
        if self.lanes.terminal_fence_holds()
            && !matches!(operation, Operation::Connect(_) | Operation::Disconnect(_))
        {
            return Ok(Err(ErrorCode::OutcomeUnknown));
        }
        // One session budget per master: refused before anything starts.
        if super::master_budget::opens_master_session(&operation)
            && let Err(error) = self.admit_master_session(ErrorCode::SessionQuota)
        {
            return Ok(Err(error));
        }
        let local_control = !needs_storage(&operation);
        if self.lanes.agent_close_uncertain && !is_agent_control(&operation) {
            return Ok(Err(ErrorCode::OutcomeUnknown));
        }
        // The active target's transport, or a typed refusal. A production owner
        // at rest binds a target before dispatch, so this cannot be reached
        // without one; fixture sessions keep the pinned target bound.
        macro_rules! transport {
            () => {
                match self.transport.as_ref() {
                    Some(transport) => transport,
                    None => return Ok(Err(ErrorCode::OwnerUnavailable)),
                }
            };
        }
        // C15 / W2 T-xfer: both verbs are reserved and fixture-only. No product
        // request policy admits them in S1-S4, so refuse before any resource
        // gate; the native fixture exercises them directly under cfg(test).
        if matches!(
            operation,
            Operation::TransferStream(_) | Operation::PackagedRsync(_)
        ) {
            return Ok(Err(ErrorCode::OperationDenied));
        }
        if !local_control
            && !matches!(operation, Operation::Connect(_) | Operation::Disconnect(_))
            && let Err(error) = self.storage.allow_network()
        {
            return Ok(Err(error));
        }
        match operation {
            operation @ (Operation::WorkspaceGuardedWriteBegin(_)
            | Operation::WorkspaceGuardedWriteChunk(_)
            | Operation::WorkspaceGuardedWriteCommit(_)
            | Operation::WorkspaceGuardedWriteAbort(_)
            | Operation::WorkspaceGuardedWriteApply(_)) => {
                Ok(self.execute_guarded_write(operation))
            }
            // E4c patch saves on the target's own lane (owner/workspace_patch.rs).
            Operation::WorkspacePatch(request) => {
                let generation = self.generation;
                let lane = &mut self.lanes.workspace_patch;
                lane.bind(generation);
                Ok(super::workspace_patch::handle(lane, transport!(), *request)
                    .map(Outcome::WorkspacePatchState))
            }
            Operation::Connect(_) => self.transition(pipe, id, false),
            Operation::Disconnect(_) => self.transition(pipe, id, true),
            // Trust inspection/approval and the verified-target record
            // (owner/dispatch.trust.rs, owner/trusted_targets.rs).
            operation @ (Operation::InspectTrust(_)
            | Operation::ApproveTrust(_)
            | Operation::ListTrustedTargets(_)) => Ok(self.dispatch_trust(operation)),
            // U27 step 4 / U32 owner-wide proxy approvals (dispatch.proxy.rs).
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            operation @ (Operation::InspectProxyCommand(_)
            | Operation::ApproveProxyCommand(_)
            | Operation::RevokeProxyCommand(_)
            | Operation::ListProxyApprovals(_)) => Ok(self.dispatch_proxy(operation)),
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Operation::InspectProxyCommand(_)
            | Operation::ApproveProxyCommand(_)
            | Operation::RevokeProxyCommand(_)
            | Operation::ListProxyApprovals(_) => Ok(Err(ErrorCode::OperationDenied)),
            #[cfg(target_os = "linux")]
            Operation::UnlockPosixPassword(_) => Ok(self.unlock_synthetic_posix_password()),
            #[cfg(not(target_os = "linux"))]
            Operation::UnlockPosixPassword(_) => Ok(Err(ErrorCode::OperationDenied)),
            Operation::ListFolders(list) => {
                let path = list.path.as_deref().filter(|path| !path.is_empty());
                #[cfg(target_os = "linux")]
                let transport = transport!();
                #[cfg(target_os = "linux")]
                if let Some(picker) = &mut self.jump_picker {
                    return Ok(Ok(match picker.list(transport, self.generation, path) {
                        Ok(folders) => {
                            self.reconnect.reset();
                            Outcome::Folders(folders)
                        }
                        Err(error) => Outcome::Error(error),
                    }));
                }
                Ok(self.list_picker_folders(id, path).map(|folders| {
                    self.reconnect.reset();
                    Outcome::Folders(folders)
                }))
            }
            Operation::ListAliases(_) => match &self.authority {
                Some(authority) => Ok(authority.list_aliases().map(Outcome::ProofAliases)),
                None => Ok(transport!().list_aliases().map(Outcome::ProofAliases)),
            },
            Operation::AgentProxyOpen(open) => {
                Ok(self.open_agent_proxy(&open).map(Outcome::ProofAgentProxy))
            }
            Operation::CodexProbe(probe) => Ok(self
                .probe_provider(ProviderKind::Codex, &probe)
                .map(Outcome::ProofCodexVersion)),
            Operation::CodexOpen(open) => Ok(self
                .open_provider(ProviderKind::Codex, &open)
                .map(Outcome::ProofAgentProxy)),
            Operation::PiProbe(probe) => Ok(self
                .probe_provider(ProviderKind::Pi, &probe)
                .map(Outcome::ProofPiVersion)),
            Operation::PiOpen(open) => Ok(self
                .open_provider(ProviderKind::Pi, &open)
                .map(Outcome::ProofAgentProxy)),
            Operation::GitAdvertisementOpen(open) => Ok(self
                .open_scoped_duplex(ScopedDuplex::Git(open))
                .map(Outcome::ProofAgentProxy)),
            Operation::ClientRelayOpen(open) => {
                Ok(self.open_client_relay(&open).map(Outcome::ProofAgentProxy))
            }
            Operation::AgentProxyStatus(status) => Ok(self
                .agent_status(&status.lease)
                .map(Outcome::ProofAgentProxy)),
            Operation::AgentProxyClose(close) => Ok(self
                .close_agent_proxy(&close.lease, close.terminate, close.timeout_ms)
                .map(Outcome::ProofAgentProxy)),
            Operation::DeploymentManifestPut(operand) => Ok(self
                .put_manifest(&operand)
                .map(Outcome::ProofDeploymentHostResult)),
            Operation::DeploymentStageBegin(operand) => Ok(self
                .begin_stage(&operand)
                .map(Outcome::ProofDeploymentHostResult)),
            Operation::DeploymentAction(operand) => Ok(self
                .deployment_action(&operand)
                .map(Outcome::ProofDeploymentHostResult)),
            Operation::DeploymentCompletion(operand) => Ok(transport!()
                .read_deployment_completion(&operand)
                .map(Outcome::ProofDeploymentHostResult)),
            Operation::DeploymentHostProbe(operand) => Ok(transport!()
                .probe_deployment_host(&operand)
                .map(Outcome::ProofDeploymentHostResult)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::WorkspaceReadiness(operand) => Ok(transport!()
                .probe_workspace_readiness(&operand)
                .map(Outcome::ProofWorkspaceReadiness)),
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Operation::WorkspaceReadiness(_) => Ok(Err(ErrorCode::OperationDenied)),
            Operation::WorkspaceModeInspect(operand) => {
                Ok(self.inspect_workspace_mode(operand.root))
            }
            Operation::WorkspaceModePublish(operand) => Ok(self.publish_workspace_mode(operand)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::OpencodeOpen(operand) => Ok(self.open_opencode(operand)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::OpencodeStatus(operand) => Ok(self.observe_opencode(&operand.lease, false)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::OpencodeClose(operand) => Ok(self.observe_opencode(&operand.lease, true)),
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Operation::OpencodeOpen(_)
            | Operation::OpencodeStatus(_)
            | Operation::OpencodeClose(_) => Ok(Err(ErrorCode::OperationDenied)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::GitUploadOpen(operand) => Ok(self.open_git_upload(operand)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::GitUploadStatus(operand) => {
                Ok(self.observe_git_upload(&operand.lease, false))
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::GitUploadClose(operand) => Ok(self.observe_git_upload(&operand.lease, true)),
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Operation::GitUploadOpen(_)
            | Operation::GitUploadStatus(_)
            | Operation::GitUploadClose(_) => Ok(Err(ErrorCode::OperationDenied)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::TerminalHookRelayOpen(operand) => Ok(self.open_terminal_hook_relay(operand)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::TerminalHookRelayStatus(operand) => {
                Ok(self.observe_terminal_hook_relay(&operand.lease, false))
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::TerminalHookRelayClose(operand) => {
                Ok(self.observe_terminal_hook_relay(&operand.lease, true))
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Operation::TerminalHookRelayOpen(_)
            | Operation::TerminalHookRelayStatus(_)
            | Operation::TerminalHookRelayClose(_) => Ok(Err(ErrorCode::OperationDenied)),
            // U15 production Git receive lease (owner/git_receive.rs).
            operation @ (Operation::GitReceiveOpen(_)
            | Operation::GitReceiveStatus(_)
            | Operation::GitReceiveClose(_)) => Ok(self.dispatch_git_receive(operation)),
            // Drain-time owner shutdown (owner/shutdown.rs), production only.
            Operation::OwnerShutdown(_) => Ok(self.shutdown_for_drain()),
            Operation::GitTrackedPush(operand) => Ok(Ok(self.receive_tracked_push(*operand))),
            Operation::WorkspaceGit(operand) => Ok(transport!()
                .execute_workspace_git(&operand)
                .map(Outcome::ProofWorkspaceGit)),
            Operation::SampleHealth(_) => {
                Ok(self.sample_picker_health(id).map(Outcome::ProofHealth))
            }
            Operation::WorkspaceContentSearch(search) => Ok(transport!()
                .search_workspace_contents(&search)
                .map(Outcome::ProofWorkspaceContentMatches)),
            Operation::WorkspaceSnapshot(list) => {
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                if let Some(inbox) = &mut self.workspace_snapshot_cancel {
                    let Some(transport) = self.transport.as_ref() else {
                        return Ok(Err(ErrorCode::OwnerUnavailable));
                    };
                    return Ok(inbox
                        .run(id, |cancelled| {
                            transport.snapshot_workspace_directory_cancellable(&list, cancelled)
                        })
                        .map(Outcome::ProofWorkspaceSnapshot));
                }
                Ok(transport!()
                    .snapshot_workspace_directory(&list)
                    .map(Outcome::ProofWorkspaceSnapshot))
            }
            Operation::WorkspaceIndex(index) => Ok(transport!()
                .index_workspace(&index)
                .map(Outcome::ProofWorkspaceIndex)),
            Operation::WorkspaceCreate(operand) => Ok(
                super::super::transport::workspace::create::run(transport!(), &operand)
                    .map(Outcome::ProofWorkspaceCreateResult),
            ),
            Operation::WorkspaceCreateDirectory(operand) => Ok(transport!()
                .create_workspace_directory(&operand)
                .map(Outcome::ProofWorkspaceEntryMutation)),
            Operation::WorkspaceDeleteEntry(operand) => Ok(transport!()
                .delete_workspace_entry(&operand)
                .map(Outcome::ProofWorkspaceEntryMutation)),
            // W2 T-files session-FS verbs (`transport/workspace/entry_ops.rs`).
            operation @ (Operation::WorkspaceEntryInfo(_)
            | Operation::WorkspaceRename(_)
            | Operation::WorkspaceAppend(_)) => Ok(
                crate::transport::workspace::entry_ops::dispatch(transport!(), operation),
            ),
            Operation::WorkspaceWriteBegin(operand) => Ok(transport!()
                .begin_workspace_write(&operand)
                .map(Outcome::ProofWorkspaceWriteStage)),
            Operation::WorkspaceWriteChunk(operand) => Ok(transport!()
                .chunk_workspace_write(&operand)
                .map(Outcome::ProofWorkspaceWriteStage)),
            Operation::WorkspaceWriteCommit(operand) => Ok(transport!()
                .commit_workspace_write(&operand)
                .map(Outcome::ProofWorkspaceWriteStage)),
            Operation::WorkspaceWriteAbort(operand) => Ok(transport!()
                .abort_workspace_write(&operand)
                .map(Outcome::ProofWorkspaceWriteStage)),
            Operation::WorkspaceWrite(write) => Ok(transport!()
                .write_workspace(&write)
                .map(|()| Outcome::ProofWorkspaceWritten(crate::v1::Empty {}))),
            Operation::WorkspaceList(list) => Ok(transport!()
                .list_workspace_directory(&list)
                .map(Outcome::ProofWorkspaceDirectory)),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Operation::WorkspaceRead(read)
                if matches!(
                    read.read,
                    Some(
                        crate::v1::workspace_read::Read::PreviewStreamOpen(_)
                            | crate::v1::workspace_read::Read::PreviewStreamClose(_)
                    )
                ) =>
            {
                Ok(self.preview_stream(&read))
            }
            Operation::WorkspaceRead(read) => Ok(transport!()
                .read_workspace(&read)
                .map(Outcome::ProofWorkspaceFile)),
            // W2 T-term: every terminal verb, fixture and production (see
            // `owner/terminal_dispatch.rs`).
            operation @ (Operation::PrepareTerminal(_)
            | Operation::CancelTerminalReservation(_)
            | Operation::OpenTerminal(_)
            | Operation::TerminalCwd(_)
            | Operation::TerminalReplay(_)
            | Operation::TerminalStatus(_)
            | Operation::CloseTerminal(_)
            | Operation::TerminalInput(_)
            | Operation::TerminalResize(_)
            | Operation::TerminalInspect(_)
            | Operation::ListTerminalShells(_)
            | Operation::SampleSystemStatus(_)) => Ok(self.dispatch_terminal(operation)),
            Operation::AgentAction(operand) => {
                Ok(self.agent_action(&operand).map(Outcome::ProofAgentAction))
            }
            // Per-target production leases and owner-wide peer verbs (dispatch.leases.rs).
            operation @ (Operation::DeploymentStepOpen(_)
            | Operation::DeploymentStepStatus(_)
            | Operation::DeploymentStepCancel(_)
            | Operation::ClientRelayLeaseOpen(_)
            | Operation::ClientRelayLeaseStatus(_)
            | Operation::ClientRelayLeaseClose(_)
            | Operation::AgentControlOpen(_)
            | Operation::AgentControlStatus(_)
            | Operation::AgentControlCancel(_)
            | Operation::AgentProxyLeaseOpen(_)
            | Operation::AgentProxyLeaseStatus(_)
            | Operation::AgentProxyLeaseClose(_)
            | Operation::InspectCredential(_)
            | Operation::CredentialUnlockOpen(_)
            | Operation::CredentialUnlockCommit(_)
            | Operation::CredentialLock(_)
            | Operation::KeyboardInteractiveBegin(_)
            | Operation::KeyboardInteractiveAnswer(_)
            | Operation::KeyboardInteractiveCancel(_)
            | Operation::ProbeProvider(_)
            | Operation::ProviderLeaseOpen(_)
            | Operation::ProviderLeaseStatus(_)
            | Operation::ProviderLeaseClose(_)
            | Operation::RunThreadShell(_)
            | Operation::RunProviderWorkspaceShell(_)
            | Operation::RunAcpCommand(_)
            | Operation::RunAcpShell(_)
            | Operation::ShellStatus(_)
            | Operation::ShellClose(_)
            | Operation::EnsurePeerCoordinatorKey(_)
            | Operation::InspectPeerHostKey(_)
            | Operation::ApprovePeerPin(_)
            | Operation::RevokePeerPin(_)
            | Operation::PeerRelayOpen(_)
            | Operation::PeerRelayStatus(_)
            | Operation::PeerRelayClose(_)) => Ok(self.dispatch_production_lease(operation)),
            // Reserved transfer boundary (C15). Unreachable here; see the early
            // refusal above and `owner/transfer_fixture*.rs` (cfg(test)).
            Operation::TransferStream(_) | Operation::PackagedRsync(_) => {
                Ok(Err(ErrorCode::OperationDenied))
            }
        }
    }
}

#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux")),
    allow(unused_imports)
)]
#[path = "dispatch.leases.rs"]
mod leases;
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "dispatch.proxy.rs"]
pub(crate) mod proxy;
#[path = "dispatch.scope.rs"]
mod scope;
#[path = "dispatch.trust.rs"]
mod trust;
use scope::is_agent_control;
pub(super) use scope::needs_storage;
