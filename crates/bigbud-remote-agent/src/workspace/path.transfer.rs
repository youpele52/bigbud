use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};

use super::path::open_directory_at;
use super::{WorkspaceError, WorkspaceRoot, map_io};

impl WorkspaceRoot {
    /// Opens a lossless `/`-separated relative directory path without following symlinks.
    pub(crate) fn open_directory_bytes(&self, relative: &[u8]) -> Result<File, WorkspaceError> {
        let components = transfer_components(relative, true)?;
        let mut directory = self.root_directory.try_clone().map_err(map_io)?;
        for component in components {
            let name =
                CString::new(component.to_vec()).map_err(|_| invalid_transfer_path(relative))?;
            let descriptor = open_directory_at(directory.as_raw_fd(), &name).map_err(map_io)?;
            // SAFETY: open_directory_at returns an owned descriptor on success.
            directory = unsafe { File::from_raw_fd(descriptor) };
        }
        Ok(directory)
    }

    /// Opens or creates each directory component without following symlinks.
    pub(crate) fn open_or_create_directory_bytes(
        &self,
        relative: &[u8],
    ) -> Result<File, WorkspaceError> {
        let components = transfer_components(relative, true)?;
        let mut directory = self.root_directory.try_clone().map_err(map_io)?;
        for component in components {
            let name =
                CString::new(component.to_vec()).map_err(|_| invalid_transfer_path(relative))?;
            let descriptor = match open_directory_at(directory.as_raw_fd(), &name) {
                Ok(descriptor) => descriptor,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    // SAFETY: `directory` is a live descriptor and `name` is NUL terminated.
                    let created =
                        unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) };
                    if created < 0 {
                        let error = io::Error::last_os_error();
                        if error.raw_os_error() != Some(libc::EEXIST) {
                            return Err(map_io(error));
                        }
                    }
                    open_directory_at(directory.as_raw_fd(), &name).map_err(map_io)?
                }
                Err(error) => return Err(map_io(error)),
            };
            // SAFETY: open_directory_at returns an owned descriptor on success.
            directory = unsafe { File::from_raw_fd(descriptor) };
        }
        Ok(directory)
    }

    /// Opens a path with a descriptor-walk parent and no-follow flags for the final entry.
    pub(crate) fn open_file_bytes(&self, relative: &[u8]) -> Result<File, WorkspaceError> {
        let components = transfer_components(relative, false)?;
        let Some((name, parents)) = components.split_last() else {
            return Err(invalid_transfer_path(relative));
        };
        let mut parent_path = Vec::new();
        for (index, component) in parents.iter().enumerate() {
            if index > 0 {
                parent_path.push(b'/');
            }
            parent_path.extend_from_slice(component);
        }
        let parent = self.open_directory_bytes(&parent_path)?;
        let name = CString::new(name.to_vec()).map_err(|_| invalid_transfer_path(relative))?;
        // SAFETY: the opened parent is a live descriptor and `name` is NUL terminated; flags
        // prevent following the final component and do not create or modify the entry.
        let descriptor = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(map_io(io::Error::last_os_error()));
        }
        // SAFETY: openat returned an owned descriptor on success.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

fn transfer_components(path: &[u8], allow_root: bool) -> Result<Vec<&[u8]>, WorkspaceError> {
    if path.is_empty() && allow_root {
        return Ok(Vec::new());
    }
    if path.is_empty() || path.first() == Some(&b'/') || path.contains(&0) {
        return Err(invalid_transfer_path(path));
    }
    let components = path.split(|byte| *byte == b'/').collect::<Vec<_>>();
    if components
        .iter()
        .any(|component| component.is_empty() || *component == b"." || *component == b"..")
    {
        return Err(invalid_transfer_path(path));
    }
    Ok(components)
}

fn invalid_transfer_path(path: &[u8]) -> WorkspaceError {
    WorkspaceError::InvalidPath(String::from_utf8_lossy(path).into_owned())
}
