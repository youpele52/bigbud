//! Bounded reads and digests that installation proofs are built from.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Component, Path};

pub(crate) const MAX_RECORD_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// Digest over a JSON encoding, so neighbouring fields can never run into each other.
pub(crate) fn digest_of<T: Serialize>(value: &T) -> Result<String, &'static str> {
    serde_json::to_vec(value)
        .map(|bytes| digest(&bytes))
        .map_err(|_| "evidence_unreadable")
}

pub(crate) fn digest_file(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut chunk = vec![0_u8; 256 * 1024];
    loop {
        let count = file.read(&mut chunk)?;
        if count == 0 {
            return Ok(hex(&hasher.finalize()));
        }
        hasher.update(
            chunk
                .get(..count)
                .ok_or_else(|| std::io::Error::other("read past the buffer"))?,
        );
    }
}

/// Reads a record that must itself be a regular file, never a link to somewhere else.
pub(crate) fn read_record(path: &Path) -> Option<Vec<u8>> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() || metadata.len() > MAX_RECORD_BYTES {
        return None;
    }
    fs::read(path).ok()
}

pub(crate) fn read_text(path: &Path) -> Option<String> {
    String::from_utf8(read_record(path)?).ok()
}

pub(crate) fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&read_record(path)?).ok()
}

/// Changes whenever the file is replaced or rewritten, without hashing hundreds of megabytes.
pub(crate) fn file_identity(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    #[cfg(unix)]
    let node = {
        use std::os::unix::fs::MetadataExt;
        (metadata.dev(), metadata.ino())
    };
    #[cfg(not(unix))]
    let node = (0_u64, 0_u64);
    Some(format!(
        "{}:{}:{}:{modified}",
        node.0,
        node.1,
        metadata.len()
    ))
}

/// A single folder or file name, safe to join to a trusted folder.
pub(crate) fn is_component(value: &str) -> bool {
    let path = Path::new(value);
    let mut parts = path.components();
    matches!(parts.next(), Some(Component::Normal(_)))
        && parts.next().is_none()
        && !value.contains(['\\', '\0'])
        && !value.trim().is_empty()
}

/// Whether the current user can replace entries here without another account's rights.
pub(crate) fn writable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: `path` is a valid NUL-terminated string that outlives this call.
        unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
    }
    #[cfg(not(unix))]
    {
        fs::metadata(path).is_ok_and(|metadata| !metadata.permissions().readonly())
    }
}
