//! E4c patch saves on Unix: resumable uploads of inserted bytes, staged beside the target.
//!
//! `begin` checks the target and the free space, then creates `.bigbud-upload-<id>.payload`
//! in the target's folder. Parts append to it at the offset the client names (any offset up to
//! what is held, so a part whose acknowledgement was lost can simply be sent again). `compose`
//! builds `.bigbud-upload-<id>.stage` from the base and the payload in bounded steps
//! (`files.patch.compose.rs`), and `commit` applies the D13 checks and publishes it
//! (`files.patch.commit.rs`). The payload outlives a dropped connection and an agent restart:
//! a `begin` naming the upload id re-attaches to it when the binding matches. Uploads that
//! idle past [`PATCH_UPLOAD_IDLE`] are removed with their files, and a fresh `begin` removes
//! stale staged files that an ended agent left in the same folder.

use std::collections::HashMap;
use std::ffi::CString;
use std::fs::File;
use std::os::fd::AsRawFd;
use std::os::unix::fs::FileExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::access::file_writable_at;
use super::files_patch_compose::Compose;
pub(super) use super::files_patch_disk::create_exclusive;
use super::files_patch_disk::{
    c_name, ensure_space, open_parent, remember_folder, reopen_payload, sweep_recent_patch_folders,
    sweep_stale,
};
use super::files_patch_plan::{PatchBinding, staged_names};
use super::files_target::stat_target_at;
use super::path::validate_editable_path;
use super::{WorkspaceError, WorkspaceRoot, map_io};

/// Concurrent uploads one session keeps; the least recently used is dropped past it.
pub const MAX_PATCH_UPLOADS: usize = 8;
/// An upload untouched this long is removed with its staged files.
pub const PATCH_UPLOAD_IDLE: Duration = Duration::from_secs(10 * 60);
/// Free space kept on top of the staged files: a save never fills the disk.
pub const PATCH_SPACE_MARGIN: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PatchState {
    Uploading = 1,
    Composing = 2,
    Composed = 3,
    Committed = 4,
    Aborted = 5,
}

/// Where an upload stands; `committed` is set once the result is on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchProgress {
    pub upload_id: String,
    pub state: PatchState,
    pub received: u64,
    pub composed: u64,
    pub in_place: bool,
    /// Committed: the SHA-256 of the bytes now on disk.
    pub result_sha256: Option<String>,
}

pub(super) struct Upload {
    pub(super) root: PathBuf,
    pub(super) relative: PathBuf,
    pub(super) binding: PatchBinding,
    pub(super) inserted_total: u64,
    pub(super) parent: File,
    pub(super) target_name: CString,
    pub(super) payload_name: CString,
    pub(super) stage_name: CString,
    /// Closed once the upload is committed or aborted.
    pub(super) payload: Option<File>,
    pub(super) received: u64,
    pub(super) compose: Option<Compose>,
    pub(super) state: PatchState,
    pub(super) in_place: bool,
    last_used: Instant,
}

/// The session's patch uploads, keyed by upload id. A session's start and end sweep the
/// folders this agent recently staged in (review finding 12); its own staged files outlive it
/// for a re-attach and go once idle.
pub struct PatchUploads {
    uploads: HashMap<String, Upload>,
}

impl Default for PatchUploads {
    fn default() -> Self {
        sweep_recent_patch_folders(&[]);
        Self {
            uploads: HashMap::new(),
        }
    }
}

impl Drop for PatchUploads {
    fn drop(&mut self) {
        sweep_recent_patch_folders(&self.live_names());
    }
}

impl Upload {
    pub(super) fn progress(&self, upload_id: &str) -> PatchProgress {
        PatchProgress {
            upload_id: upload_id.to_owned(),
            state: self.state,
            received: self.received,
            composed: match self.state {
                PatchState::Composed | PatchState::Committed => self.binding.result_size,
                _ => self.compose.as_ref().map_or(0, Compose::composed),
            },
            in_place: self.in_place,
            result_sha256: (self.state == PatchState::Committed)
                .then(|| self.binding.result_sha256.clone()),
        }
    }

    /// Removes both staged files (missing ones are fine).
    pub(super) fn remove_staged(&mut self) {
        self.payload = None;
        self.compose = None;
        for name in [&self.payload_name, &self.stage_name] {
            // SAFETY: The directory descriptor and C string remain valid.
            unsafe { libc::unlinkat(self.parent.as_raw_fd(), name.as_ptr(), 0) };
        }
    }
}

impl PatchUploads {
    pub fn len(&self) -> usize {
        self.uploads.len()
    }

    pub fn is_empty(&self) -> bool {
        self.uploads.is_empty()
    }

