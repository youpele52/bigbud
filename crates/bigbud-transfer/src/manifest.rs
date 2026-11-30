use sha2::{Digest, Sha256};

use crate::TransferError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum EntryKind {
    File = 1,
    Directory = 2,
    Symlink = 3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum EntrySkip {
    #[default]
    None = 0,
    SpecialFile = 1,
    UnsafeSymlink = 2,
    Unreadable = 3,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub relative_path: Vec<u8>,
    pub kind: EntryKind,
    pub skip: EntrySkip,
    pub size: u64,
    pub mode: u32,
    pub mtime_ns: i64,
    pub link_target: Option<Vec<u8>>,
}

pub fn validate_relative(path: &[u8]) -> Result<(), TransferError> {
    if path.is_empty() || path.first() == Some(&b'/') || path.contains(&0) {
        return Err(TransferError::InvalidPath);
    }
    for component in path.split(|byte| *byte == b'/') {
        if component.is_empty() || component == b".." || component == b"." {
            return Err(TransferError::InvalidPath);
        }
    }
    Ok(())
}

/// Hashes a versioned, unambiguous big-endian encoding of every manifest field.
pub fn manifest_digest(entries: &[Entry]) -> Result<[u8; 32], TransferError> {
    if entries.len() > 100_000 {
        return Err(TransferError::ManifestTooLarge);
    }
    let mut hasher = Sha256::new();
    hasher.update(b"bigbud-transfer-manifest-v1\0");
    hasher.update((entries.len() as u64).to_be_bytes());
    for entry in entries {
        validate_relative(&entry.relative_path)?;
        hasher.update((entry.relative_path.len() as u64).to_be_bytes());
        hasher.update(&entry.relative_path);
        hasher.update([entry.kind as u8]);
        hasher.update([entry.skip as u8]);
        hasher.update(entry.size.to_be_bytes());
        hasher.update(entry.mode.to_be_bytes());
        hasher.update(entry.mtime_ns.to_be_bytes());
        match &entry.link_target {
            Some(target) => {
                hasher.update([1]);
                hasher.update((target.len() as u64).to_be_bytes());
                hasher.update(target);
            }
            None => hasher.update([0]),
        }
    }
    let digest = hasher.finalize();
    let mut output = [0u8; 32];
    for (destination, source) in output.iter_mut().zip(digest.iter()) {
        *destination = *source;
    }
    Ok(output)
}
