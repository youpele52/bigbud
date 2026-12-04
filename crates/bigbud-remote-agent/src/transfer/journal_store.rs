use std::ffi::CString;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_transfer::{MAX_JOURNAL_BYTES, TransferJournal};

use crate::workspace::{WorkspaceError, WorkspaceRoot};

use super::TransferStage;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub struct JournalStore {
    workspace: WorkspaceRoot,
    stage_root: Vec<u8>,
}

impl JournalStore {
    pub fn for_stage(stage: &TransferStage) -> Self {
        Self {
            workspace: stage.workspace().clone(),
            stage_root: stage.relative_root().to_vec(),
        }
    }

    pub fn read(&self) -> Result<Option<TransferJournal>, WorkspaceError> {
        let path = join_path(&self.stage_root, b"journal");
        let file = match self.workspace.open_file_bytes(&path) {
            Ok(file) => file,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        Self::decode_file(file).map(Some)
    }

    pub(super) fn decode_file(file: File) -> Result<TransferJournal, WorkspaceError> {
        let metadata = file.metadata().map_err(WorkspaceError::Io)?;
        if !metadata.is_file()
            || metadata.uid() != effective_uid()
            || metadata.mode() & 0o777 != 0o600
            || metadata.len() > MAX_JOURNAL_BYTES as u64
        {
            return Err(WorkspaceError::InvalidPath(
                "invalid transfer journal".to_owned(),
            ));
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(MAX_JOURNAL_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(WorkspaceError::Io)?;
        if bytes.len() > MAX_JOURNAL_BYTES {
            return Err(WorkspaceError::InvalidPath(
                "transfer journal exceeds limit".to_owned(),
            ));
        }
        TransferJournal::decode(&bytes)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))
    }

    /// Replaces the receiver journal only after the serialized bytes are durable.
    pub fn write(&self, journal: &TransferJournal) -> Result<(), WorkspaceError> {
        let bytes = journal
            .encode()
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        if bytes.len() > MAX_JOURNAL_BYTES {
            return Err(WorkspaceError::InvalidPath(
                "transfer journal exceeds limit".to_owned(),
            ));
        }
        let directory = self.workspace.open_directory_bytes(&self.stage_root)?;
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let temporary = format!("journal.tmp-{}-{sequence}", std::process::id());
        let temporary = CString::new(temporary)
            .map_err(|_| WorkspaceError::InvalidPath("invalid journal temp name".to_owned()))?;
        let journal_name = CString::new("journal")
            .map_err(|_| WorkspaceError::InvalidPath("invalid journal name".to_owned()))?;
        // SAFETY: `directory` is the verified private stage directory and the name is NUL terminated.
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
        // SAFETY: openat returned a new descriptor, transferred to this File exactly once.
        let mut file = unsafe { File::from_raw_fd(descriptor) };
        let write_result = file.write_all(&bytes).and_then(|()| file.sync_all());
        if let Err(error) = write_result {
            let _removed = unlink_at(&directory, &temporary);
            return Err(WorkspaceError::Io(error));
        }
        // SAFETY: Both names are NUL terminated and relative to the same live directory fd.
        if unsafe {
            libc::renameat(
                directory.as_raw_fd(),
                temporary.as_ptr(),
                directory.as_raw_fd(),
                journal_name.as_ptr(),
            )
        } < 0
        {
            let error = std::io::Error::last_os_error();
            let _removed = unlink_at(&directory, &temporary);
            return Err(WorkspaceError::Io(error));
        }
        directory.sync_all().map_err(WorkspaceError::Io)
    }
}

fn effective_uid() -> u32 {
    // SAFETY: geteuid takes no arguments and has no memory-safety preconditions.
    unsafe { libc::geteuid() }
}

fn unlink_at(directory: &File, name: &CString) -> bool {
    // SAFETY: `directory` is an open directory and `name` is NUL terminated.
    unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) == 0 }
}

fn join_path(parent: &[u8], name: &[u8]) -> Vec<u8> {
    let separator = if parent.is_empty() { 0 } else { 1 };
    let mut path = Vec::with_capacity(parent.len() + name.len() + separator);
    path.extend_from_slice(parent);
    if !parent.is_empty() {
        path.push(b'/');
    }
    path.extend_from_slice(name);
    path
}
