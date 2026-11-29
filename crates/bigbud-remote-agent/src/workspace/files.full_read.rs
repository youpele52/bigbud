//! E4b full reads: one descriptor per lease, served in parts, hashed as served.
//!
//! A full read opens the file once (offset 0) and keeps that descriptor, so a rename over
//! the path never mixes two versions. Every part re-checks the descriptor's size, mtime,
//! ctime and identity; a change refuses the part with `FileChanged`. The final part also
//! checks, without opening anything, that the path still names the same unchanged file, and
//! for files up to `FULL_READ_REHASH_MAX_BYTES` hashes the descriptor again. It returns the
//! SHA-256 of every byte the lease served. Leases are bounded per session and expire when
//! idle; a lease dropped that way is refused `ReadLeaseEvicted`, not "changed", and a client
//! that stops early (too large, binary, cancelled) releases its lease explicitly.

use std::collections::{HashMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::files_full_read_version::{FileVersion, named_version, read_at_full, verify_served};
use super::{WorkspaceError, WorkspaceRoot, map_io};

/// One part: 1 MiB less room for the frame envelope under the 1 MiB agent frame cap.
pub const FULL_READ_PART_BYTES: usize = 1024 * 1024 - 16 * 1024;
/// Concurrent full reads one session keeps; the least recently used is dropped past it.
pub const MAX_FULL_READ_LEASES: usize = 8;
/// An idle lease is dropped (and its descriptor closed) after this long.
pub const FULL_READ_LEASE_IDLE: Duration = Duration::from_secs(120);
/// How many dropped lease ids are remembered, to answer `ReadLeaseEvicted` for them.
const REMEMBERED_EVICTIONS: usize = 64;

/// One served part of a full read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FullReadPart {
    pub bytes: Vec<u8>,
    pub total_bytes: u64,
    pub truncated: bool,
    pub modified_unix_ns: u64,
    /// Present on the final part only.
    pub sha256: Option<[u8; 32]>,
}

struct Lease {
    workspace_handle: String,
    path: OsString,
    file: File,
    version: FileVersion,
    next_offset: u64,
    hasher: Sha256,
    last_used: Instant,
}

/// The session's open full reads, keyed by the client's lease id.
#[derive(Default)]
pub struct FullReadLeases {
    leases: HashMap<String, Lease>,
    evicted: VecDeque<String>,
}

/// Which lease a request names, and where.
pub struct FullReadRequest<'a> {
    pub workspace_handle: &'a str,
    pub lease: &'a str,
    /// Any path bytes (E4d: names that aren't UTF-8 are read by their bytes).
    pub path: &'a OsStr,
    pub offset: u64,
    pub max_bytes: usize,
}

impl FullReadLeases {
    pub fn len(&self) -> usize {
        self.leases.len()
    }

    pub fn is_empty(&self) -> bool {
        self.leases.is_empty()
    }

    /// Drops a lease the client no longer needs; true when it was open.
    pub fn release(&mut self, lease: &str) -> bool {
        self.leases.remove(lease).is_some()
    }

    /// Serves the next part. Offset 0 (re)opens the lease; any later offset must be the
    /// lease's next one. A refused part drops the lease, so the client starts again.
    pub fn read(
        &mut self,
        workspace: &WorkspaceRoot,
        request: &FullReadRequest<'_>,
        now: Instant,
    ) -> Result<FullReadPart, WorkspaceError> {
        self.expire(now);
        if request.offset == 0 {
            self.leases.remove(request.lease);
            let lease = open_lease(workspace, request, now)?;
            self.make_room();
            self.leases.insert(request.lease.to_owned(), lease);
        }
        let Some(lease) = self.leases.get_mut(request.lease) else {
            return Err(if self.evicted.iter().any(|id| id == request.lease) {
                WorkspaceError::ReadLeaseEvicted
            } else {
                WorkspaceError::ReadLeaseUnknown
            });
        };
        if lease.workspace_handle != request.workspace_handle
            || lease.path.as_os_str() != request.path
            || lease.next_offset != request.offset
        {
            self.leases.remove(request.lease);
            return Err(WorkspaceError::ReadLeaseUnknown);
        }
        let result = serve(workspace, lease, request.max_bytes, now);
        if !matches!(&result, Ok(part) if part.truncated) {
            self.leases.remove(request.lease);
        }
        result
    }

