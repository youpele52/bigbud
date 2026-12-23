use super::*;

impl AgentSession {
    pub(super) fn handle_workspace_open(&mut self, request: v1::WorkspaceOpenRequest) -> v1::Frame {
        let helper = self.is_terminal_helper();
        let invalid = || {
            (
                false,
                "INVALID_TERMINAL_ROOT".to_owned(),
                "terminal root binding mismatch".to_owned(),
            )
        };
        let (accepted, error_code, error_message) = if helper
            && (!std::path::Path::new(&request.root).is_absolute()
                || request.workspace_handle != terminal_host::helper_handle(&request.root)
                || self
                    .workspace_roots
                    .get(&request.workspace_handle)
                    .is_some_and(|existing| {
                        existing.root().to_str() != Some(request.root.as_str())
                    })) {
            invalid()
        } else if request.workspace_handle.is_empty() {
            (
                false,
                "MISSING_WORKSPACE_HANDLE".to_owned(),
                "workspace handle is required".to_owned(),
            )
        } else if !self.workspace_roots.contains_key(&request.workspace_handle)
            && self.workspace_roots.len() >= MAX_WORKSPACE_ROOTS
            && !self.reclaim_unused_terminal_root()
        {
            (
                false,
                "RESOURCE_LIMIT".to_owned(),
                "workspace root limit reached".to_owned(),
            )
        } else {
            match WorkspaceRoot::open(&request.root) {
                Ok(root) if helper && root.root().to_str() != Some(request.root.as_str()) => {
                    invalid()
                }
                // §8.10: a shared terminal root that live PTYs reference stays as it is; a
                // reopen of the same handle neither fails nor replaces it.
                Ok(_) if self.workspace_ref_count(&request.workspace_handle) > 0 => {
                    (true, String::new(), String::new())
                }
                Ok(root) => {
                    self.workspace_roots
                        .insert(request.workspace_handle.clone(), root);
                    (true, String::new(), String::new())
                }
                Err(error) => (
                    false,
                    workspace_error_code(&error).to_owned(),
                    error.to_string(),
                ),
            }
        };
        v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenResponse(
                v1::WorkspaceOpenResponse {
                    request_id: request.request_id,
                    workspace_handle: request.workspace_handle,
                    accepted,
                    error_code,
                    error_message,
                },
            )),
        }
    }

    pub(super) fn workspace(&self, handle: &str) -> Result<&WorkspaceRoot, SessionError> {
        if handle.is_empty() {
            return Err(SessionError::MissingWorkspaceHandle);
        }
        self.workspace_roots
            .get(handle)
            .ok_or_else(|| SessionError::UnknownWorkspace(handle.to_owned()))
    }

    pub(super) fn handle_read_file(
        &mut self,
        request: v1::ReadFileRequest,
    ) -> Result<v1::Frame, SessionError> {
        if !request.read_lease.is_empty() {
            return self.handle_full_read(request);
        }
        let operation_id = request.operation_id.clone();
        let _ = self.accept_operation(&request.operation_id, request.request_digest.clone())?;
        let result = self.workspace(&request.workspace_handle).map(|workspace| {
            read_file_path(&request).and_then(|path| {
                workspace
                    .read_file_os(
                        path,
                        request.offset,
                        usize::try_from(request.max_bytes).unwrap_or(usize::MAX),
                    )
                    .map(|read| (read, whole_file_write_access(workspace, &request)))
            })
        });
        self.accepted_operations.remove(&operation_id);
        let result = result?;
        let response = match result {
            Ok((result, access)) => v1::ReadFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                bytes: result.bytes,
                total_bytes: result.total_bytes,
                truncated: result.truncated,
                error_code: String::new(),
                error_message: String::new(),
                file_writable: access.map(|access| access.0),
                folder_writable: access.map(|access| access.1),
                modified_unix_ms: None,
                sha256: Vec::new(),
            },
            Err(error) => v1::ReadFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                bytes: Vec::new(),
                total_bytes: 0,
                truncated: false,
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
                file_writable: None,
                folder_writable: None,
                modified_unix_ms: None,
                sha256: Vec::new(),
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::ReadFileResponse(response)),
        })
    }

    pub(super) fn handle_list_directory(
        &mut self,
        request: v1::ListDirectoryRequest,
    ) -> Result<v1::Frame, SessionError> {
        let operation_id = request.operation_id.clone();
        let _ = self.accept_operation(&request.operation_id, request.request_digest.clone())?;
        let result = self
            .workspace(&request.workspace_handle)
            .map(|workspace| workspace.list_directory(&request.path));
        self.accepted_operations.remove(&operation_id);
        let result = result?;
        let response = match result {
            Ok(entries) => v1::ListDirectoryResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                entries: entries
                    .into_iter()
                    .map(|entry| v1::DirectoryEntry {
                        path: entry.path,
                        is_directory: entry.is_directory,
                        is_file: entry.is_file,
                        size_bytes: entry.size_bytes,
                        modified_unix_ms: entry.modified_unix_ms,
                        name_not_utf8: entry.name_not_utf8,
                    })
                    .collect(),
                error_code: String::new(),
                error_message: String::new(),
            },
            Err(error) => v1::ListDirectoryResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                entries: Vec::new(),
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::ListDirectoryResponse(response)),
        })
    }

    pub(super) fn handle_filename_search(
        &mut self,
        request: v1::FilenameSearchRequest,
    ) -> Result<v1::Frame, SessionError> {
        let operation_id = request.operation_id.clone();
        let _ = self.accept_operation(&request.operation_id, request.request_digest.clone())?;
        let result = self.workspace(&request.workspace_handle).map(|workspace| {
            workspace.search_entries(&request.path, &request.query, request.max_results as usize)
        });
        self.accepted_operations.remove(&operation_id);
        let result = result?;
        let response = match result {
            Ok(entries) => {
                let truncated = entries.len() >= request.max_results as usize;
                v1::FilenameSearchResponse {
                    request_id: request.request_id,
                    operation_id: request.operation_id,
                    terminal: true,
                    entries: entries
                        .into_iter()
                        .map(|entry| v1::DirectoryEntry {
                            path: entry.path,
                            is_directory: entry.is_directory,
                            is_file: entry.is_file,
                            size_bytes: entry.size_bytes,
                            modified_unix_ms: entry.modified_unix_ms,
                            name_not_utf8: entry.name_not_utf8,
                        })
                        .collect(),
                    truncated,
                    error_code: String::new(),
                    error_message: String::new(),
                }
            }
            Err(error) => v1::FilenameSearchResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                entries: Vec::new(),
                truncated: false,
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::FilenameSearchResponse(response)),
        })
    }

    pub(super) fn handle_content_search(
        &mut self,
        request: v1::ContentSearchRequest,
    ) -> Result<v1::Frame, SessionError> {
        let operation_id = request.operation_id.clone();
        let _ = self.accept_operation(&request.operation_id, request.request_digest.clone())?;
        let result = self.workspace(&request.workspace_handle).map(|workspace| {
            workspace.search_content(&request.path, &request.query, request.max_results as usize)
        });
        self.accepted_operations.remove(&operation_id);
        let result = result?;
        let response = match result {
            Ok(matches) => {
                let truncated = matches.len() >= request.max_results as usize;
                v1::ContentSearchResponse {
                    request_id: request.request_id,
                    operation_id: request.operation_id,
                    terminal: true,
                    matches: matches
                        .into_iter()
                        .map(|item| v1::ContentMatch {
                            path: item.path,
                            line: item.line as u32,
                            column: item.column as u32,
                            excerpt: item.excerpt,
                        })
                        .collect(),
                    truncated,
                    error_code: String::new(),
                    error_message: String::new(),
                }
            }
            Err(error) => v1::ContentSearchResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                matches: Vec::new(),
                truncated: false,
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::ContentSearchResponse(response)),
        })
    }

    pub(super) fn handle_write_file(
        &mut self,
        request: v1::WriteFileRequest,
    ) -> Result<v1::Frame, SessionError> {
        let duplicate = self.accept_operation(&request.operation_id, request.request_digest)?;
        let result = if duplicate {
            Ok(request.bytes.len() as u64)
        } else {
            // An unknown handle writes nothing, so it must not leave the operation accepted:
            // a duplicate of it would otherwise be reported as a successful write.
            let workspace = match self.workspace(&request.workspace_handle) {
                Ok(workspace) => workspace,
                Err(error) => {
                    self.accepted_operations.remove(&request.operation_id);
                    return Err(error);
                }
            };
            let expected_sha256 =
                (!request.expected_sha256.is_empty()).then_some(request.expected_sha256.as_str());
            match (request.create_only, expected_sha256) {
                (true, Some(_)) => Err(WorkspaceError::ConditionalCreate),
                (true, None) => workspace.create_file(&request.path, &request.bytes),
                (false, expected) => workspace.write_file(&request.path, &request.bytes, expected),
            }
        };
        if !duplicate {
            match &result {
                Ok(_) => self.record_write_receipt(
                    &request.operation_id,
                    crate::workspace::content_sha256(&request.bytes),
                ),
                Err(_) => {
                    self.accepted_operations.remove(&request.operation_id);
                }
            }
        }
        let response = match result {
            // `workspace.write` 1.1: a success reports the hash of the bytes now on disk, which
            // are exactly the request bytes (also for a duplicate of an accepted write).
            Ok(written_bytes) => v1::WriteFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                written_bytes,
                error_code: String::new(),
                error_message: String::new(),
                current_sha256: crate::workspace::content_sha256(&request.bytes),
            },
            Err(error) => v1::WriteFileResponse {
                request_id: request.request_id,
                operation_id: request.operation_id,
                terminal: true,
                written_bytes: 0,
                error_code: workspace_error_code(&error).to_owned(),
                error_message: error.to_string(),
                current_sha256: match error {
                    WorkspaceError::WriteConflict { actual, .. } => actual.unwrap_or_default(),
                    _ => String::new(),
                },
            },
        };
        Ok(v1::Frame {
            payload: Some(v1::frame::Payload::WriteFileResponse(response)),
        })
    }
}

