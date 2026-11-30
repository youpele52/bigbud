use bigbud_protocol::v1::{self, frame::Payload};

use crate::workspace::WorkspaceError;

use super::super::super::SessionError;

pub(super) fn emit_or_closed(
    emit: &mut impl FnMut(v1::Frame) -> bool,
    frame: v1::Frame,
) -> Result<(), SessionError> {
    if emit(frame) {
        Ok(())
    } else {
        Err(SessionError::TransferStreamClosed)
    }
}

pub(super) fn transfer_open_response(
    request: &v1::TransferOpenRequest,
    transfer_id: [u8; 16],
    resume: Option<&v1::TransferResumeSummary>,
    staging_root: Option<&[u8]>,
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferOpenResponse(Box::new(
            v1::TransferOpenResponse {
                request_id: request.request_id.clone(),
                transfer_id: transfer_id.to_vec(),
                resume: resume.cloned(),
                staging_root: staging_root.unwrap_or_default().to_vec(),
                ..Default::default()
            },
        ))),
    }
}

pub(super) fn transfer_open_error(
    request: &v1::TransferOpenRequest,
    code: &str,
    message: &str,
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferOpenResponse(Box::new(
            v1::TransferOpenResponse {
                request_id: request.request_id.clone(),
                transfer_id: request.transfer_id.clone(),
                error_code: code.to_owned(),
                error_message: message.to_owned(),
                ..Default::default()
            },
        ))),
    }
}

pub(super) fn initial_credit(request: &v1::TransferOpenRequest) -> u64 {
    request
        .limits
        .as_ref()
        .map_or(crate::transfer::TRANSFER_CREDIT_WINDOW_BYTES, |limits| {
            limits.credit_bytes
        })
}

pub(super) fn workspace_error_code(error: &WorkspaceError) -> &'static str {
    super::super::super::workspace_error_code(error)
}
