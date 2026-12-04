#[path = "sender.scan.rs"]
mod scan;

use std::collections::HashSet;

use bigbud_protocol::{v1, v1::frame::Payload};
use bigbud_transfer::{Entry, EntrySkip, TransferError, manifest_digest, validate_relative};

use crate::transfer::limits::{MAX_TRANSFER_ENTRIES, MAX_TRANSFER_TOTAL_BYTES};
use crate::workspace::{WorkspaceError, WorkspaceRoot};

pub struct ScannedManifest {
    pub entries: Vec<Entry>,
    pub source_paths: Vec<Vec<u8>>,
    pub digest: [u8; 32],
    pub total_bytes: u64,
}

impl ScannedManifest {
    pub fn manifest_frames(
        &self,
        transfer_id: &[u8; 16],
    ) -> Result<Vec<v1::Frame>, WorkspaceError> {
        let mut frames = Vec::new();
        self.stream_manifest(transfer_id, &mut |frame| {
            frames.push(frame);
            true
        })?;
        Ok(frames)
    }

    pub fn stream_manifest(
        &self,
        transfer_id: &[u8; 16],
        emit: &mut impl FnMut(v1::Frame) -> bool,
    ) -> Result<(), WorkspaceError> {
        const MAX_BATCH_ENTRIES: usize = 512;
        const MAX_BATCH_BYTES: usize = 768 * 1024;
        const ENTRY_OVERHEAD: usize = 64;

        let mut current = Vec::new();
        let mut encoded_estimate = 64usize;
        let mut sequence = 0u32;
        for (index, entry) in self.entries.iter().enumerate() {
            let entry_estimate = entry
                .relative_path
                .len()
                .saturating_add(entry.link_target.as_ref().map_or(0, Vec::len))
                .saturating_add(ENTRY_OVERHEAD);
            if entry_estimate.saturating_add(64) > MAX_BATCH_BYTES {
                return Err(WorkspaceError::TransferLimitExceeded);
            }
            if !current.is_empty()
                && (current.len() >= MAX_BATCH_ENTRIES
                    || encoded_estimate.saturating_add(entry_estimate) > MAX_BATCH_BYTES)
            {
                if !emit(manifest_frame(transfer_id, sequence, current, false, &[])) {
                    return Err(WorkspaceError::Io(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "transfer manifest consumer closed",
                    )));
                }
                sequence = sequence
                    .checked_add(1)
                    .ok_or(WorkspaceError::TransferLimitExceeded)?;
                current = Vec::new();
                encoded_estimate = 64;
            }
            encoded_estimate = encoded_estimate.saturating_add(entry_estimate);
            let skip = match entry.skip {
                EntrySkip::None => 1,
                EntrySkip::SpecialFile => 2,
                EntrySkip::UnsafeSymlink => 3,
                EntrySkip::Unreadable => 4,
            };
            current.push(v1::TransferEntry {
                index: u32::try_from(index).map_err(|_| WorkspaceError::TransferLimitExceeded)?,
                relative_path: entry.relative_path.clone(),
                kind: entry.kind as i32,
                size: entry.size,
                mode: entry.mode,
                mtime_ns: entry.mtime_ns,
                link_target: entry.link_target.clone().unwrap_or_default(),
                skip,
            });
        }
        if !emit(manifest_frame(
            transfer_id,
            sequence,
            current,
            true,
            &self.digest,
        )) {
            return Err(WorkspaceError::Io(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "transfer manifest consumer closed",
            )));
        }
        Ok(())
    }
}

fn manifest_frame(
    transfer_id: &[u8; 16],
    sequence: u32,
    entries: Vec<v1::TransferEntry>,
    last: bool,
    digest: &[u8],
) -> v1::Frame {
    v1::Frame {
        payload: Some(Payload::TransferManifest(Box::new(v1::TransferManifest {
            transfer_id: transfer_id.to_vec(),
            seq: sequence,
            entries,
            last,
            manifest_digest: digest.to_vec(),
        }))),
    }
}

pub fn scan_sources(
    workspace: &WorkspaceRoot,
    sources: &[Vec<u8>],
) -> Result<ScannedManifest, WorkspaceError> {
    if sources.is_empty() {
        return Err(WorkspaceError::InvalidPath(
            "transfer source list is empty".to_owned(),
        ));
    }
    let mut output = scan::ScanOutput {
        entries: Vec::new(),
        source_paths: Vec::new(),
        total_bytes: 0,
    };
    let mut root_names = HashSet::new();
    for source in sources {
        validate_relative(source).map_err(|_| {
            WorkspaceError::InvalidPath(String::from_utf8_lossy(source).into_owned())
        })?;
        let basename = source
            .rsplit(|byte| *byte == b'/')
            .next()
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                WorkspaceError::InvalidPath(String::from_utf8_lossy(source).into_owned())
            })?;
        let mut manifest_root = basename.to_vec();
        let mut attempt = 1u32;
        while !root_names.insert(manifest_root.clone()) {
            attempt = attempt
                .checked_add(1)
                .ok_or(WorkspaceError::TransferLimitExceeded)?;
            if attempt > 100 {
                return Err(WorkspaceError::AlreadyExists);
            }
            manifest_root = super::names::renamed_name(basename, attempt);
        }
        scan::scan_entry(workspace, source, source, manifest_root, 0, &mut output)?;
    }
    let digest = manifest_digest(&output.entries).map_err(map_manifest_error)?;
    Ok(ScannedManifest {
        entries: output.entries,
        source_paths: output.source_paths,
        digest,
        total_bytes: output.total_bytes,
    })
}

fn map_manifest_error(error: TransferError) -> WorkspaceError {
    match error {
        TransferError::ManifestTooLarge => WorkspaceError::TransferLimitExceeded,
        TransferError::InvalidPath => {
            WorkspaceError::InvalidPath("invalid transfer manifest path".to_owned())
        }
        _ => WorkspaceError::TransferLimitExceeded,
    }
}

pub(super) fn account_entry(
    entries: &mut Vec<Entry>,
    source_paths: &mut Vec<Vec<u8>>,
    total_bytes: &mut u64,
    source_path: &[u8],
    entry: Entry,
) -> Result<(), WorkspaceError> {
    if entries.len() >= MAX_TRANSFER_ENTRIES {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    let total = total_bytes
        .checked_add(entry.size)
        .ok_or(WorkspaceError::TransferLimitExceeded)?;
    if total > MAX_TRANSFER_TOTAL_BYTES {
        return Err(WorkspaceError::TransferLimitExceeded);
    }
    *total_bytes = total;
    source_paths.push(source_path.to_vec());
    entries.push(entry);
    Ok(())
}
