//! Windows directory listing and metadata discovery for the scoped owner (phase W1).
//!
//! Direct children only. Each child is opened with attribute access alone (no content, no
//! traversal) relative to the pinned root handle, so reparse points, hard-linked files and
//! names the filesystem stores differently are skipped exactly as when they are bound.

use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};

use windows_sys::Wdk::Storage::FileSystem::FILE_OPEN;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FULL_DIR_INFO, FILE_READ_ATTRIBUTES, FileFullDirectoryInfo, FileFullDirectoryRestartInfo,
    GetFileInformationByHandleEx,
};

use super::super::scoped_windows_names::{windows_absolute, windows_component};
use super::super::transfer_visibility::is_transfer_stage_name;
use super::handle::{self, Kind, SHARE_ALL};
use super::root::{self, Root};
use super::{WorkspaceError, map_io};

const ERROR_NO_MORE_FILES: i32 = 18;
const NAME_OFFSET: usize = std::mem::offset_of!(FILE_FULL_DIR_INFO, FileName);

pub(crate) struct ExactDirectory(Root);

pub(crate) struct Child {
    pub name: String,
    pub directory: bool,
    pub identity: String,
}

/// Up to `limit` names in directory order, and whether more exist. Names that are not valid
/// UTF-16 are skipped (they can never be bound), or fail the listing when `strict` is set.
pub(super) fn bounded_names(
    directory: &OwnedHandle,
    limit: usize,
    strict: bool,
) -> Result<(Vec<String>, bool), WorkspaceError> {
    // u64 storage keeps each FILE_FULL_DIR_INFO record 8-byte aligned.
    let mut buffer = vec![0u64; 8 * 1024];
    let bytes =
        u32::try_from(buffer.len() * 8).map_err(|_| WorkspaceError::DirectoryLimitExceeded)?;
    let mut names = Vec::new();
    let mut class = FileFullDirectoryRestartInfo;
    loop {
        // SAFETY: the handle is an open directory and the buffer is writable for `bytes`.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                directory.as_raw_handle(),
                class,
                buffer.as_mut_ptr().cast(),
                bytes,
            )
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_NO_MORE_FILES) {
                return Ok((names, false));
            }
            return Err(map_io(error));
        }
        class = FileFullDirectoryInfo;
        let base = buffer.as_ptr().cast::<u8>();
        let mut offset = 0usize;
        loop {
            let fits = offset
                .checked_add(NAME_OFFSET)
                .is_some_and(|end| end <= bytes as usize);
            if !fits {
                return Err(WorkspaceError::FileChanged);
            }
            // SAFETY: the record header lies inside the filled buffer (checked above) and
            // the system aligns each record; read_unaligned tolerates any remaining doubt.
            let record = unsafe {
                base.add(offset)
                    .cast::<FILE_FULL_DIR_INFO>()
                    .read_unaligned()
            };
            let length = record.FileNameLength as usize;
            let start = offset + NAME_OFFSET;
            if start
                .checked_add(length)
                .is_none_or(|end| end > bytes as usize)
            {
                return Err(WorkspaceError::FileChanged);
            }
            let units: Vec<u16> = (0..length / 2)
                // SAFETY: every unit lies inside the record's name, which is inside the buffer.
                .map(|index| unsafe { base.add(start + index * 2).cast::<u16>().read_unaligned() })
                .collect();
            let decoded = String::from_utf16(&units);
            if strict && decoded.is_err() {
                return Err(WorkspaceError::FileChanged);
            }
            if let Ok(name) = decoded
                && name != "."
                && name != ".."
            {
                if names.len() == limit {
                    return Ok((names, true));
                }
                names.push(name);
            }
            if record.NextEntryOffset == 0 {
                break;
            }
            offset += record.NextEntryOffset as usize;
        }
    }
}

