use std::ffi::CString;
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, PermissionsExt};

use crate::transfer::{effective_receiver_file_mode, system_time_from_unix_nanos};
use crate::workspace::WorkspaceError;

use super::{
    TransferStage, c_name, effective_uid, join_path, split_parent, verify_private_directory,
};

impl TransferStage {
    /// Restores directory metadata after all descendants have been staged.
    pub fn set_directory_metadata(
        &self,
        relative_path: &[u8],
        mode: u32,
        mtime_ns: i64,
    ) -> Result<(), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let mut directory = self.workspace.open_directory_bytes(&self.tree_root)?;
        for component in relative_path.split(|byte| *byte == b'/') {
            let metadata = directory.metadata().map_err(WorkspaceError::Io)?;
            if !metadata.is_dir() || metadata.uid() != effective_uid() {
                return Err(WorkspaceError::InvalidPath(
                    "unsafe transfer directory".to_owned(),
                ));
            }
            directory
                .set_permissions(std::fs::Permissions::from_mode(0o700))
                .map_err(WorkspaceError::Io)?;
            let name = CString::new(component).map_err(|_| {
                WorkspaceError::InvalidPath("invalid transfer directory".to_owned())
            })?;
            // SAFETY: the current directory descriptor is open and O_NOFOLLOW blocks symlink swaps.
            let descriptor = unsafe {
                libc::openat(
                    directory.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
                )
            };
            if descriptor < 0 {
                return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
            }
            // SAFETY: openat returned a valid owned directory descriptor.
            directory = unsafe { File::from_raw_fd(descriptor) };
        }
        let metadata = directory.metadata().map_err(WorkspaceError::Io)?;
        if !metadata.is_dir() || metadata.uid() != effective_uid() {
            return Err(WorkspaceError::InvalidPath(
                "unsafe transfer directory".to_owned(),
            ));
        }
        directory
            .set_permissions(std::fs::Permissions::from_mode(
                effective_receiver_file_mode(mode),
            ))
            .map_err(WorkspaceError::Io)?;
        let modified = system_time_from_unix_nanos(mtime_ns)
            .ok_or_else(|| WorkspaceError::InvalidPath("invalid directory timestamp".to_owned()))?;
        directory
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .map_err(WorkspaceError::Io)?;
        directory.sync_all().map_err(WorkspaceError::Io)
    }

    pub fn set_symlink_mtime(
        &self,
        relative_path: &[u8],
        mtime_ns: i64,
    ) -> Result<(), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let Some((parent_path, leaf)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(
                "invalid symlink path".to_owned(),
            ));
        };
        let parent = self
            .workspace
            .open_directory_bytes(&join_path(&self.tree_root, parent_path))?;
        verify_private_directory(&parent)?;
        let name = c_name(leaf)?;
        let seconds = mtime_ns.div_euclid(1_000_000_000);
        let nanoseconds = mtime_ns.rem_euclid(1_000_000_000);
        let timestamp = libc::timespec {
            tv_sec: seconds,
            tv_nsec: nanoseconds,
        };
        let times = [
            libc::timespec {
                tv_sec: 0,
                tv_nsec: libc::UTIME_OMIT,
            },
            timestamp,
        ];
        // SAFETY: parent is a descriptor-walked stage directory, and AT_SYMLINK_NOFOLLOW
        // updates the link itself rather than its target.
        if unsafe {
            libc::utimensat(
                parent.as_raw_fd(),
                name.as_ptr(),
                times.as_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        parent.sync_all().map_err(WorkspaceError::Io)
    }
}