    /// Opens an upload, or re-attaches to `resume` (its staged inserted bytes) when it was
    /// issued for this binding and its payload is still beside the target.
    pub fn begin(
        &mut self,
        workspace: &WorkspaceRoot,
        binding: PatchBinding,
        resume: Option<&str>,
        now: Instant,
    ) -> Result<PatchProgress, WorkspaceError> {
        self.expire(now);
        let inserted_total = binding.validate()?;
        if let Some(upload_id) = resume {
            if !binding.owns_upload_id(upload_id) {
                return Err(WorkspaceError::UploadUnknown);
            }
            if let Some(upload) = self.uploads.get_mut(upload_id)
                && upload.root == workspace.root()
                && upload.state != PatchState::Aborted
            {
                upload.last_used = now;
                return Ok(upload.progress(upload_id));
            }
        }
        let relative = validate_editable_path(&binding.path)?;
        let (parent, target_name) = open_parent(workspace, &relative, &binding)?;
        remember_folder(workspace.root(), &relative, &parent);
        if stat_target_at(&parent, &target_name)?.is_none() {
            return Err(WorkspaceError::WriteConflict {
                expected: binding.base_sha256.clone(),
                actual: None,
            });
        }
        if !file_writable_at(&parent, &target_name) {
            return Err(WorkspaceError::FileNotWritable);
        }
        let upload_id = match resume {
            Some(upload_id) => upload_id.to_owned(),
            None => binding.new_upload_id(),
        };
        let (payload_name, stage_name) = staged_names(&upload_id);
        let payload_name = c_name(&payload_name)?;
        let stage_name = c_name(&stage_name)?;
        let (payload, received) = if resume.is_some() {
            let payload = reopen_payload(&parent, &payload_name)?;
            let received = payload.metadata().map_err(map_io)?.len();
            (payload, received.min(inserted_total))
        } else {
            sweep_stale(workspace.root(), &relative, &parent, &self.live_names());
            ensure_space(&parent, binding.result_size + inserted_total)?;
            (create_exclusive(&parent, &payload_name)?, 0)
        };
        self.make_room();
        let upload = Upload {
            root: workspace.root().to_path_buf(),
            relative,
            binding,
            inserted_total,
            parent,
            target_name,
            payload_name,
            stage_name,
            payload: Some(payload),
            received,
            compose: None,
            state: PatchState::Uploading,
            in_place: false,
            last_used: now,
        };
        let progress = upload.progress(&upload_id);
        self.uploads.insert(upload_id, upload);
        Ok(progress)
    }

    /// Writes one part of the inserted bytes at `offset` (at most what is held).
    pub fn part(
        &mut self,
        workspace: &WorkspaceRoot,
        upload_id: &str,
        offset: u64,
        data: &[u8],
        now: Instant,
    ) -> Result<PatchProgress, WorkspaceError> {
        let upload = self.live(workspace, upload_id, now)?;
        if upload.state != PatchState::Uploading {
            return Err(WorkspaceError::PatchInvalid(
                "the upload is no longer taking parts".to_owned(),
            ));
        }
        if offset > upload.received {
            return Err(WorkspaceError::UploadOutOfOrder {
                received: upload.received,
            });
        }
        let end = offset
            .checked_add(data.len() as u64)
            .filter(|end| *end <= upload.inserted_total)
            .ok_or_else(|| WorkspaceError::PatchInvalid("part past the inserted bytes".into()))?;
        let payload = upload
            .payload
            .as_ref()
            .ok_or(WorkspaceError::UploadUnknown)?;
        if offset < upload.received {
            payload.set_len(offset).map_err(map_io)?;
        }
        upload.received = offset;
        payload.write_all_at(data, offset).map_err(map_io)?;
        upload.received = end;
        Ok(upload.progress(upload_id))
    }

    pub fn status(
        &mut self,
        workspace: &WorkspaceRoot,
        upload_id: &str,
        now: Instant,
    ) -> Result<PatchProgress, WorkspaceError> {
        Ok(self.live(workspace, upload_id, now)?.progress(upload_id))
    }

    /// Drops an upload and its staged files; an unknown or committed one is left as it is.
    pub fn abort(&mut self, workspace: &WorkspaceRoot, upload_id: &str) -> PatchProgress {
        match self.uploads.get_mut(upload_id) {
            Some(upload) if upload.root == workspace.root() => {
                if upload.state != PatchState::Committed {
                    upload.remove_staged();
                    upload.state = PatchState::Aborted;
                }
                upload.progress(upload_id)
            }
            _ => PatchProgress {
                upload_id: upload_id.to_owned(),
                state: PatchState::Aborted,
                received: 0,
                composed: 0,
                in_place: false,
                result_sha256: None,
            },
        }
    }

    /// The upload `upload_id` of this workspace, touched now.
    pub(super) fn live(
        &mut self,
        workspace: &WorkspaceRoot,
        upload_id: &str,
        now: Instant,
    ) -> Result<&mut Upload, WorkspaceError> {
        self.expire(now);
        match self.uploads.get_mut(upload_id) {
            Some(upload) if upload.root == workspace.root() => {
                upload.last_used = now;
                Ok(upload)
            }
            _ => Err(WorkspaceError::UploadUnknown),
        }
    }

    /// Forgets an upload whose staged files were removed (conflict, mismatch).
    pub(super) fn drop_upload(&mut self, upload_id: &str) {
        if let Some(mut upload) = self.uploads.remove(upload_id) {
            upload.remove_staged();
        }
    }

    fn live_names(&self) -> Vec<String> {
        self.uploads.keys().cloned().collect()
    }

    fn expire(&mut self, now: Instant) {
        let idle: Vec<String> = self
            .uploads
            .iter()
            .filter(|(_, upload)| {
                now.checked_duration_since(upload.last_used)
                    .is_some_and(|idle| idle >= PATCH_UPLOAD_IDLE)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            self.drop_upload(&id);
        }
    }

    fn make_room(&mut self) {
        while self.uploads.len() >= MAX_PATCH_UPLOADS {
            // Settled uploads go first, then the least recently used.
            let oldest = self
                .uploads
                .iter()
                .min_by_key(|(_, upload)| {
                    (
                        !matches!(upload.state, PatchState::Committed | PatchState::Aborted),
                        upload.last_used,
                    )
                })
                .map(|(id, _)| id.clone());
            let Some(id) = oldest else { break };
            self.drop_upload(&id);
        }
    }
}
