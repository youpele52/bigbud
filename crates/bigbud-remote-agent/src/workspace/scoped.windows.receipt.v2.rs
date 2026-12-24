//! Windows v2 receipts: one owner-only, exclusively-created slot file per hashed ticket in an
//! owner-only directory, as on Unix (`scoped.receipt.v2.rs`). The only reclamation is deleting
//! an exact committed confirmation, by handle, under the format file's lock. A retired slot
//! is never rewritten in place.

use std::fs::File;
use std::os::windows::io::OwnedHandle;

use super::super::super::scoped_receipt_proof::{
    CAPACITY, COMMITTED_OFFSET, Proof, SLOT, TERMINAL_OFFSET, V2_DIRECTORY, V2_FORMAT, V2_GUARD,
    V2_PREFIX, v2_handle_matches, v2_slot_name, v2_suffix, valid_digest,
};
use super::super::directory::bounded_names;
use super::super::handle::Kind;
use super::super::root::stable_identity_of;
use super::{
    Publication, PublicationStatus, ReceiptStore, StagedCreate, Use, WorkspaceError, entry, exists,
    lock_within, map_io, name_of, private_root, publish, read_at, same, verify_named, write_at,
};

pub(super) struct Directory {
    root: OwnedHandle,
    guard: File,
    identity: String,
}

impl Directory {
    pub(super) fn open(store: &ReceiptStore) -> Result<Self, WorkspaceError> {
        let parent = &store.root.handle;
        let name = name_of(V2_DIRECTORY)?;
        let create = !exists(parent, name)?;
        let root = entry(parent, name, Use::Directory, &store.user, create)?;
        let guard_name = name_of(V2_GUARD)?;
        let guard = File::from(entry(&root, guard_name, Use::File, &store.user, create)?);
        let directory = Self {
            identity: stable_identity_of(&root)?,
            root,
            guard,
        };
        if create {
            write_at(&directory.guard, V2_FORMAT, 0)?;
            directory.guard.sync_all().map_err(map_io)?;
            publish::flush_directory(&directory.root).map_err(map_io)?;
            publish::flush_directory(parent).map_err(map_io)?;
        }
        let (_lock, dir) = directory.lock(store)?;
        Self::count(&dir)?;
        Ok(directory)
    }

    #[cfg(test)]
    pub(super) fn identity(&self) -> &str {
        &self.identity
    }

    /// Locks a fresh guard handle reached through a fresh walk, and returns the directory.
    fn lock(&self, store: &ReceiptStore) -> Result<(OwnedHandle, OwnedHandle), WorkspaceError> {
        let fresh = private_root(&store.root, &store.user)?;
        if stable_identity_of(&fresh.handle)? != store.directory_id {
            return Err(WorkspaceError::FileChanged);
        }
        let dir = entry(
            &fresh.handle,
            name_of(V2_DIRECTORY)?,
            Use::Directory,
            &store.user,
            false,
        )?;
        same(&dir, &self.root)?;
        let lock = entry(&dir, name_of(V2_GUARD)?, Use::File, &store.user, false)?;
        lock_within(&lock)?;
        self.recheck(store, &dir)?;
        same(&self.guard, &lock)?;
        let mut bytes = [0; V2_FORMAT.len()];
        let lock = File::from(lock);
        read_at(&lock, &mut bytes, 0)?;
        if lock.metadata().map_err(map_io)?.len() != V2_FORMAT.len() as u64 || bytes != V2_FORMAT {
            return Err(WorkspaceError::FileChanged);
        }
        Ok((OwnedHandle::from(lock), dir))
    }

    fn recheck(&self, store: &ReceiptStore, dir: &OwnedHandle) -> Result<(), WorkspaceError> {
        store.root.recheck()?;
        let name = name_of(V2_DIRECTORY)?;
        verify_named(
            &store.root.handle,
            name,
            Kind::Directory,
            &self.root,
            &store.user,
        )?;
        verify_named(
            dir,
            name_of(V2_GUARD)?,
            Kind::File,
            &self.guard,
            &store.user,
        )
    }

