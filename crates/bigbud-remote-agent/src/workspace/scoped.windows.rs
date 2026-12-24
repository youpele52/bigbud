//! Windows scoped owner (phase W1): owner-local exact-file handles, not a wire capability.
//!
//! Same contract as the Unix owner in `scoped.rs`: the caller names an already-verified root
//! by its absolute path and identity; each lease opens exactly one leaf below a pinned parent
//! and rechecks the root, the parent and the leaf identity and version before and after every
//! use. Opens are handle-relative and refuse reparse points, cloud placeholders, alternate
//! data streams, device names, case-only aliases, 8.3 short names and hard-linked files.
//! Identity is the volume serial number, the 128-bit file ID and the creation time.
//!
//! Directory listing, metadata discovery, copy streams and the publication receipt journal
//! (owner-only DACL) live in sibling modules.

use std::fs::File;
use std::io::{Read, Seek, Write};
use std::os::windows::io::OwnedHandle;

use windows_sys::Wdk::Storage::FileSystem::FILE_OPEN;
use windows_sys::Win32::Storage::FileSystem::{FILE_GENERIC_READ, FILE_READ_ATTRIBUTES};

use super::scoped_windows_names::{windows_absolute, windows_relative};
use super::{MAX_WRITE_BYTES, WorkspaceError, map_io};

#[path = "scoped.windows.copy.rs"]
mod copy;
#[path = "scoped.windows.directory.rs"]
mod directory;
#[path = "scoped.windows.handle.rs"]
mod handle;
#[path = "scoped.windows.publish.rs"]
mod publish;
#[path = "scoped.windows.receipt.rs"]
mod receipt;
#[path = "scoped.windows.root.rs"]
mod root;
#[path = "scoped.windows.security.rs"]
mod security;

pub(crate) use copy::CopyStream;
pub(crate) use directory::{ExactDirectory, inspect};
use handle::{Kind, SHARE_ALL};
pub(crate) use receipt::{Publication, PublicationStatus, ReceiptStore};
use root::Root;
pub(crate) use security::current_user_sid;

#[cfg(test)]
#[path = "scoped.windows.tests.rs"]
mod tests;

/// `X:\…` drive-letter paths, the only root form this owner accepts.
pub(crate) fn is_drive_absolute(path: &str) -> bool {
    windows_absolute(path).is_some()
}

