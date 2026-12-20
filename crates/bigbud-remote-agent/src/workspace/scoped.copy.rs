//! Anonymous sequential copy. Bytes never become visible before exclusive publication.
//! No named staging authority: after process loss a coordinator must re-open the
//! expected source and rebuild and verify the journalled prefix, not append by path.
use super::super::files_full_read_version::{descriptor_sha256, read_at_full};
use super::*;
use sha2::{Digest, Sha256};
use std::os::unix::fs::FileExt;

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

fn version(file: &File, size: u64) -> Result<String, WorkspaceError> {
    let digest = descriptor_sha256(file, size)?;
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

impl CopyStream {
    pub(crate) fn reader(source: ExactRead, revision: u64) -> Result<Self, WorkspaceError> {
        let size = source.version.size;
        if size > MAX_SIZE {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        source.checked_file(revision)?;
        let version = version(&source.pinned, size)?;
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
        source.checked_file(revision)?;
        let mut bytes = vec![0; limit.min((self.size - self.offset) as usize)];
        if read_at_full(&source.pinned, &mut bytes, self.offset)? != bytes.len() {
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
        stage.1.write_all_at(bytes, self.offset).map_err(map_io)?;
        stage.1.sync_data().map_err(map_io)?;
        let mut observed = vec![0; bytes.len()];
        stage
            .1
            .read_exact_at(&mut observed, self.offset)
            .map_err(map_io)?;
        if bytes != observed {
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

    fn check_stage(&self, stage: &StagedCreate, revision: u64) -> Result<(), WorkspaceError> {
        stage.0.check(revision)?;
        let meta = stage.1.metadata().map_err(map_io)?;
        if meta.nlink() != 0 || meta.len() != self.offset {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(())
    }

    pub(crate) fn attest(&self, revision: u64) -> Result<(), WorkspaceError> {
        match &self.endpoint {
            Endpoint::Reader(source) => {
                source.checked_file(revision)?;
                if self.offset == self.size {
                    if version(&source.pinned, self.size)? != self.version {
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
        stage.1.sync_all().map_err(map_io)?;
        if version(&stage.1, self.size)? != self.version {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        Ok(stage)
    }
}
