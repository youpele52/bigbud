use bigbud_protocol::v1::{self, frame::Payload};

use super::super::super::AgentSession;

impl AgentSession {
    pub(crate) fn handle_transfer_control(
        &mut self,
        request: v1::TransferControlRequest,
    ) -> v1::Frame {
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return control_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
        };
        let response_state = match request.action {
            1 => {
                let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
                    return control_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
                };
                transfer.flow.pause();
                2
            }
            2 => {
                let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
                    return control_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
                };
                transfer.flow.resume();
                1
            }
            4 => {
                let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
                    return control_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
                };
                transfer.flow.cancel();
                let stage = transfer.stage.as_ref();
                self.pending_transfer_files
                    .retain(|(pending_id, _), _| pending_id != &transfer_id);
                if let Some(stage) = stage.as_ref()
                    && let Err(error) = stage.remove()
                {
                    return control_error(
                        request,
                        super::super::super::workspace_error_code(&error),
                        &error.to_string(),
                    );
                }
                self.transfer_sessions.remove(&transfer_id);
                5
            }
            3 => return self.commit_transfer_control(request, transfer_id),
            _ => return control_error(request, "INVALID_ARGUMENT", "invalid transfer action"),
        };
        v1::Frame {
            payload: Some(Payload::TransferControlResponse(Box::new(
                v1::TransferControlResponse {
                    request_id: request.request_id,
                    transfer_id: transfer_id.to_vec(),
                    state: response_state,
                    ..Default::default()
                },
            ))),
        }
    }
}

pub(super) fn root_entry_published(
    stage: &crate::transfer::TransferStage,
    entries: &[bigbud_transfer::Entry],
    effective_paths: &[Vec<u8>],
    relative_path: &[u8],
) -> Result<bool, crate::workspace::WorkspaceError> {
    let root_name = relative_path
        .split(|byte| *byte == b'/')
        .next()
        .unwrap_or_default();
    let Some(position) = entries
        .iter()
        .position(|entry| entry.relative_path.as_slice() == root_name)
    else {
        return Err(crate::workspace::WorkspaceError::InvalidPath(
            "manifest root is invalid".to_owned(),
        ));
    };
    let index = u32::try_from(position)
        .map_err(|_| crate::workspace::WorkspaceError::TransferLimitExceeded)?;
    let effective_root = effective_paths.get(position).ok_or_else(|| {
        crate::workspace::WorkspaceError::InvalidPath(
            "receiver path mapping is unavailable".to_owned(),
        )
    })?;
    stage
        .published_path(index, effective_root)
        .map(|published| published.is_some())
}

pub(super) fn published_nested_path(
    stage: &crate::transfer::TransferStage,
    entries: &[bigbud_transfer::Entry],
    effective_paths: &[Vec<u8>],
    position: usize,
) -> Result<Option<(Vec<u8>, bool)>, crate::workspace::WorkspaceError> {
    let entry = entries.get(position).ok_or_else(|| {
        crate::workspace::WorkspaceError::InvalidPath("manifest entry is unavailable".to_owned())
    })?;
    let Some(separator) = entry.relative_path.iter().position(|byte| *byte == b'/') else {
        return Ok(None);
    };
    let root_name = entry.relative_path.get(..separator).ok_or_else(|| {
        crate::workspace::WorkspaceError::InvalidPath("manifest root is invalid".to_owned())
    })?;
    let root_position = entries
        .iter()
        .position(|candidate| candidate.relative_path.as_slice() == root_name)
        .ok_or_else(|| {
            crate::workspace::WorkspaceError::InvalidPath("manifest root is invalid".to_owned())
        })?;
    let index = u32::try_from(root_position)
        .map_err(|_| crate::workspace::WorkspaceError::TransferLimitExceeded)?;
    let effective_root = effective_paths.get(root_position).ok_or_else(|| {
        crate::workspace::WorkspaceError::InvalidPath(
            "receiver path mapping is unavailable".to_owned(),
        )
    })?;
    let Some((published_root, root_renamed)) = stage.published_path(index, effective_root)? else {
        return Ok(None);
    };
    let effective_path = effective_paths.get(position).ok_or_else(|| {
        crate::workspace::WorkspaceError::InvalidPath(
            "receiver path mapping is unavailable".to_owned(),
        )
    })?;
    let effective_suffix = effective_path
        .get(effective_root.len() + 1..)
        .filter(|_| {
            effective_path.starts_with(effective_root)
                && effective_path.get(effective_root.len()) == Some(&b'/')
        })
        .ok_or_else(|| {
            crate::workspace::WorkspaceError::InvalidPath(
                "effective path is outside its root".to_owned(),
            )
        })?;
    let mut published_path = published_root;
    published_path.push(b'/');
    published_path.extend_from_slice(effective_suffix);
    Ok(Some((
        published_path,
        root_renamed || effective_path.as_slice() != entry.relative_path,
    )))
}

pub(super) fn nested_published_entry(
    stage: &crate::transfer::TransferStage,
    entries: &[bigbud_transfer::Entry],
    effective_paths: &[Vec<u8>],
    position: usize,
) -> Result<Option<v1::TransferPublished>, crate::workspace::WorkspaceError> {
    let Some((relative_path, renamed)) =
        published_nested_path(stage, entries, effective_paths, position)?
    else {
        return Ok(None);
    };
    if !renamed {
        return Ok(None);
    }
    let index = u32::try_from(position)
        .map_err(|_| crate::workspace::WorkspaceError::TransferLimitExceeded)?;
    Ok(Some(v1::TransferPublished {
        index,
        relative_path,
        renamed,
    }))
}

pub(super) fn control_response(
    request: v1::TransferControlRequest,
    transfer_id: [u8; 16],
    state: i32,
    published: Vec<v1::TransferPublished>,
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferControlResponse(Box::new(
            v1::TransferControlResponse {
                request_id: request.request_id,
                transfer_id: transfer_id.to_vec(),
                state,
                published,
                ..Default::default()
            },
        ))),
    }
}

pub(super) fn control_error(
    request: v1::TransferControlRequest,
    code: &str,
    message: &str,
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferControlResponse(Box::new(
            v1::TransferControlResponse {
                request_id: request.request_id,
                transfer_id: request.transfer_id,
                error_code: code.to_owned(),
                error_message: message.to_owned(),
                ..Default::default()
            },
        ))),
    }
}
