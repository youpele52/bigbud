use std::ffi::CString;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::time::{SystemTime, UNIX_EPOCH};

#[path = "stage.basis.rs"]
mod basis;
#[cfg(test)]
#[path = "stage.delta.tests.rs"]
mod delta_tests;
#[path = "stage.file.rs"]
mod file;
#[path = "stage.metadata.rs"]
mod metadata;
#[path = "stage.part.rs"]
mod part;
#[path = "stage.paths.rs"]
mod paths;
pub use paths::ResolvedManifestPath;
#[path = "stage.publish.rs"]
mod publish;
#[path = "stage.read_dir.rs"]
mod read_dir;
#[path = "stage.remove.rs"]
mod remove;
#[path = "stage.sweep.rs"]
mod sweep;
pub use sweep::TransferSweepSummary;

use bigbud_transfer::{keep_link, validate_relative};

use crate::workspace::{WorkspaceError, WorkspaceRoot};

const MARKER_NAME: &[u8] = b"owner";
const TREE_NAME: &[u8] = b"tree";
const MARKER_VERSION: u8 = 1;

pub struct TransferStage {
    workspace: WorkspaceRoot,
    relative_root: Vec<u8>,
    tree_root: Vec<u8>,
    transfer_id: [u8; 16],
    created_at_unix_secs: u64,
}

impl TransferStage {
    /// Creates or safely reopens one transfer stage below its destination directory.
    pub fn open_or_create(
        workspace: &WorkspaceRoot,
        destination: &[u8],
        transfer_id: [u8; 16],
    ) -> Result<Self, WorkspaceError> {
        let stage_name = format!(".bigbud-xfer-{}", hex(&transfer_id)).into_bytes();
        Self::open_named(workspace, destination, &stage_name, transfer_id, true)
    }

