//! Sequential copy for the Windows scoped owner, with the Unix stream's contract: bytes reach
//! only the delete-pending stage until exclusive publication, every part is verified, and the
//! whole-file SHA-256 must match the source version before the stage may be sealed.
use std::os::windows::fs::FileExt;

use sha2::{Digest, Sha256};

use super::super::files_full_read_version::{descriptor_sha256, read_at_full};
use super::*;

const MAX_SIZE: u64 = 64 * 1024 * 1024;
const MAX_PART: usize = 256 * 1024;

enum Endpoint {
    Reader(ExactRead),
    Writer(StagedCreate),
}

pub(crate) struct CopyStream {
    endpoint: Endpoint,
    pub size: u64,
    pub version: String,
    pub offset: u64,
    prefix: Sha256,
}

fn digest_of(file: &File, size: u64) -> Result<String, WorkspaceError> {
    let digest = descriptor_sha256(file, size)?;
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn stage_file(stage: &StagedCreate) -> Result<File, WorkspaceError> {
    Ok(File::from(stage.1.try_clone().map_err(map_io)?))
}

impl CopyStream {
    pub(crate) fn reader(source: ExactRead, revision: u64) -> Result<Self, WorkspaceError> {
        let size = u64::try_from(source.version.size).map_err(|_| WorkspaceError::FileChanged)?;
        if size > MAX_SIZE {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let version = digest_of(&source.checked_file(revision)?, size)?;
        source.checked_file(revision)?;
        Ok(Self {
            endpoint: Endpoint::Reader(source),
            size,
            version,
            offset: 0,
            prefix: Sha256::new(),
        })
    }

    pub(crate) fn writer(
        stage: StagedCreate,
        size: u64,
        version: String,
    ) -> Result<Self, WorkspaceError> {
        if size > MAX_SIZE {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        if version.len() != 64 || !version.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(Self {
            endpoint: Endpoint::Writer(stage),
            size,
            version,
            offset: 0,
            prefix: Sha256::new(),
        })
    }

    pub(crate) fn digest(&self) -> String {
        format!("{:x}", self.prefix.clone().finalize())
    }

    pub(crate) fn read(&mut self, revision: u64, limit: usize) -> Result<Vec<u8>, WorkspaceError> {
        let Endpoint::Reader(source) = &self.endpoint else {
            return Err(WorkspaceError::KindMismatch);
        };
        if !(1..=MAX_PART).contains(&limit) || self.offset >= self.size {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let file = source.checked_file(revision)?;
        let remaining = usize::try_from(self.size - self.offset).unwrap_or(usize::MAX);
        let mut bytes = vec![0; limit.min(remaining)];
        if read_at_full(&file, &mut bytes, self.offset)? != bytes.len() {
            return Err(WorkspaceError::FileChanged);
        }
        source.checked_file(revision)?;
        self.advance(&bytes)?;
        Ok(bytes)
    }

    pub(crate) fn write(&mut self, revision: u64, bytes: &[u8]) -> Result<(), WorkspaceError> {
        let Endpoint::Writer(stage) = &self.endpoint else {
            return Err(WorkspaceError::KindMismatch);
        };
        if !(1..=MAX_PART).contains(&bytes.len()) || bytes.len() as u64 > self.size - self.offset {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        self.check_stage(stage, revision)?;
        let file = stage_file(stage)?;
        let mut written = 0;
        while written < bytes.len() {
            let rest = bytes
                .get(written..)
                .ok_or(WorkspaceError::WriteVerificationFailed)?;
            let count = file
                .seek_write(rest, self.offset + written as u64)
                .map_err(map_io)?;
            if count == 0 {
                return Err(WorkspaceError::WriteVerificationFailed);
            }
            written += count;
        }
        file.sync_data().map_err(map_io)?;
        let mut observed = vec![0; bytes.len()];
        if read_at_full(&file, &mut observed, self.offset)? != bytes.len() || bytes != observed {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        self.advance(&observed)
    }

    fn advance(&mut self, bytes: &[u8]) -> Result<(), WorkspaceError> {
        self.prefix.update(bytes);
        self.offset += bytes.len() as u64;
        if self.offset == self.size && self.digest() != self.version {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(())
    }

    /// The stage must still be delete-pending (never published) and exactly as long as the
    /// verified prefix.
    fn check_stage(&self, stage: &StagedCreate, revision: u64) -> Result<(), WorkspaceError> {
        stage.0.check(revision)?;
        let info = handle::standard(&stage.1).map_err(map_io)?;
        if !info.DeletePending || u64::try_from(info.EndOfFile).ok() != Some(self.offset) {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(())
    }

    pub(crate) fn attest(&self, revision: u64) -> Result<(), WorkspaceError> {
        match &self.endpoint {
            Endpoint::Reader(source) => {
                let file = source.checked_file(revision)?;
                if self.offset == self.size {
                    if digest_of(&file, self.size)? != self.version {
                        return Err(WorkspaceError::FileChanged);
                    }
                    source.checked_file(revision)?;
                }
                Ok(())
            }
            Endpoint::Writer(stage) => self.check_stage(stage, revision),
        }
    }

    pub(crate) fn publish(self, revision: u64) -> Result<(), WorkspaceError> {
        self.seal(revision)?.publish(revision)
    }

    pub(crate) fn seal(self, revision: u64) -> Result<StagedCreate, WorkspaceError> {
        if self.offset != self.size || self.digest() != self.version {
            return Err(WorkspaceError::FileChanged);
        }
        self.attest(revision)?;
        let Endpoint::Writer(stage) = self.endpoint else {
            return Err(WorkspaceError::KindMismatch);
        };
        let file = stage_file(&stage)?;
        file.sync_all().map_err(map_io)?;
        if digest_of(&file, self.size)? != self.version {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        Ok(stage)
    }
}
