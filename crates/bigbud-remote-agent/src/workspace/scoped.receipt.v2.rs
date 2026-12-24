//! V2 uses one private, exclusively-created slot per hashed ticket. The only
//! reclamation is unlinking an exact committed confirmation under the format
//! file's cross-process lock. Never rewrite a retired slot in place.
use super::super::super::scoped_receipt_proof::{
    V2_DIRECTORY as DIRECTORY, V2_FORMAT as FORMAT, V2_GUARD as GUARD, V2_PREFIX as PREFIX,
    v2_handle_matches, v2_slot_name,
};
use super::*;
use std::ffi::CStr;

pub(super) struct Directory {
    root: File,
    guard: File,
    identity: String,
    uid: u32,
}

fn open_directory(parent: &File, uid: u32) -> Result<File, WorkspaceError> {
    let fd = path::open_directory_at(parent.as_raw_fd(), &DIRECTORY.to_owned()).map_err(map_io)?;
    // SAFETY: the successful no-follow directory open returned a new owned fd.
    let dir = unsafe { File::from_raw_fd(fd) };
    let meta = dir.metadata().map_err(map_io)?;
    if meta.uid() != uid || meta.mode() & 0o7777 != 0o700 {
        return Err(WorkspaceError::OutsideRoot);
    }
    same_mount(parent, &dir)?;
    Ok(dir)
}

fn checked(dir: &File, name: &CStr, uid: u32, create: bool) -> Result<File, WorkspaceError> {
    let file = open_named(dir, name, create)?;
    verify_named(dir, name, &file, uid)?;
    Ok(file)
}

fn verify_named(dir: &File, name: &CStr, file: &File, uid: u32) -> Result<(), WorkspaceError> {
    let meta = file.metadata().map_err(map_io)?;
    let named = entries_unix::stat_at(dir.as_raw_fd(), name)?.ok_or(WorkspaceError::FileChanged)?;
    #[cfg(target_os = "linux")]
    let device = named.st_dev;
    #[cfg(target_os = "macos")]
    let device = named.st_dev as u64;
    if !meta.is_file()
        || meta.uid() != uid
        || meta.mode() & 0o7777 != 0o600
        || meta.nlink() != 1
        || named.st_ino != meta.ino()
        || device != meta.dev()
    {
        return Err(WorkspaceError::FileChanged);
    }
    same_mount(dir, file)
}

impl Directory {
    pub(super) fn open(store: &ReceiptStore) -> Result<Self, WorkspaceError> {
        let parent = &store.root.root_directory;
        let create = entries_unix::stat_at(parent.as_raw_fd(), DIRECTORY)?.is_none();
        if create {
            // SAFETY: the verified parent is pinned and DIRECTORY is a literal basename.
            if unsafe { libc::mkdirat(parent.as_raw_fd(), DIRECTORY.as_ptr(), 0o700) } != 0 {
                return Err(map_io(io::Error::last_os_error()));
            }
        }
        let root = open_directory(parent, store.uid)?;
        let guard = checked(&root, GUARD, store.uid, create)?;
        let identity = identity::file_identity(&root)?;
        let directory = Self {
            root,
            guard,
            identity,
            uid: store.uid,
        };
        if create {
            directory.guard.write_all_at(FORMAT, 0).map_err(map_io)?;
            directory.guard.sync_all().map_err(map_io)?;
            directory.root.sync_all().map_err(map_io)?;
            parent.sync_all().map_err(map_io)?;
        }
        let (_lock, dir) = directory.lock(store)?;
        Self::count(&dir)?;
        Ok(directory)
    }

    fn lock(&self, store: &ReceiptStore) -> Result<(File, File), WorkspaceError> {
        let parent = private_directory(store.root.root(), store.uid)?;
        if identity::file_identity(&parent)? != store.directory_id {
            return Err(WorkspaceError::FileChanged);
        }
        let dir = open_directory(&parent, self.uid)?;
        let lock = checked(&dir, GUARD, self.uid, false)?;
        lock_exclusive_within(&lock, Duration::from_secs(2))?;
        self.recheck(store, &dir)?;
        same(
            &self.guard.metadata().map_err(map_io)?,
            &lock.metadata().map_err(map_io)?,
        )?;
        let mut bytes = [0; FORMAT.len()];
        lock.read_exact_at(&mut bytes, 0).map_err(map_io)?;
        if lock.metadata().map_err(map_io)?.len() != FORMAT.len() as u64 || bytes != FORMAT {
            return Err(WorkspaceError::FileChanged);
        }
        Ok((lock, dir))
    }

    fn recheck(&self, store: &ReceiptStore, dir: &File) -> Result<(), WorkspaceError> {
        recheck_root(&store.root)?;
        let current = open_directory(&store.root.root_directory, self.uid)?;
        same(
            &current.metadata().map_err(map_io)?,
            &self.root.metadata().map_err(map_io)?,
        )?;
        verify_named(dir, GUARD, &self.guard, self.uid)
    }

