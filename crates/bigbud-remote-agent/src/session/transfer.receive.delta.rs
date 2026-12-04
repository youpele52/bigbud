use bigbud_protocol::v1;
use bigbud_transfer::JournalState;
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom, Write};

use crate::transfer::{JournalStore, TRANSFER_METADATA_CHECKPOINT_BYTES};

use super::super::super::{AgentSession, SessionError};
use super::super::TransferRole;
use super::{
    apply_metadata, credit_frame, fail_file, journal_entry_mut, mark_file_state, next_request,
    transfer_file_request, transfer_file_result, transfer_id,
};

impl AgentSession {
    pub fn handle_transfer_delta(
        &mut self,
        message: v1::TransferDelta,
    ) -> Result<Vec<v1::Frame>, SessionError> {
        let transfer_id = transfer_id(&message.transfer_id)?;
        let transfer = self
            .transfer_sessions
            .get_mut(&transfer_id)
            .ok_or_else(|| SessionError::Transfer("unknown transfer delta".to_owned()))?;
        if transfer.role != TransferRole::Receiver {
            return Err(SessionError::Transfer(
                "delta sent to a non-receiver role".to_owned(),
            ));
        }
        let stage = transfer
            .stage
            .as_ref()
            .ok_or(SessionError::UnexpectedMessage)?;
        let receiver = transfer
            .receiver
            .as_mut()
            .ok_or(SessionError::UnexpectedMessage)?;
        if !receiver.manifest_complete {
            return Err(SessionError::Transfer(
                "delta arrived before the manifest completed".to_owned(),
            ));
        }
        let index = usize::try_from(message.index)
            .map_err(|_| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
        let entry = receiver
            .entries
            .get(index)
            .filter(|entry| {
                entry.kind == bigbud_transfer::EntryKind::File
                    && entry.skip == bigbud_transfer::EntrySkip::None
            })
            .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
        let path = receiver
            .effective_paths
            .get(index)
            .ok_or(SessionError::UnexpectedMessage)?
            .clone();
        let expected_sequence = receiver
            .active_files
            .get(&message.index)
            .map_or(0, |active| active.next_sequence);
        if message.seq != expected_sequence {
            return Err(SessionError::Transfer(
                "delta sequence is out of order".to_owned(),
            ));
        }
        if message.source_changed {
            return fail_file(
                transfer_id,
                message.index,
                "SOURCE_CHANGED",
                stage,
                receiver,
            );
        }
        if message.last {
            if message.file_sha256.len() != 32 {
                return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
            }
        } else if !message.file_sha256.is_empty() {
            return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
        }
        if let std::collections::hash_map::Entry::Vacant(slot) =
            receiver.active_files.entry(message.index)
        {
            if message.seq != 0 {
                return Err(SessionError::Transfer(
                    "delta sequence is out of order".to_owned(),
                ));
            }
            let checkpoint = receiver
                .journal
                .as_ref()
                .and_then(|journal| {
                    journal
                        .entries
                        .iter()
                        .find(|entry| entry.index == message.index)
                })
                .filter(|entry| entry.state == JournalState::Partial)
                .map_or(0, |entry| entry.verified_bytes);
            let resume_from = receiver
                .requested_resume_from
                .remove(&message.index)
                .ok_or(SessionError::UnexpectedMessage)?;
            if resume_from != checkpoint {
                return Err(SessionError::Transfer(
                    "invalid transfer resume offset".to_owned(),
                ));
            }
            let mut file = stage
                .open_part(message.index)
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            let mut hasher = Sha256::new();
            let mut written = 0u64;
            if resume_from > 0 {
                let basis = receiver
                    .bases
                    .get_mut(&message.index)
                    .ok_or_else(|| SessionError::Transfer("missing partial basis".to_owned()))?;
                let basis_len = basis
                    .metadata()
                    .map_err(|error| SessionError::Transfer(error.to_string()))?
                    .len();
                if basis_len < resume_from {
                    return Err(SessionError::Transfer("SOURCE_CHANGED".to_owned()));
                }
                basis
                    .seek(SeekFrom::Start(0))
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                let mut remaining = resume_from;
                let mut buffer = vec![0; 64 * 1024];
                while remaining > 0 {
                    let count = usize::try_from(remaining.min(buffer.len() as u64))
                        .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
                    let chunk = buffer
                        .get_mut(..count)
                        .ok_or(SessionError::UnexpectedMessage)?;
                    basis
                        .read_exact(chunk)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    file.write_all(chunk)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    hasher.update(&*chunk);
                    written = written
                        .checked_add(count as u64)
                        .ok_or_else(|| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
                    remaining -= count as u64;
                }
            }
            slot.insert(super::ActiveFile {
                file,
                hasher,
                written,
                next_sequence: 0,
                checkpointed: written,
            });
        }
        let active = receiver
            .active_files
            .get_mut(&message.index)
            .ok_or(SessionError::UnexpectedMessage)?;
        if active.next_sequence != message.seq {
            return Err(SessionError::Transfer(
                "delta sequence is out of order".to_owned(),
            ));
        }
        let mut credited = 0u64;
        let expected_size = entry.size;
        for operation in message.ops {
            match operation.op {
                Some(v1::transfer_op::Op::Literal(bytes)) => {
                    if bytes.len() > 256 * 1024 {
                        return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
                    }
                    let next = active
                        .written
                        .checked_add(bytes.len() as u64)
                        .filter(|value| *value <= expected_size)
                        .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
                    active
                        .file
                        .write_all(&bytes)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    active.hasher.update(&bytes);
                    active.written = next;
                    credited = credited.saturating_add(bytes.len() as u64);
                }
                Some(v1::transfer_op::Op::Copy(copy)) => {
                    let signature = receiver.signatures.get(&message.index).ok_or_else(|| {
                        SessionError::Transfer("copy without basis signature".to_owned())
                    })?;
                    if copy.count == 0 {
                        return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
                    }
                    let start = u64::from(copy.block)
                        .checked_mul(signature.block_size as u64)
                        .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
                    let blocks = u64::from(copy.count);
                    let end_block = u64::from(copy.block)
                        .checked_add(blocks)
                        .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
                    if end_block > signature.blocks.len() as u64 {
                        return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned()));
                    }
                    let copy_len = blocks
                        .checked_mul(signature.block_size as u64)
                        .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?
                        .min(signature.file_len.saturating_sub(start));
                    let next = active
                        .written
                        .checked_add(copy_len)
                        .filter(|value| *value <= expected_size)
                        .ok_or_else(|| SessionError::Transfer("INVALID_ARGUMENT".to_owned()))?;
                    let basis = receiver
                        .bases
                        .get_mut(&message.index)
                        .ok_or_else(|| SessionError::Transfer("missing copy basis".to_owned()))?;
                    basis
                        .seek(SeekFrom::Start(start))
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    let mut remaining = copy_len;
                    let mut buffer = vec![0; 64 * 1024];
                    while remaining > 0 {
                        let count = usize::try_from(remaining.min(buffer.len() as u64))
                            .map_err(|_| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
                        let chunk = buffer
                            .get_mut(..count)
                            .ok_or(SessionError::UnexpectedMessage)?;
                        basis
                            .read_exact(chunk)
                            .map_err(|error| SessionError::Transfer(error.to_string()))?;
                        active
                            .file
                            .write_all(chunk)
                            .map_err(|error| SessionError::Transfer(error.to_string()))?;
                        active.hasher.update(&*chunk);
                        remaining -= count as u64;
                    }
                    active.written = next;
                }
                None => return Err(SessionError::Transfer("INVALID_ARGUMENT".to_owned())),
            }
        }
        active.next_sequence = active
            .next_sequence
            .checked_add(1)
            .ok_or_else(|| SessionError::Transfer("TRANSFER_LIMIT".to_owned()))?;
        if active.written.saturating_sub(active.checkpointed) >= TRANSFER_METADATA_CHECKPOINT_BYTES
        {
            active
                .file
                .sync_all()
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            let journal = receiver
                .journal
                .as_mut()
                .ok_or(SessionError::UnexpectedMessage)?;
            let journal_entry = journal_entry_mut(&mut journal.entries, message.index)
                .ok_or(SessionError::UnexpectedMessage)?;
            journal_entry.state = JournalState::Partial;
            journal_entry.verified_bytes = active.written;
            JournalStore::for_stage(stage)
                .write(journal)
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            active.checkpointed = active.written;
        }
        let mut responses = Vec::new();
        if credited > 0 {
            responses.push(credit_frame(&transfer_id, credited));
        }
        if !message.last {
            return Ok(responses);
        }
        let active = receiver
            .active_files
            .remove(&message.index)
            .ok_or(SessionError::UnexpectedMessage)?;
        let digest = active.hasher.finalize();
        let digest_matches =
            active.written == expected_size && digest.as_slice() == message.file_sha256.as_slice();
        if !digest_matches {
            let retries = receiver.retries.entry(message.index).or_default();
            *retries = retries.saturating_add(1);
            if *retries < 2 {
                drop(active.file);
                stage
                    .remove_part(message.index)
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                stage
                    .remove_basis(message.index)
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                stage
                    .create_part(message.index)
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                receiver.bases.remove(&message.index);
                receiver.signatures.remove(&message.index);
                mark_file_state(receiver, message.index, JournalState::Pending, 0)?;
                receiver.requested_resume_from.insert(message.index, 0);
                JournalStore::for_stage(stage)
                    .write(
                        receiver
                            .journal
                            .as_ref()
                            .ok_or(SessionError::UnexpectedMessage)?,
                    )
                    .map_err(|error| SessionError::Transfer(error.to_string()))?;
                responses.push(transfer_file_request(
                    &transfer_id,
                    message.index,
                    1,
                    0,
                    0,
                    0,
                ));
                return Ok(responses);
            }
            drop(active.file);
            stage
                .remove_part(message.index)
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            receiver.bases.remove(&message.index);
            receiver.signatures.remove(&message.index);
            mark_file_state(receiver, message.index, JournalState::Failed, 0)?;
            JournalStore::for_stage(stage)
                .write(
                    receiver
                        .journal
                        .as_ref()
                        .ok_or(SessionError::UnexpectedMessage)?,
                )
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            responses.push(transfer_file_result(
                &transfer_id,
                message.index,
                3,
                "INTEGRITY_MISMATCH",
            ));
            responses.extend(next_request(receiver, stage, &transfer_id)?);
            return Ok(responses);
        }
        active
            .file
            .sync_all()
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        stage
            .publish_part(message.index, &path)
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        apply_metadata(&active.file, entry.mode, entry.mtime_ns)?;
        active
            .file
            .sync_all()
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        receiver.bases.remove(&message.index);
        receiver.signatures.remove(&message.index);
        mark_file_state(
            receiver,
            message.index,
            JournalState::Staged,
            active.written,
        )?;
        JournalStore::for_stage(stage)
            .write(
                receiver
                    .journal
                    .as_ref()
                    .ok_or(SessionError::UnexpectedMessage)?,
            )
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        responses.push(transfer_file_result(&transfer_id, message.index, 1, ""));
        responses.extend(next_request(receiver, stage, &transfer_id)?);
        Ok(responses)
    }
}
