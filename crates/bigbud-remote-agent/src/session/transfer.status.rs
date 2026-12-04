use bigbud_protocol::v1::{self, frame::Payload};

use crate::transfer::JournalStore;
use crate::workspace::WorkspaceError;

use super::super::AgentSession;
use super::TransferRole;

impl AgentSession {
    pub(crate) fn handle_transfer_status(&self, request: v1::TransferStatusRequest) -> v1::Frame {
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return status_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
        };
        let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
            return status_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
        };
        let (state, resume) = match transfer.role {
            TransferRole::Sender => match transfer.manifest.as_ref() {
                Some(manifest) => (
                    1,
                    Some(v1::TransferResumeSummary {
                        manifest_digest: manifest.digest.to_vec(),
                        files_published: 0,
                        files_staged: 0,
                        verified_bytes: 0,
                    }),
                ),
                None => {
                    return status_error(
                        request,
                        "TRANSFER_UNKNOWN",
                        "sender manifest is unavailable",
                    );
                }
            },
            TransferRole::Receiver => {
                let Some(stage) = transfer.stage.as_ref() else {
                    return status_error(
                        request,
                        "TRANSFER_UNKNOWN",
                        "receiver stage is unavailable",
                    );
                };
                match JournalStore::for_stage(stage).read() {
                    Ok(Some(journal)) => (
                        if journal.committed {
                            4
                        } else if journal.entries.iter().all(|entry| {
                            matches!(
                                entry.state,
                                bigbud_transfer::JournalState::Staged
                                    | bigbud_transfer::JournalState::Skipped
                                    | bigbud_transfer::JournalState::Failed
                            )
                        }) {
                            3
                        } else {
                            1
                        },
                        Some(v1::TransferResumeSummary {
                            manifest_digest: journal.manifest_digest.to_vec(),
                            files_published: 0,
                            files_staged: journal
                                .entries
                                .iter()
                                .filter(|entry| {
                                    entry.state == bigbud_transfer::JournalState::Staged
                                })
                                .count() as u32,
                            verified_bytes: journal
                                .entries
                                .iter()
                                .map(|entry| entry.verified_bytes)
                                .sum(),
                        }),
                    ),
                    Ok(None) => (1, None),
                    Err(error) => {
                        return status_error(
                            request,
                            workspace_error_code(&error),
                            &error.to_string(),
                        );
                    }
                }
            }
        };
        v1::Frame {
            payload: Some(Payload::TransferStatusResponse(Box::new(
                v1::TransferStatusResponse {
                    request_id: request.request_id,
                    transfer_id: transfer_id.to_vec(),
                    state,
                    resume,
                    ..Default::default()
                },
            ))),
        }
    }
}

fn status_error(request: v1::TransferStatusRequest, code: &str, message: &str) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferStatusResponse(Box::new(
            v1::TransferStatusResponse {
                request_id: request.request_id,
                transfer_id: request.transfer_id,
                error_code: code.to_owned(),
                error_message: message.to_owned(),
                ..Default::default()
            },
        ))),
    }
}

fn workspace_error_code(error: &WorkspaceError) -> &'static str {
    super::super::workspace_error_code(error)
}
