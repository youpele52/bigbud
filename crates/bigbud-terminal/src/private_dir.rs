//! Owner-only state directories shared by terminal spools and the embedding host.
use std::{fs, io, path::Path};
#[derive(Debug, thiserror::Error)]
pub enum DirectoryError {
    #[error("agent state path is a symlink")]
    Symlink,
    #[error("agent state path is not a directory")]
    NotDirectory,
    #[error("agent state path is not owned by the current user")]
    WrongOwner,
    #[error("agent state path is accessible by group or other users")]
    InsecurePermissions,
    #[error("agent state I/O failed: {0}")]
    Io(#[source] io::Error),
}

pub fn assert_secure_directory(path: &Path) -> Result<(), DirectoryError> {
    let symlink_metadata = fs::symlink_metadata(path).map_err(DirectoryError::Io)?;
    if symlink_metadata.file_type().is_symlink() {
        return Err(DirectoryError::Symlink);
    }
    if !symlink_metadata.is_dir() {
        return Err(DirectoryError::NotDirectory);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: getuid reads the current real UID and has no preconditions.
        if symlink_metadata.uid() != unsafe { libc::getuid() as u32 } {
            return Err(DirectoryError::WrongOwner);
        }
        if symlink_metadata.mode() & 0o077 != 0 {
            return Err(DirectoryError::InsecurePermissions);
        }
    }
    Ok(())
}

/// Creates `path` and any missing ancestors as owner-only directories. Plain `create_dir_all`
/// follows the process umask, so a `0002` umask (the Debian 13 default for user-private groups)
/// left a new `~/.bigbud` group-writable, which the backend CLI then refuses. Existing ancestors
/// are not changed.
pub fn create_private_directories(path: &Path) -> Result<(), DirectoryError> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(DirectoryError::Io)
}

pub fn set_private_permissions(path: &Path) -> Result<(), DirectoryError> {
    #[cfg(not(unix))]
    let _ = path;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path)
            .map_err(DirectoryError::Io)?
            .permissions();
        permissions.set_mode(0o700);
        fs::set_permissions(path, permissions).map_err(DirectoryError::Io)?;
    }
    Ok(())
}
