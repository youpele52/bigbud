//! The saved host: one owner-only file in the state folder, framed with its length and SHA-256.
//! It holds terminal contents, so it is deleted as soon as it was read or is no longer needed.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use bigbud_protocol::handoff::{HostHandoff, decode_message, encode_message};
use sha2::{Digest, Sha256};

const NAME: &str = "upgrade.handoff";
const MAGIC: &[u8; 8] = b"BBHOFF1\n";
const DIGEST_BYTES: usize = 32;
const HEADER_BYTES: usize = MAGIC.len() + DIGEST_BYTES;
/// Far above a full host: 64 terminals with full output, screens and histories.
const MAX_BYTES: u64 = 512 * 1024 * 1024;

pub(super) fn path(root: &Path) -> PathBuf {
    root.join(NAME)
}

fn invalid(what: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

/// Removes a file an interrupted upgrade left behind. Its content is of no use to anyone else.
pub(super) fn discard(root: &Path) -> io::Result<()> {
    match std::fs::remove_file(path(root)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// The written file; dropping it deletes the file.
pub(super) struct Saved {
    path: PathBuf,
}

impl Saved {
    pub(super) fn write(root: &Path, handoff: &HostHandoff) -> io::Result<Self> {
        discard(root)?;
        let body = encode_message(handoff);
        if body.len() as u64 + HEADER_BYTES as u64 > MAX_BYTES {
            return Err(invalid("the saved host is too large"));
        }
        let path = path(root);
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)?;
        let saved = Self { path };
        file.write_all(MAGIC)?;
        file.write_all(&Sha256::digest(&body))?;
        file.write_all(&body)?;
        Ok(saved)
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Saved {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_file(&self.path) {
            eprintln!("saved terminal host not deleted: {error}");
        }
    }
}

pub(super) fn read(path: &Path) -> io::Result<HostHandoff> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    // SAFETY: geteuid has no preconditions.
    let user = unsafe { libc::geteuid() };
    if !metadata.is_file() || metadata.uid() != user || metadata.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if metadata.len() > MAX_BYTES {
        return Err(invalid("the saved host is too large"));
    }
    parse(file)
}

fn parse(mut file: File) -> io::Result<HostHandoff> {
    let mut magic = [0; MAGIC.len()];
    let mut digest = [0; DIGEST_BYTES];
    file.read_exact(&mut magic)?;
    file.read_exact(&mut digest)?;
    let mut body = Vec::new();
    file.take(MAX_BYTES).read_to_end(&mut body)?;
    if &magic != MAGIC || Sha256::digest(&body).as_slice() != digest {
        return Err(invalid("the saved host is damaged"));
    }
    decode_message(&body).ok_or_else(|| invalid("the saved host is not readable"))
}

#[cfg(test)]
#[path = "upgrade.file.tests.rs"]
mod tests;
