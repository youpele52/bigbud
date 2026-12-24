use crate::artifacts::ARTIFACTS;
use crate::catalog::{Artifact, VerificationError, identify};
use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Bounds retained state; the cache is cleared rather than grown past this.
const MAX_ENTRIES: usize = 1024;

/// What must stay identical for a previous verification to be reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FileIdentity {
    device: u64,
    inode: u64,
    bytes: u64,
    modified: SystemTime,
}

impl FileIdentity {
    /// `None` when the platform cannot report a modification time, so the
    /// file is always hashed.
    fn of(metadata: &Metadata) -> Option<Self> {
        let (device, inode) = platform_identity(metadata);
        Some(Self {
            device,
            inode,
            bytes: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }
}

#[cfg(unix)]
fn platform_identity(metadata: &Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (metadata.dev(), metadata.ino())
}

// Stable Rust exposes no file index on Windows; the creation time stands in
// for it so a replaced file with the same size and mtime still re-hashes.
#[cfg(windows)]
fn platform_identity(metadata: &Metadata) -> (u64, u64) {
    use std::os::windows::fs::MetadataExt;
    (0, metadata.creation_time())
}

#[cfg(not(any(unix, windows)))]
fn platform_identity(_metadata: &Metadata) -> (u64, u64) {
    (0, 0)
}

/// Remembers checksum results for the worker's lifetime so repeated scans do
/// not re-hash multi-gigabyte models. A hit requires the canonical path and
/// every identity field to match; only content-determined outcomes (a catalog
/// match or an integrity mismatch) are kept, never read errors.
#[derive(Default)]
pub struct VerificationCache {
    entries: HashMap<PathBuf, (FileIdentity, Option<&'static Artifact>)>,
}

impl VerificationCache {
    pub(crate) fn verify(&mut self, path: &Path) -> Result<&'static Artifact, VerificationError> {
        self.verify_with(path, |file, bytes| identify(file, bytes, ARTIFACTS))
    }

    fn verify_with(
        &mut self,
        path: &Path,
        hash: impl FnOnce(&File, u64) -> Result<&'static Artifact, VerificationError>,
    ) -> Result<&'static Artifact, VerificationError> {
        let file = File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(VerificationError::Unsupported);
        }
        let key = fs::canonicalize(path).ok();
        let identity = FileIdentity::of(&metadata);
        if let (Some(key), Some(identity)) = (&key, identity)
            && let Some((cached, result)) = self.entries.get(key)
            && *cached == identity
        {
            return result.ok_or(VerificationError::Integrity);
        }
        let result = hash(&file, metadata.len());
        let Some(key) = key else {
            return result;
        };
        // A file that changed while it was hashed is not remembered.
        let unchanged = identity.is_some()
            && file
                .metadata()
                .ok()
                .and_then(|after| FileIdentity::of(&after))
                == identity;
        let outcome = match &result {
            Ok(artifact) => Some(Some(*artifact)),
            Err(VerificationError::Integrity) => Some(None),
            Err(VerificationError::Unsupported | VerificationError::Read(_)) => None,
        };
        match (identity, outcome) {
            (Some(identity), Some(outcome)) if unchanged => {
                if self.entries.len() >= MAX_ENTRIES && !self.entries.contains_key(&key) {
                    self.entries.clear();
                }
                self.entries.insert(key, (identity, outcome));
            }
            _ => {
                self.entries.remove(&key);
            }
        }
        result
    }
}

#[cfg(test)]
#[path = "catalog.discovery.cache.test.rs"]
mod tests;
