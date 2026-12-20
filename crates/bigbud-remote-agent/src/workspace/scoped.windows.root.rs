//! The pinned workspace root on a qualified Windows volume, and the identity strings the
//! scoped protocol compares. Only fixed NTFS volumes reached through a plain drive letter
//! qualify; network shares, mapped and removable drives, ReFS and FAT/exFAT are refused until
//! each is qualified separately (FAT has no stable file ID).

use std::fmt::Write;
use std::fs::OpenOptions;
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::ptr::null_mut;

use windows_sys::Wdk::Storage::FileSystem::FILE_OPEN;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, GetDriveTypeW,
    GetVolumeInformationByHandleW, READ_CONTROL, SYNCHRONIZE,
};
use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;

use super::super::WorkspaceError;
use super::super::scoped_windows_names::windows_absolute;
use super::handle::{self, DIRECTORY_ACCESS, Kind, SHARE_ALL};

fn io_error(error: io::Error) -> WorkspaceError {
    WorkspaceError::Io(error)
}

/// `volume:file-id:creation`, the Windows counterpart of the Unix `dev:ino:birth` identity.
pub(crate) fn identity_of(handle: &impl AsRawHandle) -> Result<String, WorkspaceError> {
    let id = handle::id(handle).map_err(io_error)?;
    let creation = handle::basic(handle).map_err(io_error)?.CreationTime;
    if creation <= 0 || id.FileId.Identifier.iter().all(|byte| *byte == 0) {
        return Err(WorkspaceError::FileChanged);
    }
    let mut text = format!("{:016x}:", id.VolumeSerialNumber);
    for byte in id.FileId.Identifier {
        // Writing to a String cannot fail.
        let _ = write!(text, "{byte:02x}");
    }
    let _ = write!(text, ":{creation}");
    Ok(text)
}

/// `volume:file-id` without the creation time, for owner-local evidence that must survive a
/// timestamp change (anything with `FILE_WRITE_ATTRIBUTES` can rewrite `CreationTime`).
pub(super) fn stable_identity_of(handle: &impl AsRawHandle) -> Result<String, WorkspaceError> {
    let id = handle::id(handle).map_err(io_error)?;
    if id.FileId.Identifier.iter().all(|byte| *byte == 0) {
        return Err(WorkspaceError::FileChanged);
    }
    let mut text = format!("{:016x}:", id.VolumeSerialNumber);
    for byte in id.FileId.Identifier {
        // Writing to a String cannot fail.
        let _ = write!(text, "{byte:02x}");
    }
    Ok(text)
}

fn qualify_volume(letter: char, volume_root: &OwnedHandle) -> Result<(), WorkspaceError> {
    let drive: Vec<u16> = format!("{letter}:\\\0").encode_utf16().collect();
    // SAFETY: `drive` is a NUL-terminated UTF-16 string that outlives the call.
    if unsafe { GetDriveTypeW(drive.as_ptr()) } != DRIVE_FIXED {
        return Err(WorkspaceError::OutsideRoot);
    }
    let mut name = [0u16; 64];
    let capacity = u32::try_from(name.len()).map_err(|_| WorkspaceError::OutsideRoot)?;
    // SAFETY: the handle is open and only the file-system name buffer is written.
    let ok = unsafe {
        GetVolumeInformationByHandleW(
            volume_root.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            name.as_mut_ptr(),
            capacity,
        )
    };
    if ok == 0 {
        return Err(io_error(io::Error::last_os_error()));
    }
    let length = name
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(name.len());
    if name.get(..length) != Some("NTFS".encode_utf16().collect::<Vec<_>>().as_slice()) {
        return Err(WorkspaceError::OutsideRoot);
    }
    Ok(())
}

/// Opens each component from the previous handle; never a pathname walk.
pub(super) fn walk(
    start: &OwnedHandle,
    components: &[String],
) -> Result<OwnedHandle, WorkspaceError> {
    let mut current = start.try_clone().map_err(io_error)?;
    for component in components {
        let next = handle::open_relative(
            &current,
            component,
            Kind::Directory,
            DIRECTORY_ACCESS,
            0,
            SHARE_ALL,
            FILE_OPEN,
        )
        .map_err(io_error)?;
        handle::check_entry(&next, component, Kind::Directory)?;
        current = next;
    }
    Ok(current)
}

pub(crate) struct Root {
    absolute: String,
    pub(super) handle: OwnedHandle,
    pub(super) volume: u64,
    id: [u8; 16],
}

impl Root {
    pub(super) fn open(absolute: &str) -> Result<Self, WorkspaceError> {
        let (letter, components) = windows_absolute(absolute).ok_or(WorkspaceError::OutsideRoot)?;
        let volume_root: OwnedHandle = OpenOptions::new()
            .access_mode(DIRECTORY_ACCESS | SYNCHRONIZE)
            .share_mode(SHARE_ALL)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(format!("{letter}:\\"))
            .map_err(io_error)?
            .into();
        qualify_volume(letter, &volume_root)?;
        let handle = walk(&volume_root, &components)?;
        let info = handle::id(&handle).map_err(io_error)?;
        Ok(Self {
            absolute: absolute.to_owned(),
            handle,
            volume: info.VolumeSerialNumber,
            id: info.FileId.Identifier,
        })
    }

    /// Calls `check` on a `READ_CONTROL` handle to the volume root and to every directory
    /// above `absolute` (not `absolute` itself), opened the same way as [`Root::open`].
    pub(super) fn check_ancestors(
        absolute: &str,
        check: impl Fn(&OwnedHandle) -> Result<(), WorkspaceError>,
    ) -> Result<(), WorkspaceError> {
        let (letter, mut components) =
            windows_absolute(absolute).ok_or(WorkspaceError::OutsideRoot)?;
        components.pop();
        let mut current: OwnedHandle = OpenOptions::new()
            .access_mode(DIRECTORY_ACCESS | READ_CONTROL | SYNCHRONIZE)
            .share_mode(SHARE_ALL)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(format!("{letter}:\\"))
            .map_err(io_error)?
            .into();
        check(&current)?;
        for component in &components {
            let next = handle::open_relative(
                &current,
                component,
                Kind::Directory,
                DIRECTORY_ACCESS | READ_CONTROL,
                0,
                SHARE_ALL,
                FILE_OPEN,
            )
            .map_err(io_error)?;
            handle::check_entry(&next, component, Kind::Directory)?;
            check(&next)?;
            current = next;
        }
        Ok(())
    }

    /// Rewalks the root from its drive and requires the same volume and file ID.
    pub(super) fn recheck(&self) -> Result<(), WorkspaceError> {
        self.reopen().map(drop)
    }

    /// A fresh walk from the drive to the same directory, for callers that need a new handle.
    pub(super) fn reopen(&self) -> Result<Self, WorkspaceError> {
        let current = Self::open(&self.absolute)?;
        if (current.volume, current.id) != (self.volume, self.id) {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(current)
    }

    pub(super) fn absolute(&self) -> &str {
        &self.absolute
    }

    pub(super) fn verified(absolute: &str, root_id: &str) -> Result<Self, WorkspaceError> {
        let root = Self::open(absolute)?;
        if identity_of(&root.handle)? != root_id {
            return Err(WorkspaceError::FileChanged);
        }
        Ok(root)
    }
}
