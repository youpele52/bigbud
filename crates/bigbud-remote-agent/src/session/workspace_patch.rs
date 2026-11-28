//! E4c patch saves (Unix agents only; others don't advertise `workspace.write-patch`).
use super::*;

/// `WritePatchRequest.step` values.
const STEP_BEGIN: u32 = 1;
const STEP_PART: u32 = 2;
const STEP_COMPOSE: u32 = 3;
const STEP_COMMIT: u32 = 4;
const STEP_STATUS: u32 = 5;
const STEP_ABORT: u32 = 6;

impl AgentSession {
    /// E4c patch saves (`workspace.write-patch` 1.0). Each step does a bounded amount of work
    /// under the session lock: one part write, one compose step (at most
    /// `PATCH_COMPOSE_STEP_BYTES` read) or the commit's checks and rename.
    pub(super) fn handle_write_patch(
        &mut self,
        request: v1::WritePatchRequest,
    ) -> Result<v1::Frame, SessionError> {
        if request.workspace_handle.is_empty() {
            return Err(SessionError::MissingWorkspaceHandle);
        }
        let Some(workspace) = self.workspace_roots.get(&request.workspace_handle) else {
            return Err(SessionError::UnknownWorkspace(request.workspace_handle));
        };
        let result = run_step(&mut self.patch_uploads, workspace, &request);
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::WritePatchResponse(Box::new(response(
                &request, result,
            )))),
        })
    }
}

fn run_step(
    uploads: &mut crate::workspace::PatchUploads,
    workspace: &WorkspaceRoot,
    request: &v1::WritePatchRequest,
) -> Result<crate::workspace::PatchProgress, WorkspaceError> {
    let now = Instant::now();
    let id = request.upload_id.as_str();
    let named = || {
        if id.is_empty() {
            Err(WorkspaceError::UploadUnknown)
        } else {
            Ok(id)
        }
    };
    match request.step {
        STEP_BEGIN => uploads.begin(
            workspace,
            binding(request),
            (!id.is_empty()).then_some(id),
            now,
        ),
        STEP_PART => uploads.part(workspace, named()?, request.offset, &request.data, now),
        STEP_COMPOSE => uploads.compose(workspace, named()?, now),
        STEP_COMMIT => uploads.commit(workspace, named()?, now),
        STEP_STATUS => uploads.status(workspace, named()?, now),
        STEP_ABORT => Ok(uploads.abort(workspace, named()?)),
        _ => Err(WorkspaceError::PatchInvalid("unknown step".to_owned())),
    }
}

fn binding(request: &v1::WritePatchRequest) -> crate::workspace::PatchBinding {
    crate::workspace::PatchBinding {
        path: request.path.clone(),
        base_sha256: request.base_sha256.clone(),
        base_size: request.base_size,
        result_sha256: request.result_sha256.clone(),
        result_size: request.result_size,
        edits: request
            .edits
            .iter()
            .map(|edit| crate::workspace::PatchEdit {
                offset: edit.offset,
                delete_length: edit.delete_length,
                insert_length: edit.insert_length,
            })
            .collect(),
    }
}

fn response(
    request: &v1::WritePatchRequest,
    result: Result<crate::workspace::PatchProgress, WorkspaceError>,
) -> v1::WritePatchResponse {
    let mut response = v1::WritePatchResponse {
        request_id: request.request_id.clone(),
        operation_id: request.operation_id.clone(),
        upload_id: request.upload_id.clone(),
        ..Default::default()
    };
    match result {
        Ok(progress) => {
            response.upload_id = progress.upload_id;
            response.state = progress.state as u32;
            response.received = progress.received;
            response.composed = progress.composed;
            response.in_place = progress.in_place;
            response.result_sha256 = progress.result_sha256.unwrap_or_default();
        }
        Err(error) => {
            response.error_code = workspace_error_code(&error).to_owned();
            response.error_message = error.to_string();
            match error {
                WorkspaceError::WriteConflict { actual, .. } => {
                    response.current_sha256 = actual.unwrap_or_default();
                }
                WorkspaceError::UploadOutOfOrder { received } => response.received = received,
                _ => {}
            }
        }
    }
    response
}
