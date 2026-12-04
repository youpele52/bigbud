//! E4c patch saves: the D13 commit of a composed result.
//!
//! Under the folder's write locks (the same as every other save): the target must still be
//! the very file the result was built from, unchanged (identity, size and nanosecond times;
//! files up to `FULL_READ_REHASH_MAX_BYTES` are also hashed again), and writable by this
//! identity. The composed result already matched the declared SHA-256 and was fsynced. It then
//! takes the target's group and permission bits and replaces the target by `renameat`, and the
//! folder is fsynced. A file a rename would change (hard-linked, another owner's, or a group
//! the stage can't take) is rewritten in place instead, as every other save does (D3): a
//! failure after its truncation is an unknown outcome.

use std::fs::File;
use std::os::fd::AsRawFd;
use std::time::Instant;

use super::access::file_writable_at;
use super::files_full_read_version::{
    FULL_READ_REHASH_MAX_BYTES, FileVersion, descriptor_sha256, read_at_full,
};
use super::files_lock::lock_for_write;
use super::files_patch::{PatchProgress, PatchState, PatchUploads, Upload};
use super::files_patch_plan::hex;
use super::files_seams::{Fault, before_commit, injected};
use super::files_target::{TargetStat, hash_target_at, open_target_at, stat_target_at};
use super::{WorkspaceError, WorkspaceRoot, map_io};

impl PatchUploads {
    /// Publishes a composed result. A conflict or a target that moved drops the upload; an
    /// error before publication keeps it composed so the commit can be asked again.
    pub fn commit(
        &mut self,
        workspace: &WorkspaceRoot,
        upload_id: &str,
        now: Instant,
    ) -> Result<PatchProgress, WorkspaceError> {
        let upload = self.live(workspace, upload_id, now)?;
        match upload.state {
            PatchState::Committed => return Ok(upload.progress(upload_id)),
            PatchState::Composed => {}
            _ => {
                return Err(WorkspaceError::PatchInvalid(
                    "the result isn't composed yet".to_owned(),
                ));
            }
        }
        match publish(upload) {
            Ok(in_place) => {
                upload.in_place = in_place;
                upload.state = PatchState::Committed;
                upload.remove_staged();
                Ok(upload.progress(upload_id))
            }
            Err(error @ WorkspaceError::WriteConflict { .. }) => {
                self.drop_upload(upload_id);
                Err(error)
            }
            Err(error @ WorkspaceError::UnknownOutcome(_)) => {
                // Nothing may run again on these staged files; the client reads back (D6).
                self.drop_upload(upload_id);
                Err(error)
            }
            Err(error) => Err(error),
        }
    }
}

/// Returns whether the result was written in place.
fn publish(upload: &Upload) -> Result<bool, WorkspaceError> {
    let compose = upload
        .compose
        .as_ref()
        .ok_or(WorkspaceError::UploadUnknown)?;
    let _lock = lock_for_write(&upload.parent, &upload.relative)?;
    let Some(target) = stat_target_at(&upload.parent, &upload.target_name)? else {
        return Err(conflict(upload, None));
    };
    if !file_writable_at(&upload.parent, &upload.target_name) {
        return Err(WorkspaceError::FileNotWritable);
    }
    let version = verified_base(upload, &compose.version)?;
    if target.requires_in_place() || !take_group(&compose.stage, &target)? {
        return rewrite_in_place(upload, &compose.stage, &version).map(|()| true);
    }
    // SAFETY: The stage owns a valid descriptor; mode has permission bits only.
    if unsafe { libc::fchmod(compose.stage.as_raw_fd(), target.mode) } < 0 {
        return Err(map_io(std::io::Error::last_os_error()));
    }
    compose.stage.sync_all().map_err(map_io)?;
    before_commit();
    // Narrow the check-to-rename window: the path must still name the verified file.
    if current_version(upload)? != Some(version) {
        return Err(conflict(upload, current_hash(upload)?));
    }
    // SAFETY: Both names are valid C strings relative to the live parent descriptor.
    let renamed = unsafe {
        libc::renameat(
            upload.parent.as_raw_fd(),
            upload.stage_name.as_ptr(),
            upload.parent.as_raw_fd(),
            upload.target_name.as_ptr(),
        )
    };
    if renamed < 0 {
        return Err(map_io(std::io::Error::last_os_error()));
    }
    // Published: a failed folder fsync leaves durability, not the outcome, in doubt.
    upload
        .parent
        .sync_all()
        .map_err(|error| WorkspaceError::UnknownOutcome(Box::new(map_io(error))))?;
    Ok(false)
}

