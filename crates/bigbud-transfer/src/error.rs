use std::io;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum TransferError {
    #[error("transfer I/O failed: {0}")]
    Io(#[from] io::Error),
    #[error("invalid block size {0}")]
    InvalidBlockSize(usize),
    #[error("transfer signature is malformed")]
    InvalidSignature,
    #[error("transfer delta operation is out of bounds")]
    InvalidOperation,
    #[error("transfer source changed while it was being read")]
    SourceChanged,
    #[error("transfer output size does not match the manifest")]
    SizeMismatch,
    #[error("relative path is invalid")]
    InvalidPath,
    #[error("transfer journal is malformed or unsupported")]
    InvalidJournal,
    #[error("transfer journal exceeds the supported size")]
    JournalTooLarge,
    #[error("transfer manifest has too many entries")]
    ManifestTooLarge,
    #[error("transfer was cancelled")]
    Cancelled,
}
