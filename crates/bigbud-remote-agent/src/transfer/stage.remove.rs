use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};

use crate::transfer::MAX_TRANSFER_ENTRIES;
use crate::workspace::WorkspaceError;

use super::{TransferStage, c_name, read_marker};

fn split_parent(path: &[u8]) -> Option<(&[u8], &[u8])> {
    match path.iter().rposition(|byte| *byte == b'/') {
        Some(index) => Some((path.get(..index)?, path.get(index.checked_add(1)?..)?)),
        None => Some((&[], path)),
    }
}

impl TransferStage {
    /// Deletes only the validated, uid-marked private stage, never a published tree entry.
    pub fn remove(&self) -> Result<(), WorkspaceError> {
        self.remove_with_bytes().map(|_| ())
    }

    pub fn remove_with_bytes(&self) -> Result<u64, WorkspaceError> {
        let workspace = self.workspace();
        let _created_at = read_marker(workspace, self.relative_root(), self.transfer_id())?;
        let Some((parent_path, stage_leaf)) = split_parent(self.relative_root()) else {
            return Err(WorkspaceError::InvalidPath(
                "invalid transfer stage root".to_owned(),
            ));
        };
        let parent = workspace.open_directory_bytes(parent_path)?;
        let stage_name = c_name(stage_leaf)?;
        let stage = workspace.open_directory_bytes(self.relative_root())?;
        if let Some(locked) = &self.locked_directory {
            use std::os::unix::fs::MetadataExt;
            let held = locked.metadata().map_err(WorkspaceError::Io)?;
            let opened = stage.metadata().map_err(WorkspaceError::Io)?;
            if held.dev() != opened.dev() || held.ino() != opened.ino() {
                return Err(WorkspaceError::FileChanged);
            }
        }
        let mut removed_entries = 0usize;
        let mut removed_bytes = 0u64;
        remove_contents(&stage, 0, &mut removed_entries, &mut removed_bytes)?;
        // SAFETY: parent is the descriptor-walked containing directory; the leaf is a C name.
        if unsafe { libc::unlinkat(parent.as_raw_fd(), stage_name.as_ptr(), libc::AT_REMOVEDIR) }
            < 0
        {
            return Err(WorkspaceError::Io(io::Error::last_os_error()));
        }
        parent.sync_all().map_err(WorkspaceError::Io)?;
        Ok(removed_bytes)
    }
}

fn remove_contents(
    directory: &File,
    depth: usize,
    removed_entries: &mut usize,
    removed_bytes: &mut u64,
) -> Result<(), WorkspaceError> {
    if depth > 128 {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    // SAFETY: F_DUPFD_CLOEXEC returns a separately owned close-on-exec descriptor for
    // fdopendir, so a child spawned meanwhile never keeps it past exec.
    let duplicate = unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
    if duplicate < 0 {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    // SAFETY: fdopendir takes ownership of duplicate on success.
    let raw_stream = unsafe { libc::fdopendir(duplicate) };
    if raw_stream.is_null() {
        let error = io::Error::last_os_error();
        // SAFETY: fdopendir failed, so duplicate is still owned here.
        unsafe { libc::close(duplicate) };
        return Err(WorkspaceError::Io(error));
    }
    let stream = DirectoryStream(raw_stream);
    loop {
        clear_errno();
        // SAFETY: stream is live until the wrapper closes it.
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error().is_some_and(|code| code != 0) {
                return Err(WorkspaceError::Io(error));
            }
            break;
        }
        // SAFETY: readdir returns d_name as a NUL-terminated string valid until the next call.
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name == b"." || name == b".." {
            continue;
        }
        *removed_entries = (*removed_entries)
            .checked_add(1)
            .filter(|count| *count <= MAX_TRANSFER_ENTRIES)
            .ok_or(WorkspaceError::TransferLimitExceeded)?;
        let name_c = CString::new(name)
            .map_err(|_| WorkspaceError::InvalidPath("invalid stage entry name".to_owned()))?;
        let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
        // SAFETY: stream is live; dirfd returns its descriptor and stat is writable.
        let directory_fd = unsafe { libc::dirfd(stream.0) };
        // SAFETY: directory_fd, name_c and stat pointer are valid; no symlink is followed.
        if unsafe {
            libc::fstatat(
                directory_fd,
                name_c.as_ptr(),
                &mut stat,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            return Err(WorkspaceError::Io(io::Error::last_os_error()));
        }
        if stat.st_mode & libc::S_IFMT == libc::S_IFDIR {
            let child_fd = open_directory_at(directory_fd, &name_c)?;
            // SAFETY: openat returned a valid directory descriptor, transferred once to File.
            let child = unsafe { File::from_raw_fd(child_fd) };
            remove_contents(&child, depth + 1, removed_entries, removed_bytes)?;
            // SAFETY: directory_fd is the opened parent; this removes that one opened subdirectory.
            if unsafe { libc::unlinkat(directory_fd, name_c.as_ptr(), libc::AT_REMOVEDIR) } < 0 {
                return Err(WorkspaceError::Io(io::Error::last_os_error()));
            }
        } else {
            if stat.st_mode & libc::S_IFMT == libc::S_IFREG {
                let size = u64::try_from(i128::from(stat.st_size))
                    .map_err(|_| WorkspaceError::TransferLimitExceeded)?;
                *removed_bytes = (*removed_bytes)
                    .checked_add(size)
                    .ok_or(WorkspaceError::TransferLimitExceeded)?;
            }
            // SAFETY: directory_fd is the opened parent; unlinkat removes a name without following it.
            if unsafe { libc::unlinkat(directory_fd, name_c.as_ptr(), 0) } < 0 {
                return Err(WorkspaceError::Io(io::Error::last_os_error()));
            }
        }
    }
    stream.close()
}

fn open_directory_at(
    parent: std::os::fd::RawFd,
    name: &CString,
) -> Result<std::os::fd::RawFd, WorkspaceError> {
    // SAFETY: parent is an open directory descriptor; name is NUL terminated and no-follow is set.
    let descriptor = unsafe {
        libc::openat(
            parent,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if descriptor < 0 {
        Err(WorkspaceError::Io(io::Error::last_os_error()))
    } else {
        Ok(descriptor)
    }
}

struct DirectoryStream(*mut libc::DIR);

impl DirectoryStream {
    fn close(mut self) -> Result<(), WorkspaceError> {
        let stream = std::mem::replace(&mut self.0, std::ptr::null_mut());
        // SAFETY: stream is owned by this wrapper and closed exactly once.
        if unsafe { libc::closedir(stream) } < 0 {
            return Err(WorkspaceError::Io(io::Error::last_os_error()));
        }
        Ok(())
    }
}

impl Drop for DirectoryStream {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: stream is owned by this wrapper and has not been closed. Drop cannot return
            // close errors; normal completion calls `close` and propagates them.
            let _closed = unsafe { libc::closedir(self.0) };
            self.0 = std::ptr::null_mut();
        }
    }
}

fn clear_errno() {
    #[cfg(target_os = "linux")]
    {
        // SAFETY: errno is thread-local and this call stores zero for the current thread.
        unsafe { *libc::__errno_location() = 0 };
    }
    #[cfg(target_os = "macos")]
    {
        // SAFETY: errno is thread-local and this call stores zero for the current thread.
        unsafe { *libc::__error() = 0 };
    }
}
