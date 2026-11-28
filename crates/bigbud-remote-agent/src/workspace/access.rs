//! Host-side write checks (remote file editing plan, E4a).
//!
//! Permission bits alone do not decide writability: ACLs, read-only mounts and the agent's
//! effective identity all matter, so ask the kernel with `faccessat(AT_EACCESS)`, like
//! `test -w`. The folder must be writable too: a guarded save stages a temporary file and takes
//! a lock file beside the target, and an atomic save renames over it.
//!
//! [`WorkspaceRoot::write_access`] is the preview's read-only reason. The save enforces the same
//! file rule itself ([`file_writable_at`]): an atomic rename could replace a file the agent may
//! not write, so a save of such a file is refused with `FileNotWritable`, like the owner's
//! guarded recipe, which must open the target for writing.

use std::ffi::{CStr, CString};
use std::fs::File;
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use super::path::validate_relative_path;
use super::{WorkspaceError, WorkspaceRoot};

/// Whether the agent may change a file in place and replace it within its folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriteAccess {
    pub file: bool,
    pub folder: bool,
}

impl WorkspaceRoot {
    /// Checks an existing file without following a symlink anywhere on its path.
    pub fn write_access(&self, relative_path: &str) -> Result<WriteAccess, WorkspaceError> {
        let relative = validate_relative_path(relative_path)?;
        let Some(name) = relative.file_name() else {
            return Err(WorkspaceError::InvalidPath(relative_path.to_owned()));
        };
        let parent = relative.parent().unwrap_or_else(|| Path::new(""));
        let Some(directory) = self.open_existing_directory(parent)? else {
            return Err(WorkspaceError::NotFound(relative_path.to_owned()));
        };
        let name = CString::new(name.as_bytes())
            .map_err(|_| WorkspaceError::InvalidPath(relative_path.to_owned()))?;
        Ok(WriteAccess {
            file: file_writable_at(&directory, &name),
            folder: accessible(directory.as_raw_fd(), c".", libc::W_OK | libc::X_OK),
        })
    }
}

/// A regular file (never a symlink or special file, checked without following) that the
/// agent's effective identity may write. `faccessat` follows a final symlink, so the type is
/// checked first with `fstatat(AT_SYMLINK_NOFOLLOW)`.
pub(super) fn file_writable_at(directory: &File, name: &CStr) -> bool {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: The directory descriptor and name are valid and the stat buffer is writable.
    let found = unsafe {
        libc::fstatat(
            directory.as_raw_fd(),
            name.as_ptr(),
            stat.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } == 0;
    if !found {
        return false;
    }
    // SAFETY: fstatat succeeded, so the buffer is initialised.
    let mode = unsafe { stat.assume_init() }.st_mode;
    mode & libc::S_IFMT == libc::S_IFREG && accessible(directory.as_raw_fd(), name, libc::W_OK)
}

fn accessible(directory: std::os::fd::RawFd, name: &CStr, mode: libc::c_int) -> bool {
    // SAFETY: The directory descriptor and NUL-terminated name stay valid for the call.
    unsafe { libc::faccessat(directory, name.as_ptr(), mode, libc::AT_EACCESS) == 0 }
}

#[cfg(test)]
#[path = "access.tests.rs"]
mod tests;
