use bigbud_protocol::v1;

use super::super::AgentSession;

#[path = "transfer.control.helpers.rs"]
mod helpers;
use helpers::{control_error, control_response, nested_published_entry, root_entry_published};
impl AgentSession {
    fn commit_transfer_control(
        &mut self,
        request: v1::TransferControlRequest,
        transfer_id: [u8; 16],
    ) -> v1::Frame {
        let Some(transfer) = self.transfer_sessions.get_mut(&transfer_id) else {
            return control_error(request, "TRANSFER_UNKNOWN", "transfer is unknown");
        };
        if transfer.role != super::TransferRole::Receiver {
            return control_error(request, "INVALID_ARGUMENT", "only a receiver can commit");
        }
        let Some(stage) = transfer.stage.as_ref() else {
            return control_error(request, "TRANSFER_UNKNOWN", "receiver stage is unavailable");
        };
        let Some(receiver) = transfer.receiver.as_mut() else {
            return control_error(
                request,
                "TRANSFER_UNKNOWN",
                "receiver manifest is unavailable",
            );
        };
        if !receiver.restore_commit(stage) {
            return control_error(
                request,
                "TRANSFER_UNKNOWN",
                "receiver commit manifest is unavailable",
            );
        }
        let Some(journal) = receiver.journal.as_mut() else {
            return control_error(
                request,
                "TRANSFER_UNKNOWN",
                "receiver journal is unavailable",
            );
        };
        if journal.committed {
            let mut published = Vec::new();
            for (position, entry) in receiver.entries.iter().enumerate() {
                if receiver.effective_paths.get(position).is_none() {
                    return control_error(
                        request,
                        "TRANSFER_UNKNOWN",
                        "receiver path mapping is unavailable",
                    );
                }
                if entry.relative_path.contains(&b'/') {
                    if transfer.terminal_placement {
                        let Some(effective_path) = receiver.effective_paths.get(position) else {
                            return control_error(
                                request,
                                "TRANSFER_UNKNOWN",
                                "receiver path mapping is unavailable",
                            );
                        };
                        if effective_path != &entry.relative_path {
                            let mut absolute = stage.absolute_root_bytes();
                            if !absolute.ends_with(b"/") {
                                absolute.push(b'/');
                            }
                            absolute.extend_from_slice(effective_path);
                            published.push(v1::TransferPublished {
                                index: match u32::try_from(position) {
                                    Ok(index) => index,
                                    Err(_) => {
                                        return control_error(
                                            request,
                                            "TRANSFER_LIMIT",
                                            "entry index exceeds limit",
                                        );
                                    }
                                },
                                relative_path: absolute,
                                renamed: true,
                            });
                        }
                        continue;
                    }
                    match nested_published_entry(
                        stage,
                        &receiver.entries,
                        &receiver.effective_paths,
                        position,
                    ) {
                        Ok(Some(entry)) => published.push(entry),
                        Ok(None) => {}
                        Err(error) => {
                            return control_error(
                                request,
                                super::super::workspace_error_code(&error),
                                &error.to_string(),
                            );
                        }
                    }
                    continue;
                }
                let index = match u32::try_from(position) {
                    Ok(index) => index,
                    Err(_) => {
                        return control_error(
                            request,
                            "TRANSFER_LIMIT",
                            "entry index exceeds limit",
                        );
                    }
                };
                if !journal.entries.iter().any(|progress| {
                    progress.index == index
                        && progress.state == bigbud_transfer::JournalState::Staged
                }) {
                    continue;
                }
                let effective_path = match receiver.effective_paths.get(position) {
                    Some(path) => path,
                    None => {
                        return control_error(
                            request,
                            "TRANSFER_UNKNOWN",
                            "receiver path mapping is unavailable",
                        );
                    }
                };
                let (path, renamed) = if transfer.terminal_placement {
                    let mut absolute = stage.absolute_root_bytes();
                    if !absolute.ends_with(b"/") {
                        absolute.push(b'/');
                    }
                    absolute.extend_from_slice(effective_path);
                    (absolute, effective_path != &entry.relative_path)
                } else {
                    match stage.published_path(index, effective_path) {
                        Ok(Some(published)) => published,
                        Ok(None) => {
                            return control_error(
                                request,
                                "UNKNOWN_OUTCOME",
                                "published transfer path is unavailable",
                            );
                        }
                        Err(error) => {
                            return control_error(
                                request,
                                super::super::workspace_error_code(&error),
                                &error.to_string(),
                            );
                        }
                    }
                };
                published.push(v1::TransferPublished {
                    index,
                    relative_path: path,
                    renamed,
                });
            }
            return control_response(request, transfer_id, 4, published);
        }
        if !journal.entries.iter().all(|entry| {
            matches!(
                entry.state,
                bigbud_transfer::JournalState::Staged
                    | bigbud_transfer::JournalState::Skipped
                    | bigbud_transfer::JournalState::Failed
            )
        }) {
            return control_error(
                request,
                "INVALID_ARGUMENT",
                "transfer entries are not settled",
            );
        }
        let entries = receiver.entries.clone();
        if !transfer.terminal_placement {
            for (position, entry) in entries.iter().enumerate() {
                if entry.relative_path.contains(&b'/') {
                    continue;
                }
                let index = match u32::try_from(position) {
                    Ok(index) => index,
                    Err(_) => {
                        return control_error(
                            request,
                            "TRANSFER_LIMIT",
                            "entry index exceeds limit",
                        );
                    }
                };
                let Some(effective_path) = receiver.effective_paths.get(position) else {
                    return control_error(
                        request,
                        "TRANSFER_UNKNOWN",
                        "receiver path mapping is unavailable",
                    );
                };
                if journal.entries.iter().any(|progress| {
                    progress.index == index
                        && progress.state == bigbud_transfer::JournalState::Staged
                }) && let Err(error) = stage.prepare_publish_intent(index, effective_path)
                {
                    return control_error(
                        request,
                        super::super::workspace_error_code(&error),
                        &error.to_string(),
                    );
                }
            }
        }
        for (position, entry) in entries.iter().enumerate().filter(|(_, entry)| {
            entry.kind == bigbud_transfer::EntryKind::Symlink
                && entry.skip == bigbud_transfer::EntrySkip::None
        }) {
            if !transfer.terminal_placement {
                match root_entry_published(
                    stage,
                    &entries,
                    &receiver.effective_paths,
                    &entry.relative_path,
                ) {
                    Ok(true) => continue,
                    Ok(false) => {}
                    Err(error) => {
                        return control_error(
                            request,
                            super::super::workspace_error_code(&error),
                            &error.to_string(),
                        );
                    }
                }
            }
            let Some(effective_path) = receiver.effective_paths.get(position) else {
                return control_error(
                    request,
                    "TRANSFER_UNKNOWN",
                    "receiver path mapping is unavailable",
                );
            };
            if let Err(error) = stage.set_symlink_mtime(effective_path, entry.mtime_ns) {
                return control_error(
                    request,
                    super::super::workspace_error_code(&error),
                    &error.to_string(),
                );
            }
        }
        for (position, entry) in entries.iter().enumerate().rev().filter(|(_, entry)| {
            entry.kind == bigbud_transfer::EntryKind::Directory
                && entry.skip == bigbud_transfer::EntrySkip::None
        }) {
            if !transfer.terminal_placement {
                match root_entry_published(
                    stage,
                    &entries,
                    &receiver.effective_paths,
                    &entry.relative_path,
                ) {
                    Ok(true) => continue,
                    Ok(false) => {}
                    Err(error) => {
                        return control_error(
                            request,
                            super::super::workspace_error_code(&error),
                            &error.to_string(),
                        );
                    }
                }
            }
            let Some(effective_path) = receiver.effective_paths.get(position) else {
                return control_error(
                    request,
                    "TRANSFER_UNKNOWN",
                    "receiver path mapping is unavailable",
                );
            };
            if let Err(error) =
                stage.set_directory_metadata(effective_path, entry.mode, entry.mtime_ns)
            {
                return control_error(
                    request,
                    super::super::workspace_error_code(&error),
                    &error.to_string(),
                );
            }
        }
        let mut published = Vec::new();
        for (position, entry) in entries.iter().enumerate() {
            let effective_path = match receiver.effective_paths.get(position) {
                Some(path) => path,
                None => {
                    return control_error(
                        request,
                        "TRANSFER_UNKNOWN",
                        "receiver path mapping is unavailable",
                    );
                }
            };
            if entry.relative_path.contains(&b'/') {
                if !transfer.terminal_placement {
                    match nested_published_entry(
                        stage,
                        &entries,
                        &receiver.effective_paths,
                        position,
                    ) {
                        Ok(Some(entry)) => published.push(entry),
                        Ok(None) => {}
                        Err(error) => {
                            return control_error(
                                request,
                                super::super::workspace_error_code(&error),
                                &error.to_string(),
                            );
                        }
                    }
                } else if effective_path != &entry.relative_path {
                    let mut absolute = stage.absolute_root_bytes();
                    if !absolute.ends_with(b"/") {
                        absolute.push(b'/');
                    }
                    absolute.extend_from_slice(effective_path);
                    published.push(v1::TransferPublished {
                        index: match u32::try_from(position) {
                            Ok(index) => index,
                            Err(_) => {
                                return control_error(
                                    request,
                                    "TRANSFER_LIMIT",
                                    "entry index exceeds limit",
                                );
                            }
                        },
                        relative_path: absolute,
                        renamed: true,
                    });
                }
                continue;
            }
            let index = match u32::try_from(position) {
                Ok(index) => index,
                Err(_) => {
                    return control_error(request, "TRANSFER_LIMIT", "entry index exceeds limit");
                }
            };
            let Some(progress) = journal
                .entries
                .iter()
                .find(|progress| progress.index == index)
            else {
                return control_error(request, "TRANSFER_UNKNOWN", "receiver journal is invalid");
            };
            if progress.state != bigbud_transfer::JournalState::Staged {
                continue;
            }
            let (path, renamed) = if transfer.terminal_placement {
                let mut absolute = stage.absolute_root_bytes();
                if !absolute.ends_with(b"/") {
                    absolute.push(b'/');
                }
                absolute.extend_from_slice(effective_path);
                (absolute, effective_path != &entry.relative_path)
            } else {
                match stage.publish_top_level(index, effective_path) {
                    Ok((path, renamed)) => (path, renamed),
                    Err(error) => {
                        return control_error(
                            request,
                            super::super::workspace_error_code(&error),
                            &error.to_string(),
                        );
                    }
                }
            };
            published.push(v1::TransferPublished {
                index,
                relative_path: path,
                renamed,
            });
        }
        journal.committed = true;
        if let Err(error) = crate::transfer::JournalStore::for_stage(stage).write(journal) {
            return control_error(
                request,
                super::super::workspace_error_code(&error),
                &error.to_string(),
            );
        }
        control_response(request, transfer_id, 4, published)
    }
}
