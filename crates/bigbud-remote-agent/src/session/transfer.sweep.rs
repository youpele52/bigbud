use std::collections::HashSet;

use bigbud_protocol::v1::{self, frame::Payload};

use crate::transfer::{TransferStage, TransferSweepSummary};

use super::super::AgentSession;

impl AgentSession {
    pub(crate) fn handle_transfer_sweep(&self, request: v1::TransferSweepRequest) -> v1::Frame {
        let mut keep = Vec::new();
        for id in request.keep {
            let Ok(id) = <[u8; 16]>::try_from(id.as_slice()) else {
                return sweep_error("INVALID_ARGUMENT");
            };
            keep.push(id);
        }
        keep.extend(crate::transfer::active_transfers());
        keep.extend(self.transfer_sessions.keys().copied());
        keep.extend(self.pending_transfer_ids.iter().copied());
        let mut summary = TransferSweepSummary::default();
        let mut error_code = String::new();
        let mut roots = HashSet::new();
        for workspace in self.workspace_roots.values() {
            if !roots.insert(workspace.root().to_path_buf()) {
                continue;
            }
            match TransferStage::sweep_workspace(workspace, request.older_than_seconds, &keep) {
                Ok(result) => add_summary(&mut summary, result),
                Err(error) => error_code = super::super::workspace_error_code(&error).to_owned(),
            }
        }
        match TransferStage::sweep_terminal_all(request.older_than_seconds, &keep) {
            Ok(result) => add_summary(&mut summary, result),
            Err(error) => error_code = super::super::workspace_error_code(&error).to_owned(),
        }
        v1::Frame {
            payload: Some(Payload::TransferSweepResponse(Box::new(
                v1::TransferSweepResponse {
                    removed_stages: summary.removed_stages,
                    removed_bytes: summary.removed_bytes,
                    error_code,
                },
            ))),
        }
    }
}

fn add_summary(total: &mut TransferSweepSummary, next: TransferSweepSummary) {
    total.removed_stages = total.removed_stages.saturating_add(next.removed_stages);
    total.removed_bytes = total.removed_bytes.saturating_add(next.removed_bytes);
}

fn sweep_error(code: &str) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferSweepResponse(Box::new(
            v1::TransferSweepResponse {
                error_code: code.to_owned(),
                ..Default::default()
            },
        ))),
    }
}