    pub(super) fn open_named(
        workspace: &WorkspaceRoot,
        parent_path: &[u8],
        stage_name: &[u8],
        transfer_id: [u8; 16],
        create_tree_subdirectory: bool,
    ) -> Result<Self, WorkspaceError> {
        let parent = workspace.open_directory_bytes(parent_path)?;
        let stage_c = c_name(stage_name)?;
        // SAFETY: `parent` is a live directory descriptor and `stage_c` is NUL terminated.
        let created = unsafe { libc::mkdirat(parent.as_raw_fd(), stage_c.as_ptr(), 0o700) } == 0;
        if !created {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::EEXIST) {
                return Err(WorkspaceError::Io(error));
            }
        }
        let relative_root = join_path(parent_path, stage_name);
        let stage = workspace.open_directory_bytes(&relative_root)?;
        verify_private_directory(&stage)?;
        let created_at_unix_secs = if created {
            let now = now_unix_secs()?;
            write_marker(&stage, &transfer_id, now)?;
            now
        } else {
            read_marker(workspace, &relative_root, &transfer_id)?
        };
        let tree_root = if create_tree_subdirectory {
            let tree_name = c_name(TREE_NAME)?;
            // SAFETY: `stage` is a live directory descriptor and `tree_name` is NUL terminated.
            let tree_created =
                unsafe { libc::mkdirat(stage.as_raw_fd(), tree_name.as_ptr(), 0o700) } == 0;
            if !tree_created {
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::EEXIST) {
                    return Err(WorkspaceError::Io(error));
                }
            }
            join_path(&relative_root, TREE_NAME)
        } else {
            relative_root.clone()
        };
        let tree = workspace.open_directory_bytes(&tree_root)?;
        verify_private_directory(&tree)?;
        Ok(Self {
            workspace: workspace.clone(),
            relative_root,
            tree_root,
            transfer_id,
            created_at_unix_secs,
        })
    }

    pub fn transfer_id(&self) -> &[u8; 16] {
        &self.transfer_id
    }

    pub fn created_at_unix_secs(&self) -> u64 {
        self.created_at_unix_secs
    }

    pub fn relative_root(&self) -> &[u8] {
        &self.relative_root
    }

    pub(crate) fn workspace(&self) -> &WorkspaceRoot {
        &self.workspace
    }

    pub fn create_directory(&self, relative_path: &[u8]) -> Result<(), WorkspaceError> {
        validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let path = join_path(&self.tree_root, relative_path);
        let directory = self.workspace.open_or_create_directory_bytes(&path)?;
        verify_private_directory(&directory)
    }

    /// Creates a stage file exclusively; an existing entry is never replaced or followed.
    pub fn create_file(&self, relative_path: &[u8]) -> Result<File, WorkspaceError> {
        validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let Some((parent_path, name)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(String::new()));
        };
        let parent_relative = join_path(&self.tree_root, parent_path);
        let parent = self
            .workspace
            .open_or_create_directory_bytes(&parent_relative)?;
        verify_private_directory(&parent)?;
        let name = c_name(name)?;
        // SAFETY: `parent` is a live directory descriptor, `name` is NUL terminated, and flags
        // request a new non-followed regular file with close-on-exec.
        let descriptor = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if descriptor < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        // SAFETY: `openat` returned a valid descriptor, transferred to this File exactly once.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }

    /// Creates a relative symlink only when its lexical target remains in this transfer tree.
    pub fn create_symlink(
        &self,
        relative_path: &[u8],
        target: &[u8],
    ) -> Result<(), WorkspaceError> {
        validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        if !keep_link(relative_path, target) {
            return Err(WorkspaceError::InvalidPath(
                "unsafe transfer symlink target".to_owned(),
            ));
        }
        let Some((parent_path, name)) = split_parent(relative_path) else {
            return Err(WorkspaceError::InvalidPath(String::new()));
        };
        let parent = self
            .workspace
            .open_or_create_directory_bytes(&join_path(&self.tree_root, parent_path))?;
        verify_private_directory(&parent)?;
        let name = c_name(name)?;
        let target = c_name(target)?;
        // SAFETY: parent is an opened stage directory and both names are NUL terminated.
        if unsafe { libc::symlinkat(target.as_ptr(), parent.as_raw_fd(), name.as_ptr()) } < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        parent.sync_all().map_err(WorkspaceError::Io)
    }

    pub fn open_file(&self, relative_path: &[u8]) -> Result<File, WorkspaceError> {
        validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        self.workspace
            .open_file_bytes(&join_path(&self.tree_root, relative_path))
    }

    pub fn sync_stage(&self) -> Result<(), WorkspaceError> {
        self.workspace
            .open_directory_bytes(&self.relative_root)?
            .sync_all()
            .map_err(WorkspaceError::Io)
    }
}

