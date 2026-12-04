//! Owner-private proxy command approvals (v1.proxy_approval.proto).
//!
//! One 0600 file in a 0700 `proxy-approvals` directory under the owner state
//! directory, replaced atomically, one line per approval:
//! `v1 <kind> <target> <sha256 hex> <path hex> <text hex>`. It is bounded; a
//! malformed or foreign-owned record is unavailable storage, never a partial
//! approval.

use super::peer_store::write_private;
use super::trusted_targets::owner_private_dir;
use crate::config::proxy_gate::{ApprovalRecord, ProxyKind};
use crate::v1::ErrorCode;
use std::{
    fs::OpenOptions,
    io::{self, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const RECORD_DIR: &str = "proxy-approvals";
const RECORD_FILE: &str = "approvals";
pub(super) const MAX_APPROVALS: usize = 128;
const RECORD_LIMIT: u64 = 1024 * 1024;
const STORAGE: ErrorCode = ErrorCode::StorageUnavailable;

fn record_path(state: &Path) -> Result<PathBuf, ErrorCode> {
    Ok(owner_private_dir(state, RECORD_DIR)?.join(RECORD_FILE))
}

/// Every approval, in the order recorded; a missing record is empty.
pub(crate) fn read(state: &Path) -> Result<Vec<ApprovalRecord>, ErrorCode> {
    let path = record_path(state)?;
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
    {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(STORAGE),
        Ok(file) => file,
    };
    // SAFETY: geteuid takes no arguments and observes only the current process.
    let uid = unsafe { libc::geteuid() };
    let meta = file.metadata().map_err(|_| STORAGE)?;
    if !meta.is_file() || meta.uid() != uid || meta.nlink() != 1 || meta.mode() & 0o077 != 0 {
        return Err(STORAGE);
    }
    let mut text = String::new();
    file.take(RECORD_LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| STORAGE)?;
    if text.len() as u64 > RECORD_LIMIT {
        return Err(STORAGE);
    }
    let records = text
        .lines()
        .map(parse)
        .collect::<Option<Vec<_>>>()
        .ok_or(STORAGE)?;
    if records.len() > MAX_APPROVALS {
        return Err(STORAGE);
    }
    Ok(records)
}

fn write(state: &Path, records: &[ApprovalRecord]) -> Result<(), ErrorCode> {
    let mut text = String::new();
    for record in records {
        text.push_str(&format(record).ok_or(ErrorCode::OperationDenied)?);
        text.push('\n');
    }
    write_private(&record_path(state)?, &text).map_err(|_| STORAGE)
}

/// Adds `record` (replacing an older approval of the same target, kind and
/// text). A full store refuses rather than dropping another approval.
pub(crate) fn approve(state: &Path, record: ApprovalRecord) -> Result<(), ErrorCode> {
    let mut records = read(state)?;
    records.retain(|known| {
        !(known.target == record.target && known.kind == record.kind && known.text == record.text)
    });
    if records.len() >= MAX_APPROVALS {
        return Err(ErrorCode::OperationDenied);
    }
    records.push(record);
    write(state, &records)
}

/// Removes every approval of `target`; returns what remains.
pub(crate) fn revoke(state: &Path, target: &str) -> Result<Vec<ApprovalRecord>, ErrorCode> {
    let mut records = read(state)?;
    records.retain(|known| known.target != target);
    write(state, &records)?;
    Ok(records)
}

fn format(record: &ApprovalRecord) -> Option<String> {
    let path = record.path.to_str()?;
    if !crate::config::safe_token(&record.target, 255) {
        return None;
    }
    Some(format!(
        "v1 {} {} {} {} {}",
        record.kind.label(),
        record.target,
        hex(&record.digest),
        hex(path.as_bytes()),
        hex(record.text.as_bytes()),
    ))
}

fn parse(line: &str) -> Option<ApprovalRecord> {
    let mut fields = line.split(' ');
    let (Some("v1"), Some(kind), Some(target), Some(digest), Some(path), Some(text), None) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return None;
    };
    if !crate::config::safe_token(target, 255) {
        return None;
    }
    let path = PathBuf::from(String::from_utf8(unhex(path)?).ok()?);
    if !path.is_absolute() {
        return None;
    }
    Some(ApprovalRecord {
        target: target.to_owned(),
        kind: ProxyKind::from_label(kind)?,
        text: String::from_utf8(unhex(text)?).ok()?,
        path,
        digest: unhex(digest)?.try_into().ok()?,
    })
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(text.get(index..index + 2)?, 16).ok())
        .collect()
}

#[cfg(test)]
#[path = "proxy_approvals.tests.rs"]
mod tests;
