//! Windows publication receipts: the same hash-only v1 journal and v2 slot directory as the
//! Unix owner (`scoped.receipt.rs`), in a configured folder that only the user, `SYSTEM` and
//! `Administrators` can change. Every journal entry is created with an owner-only protected
//! DACL and re-verified on each open. A full, torn or foreign journal fails closed, and a
//! crash between intent and commit stays a permanent unknown, exactly as on Unix.
//!
//! Locks are byte-range locks far beyond end of file, so they never block journal I/O
//! through another handle. A fresh handle is locked for each transaction.

use std::fs::File;
use std::io;
use std::os::windows::fs::FileExt;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::time::{Duration, Instant};

use windows_sys::Wdk::Storage::FileSystem::{FILE_CREATE, FILE_OPEN};
use windows_sys::Win32::Foundation::ERROR_LOCK_VIOLATION;
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    FILE_SHARE_WRITE, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx, READ_CONTROL,
};
use windows_sys::Win32::System::IO::OVERLAPPED;

use super::super::scoped_receipt_proof::{
    CAPACITY, COMMITTED_OFFSET, Lookup, MAGIC, Proof, SLOT, TERMINAL_OFFSET, V1_NAME, valid_digest,
};
pub(crate) use super::super::scoped_receipt_proof::{Publication, PublicationStatus};
use super::handle::{self, DIRECTORY_ACCESS, Kind, SHARE_ALL};
use super::root::{Root, identity_of, stable_identity_of};
use super::security::{self, OwnerOnly};
use super::{StagedCreate, WorkspaceError, map_io, publish};

#[path = "scoped.windows.receipt.v2.rs"]
mod v2;

#[cfg(test)]
#[path = "scoped.windows.receipt.tests.rs"]
mod tests;

const LOCK_WAIT: Duration = Duration::from_secs(2);
/// Journal handles refuse delete sharing, so no other opener can rename or remove an entry.
const SHARE_NO_DELETE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;

pub(super) fn name_of(name: &std::ffi::CStr) -> Result<&str, WorkspaceError> {
    name.to_str().map_err(|_| WorkspaceError::OutsideRoot)
}

/// How a journal entry is opened. Only v2 slots are ever deleted, so only they ask for
/// `DELETE`; every other open must stay compatible with the delete-free sharing below.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Use {
    Directory,
    File,
    Slot,
}

/// Opens (or exclusively creates, owner-only) a journal entry and verifies it.
pub(super) fn entry(
    directory: &OwnedHandle,
    name: &str,
    usage: Use,
    user: &[u8],
    create: bool,
) -> Result<OwnedHandle, WorkspaceError> {
    let file = FILE_GENERIC_READ | FILE_GENERIC_WRITE | READ_CONTROL;
    let (kind, access) = match usage {
        Use::Directory => (Kind::Directory, DIRECTORY_ACCESS | READ_CONTROL),
        Use::File => (Kind::File, file),
        Use::Slot => (Kind::File, file | DELETE),
    };
    // The descriptor is built only for a create; it must outlive the NtCreateFile call.
    let security = create
        .then(|| OwnerOnly::new(user))
        .transpose()
        .map_err(WorkspaceError::Io)?;
    let disposition = if create { FILE_CREATE } else { FILE_OPEN };
    let opened = handle::open_with_security(
        directory,
        name,
        (kind, access, 0, SHARE_NO_DELETE, disposition),
        security
            .as_ref()
            .map_or(std::ptr::null(), OwnerOnly::as_ptr),
    )
    .map_err(map_io)?;
    handle::check_entry(&opened, name, kind)?;
    security::require_owner_only(&opened, user)?;
    Ok(opened)
}

pub(super) fn exists(directory: &OwnedHandle, name: &str) -> Result<bool, WorkspaceError> {
    let request = (Kind::Any, FILE_READ_ATTRIBUTES, 0, SHARE_ALL, FILE_OPEN);
    match handle::open_with_security(directory, name, request, std::ptr::null()) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(map_io(error)),
    }
}

