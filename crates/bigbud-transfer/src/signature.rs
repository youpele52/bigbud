use std::io::{self, Read};

use sha2::{Digest, Sha256};

use crate::{TransferError, block::validate_block_size, block_size, rolling::weak_checksum};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignatureBlock {
    pub weak: u32,
    pub strong: [u8; 16],
    pub len: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signature {
    pub block_size: usize,
    pub file_len: u64,
    pub blocks: Vec<SignatureBlock>,
}

pub struct SignatureWriter;

impl SignatureWriter {
    /// Streams block signatures for exactly `file_len` bytes and rejects growth or truncation.
    pub fn write<R: Read>(reader: &mut R, file_len: u64) -> Result<Signature, TransferError> {
        let block_size = block_size(file_len);
        if file_len != 0 {
            validate_block_size(block_size)?;
        }
        let mut blocks = Vec::new();
        let mut offset = 0u64;
        while offset < file_len {
            let len = usize::try_from((file_len - offset).min(block_size as u64))
                .map_err(|_| TransferError::InvalidSignature)?;
            let mut bytes = vec![0; len];
            read_exact_or_changed(reader, &mut bytes)?;
            blocks.push(SignatureBlock {
                weak: weak_checksum(&bytes),
                strong: strong_hash(&bytes),
                len,
            });
            offset += len as u64;
        }
        let mut trailing = [0u8; 1];
        if read_retry(reader, &mut trailing)? != 0 {
            return Err(TransferError::SourceChanged);
        }
        Ok(Signature {
            block_size,
            file_len,
            blocks,
        })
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
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(TransferError::Io(error)),
        }
    }
    Ok(())
}

fn read_retry<R: Read>(reader: &mut R, bytes: &mut [u8]) -> Result<usize, TransferError> {
    loop {
        match reader.read(bytes) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => return result.map_err(TransferError::Io),
        }
    }
}

pub fn strong_hash(bytes: &[u8]) -> [u8; 16] {
    strong_hash_parts(bytes, &[])
}

pub(crate) fn strong_hash_parts(first: &[u8], second: &[u8]) -> [u8; 16] {
    let mut hasher = Sha256::new();
    hasher.update(first);
    hasher.update(second);
    let digest = hasher.finalize();
    let mut truncated = [0u8; 16];
    for (destination, source) in truncated.iter_mut().zip(digest.iter()).take(16) {
        *destination = *source;
    }
    truncated
}