    fn count(dir: &File) -> Result<usize, WorkspaceError> {
        // A fresh directory description is used for each transaction. Never rely
        // on a process-local counter after another process settles a receipt.
        let (names, truncated) = entries_unix::bounded_names(dir.as_raw_fd(), CAPACITY + 1)?;
        if truncated {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let mut count = 0;
        for name in names {
            if name.as_c_str() == GUARD {
                continue;
            }
            if !name
                .to_str()
                .ok()
                .and_then(|n| n.strip_prefix(PREFIX))
                .is_some_and(valid_digest)
            {
                return Err(WorkspaceError::FileChanged);
            }
            count += 1;
        }
        if count > CAPACITY {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        Ok(count)
    }

    fn name(id: &str) -> Result<CString, WorkspaceError> {
        CString::new(v2_slot_name(id)).map_err(|_| WorkspaceError::OutsideRoot)
    }

    fn proof(&self, store: &ReceiptStore, claim: &Publication<'_>) -> Proof {
        Proof::new(
            claim,
            &format!("v2:{}:{}", store.directory_id, self.identity),
        )
    }

    fn transact(
        &self,
        store: &ReceiptStore,
        claim: &Publication<'_>,
        stage: Option<StagedCreate>,
        retire: bool,
    ) -> Result<PublicationStatus, WorkspaceError> {
        let (_lock, dir) = self.lock(store)?;
        let name = Self::name(claim.id)?;
        let proof = self.proof(store, claim);
        if let Some(stage) = &stage {
            stage.verify_claim(claim)?;
        }
        if entries_unix::stat_at(dir.as_raw_fd(), &name)?.is_some() {
            let file = checked(&dir, &name, self.uid, false)?;
            let result = read_status(&file, &proof)?;
            if retire {
                if result != PublicationStatus::Confirmed {
                    return Ok(PublicationStatus::Unknown);
                }
                self.recheck(store, &dir)?;
                verify_named(&dir, &name, &file, self.uid)?;
                // SAFETY: lock is held, the directory descriptor is pinned, and
                // this hash-only name still refers to the verified committed slot.
                if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) } != 0 {
                    return Err(map_io(io::Error::last_os_error()));
                }
                dir.sync_all().map_err(map_io)?;
                self.recheck(store, &dir)?;
                return Ok(PublicationStatus::Retired);
            }
            file.sync_all().map_err(map_io)?;
            self.recheck(store, &dir)?;
            return Ok(result);
        }
        if retire {
            // Includes an interrupted prior unlink. Flush it without creating or
            // altering anything; an absent ticket is never publication proof.
            dir.sync_all().map_err(map_io)?;
            self.recheck(store, &dir)?;
            return Ok(PublicationStatus::Retired);
        }
        let Some(stage) = stage else {
            return Ok(PublicationStatus::Unknown);
        };
        if Self::count(&dir)? >= CAPACITY {
            return Ok(PublicationStatus::Capacity);
        }
        let file = checked(&dir, &name, self.uid, true)?;
        file.write_all_at(&proof.pending(), 0).map_err(map_io)?;
        file.sync_all().map_err(map_io)?;
        dir.sync_all().map_err(map_io)?;
        self.recheck(store, &dir)?;
        verify_named(&dir, &name, &file, self.uid)?;
        let result = stage.publish_synced(claim.revision)?;
        let terminal = proof.seal(result);
        file.write_all_at(&terminal, TERMINAL_OFFSET)
            .map_err(map_io)?;
        file.sync_all().map_err(map_io)?;
        file.write_all_at(&proof.committed(&terminal), COMMITTED_OFFSET)
            .map_err(map_io)?;
        file.sync_all().map_err(map_io)?;
        verify_named(&dir, &name, &file, self.uid)?;
        self.recheck(store, &dir)?;
        Ok(result)
    }
}

fn read_status(file: &File, proof: &Proof) -> Result<PublicationStatus, WorkspaceError> {
    if file.metadata().map_err(map_io)?.len() != SLOT as u64 {
        return Err(WorkspaceError::FileChanged);
    }
    let mut entry = [0; SLOT];
    file.read_exact_at(&mut entry, 0).map_err(map_io)?;
    Ok(proof.slot_status(&entry))
}

impl ReceiptStore {
    pub(crate) fn recyclable(&self) -> bool {
        self.recyclable.is_some()
    }

    pub(crate) fn v2_suffix(id: &str) -> Option<&str> {
        super::super::super::scoped_receipt_proof::v2_suffix(id)
    }

    pub(crate) fn transact_v2(
        &self,
        claim: &Publication<'_>,
        stage: Option<(StagedCreate, &str)>,
        retire: bool,
    ) -> Result<PublicationStatus, WorkspaceError> {
        Self::v2_suffix(claim.id).ok_or(WorkspaceError::ReadLeaseUnknown)?;
        let stage = match stage {
            Some((stage, handle)) if !retire && v2_handle_matches(claim.id, handle) => Some(stage),
            Some(_) => return Err(WorkspaceError::ReadLeaseUnknown),
            None => None,
        };
        self.recyclable
            .as_ref()
            .ok_or(WorkspaceError::FileChanged)?
            .transact(self, claim, stage, retire)
    }
}

#[cfg(test)]
#[path = "scoped.receipt.v2.tests.rs"]
mod tests;
