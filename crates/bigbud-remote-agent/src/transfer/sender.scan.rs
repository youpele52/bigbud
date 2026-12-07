use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;

use bigbud_transfer::{Entry, EntryKind, EntrySkip, keep_link, validate_relative};

use crate::transfer::limits::MAX_TRANSFER_ENTRIES;
use crate::workspace::{WorkspaceError, WorkspaceRoot};

#[path = "sender.scan.links.rs"]
mod links;

use super::account_entry;

pub(super) struct ScanOutput {
    pub entries: Vec<Entry>,
    pub source_paths: Vec<Vec<u8>>,
    pub total_bytes: u64,
}

pub(super) fn scan_entry(
    workspace: &WorkspaceRoot,
    source_root: &[u8],
    source_path: &[u8],
    manifest_path: Vec<u8>,
    depth: usize,
    output: &mut ScanOutput,
) -> Result<(), WorkspaceError> {
    validate_relative(source_path).map_err(|_| invalid_path(source_path))?;
    validate_relative(&manifest_path).map_err(|_| invalid_path(&manifest_path))?;
    if depth > 128 {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    let (parent_path, name) = split_parent(source_path).ok_or_else(|| invalid_path(source_path))?;
    let parent = workspace.open_directory_bytes(parent_path)?;
    let name_c = CString::new(name.to_vec()).map_err(|_| invalid_path(source_path))?;
    let metadata = stat_at(&parent, &name_c)?;
    let file_type = metadata.st_mode & libc::S_IFMT;
    let (kind, size, mode, mtime_ns) = metadata_fields(&metadata)?;
    if file_type == libc::S_IFREG {
        let entry = match workspace.open_file_bytes(source_path) {
            Ok(file) => {
                let opened = file.metadata().map_err(WorkspaceError::Io)?;
                if !opened.is_file() || !same_identity(&metadata, &opened) {
                    file_entry(
                        manifest_path,
                        kind,
                        size,
                        mode,
                        mtime_ns,
                        EntrySkip::Unreadable,
                    )
                } else {
                    file_entry(
                        manifest_path,
                        kind,
                        opened.len(),
                        opened.mode(),
                        mtime_ns_from_file(&opened)?,
                        EntrySkip::None,
                    )
                }
            }
            Err(_) => file_entry(
                manifest_path,
                kind,
                size,
                mode,
                mtime_ns,
                EntrySkip::Unreadable,
            ),
        };
        return account_entry(
            &mut output.entries,
            &mut output.source_paths,
            &mut output.total_bytes,
            source_path,
            entry,
        );
    }
    if file_type == libc::S_IFDIR {
        let directory = workspace.open_directory_bytes(source_path);
        match directory {
            Ok(directory)
                if same_identity(
                    &metadata,
                    &directory.metadata().map_err(WorkspaceError::Io)?,
                ) =>
            {
                account_entry(
                    &mut output.entries,
                    &mut output.source_paths,
                    &mut output.total_bytes,
                    source_path,
                    Entry {
                        relative_path: manifest_path.clone(),
                        kind,
                        skip: EntrySkip::None,
                        size: 0,
                        mode,
                        mtime_ns,
                        link_target: None,
                    },
                )?;
                for child in read_child_names(&directory)? {
                    if is_hidden_stage(&child) {
                        continue;
                    }
                    scan_entry(
                        workspace,
                        source_root,
                        &join_path(source_path, &child),
                        join_path(&manifest_path, &child),
                        depth + 1,
                        output,
                    )?;
                }
            }
            _ => account_entry(
                &mut output.entries,
                &mut output.source_paths,
                &mut output.total_bytes,
                source_path,
                Entry {
                    relative_path: manifest_path,
                    kind,
                    skip: EntrySkip::Unreadable,
                    size: 0,
                    mode,
                    mtime_ns,
                    link_target: None,
                },
            )?,
        }
        return Ok(());
    }
    if file_type == libc::S_IFLNK {
        let target = read_link(&parent, &name_c)?;
        let resolved = links::resolve_link_target(source_path, &target);
        let safe = keep_link(&manifest_path, &target)
            && resolved.as_deref().is_some_and(|path| {
                links::path_is_within_root(path, source_root)
                    && links::target_exists(workspace, path)
            });
        let entry = Entry {
            relative_path: manifest_path,
            kind: EntryKind::Symlink,
            skip: if safe {
                EntrySkip::None
            } else {
                EntrySkip::UnsafeSymlink
            },
            size: 0,
            mode,
            mtime_ns,
            link_target: safe.then_some(target),
        };
        return account_entry(
            &mut output.entries,
            &mut output.source_paths,
            &mut output.total_bytes,
            source_path,
            entry,
        );
    }
    account_entry(
        &mut output.entries,
        &mut output.source_paths,
        &mut output.total_bytes,
        source_path,
        Entry {
            relative_path: manifest_path,
            kind: EntryKind::File,
            skip: EntrySkip::SpecialFile,
            size: 0,
            mode,
            mtime_ns,
            link_target: None,
        },
    )
}

fn file_entry(
    relative_path: Vec<u8>,
    kind: EntryKind,
    size: u64,
    mode: u32,
    mtime_ns: i64,
    skip: EntrySkip,
) -> Entry {
    Entry {
        relative_path,
        kind,
        skip,
        size: if skip == EntrySkip::None { size } else { 0 },
        mode: mode & 0o777,
        mtime_ns,
        link_target: None,
    }
}

fn metadata_fields(metadata: &libc::stat) -> Result<(EntryKind, u64, u32, i64), WorkspaceError> {
    let mode = metadata.st_mode;
    let kind = if mode & libc::S_IFMT == libc::S_IFDIR {
        EntryKind::Directory
    } else if mode & libc::S_IFMT == libc::S_IFLNK {
        EntryKind::Symlink
    } else {
        EntryKind::File
    };
    let size = if mode & libc::S_IFMT == libc::S_IFREG {
        u64::try_from(metadata.st_size).map_err(|_| WorkspaceError::TransferLimitExceeded)?
    } else {
        0
    };
    let seconds = i64::try_from(i128::from(metadata.st_mtime))
        .map_err(|_| WorkspaceError::TransferLimitExceeded)?;
    let nanos = i64::try_from(i128::from(metadata.st_mtime_nsec))
        .map_err(|_| WorkspaceError::TransferLimitExceeded)?;
    let mtime_ns = seconds
        .checked_mul(1_000_000_000)
        .and_then(|value| value.checked_add(nanos))
        .ok_or(WorkspaceError::TransferLimitExceeded)?;
    // `mode_t` is `u16` on macOS and `u32` on Linux, so the widening is only redundant on Linux.
    #[allow(clippy::useless_conversion)]
    let permissions = u32::from(mode & 0o777);
    Ok((kind, size, permissions, mtime_ns))
}

fn mtime_ns_from_file(metadata: &std::fs::Metadata) -> Result<i64, WorkspaceError> {
    metadata
        .mtime()
        .checked_mul(1_000_000_000)
        .and_then(|seconds| seconds.checked_add(metadata.mtime_nsec()))
        .ok_or(WorkspaceError::TransferLimitExceeded)
}

// `mode_t` widths differ by platform; see `metadata_fields`.
#[allow(clippy::useless_conversion)]
fn same_identity(stat: &libc::stat, metadata: &std::fs::Metadata) -> bool {
    i128::from(stat.st_dev) == i128::from(metadata.dev())
        && i128::from(stat.st_ino) == i128::from(metadata.ino())
        && u32::from(stat.st_mode & libc::S_IFMT) == (metadata.mode() & u32::from(libc::S_IFMT))
        && u32::from(stat.st_mode & 0o777) == (metadata.mode() & 0o777)
        && u64::try_from(stat.st_size).ok() == Some(metadata.len())
        && stat.st_mtime == metadata.mtime()
        && stat.st_mtime_nsec == metadata.mtime_nsec()
}

fn stat_at(parent: &File, name: &CString) -> Result<libc::stat, WorkspaceError> {
    // SAFETY: `parent` is an open directory descriptor; `name` and the stat output are valid.
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    // SAFETY: The descriptor, NUL-terminated name and mutable output pointer are valid.
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    Ok(stat)
}

fn read_link(parent: &File, name: &CString) -> Result<Vec<u8>, WorkspaceError> {
    let mut bytes = vec![0u8; 4096];
    // SAFETY: `parent` is a directory descriptor and `bytes` is writable for its length.
    let count = unsafe {
        libc::readlinkat(
            parent.as_raw_fd(),
            name.as_ptr(),
            bytes.as_mut_ptr().cast(),
            bytes.len(),
        )
    };
    if count < 0 {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    let count = usize::try_from(count).map_err(|_| WorkspaceError::TransferLimitExceeded)?;
    if count == bytes.len() {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    bytes.truncate(count);
    Ok(bytes)
}

fn read_child_names(directory: &File) -> Result<Vec<Vec<u8>>, WorkspaceError> {
    // SAFETY: F_DUPFD_CLOEXEC returns a new close-on-exec descriptor with the same open
    // directory description, so a child spawned meanwhile never keeps it past exec.
    let duplicate = unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
    if duplicate < 0 {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    // SAFETY: `fdopendir` takes ownership of the duplicate descriptor on success.
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        let error = io::Error::last_os_error();
        // SAFETY: `duplicate` remains owned here because fdopendir failed.
        unsafe { libc::close(duplicate) };
        return Err(WorkspaceError::Io(error));
    }
    let stream = DirectoryStream(stream);
    let mut names = Vec::new();
    loop {
        clear_errno();
        // SAFETY: `stream` is a live directory stream until it is explicitly closed or dropped.
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error().is_some_and(|code| code != 0) {
                return Err(WorkspaceError::Io(error));
            }
            break;
        }
        // SAFETY: readdir returns a NUL-terminated d_name valid until the next call.
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name == b"." || name == b".." || is_hidden_stage(name) {
            continue;
        }
        if names.len() >= MAX_TRANSFER_ENTRIES {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        names.push(name.to_vec());
    }
    stream.close()?;
    names.sort();
    Ok(names)
}

struct DirectoryStream(*mut libc::DIR);

impl DirectoryStream {
    fn close(mut self) -> Result<(), WorkspaceError> {
        let stream = std::mem::replace(&mut self.0, std::ptr::null_mut());
        // SAFETY: stream is owned by this wrapper and is closed exactly once.
        if unsafe { libc::closedir(stream) } < 0 {
            return Err(WorkspaceError::Io(io::Error::last_os_error()));
        }
        Ok(())
    }
}

impl Drop for DirectoryStream {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: stream is owned by this wrapper and has not been closed yet. Drop cannot
            // return close errors; normal completion uses `close` and propagates them.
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

fn split_parent(path: &[u8]) -> Option<(&[u8], &[u8])> {
    match path.iter().rposition(|byte| *byte == b'/') {
        Some(index) => {
            let (parent, leaf) = path.split_at(index);
            Some((parent, leaf.get(1..)?))
        }
        None => Some((&[] as &[u8], path)),
    }
}

fn join_path(parent: &[u8], child: &[u8]) -> Vec<u8> {
    let separator = if parent.is_empty() { 0 } else { 1 };
    let mut path = Vec::with_capacity(parent.len() + child.len() + separator);
    path.extend_from_slice(parent);
    if !parent.is_empty() {
        path.push(b'/');
    }
    path.extend_from_slice(child);
    path
}

fn is_hidden_stage(name: &[u8]) -> bool {
    name.starts_with(b".bigbud-xfer-") || name.starts_with(b".bigbud-upload-")
}

fn invalid_path(path: &[u8]) -> WorkspaceError {
    WorkspaceError::InvalidPath(String::from_utf8_lossy(path).into_owned())
}
