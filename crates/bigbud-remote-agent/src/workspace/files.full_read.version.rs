//! E4b full reads: the version a lease compares, the final path check, positional reads and
//! the final re-hash through the lease's descriptor.

use std::fs::{File, Metadata};

use sha2::{Digest, Sha256};

use super::{WorkspaceError, WorkspaceRoot, map_io};

/// What a full read compares between parts: any change means the bytes may be mixed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileVersion {
    pub size: u64,
    pub modified_unix_ns: u64,
    changed_unix_ns: u64,
    device: u64,
    inode: u64,
}

#[cfg(unix)]
fn nanos(seconds: i64, nanos: i64) -> u64 {
    u64::try_from(seconds)
        .unwrap_or(0)
        .saturating_mul(1_000_000_000)
        .saturating_add(u64::try_from(nanos).unwrap_or(0))
}

impl FileVersion {
    pub(super) fn of(metadata: &Metadata) -> Result<Self, WorkspaceError> {
        if !metadata.is_file() {
            return Err(WorkspaceError::NotRegularFile);
        }
        Ok(platform_version(metadata))
    }
}

#[cfg(unix)]
fn platform_version(metadata: &Metadata) -> FileVersion {
    use std::os::unix::fs::MetadataExt;
    FileVersion {
        size: metadata.len(),
        modified_unix_ns: nanos(metadata.mtime(), metadata.mtime_nsec()),
        changed_unix_ns: nanos(metadata.ctime(), metadata.ctime_nsec()),
        device: metadata.dev(),
        inode: metadata.ino(),
    }
}

#[cfg(not(unix))]
fn platform_version(metadata: &Metadata) -> FileVersion {
    let modified_unix_ns = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |duration| {
            u64::try_from(duration.as_nanos()).unwrap_or(u64::MAX)
        });
    FileVersion {
        size: metadata.len(),
        modified_unix_ns,
        changed_unix_ns: 0,
        device: 0,
        inode: 0,
    }
}

/// The version of whatever the path names now, by `fstatat(AT_SYMLINK_NOFOLLOW)` on its
/// descriptor-walked parent: nothing is opened, so a FIFO or device swapped in at the path
/// can't block, and a symlink is never followed (E4b review).
#[cfg(unix)]
pub(super) fn named_version(
    workspace: &WorkspaceRoot,
    relative_os: &std::ffi::OsStr,
) -> Result<FileVersion, WorkspaceError> {
    use std::ffi::CString;
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    let relative_path = relative_os.to_string_lossy().into_owned();
    let relative = super::path::validate_relative_os(relative_os)?;
    let (Some(name), Some(parent)) = (relative.file_name(), relative.parent()) else {
        return Err(WorkspaceError::InvalidPath(relative_path));
    };
    let Some(directory) = workspace.open_existing_directory(parent)? else {
        return Err(WorkspaceError::FileChanged);
    };
    let name = CString::new(name.as_bytes())
        .map_err(|_| WorkspaceError::InvalidPath(relative_path.to_owned()))?;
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
        return Err(WorkspaceError::FileChanged);
    }
    // SAFETY: fstatat succeeded, so the buffer is initialised.
    let stat = unsafe { stat.assume_init() };
    if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
        return Err(WorkspaceError::FileChanged);
    }
    #[allow(clippy::unnecessary_cast)]
    Ok(FileVersion {
        size: u64::try_from(stat.st_size).unwrap_or(0),
        modified_unix_ns: nanos(stat.st_mtime as i64, stat.st_mtime_nsec as i64),
        changed_unix_ns: nanos(stat.st_ctime as i64, stat.st_ctime_nsec as i64),
        device: stat.st_dev as u64,
        inode: stat.st_ino as u64,
    })
}

#[cfg(not(unix))]
pub(super) fn named_version(
    workspace: &WorkspaceRoot,
    relative_path: &std::ffi::OsStr,
) -> Result<FileVersion, WorkspaceError> {
    let current = workspace.open_file_os(relative_path)?;
    FileVersion::of(&current.metadata().map_err(map_io)?)
}

/// Files up to this size are hashed a second time through the descriptor on the final part,
/// so a same-size in-place change between parts that the timestamps miss (coarse-timestamp
/// filesystems, `mmap` writers) is still caught. Larger files rely on the version checks.
/// The re-hash runs in one request under the session lock, so it stays small: 8 MiB hashes
/// in a few milliseconds, about what eight ordinary parts cost.
pub const FULL_READ_REHASH_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Re-hashes a file up to `FULL_READ_REHASH_MAX_BYTES` through its descriptor and refuses
/// `FileChanged` when that differs from the hash of the bytes the lease served.
pub(super) fn verify_served(
    file: &File,
    size: u64,
    served: &[u8; 32],
) -> Result<(), WorkspaceError> {
    if size <= FULL_READ_REHASH_MAX_BYTES && descriptor_sha256(file, size)? != *served {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(())
}

/// SHA-256 of `size` bytes read through `file` from offset 0, or `FileChanged` when short.
pub(super) fn descriptor_sha256(file: &File, size: u64) -> Result<[u8; 32], WorkspaceError> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    let mut offset = 0;
    while offset < size {
        let want = usize::try_from(size - offset)
            .unwrap_or(usize::MAX)
            .min(buffer.len());
        let Some(slice) = buffer.get_mut(..want) else {
            return Err(WorkspaceError::FileChanged);
        };
        if read_at_full(file, slice, offset)? != want {
            return Err(WorkspaceError::FileChanged);
        }
        hasher.update(&*slice);
        offset += want as u64;
    }
    Ok(hasher.finalize().into())
}

#[cfg(unix)]
pub(super) fn read_at_full(
    file: &File,
    buffer: &mut [u8],
    offset: u64,
) -> Result<usize, WorkspaceError> {
    use std::os::unix::fs::FileExt;
    let mut filled = 0;
    while let Some(rest) = buffer.get_mut(filled..) {
        if rest.is_empty() {
            break;
        }
        match file.read_at(rest, offset.saturating_add(filled as u64)) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(map_io(error)),
        }
    }
    Ok(filled)
}

#[cfg(not(unix))]
pub(super) fn read_at_full(
    file: &File,
    buffer: &mut [u8],
    offset: u64,
) -> Result<usize, WorkspaceError> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = file;
    file.seek(SeekFrom::Start(offset)).map_err(map_io)?;
    let mut filled = 0;
    while let Some(rest) = buffer.get_mut(filled..) {
        if rest.is_empty() {
            break;
        }
        match file.read(rest) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(map_io(error)),
        }
    }
    Ok(filled)
}
