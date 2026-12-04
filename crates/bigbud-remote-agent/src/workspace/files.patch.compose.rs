//! E4c patch saves: building the staged result in bounded steps.
//!
//! The base is opened once (never through a symlink) when composing starts, and its version
//! (size, nanosecond mtime and ctime, device, inode) is checked before every step: a change
//! drops the staged result and refuses `FileChanged`. Every base byte, deleted ranges too, is
//! hashed as it is read, so the base's SHA-256 is known when the result is complete without
//! reading the file again; the result is hashed as it is written. Each step reads at most
//! [`PATCH_COMPOSE_STEP_BYTES`], so a session never waits long behind a large file.

use std::fs::File;
use std::os::unix::fs::FileExt;
use std::time::Instant;

use sha2::{Digest, Sha256};

use super::files_full_read_version::{
    FULL_READ_REHASH_MAX_BYTES, FileVersion, descriptor_sha256, read_at_full,
};
use super::files_patch::{PatchProgress, PatchState, PatchUploads, Upload, create_exclusive};
use super::files_patch_plan::{Segment, Source, hex};
use super::files_target::open_target_at;
use super::{WorkspaceError, WorkspaceRoot, map_io};

/// Bytes one compose step reads (base and inserted bytes together).
pub const PATCH_COMPOSE_STEP_BYTES: u64 = 16 * 1024 * 1024;
const BUFFER_BYTES: usize = 1024 * 1024;

pub(super) struct Compose {
    pub(super) base: File,
    pub(super) version: FileVersion,
    pub(super) stage: File,
    segments: Vec<Segment>,
    segment: usize,
    within: u64,
    composed: u64,
    base_hash: Sha256,
    result_hash: Sha256,
}

impl Compose {
    pub(super) fn composed(&self) -> u64 {
        self.composed
    }
}

impl PatchUploads {
    /// One bounded step of building the result. Steps continue until the state is `Composed`;
    /// the base's hash must then equal the binding's (otherwise a conflict, with the current
    /// hash) and the result's the declared one (otherwise `PatchMismatch`).
    pub fn compose(
        &mut self,
        workspace: &WorkspaceRoot,
        upload_id: &str,
        now: Instant,
    ) -> Result<PatchProgress, WorkspaceError> {
        let upload = self.live(workspace, upload_id, now)?;
        match upload.state {
            PatchState::Uploading if upload.received == upload.inserted_total => {
                if let Err(error) = start(upload) {
                    if matches!(error, WorkspaceError::WriteConflict { .. }) {
                        self.drop_upload(upload_id);
                    }
                    return Err(error);
                }
            }
            PatchState::Uploading => {
                return Err(WorkspaceError::UploadOutOfOrder {
                    received: upload.received,
                });
            }
            PatchState::Composing => {}
            _ => return Ok(upload.progress(upload_id)),
        }
        match step(upload) {
            Ok(()) => Ok(upload.progress(upload_id)),
            Err(error @ WorkspaceError::FileChanged) => {
                restart(upload);
                Err(error)
            }
            Err(error @ (WorkspaceError::WriteConflict { .. } | WorkspaceError::PatchMismatch)) => {
                self.drop_upload(upload_id);
                Err(error)
            }
            Err(error) => {
                restart(upload);
                Err(error)
            }
        }
    }
}