/// `(is_directory, identity, size)` of a child, or `None` when it must stay invisible.
fn child(
    directory: &OwnedHandle,
    name: &str,
    volume: u64,
) -> Result<Option<(bool, String, u64)>, WorkspaceError> {
    let entry = match handle::open_relative(
        directory,
        name,
        Kind::Any,
        FILE_READ_ATTRIBUTES,
        0,
        SHARE_ALL,
        FILE_OPEN,
    ) {
        Ok(entry) => entry,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(map_io(error)),
    };
    let info = handle::standard(&entry).map_err(map_io)?;
    let kind = if info.Directory {
        Kind::Directory
    } else {
        Kind::File
    };
    match handle::check_entry(&entry, name, kind) {
        Ok(()) => {}
        Err(WorkspaceError::Io(error)) => return Err(WorkspaceError::Io(error)),
        Err(_) => return Ok(None),
    }
    if handle::id(&entry).map_err(map_io)?.VolumeSerialNumber != volume {
        return Ok(None);
    }
    let size = u64::try_from(info.EndOfFile).map_err(|_| WorkspaceError::FileChanged)?;
    Ok(Some((info.Directory, root::identity_of(&entry)?, size)))
}

impl ExactDirectory {
    pub(crate) fn bind(absolute: &str, root_id: &str) -> Result<Self, WorkspaceError> {
        Root::verified(absolute, root_id).map(Self)
    }

    pub(crate) fn list(self, limit: usize) -> Result<(Vec<Child>, bool), WorkspaceError> {
        if !(1..=256).contains(&limit) {
            return Err(WorkspaceError::DirectoryLimitExceeded);
        }
        self.0.recheck()?;
        let (names, truncated) = bounded_names(&self.0.handle, limit, false)?;
        let mut entries = Vec::new();
        for name in names {
            if !windows_component(&name) || is_transfer_stage_name(name.as_bytes()) {
                continue;
            }
            if let Some((directory, identity, _)) = child(&self.0.handle, &name, self.0.volume)? {
                entries.push(Child {
                    name,
                    directory,
                    identity,
                });
            }
        }
        self.0.recheck()?;
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok((entries, truncated))
    }
}

pub(crate) struct Probe {
    pub root: String,
    pub root_id: String,
    pub leaf: String,
    pub leaf_id: Option<String>,
    pub size: Option<u64>,
}

/// Discovery for a `C:\…` path: the root (or the leaf's parent) is pinned and the leaf is
/// observed with attribute access only. A missing leaf is reported as absent.
pub(crate) fn inspect(path: &str, scope: &str, measure: bool) -> Result<Probe, WorkspaceError> {
    let (_, components) = windows_absolute(path).ok_or(WorkspaceError::OutsideRoot)?;
    let (absolute, leaf) = match scope {
        "subtree" => (path, ""),
        "file" if !components.is_empty() => {
            path.rsplit_once('\\').ok_or(WorkspaceError::OutsideRoot)?
        }
        _ => return Err(WorkspaceError::OutsideRoot),
    };
    // `C:\x` splits into `C:` and `x`; the drive root keeps its separator.
    let absolute = if absolute.ends_with(':') {
        format!("{absolute}\\")
    } else {
        absolute.to_owned()
    };
    let root = Root::open(&absolute)?;
    let root_id = root::identity_of(&root.handle)?;
    let observation = if leaf.is_empty() {
        None
    } else {
        match child(&root.handle, leaf, root.volume)? {
            Some((false, identity, size)) => Some((identity, size)),
            Some((true, _, _)) => return Err(WorkspaceError::NotRegularFile),
            None => {
                // Distinguish "absent" from "present but refused": only absence is reported.
                match handle::open_relative(
                    &root.handle,
                    leaf,
                    Kind::Any,
                    FILE_READ_ATTRIBUTES,
                    0,
                    SHARE_ALL,
                    FILE_OPEN,
                ) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                    _ => return Err(WorkspaceError::NotRegularFile),
                }
            }
        }
    };
    root.recheck()?;
    let (leaf_id, size) = match (leaf.is_empty(), observation) {
        (true, _) => (Some(root_id.clone()), None),
        (false, Some((identity, size))) => (Some(identity), Some(size)),
        (false, None) => (None, None),
    };
    Ok(Probe {
        root: absolute,
        root_id,
        leaf: leaf.to_owned(),
        leaf_id,
        size: size.filter(|_| measure),
    })
}
