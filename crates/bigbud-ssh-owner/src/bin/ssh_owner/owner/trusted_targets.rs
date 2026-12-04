//! Owner-private verified-target record (v1.trusted_targets.proto).
//!
//! The production owner appends a target id when `approve_trust` succeeds or
//! `inspect_trust` answers `verified`, so the backend can recognise a host
//! verified in an earlier run as a bigbud target after a restart. The record
//! lives in a 0700 directory under the owner state directory as one 0600 file
//! replaced atomically; it is never derived from `known_hosts`. It is bounded:
//! once full it keeps its entries and records nothing more.

use super::{ErrorCode, Outcome, peer_store::write_private};
use crate::v1::TrustedTargets;
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{self, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const RECORD_DIR: &str = "trusted-targets";
const RECORD_FILE: &str = "targets";
pub(super) const MAX_TARGETS: usize = 256;
const MAX_TARGET_BYTES: usize = 512;
const RECORD_LIMIT: u64 = (MAX_TARGETS * (MAX_TARGET_BYTES + 1)) as u64;

/// Only printable, bounded `ssh:` execution target ids are recorded or listed.
fn valid_target(target: &str) -> bool {
    target.starts_with("ssh:")
        && target.len() > 4
        && target.len() <= MAX_TARGET_BYTES
        && target.bytes().all(|byte| (0x21..0x7f).contains(&byte))
}

fn private_dir(state: &Path) -> Result<PathBuf, ErrorCode> {
    owner_private_dir(state, RECORD_DIR)
}

/// A 0700 directory under the owner state directory, owned by this uid.
/// Shared with the proxy approval store (`owner/proxy_approvals.rs`).
pub(super) fn owner_private_dir(state: &Path, name: &str) -> Result<PathBuf, ErrorCode> {
    let directory = state.join(name);
    match DirBuilder::new().mode(0o700).create(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(ErrorCode::StorageUnavailable),
    }
    // SAFETY: geteuid takes no arguments and observes only the current process.
    let uid = unsafe { libc::geteuid() };
    let meta = fs::symlink_metadata(&directory).map_err(|_| ErrorCode::StorageUnavailable)?;
    if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(ErrorCode::StorageUnavailable);
    }
    Ok(directory)
}

/// Every recorded id, sorted and unique; a missing record is empty.
pub(super) fn read(state: &Path) -> Result<Vec<String>, ErrorCode> {
    let path = private_dir(state)?.join(RECORD_FILE);
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
    {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(ErrorCode::StorageUnavailable),
        Ok(file) => file,
    };
    // SAFETY: geteuid takes no arguments and observes only the current process.
    let uid = unsafe { libc::geteuid() };
    let meta = file.metadata().map_err(|_| ErrorCode::StorageUnavailable)?;
    if !meta.is_file() || meta.uid() != uid || meta.nlink() != 1 || meta.mode() & 0o077 != 0 {
        return Err(ErrorCode::StorageUnavailable);
    }
    let mut text = String::new();
    file.take(RECORD_LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| ErrorCode::StorageUnavailable)?;
    if text.len() as u64 > RECORD_LIMIT {
        return Err(ErrorCode::StorageUnavailable);
    }
    let mut targets: Vec<String> = text.lines().map(str::to_owned).collect();
    if targets.len() > MAX_TARGETS || !targets.iter().all(|target| valid_target(target)) {
        return Err(ErrorCode::StorageUnavailable);
    }
    targets.sort();
    targets.dedup();
    Ok(targets)
}

/// Adds `target` unless it is already recorded or the record is full.
pub(super) fn record(state: &Path, target: &str) -> Result<(), ErrorCode> {
    if !valid_target(target) {
        return Err(ErrorCode::OperationDenied);
    }
    let mut targets = read(state)?;
    if targets.iter().any(|known| known == target) || targets.len() >= MAX_TARGETS {
        return Ok(());
    }
    targets.push(target.to_owned());
    let mut text = targets.join("\n");
    text.push('\n');
    write_private(&private_dir(state)?.join(RECORD_FILE), &text)
        .map_err(|_| ErrorCode::StorageUnavailable)
}

/// `list_trusted_targets` (Request 210): owner-wide and read-only.
pub(super) fn list(state: Option<&Path>) -> Result<Outcome, ErrorCode> {
    let state = state.ok_or(ErrorCode::OperationDenied)?;
    Ok(Outcome::TrustedTargets(TrustedTargets {
        target_ids: read(state)?,
    }))
}

#[cfg(test)]
#[path = "trusted_targets.tests.rs"]
mod tests;
