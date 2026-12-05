use std::fs::File;
use std::os::fd::AsRawFd;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::transfer::MAX_TRANSFER_ENTRIES;
use crate::workspace::{WorkspaceError, WorkspaceRoot};

use super::{TransferStage, join_path, verify_private_directory};

const TREE_STAGE_PREFIX: &[u8] = b".bigbud-xfer-";
/// A sweep never waits on a stage lock: a stage held by another live agent is skipped at once.
const SWEEP_LOCK_WAIT: Duration = Duration::ZERO;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TransferSweepSummary {
    pub removed_stages: u32,
    pub removed_bytes: u64,
}

impl TransferSweepSummary {
    fn add(&mut self, bytes: u64) {
        self.removed_stages = self.removed_stages.saturating_add(1);
        self.removed_bytes = self.removed_bytes.saturating_add(bytes);
    }
}

impl TransferStage {
    /// Sweeps old tree stages in one already-confined workspace destination.
    pub fn sweep_destination(
        workspace: &WorkspaceRoot,
        destination: &[u8],
        older_than: u64,
        keep: &[[u8; 16]],
    ) -> Result<TransferSweepSummary, WorkspaceError> {
        let parent = workspace.open_directory_bytes(destination)?;
        sweep_children(
            workspace,
            &parent,
            destination,
            TREE_STAGE_PREFIX,
            true,
            older_than,
            keep,
        )
    }

    /// Sweeps terminal transfer scopes below the private home transfers root.
    pub fn sweep_terminal_all(
        older_than: u64,
        keep: &[[u8; 16]],
    ) -> Result<TransferSweepSummary, WorkspaceError> {
        let Some(home) = std::env::var_os("HOME") else {
            return Ok(TransferSweepSummary::default());
        };
        let workspace = WorkspaceRoot::open(home).map_err(|_| {
            WorkspaceError::InvalidPath("could not open transfer home for sweep".to_owned())
        })?;
        let transfers = match workspace.open_directory_bytes(b".bigbud/transfers") {
            Ok(directory) => directory,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(TransferSweepSummary::default());
            }
            Err(error) => return Err(error),
        };
        verify_private_directory(&transfers)?;
        let scopes = super::read_dir::read_names(&transfers).map_err(WorkspaceError::Io)?;
        let mut removed = TransferSweepSummary::default();
        for scope in scopes {
            let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
            // SAFETY: transfers is an open directory, name is valid and stat is writable.
            if unsafe {
                libc::fstatat(
                    transfers.as_raw_fd(),
                    scope.as_ptr(),
                    &mut stat,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            } < 0
                || stat.st_mode & libc::S_IFMT != libc::S_IFDIR
            {
                continue;
            }
            let scope_path = join_path(b".bigbud/transfers", scope.to_bytes());
            let scope_directory = match workspace.open_directory_bytes(&scope_path) {
                Ok(directory) => directory,
                Err(_) => continue,
            };
            if verify_private_directory(&scope_directory).is_err() {
                continue;
            }
            let scope_result = sweep_children(
                &workspace,
                &scope_directory,
                &scope_path,
                b"",
                false,
                older_than,
                keep,
            )?;
            removed.removed_stages = removed
                .removed_stages
                .saturating_add(scope_result.removed_stages);
            removed.removed_bytes = removed
                .removed_bytes
                .saturating_add(scope_result.removed_bytes);
        }
        Ok(removed)
    }

    /// Sweeps transfer stages throughout a workspace without descending through symlinks.
    pub fn sweep_workspace(
        workspace: &WorkspaceRoot,
        older_than: u64,
        keep: &[[u8; 16]],
    ) -> Result<TransferSweepSummary, WorkspaceError> {
        let root = workspace.open_directory_bytes(b"")?;
        let mut remaining_entries = MAX_TRANSFER_ENTRIES;
        sweep_workspace_tree(
            workspace,
            &root,
            b"",
            0,
            &mut remaining_entries,
            older_than,
            keep,
        )
    }

    /// Sweeps old terminal stages for the one validated placement scope.
    pub fn sweep_terminal_scope(
        scope: &[u8],
        older_than: u64,
        keep: &[[u8; 16]],
    ) -> Result<TransferSweepSummary, WorkspaceError> {
        let Some(home) = std::env::var_os("HOME") else {
            return Ok(TransferSweepSummary::default());
        };
        let workspace = WorkspaceRoot::open(home).map_err(|error| {
            WorkspaceError::InvalidPath(format!("could not open transfer home: {error}"))
        })?;
        let root = join_path(b".bigbud/transfers", scope);
        let directory = match workspace.open_directory_bytes(&root) {
            Ok(directory) => directory,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(TransferSweepSummary::default());
            }
            Err(error) => return Err(error),
        };
        verify_private_directory(&directory)?;
        sweep_children(&workspace, &directory, &root, b"", false, older_than, keep)
    }
}

