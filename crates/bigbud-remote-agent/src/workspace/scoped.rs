//! Owner-local exact-file handles, not a wire capability. The caller must supply an already
//! verified root on a qualified local filesystem and retire handles when authority changes.
//! No replacement primitive: advisory locks and check-then-rename cannot provide external CAS.
use std::ffi::CString;
use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;

use super::files_full_read_version::FileVersion;
use super::{MAX_WRITE_BYTES, WorkspaceError, WorkspaceRoot, map_io, path};
use crate::workspace::names::editable_relative_path;

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "scoped.copy.rs"]
mod copy;
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "scoped.directory.rs"]
mod directory;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) use copy::CopyStream;
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "scoped.receipt.rs"]
mod receipt;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) use receipt::{Publication, PublicationStatus, ReceiptStore};
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "scoped.identity.rs"]
mod identity;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) use directory::ExactDirectory;
#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
pub(crate) use identity::file_identity;

#[cfg(target_os = "linux")]
#[path = "scoped.linux.rs"]
mod linux;
#[cfg(any(target_os = "linux", all(target_os = "macos", target_arch = "aarch64")))]
#[path = "scoped.metadata.rs"]
mod metadata;
#[cfg(any(target_os = "linux", all(target_os = "macos", target_arch = "aarch64")))]
pub(crate) use metadata::inspect;

#[cfg(test)]
#[path = "scoped.tests.rs"]
mod tests;

struct Parent {
    root: WorkspaceRoot,
    relative: PathBuf,
    directory: File,
    leaf: CString,
    revision: u64,
}

fn same(left: &Metadata, right: &Metadata) -> Result<(), WorkspaceError> {
    if (left.dev(), left.ino()) != (right.dev(), right.ino()) {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(())
}

fn same_mount(root: &File, entry: &File) -> Result<(), WorkspaceError> {
    #[cfg(target_os = "linux")]
    let matches = linux::stat(root, c"")?.mount == linux::stat(entry, c"")?.mount;
    #[cfg(not(target_os = "linux"))]
    let matches = root.metadata().map_err(map_io)?.dev() == entry.metadata().map_err(map_io)?.dev();
    if !matches {
        return Err(WorkspaceError::OutsideRoot);
    }
    Ok(())
}

fn recheck_root(root: &WorkspaceRoot) -> Result<(), WorkspaceError> {
    let current = path::walk_absolute(root.root())?;
    let original = &root.root_directory;
    same(
        &original.metadata().map_err(map_io)?,
        &current.metadata().map_err(map_io)?,
    )?;
    #[cfg(target_os = "linux")]
    same_mount(original, &current)?;
    Ok(())
}

impl Parent {
    fn bind(root: &WorkspaceRoot, relative: &str, revision: u64) -> Result<Self, WorkspaceError> {
        if relative.contains(':') || !editable_relative_path(relative) {
            return Err(WorkspaceError::InvalidPath("exact file".into()));
        }
        let mut path = PathBuf::from(relative);
        let leaf = CString::new(
            path.file_name()
                .ok_or(WorkspaceError::RootEntry)?
                .as_bytes(),
        )
        .map_err(|_| WorkspaceError::RootEntry)?;
        path.pop();
        let directory = root
            .open_existing_directory(&path)?
            .ok_or(WorkspaceError::NotDirectory)?;
        let parent = Self {
            root: root.clone(),
            relative: path,
            directory,
            leaf,
            revision,
        };
        parent.check(revision)?;
        Ok(parent)
    }

    fn check(&self, revision: u64) -> Result<(), WorkspaceError> {
        if self.revision != revision {
            return Err(WorkspaceError::ReadLeaseUnknown);
        }
        // Rewalk the canonical root without following even an intermediate symlink.
        recheck_root(&self.root)?;
        if self.relative.as_os_str().is_empty() {
            return Ok(());
        }
        let current = self
            .root
            .open_existing_directory(&self.relative)?
            .ok_or(WorkspaceError::NotDirectory)?;
        same(
            &current.metadata().map_err(map_io)?,
            &self.directory.metadata().map_err(map_io)?,
        )?;
        same_mount(&self.root.root_directory, &current)
    }

    fn open(&self) -> Result<File, WorkspaceError> {
        // SAFETY: pinned directory and validated single-component CString outlive openat.
        let fd = unsafe {
            libc::openat(
                self.directory.as_raw_fd(),
                self.leaf.as_ptr(),
                libc::O_RDONLY
                    | libc::O_CLOEXEC
                    | libc::O_NOFOLLOW
                    | libc::O_NONBLOCK
                    | libc::O_NOCTTY,
            )
        };
        if fd < 0 {
            return Err(map_io(io::Error::last_os_error()));
        }
        // SAFETY: successful openat returns an owned descriptor.
        let file = unsafe { File::from_raw_fd(fd) };
        let meta = file.metadata().map_err(map_io)?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(WorkspaceError::NotRegularFile);
        }
        same_mount(&self.root.root_directory, &file)?;
        Ok(file)
    }
}