fn write_marker(stage: &File, transfer_id: &[u8; 16], created: u64) -> Result<(), WorkspaceError> {
    let name = c_name(MARKER_NAME)?;
    // SAFETY: `stage` is a live directory descriptor, `name` is NUL terminated, and the flags
    // create a new marker without following a symlink.
    let descriptor = unsafe {
        libc::openat(
            stage.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if descriptor < 0 {
        return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
    }
    // SAFETY: `openat` returned a valid descriptor, transferred to this File exactly once.
    let mut file = unsafe { File::from_raw_fd(descriptor) };
    let mut marker = Vec::with_capacity(29);
    marker.push(MARKER_VERSION);
    marker.extend_from_slice(&effective_uid().to_be_bytes());
    marker.extend_from_slice(&created.to_be_bytes());
    marker.extend_from_slice(transfer_id);
    file.write_all(&marker).map_err(WorkspaceError::Io)?;
    file.sync_all().map_err(WorkspaceError::Io)?;
    stage.sync_all().map_err(WorkspaceError::Io)
}

fn read_marker(
    workspace: &WorkspaceRoot,
    relative_root: &[u8],
    transfer_id: &[u8; 16],
) -> Result<u64, WorkspaceError> {
    let marker_path = join_path(relative_root, MARKER_NAME);
    let marker = workspace.open_file_bytes(&marker_path)?;
    let metadata = marker.metadata().map_err(WorkspaceError::Io)?;
    if !metadata.is_file()
        || metadata.uid() != effective_uid()
        || metadata.nlink() != 1
        || metadata.mode() & 0o777 != 0o600
    {
        return Err(WorkspaceError::InvalidPath(
            "invalid transfer marker".to_owned(),
        ));
    }
    if metadata.len() != 29 {
        return Err(invalid_marker());
    }
    let mut bytes = Vec::with_capacity(29);
    marker
        .take(30)
        .read_to_end(&mut bytes)
        .map_err(WorkspaceError::Io)?;
    if bytes.len() != 29 || bytes.first() != Some(&MARKER_VERSION) {
        return Err(WorkspaceError::InvalidPath(
            "invalid transfer marker".to_owned(),
        ));
    }
    let mut offset = 1usize;
    let uid = read_u32(&bytes, &mut offset)?;
    let created = read_u64(&bytes, &mut offset)?;
    let stored_id = bytes.get(offset..).ok_or_else(invalid_marker)?;
    if uid != effective_uid() || stored_id != transfer_id.as_slice() {
        return Err(invalid_marker());
    }
    Ok(created)
}

pub(super) fn verify_private_directory(directory: &File) -> Result<(), WorkspaceError> {
    let metadata = directory.metadata().map_err(WorkspaceError::Io)?;
    if !metadata.is_dir() || metadata.uid() != effective_uid() || metadata.mode() & 0o777 != 0o700 {
        return Err(WorkspaceError::InvalidPath(
            "unsafe transfer directory".to_owned(),
        ));
    }
    Ok(())
}

fn effective_uid() -> u32 {
    // SAFETY: geteuid takes no arguments and has no memory-safety preconditions.
    unsafe { libc::geteuid() }
}

fn now_unix_secs() -> Result<u64, WorkspaceError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|error| WorkspaceError::Io(std::io::Error::other(error)))
}

fn read_u32(bytes: &[u8], offset: &mut usize) -> Result<u32, WorkspaceError> {
    let end = (*offset).checked_add(4).ok_or_else(invalid_marker)?;
    let value = bytes.get(*offset..end).ok_or_else(invalid_marker)?;
    *offset = end;
    let mut result = 0u32;
    for byte in value {
        result = (result << 8) | u32::from(*byte);
    }
    Ok(result)
}

fn read_u64(bytes: &[u8], offset: &mut usize) -> Result<u64, WorkspaceError> {
    let end = (*offset).checked_add(8).ok_or_else(invalid_marker)?;
    let value = bytes.get(*offset..end).ok_or_else(invalid_marker)?;
    *offset = end;
    let mut result = 0u64;
    for byte in value {
        result = (result << 8) | u64::from(*byte);
    }
    Ok(result)
}

fn c_name(name: &[u8]) -> Result<CString, WorkspaceError> {
    CString::new(name).map_err(|_| WorkspaceError::InvalidPath("invalid transfer name".to_owned()))
}

pub(super) fn join_path(parent: &[u8], name: &[u8]) -> Vec<u8> {
    if name.is_empty() {
        return parent.to_vec();
    }
    let separator = if parent.is_empty() { 0 } else { 1 };
    let mut joined = Vec::with_capacity(parent.len() + name.len() + separator);
    joined.extend_from_slice(parent);
    if !parent.is_empty() {
        joined.push(b'/');
    }
    joined.extend_from_slice(name);
    joined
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

pub(super) fn hex(bytes: &[u8]) -> String {
    fn nibble(value: u8) -> char {
        if value < 10 {
            char::from(b'0' + value)
        } else {
            char::from(b'a' + value - 10)
        }
    }
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(nibble(byte >> 4));
        output.push(nibble(byte & 0x0f));
    }
    output
}

fn invalid_marker() -> WorkspaceError {
    WorkspaceError::InvalidPath("invalid transfer marker".to_owned())
}
