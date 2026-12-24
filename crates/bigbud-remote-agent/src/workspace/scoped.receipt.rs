//! Owner-local publication evidence, not an orchestration journal. Legacy v1 uses fixed-size
//! hash-only records. Never evict an unresolved token or implicitly reset a full,
//! torn or corrupt journal: fail closed until explicit owner maintenance instead.
use super::super::{entries_unix, files_lock::lock_exclusive_within};
use super::*;
use std::os::unix::fs::FileExt;
use std::time::Duration;

#[path = "scoped.receipt.v2.rs"]
mod v2;

use super::super::scoped_receipt_proof::{
    CAPACITY, COMMITTED_OFFSET, Lookup, MAGIC, Proof, SLOT, TERMINAL_OFFSET, V1_NAME as NAME,
    valid_digest,
};
pub(crate) use super::super::scoped_receipt_proof::{Publication, PublicationStatus};

pub(crate) struct ReceiptStore {
    root: WorkspaceRoot,
    directory_id: String,
    file: File,
    uid: u32,
    recyclable: Option<v2::Directory>,
}

fn private_directory(path: &std::path::Path, uid: u32) -> Result<File, WorkspaceError> {
    let dir = path::walk_checked(path, |entry| {
        let meta = entry.metadata().map_err(map_io)?;
        let owner = meta.uid() == uid || meta.uid() == 0;
        if !owner || (meta.mode() & 0o022 != 0 && meta.mode() & 0o1000 == 0) {
            return Err(WorkspaceError::OutsideRoot);
        }
        Ok(())
    })?;
    let meta = dir.metadata().map_err(map_io)?;
    if meta.uid() != uid || meta.mode() & 0o7777 != 0o700 {
        return Err(WorkspaceError::OutsideRoot);
    }
    Ok(dir)
}

fn open_file(dir: &File, create: bool) -> Result<File, WorkspaceError> {
    open_named(dir, NAME, create)
}

fn open_named(dir: &File, name: &std::ffi::CStr, create: bool) -> Result<File, WorkspaceError> {
    let flags = libc::O_RDWR
        | libc::O_CLOEXEC
        | libc::O_NOFOLLOW
        | libc::O_NONBLOCK
        | libc::O_NOCTTY
        | if create {
            libc::O_CREAT | libc::O_EXCL
        } else {
            0
        };
    // SAFETY: pinned directory and a caller-constructed single-component NUL-terminated name.
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags, 0o600 as libc::c_uint) };
    if fd < 0 {
        return Err(map_io(io::Error::last_os_error()));
    }
    // SAFETY: successful openat returns an owned descriptor, transferred once.
    Ok(unsafe { File::from_raw_fd(fd) })
}

impl ReceiptStore {
    pub(crate) fn configured() -> Option<Self> {
        let path = std::env::var("BIGBUD_SCOPED_PUBLICATION_DIR").ok()?;
        // Missing or unqualified storage disables negotiation, never a path fallback.
        Self::open(&path).ok()
    }

    pub(crate) fn open(path: &str) -> Result<Self, WorkspaceError> {
        // SAFETY: geteuid has no arguments or side effects.
        let uid = unsafe { libc::geteuid() };
        let root = identity::qualified_root(path)?;
        let dir = private_directory(root.root(), uid)?;
        same(
            &root.root_directory.metadata().map_err(map_io)?,
            &dir.metadata().map_err(map_io)?,
        )?;
        #[cfg(target_os = "linux")]
        {
            let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
            // SAFETY: the live fd and statfs buffer are valid. tmpfs has no durable restart evidence.
            if unsafe {
                libc::fstatfs(dir.as_raw_fd(), info.as_mut_ptr()) != 0
                    || info.assume_init().f_type == 0x01021994
            } {
                return Err(WorkspaceError::OutsideRoot);
            }
        }
        let created = entries_unix::stat_at(dir.as_raw_fd(), NAME)?.is_none();
        let file = open_file(&dir, created)?;
        let mut store = Self {
            recyclable: None,
            directory_id: identity::file_identity(&dir)?,
            root,
            file,
            uid,
        };
        let _lock = store.lock()?;
        if created {
            store.file.write_all_at(MAGIC, 0).map_err(map_io)?;
        }
        store.sync()?;
        store.records()?;
        // Serialize initial creation using the pinned legacy lock. A bad v2 store
        // must not be interpreted as a legacy-only installation at negotiation.
        store.recyclable = v2::Directory::open(&store).ok();
        drop(_lock);
        Ok(store)
    }