/// A read's path: text, or (E4d) the raw bytes of a name that isn't UTF-8 (read only), never
/// both. Non-Unix hosts take text paths only.
pub(super) fn read_file_path(
    request: &v1::ReadFileRequest,
) -> Result<&std::ffi::OsStr, WorkspaceError> {
    if request.path_bytes.is_empty() {
        return Ok(std::ffi::OsStr::new(&request.path));
    }
    #[cfg(unix)]
    if request.path.is_empty() {
        use std::os::unix::ffi::OsStrExt;
        return Ok(std::ffi::OsStr::from_bytes(&request.path_bytes));
    }
    Err(WorkspaceError::InvalidPath(
        String::from_utf8_lossy(&request.path_bytes).into_owned(),
    ))
}

/// The host-side write check for a whole-file read; a range read, a byte path (E4d, never
/// saved) or a failed check claims nothing, so the server keeps its own rules (E4a).
fn whole_file_write_access(
    workspace: &WorkspaceRoot,
    request: &v1::ReadFileRequest,
) -> Option<(bool, bool)> {
    #[cfg(unix)]
    if request.offset == 0 && request.path_bytes.is_empty() {
        return workspace
            .write_access(&request.path)
            .ok()
            .map(|access| (access.file, access.folder));
    }
    let _ = (workspace, request);
    None
}
