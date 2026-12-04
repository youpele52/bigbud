use bigbud_protocol::v1;
use bigbud_transfer::{
    Entry, EntryKind, EntrySkip, JournalEntry, JournalState, TransferJournal, manifest_digest,
    validate_relative,
};

use crate::transfer::{JournalStore, MAX_TRANSFER_ENTRIES, MAX_TRANSFER_TOTAL_BYTES};

use super::super::super::{AgentSession, SessionError};
use super::super::TransferRole;
use super::{next_file_request, skip_error_code, transfer_file_result, transfer_id};

impl AgentSession {
    pub fn handle_transfer_manifest(
        &mut self,
        message: v1::TransferManifest,
    ) -> Result<Vec<v1::Frame>, SessionError> {
        let transfer_id = transfer_id(&message.transfer_id)?;
        let Some(transfer) = self.transfer_sessions.get_mut(&transfer_id) else {
            return Err(SessionError::Transfer(
                "unknown transfer manifest".to_owned(),
            ));
        };
        if transfer.role != TransferRole::Receiver {
            return Err(SessionError::Transfer(
                "manifest sent to a non-receiver role".to_owned(),
            ));
        }
        let receiver = transfer
            .receiver
            .as_mut()
            .ok_or(SessionError::UnexpectedMessage)?;
        if receiver.manifest_complete || message.seq != receiver.next_manifest_sequence {
            return Err(SessionError::Transfer(
                "transfer manifest sequence is invalid".to_owned(),
            ));
        }
        for wire_entry in message.entries {
            if receiver.entries.len() >= receiver.max_entries.min(MAX_TRANSFER_ENTRIES) {
                return Err(SessionError::Transfer("TRANSFER_LIMIT".to_owned()));
            }
            let index = u32::try_from(receiver.entries.len())
                .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
            if wire_entry.index != index
                || !receiver.seen_paths.insert(wire_entry.relative_path.clone())
            {
                return Err(SessionError::Transfer(
                    "manifest indices or paths are duplicated".to_owned(),
                ));
            }
            validate_relative(&wire_entry.relative_path)
                .map_err(|_| SessionError::Transfer("INVALID_PATH".to_owned()))?;
            let kind = match wire_entry.kind {
                1 => EntryKind::File,
                2 => EntryKind::Directory,
                3 => EntryKind::Symlink,
                _ => return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned())),
            };
            let skip = match wire_entry.skip {
                1 => EntrySkip::None,
                2 => EntrySkip::SpecialFile,
                3 => EntrySkip::UnsafeSymlink,
                4 => EntrySkip::Unreadable,
                _ => return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned())),
            };
            if wire_entry.mode & !0o777 != 0
                || (kind != EntryKind::File && wire_entry.size != 0)
                || (kind == EntryKind::Symlink
                    && skip == EntrySkip::None
                    && wire_entry.link_target.is_empty())
                || (kind != EntryKind::Symlink && !wire_entry.link_target.is_empty())
            {
                return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
            }
            let total = receiver
                .entries
                .iter()
                .try_fold(wire_entry.size, |sum, entry| sum.checked_add(entry.size))
                .ok_or_else(|| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
            if total > receiver.max_total_bytes.min(MAX_TRANSFER_TOTAL_BYTES) {
                return Err(SessionError::Transfer("TRANSFER_LIMIT".to_owned()));
            }
            receiver.entries.push(Entry {
                relative_path: wire_entry.relative_path,
                kind,
                skip,
                size: wire_entry.size,
                mode: wire_entry.mode,
                mtime_ns: wire_entry.mtime_ns,
                link_target: (!wire_entry.link_target.is_empty()).then_some(wire_entry.link_target),
            });
        }
        receiver.next_manifest_sequence = receiver
            .next_manifest_sequence
            .checked_add(1)
            .ok_or_else(|| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
        if !message.last {
            if !message.manifest_digest.is_empty() {
                return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
            }
            return Ok(Vec::new());
        }
        let digest = <[u8; 32]>::try_from(message.manifest_digest.as_slice())
            .map_err(|_| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
        let actual = manifest_digest(&receiver.entries)
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        if digest != actual {
            return Err(SessionError::Transfer("INTEGRITY_MISMATCH".to_owned()));
        }
        receiver.manifest_complete = true;
        finalize_manifest(self, transfer_id, digest)
    }
}