    // Re-open for each transaction: a fresh file description ensures independent
    // callers and processes cannot share a flock. Keep the pinned inode for I/O.
    fn lock(&self) -> Result<File, WorkspaceError> {
        let directory = private_directory(self.root.root(), self.uid)?;
        if identity::file_identity(&directory)? != self.directory_id {
            return Err(WorkspaceError::FileChanged);
        }
        let lock = open_file(&directory, false)?;
        lock_exclusive_within(&lock, Duration::from_secs(2))?;
        let meta = lock.metadata().map_err(map_io)?;
        if !meta.is_file()
            || meta.nlink() != 1
            || meta.uid() != self.uid
            || meta.mode() & 0o7777 != 0o600
        {
            return Err(WorkspaceError::OutsideRoot);
        }
        same_mount(&directory, &lock)?;
        same(&self.file.metadata().map_err(map_io)?, &meta)?;
        Ok(lock)
    }

    fn sync(&self) -> Result<(), WorkspaceError> {
        self.file.sync_all().map_err(map_io)?;
        self.root.root_directory.sync_all().map_err(map_io)?;
        recheck_root(&self.root)?;
        let named = open_file(&self.root.root_directory, false)?;
        let meta = named.metadata().map_err(map_io)?;
        if meta.nlink() != 1 || meta.mode() & 0o7777 != 0o600 || meta.uid() != self.uid {
            return Err(WorkspaceError::OutsideRoot);
        }
        same(&self.file.metadata().map_err(map_io)?, &meta)
    }

    fn records(&self) -> Result<Vec<u8>, WorkspaceError> {
        let length = self.file.metadata().map_err(map_io)?.len();
        if length < MAGIC.len() as u64 || length > (MAGIC.len() + SLOT * CAPACITY) as u64 {
            return Err(WorkspaceError::FileChanged);
        }
        let mut bytes = vec![0; length as usize];
        self.file.read_exact_at(&mut bytes, 0).map_err(map_io)?;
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
        self.file
            .write_all_at(&proof.pending(), offset)
            .map_err(map_io)?;
        self.sync()?;
        // A crash from here until terminal proof leaves a permanent unknown, not
        // permission to try again. Never inspect a destination to infer success.
        let status = stage.publish_synced(claim.revision)?;
        let terminal = proof.seal(status);
        self.file
            .write_all_at(&terminal, offset + TERMINAL_OFFSET)
            .map_err(map_io)?;
        self.sync()?;
        // A terminal write still in the page cache is not proof of durable success.
        // Only install this second marker after syncing the terminal record.
        self.file
            .write_all_at(&proof.committed(&terminal), offset + COMMITTED_OFFSET)
            .map_err(map_io)?;
        self.sync()?;
        Ok(status)
    }
}

impl StagedCreate {
    fn publish_synced(self, revision: u64) -> Result<PublicationStatus, WorkspaceError> {
        let directory = self.0.directory.try_clone().map_err(map_io)?;
        let status = match self.publish(revision) {
            Ok(()) => {
                directory.sync_all().map_err(map_io)?;
                PublicationStatus::Confirmed
            }
            Err(WorkspaceError::AlreadyExists) => PublicationStatus::Denied,
            Err(error) => return Err(error),
        };
        Ok(status)
    }

    fn verify_claim(&self, c: &Publication<'_>) -> Result<(), WorkspaceError> {
        let parent = &self.0;
        let meta = self.1.metadata().map_err(map_io)?;
        if !parent.relative.as_os_str().is_empty()
            || parent.leaf.as_bytes() != c.leaf.as_bytes()
            || parent.root.root().as_os_str().as_bytes() != c.root.as_bytes()
            || identity::file_identity(&parent.directory)? != c.root_id
            || meta.len() != c.size
            || meta.nlink() != 0
        {
            return Err(WorkspaceError::FileChanged);
        }
        parent.check(c.revision)
    }
}

#[cfg(test)]
#[path = "scoped.receipt.tests.rs"]
mod tests;