fn conflict(upload: &Upload, actual: Option<String>) -> WorkspaceError {
    WorkspaceError::WriteConflict {
        expected: upload.binding.base_sha256.clone(),
        actual,
    }
}

fn current_hash(upload: &Upload) -> Result<Option<String>, WorkspaceError> {
    Ok(hash_target_at(&upload.parent, &upload.target_name)?.map(|(hash, _)| hash))
}

/// The version of whatever the target path names now (never following a symlink).
fn current_version(upload: &Upload) -> Result<Option<FileVersion>, WorkspaceError> {
    let Some((file, _)) = open_target_at(&upload.parent, &upload.target_name, libc::O_RDONLY)?
    else {
        return Ok(None);
    };
    FileVersion::of(&file.metadata().map_err(map_io)?).map(Some)
}

/// D13 (b): the target still holds the base. Unchanged since composing (identity, size and
/// nanosecond times) settles it, with a second hash for small files; any other version (a
/// `chmod` or `touch`, a same-content rewrite) is settled by hashing it. Returns the version
/// that was verified, for the check just before the rename.
fn verified_base(upload: &Upload, composed: &FileVersion) -> Result<FileVersion, WorkspaceError> {
    let Some(version) = current_version(upload)? else {
        return Err(conflict(upload, None));
    };
    if version == *composed && version.size > FULL_READ_REHASH_MAX_BYTES {
        return Ok(version);
    }
    let current = current_hash(upload)?;
    if current.as_deref() != Some(upload.binding.base_sha256.as_str()) {
        return Err(conflict(upload, current));
    }
    // Hashed through a fresh descriptor: the path must not have moved meanwhile.
    if current_version(upload)? != Some(version) {
        return Err(conflict(upload, current_hash(upload)?));
    }
    Ok(version)
}

/// Gives the stage the target's group; `false` when the host refuses (`EPERM`).
fn take_group(stage: &File, target: &TargetStat) -> Result<bool, WorkspaceError> {
    if super::files_target::fstat_file(stage)?.st_gid == target.group() {
        return Ok(true);
    }
    let refused = match injected(Fault::TemporaryChown) {
        Some(error) => Some(error),
        // SAFETY: The stage owns a valid descriptor; uid -1 leaves the owner unchanged.
        None if unsafe { libc::fchown(stage.as_raw_fd(), libc::uid_t::MAX, target.group()) }
            < 0 =>
        {
            Some(std::io::Error::last_os_error())
        }
        None => None,
    };
    match refused {
        Some(error) if error.raw_os_error() == Some(libc::EPERM) => Ok(false),
        Some(error) => Err(map_io(error)),
        None => Ok(true),
    }
}

/// Truncates the target and copies the stage into the same inode, then confirms the bytes.
fn rewrite_in_place(
    upload: &Upload,
    stage: &File,
    version: &FileVersion,
) -> Result<(), WorkspaceError> {
    before_commit();
    let Some((file, _)) = open_target_at(&upload.parent, &upload.target_name, libc::O_RDWR)? else {
        return Err(WorkspaceError::WriteConflict {
            expected: upload.binding.base_sha256.clone(),
            actual: None,
        });
    };
    if FileVersion::of(&file.metadata().map_err(map_io)?)? != *version {
        let actual = Some(hex(&descriptor_sha256(
            &file,
            file.metadata().map_err(map_io)?.len(),
        )?));
        return Err(WorkspaceError::WriteConflict {
            expected: upload.binding.base_sha256.clone(),
            actual,
        });
    }
    copy_into(&file, stage, upload.binding.result_size)
        .map_err(|error| WorkspaceError::UnknownOutcome(Box::new(error)))
}

fn copy_into(file: &File, stage: &File, size: u64) -> Result<(), WorkspaceError> {
    use std::os::unix::fs::FileExt;
    file.set_len(0).map_err(map_io)?;
    if let Some(error) = injected(Fault::AfterTruncate) {
        return Err(map_io(error));
    }
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut offset = 0;
    while offset < size {
        let want = (size - offset).min(buffer.len() as u64) as usize;
        let slice = buffer
            .get_mut(..want)
            .ok_or(WorkspaceError::WriteVerificationFailed)?;
        if read_at_full(stage, slice, offset)? != want {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        file.write_all_at(slice, offset).map_err(map_io)?;
        offset += want as u64;
    }
    file.sync_all().map_err(map_io)?;
    if descriptor_sha256(file, size)? != descriptor_sha256(stage, size)? {
        return Err(WorkspaceError::WriteVerificationFailed);
    }
    Ok(())
}
