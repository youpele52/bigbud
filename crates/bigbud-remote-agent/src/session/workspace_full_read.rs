use super::*;
use crate::workspace::FullReadRequest;

impl AgentSession {
    /// E4b: one part of a leased full read (`ReadFileRequest.read_lease`). The part is served
    /// from the lease's descriptor under the session lock: at most one ~1 MiB `pread` and hash
    /// update, so terminal frames never wait long behind it, and the client paces the parts.
    pub(super) fn handle_full_read(
        &mut self,
        request: v1::ReadFileRequest,
    ) -> Result<v1::Frame, SessionError> {
        let operation_id = request.operation_id.clone();
        let _ = self.accept_operation(&request.operation_id, request.request_digest.clone())?;
        if request.release_lease {
            // The client stopped early; whether the lease was still open doesn't matter.
            self.full_reads.release(&request.read_lease);
            self.accepted_operations.remove(&operation_id);
            return Ok(v1::Frame {
                payload: Some(v1::frame::Payload::ReadFileResponse(v1::ReadFileResponse {
                    request_id: request.request_id,
                    operation_id: request.operation_id,
                    terminal: true,
                    ..Default::default()
                })),
            });
        }
        let result = if request.workspace_handle.is_empty() {
            Err(SessionError::MissingWorkspaceHandle)
        } else {
            match self.workspace_roots.get(&request.workspace_handle) {
                None => Err(SessionError::UnknownWorkspace(
                    request.workspace_handle.clone(),
                )),
                Some(workspace) => Ok(super::workspace_handlers::read_file_path(&request)
                    .and_then(|path| {
                        let read = FullReadRequest {
                            workspace_handle: &request.workspace_handle,
                            lease: &request.read_lease,
                            path,
                            offset: request.offset,
                            max_bytes: usize::try_from(request.max_bytes).unwrap_or(usize::MAX),
                        };
                        let part = self.full_reads.read(workspace, &read, Instant::now());
                        // A byte path (E4d) is never saved, so its write verdict isn't asked.
                        let text = request.path_bytes.is_empty();
                        let access = if request.offset == 0 && text && part.is_ok() {
                            full_read_write_access(workspace, &request.path)
                        } else {
                            None
                        };
                        part.map(|part| (part, access))
                    })),
            }
        };
        self.accepted_operations.remove(&operation_id);
        let response = match result? {
            Ok((part, access)) => v1::ReadFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                bytes: part.bytes,
                total_bytes: part.total_bytes,
                truncated: part.truncated,
                error_code: String::new(),
                error_message: String::new(),
                file_writable: access.map(|access| access.0),
                folder_writable: access.map(|access| access.1),
                modified_unix_ms: Some(part.modified_unix_ns / 1_000_000),
                sha256: part.sha256.map(Vec::from).unwrap_or_default(),
            },
            Err(error) => v1::ReadFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
                ..Default::default()
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::ReadFileResponse(response)),
        })
    }
}

/// The host-side write check reported with the first part, like a whole-file read (E4a).
fn full_read_write_access(workspace: &WorkspaceRoot, path: &str) -> Option<(bool, bool)> {
    #[cfg(unix)]
    {
        workspace
            .write_access(path)
            .ok()
            .map(|access| (access.file, access.folder))
    }
    #[cfg(not(unix))]
    {
        let _ = (workspace, path);
        None
    }
}