    fn remember_eviction(&mut self, id: String) {
        if self.evicted.len() >= REMEMBERED_EVICTIONS {
            self.evicted.pop_front();
        }
        self.evicted.push_back(id);
    }

    fn expire(&mut self, now: Instant) {
        let idle: Vec<String> = self
            .leases
            .iter()
            .filter(|(_, lease)| {
                now.checked_duration_since(lease.last_used)
                    .is_some_and(|idle| idle >= FULL_READ_LEASE_IDLE)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            self.leases.remove(&id);
            self.remember_eviction(id);
        }
    }

    fn make_room(&mut self) {
        while self.leases.len() >= MAX_FULL_READ_LEASES {
            let oldest = self
                .leases
                .iter()
                .min_by_key(|(_, lease)| lease.last_used)
                .map(|(id, _)| id.clone());
            let Some(id) = oldest else { break };
            self.leases.remove(&id);
            self.remember_eviction(id);
        }
    }
}

fn open_lease(
    workspace: &WorkspaceRoot,
    request: &FullReadRequest<'_>,
    now: Instant,
) -> Result<Lease, WorkspaceError> {
    let file = workspace.open_file_os(request.path)?;
    let version = FileVersion::of(&file.metadata().map_err(map_io)?)?;
    Ok(Lease {
        workspace_handle: request.workspace_handle.to_owned(),
        path: request.path.to_owned(),
        file,
        version,
        next_offset: 0,
        hasher: Sha256::new(),
        last_used: now,
    })
}

fn serve(
    workspace: &WorkspaceRoot,
    lease: &mut Lease,
    max_bytes: usize,
    now: Instant,
) -> Result<FullReadPart, WorkspaceError> {
    lease.last_used = now;
    if FileVersion::of(&lease.file.metadata().map_err(map_io)?)? != lease.version {
        return Err(WorkspaceError::FileChanged);
    }
    let size = lease.version.size;
    let remaining = size.saturating_sub(lease.next_offset);
    let want = usize::try_from(remaining)
        .unwrap_or(usize::MAX)
        .min(max_bytes.clamp(1, FULL_READ_PART_BYTES));
    let mut bytes = vec![0; want];
    let filled = read_at_full(&lease.file, &mut bytes, lease.next_offset)?;
    if filled != want {
        // The file shrank under this descriptor.
        return Err(WorkspaceError::FileChanged);
    }
    lease.hasher.update(&bytes);
    lease.next_offset = lease.next_offset.saturating_add(want as u64);
    let truncated = lease.next_offset < size;
    let sha256 = if truncated {
        None
    } else {
        Some(finish(workspace, lease)?)
    };
    Ok(FullReadPart {
        bytes,
        total_bytes: size,
        truncated,
        modified_unix_ns: lease.version.modified_unix_ns,
        sha256,
    })
}

/// Unchanged through the last byte, the path still names this very file, and (for files up
/// to `FULL_READ_REHASH_MAX_BYTES`) the descriptor still holds the bytes that were served.
fn finish(workspace: &WorkspaceRoot, lease: &mut Lease) -> Result<[u8; 32], WorkspaceError> {
    let after = FileVersion::of(&lease.file.metadata().map_err(map_io)?)?;
    if after != lease.version || named_version(workspace, &lease.path)? != lease.version {
        return Err(WorkspaceError::FileChanged);
    }
    let served: [u8; 32] = std::mem::take(&mut lease.hasher).finalize().into();
    verify_served(&lease.file, lease.version.size, &served)?;
    Ok(served)
}