    /// Counts slots from a fresh listing; never a process-local counter.
    fn count(dir: &OwnedHandle) -> Result<usize, WorkspaceError> {
        let (names, truncated) = bounded_names(dir, CAPACITY + 1, true)?;
        if truncated {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let guard = name_of(V2_GUARD)?;
        let mut count = 0;
        for name in names.iter().filter(|name| name.as_str() != guard) {
            if !name.strip_prefix(V2_PREFIX).is_some_and(valid_digest) {
                return Err(WorkspaceError::FileChanged);
            }
            count += 1;
        }
        if count > CAPACITY {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        Ok(count)
    }

    fn transact(
        &self,
        store: &ReceiptStore,
        claim: &Publication<'_>,
        stage: Option<StagedCreate>,
        retire: bool,
    ) -> Result<PublicationStatus, WorkspaceError> {
        let (_lock, dir) = self.lock(store)?;
        let name = v2_slot_name(claim.id);
        let proof = Proof::new(
            claim,
            &format!("v2:{}:{}", store.directory_id, self.identity),
        );
        if let Some(stage) = &stage {
            stage.verify_claim(claim)?;
        }
        if exists(&dir, &name)? {
            // Only a retire asks for DELETE, so a status read never conflicts with a scanner.
            let usage = if retire { Use::Slot } else { Use::File };
            let slot = entry(&dir, &name, usage, &store.user, false)?;
            let result = read_status(&File::from(slot.try_clone().map_err(map_io)?), &proof)?;
            if retire {
                if result != PublicationStatus::Confirmed {
                    return Ok(PublicationStatus::Unknown);
                }
                self.recheck(store, &dir)?;
                verify_named(&dir, &name, Kind::File, &slot, &store.user)?;
                // Deleting through the verified handle cannot remove a different entry. POSIX
                // semantics free the name at once even if a scanner still holds the file.
                publish::delete_now(&slot).map_err(map_io)?;
                drop(slot);
                publish::flush_directory(&dir).map_err(map_io)?;
                self.recheck(store, &dir)?;
                return Ok(PublicationStatus::Retired);
            }
            publish::flush(&slot).map_err(map_io)?;
            self.recheck(store, &dir)?;
            return Ok(result);
        }
        if retire {
            // Includes an interrupted earlier delete. Flush without creating anything; an
            // absent ticket is never publication proof.
            publish::flush_directory(&dir).map_err(map_io)?;
            self.recheck(store, &dir)?;
            return Ok(PublicationStatus::Retired);
        }
        let Some(stage) = stage else {
            return Ok(PublicationStatus::Unknown);
        };
        if Self::count(&dir)? >= CAPACITY {
            return Ok(PublicationStatus::Capacity);
        }
        let slot = File::from(entry(&dir, &name, Use::Slot, &store.user, true)?);
        write_at(&slot, &proof.pending(), 0)?;
        slot.sync_all().map_err(map_io)?;
        publish::flush_directory(&dir).map_err(map_io)?;
        self.recheck(store, &dir)?;
        verify_named(&dir, &name, Kind::File, &slot, &store.user)?;
        let result = stage.publish_synced(claim.revision)?;
        let terminal = proof.seal(result);
        write_at(&slot, &terminal, TERMINAL_OFFSET)?;
        slot.sync_all().map_err(map_io)?;
        write_at(&slot, &proof.committed(&terminal), COMMITTED_OFFSET)?;
        slot.sync_all().map_err(map_io)?;
        verify_named(&dir, &name, Kind::File, &slot, &store.user)?;
        self.recheck(store, &dir)?;
        Ok(result)
    }
}

fn read_status(file: &File, proof: &Proof) -> Result<PublicationStatus, WorkspaceError> {
    if file.metadata().map_err(map_io)?.len() != SLOT as u64 {
        return Err(WorkspaceError::FileChanged);
    }
    let mut slot = [0; SLOT];
    read_at(file, &mut slot, 0)?;
    Ok(proof.slot_status(&slot))
}

pub(super) fn transact(
    store: &ReceiptStore,
    claim: &Publication<'_>,
    stage: Option<(StagedCreate, &str)>,
    retire: bool,
) -> Result<PublicationStatus, WorkspaceError> {
    v2_suffix(claim.id).ok_or(WorkspaceError::ReadLeaseUnknown)?;
    let stage = match stage {
        Some((stage, handle)) if !retire && v2_handle_matches(claim.id, handle) => Some(stage),
        Some(_) => return Err(WorkspaceError::ReadLeaseUnknown),
        None => None,
    };
    store
        .recyclable
        .as_ref()
        .ok_or(WorkspaceError::FileChanged)?
        .transact(store, claim, stage, retire)
}
