#[path = "transfer.open.cleanup.rs"]
mod cleanup;
#[path = "transfer.open.frames.rs"]
mod frames;

use bigbud_protocol::v1;
use frames::{
    emit_or_closed, initial_credit, transfer_open_error, transfer_open_response,
    workspace_error_code,
};

use crate::transfer::{
    MAX_OPEN_TRANSFERS_PER_SESSION, MAX_TRANSFER_ENTRIES, MAX_TRANSFER_TOTAL_BYTES,
    TRANSFER_STAGE_RETENTION_SECS, TransferStage, scan_sources,
};
use crate::workspace::WorkspaceRoot;

use super::super::{AgentSession, SessionError};
use super::receive::TransferReceiver;
use super::{TransferRole, TransferSession};

pub enum TransferOpenPreparation {
    Respond(v1::Frame),
    Start(PreparedTransferOpen),
}

pub struct PreparedTransferOpen {
    transfer_id: [u8; 16],
    request: v1::TransferOpenRequest,
    role: TransferRole,
    terminal_placement: bool,
    workspace: Option<WorkspaceRoot>,
    keep_transfer_ids: Vec<[u8; 16]>,
}

pub struct TransferOpenCompletion {
    transfer_id: [u8; 16],
    session: Option<TransferSession>,
}

impl PreparedTransferOpen {
    pub fn transfer_id(&self) -> [u8; 16] {
        self.transfer_id
    }