pub struct ExactRead {
    parent: Parent,
    pinned: File,
    version: FileVersion,
}

impl ExactRead {
    pub fn bind(
        root: &WorkspaceRoot,
        relative: &str,
        revision: u64,
    ) -> Result<Self, WorkspaceError> {
        let parent = Parent::bind(root, relative, revision)?;
        let pinned = parent.open()?;
        let version = FileVersion::of(&pinned.metadata().map_err(map_io)?)?;
        Ok(Self {
            parent,
            pinned,
            version,
        })
    }

    fn checked_file(&self, revision: u64) -> Result<File, WorkspaceError> {
        self.parent.check(revision)?;
        let file = self.parent.open()?;
        let meta = file.metadata().map_err(map_io)?;
        same(&meta, &self.pinned.metadata().map_err(map_io)?)?;
        if FileVersion::of(&meta)? != self.version {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(file)
    }

    /// Whole-file only. Reject truncation, growth and oversized input rather than searching
    /// an incomplete prefix. Each read gets an independent offset.
    pub fn read(&self, revision: u64, limit: usize) -> Result<Vec<u8>, WorkspaceError> {
        let file = self.checked_file(revision)?;
        if limit == 0 || limit > MAX_WRITE_BYTES || self.version.size > limit as u64 {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let mut bytes = vec![0; self.version.size as usize];
        file.take(limit as u64)
            .read_exact(&mut bytes)
            .map_err(map_io)?;
        self.checked_file(revision)?;
        Ok(bytes)
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub struct ExactCreate(Parent);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl ExactCreate {
    pub fn bind(
        root: &WorkspaceRoot,
        relative: &str,
        revision: u64,
    ) -> Result<Self, WorkspaceError> {
        let parent = Parent::bind(root, relative, revision)?;
        // Create-only authority must not open an existing target, even to test absence.
        let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: the directory and leaf are live, and the output buffer is valid for stat.
        let result = unsafe {
            libc::fstatat(
                parent.directory.as_raw_fd(),
                parent.leaf.as_ptr(),
                metadata.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if result == 0 {
            return Err(WorkspaceError::AlreadyExists);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::NotFound {
            return Err(map_io(error));
        }
        Ok(Self(parent))
    }

    #[cfg(test)]
    fn publish(self, revision: u64, stage: File, bytes: &[u8]) -> Result<(), WorkspaceError> {
        self.stage(revision, stage, bytes)?.publish(revision)
    }
    /// The owner supplies a private, unlinked, empty staging file on the same volume.
    /// Publication uses this descriptor only if absent. Never retry by pathname.
    fn stage(
        self,
        revision: u64,
        mut stage: File,
        bytes: &[u8],
    ) -> Result<StagedCreate, WorkspaceError> {
        use std::io::{Seek, Write};
        self.0.check(revision)?;
        if bytes.len() > MAX_WRITE_BYTES {
            return Err(WorkspaceError::WriteLimitExceeded);
        }
        let meta = stage.metadata().map_err(map_io)?;
        if !meta.is_file()
            || meta.nlink() != 0
            || meta.len() != 0
            || meta.mode() & 0o7777 != 0o600
            || meta.dev() != self.0.directory.metadata().map_err(map_io)?.dev()
        {
            return Err(WorkspaceError::NotRegularFile);
        }
        stage.rewind().map_err(map_io)?;
        stage.write_all(bytes).map_err(map_io)?;
        stage.sync_all().map_err(map_io)?;
        stage.rewind().map_err(map_io)?;
        let mut verified = vec![0; bytes.len()];
        stage.read_exact(&mut verified).map_err(map_io)?;
        if verified != bytes || stage.metadata().map_err(map_io)?.len() != bytes.len() as u64 {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        Ok(StagedCreate(self.0, stage))
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "scoped.stage.rs"]
mod stage;

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) struct StagedCreate(Parent, File);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl StagedCreate {
    pub(crate) fn publish(self, revision: u64) -> Result<(), WorkspaceError> {
        self.0.check(revision)?;
        let stage = self.1;
        #[cfg(target_os = "linux")]
        let result = linux::publish(&stage, &self.0);
        #[cfg(target_os = "macos")]
        // SAFETY: both owned descriptors and the validated leaf CString remain live throughout.
        let result = unsafe {
            libc::fclonefileat(
                stage.as_raw_fd(),
                self.0.directory.as_raw_fd(),
                self.0.leaf.as_ptr(),
                0,
            )
        };
        if result != 0 {
            let error = io::Error::last_os_error();
            return Err(if error.kind() == io::ErrorKind::AlreadyExists {
                WorkspaceError::AlreadyExists
            } else {
                map_io(error)
            });
        }
        self.0
            .check(revision)
            .map_err(|e| WorkspaceError::UnknownOutcome(Box::new(e)))
    }
}