/// The Windows counterpart of the Unix `dev:ino:birth` leaf identity.
pub(crate) fn file_identity(file: &File) -> Result<String, WorkspaceError> {
    root::identity_of(file)
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Version {
    size: i64,
    written: i64,
    changed: i64,
    volume: u64,
    id: [u8; 16],
}

fn version(handle: &impl std::os::windows::io::AsRawHandle) -> Result<Version, WorkspaceError> {
    let id = handle::id(handle).map_err(map_io)?;
    let basic = handle::basic(handle).map_err(map_io)?;
    Ok(Version {
        size: handle::standard(handle).map_err(map_io)?.EndOfFile,
        written: basic.LastWriteTime,
        changed: basic.ChangeTime,
        volume: id.VolumeSerialNumber,
        id: id.FileId.Identifier,
    })
}

struct Parent {
    root: Root,
    relative: Vec<String>,
    directory: OwnedHandle,
    directory_id: [u8; 16],
    leaf: String,
    revision: u64,
}

impl Parent {
    fn bind(root: Root, relative: &str, revision: u64) -> Result<Self, WorkspaceError> {
        let mut components = windows_relative(relative)
            .ok_or_else(|| WorkspaceError::InvalidPath("exact file".into()))?;
        let leaf = components.pop().ok_or(WorkspaceError::RootEntry)?;
        let directory = root::walk(&root.handle, &components)?;
        let directory_id = handle::id(&directory).map_err(map_io)?.FileId.Identifier;
        let parent = Self {
            root,
            relative: components,
            directory,
            directory_id,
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
        self.root.recheck()?;
        let current = root::walk(&self.root.handle, &self.relative)?;
        let id = handle::id(&current).map_err(map_io)?;
        if id.VolumeSerialNumber != self.root.volume || id.FileId.Identifier != self.directory_id {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(())
    }

    fn open(&self) -> Result<File, WorkspaceError> {
        let leaf = handle::open_relative(
            &self.directory,
            &self.leaf,
            Kind::File,
            FILE_GENERIC_READ,
            0,
            SHARE_ALL,
            FILE_OPEN,
        )
        .map_err(map_io)?;
        handle::check_entry(&leaf, &self.leaf, Kind::File)?;
        if handle::id(&leaf).map_err(map_io)?.VolumeSerialNumber != self.root.volume {
            return Err(WorkspaceError::OutsideRoot);
        }
        Ok(File::from(leaf))
    }
}

pub struct ExactRead {
    parent: Parent,
    version: Version,
}

impl ExactRead {
    pub(crate) fn bind_verified(
        absolute: &str,
        root_id: &str,
        relative: &str,
        leaf_id: &str,
        revision: u64,
    ) -> Result<Self, WorkspaceError> {
        let parent = Parent::bind(Root::verified(absolute, root_id)?, relative, revision)?;
        let pinned = parent.open()?;
        if file_identity(&pinned)? != leaf_id {
            return Err(WorkspaceError::FileChanged);
        }
        let version = version(&pinned)?;
        Ok(Self { parent, version })
    }

    fn checked_file(&self, revision: u64) -> Result<File, WorkspaceError> {
        self.parent.check(revision)?;
        let file = self.parent.open()?;
        if version(&file)? != self.version {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(file)
    }

    /// Whole-file only, as on Unix: truncation, growth and oversized input are refused.
    pub fn read(&self, revision: u64, limit: usize) -> Result<Vec<u8>, WorkspaceError> {
        let file = self.checked_file(revision)?;
        let size = u64::try_from(self.version.size).map_err(|_| WorkspaceError::FileChanged)?;
        if limit == 0 || limit > MAX_WRITE_BYTES || size > limit as u64 {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let mut bytes = vec![0; usize::try_from(size).map_err(|_| WorkspaceError::FileChanged)?];
        file.take(limit as u64)
            .read_exact(&mut bytes)
            .map_err(map_io)?;
        self.checked_file(revision)?;
        Ok(bytes)
    }
}

/// A verified, delete-pending stage waiting to be published at an absent leaf.
pub(crate) struct StagedCreate(Parent, OwnedHandle);

impl StagedCreate {
    pub(crate) fn prepare(
        absolute: &str,
        root_id: &str,
        leaf: &str,
        revision: u64,
        content: &[u8],
    ) -> Result<Self, WorkspaceError> {
        if leaf.contains('/') || content.len() > MAX_WRITE_BYTES {
            return Err(WorkspaceError::OutsideRoot);
        }
        let parent = Parent::bind(Root::verified(absolute, root_id)?, leaf, revision)?;
        // Absence test with attribute-only access; the no-replace rename is the real guard.
        match handle::open_relative(
            &parent.directory,
            &parent.leaf,
            Kind::Any,
            FILE_READ_ATTRIBUTES,
            0,
            SHARE_ALL,
            FILE_OPEN,
        ) {
            Ok(_) => return Err(WorkspaceError::AlreadyExists),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(map_io(error)),
        }
        let stage = publish::create_stage(&parent.directory).map_err(map_io)?;
        let mut file = File::from(stage.try_clone().map_err(map_io)?);
        file.write_all(content).map_err(map_io)?;
        file.sync_all().map_err(map_io)?;
        file.rewind().map_err(map_io)?;
        let mut verified = vec![0; content.len()];
        file.read_exact(&mut verified).map_err(map_io)?;
        if verified != content || file.metadata().map_err(map_io)?.len() != content.len() as u64 {
            return Err(WorkspaceError::WriteVerificationFailed);
        }
        Ok(Self(parent, stage))
    }

    pub(crate) fn publish(self, revision: u64) -> Result<(), WorkspaceError> {
        let Self(parent, stage) = self;
        parent.check(revision)?;
        publish::set_delete_pending(&stage, false).map_err(map_io)?;
        if let Err(error) = publish::rename_no_replace(&stage, &parent.directory, &parent.leaf) {
            // Restore the mark so the stage still disappears when the handle closes. If that
            // fails a visible stage may remain, so the outcome is unknown, never a denial.
            if let Err(restore) = publish::set_delete_pending(&stage, true) {
                return Err(WorkspaceError::UnknownOutcome(Box::new(map_io(restore))));
            }
            return Err(if error.kind() == std::io::ErrorKind::AlreadyExists {
                WorkspaceError::AlreadyExists
            } else {
                map_io(error)
            });
        }
        let durable = publish::flush(&stage)
            .and_then(|()| publish::flush_directory(&parent.directory))
            .map_err(map_io);
        durable
            .and_then(|()| parent.check(revision))
            .map_err(|error| WorkspaceError::UnknownOutcome(Box::new(error)))
    }
}
