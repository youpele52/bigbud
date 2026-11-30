//! E4c patch saves on Unix: the staged files beside the target. Names are opened through the
//! folder's descriptor without following links, the free space is checked before staging, and
//! staged files an ended agent left behind are swept once they idled: by the next begin in the
//! folder, and (review finding 12) in every folder this agent process recently staged in when a
//! session starts or ends. That list is in memory: after an agent restart a folder is swept by
//! its next begin.

use std::ffi::CString;
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use super::files_patch::{PATCH_SPACE_MARGIN, PATCH_UPLOAD_IDLE};
use super::files_patch_plan::{PatchBinding, UPLOAD_PREFIX, is_upload_id};
use super::{WorkspaceError, WorkspaceRoot, map_io};

pub(super) fn c_name(name: &str) -> Result<CString, WorkspaceError> {
    CString::new(name).map_err(|_| WorkspaceError::InvalidPath(name.to_owned()))
}

/// The target's existing parent (never created) and the target's name.
pub(super) fn open_parent(
    workspace: &WorkspaceRoot,
    relative: &Path,
    binding: &PatchBinding,
) -> Result<(File, CString), WorkspaceError> {
    let Some(name) = relative.file_name() else {
        return Err(WorkspaceError::InvalidPath(binding.path.clone()));
    };
    let parent = relative.parent().unwrap_or_else(|| Path::new(""));
    let Some(directory) = workspace.open_existing_directory(parent)? else {
        return Err(WorkspaceError::WriteConflict {
            expected: binding.base_sha256.clone(),
            actual: None,
        });
    };
    let name = CString::new(name.as_bytes())
        .map_err(|_| WorkspaceError::InvalidPath(binding.path.clone()))?;
    Ok((directory, name))
}

pub(super) fn create_exclusive(parent: &File, name: &CString) -> Result<File, WorkspaceError> {
    // SAFETY: The directory descriptor and C string remain valid; O_EXCL creates a new file.
    let descriptor = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if descriptor < 0 {
        return Err(map_io(std::io::Error::last_os_error()));
    }
    // SAFETY: openat returned a valid descriptor whose ownership is transferred exactly once.
    Ok(unsafe { File::from_raw_fd(descriptor) })
}

/// A payload left by this upload: a regular file this identity owns, with no other links.
pub(super) fn reopen_payload(parent: &File, name: &CString) -> Result<File, WorkspaceError> {
    // SAFETY: The directory descriptor and C string remain valid; O_NOFOLLOW refuses symlinks.
    let descriptor = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if descriptor < 0 {
        return Err(WorkspaceError::UploadUnknown);
    }
    // SAFETY: openat returned a valid descriptor whose ownership is transferred exactly once.
    let file = unsafe { File::from_raw_fd(descriptor) };
    let metadata = file.metadata().map_err(map_io)?;
    // SAFETY: geteuid takes no arguments, cannot fail, and touches no memory.
    let user = unsafe { libc::geteuid() };
    if !metadata.is_file() || metadata.uid() != user || metadata.nlink() != 1 {
        return Err(WorkspaceError::UploadUnknown);
    }
    Ok(file)
}

/// Refuses before staging when the folder's filesystem can't hold `bytes` plus the margin.
pub(crate) fn ensure_space(parent: &File, bytes: u64) -> Result<(), WorkspaceError> {
    let needed = bytes.saturating_add(PATCH_SPACE_MARGIN);
    if super::files_seams::injected(super::files_seams::Fault::NoSpace).is_some() {
        return Err(WorkspaceError::InsufficientSpace { needed });
    }
    // SAFETY: libc::statvfs is a C data structure for which all-zero bytes are valid.
    let mut stats = unsafe { std::mem::zeroed::<libc::statvfs>() };
    // SAFETY: The descriptor is valid and the buffer writable.
    if unsafe { libc::fstatvfs(parent.as_raw_fd(), &mut stats) } < 0 {
        return Err(map_io(std::io::Error::last_os_error()));
    }
    #[allow(clippy::unnecessary_cast, clippy::useless_conversion)]
    let available = u64::from(stats.f_bavail).saturating_mul(u64::from(stats.f_frsize));
    if available < needed {
        return Err(WorkspaceError::InsufficientSpace { needed });
    }
    Ok(())
}

/// Removes staged files an ended agent left in the target's folder once they idled past
/// [`PATCH_UPLOAD_IDLE`]. Names are listed by path; each is checked and removed through the
/// folder's descriptor without following links, and only this identity's regular files go.
pub(super) fn sweep_stale(root: &Path, relative: &Path, parent: &File, live: &[String]) {
    let folder = root.join(relative.parent().unwrap_or_else(|| Path::new("")));
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    // SAFETY: geteuid takes no arguments, cannot fail, and touches no memory.
    let user = unsafe { libc::geteuid() };
    let cutoff = SystemTime::now().checked_sub(PATCH_UPLOAD_IDLE);
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(text) = name.to_str() else { continue };
        let Some(id) = text.strip_prefix(UPLOAD_PREFIX).and_then(|rest| {
            rest.strip_suffix(".payload")
                .or(rest.strip_suffix(".stage"))
        }) else {
            continue;
        };
        if !is_upload_id(id) || live.iter().any(|live| live == id) {
            continue;
        }
        let Ok(name) = CString::new(name.as_bytes()) else {
            continue;
        };
        if stale_regular_file(parent, &name, user, cutoff) {
            // SAFETY: The directory descriptor and C string remain valid.
            unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) };
        }
    }
}

fn stale_regular_file(
    parent: &File,
    name: &CString,
    user: libc::uid_t,
    cutoff: Option<SystemTime>,
) -> bool {
    // SAFETY: libc::stat is a C data structure for which all-zero bytes are valid.
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    // SAFETY: The directory descriptor, C string and stat buffer remain valid.
    let found = unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } == 0;
    #[allow(clippy::unnecessary_cast)]
    let modified = SystemTime::UNIX_EPOCH
        + Duration::from_secs(u64::try_from(stat.st_mtime as i64).unwrap_or(0));
    found
        && stat.st_mode & libc::S_IFMT == libc::S_IFREG
        && stat.st_uid == user
        && cutoff.is_some_and(|cutoff| modified < cutoff)
}

/// Folders recently staged in by this agent process (one entry per folder, newest last).
const MAX_RECENT_FOLDERS: usize = 16;

struct RecentFolder {
    root: PathBuf,
    relative: PathBuf,
    parent: File,
}

static RECENT: Mutex<Vec<RecentFolder>> = Mutex::new(Vec::new());

/// Records the target's folder (its descriptor, so a sweep never re-walks the path).
pub(super) fn remember_folder(root: &Path, relative: &Path, parent: &File) {
    let Ok(parent) = parent.try_clone() else {
        return;
    };
    let mut recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
    recent.retain(|known| !(known.root == root && known.relative.parent() == relative.parent()));
    if recent.len() >= MAX_RECENT_FOLDERS {
        recent.remove(0);
    }
    recent.push(RecentFolder {
        root: root.to_path_buf(),
        relative: relative.to_path_buf(),
        parent,
    });
}

/// Sweeps every recently staged-in folder for files idle past [`PATCH_UPLOAD_IDLE`] (a
/// session's start and end). `live` names uploads that must stay whatever their age.
pub fn sweep_recent_patch_folders(live: &[String]) {
    let recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
    for folder in recent.iter() {
        sweep_stale(&folder.root, &folder.relative, &folder.parent, live);
    }
}

#[cfg(test)]
pub(super) fn recent_folder_count() -> usize {
    RECENT.lock().unwrap_or_else(PoisonError::into_inner).len()
}
