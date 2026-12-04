use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use bigbud_protocol::v1::{self, frame::Payload};
use bigbud_transfer::TransferError;
use sha2::{Digest, Sha256};

pub(super) fn emit_source_changed(
    transfer_id: [u8; 16],
    index: u32,
    sequence: u32,
    emit: &mut impl FnMut(v1::Frame) -> bool,
) -> Result<(), TransferError> {
    let frame = v1::Frame {
        payload: Some(Payload::TransferDelta(Box::new(v1::TransferDelta {
            transfer_id: transfer_id.to_vec(),
            index,
            seq: sequence,
            last: true,
            source_changed: true,
            ..Default::default()
        }))),
    };
    if emit(frame) {
        Ok(())
    } else {
        Err(TransferError::Io(std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "transfer delta consumer closed",
        )))
    }
}

pub(super) fn hash_source_suffix(
    file: &mut File,
    file_len: u64,
    suffix_offset: u64,
) -> Result<([u8; 32], [u8; 32]), TransferError> {
    if suffix_offset > file_len {
        return Err(TransferError::InvalidOperation);
    }
    file.seek(SeekFrom::Start(0))?;
    let mut whole = Sha256::new();
    let mut suffix = Sha256::new();
    let mut offset = 0u64;
    let mut buffer = vec![0u8; 64 * 1024];
    while offset < file_len {
        let chunk_len = usize::try_from((file_len - offset).min(buffer.len() as u64))
            .map_err(|_| TransferError::InvalidOperation)?;
        let chunk = buffer
            .get_mut(..chunk_len)
            .ok_or(TransferError::InvalidOperation)?;
        if let Err(error) = file.read_exact(chunk) {
            return if error.kind() == std::io::ErrorKind::UnexpectedEof {
                Err(TransferError::SourceChanged)
            } else {
                Err(TransferError::Io(error))
            };
        }
        whole.update(&*chunk);
        let chunk_end = offset
            .checked_add(chunk_len as u64)
            .ok_or(TransferError::InvalidOperation)?;
        if chunk_end > suffix_offset {
            let skip = usize::try_from(suffix_offset.saturating_sub(offset))
                .map_err(|_| TransferError::InvalidOperation)?;
            suffix.update(chunk.get(skip..).ok_or(TransferError::InvalidOperation)?);
        }
        offset = chunk_end;
    }
    Ok((whole.finalize().into(), suffix.finalize().into()))
}