    pub fn execute(
        self,
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<TransferOpenCompletion, SessionError> {
        let session = match self.role {
            TransferRole::Sender => self.open_sender(emit)?,
            TransferRole::Receiver => self.open_receiver(emit)?,
        };
        Ok(TransferOpenCompletion {
            transfer_id: self.transfer_id,
            session,
        })
    }

    fn open_sender(
        &self,
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<Option<TransferSession>, SessionError> {
        let workspace = self
            .workspace
            .as_ref()
            .ok_or(SessionError::UnexpectedMessage)?;
        let manifest = match scan_sources(workspace, &self.request.sources) {
            Ok(manifest) => manifest,
            Err(error) => {
                let response = transfer_open_error(
                    &self.request,
                    workspace_error_code(&error),
                    &error.to_string(),
                );
                emit_or_closed(emit, response)?;
                return Ok(None);
            }
        };
        if self.request.limits.as_ref().is_some_and(|limits| {
            manifest.entries.len() > limits.max_entries as usize
                || manifest.total_bytes > limits.max_total_bytes
        }) {
            emit_or_closed(
                emit,
                transfer_open_error(
                    &self.request,
                    "TRANSFER_LIMIT",
                    "transfer exceeds the requested entry or byte limit",
                ),
            )?;
            return Ok(None);
        }
        let summary = v1::TransferResumeSummary {
            manifest_digest: manifest.digest.to_vec(),
            files_published: 0,
            files_staged: 0,
            verified_bytes: 0,
        };
        let response =
            transfer_open_response(&self.request, self.transfer_id, Some(&summary), None);
        emit_or_closed(emit, response)?;
        manifest
            .stream_manifest(&self.transfer_id, emit)
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        Ok(Some(TransferSession {
            id: self.transfer_id,
            role: TransferRole::Sender,
            workspace: self.workspace.clone(),
            manifest: Some(manifest),
            stage: None,
            receiver: None,
            destination: Vec::new(),
            terminal_placement: false,
            flow: crate::transfer::TransferFlow::with_initial_credit(initial_credit(&self.request)),
        }))
    }

    fn open_receiver(
        &self,
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<Option<TransferSession>, SessionError> {
        if cleanup::remove_finished_tree(
            &self.request,
            self.transfer_id,
            self.workspace.as_ref(),
            emit,
        )? {
            return Ok(None);
        }
        if self.terminal_placement {
            let _swept = TransferStage::sweep_terminal_scope(
                &self.request.destination,
                TRANSFER_STAGE_RETENTION_SECS,
                &self.keep_transfer_ids,
            );
        } else if let Some(workspace) = self.workspace.as_ref() {
            let _swept = TransferStage::sweep_destination(
                workspace,
                &self.request.destination,
                TRANSFER_STAGE_RETENTION_SECS,
                &self.keep_transfer_ids,
            );
        }
        let stage_result = if self.terminal_placement {
            TransferStage::open_terminal(&self.request.destination, self.transfer_id)
        } else {
            let workspace = self
                .workspace
                .as_ref()
                .ok_or(SessionError::UnexpectedMessage)?;
            if self.request.role
                == v1::transfer_open_request::Role::TransferLockedTreeReceiver as i32
            {
                TransferStage::open_locked_tree(
                    workspace,
                    &self.request.destination,
                    self.transfer_id,
                )
            } else {
                TransferStage::open_or_create(
                    workspace,
                    &self.request.destination,
                    self.transfer_id,
                )
            }
        };
        let stage = match stage_result {
            Ok(stage) => stage,
            Err(error) => {
                emit_or_closed(
                    emit,
                    transfer_open_error(
                        &self.request,
                        workspace_error_code(&error),
                        &error.to_string(),
                    ),
                )?;
                return Ok(None);
            }
        };
        let journal = match crate::transfer::JournalStore::for_stage(&stage).read() {
            Ok(journal) if self.request.resume => journal,
            Ok(_) => None,
            Err(error) => {
                emit_or_closed(
                    emit,
                    transfer_open_error(
                        &self.request,
                        workspace_error_code(&error),
                        &error.to_string(),
                    ),
                )?;
                return Ok(None);
            }
        };
        let summary = journal.as_ref().map(|journal| v1::TransferResumeSummary {
            manifest_digest: journal.manifest_digest.to_vec(),
            files_published: 0,
            files_staged: journal
                .entries
                .iter()
                .filter(|entry| entry.state == bigbud_transfer::JournalState::Staged)
                .count() as u32,
            verified_bytes: journal
                .entries
                .iter()
                .map(|entry| entry.verified_bytes)
                .sum(),
        });
        let staging_root = self.terminal_placement.then(|| stage.absolute_root_bytes());
        emit_or_closed(
            emit,
            transfer_open_response(
                &self.request,
                self.transfer_id,
                summary.as_ref(),
                staging_root.as_deref(),
            ),
        )?;
        Ok(Some(TransferSession {
            id: self.transfer_id,
            role: TransferRole::Receiver,
            workspace: self.workspace.clone(),
            manifest: None,
            stage: Some(stage),
            receiver: Some(TransferReceiver::new(
                journal,
                self.request
                    .limits
                    .as_ref()
                    .map_or(MAX_TRANSFER_ENTRIES, |limits| limits.max_entries as usize),
                self.request
                    .limits
                    .as_ref()
                    .map_or(MAX_TRANSFER_TOTAL_BYTES, |limits| limits.max_total_bytes),
            )),
            destination: self.request.destination.clone(),
            terminal_placement: self.terminal_placement,
            flow: crate::transfer::TransferFlow::with_initial_credit(initial_credit(&self.request)),
        }))
    }
}

impl AgentSession {
    pub fn prepare_transfer_open(
        &mut self,
        request: v1::TransferOpenRequest,
    ) -> Result<TransferOpenPreparation, SessionError> {
        if !self.ready {
            return Err(SessionError::HelloRequired);
        }
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                &request,
                "INVALID_ARGUMENT",
                "transfer id must be 16 bytes",
            )));
        };
        if self.transfer_sessions.contains_key(&transfer_id)
            || self.pending_transfer_ids.contains(&transfer_id)
        {
            return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                &request,
                "TRANSFER_UNKNOWN",
                "transfer id is already open in this session",
            )));
        }
        if self.transfer_sessions.len() + self.pending_transfer_ids.len()
            >= MAX_OPEN_TRANSFERS_PER_SESSION
        {
            return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                &request,
                "RESOURCE_LIMIT",
                "too many open transfers in this agent session",
            )));
        }
        let role = match request.role {
            1 => TransferRole::Sender,
            2 => TransferRole::Receiver,
            3 if request.placement == 1 && request.sources.is_empty() => TransferRole::Receiver,
            4 if request.placement == 1
                && request.sources.is_empty()
                && !request.resume
                && request.limits.is_none() =>
            {
                TransferRole::Receiver
            }
            _ => {
                return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                    &request,
                    "INVALID_ARGUMENT",
                    "transfer role is unspecified or invalid",
                )));
            }
        };
        let terminal_placement = match request.placement {
            1 => false,
            2 => true,
            _ => {
                return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                    &request,
                    "INVALID_ARGUMENT",
                    "transfer placement is unspecified or invalid",
                )));
            }
        };
        let workspace = if terminal_placement && role == TransferRole::Receiver {
            None
        } else {
            match self.workspace(&request.workspace_handle) {
                Ok(workspace) => Some(workspace.clone()),
                Err(error) => {
                    return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                        &request,
                        "NOT_FOUND",
                        &error.to_string(),
                    )));
                }
            }
        };
        if !crate::transfer::register_transfer(transfer_id) {
            return Ok(TransferOpenPreparation::Respond(transfer_open_error(
                &request,
                "RESOURCE_LIMIT",
                "transfer id is already active in this agent process",
            )));
        }
        let mut keep_transfer_ids = crate::transfer::active_transfers();
        keep_transfer_ids.extend(self.pending_transfer_ids.iter().copied());
        self.pending_transfer_ids.insert(transfer_id);
        Ok(TransferOpenPreparation::Start(PreparedTransferOpen {
            transfer_id,
            request,
            role,
            terminal_placement,
            workspace,
            keep_transfer_ids,
        }))
    }

    pub fn complete_transfer_open(&mut self, completion: TransferOpenCompletion) {
        self.pending_transfer_ids.remove(&completion.transfer_id);
        if let Some(session) = completion.session {
            self.transfer_sessions
                .insert(completion.transfer_id, session);
        } else {
            crate::transfer::unregister_transfer(&completion.transfer_id);
        }
    }

    pub fn abandon_transfer_open(&mut self, transfer_id: [u8; 16]) {
        self.pending_transfer_ids.remove(&transfer_id);
        crate::transfer::unregister_transfer(&transfer_id);
    }

    pub fn handle_transfer_open(
        &mut self,
        request: v1::TransferOpenRequest,
    ) -> Result<Vec<v1::Frame>, SessionError> {
        let mut frames = Vec::new();
        self.handle_transfer_open_stream(request, &mut |frame| {
            frames.push(frame);
            true
        })?;
        Ok(frames)
    }

    pub fn handle_transfer_open_stream(
        &mut self,
        request: v1::TransferOpenRequest,
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<(), SessionError> {
        match self.prepare_transfer_open(request)? {
            TransferOpenPreparation::Respond(frame) => emit_or_closed(emit, frame),
            TransferOpenPreparation::Start(prepared) => {
                let transfer_id = prepared.transfer_id();
                match prepared.execute(emit) {
                    Ok(completion) => {
                        self.complete_transfer_open(completion);
                        Ok(())
                    }
                    Err(error) => {
                        self.abandon_transfer_open(transfer_id);
                        Err(error)
                    }
                }
            }
        }
    }
}
