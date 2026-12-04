use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;

use crate::workspace::WorkspaceError;

use super::publish::rename_without_replace;
use super::{
    TransferStage, c_name, effective_uid, join_path, read_marker, split_parent,
    verify_private_directory,
};

impl TransferStage {
    /// Exclusively creates a private, per-manifest-index output file.
    pub fn create_part(&self, index: u32) -> Result<File, WorkspaceError> {
        self.open_part_with(index, libc::O_CREAT | libc::O_EXCL)
    }

    /// Reopens an existing private per-index file for interrupted-transfer recovery.
    pub fn open_part(&self, index: u32) -> Result<File, WorkspaceError> {
        self.open_part_with(index, 0)
    }

    /// Opens the retained checkpoint basis read-only, if present.
    pub fn open_basis(&self, index: u32) -> Result<Option<File>, WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let name = c_name(format!("{index}.basis").as_bytes())?;
        match open_readonly(&stage, &name) {
            Ok(file) => {
                verify_part(&file)?;
                Ok(Some(file))
            }
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    /// Preserves the verified checkpoint as an immutable basis and leaves output creation separate.
    pub fn rotate_part_to_basis(
        &self,
        index: u32,
        verified_bytes: u64,
    ) -> Result<(), WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let part_name = c_name(format!("{index}.part").as_bytes())?;
        let basis_name = c_name(format!("{index}.basis").as_bytes())?;
        let part = open_readwrite(&stage, &part_name)?;
        verify_part(&part)?;
        if part.metadata().map_err(WorkspaceError::Io)?.len() < verified_bytes {
            return Err(WorkspaceError::InvalidPath(
                "part shorter than verified checkpoint".to_owned(),
            ));
        }
        part.set_len(verified_bytes).map_err(WorkspaceError::Io)?;
        part.sync_all().map_err(WorkspaceError::Io)?;
        match open_readonly(&stage, &basis_name) {
            Ok(existing) => {
                verify_part(&existing)?;
                if unsafe { libc::unlinkat(stage.as_raw_fd(), basis_name.as_ptr(), 0) } < 0 {
                    return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
                }
            }
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        // SAFETY: both names are leaves under the verified private stage directory.
        if unsafe {
            libc::renameat(
                stage.as_raw_fd(),
                part_name.as_ptr(),
                stage.as_raw_fd(),
                basis_name.as_ptr(),
            )
        } < 0
        {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        stage.sync_all().map_err(WorkspaceError::Io)
    }

    fn open_part_with(
        &self,
        index: u32,
        create_flags: libc::c_int,
    ) -> Result<File, WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let name = c_name(format!("{index}.part").as_bytes())?;
        // SAFETY: stage is an opened private directory and name is NUL terminated.
        let descriptor = unsafe {
            libc::openat(
                stage.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDWR | create_flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
                0o600,
            )
        };
        if descriptor < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: openat returned a valid owned descriptor.
        let file = unsafe { File::from_raw_fd(descriptor) };
        verify_part(&file)?;
        Ok(file)
    }

    /// Removes an owned regular per-index part without following the entry name.
    pub fn remove_part(&self, index: u32) -> Result<(), WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let name = c_name(format!("{index}.part").as_bytes())?;
        let file = open_readonly(&stage, &name)?;
        verify_part(&file)?;
        // SAFETY: stage is opened and unlinkat removes this leaf without following it.
        if unsafe { libc::unlinkat(stage.as_raw_fd(), name.as_ptr(), 0) } < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        stage.sync_all().map_err(WorkspaceError::Io)
    }

    /// Removes an owned regular checkpoint basis without following its entry name.
    pub fn remove_basis(&self, index: u32) -> Result<(), WorkspaceError> {
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let name = c_name(format!("{index}.basis").as_bytes())?;
        let basis = match open_readonly(&stage, &name) {
            Ok(basis) => basis,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        verify_part(&basis)?;
        // SAFETY: stage is opened and unlinkat removes this leaf without following it.
        if unsafe { libc::unlinkat(stage.as_raw_fd(), name.as_ptr(), 0) } < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        stage.sync_all().map_err(WorkspaceError::Io)
    }

    /// Atomically moves a verified part into the private tree, replacing only an owned regular file.
    pub fn publish_part(&self, index: u32, relative_path: &[u8]) -> Result<(), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let stage = self.workspace.open_directory_bytes(&self.relative_root)?;
        verify_private_directory(&stage)?;
        verify_marker(self)?;
        let part_name = c_name(format!("{index}.part").as_bytes())?;
        let part = open_readonly(&stage, &part_name)?;
        verify_part(&part)?;
        let Some((parent_path, leaf)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(String::new()));
        };
        let parent = self
            .workspace
            .open_or_create_directory_bytes(&join_path(&self.tree_root, parent_path))?;
        verify_private_directory(&parent)?;
        let target_name = c_name(leaf)?;
        rename_without_replace(&stage, &part_name, &parent, &target_name, false, 0)
            .map_err(WorkspaceError::Io)?;
        parent.sync_all().map_err(WorkspaceError::Io)?;
        stage.sync_all().map_err(WorkspaceError::Io)?;
        let basis_name = c_name(format!("{index}.basis").as_bytes())?;
        match open_readonly(&stage, &basis_name) {
            Ok(basis) => {
                verify_part(&basis)?;
                if unsafe { libc::unlinkat(stage.as_raw_fd(), basis_name.as_ptr(), 0) } < 0 {
                    return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
                }
                stage.sync_all().map_err(WorkspaceError::Io)?;
            }
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        Ok(())
    }
}

fn verify_marker(stage: &TransferStage) -> Result<(), WorkspaceError> {
    read_marker(stage.workspace(), &stage.relative_root, stage.transfer_id()).map(|_| ())
}

fn open_readwrite(directory: &File, name: &std::ffi::CString) -> Result<File, WorkspaceError> {
    // SAFETY: directory is open and O_NOFOLLOW prevents following the final entry.
    let descriptor = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if descriptor < 0 {
        Err(WorkspaceError::Io(std::io::Error::last_os_error()))
    } else {
        // SAFETY: openat returned a valid owned descriptor.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

fn open_readonly(directory: &File, name: &std::ffi::CString) -> Result<File, WorkspaceError> {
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
        // SAFETY: openat returned a valid owned descriptor.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

fn verify_owned_stage_file(file: &File) -> Result<(), WorkspaceError> {
    let metadata = file.metadata().map_err(WorkspaceError::Io)?;
    if !metadata.is_file() || metadata.uid() != effective_uid() || metadata.nlink() != 1 {
        return Err(WorkspaceError::InvalidPath(
            "unsafe transfer stage file".to_owned(),
        ));
    }
    Ok(())
}

fn verify_part(file: &File) -> Result<(), WorkspaceError> {
    verify_owned_stage_file(file)?;
    let metadata = file.metadata().map_err(WorkspaceError::Io)?;
    if metadata.mode() & 0o777 != 0o600 {
        return Err(WorkspaceError::InvalidPath(
            "unsafe transfer part file".to_owned(),
        ));
    }
    Ok(())
}