/// Opens the base and a fresh stage (replacing one an earlier agent left).
fn start(upload: &mut Upload) -> Result<(), WorkspaceError> {
    let Some((base, _)) = open_target_at(&upload.parent, &upload.target_name, libc::O_RDONLY)?
    else {
        return Err(WorkspaceError::WriteConflict {
            expected: upload.binding.base_sha256.clone(),
            actual: None,
        });
    };
    let version = FileVersion::of(&base.metadata().map_err(map_io)?)?;
    if version.size != upload.binding.base_size {
        // Another size than the client read: a conflict, named by hash when that is cheap.
        let actual = (version.size <= FULL_READ_REHASH_MAX_BYTES)
            .then(|| descriptor_sha256(&base, version.size).map(|hash| hex(&hash)))
            .transpose()?;
        return Err(WorkspaceError::WriteConflict {
            expected: upload.binding.base_sha256.clone(),
            actual,
        });
    }
    // SAFETY: The directory descriptor and C string remain valid.
    unsafe {
        libc::unlinkat(
            std::os::fd::AsRawFd::as_raw_fd(&upload.parent),
            upload.stage_name.as_ptr(),
            0,
        )
    };
    let stage = create_exclusive(&upload.parent, &upload.stage_name)?;
    upload.compose = Some(Compose {
        base,
        version,
        stage,
        segments: upload.binding.segments(),
        segment: 0,
        within: 0,
        composed: 0,
        base_hash: Sha256::new(),
        result_hash: Sha256::new(),
    });
    upload.state = PatchState::Composing;
    Ok(())
}

/// Drops the staged result; the next compose starts from the beginning.
fn restart(upload: &mut Upload) {
    upload.compose = None;
    upload.state = PatchState::Uploading;
    // SAFETY: The directory descriptor and C string remain valid.
    unsafe {
        libc::unlinkat(
            std::os::fd::AsRawFd::as_raw_fd(&upload.parent),
            upload.stage_name.as_ptr(),
            0,
        )
    };
}

fn step(upload: &mut Upload) -> Result<(), WorkspaceError> {
    let payload = upload
        .payload
        .as_ref()
        .ok_or(WorkspaceError::UploadUnknown)?;
    let compose = upload
        .compose
        .as_mut()
        .ok_or(WorkspaceError::UploadUnknown)?;
    if FileVersion::of(&compose.base.metadata().map_err(map_io)?)? != compose.version {
        return Err(WorkspaceError::FileChanged);
    }
    let mut buffer = vec![0u8; BUFFER_BYTES];
    let mut budget = PATCH_COMPOSE_STEP_BYTES;
    while budget > 0 {
        let Some(segment) = compose.segments.get(compose.segment).copied() else {
            break;
        };
        let remaining = segment.length - compose.within;
        let want = remaining.min(budget).min(BUFFER_BYTES as u64) as usize;
        let slice = buffer
            .get_mut(..want)
            .ok_or(WorkspaceError::WriteVerificationFailed)?;
        let source = match segment.source {
            Source::Inserted => payload,
            Source::Base | Source::BaseDeleted => &compose.base,
        };
        if read_at_full(source, slice, segment.start + compose.within)? != want {
            // The base shrank, or the payload lost bytes: either way this result is void.
            return Err(WorkspaceError::FileChanged);
        }
        if segment.source != Source::Inserted {
            compose.base_hash.update(&*slice);
        }
        if segment.source != Source::BaseDeleted {
            compose
                .stage
                .write_all_at(slice, compose.composed)
                .map_err(map_io)?;
            compose.result_hash.update(&*slice);
            compose.composed += want as u64;
        }
        compose.within += want as u64;
        budget -= want as u64;
        if compose.within == segment.length {
            compose.segment += 1;
            compose.within = 0;
        }
    }
    if compose.segment < compose.segments.len() {
        // Flush as we go so the final fsync before the commit stays short.
        compose.stage.sync_data().map_err(map_io)?;
        return Ok(());
    }
    finish(upload)
}

fn finish(upload: &mut Upload) -> Result<(), WorkspaceError> {
    let compose = upload
        .compose
        .as_mut()
        .ok_or(WorkspaceError::UploadUnknown)?;
    let base = hex(&std::mem::take(&mut compose.base_hash).finalize());
    if base != upload.binding.base_sha256 {
        return Err(WorkspaceError::WriteConflict {
            expected: upload.binding.base_sha256.clone(),
            actual: Some(base),
        });
    }
    let result = hex(&std::mem::take(&mut compose.result_hash).finalize());
    if result != upload.binding.result_sha256 || compose.composed != upload.binding.result_size {
        return Err(WorkspaceError::PatchMismatch);
    }
    compose.stage.sync_all().map_err(map_io)?;
    upload.state = PatchState::Composed;
    Ok(())
}
