use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;

use crate::workspace::WorkspaceError;

use super::{
    TransferStage, c_name, effective_uid, join_path, split_parent, verify_private_directory,
};

impl TransferStage {
    pub fn ensure_space(&self, bytes: u64) -> Result<(), WorkspaceError> {
        self.ensure_space_with(bytes, crate::workspace::ensure_space)
    }

    pub(crate) fn ensure_space_with(
        &self,
        bytes: u64,
        ensure: impl FnOnce(&File, u64) -> Result<(), WorkspaceError>,
    ) -> Result<(), WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        ensure(&stage, bytes)
    }

    /// Opens an owned regular stage file for restart recovery without following links.
    pub fn open_file_for_write(&self, relative_path: &[u8]) -> Result<File, WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let Some((parent_path, name)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(String::new()));
        };
        let parent = self
            .workspace
            .open_or_create_directory_bytes(&join_path(&self.tree_root, parent_path))?;
        verify_private_directory(&parent)?;
        let name = c_name(name)?;
        // SAFETY: parent and name are valid; no-follow prevents replacing a stage symlink target.
        let descriptor = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if descriptor < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: openat returned a valid owned descriptor.
        let file = unsafe { File::from_raw_fd(descriptor) };
        let metadata = file.metadata().map_err(WorkspaceError::Io)?;
        if !metadata.is_file()
            || metadata.uid() != effective_uid()
            || metadata.nlink() != 1
            || metadata.mode() & 0o077 != 0
        {
            return Err(WorkspaceError::InvalidPath(
                "unsafe transfer stage file".to_owned(),
            ));
        }
        Ok(file)
    }

    /// Removes one regular file in the private stage without following its name.
    pub fn remove_file(&self, relative_path: &[u8]) -> Result<(), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let Some((parent_path, name)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(String::new()));
        };
        let parent = self
            .workspace
            .open_directory_bytes(&join_path(&self.tree_root, parent_path))?;
        verify_private_directory(&parent)?;
        let name = c_name(name)?;
        // SAFETY: the descriptor walk opened a private stage parent, and O_NOFOLLOW blocks links.
        let descriptor = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: openat returned a valid owned descriptor.
        let file = unsafe { File::from_raw_fd(descriptor) };
        let metadata = file.metadata().map_err(WorkspaceError::Io)?;
        if !metadata.is_file() || metadata.uid() != effective_uid() || metadata.nlink() != 1 {
            return Err(WorkspaceError::InvalidPath(
                "unsafe transfer stage file".to_owned(),
            ));
        }
        // SAFETY: the name is relative to the opened parent and unlinkat does not follow it.
        if unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) } < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        parent.sync_all().map_err(WorkspaceError::Io)
    }
}
