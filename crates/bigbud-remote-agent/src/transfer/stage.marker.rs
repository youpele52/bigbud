use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;

use super::effective_uid;
use crate::workspace::WorkspaceError;

pub(super) struct Marker {
    pub created: u64,
    pub locked: bool,
}

impl Marker {
    pub(super) fn write(&self, stage: &File, id: &[u8; 16]) -> Result<(), WorkspaceError> {
        // SAFETY: stage is an open directory, and the marker name is a static C string.
        let fd = unsafe {
            libc::openat(
                stage.as_raw_fd(),
                c"owner".as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: openat returned a new descriptor transferred to File exactly once.
        let mut file = unsafe { File::from_raw_fd(fd) };
        let mut bytes = vec![if self.locked { 2 } else { 1 }];
        bytes.extend(effective_uid().to_be_bytes());
        bytes.extend(self.created.to_be_bytes());
        bytes.extend_from_slice(id);
        if self.locked {
            let stat = stage.metadata().map_err(WorkspaceError::Io)?;
            bytes.extend(stat.dev().to_be_bytes());
            bytes.extend(stat.ino().to_be_bytes());
        }
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .and_then(|()| stage.sync_all())
            .map_err(WorkspaceError::Io)
    }

    pub(super) fn read(stage: &File, id: &[u8; 16]) -> Result<Self, WorkspaceError> {
        let file = read_at(stage, c"owner")?;
        let meta = file.metadata().map_err(WorkspaceError::Io)?;
        if !meta.is_file()
            || meta.uid() != effective_uid()
            || meta.nlink() != 1
            || meta.mode() & 0o777 != 0o600
            || !matches!(meta.len(), 29 | 45)
        {
            return Err(invalid());
        }
        let mut bytes = Vec::with_capacity(45);
        file.take(46)
            .read_to_end(&mut bytes)
            .map_err(WorkspaceError::Io)?;
        let locked = match (bytes.first(), bytes.len()) {
            (Some(1), 29) => false,
            (Some(2), 45) => true,
            _ => return Err(invalid()),
        };
        if field(&bytes, 1, 5)? != effective_uid().to_be_bytes()
            || field(&bytes, 13, 29)? != id.as_slice()
        {
            return Err(invalid());
        }
        if locked {
            let stat = stage.metadata().map_err(WorkspaceError::Io)?;
            if field(&bytes, 29, 37)? != stat.dev().to_be_bytes()
                || field(&bytes, 37, 45)? != stat.ino().to_be_bytes()
            {
                return Err(invalid());
            }
        }
        let created = u64::from_be_bytes(field(&bytes, 5, 13)?.try_into().map_err(|_| invalid())?);
        Ok(Self { created, locked })
    }
}

pub(super) fn read_at(dir: &File, name: &std::ffi::CStr) -> Result<File, WorkspaceError> {
    // SAFETY: no-follow and nonblocking open are anchored to the verified directory fd.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
    }
    // SAFETY: openat returned a new descriptor transferred to File exactly once.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn field(bytes: &[u8], start: usize, end: usize) -> Result<&[u8], WorkspaceError> {
    bytes.get(start..end).ok_or_else(invalid)
}

fn invalid() -> WorkspaceError {
    WorkspaceError::InvalidPath("invalid transfer marker".to_owned())
}
