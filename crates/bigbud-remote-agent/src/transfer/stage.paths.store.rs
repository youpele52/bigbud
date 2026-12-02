use std::ffi::CString;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_transfer::Entry;
use sha2::{Digest, Sha256};

use crate::workspace::WorkspaceError;

#[path = "stage.paths.manifest.rs"]
mod manifest;

use super::super::publish::rename_without_replace;
use super::TransferStage;

const MAP_NAME: &[u8] = b"path-map";
const LEGACY_MAP_MAGIC: &[u8; 8] = b"BBXPATH1";
const MAP_MAGIC: &[u8; 8] = b"BBXPATH2";
struct StoredMap {
    attempts: Vec<u8>,
    manifest: Option<BufReader<File>>,
}
const HEADER_LEN: usize = 60;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

impl TransferStage {
    pub(super) fn read_path_attempts(
        &self,
        digest: &[u8; 32],
        entry_count: usize,
    ) -> Result<Option<Vec<u8>>, WorkspaceError> {
        Ok(self.open_map(digest, entry_count)?.map(|map| map.attempts))
    }

    pub(super) fn read_commit_entries(
        &self,
        digest: &[u8; 32],
        count: usize,
    ) -> Result<(Vec<Entry>, Vec<u8>), WorkspaceError> {
        let map = self.open_map(digest, count)?.ok_or_else(invalid_map)?;
        let source = map.manifest.ok_or_else(invalid_map)?;
        let entries = manifest::read_entries(source.take(manifest::MAX_BYTES + 1), count)
            .map_err(WorkspaceError::Io)?;
        Ok((entries, map.attempts))
    }

    fn open_map(
        &self,
        digest: &[u8; 32],
        entry_count: usize,
    ) -> Result<Option<StoredMap>, WorkspaceError> {
        let name = c_name(MAP_NAME)?;
        let directory = self.workspace.open_directory_bytes(&self.relative_root)?;
        super::verify_private_directory(&directory)?;
        super::read_marker(self.workspace(), self.relative_root(), self.transfer_id())?;
        let file = match open_readonly(&directory, &name) {
            Ok(file) => file,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        let metadata = file.metadata().map_err(WorkspaceError::Io)?;
        let expected_len = HEADER_LEN
            .checked_add(entry_count)
            .ok_or(WorkspaceError::TransferLimitExceeded)?;
        if !metadata.is_file()
            || metadata.uid() != effective_uid()
            || metadata.mode() & 0o777 != 0o600
            || metadata.nlink() != 1
            || metadata.len() < expected_len as u64
            || metadata.len() > expected_len as u64 + 32 + manifest::MAX_BYTES
        {
            return Err(invalid_map());
        }
        let mut reader = BufReader::new(file);
        let mut bytes = vec![0; expected_len];
        reader.read_exact(&mut bytes).map_err(WorkspaceError::Io)?;
        let legacy = bytes.get(..8) == Some(LEGACY_MAP_MAGIC.as_slice());
        let transfer_id = self.transfer_id();
        if (legacy && metadata.len() != expected_len as u64)
            || (!legacy && bytes.get(..8) != Some(MAP_MAGIC.as_slice()))
            || bytes.get(8..24) != Some(transfer_id.as_slice())
            || bytes.get(24..56) != Some(digest.as_slice())
        {
            return Err(invalid_map());
        }
        let count = read_u32(&bytes, 56)?;
        if count as usize != entry_count {
            return Err(invalid_map());
        }
        let attempts = bytes.get(HEADER_LEN..).ok_or_else(invalid_map)?.to_vec();
        if attempts.iter().any(|attempt| *attempt > 99) {
            return Err(invalid_map());
        }
        if !legacy {
            let mut checksum = [0; 32];
            reader
                .read_exact(&mut checksum)
                .map_err(WorkspaceError::Io)?;
            if Sha256::digest(&bytes)[..] != checksum {
                return Err(invalid_map());
            }
        }
        Ok(Some(StoredMap {
            attempts,
            manifest: (!legacy).then_some(reader),
        }))
    }

    pub(super) fn write_path_attempts(
        &self,
        digest: &[u8; 32],
        attempts: &[u8],
        entries: &[Entry],
    ) -> Result<(), WorkspaceError> {
        let directory = self.workspace.open_directory_bytes(&self.relative_root)?;
        let destination = c_name(MAP_NAME)?;
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let temporary =
            c_name(format!("path-map.tmp-{}-{sequence}", std::process::id()).as_bytes())?;
        let mut bytes = Vec::with_capacity(HEADER_LEN + attempts.len());
        bytes.extend_from_slice(MAP_MAGIC);
        bytes.extend_from_slice(self.transfer_id());
        bytes.extend_from_slice(digest);
        let count =
            u32::try_from(attempts.len()).map_err(|_| WorkspaceError::TransferLimitExceeded)?;
        bytes.extend_from_slice(&count.to_be_bytes());
        bytes.extend_from_slice(attempts);
        // SAFETY: directory is a verified stage directory and temporary is a NUL-terminated leaf.
        let descriptor = unsafe {
            libc::openat(
                directory.as_raw_fd(),
                temporary.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if descriptor < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: openat returned an owned descriptor.
        let mut file = unsafe { File::from_raw_fd(descriptor) };
        let checksum = Sha256::digest(&bytes);
        let write = file
            .write_all(&bytes)
            .and_then(|()| file.write_all(&checksum))
            .and_then(|()| manifest::write_entries(BufWriter::new(&file), entries))
            .and_then(|()| file.sync_all());
        if let Err(error) = write {
            let _cleanup = unlink(&directory, &temporary);
            return Err(WorkspaceError::Io(error));
        }
        if let Err(error) =
            rename_without_replace(&directory, &temporary, &directory, &destination, false, 0)
        {
            let _cleanup = unlink(&directory, &temporary);
            return Err(WorkspaceError::Io(error));
        }
        directory.sync_all().map_err(WorkspaceError::Io)
    }
}

fn open_readonly(directory: &File, name: &CString) -> Result<File, WorkspaceError> {
    // SAFETY: directory is open and O_NOFOLLOW prevents following the final entry.
    let descriptor = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if descriptor < 0 {
        Err(WorkspaceError::Io(std::io::Error::last_os_error()))
    } else {
        // SAFETY: openat returned an owned descriptor.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

fn unlink(directory: &File, name: &CString) -> Result<(), WorkspaceError> {
    // SAFETY: directory is open and unlinkat removes only this leaf without following it.
    if unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) } < 0 {
        Err(WorkspaceError::Io(std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}

fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, WorkspaceError> {
    let end = offset.checked_add(4).ok_or_else(invalid_map)?;
    let value = bytes.get(offset..end).ok_or_else(invalid_map)?;
    let mut result = 0u32;
    for byte in value {
        result = (result << 8) | u32::from(*byte);
    }
    Ok(result)
}

fn effective_uid() -> u32 {
    // SAFETY: geteuid takes no arguments and has no memory-safety preconditions.
    unsafe { libc::geteuid() }
}

fn c_name(name: &[u8]) -> Result<CString, WorkspaceError> {
    CString::new(name).map_err(|_| WorkspaceError::InvalidPath("invalid path map name".to_owned()))
}

fn invalid_map() -> WorkspaceError {
    WorkspaceError::InvalidPath("invalid transfer path map".to_owned())
}
