#[path = "transfer.receive.delta.rs"]
mod delta;
#[path = "transfer.receive.manifest.rs"]
mod manifest;
#[path = "transfer.receive.request.rs"]
mod request;

use bigbud_transfer::Signature;
use std::collections::{HashMap, HashSet};
use std::fs::File;

use bigbud_protocol::v1;
use bigbud_transfer::{Entry, JournalEntry, TransferJournal};
use sha2::Sha256;
use std::os::unix::fs::PermissionsExt;

use super::super::super::SessionError;
use crate::transfer::{JournalStore, effective_receiver_file_mode, system_time_from_unix_nanos};
pub(super) use request::next_file_request;

pub(super) struct TransferReceiver {
    pub(super) max_entries: usize,
    pub(super) max_total_bytes: u64,
    pub(super) next_manifest_sequence: u32,
    pub(super) entries: Vec<Entry>,
    pub(super) effective_paths: Vec<Vec<u8>>,
    pub(super) rename_attempts: Vec<u8>,
    pub(super) seen_paths: HashSet<Vec<u8>>,
    pub(super) manifest_complete: bool,
    pub(super) retries: HashMap<u32, u8>,
    pub(super) active_files: HashMap<u32, ActiveFile>,
    pub(super) requested_resume_from: HashMap<u32, u64>,
    pub(super) bases: HashMap<u32, File>,
    pub(super) signatures: HashMap<u32, Signature>,
    pub(super) journal: Option<TransferJournal>,
}

pub(super) struct ActiveFile {
    pub(super) file: File,
    pub(super) hasher: Sha256,
    pub(super) written: u64,
    pub(super) next_sequence: u32,
    pub(super) checkpointed: u64,
}

impl TransferReceiver {
    pub(super) fn restore_commit(&mut self, stage: &crate::transfer::TransferStage) -> bool {
        if self.manifest_complete {
            return true;
        }
        if self.next_manifest_sequence != 0 || !self.entries.is_empty() {
            return false;
        }
        let Some(journal) = &self.journal else {
            return false;
        };
        if journal.entries.iter().enumerate().any(|(i, e)| {
            e.index as usize != i
                || !matches!(
                    e.state,
                    bigbud_transfer::JournalState::Staged
                        | bigbud_transfer::JournalState::Skipped
                        | bigbud_transfer::JournalState::Failed
                )
        }) {
            return false;
        }
        let Ok((entries, paths)) =
            stage.load_commit_manifest(journal, self.max_entries, self.max_total_bytes)
        else {
            return false;
        };
        self.entries = entries;
        self.effective_paths = paths.into_iter().map(|p| p.relative_path).collect();
        self.manifest_complete = true;
        true
    }

    pub(super) fn new(
        journal: Option<TransferJournal>,
        max_entries: usize,
        max_total_bytes: u64,
    ) -> Self {
        Self {
            max_entries,
            max_total_bytes,
            next_manifest_sequence: 0,
            entries: Vec::new(),
            effective_paths: Vec::new(),
            rename_attempts: Vec::new(),
            seen_paths: HashSet::new(),
            manifest_complete: false,
            retries: HashMap::new(),
            active_files: HashMap::new(),
            requested_resume_from: HashMap::new(),
            bases: HashMap::new(),
            signatures: HashMap::new(),
            journal,
        }
    }
}

pub(super) fn transfer_file_request(
    transfer_id: &[u8; 16],
    index: u32,
    basis: i32,
    resume_from: u64,
    signature_blocks: u32,
    block_size: u32,
) -> v1::Frame {
    v1::Frame {
        payload: Some(v1::frame::Payload::TransferFileRequest(Box::new(
            v1::TransferFileRequest {
                transfer_id: transfer_id.to_vec(),
                index,
                basis,
                resume_from,
                signature_blocks,
                block_size,
            },
        ))),
    }
}