pub(super) fn same(
    left: &impl AsRawHandle,
    right: &impl AsRawHandle,
) -> Result<(), WorkspaceError> {
    let (left, right) = (
        handle::id(left).map_err(map_io)?,
        handle::id(right).map_err(map_io)?,
    );
    if (left.VolumeSerialNumber, left.FileId.Identifier)
        != (right.VolumeSerialNumber, right.FileId.Identifier)
    {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(())
}

/// The name still refers to this exact owner-only entry.
pub(super) fn verify_named(
    directory: &OwnedHandle,
    name: &str,
    kind: Kind,
    opened: &impl AsRawHandle,
    user: &[u8],
) -> Result<(), WorkspaceError> {
    let request = (
        kind,
        FILE_READ_ATTRIBUTES | READ_CONTROL,
        0,
        SHARE_ALL,
        FILE_OPEN,
    );
    let named =
        handle::open_with_security(directory, name, request, std::ptr::null()).map_err(map_io)?;
    handle::check_entry(&named, name, kind)?;
    security::require_owner_only(&named, user)?;
    same(&named, opened)
}

/// A fresh walk to the configured folder, which must still be private to the user, below
/// folders that no untrusted principal can rename or re-permission.
pub(super) fn private_root(root: &Root, user: &[u8]) -> Result<Root, WorkspaceError> {
    Root::check_ancestors(root.absolute(), |ancestor| {
        security::require_trusted_ancestor(ancestor, user)
    })?;
    let fresh = root.reopen()?;
    let request = (
        Kind::Directory,
        READ_CONTROL | FILE_READ_ATTRIBUTES,
        0,
        SHARE_ALL,
        FILE_OPEN,
    );
    let control =
        handle::open_with_security(&fresh.handle, "", request, std::ptr::null()).map_err(map_io)?;
    security::require_private_container(&control, user)?;
    Ok(fresh)
}

pub(super) fn lock_within(file: &OwnedHandle) -> Result<(), WorkspaceError> {
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        let mut overlapped = OVERLAPPED::default();
        // Offset 0x7FFF_FFFF_FFFF_FFFE: far beyond any journal, so I/O is never blocked.
        overlapped.Anonymous.Anonymous.Offset = u32::MAX - 1;
        overlapped.Anonymous.Anonymous.OffsetHigh = i32::MAX as u32;
        let flags = LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY;
        // SAFETY: the handle is open for reading and `overlapped` is a live local; the lock
        // is released when the handle closes.
        if unsafe { LockFileEx(file.as_raw_handle(), flags, 0, 1, 0, &mut overlapped) } != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_LOCK_VIOLATION as i32) || Instant::now() >= deadline {
            return Err(WorkspaceError::Io(error));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub(super) fn read_at(file: &File, bytes: &mut [u8], offset: u64) -> Result<(), WorkspaceError> {
    let mut done = 0;
    while done < bytes.len() {
        let rest = bytes.get_mut(done..).ok_or(WorkspaceError::FileChanged)?;
        match file.seek_read(rest, offset + done as u64).map_err(map_io)? {
            0 => return Err(WorkspaceError::FileChanged),
            read => done += read,
        }
    }
    Ok(())
}

pub(super) fn write_at(file: &File, bytes: &[u8], offset: u64) -> Result<(), WorkspaceError> {
    let mut done = 0;
    while done < bytes.len() {
        let rest = bytes.get(done..).ok_or(WorkspaceError::FileChanged)?;
        match file
            .seek_write(rest, offset + done as u64)
            .map_err(map_io)?
        {
            0 => return Err(WorkspaceError::FileChanged),
            written => done += written,
        }
    }
    Ok(())
}

pub(crate) struct ReceiptStore {
    root: Root,
    directory_id: String,
    file: File,
    user: Vec<u8>,
    recyclable: Option<v2::Directory>,
}

impl ReceiptStore {
    pub(crate) fn configured() -> Option<Self> {
        let path = std::env::var("BIGBUD_SCOPED_PUBLICATION_DIR").ok()?;
        // Missing or unqualified storage disables negotiation, never a path fallback.
        Self::open(&path).ok()
    }

    pub(crate) fn open(path: &str) -> Result<Self, WorkspaceError> {
        let user = security::current_user_sid().map_err(WorkspaceError::Io)?;
        let root = private_root(&Root::open(path)?, &user)?;
        let name = name_of(V1_NAME)?;
        let created = !exists(&root.handle, name)?;
        let file = File::from(entry(&root.handle, name, Use::File, &user, created)?);
        let mut store = Self {
            directory_id: stable_identity_of(&root.handle)?,
            root,
            file,
            user,
            recyclable: None,
        };
        let _lock = store.lock()?;
        if created {
            write_at(&store.file, MAGIC, 0)?;
        }
        store.sync()?;
        store.records()?;
        // Serialize initial creation using the v1 lock. A bad v2 store must not be read as a
        // legacy-only installation at negotiation.
        store.recyclable = v2::Directory::open(&store).ok();
        Ok(store)
    }

    fn lock(&self) -> Result<OwnedHandle, WorkspaceError> {
        let fresh = private_root(&self.root, &self.user)?;
        if stable_identity_of(&fresh.handle)? != self.directory_id {
            return Err(WorkspaceError::FileChanged);
        }
        let lock = entry(
            &fresh.handle,
            name_of(V1_NAME)?,
            Use::File,
            &self.user,
            false,
        )?;
        lock_within(&lock)?;
        same(&self.file, &lock)?;
        Ok(lock)
    }

    fn sync(&self) -> Result<(), WorkspaceError> {
        self.file.sync_all().map_err(map_io)?;
        publish::flush_directory(&self.root.handle).map_err(map_io)?;
        self.root.recheck()?;
        verify_named(
            &self.root.handle,
            name_of(V1_NAME)?,
            Kind::File,
            &self.file,
            &self.user,
        )
    }

    fn records(&self) -> Result<Vec<u8>, WorkspaceError> {
        let length = self.file.metadata().map_err(map_io)?.len();
        if length < MAGIC.len() as u64 || length > (MAGIC.len() + SLOT * CAPACITY) as u64 {
            return Err(WorkspaceError::FileChanged);
        }
        let mut bytes = vec![0; usize::try_from(length).map_err(|_| WorkspaceError::FileChanged)?];
        read_at(&self.file, &mut bytes, 0)?;
        if !bytes.starts_with(MAGIC) || !(bytes.len() - MAGIC.len()).is_multiple_of(SLOT) {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(bytes)
    }

    pub(crate) fn transact(
        &self,
        claim: &Publication<'_>,
        stage: Option<StagedCreate>,
    ) -> Result<PublicationStatus, WorkspaceError> {
        if !valid_digest(claim.id) {
            return Err(WorkspaceError::ReadLeaseUnknown);
        }
        let _lock = self.lock()?;
        if let Some(stage) = &stage {
            stage.verify_claim(claim)?;
        }
        let records = self.records()?;
        let proof = Proof::new(claim, &self.directory_id);
        let slots = records
            .strip_prefix(MAGIC)
            .ok_or(WorkspaceError::FileChanged)?;
        match proof.lookup(slots)? {
            Lookup::Absent => {}
            Lookup::Unknown => return Ok(PublicationStatus::Unknown),
            Lookup::Found(status) => {
                self.sync()?;
                return Ok(status);
            }
        }
        let Some(stage) = stage else {
            return Ok(PublicationStatus::Unknown);
        };
        if records.len() >= MAGIC.len() + CAPACITY * SLOT {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let offset = records.len() as u64;
        write_at(&self.file, &proof.pending(), offset)?;
        self.sync()?;
        // A crash from here until the committed marker leaves a permanent unknown, never
        // permission to try again. Never inspect a destination to infer success.
        let status = stage.publish_synced(claim.revision)?;
        let terminal = proof.seal(status);
        write_at(&self.file, &terminal, offset + TERMINAL_OFFSET)?;
        self.sync()?;
        write_at(
            &self.file,
            &proof.committed(&terminal),
            offset + COMMITTED_OFFSET,
        )?;
        self.sync()?;
        Ok(status)
    }

    pub(crate) fn recyclable(&self) -> bool {
        self.recyclable.is_some()
    }

    pub(crate) fn v2_suffix(id: &str) -> Option<&str> {
        super::super::scoped_receipt_proof::v2_suffix(id)
    }

    pub(crate) fn transact_v2(
        &self,
        claim: &Publication<'_>,
        stage: Option<(StagedCreate, &str)>,
        retire: bool,
    ) -> Result<PublicationStatus, WorkspaceError> {
        v2::transact(self, claim, stage, retire)
    }
}

impl StagedCreate {
    fn publish_synced(self, revision: u64) -> Result<PublicationStatus, WorkspaceError> {
        // `publish` flushes the file and the parent before it reports success.
        match self.publish(revision) {
            Ok(()) => Ok(PublicationStatus::Confirmed),
            Err(WorkspaceError::AlreadyExists) => Ok(PublicationStatus::Denied),
            Err(error) => Err(error),
        }
    }

    fn verify_claim(&self, c: &Publication<'_>) -> Result<(), WorkspaceError> {
        let Self(parent, stage) = self;
        let info = handle::standard(stage).map_err(map_io)?;
        // A delete-pending stage is the counterpart of the Unix unnamed (`nlink == 0`) stage.
        if !parent.relative.is_empty()
            || parent.leaf != c.leaf
            || parent.root.absolute() != c.root
            || identity_of(&parent.directory)? != c.root_id
            || u64::try_from(info.EndOfFile).ok() != Some(c.size)
            || !info.DeletePending
        {
            return Err(WorkspaceError::FileChanged);
        }
        parent.check(c.revision)
    }
}
