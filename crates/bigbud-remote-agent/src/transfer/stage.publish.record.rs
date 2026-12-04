use std::ffi::CString;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_transfer::validate_relative;

use crate::workspace::{WorkspaceError, WorkspaceRoot};

use super::TransferStage;

const RECORD_VERSION: u8 = 1;
const MAX_RECORD_BYTES: usize = 4096;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PublishRecord {
    pub attempt: u32,
    pub device: u64,
    pub inode: u64,
    pub target: Vec<u8>,
    pub complete: bool,
}

impl TransferStage {
    pub(super) fn read_publish_record(
        &self,
        index: u32,
    ) -> Result<Option<PublishRecord>, WorkspaceError> {
        read_record(&self.workspace, &self.relative_root, index)
    }

    pub(super) fn write_publish_record(
        &self,
        index: u32,
        record: &PublishRecord,
    ) -> Result<(), WorkspaceError> {
        write_record(&self.workspace, &self.relative_root, index, record)
    }
}

fn read_record(
    workspace: &WorkspaceRoot,
    stage_root: &[u8],
    index: u32,
) -> Result<Option<PublishRecord>, WorkspaceError> {
    let path = join_path(stage_root, &record_name(index));
    let mut file = match workspace.open_file_bytes(&path) {
        Ok(file) => file,
        Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    let metadata = file.metadata().map_err(WorkspaceError::Io)?;
    if !metadata.is_file()
        || metadata.uid() != effective_uid()
        || metadata.mode() & 0o777 != 0o600
        || metadata.len() > MAX_RECORD_BYTES as u64
    {
        return Err(invalid_record());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.read_to_end(&mut bytes).map_err(WorkspaceError::Io)?;
    decode_record(&bytes).map(Some)
}

fn write_record(
    workspace: &WorkspaceRoot,
    stage_root: &[u8],
    index: u32,
    record: &PublishRecord,
) -> Result<(), WorkspaceError> {
    let bytes = encode_record(record)?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(invalid_record());
    }
    let directory = workspace.open_directory_bytes(stage_root)?;
    let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let temporary = CString::new(format!("publish.tmp-{}-{sequence}", std::process::id()))
        .map_err(|_| invalid_record())?;
    let target = record_name(index);
    let target = CString::new(target).map_err(|_| invalid_record())?;
    // SAFETY: directory is a live stage descriptor and temporary is a fresh name.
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
    if let Err(error) = file.write_all(&bytes).and_then(|()| file.sync_all()) {
        unlink_at(&directory, &temporary);
        return Err(WorkspaceError::Io(error));
    }
    // SAFETY: renameat atomically replaces this transfer's private record in the stage directory.
    if unsafe {
        libc::renameat(
            directory.as_raw_fd(),
            temporary.as_ptr(),
            directory.as_raw_fd(),
            target.as_ptr(),
        )
    } < 0
    {
        let error = std::io::Error::last_os_error();
        unlink_at(&directory, &temporary);
        return Err(WorkspaceError::Io(error));
    }
    directory.sync_all().map_err(WorkspaceError::Io)
}

fn encode_record(record: &PublishRecord) -> Result<Vec<u8>, WorkspaceError> {
    validate_relative(&record.target).map_err(|_| invalid_record())?;
    if record.target.contains(&b'/') || record.target.len() > MAX_RECORD_BYTES {
        return Err(invalid_record());
    }
    let target_len = u32::try_from(record.target.len()).map_err(|_| invalid_record())?;
    let mut output = Vec::with_capacity(26 + record.target.len());
    output.push(RECORD_VERSION);
    output.push(u8::from(record.complete));
    output.extend_from_slice(&record.attempt.to_be_bytes());
    output.extend_from_slice(&record.device.to_be_bytes());
    output.extend_from_slice(&record.inode.to_be_bytes());
    output.extend_from_slice(&target_len.to_be_bytes());
    output.extend_from_slice(&record.target);
    Ok(output)
}

fn decode_record(bytes: &[u8]) -> Result<PublishRecord, WorkspaceError> {
    if bytes.len() < 26 || bytes.len() > MAX_RECORD_BYTES || bytes.first() != Some(&RECORD_VERSION)
    {
        return Err(invalid_record());
    }
    let complete = match bytes.get(1) {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(invalid_record()),
    };
    let attempt = read_u32(bytes, 2)?;
    let device = read_u64(bytes, 6)?;
    let inode = read_u64(bytes, 14)?;
    let target_len = usize::try_from(read_u32(bytes, 22)?).map_err(|_| invalid_record())?;
    let end = 26usize.checked_add(target_len).ok_or_else(invalid_record)?;
    if end != bytes.len() {
        return Err(invalid_record());
    }
    let target = bytes.get(26..end).ok_or_else(invalid_record)?.to_vec();
    validate_relative(&target).map_err(|_| invalid_record())?;
    if target.contains(&b'/') || attempt == 0 || attempt > 100 {
        return Err(invalid_record());
    }
    Ok(PublishRecord {
        attempt,
        device,
        inode,
        target,
        complete,
    })
}

fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, WorkspaceError> {
    let end = offset.checked_add(4).ok_or_else(invalid_record)?;
    let value = bytes.get(offset..end).ok_or_else(invalid_record)?;
    let mut output = 0u32;
    for byte in value {
        output = (output << 8) | u32::from(*byte);
    }
    Ok(output)
}

fn read_u64(bytes: &[u8], offset: usize) -> Result<u64, WorkspaceError> {
    let end = offset.checked_add(8).ok_or_else(invalid_record)?;
    let value = bytes.get(offset..end).ok_or_else(invalid_record)?;
    let mut output = 0u64;
    for byte in value {
        output = (output << 8) | u64::from(*byte);
    }
    Ok(output)
}

fn record_name(index: u32) -> Vec<u8> {
    format!("publish-{index:08x}").into_bytes()
}

fn join_path(parent: &[u8], name: &[u8]) -> Vec<u8> {
    let mut path = Vec::with_capacity(parent.len() + name.len() + 1);
    path.extend_from_slice(parent);
    if !parent.is_empty() {
        path.push(b'/');
    }
    path.extend_from_slice(name);
    path
}

fn unlink_at(directory: &File, name: &CString) {
    // SAFETY: directory is live and name is a temporary file created by this function.
    let _removed = unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) };
}

fn effective_uid() -> u32 {
    // SAFETY: geteuid has no memory-safety preconditions.
    unsafe { libc::geteuid() }
}

fn invalid_record() -> WorkspaceError {
    WorkspaceError::InvalidPath("invalid transfer publish record".to_owned())
}