fn sweep_children(
    workspace: &WorkspaceRoot,
    parent: &File,
    parent_path: &[u8],
    prefix: &[u8],
    tree: bool,
    older_than: u64,
    keep: &[[u8; 16]],
) -> Result<TransferSweepSummary, WorkspaceError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| WorkspaceError::Io(std::io::Error::other(error)))?
        .as_secs();
    let names = super::read_dir::read_names(parent).map_err(WorkspaceError::Io)?;
    let mut removed = TransferSweepSummary::default();
    for name in names {
        let bytes = name.to_bytes();
        let Some(id_bytes) = bytes.strip_prefix(prefix) else {
            continue;
        };
        let Some(id) = decode_id(id_bytes) else {
            continue;
        };
        if keep.iter().any(|active| active == &id) {
            continue;
        }
        let stage = match TransferStage::open_named(
            workspace,
            parent_path,
            bytes,
            id,
            tree,
            SWEEP_LOCK_WAIT,
        ) {
            Ok(stage) => stage,
            Err(_) => continue,
        };
        if now.saturating_sub(stage.created_at_unix_secs()) < older_than {
            continue;
        }
        if let Ok(bytes) = stage.remove_with_bytes() {
            removed.add(bytes);
        }
    }
    Ok(removed)
}

fn sweep_workspace_tree(
    workspace: &WorkspaceRoot,
    directory: &File,
    relative_path: &[u8],
    depth: usize,
    remaining_entries: &mut usize,
    older_than: u64,
    keep: &[[u8; 16]],
) -> Result<TransferSweepSummary, WorkspaceError> {
    if depth > 128 {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| WorkspaceError::Io(std::io::Error::other(error)))?
        .as_secs();
    let names = super::read_dir::read_names(directory).map_err(WorkspaceError::Io)?;
    let mut removed = TransferSweepSummary::default();
    for name in names {
        if *remaining_entries == 0 {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        *remaining_entries -= 1;
        let name_bytes = name.to_bytes();
        let child_path = join_path(relative_path, name_bytes);
        if let Some(id_bytes) = name_bytes.strip_prefix(TREE_STAGE_PREFIX) {
            if let Some(id) = decode_id(id_bytes)
                && !keep.iter().any(|active| active == &id)
                && let Ok(stage) = TransferStage::open_named(
                    workspace,
                    relative_path,
                    name_bytes,
                    id,
                    true,
                    SWEEP_LOCK_WAIT,
                )
                && now.saturating_sub(stage.created_at_unix_secs()) >= older_than
                && let Ok(bytes) = stage.remove_with_bytes()
            {
                removed.add(bytes);
            }
            continue;
        }
        let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
        // SAFETY: directory is open, name is NUL terminated, and stat is writable.
        if unsafe {
            libc::fstatat(
                directory.as_raw_fd(),
                name.as_ptr(),
                &mut stat,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            continue;
        }
        if stat.st_mode & libc::S_IFMT != libc::S_IFDIR {
            continue;
        }
        let Ok(child) = workspace.open_directory_bytes(&child_path) else {
            continue;
        };
        let nested = sweep_workspace_tree(
            workspace,
            &child,
            &child_path,
            depth + 1,
            remaining_entries,
            older_than,
            keep,
        )?;
        removed.removed_stages = removed.removed_stages.saturating_add(nested.removed_stages);
        removed.removed_bytes = removed.removed_bytes.saturating_add(nested.removed_bytes);
    }
    Ok(removed)
}

fn decode_id(bytes: &[u8]) -> Option<[u8; 16]> {
    if bytes.len() != 32 {
        return None;
    }
    let mut output = [0u8; 16];
    for (index, pair) in bytes.chunks_exact(2).enumerate() {
        let high = hex_nibble(*pair.first()?)?;
        let low = hex_nibble(*pair.get(1)?)?;
        let byte = high.checked_mul(16)?.checked_add(low)?;
        *output.get_mut(index)? = byte;
    }
    Some(output)
}

fn hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}