fn finalize_manifest(
    session: &mut AgentSession,
    transfer_id: [u8; 16],
    digest: [u8; 32],
) -> Result<Vec<v1::Frame>, SessionError> {
    let transfer = session
        .transfer_sessions
        .get_mut(&transfer_id)
        .ok_or(SessionError::UnexpectedMessage)?;
    let journal_mismatch = {
        let receiver = transfer
            .receiver
            .as_ref()
            .ok_or(SessionError::UnexpectedMessage)?;
        receiver.journal.as_ref().is_some_and(|existing| {
            existing.manifest_digest != digest
                || existing.transfer_id != transfer_id
                || existing.entries.len() != receiver.entries.len()
        })
    };
    if journal_mismatch {
        transfer
            .stage
            .as_ref()
            .ok_or(SessionError::UnexpectedMessage)?
            .remove()
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        let replacement = if transfer.terminal_placement {
            crate::transfer::TransferStage::open_terminal(&transfer.destination, transfer_id)
        } else {
            crate::transfer::TransferStage::open_or_create(
                transfer
                    .workspace
                    .as_ref()
                    .ok_or(SessionError::UnexpectedMessage)?,
                &transfer.destination,
                transfer_id,
            )
        }
        .map_err(|error| SessionError::Transfer(error.to_string()))?;
        transfer.stage = Some(replacement);
        if let Some(receiver) = transfer.receiver.as_mut() {
            receiver.journal = None;
        }
    }
    let stage = transfer
        .stage
        .as_ref()
        .ok_or(SessionError::UnexpectedMessage)?;
    let resolved = {
        let receiver = transfer
            .receiver
            .as_ref()
            .ok_or(SessionError::UnexpectedMessage)?;
        stage
            .resolve_manifest_paths(&receiver.entries, &digest)
            .map_err(|error| SessionError::Transfer(error.to_string()))?
    };
    let receiver = transfer
        .receiver
        .as_mut()
        .ok_or(SessionError::UnexpectedMessage)?;
    receiver.effective_paths = resolved
        .iter()
        .map(|path| path.relative_path.clone())
        .collect();
    receiver.rename_attempts = resolved
        .into_iter()
        .map(|path| path.rename_attempt)
        .collect();
    let mut journal = match receiver.journal.take() {
        Some(journal) => journal,
        None => {
            let entries = receiver
                .entries
                .iter()
                .enumerate()
                .map(|(index, _entry)| {
                    Ok(JournalEntry {
                        index: u32::try_from(index)
                            .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?,
                        state: JournalState::Pending,
                        verified_bytes: 0,
                    })
                })
                .collect::<Result<Vec<_>, SessionError>>()?;
            TransferJournal {
                transfer_id,
                manifest_digest: digest,
                entries,
                committed: false,
            }
        }
    };
    let bytes_needed = receiver
        .entries
        .iter()
        .zip(&journal.entries)
        .try_fold(0u64, |sum, (entry, progress)| {
            if entry.kind != EntryKind::File
                || entry.skip != EntrySkip::None
                || matches!(
                    progress.state,
                    JournalState::Staged | JournalState::Skipped | JournalState::Failed
                )
            {
                return Some(sum);
            }
            sum.checked_add(entry.size.saturating_sub(progress.verified_bytes))
        })
        .ok_or_else(|| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
    stage
        .ensure_space(bytes_needed)
        .map_err(|error| SessionError::Transfer(error.to_string()))?;
    let mut responses = Vec::new();
    for (index, entry) in receiver.entries.iter().enumerate() {
        let index = u32::try_from(index)
            .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
        let journal_index = usize::try_from(index)
            .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
        let journal_entry = journal
            .entries
            .get_mut(journal_index)
            .ok_or(SessionError::UnexpectedMessage)?;
        match journal_entry.state {
            JournalState::Staged => {
                responses.push(transfer_file_result(&transfer_id, index, 1, ""));
                continue;
            }
            JournalState::Skipped => {
                responses.push(transfer_file_result(
                    &transfer_id,
                    index,
                    2,
                    skip_error_code(entry.skip),
                ));
                continue;
            }
            JournalState::Failed => {
                responses.push(transfer_file_result(
                    &transfer_id,
                    index,
                    3,
                    "TRANSFER_FAILED",
                ));
                continue;
            }
            JournalState::Pending | JournalState::Partial => {}
        }
        if entry.skip != EntrySkip::None {
            journal_entry.state = JournalState::Skipped;
            responses.push(transfer_file_result(&transfer_id, index, 2, ""));
            continue;
        }
        let effective_path = receiver
            .effective_paths
            .get(journal_index)
            .ok_or(SessionError::UnexpectedMessage)?;
        match entry.kind {
            EntryKind::Directory => {
                stage
                    .create_directory(effective_path)
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                journal_entry.state = JournalState::Staged;
            }
            EntryKind::Symlink => {
                if let Some(target) = entry.link_target.as_deref() {
                    stage
                        .create_symlink(effective_path, target)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    journal_entry.state = JournalState::Staged;
                } else {
                    journal_entry.state = JournalState::Skipped;
                    responses.push(transfer_file_result(
                        &transfer_id,
                        index,
                        2,
                        "UNSAFE_SYMLINK",
                    ));
                }
            }
            EntryKind::File => {}
        }
        if journal_entry.state == JournalState::Staged {
            responses.push(transfer_file_result(&transfer_id, index, 1, ""));
        }
    }
    let store = JournalStore::for_stage(stage);
    store
        .write(&journal)
        .map_err(|error| SessionError::Transfer(error.to_string()))?;
    receiver.journal = Some(journal);
    if let Some(requests) = next_file_request(receiver, stage, &transfer_id)? {
        responses.extend(requests);
    }
    Ok(responses)
}
