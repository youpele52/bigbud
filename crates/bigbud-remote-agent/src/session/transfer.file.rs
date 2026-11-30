use std::fs::File;
use std::io::{Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::AtomicBool;

use bigbud_protocol::v1::{self, frame::Payload};
use bigbud_transfer::{DeltaBatch, DeltaGenerator, DeltaOp, Signature, TransferError};

#[path = "transfer.file.hash.rs"]
mod hash;
use hash::{emit_source_changed, hash_source_suffix};

use super::signature::{SignatureAccumulator, signature_params};

use crate::transfer::TransferFlow;

use super::super::{AgentSession, SessionError};
use super::TransferRole;

pub enum TransferFilePreparation {
    Respond(Box<v1::Frame>),
    Waiting,
    Stream(PreparedTransferFile),
}

impl TransferFilePreparation {
    fn respond(frame: v1::Frame) -> Self {
        Self::Respond(Box::new(frame))
    }
}

pub struct PreparedTransferFile {
    transfer_id: [u8; 16],
    index: u32,
    file: File,
    length: u64,
    resume_from: u64,
    source_changed: bool,
    flow: TransferFlow,
    basis: Signature,
}

impl PreparedTransferFile {
    pub fn transfer_id(&self) -> [u8; 16] {
        self.transfer_id
    }

    pub fn index(&self) -> u32 {
        self.index
    }

    pub fn flow(&self) -> TransferFlow {
        self.flow.clone()
    }

    pub fn execute(
        self,
        cancelled: &AtomicBool,
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<(), TransferError> {
        let basis = self.basis;
        let mut sequence = 0u32;
        if self.source_changed {
            emit_source_changed(self.transfer_id, self.index, sequence, emit)?;
            return Ok(());
        }
        let mut pending: Option<DeltaBatch> = None;
        let mut emit_pending = |batch: DeltaBatch,
                                last: bool,
                                sha256: &[u8],
                                source_changed: bool|
         -> Result<(), TransferError> {
            let literal_bytes = batch.ops.iter().fold(0u64, |total, op| match op {
                DeltaOp::Literal(bytes) => total.saturating_add(bytes.len() as u64),
                DeltaOp::Copy { .. } => total,
            });
            self.flow.acquire(literal_bytes, cancelled)?;
            let ops = batch
                .ops
                .into_iter()
                .map(|op| match op {
                    DeltaOp::Copy { block, count } => v1::TransferOp {
                        op: Some(v1::transfer_op::Op::Copy(v1::transfer_op::Copy {
                            block,
                            count,
                        })),
                    },
                    DeltaOp::Literal(bytes) => v1::TransferOp {
                        op: Some(v1::transfer_op::Op::Literal(bytes)),
                    },
                })
                .collect();
            let frame = v1::Frame {
                payload: Some(Payload::TransferDelta(Box::new(v1::TransferDelta {
                    transfer_id: self.transfer_id.to_vec(),
                    index: self.index,
                    seq: sequence,
                    ops,
                    last,
                    file_sha256: sha256.to_vec(),
                    source_changed,
                }))),
            };
            if !emit(frame) {
                return Err(TransferError::Io(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "transfer delta consumer closed",
                )));
            }
            sequence = sequence
                .checked_add(1)
                .ok_or(TransferError::InvalidOperation)?;
            Ok(())
        };
        let before = self.file.metadata()?;
        let mut file = self.file;
        let resume_hash = if self.resume_from > 0 {
            match hash_source_suffix(&mut file, self.length, self.resume_from) {
                Ok(hashes) => Some(hashes),
                Err(TransferError::SourceChanged) => {
                    emit_source_changed(self.transfer_id, self.index, sequence, emit)?;
                    return Ok(());
                }
                Err(error) => return Err(error),
            }
        } else {
            None
        };
        file.seek(SeekFrom::Start(self.resume_from))?;
        let delta_length = self
            .length
            .checked_sub(self.resume_from)
            .ok_or(TransferError::InvalidOperation)?;
        let result = DeltaGenerator::generate(&mut file, delta_length, &basis, |batch| {
            if let Some(previous) = pending.take() {
                emit_pending(previous, false, &[], false)?;
            }
            pending = Some(batch);
            Ok(())
        });
        let generation = match result {
            Ok(result) => result,
            Err(TransferError::SourceChanged) => {
                emit_source_changed(self.transfer_id, self.index, sequence, emit)?;
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let after = file.metadata()?;
        let resumed_source_changed = resume_hash
            .as_ref()
            .is_some_and(|(_, suffix_sha256)| suffix_sha256 != &generation.source_sha256);
        let source_changed = self.source_changed
            || generation.source_changed
            || resumed_source_changed
            || before.len() != after.len()
            || before.mtime() != after.mtime()
            || before.mtime_nsec() != after.mtime_nsec();
        let whole_file_sha256 = resume_hash.map_or(generation.source_sha256, |(whole, _)| whole);
        let final_batch = pending.unwrap_or(DeltaBatch {
            ops: Vec::new(),
            encoded_size: 64,
        });
        emit_pending(final_batch, true, &whole_file_sha256, source_changed)?;
        Ok(())
    }
}

impl AgentSession {
    pub fn prepare_transfer_file(
        &mut self,
        request: v1::TransferFileRequest,
    ) -> Result<TransferFilePreparation, SessionError> {
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        if transfer.role != TransferRole::Sender || !matches!(request.basis, 1..=3) {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
            ));
        }
        let Some(manifest) = transfer.manifest.as_ref() else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        let Some(index) = usize::try_from(request.index).ok() else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        let (Some(entry), Some(source_path)) = (
            manifest.entries.get(index),
            manifest.source_paths.get(index),
        ) else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        if entry.kind != bigbud_transfer::EntryKind::File
            || entry.skip != bigbud_transfer::EntrySkip::None
        {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
            ));
        }
        let (basis_len, signature) = match request.basis {
            1 if request.resume_from == 0
                && request.signature_blocks == 0
                && request.block_size == 0 =>
            {
                (0, None)
            }
            2 if request.resume_from > 0 && request.resume_from <= entry.size => {
                (request.resume_from, Some(request.resume_from))
            }
            3 if request.resume_from == 0 && entry.size > 0 => (entry.size, Some(entry.size)),
            _ => {
                return Ok(TransferFilePreparation::respond(
                    transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
                ));
            }
        };
        let accumulator = if let Some(file_len) = signature {
            let Some(params) = signature_params(file_len) else {
                return Ok(TransferFilePreparation::respond(
                    transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
                ));
            };
            if request.signature_blocks as usize != params.blocks
                || request.block_size as usize != params.block_size
            {
                return Ok(TransferFilePreparation::respond(
                    transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
                ));
            }
            Some(
                SignatureAccumulator::new(transfer_id, request.index, basis_len).ok_or_else(
                    || SessionError::Transfer("signature dimensions are unavailable".to_owned()),
                )?,
            )
        } else {
            None
        };
        let Some(workspace) = transfer.workspace.as_ref() else {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "TRANSFER_UNKNOWN"),
            ));
        };
        let file = match workspace.open_file_bytes(source_path) {
            Ok(file) => file,
            Err(_) => {
                return Ok(TransferFilePreparation::respond(
                    transfer_file_result_for_request(&request, "SOURCE_CHANGED"),
                ));
            }
        };
        let metadata = file
            .metadata()
            .map_err(|error| SessionError::Transfer(error.to_string()))?;
        if !metadata.is_file() {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "SOURCE_CHANGED"),
            ));
        }
        let current_mtime = metadata
            .mtime()
            .checked_mul(1_000_000_000)
            .and_then(|value| value.checked_add(metadata.mtime_nsec()));
        let source_changed = metadata.len() != entry.size
            || metadata.mode() & 0o777 != entry.mode
            || current_mtime != Some(entry.mtime_ns);
        if request.basis == 3 && metadata.len() != entry.size {
            return Ok(TransferFilePreparation::respond(
                transfer_file_result_for_request(&request, "INVALID_ARGUMENT"),
            ));
        }
        let prepared = PreparedTransferFile {
            transfer_id,
            index: request.index,
            file,
            length: entry.size,
            resume_from: request.resume_from,
            source_changed,
            flow: transfer.flow.clone(),
            basis: Signature {
                block_size: 0,
                file_len: 0,
                blocks: Vec::new(),
            },
        };
        match accumulator {
            Some(accumulator) => {
                if self.pending_transfer_files.len() >= super::MAX_PENDING_TRANSFER_FILES
                    || self
                        .pending_transfer_files
                        .contains_key(&(transfer_id, request.index))
                {
                    return Ok(TransferFilePreparation::respond(
                        transfer_file_result_for_request(&request, "RESOURCE_LIMIT"),
                    ));
                }
                self.pending_transfer_files
                    .insert((transfer_id, request.index), (prepared, accumulator));
                Ok(TransferFilePreparation::Waiting)
            }
            None => Ok(TransferFilePreparation::Stream(prepared)),
        }
    }

    pub fn handle_transfer_signature(
        &mut self,
        request: v1::TransferSignature,
    ) -> Result<TransferFilePreparation, SessionError> {
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return Err(SessionError::Transfer(
                "invalid signature transfer id".to_owned(),
            ));
        };
        let key = (transfer_id, request.index);
        let Some((_, accumulator)) = self.pending_transfer_files.get_mut(&key) else {
            return Err(SessionError::Transfer(
                "unknown or duplicate transfer signature".to_owned(),
            ));
        };
        let signature = accumulator
            .push(request)
            .map_err(|error| SessionError::Transfer(error.to_owned()))?;
        let Some(signature) = signature else {
            return Ok(TransferFilePreparation::Waiting);
        };
        let (mut prepared, _) = self
            .pending_transfer_files
            .remove(&key)
            .ok_or_else(|| SessionError::Transfer("pending signature disappeared".to_owned()))?;
        prepared.basis = signature;
        Ok(TransferFilePreparation::Stream(prepared))
    }

    pub fn accept_transfer_credit(&self, request: v1::TransferCredit) -> Result<(), SessionError> {
        let Some(transfer_id) = <[u8; 16]>::try_from(request.transfer_id.as_slice()).ok() else {
            return Err(SessionError::Transfer(
                "transfer id must be 16 bytes".to_owned(),
            ));
        };
        let Some(transfer) = self.transfer_sessions.get(&transfer_id) else {
            return Err(SessionError::Transfer(
                "unknown transfer credit id".to_owned(),
            ));
        };
        if transfer.role != TransferRole::Sender {
            return Err(SessionError::Transfer(
                "credit sent to a non-sender role".to_owned(),
            ));
        }
        transfer.flow.grant(request.bytes);
        Ok(())
    }
}

fn transfer_file_result_for_request(
    request: &v1::TransferFileRequest,
    error_code: &str,
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferFileResult(Box::new(
            v1::TransferFileResult {
                transfer_id: request.transfer_id.clone(),
                index: request.index,
                state: 3,
                error_code: error_code.to_owned(),
                ..Default::default()
            },
        ))),
    }
}
