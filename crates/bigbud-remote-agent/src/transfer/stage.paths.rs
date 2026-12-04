use std::collections::{HashMap, HashSet};
use std::fs::File;

use crate::workspace::WorkspaceError;
use bigbud_transfer::{Entry, EntryKind, EntrySkip, manifest_digest, validate_relative};

use super::super::limits::MAX_TRANSFER_ENTRIES;
use super::super::names::renamed_component;
use super::{TransferStage, read_marker, verify_private_directory};

#[path = "stage.paths.probe.rs"]
mod probe;
#[path = "stage.paths.store.rs"]
mod store;

const MAX_RENAME_ATTEMPTS: u8 = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedManifestPath {
    pub index: u32,
    pub relative_path: Vec<u8>,
    /// Zero means unchanged; nonzero values identify the selected U1 suffix attempt.
    pub rename_attempt: u8,
}

impl TransferStage {
    /// Resolves all manifest paths through filesystem-backed reservations and replays the result.
    pub fn resolve_manifest_paths(
        &self,
        entries: &[Entry],
        digest: &[u8; 32],
    ) -> Result<Vec<ResolvedManifestPath>, WorkspaceError> {
        if entries.len() > MAX_TRANSFER_ENTRIES {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let attempts = self.read_path_attempts(digest, entries.len())?;
        self.resolve_paths(entries, digest, attempts)
    }

    pub(crate) fn load_commit_manifest(
        &self,
        journal: &bigbud_transfer::TransferJournal,
        max_entries: usize,
        max_total: u64,
    ) -> Result<(Vec<Entry>, Vec<ResolvedManifestPath>), WorkspaceError> {
        if journal.transfer_id != *self.transfer_id()
            || journal.entries.len() > max_entries.min(MAX_TRANSFER_ENTRIES)
        {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let (entries, attempts) =
            self.read_commit_entries(&journal.manifest_digest, journal.entries.len())?;
        let total = entries
            .iter()
            .try_fold(0u64, |sum, entry| sum.checked_add(entry.size))
            .ok_or(WorkspaceError::TransferLimitExceeded)?;
        if total > max_total {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let paths = self.resolve_paths(&entries, &journal.manifest_digest, Some(attempts))?;
        Ok((entries, paths))
    }

    fn resolve_paths(
        &self,
        entries: &[Entry],
        digest: &[u8; 32],
        stored_attempts: Option<Vec<u8>>,
    ) -> Result<Vec<ResolvedManifestPath>, WorkspaceError> {
        if entries.len() > MAX_TRANSFER_ENTRIES {
            return Err(WorkspaceError::TransferLimitExceeded);
        }
        let computed = manifest_digest(entries)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        if &computed != digest {
            return Err(WorkspaceError::InvalidPath(
                "transfer manifest digest mismatch".to_owned(),
            ));
        }
        let mut order = entries
            .iter()
            .enumerate()
            .map(|(index, entry)| (entry.relative_path.as_slice(), index))
            .collect::<Vec<_>>();
        order.sort_by(|left, right| left.0.cmp(right.0).then(left.1.cmp(&right.1)));
        let mut exact_paths = HashSet::with_capacity(entries.len());
        for entry in entries {
            validate_relative(&entry.relative_path)
                .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
            if !exact_paths.insert(entry.relative_path.as_slice()) {
                return Err(WorkspaceError::InvalidPath(
                    "duplicate transfer manifest path".to_owned(),
                ));
            }
        }

        let stage = self.workspace.open_directory_bytes(self.relative_root())?;
        verify_private_directory(&stage)?;
        read_marker(self.workspace(), self.relative_root(), self.transfer_id())?;
        let replaying = stored_attempts.is_some();
        let mut attempts = stored_attempts.unwrap_or_else(|| vec![0; entries.len()]);
        let mut resolved = Vec::with_capacity(entries.len());
        let mut probe = probe::Probe::new(stage)?;
        let root_parent = probe.root()?;
        let mut effective_prefixes = HashMap::<Vec<u8>, Vec<u8>>::new();
        let mut parent_probes = HashMap::<Vec<u8>, File>::new();
        effective_prefixes.insert(Vec::new(), Vec::new());
        parent_probes.insert(Vec::new(), root_parent);

        for (_, index) in order {
            let entry = entries
                .get(index)
                .ok_or(WorkspaceError::TransferLimitExceeded)?;
            let output_index =
                u32::try_from(index).map_err(|_| WorkspaceError::TransferLimitExceeded)?;
            if entry.skip != EntrySkip::None {
                resolved.push(ResolvedManifestPath {
                    index: output_index,
                    relative_path: entry.relative_path.clone(),
                    rename_attempt: 0,
                });
                continue;
            }
            let components = entry
                .relative_path
                .split(|byte| *byte == b'/')
                .collect::<Vec<_>>();
            let mut source_prefix = Vec::new();
            let mut output = Vec::new();
            for (component_index, component) in components.iter().enumerate() {
                if component_index > 0 {
                    source_prefix.push(b'/');
                    output.push(b'/');
                }
                source_prefix.extend_from_slice(component);
                if let Some(existing) = effective_prefixes.get(&source_prefix) {
                    if component_index + 1 == components.len() {
                        return Err(WorkspaceError::InvalidPath(
                            "duplicate transfer manifest path".to_owned(),
                        ));
                    }
                    output = existing.clone();
                    continue;
                }
                let is_leaf = component_index + 1 == components.len();
                let directory = !is_leaf || entry.kind == EntryKind::Directory;
                let parent_key = parent_prefix(&source_prefix, component);
                let parent = parent_probes.get(&parent_key).ok_or_else(|| {
                    WorkspaceError::InvalidPath("missing transfer parent path".to_owned())
                })?;
                let desired = if is_leaf && replaying {
                    Some(
                        *attempts
                            .get(index)
                            .ok_or(WorkspaceError::TransferLimitExceeded)?,
                    )
                } else {
                    None
                };
                let (effective_component, chosen) =
                    reserve_component(&mut probe, parent, component, directory, desired)?;
                if is_leaf {
                    *attempts
                        .get_mut(index)
                        .ok_or(WorkspaceError::TransferLimitExceeded)? = chosen;
                }
                output.extend_from_slice(&effective_component);
                effective_prefixes.insert(source_prefix.clone(), output.clone());
                if directory {
                    parent_probes.insert(source_prefix.clone(), probe.new_child_parent()?);
                }
            }
            let rename_attempt = *attempts
                .get(index)
                .ok_or(WorkspaceError::TransferLimitExceeded)?;
            resolved.push(ResolvedManifestPath {
                index: output_index,
                relative_path: output,
                rename_attempt,
            });
        }
        if !replaying {
            match self.write_path_attempts(digest, &attempts, entries) {
                Ok(()) => {}
                Err(WorkspaceError::Io(error))
                    if error.kind() == std::io::ErrorKind::AlreadyExists =>
                {
                    let existing = self.read_path_attempts(digest, entries.len())?;
                    if existing.as_deref() != Some(attempts.as_slice()) {
                        return Err(WorkspaceError::InvalidPath(
                            "concurrent transfer path mapping disagrees".to_owned(),
                        ));
                    }
                }
                Err(error) => return Err(error),
            }
        }
        probe.finish()?;
        resolved.sort_by_key(|entry| entry.index);
        Ok(resolved)
    }
}

fn parent_prefix(path: &[u8], component: &[u8]) -> Vec<u8> {
    path.get(
        ..path
            .len()
            .saturating_sub(component.len() + usize::from(path.len() > component.len())),
    )
    .unwrap_or_default()
    .to_vec()
}

fn reserve_component(
    probe: &mut probe::Probe,
    parent: &File,
    original: &[u8],
    directory: bool,
    desired: Option<u8>,
) -> Result<(Vec<u8>, u8), WorkspaceError> {
    for attempt in 0..MAX_RENAME_ATTEMPTS {
        if desired.is_some_and(|fixed| fixed != attempt) {
            continue;
        }
        let candidate = renamed_component(original, attempt, directory);
        if probe.reserve(parent, &candidate, directory)? {
            return Ok((candidate, attempt));
        }
        if desired.is_some() {
            return Err(WorkspaceError::AlreadyExists);
        }
    }
    Err(WorkspaceError::AlreadyExists)
}
