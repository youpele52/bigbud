#[cfg(unix)]
#[path = "access.rs"]
mod access;
#[path = "directory.rs"]
mod directory;
#[path = "entries.rs"]
mod entries;
#[cfg(unix)]
#[path = "entries.unix.rs"]
mod entries_unix;
#[path = "files.rs"]
mod files;
#[path = "files.create.rs"]
mod files_create;
#[path = "files.full_read.rs"]
mod files_full_read;
#[path = "files.full_read.version.rs"]
mod files_full_read_version;
#[cfg(unix)]
#[path = "files.inplace.rs"]
mod files_inplace;
#[cfg(unix)]
#[path = "files.lock.rs"]
mod files_lock;
#[cfg(unix)]
#[path = "files.patch.rs"]
mod files_patch;
#[cfg(unix)]
#[path = "files.patch.commit.rs"]
mod files_patch_commit;
#[cfg(unix)]
#[path = "files.patch.compose.rs"]
mod files_patch_compose;
#[cfg(unix)]
#[path = "files.patch.disk.rs"]
mod files_patch_disk;
#[path = "files.patch.plan.rs"]
mod files_patch_plan;
#[cfg(unix)]
#[path = "files.seams.rs"]
mod files_seams;
#[cfg(unix)]
#[path = "files.target.rs"]
mod files_target;
#[cfg(unix)]
#[path = "files.write.rs"]
mod files_write;
#[path = "path.rs"]
mod path;
#[cfg(unix)]
#[path = "path.transfer.rs"]
mod path_transfer;
#[cfg(unix)]
#[path = "scoped.rs"]
pub mod scoped;
#[cfg(windows)]
#[path = "scoped.windows.rs"]
pub mod scoped;
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
#[path = "scoped.receipt.proof.rs"]
pub(crate) mod scoped_receipt_proof;
#[cfg(any(windows, test))]
#[path = "scoped.windows.names.rs"]
pub(crate) mod scoped_windows_names;
#[path = "search.rs"]
mod search;
#[path = "transfer_visibility.rs"]
mod transfer_visibility;

#[cfg(test)]
#[path = "entries.tests.rs"]
mod entries_tests;
#[cfg(test)]
#[path = "files.full_read.tests.rs"]
mod full_read_tests;
#[cfg(test)]
#[path = "files.lock.tests.rs"]
mod lock_tests;
#[cfg(all(test, unix))]
#[path = "files.patch.commit.tests.rs"]
mod patch_commit_tests;
#[cfg(all(test, unix))]
#[path = "files.patch.sweep.tests.rs"]
mod patch_sweep_tests;
#[cfg(all(test, unix))]
#[path = "files.patch.tests.rs"]
mod patch_tests;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
#[cfg(all(test, unix))]
#[path = "transfer_visibility.tests.rs"]
mod transfer_visibility_tests;
#[cfg(test)]
#[path = "files.tests.support.rs"]
mod write_test_support;
#[cfg(test)]
#[path = "files.write.tests.rs"]
mod write_tests;

use std::io;

#[cfg(unix)]
pub use access::WriteAccess;
pub use directory::DirectoryEntry;
pub use entries::EntryKind;
pub use files::{ReadFileResult, content_sha256};
pub use files_full_read::{
    FULL_READ_LEASE_IDLE, FULL_READ_PART_BYTES, FullReadLeases, FullReadPart, FullReadRequest,
    MAX_FULL_READ_LEASES,
};
pub use files_full_read_version::FULL_READ_REHASH_MAX_BYTES;
#[cfg(unix)]
pub(crate) use files_lock::lock_exclusive_within;
#[cfg(unix)]
pub use files_patch::{
    MAX_PATCH_UPLOADS, PATCH_SPACE_MARGIN, PATCH_UPLOAD_IDLE, PatchProgress, PatchState,
    PatchUploads,
};
#[cfg(unix)]
pub use files_patch_compose::PATCH_COMPOSE_STEP_BYTES;
#[cfg(unix)]
pub(crate) use files_patch_disk::ensure_space;
pub use files_patch_plan::{PATCH_MAX_BYTES, PATCH_MAX_EDITS, PatchBinding, PatchEdit};
pub use path::WorkspaceRoot;
pub use search::ContentMatch;

