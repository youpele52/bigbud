use std::io::{Read, Seek, SeekFrom, Write};

use sha2::{Digest, Sha256};

use crate::{DeltaOp, TransferError, block::validate_block_size, delta::MAX_LITERAL_BYTES};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApplyResult {
    pub bytes_written: u64,
    pub sha256: [u8; 32],
}

/// Applies bounded operations into a caller-owned stage without modifying the basis.
pub struct DeltaApplier<'a, R, W> {
    basis: &'a mut R,
    stage: &'a mut W,
    basis_len: u64,
    block_size: usize,
    expected_size: u64,
    written: u64,
    hasher: Sha256,
}

impl<'a, R, W> DeltaApplier<'a, R, W>
where
    R: Read + Seek,
    W: Write,
{
    pub fn new(
        basis: &'a mut R,
        stage: &'a mut W,
        basis_len: u64,
        block_size: usize,
        expected_size: u64,
    ) -> Result<Self, TransferError> {
        if basis_len > 0 || block_size != 0 {
            validate_block_size(block_size)?;
        }
        Ok(Self {
            basis,
            stage,
            basis_len,
            block_size,
            expected_size,
            written: 0,
            hasher: Sha256::new(),
        })
    }

    pub fn apply_batch(&mut self, ops: &[DeltaOp]) -> Result<(), TransferError> {
        for op in ops {
            match op {
                DeltaOp::Literal(bytes) => self.write_literal(bytes)?,
                DeltaOp::Copy { block, count } => self.copy_blocks(*block, *count)?,
            }
        }
        Ok(())
    }

    pub fn finish(self) -> Result<ApplyResult, TransferError> {
        if self.written != self.expected_size {
            return Err(TransferError::SizeMismatch);
        }
        let digest = self.hasher.finalize();
        let mut sha256 = [0u8; 32];
        for (destination, source) in sha256.iter_mut().zip(digest.iter()) {
            *destination = *source;
        }
        Ok(ApplyResult {
            bytes_written: self.written,
            sha256,
        })
    }

    fn write_literal(&mut self, bytes: &[u8]) -> Result<(), TransferError> {
        if bytes.len() > MAX_LITERAL_BYTES {
            return Err(TransferError::InvalidOperation);
        }
        self.account(bytes.len())?;
        self.stage.write_all(bytes)?;
        self.hasher.update(bytes);
        Ok(())
    }

    fn copy_blocks(&mut self, first_block: u32, count: u32) -> Result<(), TransferError> {
        if count == 0 || self.block_size == 0 {
            return Err(TransferError::InvalidOperation);
        }
        let end = u64::from(first_block)
            .checked_add(u64::from(count))
            .ok_or(TransferError::InvalidOperation)?;
        let block_count = self.basis_len.div_ceil(self.block_size as u64);
        if end > block_count {
            return Err(TransferError::InvalidOperation);
        }
        let mut buffer = vec![0u8; self.block_size];
        for block in u64::from(first_block)..end {
            let offset = block
                .checked_mul(self.block_size as u64)
                .ok_or(TransferError::InvalidOperation)?;
            let len = usize::try_from((self.basis_len - offset).min(self.block_size as u64))
                .map_err(|_| TransferError::InvalidOperation)?;
            let (chunk, _) = buffer.split_at_mut(len);
            self.basis.seek(SeekFrom::Start(offset))?;
            read_exact_or_changed(self.basis, chunk)?;
            self.account(len)?;
            self.stage.write_all(chunk)?;
            self.hasher.update(chunk);
        }
        Ok(())
    }

    fn account(&mut self, bytes: usize) -> Result<(), TransferError> {
        let next = self
            .written
            .checked_add(bytes as u64)
            .ok_or(TransferError::InvalidOperation)?;
        if next > self.expected_size {
            return Err(TransferError::InvalidOperation);
        }
        self.written = next;
        Ok(())
    }
}

fn read_exact_or_changed<R: Read>(
    reader: &mut R,
    mut bytes: &mut [u8],
) -> Result<(), TransferError> {
    while !bytes.is_empty() {
        match reader.read(bytes) {
            Ok(0) => return Err(TransferError::SourceChanged),
            Ok(read) => {
                let (_, remaining) = bytes.split_at_mut(read);
                bytes = remaining;
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(TransferError::Io(error)),
        }
    }
    Ok(())
}