pub(super) fn transfer_file_result(
    transfer_id: &[u8; 16],
    index: u32,
    state: i32,
    error_code: &str,
) -> v1::Frame {
    v1::Frame {
        payload: Some(v1::frame::Payload::TransferFileResult(Box::new(
            v1::TransferFileResult {
                transfer_id: transfer_id.to_vec(),
                index,
                state,
                error_code: error_code.to_owned(),
                ..Default::default()
            },
        ))),
    }
}

pub(super) fn journal_entry_mut(
    journal_entries: &mut [JournalEntry],
    index: u32,
) -> Option<&mut JournalEntry> {
    journal_entries
        .iter_mut()
        .find(|entry| entry.index == index)
}

fn fail_file(
    transfer_id: [u8; 16],
    index: u32,
    error: &str,
    stage: &crate::transfer::TransferStage,
    receiver: &mut TransferReceiver,
) -> Result<Vec<v1::Frame>, SessionError> {
    receiver.requested_resume_from.remove(&index);
    if receiver.active_files.remove(&index).is_some() {
        stage
            .remove_part(index)
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
    }
    receiver.bases.remove(&index);
    receiver.signatures.remove(&index);
    mark_file_state(receiver, index, bigbud_transfer::JournalState::Failed, 0)?;
    JournalStore::for_stage(stage)
        .write(
            receiver
                .journal
                .as_ref()
                .ok_or(SessionError::UnexpectedMessage)?,
        )
        .map_err(|error| SessionError::Transfer(error.to_string()))?;
    let mut responses = vec![transfer_file_result(&transfer_id, index, 3, error)];
    responses.extend(next_request(receiver, stage, &transfer_id)?);
    Ok(responses)
}

fn mark_file_state(
    receiver: &mut TransferReceiver,
    index: u32,
    state: bigbud_transfer::JournalState,
    verified_bytes: u64,
) -> Result<(), SessionError> {
    let journal = receiver
        .journal
        .as_mut()
        .ok_or(SessionError::UnexpectedMessage)?;
    let entry =
        journal_entry_mut(&mut journal.entries, index).ok_or(SessionError::UnexpectedMessage)?;
    entry.state = state;
    entry.verified_bytes = verified_bytes;
    Ok(())
}

fn next_request(
    receiver: &mut TransferReceiver,
    stage: &crate::transfer::TransferStage,
    transfer_id: &[u8; 16],
) -> Result<Vec<v1::Frame>, SessionError> {
    Ok(next_file_request(receiver, stage, transfer_id)?.unwrap_or_default())
}

fn credit_frame(transfer_id: &[u8; 16], bytes: u64) -> v1::Frame {
    v1::Frame {
        payload: Some(v1::frame::Payload::TransferCredit(Box::new(
            v1::TransferCredit {
                transfer_id: transfer_id.to_vec(),
                bytes,
            },
        ))),
    }
}

fn apply_metadata(file: &File, mode: u32, mtime_ns: i64) -> Result<(), SessionError> {
    file.set_permissions(std::fs::Permissions::from_mode(
        effective_receiver_file_mode(mode),
    ))
    .map_err(|error| SessionError::Transfer(error.to_string()))?;
    let modified = system_time_from_unix_nanos(mtime_ns)
        .ok_or_else(|| SessionError::Transfer("invalid file timestamp".to_owned()))?;
    file.set_times(std::fs::FileTimes::new().set_modified(modified))
        .map_err(|error| SessionError::Transfer(error.to_string()))
}

fn transfer_id(bytes: &[u8]) -> Result<[u8; 16], SessionError> {
    <[u8; 16]>::try_from(bytes)
        .map_err(|_| SessionError::Transfer("transfer id must be 16 bytes".to_owned()))
}

fn skip_error_code(skip: bigbud_transfer::EntrySkip) -> &'static str {
    match skip {
        bigbud_transfer::EntrySkip::None => "",
        bigbud_transfer::EntrySkip::SpecialFile => "SPECIAL_FILE",
        bigbud_transfer::EntrySkip::UnsafeSymlink => "UNSAFE_SYMLINK",
        bigbud_transfer::EntrySkip::Unreadable => "UNREADABLE",
    }
}
