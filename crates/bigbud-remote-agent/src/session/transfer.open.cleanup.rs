use bigbud_protocol::v1;

use crate::transfer::TransferStage;
use crate::workspace::WorkspaceRoot;

use super::frames::{
    emit_or_closed, transfer_open_error, transfer_open_response, workspace_error_code,
};
use crate::SessionError;

pub(super) fn remove_finished_tree(
    request: &v1::TransferOpenRequest,
    transfer_id: [u8; 16],
    workspace: Option<&WorkspaceRoot>,
    emit: &mut impl FnMut(v1::Frame) -> bool,
) -> Result<bool, SessionError> {
    if request.role != v1::transfer_open_request::Role::TransferRemoveExistingTreeStage as i32 {
        return Ok(false);
    }
    let workspace = workspace.ok_or(SessionError::UnexpectedMessage)?;
    let result = TransferStage::remove_finished_tree(workspace, &request.destination, transfer_id);
    let frame = match result {
        Ok(()) => transfer_open_response(request, transfer_id, None, None),
        Err(error) => {
            transfer_open_error(request, workspace_error_code(&error), &error.to_string())
        }
    };
    emit_or_closed(emit, frame)?;
    Ok(true)
}