pub const MAX_TEXT_PREVIEW_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_DIRECTORY_ENTRIES: usize = 10_000;
pub const MAX_SEARCH_RESULTS: usize = 1_000;
pub const MAX_SEARCH_FILES: usize = 50_000;
pub const MAX_WRITE_BYTES: usize = 512 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum WorkspaceError {
    #[error("workspace root is not a directory")]
    RootNotDirectory,
    #[error("workspace path is invalid: {0}")]
    InvalidPath(String),
    #[error("workspace path escapes the configured root")]
    OutsideRoot,
    #[error("workspace path contains a symlink component")]
    SymlinkComponent,
    #[error("workspace path was not found: {0}")]
    NotFound(String),
    #[error("workspace path is not a directory")]
    NotDirectory,
    #[error("workspace path is not a regular file")]
    NotRegularFile,
    #[error("workspace directory has more than {MAX_DIRECTORY_ENTRIES} entries")]
    DirectoryLimitExceeded,
    #[error("workspace write exceeds the configured {MAX_WRITE_BYTES} byte limit")]
    WriteLimitExceeded,
    #[error("workspace file changed since it was read")]
    WriteConflict {
        expected: String,
        actual: Option<String>,
    },
    #[error("timed out waiting for another workspace write in the same directory")]
    WriteLockTimeout,
    /// The host refuses this identity write access to the file (E4a); nothing was written.
    #[error("You don't have permission to change this file.")]
    FileNotWritable,
    #[error("written bytes did not read back as requested; the target was not replaced")]
    WriteVerificationFailed,
    /// The write may have partly changed the file (an in-place write failed after truncation).
    #[error("workspace write outcome is unknown: {0}")]
    UnknownOutcome(#[source] Box<WorkspaceError>),
    #[error("workspace file already exists")]
    AlreadyExists,
    #[error("create-only writes cannot carry an expected hash")]
    ConditionalCreate,
    #[error("workspace search query cannot be empty")]
    EmptySearchQuery,
    #[error("workspace search exceeded the configured file limit")]
    SearchLimitExceeded,
    #[error("the workspace root itself cannot be created or deleted")]
    RootEntry,
    #[error("workspace entry is not the kind that was confirmed; nothing was deleted")]
    KindMismatch,
    #[error("folder is too large or too deep to delete here; nothing was deleted")]
    DeleteLimitExceeded,
    #[error("folder contains another mounted file system; nothing was deleted")]
    DeleteCrossesMount,
    /// E4b: the file changed while a full read was under way; start the read again.
    #[error("workspace file changed while it was being read")]
    FileChanged,
    /// E4b: no open full read matches this lease, path and offset; start the read again.
    #[error("workspace full read lease is unknown or out of order")]
    ReadLeaseUnknown,
    /// E4b: the lease was dropped for room or after idling; not a change to the file.
    #[error("workspace full read lease was dropped: too many reads at once, or it idled")]
    ReadLeaseEvicted,
    /// E4c: the folder's filesystem can't hold the staged save; nothing was staged.
    #[error("not enough free space on the host to stage this save ({needed} bytes needed)")]
    InsufficientSpace { needed: u64 },
    /// E4c: no upload with this id (expired, dropped for room, or another agent's).
    #[error("the save's upload is no longer held; start it again")]
    UploadUnknown,
    /// E4c: a part started past the inserted bytes the agent holds.
    #[error("the save's upload part is out of order; the agent holds {received} bytes")]
    UploadOutOfOrder { received: u64 },
    /// E4c: the declared edits are malformed.
    #[error("the save's edits are invalid: {0}")]
    PatchInvalid(String),
    /// E4c: the edits applied to the base don't produce the declared result.
    #[error("the save's edits don't produce the declared result; nothing was written")]
    PatchMismatch,
    #[error("transfer exceeds the configured item or byte limit")]
    TransferLimitExceeded,
    #[error("workspace I/O failed: {0}")]
    Io(#[source] io::Error),
}

pub(super) fn map_io(error: io::Error) -> WorkspaceError {
    WorkspaceError::Io(error)
}

pub(super) fn metadata_modified_unix_ms(
    metadata: &std::fs::Metadata,
) -> Result<u64, WorkspaceError> {
    let modified = metadata.modified().map_err(map_io)?;
    let Ok(duration) = modified.duration_since(std::time::UNIX_EPOCH) else {
        return Ok(0);
    };
    Ok(duration.as_millis().min(u128::from(u64::MAX)) as u64)
}

impl bigbud_workspace_watch::WorkspaceWatchHost for WorkspaceRoot {
    fn canonical_root(&self) -> &std::path::Path {
        self.root()
    }

    fn resolve_directory(
        &self,
        relative_path: &str,
    ) -> Result<std::path::PathBuf, bigbud_workspace_watch::WorkspaceWatchHostError> {
        WorkspaceRoot::resolve_directory(self, relative_path).map_err(|error| {
            bigbud_workspace_watch::WorkspaceWatchHostError::new(error.to_string())
        })
    }

    fn relative_path(
        &self,
        path: &std::path::Path,
    ) -> Result<String, bigbud_workspace_watch::WorkspaceWatchHostError> {
        WorkspaceRoot::relative_path(self, path).map_err(|error| {
            bigbud_workspace_watch::WorkspaceWatchHostError::new(error.to_string())
        })
    }

    fn list_directory(
        &self,
        relative_path: &str,
    ) -> Result<
        Vec<bigbud_workspace_watch::WorkspaceWatchEntry>,
        bigbud_workspace_watch::WorkspaceWatchHostError,
    > {
        self.list_directory_for_watch(relative_path)
            .map(|entries| {
                entries
                    .into_iter()
                    .map(|entry| bigbud_workspace_watch::WorkspaceWatchEntry {
                        path: entry.path,
                        is_directory: entry.is_directory,
                        is_file: entry.is_file,
                        size_bytes: entry.size_bytes,
                        modified_unix_ms: entry.modified_unix_ms,
                    })
                    .collect()
            })
            .map_err(|error| {
                bigbud_workspace_watch::WorkspaceWatchHostError::new(error.to_string())
            })
    }
}
