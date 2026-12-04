//! Private socket files: an owner-only parent, owner-only socket, and removal only of the
//! exact socket this process bound.
use super::LocalListener;
use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::Path;

/// Device and inode on Unix; unused on Windows.
pub type SocketIdentity = (u64, u64);

/// Bind inside an existing private directory and lock the socket down, or clean up.
pub fn bind_private(path: &Path) -> io::Result<(LocalListener, SocketIdentity)> {
    validate_private_parent(path)?;
    let listener = LocalListener::bind(path)?;
    let identity = socket_identity(path)?;
    if let Err(error) = secure_socket(path, identity) {
        remove_owned_socket(path, identity);
        return Err(error);
    }
    Ok((listener, identity))
}

/// Remove the socket only if it is still the one `bind_private` created.
pub fn remove_private(path: &Path, identity: SocketIdentity) {
    remove_owned_socket(path, identity);
}

#[cfg(unix)]
fn validate_private_parent(socket_path: &Path) -> io::Result<()> {
    let parent = socket_path.parent().unwrap_or(Path::new("."));
    let metadata = fs::symlink_metadata(parent)?;
    if !metadata.is_dir() || metadata.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "terminal ingress parent must be a private directory",
        ));
    }
    Ok(())
}

/// Windows: the owner creates the parent under its per-user profile, whose ACL already
/// excludes other users; only refuse a missing directory or a reparse point.
#[cfg(not(unix))]
fn validate_private_parent(socket_path: &Path) -> io::Result<()> {
    let parent = socket_path.parent().unwrap_or(Path::new("."));
    let metadata = fs::symlink_metadata(parent)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "terminal ingress parent must be a private directory",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn socket_identity(path: &Path) -> io::Result<(u64, u64)> {
    let metadata = fs::symlink_metadata(path)?;
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(not(unix))]
fn socket_identity(path: &Path) -> io::Result<(u64, u64)> {
    fs::symlink_metadata(path).map(|_| (0, 0))
}

#[cfg(unix)]
fn secure_socket(path: &Path, identity: (u64, u64)) -> io::Result<()> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    let socket_metadata = fs::symlink_metadata(path)?;
    if !socket_metadata.file_type().is_socket()
        || (socket_metadata.dev(), socket_metadata.ino()) != identity
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "terminal ingress socket path changed during setup",
        ));
    }
    let parent_metadata = fs::metadata(path.parent().unwrap_or(Path::new(".")))?;
    if parent_metadata.uid() != socket_metadata.uid() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "terminal ingress socket parent is not owned by the current user",
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn secure_socket(_path: &Path, _identity: (u64, u64)) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn remove_owned_socket(path: &Path, identity: (u64, u64)) {
    if let Ok(metadata) = fs::symlink_metadata(path)
        && metadata.file_type().is_socket()
        && (metadata.dev(), metadata.ino()) == identity
    {
        let _ = fs::remove_file(path);
    }
}

#[cfg(not(unix))]
fn remove_owned_socket(path: &Path, _identity: (u64, u64)) {
    let _ = fs::remove_file(path);
}
