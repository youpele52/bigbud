use bigbud_protocol::v1;
use bigbud_transfer::{EntryKind, EntrySkip, JournalState};

use super::super::super::SessionError;
use super::{TransferReceiver, transfer_file_request};

const MAX_FILES_IN_FLIGHT: usize = 4;
const LARGE_FILE_BYTES: u64 = 64 * 1024 * 1024;

type FileSelection = (u32, i32, u64, Vec<u8>, u64);

/// Stops at the first `slots` small files, so a tree of many files is not rescanned to its end
/// for each one that finishes. A large file is chosen only alone and when nothing small is left.
fn choose_requests(
    selections: impl IntoIterator<Item = FileSelection>,
    in_flight: &std::collections::HashSet<u32>,
    slots: usize,
) -> Vec<FileSelection> {
    let mut small = Vec::new();
    let mut large = None;
    if slots == 0 {
        return small;
    }
    for selection in selections {
        if in_flight.contains(&selection.0) {
            continue;
        }
        if selection.4 > LARGE_FILE_BYTES {
            if in_flight.is_empty() && large.is_none() {
                large = Some(selection);
            }
            continue;
        }
        small.push(selection);
        if small.len() == slots {
            break;
        }
    }
    if small.is_empty() {
        small.extend(large);
    }
    small
}

#[cfg(test)]
#[path = "transfer.receive.request.tests.rs"]
mod tests;

pub(crate) fn next_file_request(
    receiver: &mut TransferReceiver,
    stage: &crate::transfer::TransferStage,
    transfer_id: &[u8; 16],
) -> Result<Option<Vec<v1::Frame>>, SessionError> {
    let in_flight: std::collections::HashSet<u32> = receiver
        .requested_resume_from
        .keys()
        .chain(receiver.active_files.keys())
        .copied()
        .collect();
    let exclusive = in_flight.iter().any(|index| {
        receiver
            .entries
            .get(*index as usize)
            .is_some_and(|entry| entry.size > LARGE_FILE_BYTES)
    });
    let slots = if exclusive {
        0
    } else {
        MAX_FILES_IN_FLIGHT.saturating_sub(in_flight.len())
    };
    let Some(journal) = receiver.journal.as_ref() else {
        return Ok(None);
    };
    let selections = receiver
        .entries
        .iter()
        .enumerate()
        .filter_map(|(position, entry)| {
            if entry.kind != EntryKind::File || entry.skip != EntrySkip::None {
                return None;
            }
            let index = u32::try_from(position).ok()?;
            let progress = journal.entry(index)?;
            match progress.state {
                JournalState::Pending => {
                    Some((index, 1, 0, entry.relative_path.clone(), entry.size))
                }
                JournalState::Partial => Some((
                    index,
                    2,
                    progress.verified_bytes,
                    entry.relative_path.clone(),
                    entry.size,
                )),
                JournalState::Staged | JournalState::Skipped | JournalState::Failed => None,
            }
        });
    let selections = choose_requests(selections, &in_flight, slots);
    if selections.is_empty() {
        return Ok(None);
    }
    let mut frames = Vec::new();
    for (index, mut basis, mut resume_from, path, size) in selections {
        let mut basis_file = if basis == 2 {
            stage
                .rotate_part_to_basis(index, resume_from)
                .map_err(|error| SessionError::Transfer(error.to_string()))?;
            stage
                .open_basis(index)
                .map_err(|error| SessionError::Transfer(error.to_string()))?
        } else {
            stage
                .open_existing_basis(&path, size)
                .map_err(|error| SessionError::Transfer(error.to_string()))?
                .inspect(|_| basis = 3)
        };
        if basis == 2 || basis == 3 {
            if let Some(file) = basis_file.as_mut() {
                let len = if basis == 2 { resume_from } else { size };
                if super::super::signature::signature_params(len).is_none() {
                    basis = 1;
                    resume_from = 0;
                } else {
                    let signature = bigbud_transfer::SignatureWriter::write(file, len)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    let params = super::super::signature::signature_params(len)
                        .ok_or(SessionError::UnexpectedMessage)?;
                    let signature_frames =
                        super::super::signature::signature_frames(transfer_id, index, &signature)
                            .map_err(|error| SessionError::Transfer(error.to_owned()))?;
                    receiver.bases.insert(
                        index,
                        file.try_clone()
                            .map_err(|error| SessionError::Transfer(error.to_string()))?,
                    );
                    receiver.signatures.insert(index, signature);
                    stage
                        .create_part(index)
                        .map_err(|error| SessionError::Transfer(error.to_string()))?;
                    frames.push(transfer_file_request(
                        transfer_id,
                        index,
                        basis,
                        resume_from,
                        params.blocks as u32,
                        params.block_size as u32,
                    ));
                    frames.extend(signature_frames.into_iter().map(|signature| v1::Frame {
                        payload: Some(v1::frame::Payload::TransferSignature(Box::new(signature))),
                    }));
                    receiver.requested_resume_from.insert(index, resume_from);
                    continue;
                }
            } else {
                basis = 1;
                resume_from = 0;
            }
        }
        stage
            .create_part(index)
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        receiver.requested_resume_from.insert(index, resume_from);
        frames.push(transfer_file_request(
            transfer_id,
            index,
            basis,
            resume_from,
            0,
            0,
        ));
    }
    Ok(Some(frames))
}
