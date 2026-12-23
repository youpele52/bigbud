//! E4c patch saves: the binding a client declares, its validation, the segments that build the
//! result, and upload ids bound to the binding.
//!
//! A patch is a list of ordered, non-overlapping edits against the base file. Each edit
//! replaces `delete_length` base bytes at `offset` with `insert_length` inserted bytes; the
//! inserted bytes of every edit, concatenated in order, are uploaded separately in parts. The
//! result is therefore: base up to the first edit, its inserted bytes, base after its deleted
//! range up to the next edit, and so on, then the rest of the base.

#[cfg(unix)]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(unix)]
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use sha2::{Digest, Sha256};

use super::WorkspaceError;

/// The largest base or result a patch save handles (decision 1: the agent's cap).
pub const PATCH_MAX_BYTES: u64 = 1024 * 1024 * 1024;
/// The most edits one patch may carry. A common prefix/suffix diff sends one.
pub const PATCH_MAX_EDITS: usize = 1024;

/// One edit, in base coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PatchEdit {
    pub offset: u64,
    pub delete_length: u64,
    pub insert_length: u64,
}

/// What a patch save is bound to: the file, the base it read and the result it must produce.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchBinding {
    pub path: String,
    pub base_sha256: String,
    pub base_size: u64,
    pub result_sha256: String,
    pub result_size: u64,
    pub edits: Vec<PatchEdit>,
}

/// Where one stretch of the result comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg(unix)]
pub(super) enum Source {
    /// Copied from the base (and hashed as part of it).
    Base,
    /// A deleted base range: hashed as part of the base, never written.
    BaseDeleted,
    /// Copied from the uploaded inserted bytes.
    Inserted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg(unix)]
pub(super) struct Segment {
    pub(super) source: Source,
    pub(super) start: u64,
    pub(super) length: u64,
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl PatchBinding {
    /// Checks the binding and returns the total of inserted bytes.
    pub fn validate(&self) -> Result<u64, WorkspaceError> {
        let invalid = |detail: &str| WorkspaceError::PatchInvalid(detail.to_owned());
        if !is_sha256_hex(&self.base_sha256) || !is_sha256_hex(&self.result_sha256) {
            return Err(invalid("hashes must be lowercase hex SHA-256"));
        }
        if self.base_size > PATCH_MAX_BYTES || self.result_size > PATCH_MAX_BYTES {
            return Err(WorkspaceError::WriteLimitExceeded);
        }
        if self.edits.len() > PATCH_MAX_EDITS {
            return Err(invalid("too many edits"));
        }
        let (mut end, mut deleted, mut inserted) = (0u64, 0u64, 0u64);
        for edit in &self.edits {
            let edit_end = edit
                .offset
                .checked_add(edit.delete_length)
                .ok_or_else(|| invalid("edit range overflows"))?;
            if edit.offset < end || edit_end > self.base_size {
                return Err(invalid("edits must be ordered, apart and inside the base"));
            }
            if edit.delete_length == 0 && edit.insert_length == 0 {
                return Err(invalid("an edit must change something"));
            }
            end = edit_end;
            deleted += edit.delete_length;
            inserted = inserted
                .checked_add(edit.insert_length)
                .ok_or_else(|| invalid("inserted bytes overflow"))?;
        }
        if (self.base_size - deleted).checked_add(inserted) != Some(self.result_size) {
            return Err(invalid("the edits don't produce the declared result size"));
        }
        Ok(inserted)
    }
}

#[cfg(unix)]
impl PatchBinding {
    /// The stretches that build the result, in order (empty ones left out).
    pub(super) fn segments(&self) -> Vec<Segment> {
        let mut segments = Vec::with_capacity(self.edits.len() * 3 + 1);
        let mut push = |source, start, length| {
            if length > 0 {
                segments.push(Segment {
                    source,
                    start,
                    length,
                });
            }
        };
        let (mut base, mut inserted) = (0u64, 0u64);
        for edit in &self.edits {
            push(Source::Base, base, edit.offset - base);
            push(Source::BaseDeleted, edit.offset, edit.delete_length);
            push(Source::Inserted, inserted, edit.insert_length);
            base = edit.offset + edit.delete_length;
            inserted += edit.insert_length;
        }
        push(Source::Base, base, self.base_size - base);
        segments
    }

    /// 16 hex digits naming this exact binding.
    fn digest(&self) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.path.as_bytes());
        hasher.update([0]);
        hasher.update(self.base_sha256.as_bytes());
        hasher.update(self.base_size.to_be_bytes());
        hasher.update(self.result_sha256.as_bytes());
        hasher.update(self.result_size.to_be_bytes());
        for edit in &self.edits {
            hasher.update(edit.offset.to_be_bytes());
            hasher.update(edit.delete_length.to_be_bytes());
            hasher.update(edit.insert_length.to_be_bytes());
        }
        hex(hasher.finalize().get(..8).unwrap_or_default())
    }

    /// A fresh upload id: 16 hex digits that are new to this host, then the binding's digest.
    pub(super) fn new_upload_id(&self) -> String {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let mut hasher = Sha256::new();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos());
        hasher.update(now.to_be_bytes());
        hasher.update(std::process::id().to_be_bytes());
        hasher.update(COUNTER.fetch_add(1, Ordering::Relaxed).to_be_bytes());
        hasher.update(self.digest().as_bytes());
        format!(
            "{}{}",
            hex(hasher.finalize().get(..8).unwrap_or_default()),
            self.digest()
        )
    }

    /// Whether `upload_id` was issued for this binding (so its staged bytes belong to it).
    pub(super) fn owns_upload_id(&self, upload_id: &str) -> bool {
        is_upload_id(upload_id) && upload_id.get(16..) == Some(self.digest().as_str())
    }
}

/// 32 lowercase hex digits.
#[cfg(unix)]
pub(super) fn is_upload_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[cfg(unix)]
pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Staged file names beside the target (the reserved `.bigbud-` prefix is never editable).
#[cfg(unix)]
pub(super) fn staged_names(upload_id: &str) -> (String, String) {
    (
        format!("{UPLOAD_PREFIX}{upload_id}.payload"),
        format!("{UPLOAD_PREFIX}{upload_id}.stage"),
    )
}

#[cfg(unix)]
pub(super) const UPLOAD_PREFIX: &str = ".bigbud-upload-";
