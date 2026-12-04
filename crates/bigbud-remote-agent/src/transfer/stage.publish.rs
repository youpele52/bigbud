use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;

#[path = "stage.publish.record.rs"]
mod record;
#[path = "stage.publish.rename.rs"]
mod rename;
use crate::workspace::WorkspaceError;
use record::PublishRecord;
pub(super) use rename::rename_without_replace;

use super::{TransferStage, c_name, split_parent};

const MAX_RENAME_ATTEMPTS: u32 = 100;

impl TransferStage {
    pub fn published_path(
        &self,
        index: u32,
        source_name: &[u8],
    ) -> Result<Option<(Vec<u8>, bool)>, WorkspaceError> {
        let Some(record) = self.read_publish_record(index)? else {
            return Ok(None);
        };
        if record.complete {
            Ok(Some((record.target.clone(), record.target != source_name)))
        } else {
            Ok(None)
        }
    }

    /// Persists the target and inode before metadata changes or publication begin.
    pub fn prepare_publish_intent(
        &self,
        index: u32,
        relative_path: &[u8],
    ) -> Result<(), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        if relative_path.contains(&b'/') {
            return Err(WorkspaceError::InvalidPath(
                "only top-level transfer entries may be published".to_owned(),
            ));
        }
        if self.read_publish_record(index)?.is_some() {
            return Ok(());
        }
        let tree = self.workspace.open_directory_bytes(&self.tree_root)?;
        let name = c_name(relative_path)?;
        let stat = stat_at(&tree, &name)?;
        let (device, inode) = identity(&stat)?;
        self.write_publish_record(
            index,
            &PublishRecord {
                attempt: 1,
                device,
                inode,
                target: relative_path.to_vec(),
                complete: false,
            },
        )
    }

    /// Publishes one top-level stage entry without replacing an existing destination.
    pub fn publish_top_level(
        &self,
        index: u32,
        relative_path: &[u8],
    ) -> Result<(Vec<u8>, bool), WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        if relative_path.contains(&b'/') {
            return Err(WorkspaceError::InvalidPath(
                "only top-level transfer entries may be published".to_owned(),
            ));
        }
        let Some((destination_path, _)) = split_parent(self.relative_root()) else {
            return Err(WorkspaceError::InvalidPath(
                "invalid transfer stage".to_owned(),
            ));
        };
        let destination = self.workspace.open_directory_bytes(destination_path)?;
        let tree = self.workspace.open_directory_bytes(&self.tree_root)?;
        let source_name = c_name(relative_path)?;
        let record = self.read_publish_record(index)?;
        if let Some(existing) = record.as_ref() {
            if existing.complete {
                return Ok((existing.target.clone(), existing.target != relative_path));
            }
            let target_name = c_name(&existing.target)?;
            let identity = (existing.device, existing.inode);
            if destination_has_identity(&destination, &target_name, identity)? {
                remove_source_if_same(&tree, &source_name, identity).map_err(WorkspaceError::Io)?;
                let mut completed = existing.clone();
                completed.complete = true;
                self.write_publish_record(index, &completed)?;
                tree.sync_all().map_err(WorkspaceError::Io)?;
                destination.sync_all().map_err(WorkspaceError::Io)?;
                return Ok((completed.target.clone(), completed.target != relative_path));
            }
        }
        let source_stat = match stat_at(&tree, &source_name) {
            Ok(stat) => stat,
            Err(WorkspaceError::Io(error))
                if error.kind() == io::ErrorKind::NotFound && record.is_some() =>
            {
                return Err(WorkspaceError::UnknownOutcome(Box::new(
                    WorkspaceError::InvalidPath(
                        "staged entry is missing after an incomplete publication".to_owned(),
                    ),
                )));
            }
            Err(error) => return Err(error),
        };
        let source_identity = identity(&source_stat)?;
        if record.as_ref().is_some_and(|existing| {
            existing.device != source_identity.0 || existing.inode != source_identity.1
        }) {
            return Err(WorkspaceError::InvalidPath(
                "transfer publish record does not match staged entry".to_owned(),
            ));
        }
        let is_directory = source_stat.st_mode & libc::S_IFMT == libc::S_IFDIR;
        let start_attempt = match record.as_ref() {
            Some(existing) => {
                let previous_target = c_name(&existing.target)?;
                if destination_contains_name(&destination, &previous_target)? {
                    existing.attempt.saturating_add(1)
                } else {
                    existing.attempt
                }
            }
            None => 1,
        };
        for attempt in start_attempt..=MAX_RENAME_ATTEMPTS {
            let candidate = if attempt == 1 {
                relative_path.to_vec()
            } else {
                super::super::names::renamed_name(relative_path, attempt)
            };
            let mut intent = PublishRecord {
                attempt,
                device: source_identity.0,
                inode: source_identity.1,
                target: candidate.clone(),
                complete: false,
            };
            self.write_publish_record(index, &intent)?;
            let target_name = c_name(&candidate)?;
            match rename::rename_without_replace(
                &tree,
                &source_name,
                &destination,
                &target_name,
                is_directory,
                0,
            ) {
                Ok(()) => {
                    tree.sync_all().map_err(WorkspaceError::Io)?;
                    destination.sync_all().map_err(WorkspaceError::Io)?;
                    intent.complete = true;
                    self.write_publish_record(index, &intent)?;
                    return Ok((candidate, attempt > 1));
                }
                Err(error) if error.raw_os_error() == Some(libc::EEXIST) => {}
                Err(error) => return Err(WorkspaceError::Io(error)),
            }
        }
        Err(WorkspaceError::AlreadyExists)
    }
}

fn stat_at(directory: &File, name: &CString) -> Result<libc::stat, WorkspaceError> {
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    // SAFETY: directory is open, name is NUL terminated, and stat is writable.
    if unsafe {
        libc::fstatat(
            directory.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        Err(WorkspaceError::Io(io::Error::last_os_error()))
    } else {
        Ok(stat)
    }
}

fn identity(stat: &libc::stat) -> Result<(u64, u64), WorkspaceError> {
    let device = u64::try_from(i128::from(stat.st_dev))
        .map_err(|_| WorkspaceError::InvalidPath("invalid staged device id".to_owned()))?;
    let inode = u64::try_from(i128::from(stat.st_ino))
        .map_err(|_| WorkspaceError::InvalidPath("invalid staged inode".to_owned()))?;
    Ok((device, inode))
}

fn destination_contains_name(directory: &File, name: &CString) -> Result<bool, WorkspaceError> {
    match stat_at(directory, name) {
        Ok(_) => Ok(true),
        Err(WorkspaceError::Io(error)) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn destination_has_identity(
    directory: &File,
    name: &CString,
    expected: (u64, u64),
) -> Result<bool, WorkspaceError> {
    match stat_at(directory, name) {
        Ok(stat) => Ok(identity(&stat)? == expected),
        Err(WorkspaceError::Io(error)) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn remove_source_if_same(directory: &File, name: &CString, expected: (u64, u64)) -> io::Result<()> {
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    // SAFETY: directory is open, name is NUL terminated, and stat is writable.
    if unsafe {
        libc::fstatat(
            directory.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        let error = io::Error::last_os_error();
        return if error.kind() == io::ErrorKind::NotFound {
            Ok(())
        } else {
            Err(error)
        };
    }
    if identity(&stat).map_err(|_| io::Error::other("staged inode identity is invalid"))?
        != expected
    {
        return Err(io::Error::other(
            "staged entry changed before publication recovery",
        ));
    }
    // SAFETY: the name was just verified against the recorded inode and unlinkat does not follow it.
    if unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) } < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
