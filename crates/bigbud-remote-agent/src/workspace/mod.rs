mod core;
pub mod names;

#[cfg(unix)]
pub(crate) use core::ensure_space;
#[cfg(unix)]
pub(crate) use core::lock_exclusive_within;
#[cfg(windows)]
pub use core::scoped;
pub use core::{
    ContentMatch, DirectoryEntry, EntryKind, FULL_READ_LEASE_IDLE, FULL_READ_PART_BYTES,
    FULL_READ_REHASH_MAX_BYTES, FullReadLeases, FullReadPart, FullReadRequest,
    MAX_DIRECTORY_ENTRIES, MAX_FULL_READ_LEASES, MAX_SEARCH_FILES, MAX_SEARCH_RESULTS,
    MAX_TEXT_PREVIEW_BYTES, MAX_WRITE_BYTES, PATCH_MAX_BYTES, PATCH_MAX_EDITS, PatchBinding,
    PatchEdit, ReadFileResult, WorkspaceError, WorkspaceRoot, content_sha256,
};
#[cfg(unix)]
pub use core::{
    MAX_PATCH_UPLOADS, PATCH_COMPOSE_STEP_BYTES, PATCH_SPACE_MARGIN, PATCH_UPLOAD_IDLE,
    PatchProgress, PatchState, PatchUploads,
};
#[cfg(unix)]
pub use core::{WriteAccess, scoped};
