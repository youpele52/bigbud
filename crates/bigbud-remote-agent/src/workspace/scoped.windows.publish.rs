//! Staging and no-replace publication for the Windows scoped owner.
//!
//! Windows has no unnamed files, so the stage is a hidden `.bigbud-stage-*` entry created
//! exclusively (`FILE_CREATE`, no sharing) beside the target and marked delete-pending at once.
//! While delete-pending nothing else can open it, and if the owner exits or the stage is
//! dropped the system removes it. Publication clears the mark and renames the same handle to
//! the approved leaf relative to the pinned parent with `ReplaceIfExists = FALSE`, so an entry
//! that appeared in the meantime is never replaced. The file and the parent are then flushed.
//! Unlike Linux `O_TMPFILE` and macOS `fclonefileat`, the stage name is briefly visible in a
//! directory listing; the reserved prefix keeps it out of every scoped and editable path.

use std::io;
use std::mem::offset_of;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use windows_sys::Wdk::Storage::FileSystem::{
    FILE_CREATE, FILE_RENAME_INFORMATION, FILE_RENAME_INFORMATION_0, FileRenameInformation,
    NtSetInformationFile,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ATTRIBUTE_HIDDEN, FILE_DISPOSITION_FLAG_DELETE,
    FILE_DISPOSITION_FLAG_POSIX_SEMANTICS, FILE_DISPOSITION_INFO, FILE_DISPOSITION_INFO_EX,
    FILE_GENERIC_READ, FILE_GENERIC_WRITE, FileDispositionInfo, FileDispositionInfoEx,
    FlushFileBuffers, SetFileInformationByHandle,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

use super::handle::{self, Kind, SHARE_ALL, nt_error};

const STAGE_ATTEMPTS: usize = 8;

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidInput)
}

fn stage_name() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(".bigbud-stage-{:x}-{nanos:x}-{count:x}", std::process::id())
}

pub(super) fn set_delete_pending(file: &OwnedHandle, pending: bool) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO {
        DeleteFile: pending,
    };
    let size = u32::try_from(size_of::<FILE_DISPOSITION_INFO>()).map_err(|_| invalid())?;
    // SAFETY: `info` is a live FILE_DISPOSITION_INFO of `size` bytes for this class.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&raw const info).cast(),
            size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Deletes the entry now with POSIX semantics: the name is released at once even while
/// another opener (an indexer or scanner) still holds the file.
pub(super) fn delete_now(file: &OwnedHandle) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
    };
    let size = u32::try_from(size_of::<FILE_DISPOSITION_INFO_EX>()).map_err(|_| invalid())?;
    // SAFETY: `info` is a live FILE_DISPOSITION_INFO_EX of `size` bytes for this class, and
    // the handle was opened with DELETE access.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfoEx,
            (&raw const info).cast(),
            size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// A new, exclusive, delete-pending stage in `directory`. Retries only on a name collision.
pub(super) fn create_stage(directory: &OwnedHandle) -> io::Result<OwnedHandle> {
    let mut last = io::Error::from(io::ErrorKind::AlreadyExists);
    for _ in 0..STAGE_ATTEMPTS {
        match handle::open_relative(
            directory,
            &stage_name(),
            Kind::File,
            FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE,
            FILE_ATTRIBUTE_HIDDEN,
            0,
            FILE_CREATE,
        ) {
            Ok(stage) => {
                set_delete_pending(&stage, true)?;
                return Ok(stage);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => last = error,
            Err(error) => return Err(error),
        }
    }
    Err(last)
}

/// Renames `file` to `leaf` inside `directory`, failing if `leaf` exists.
pub(super) fn rename_no_replace(
    file: &OwnedHandle,
    directory: &OwnedHandle,
    leaf: &str,
) -> io::Result<()> {
    let name: Vec<u16> = leaf.encode_utf16().collect();
    let name_bytes = name.len().checked_mul(2).ok_or_else(invalid)?;
    let offset = offset_of!(FILE_RENAME_INFORMATION, FileName);
    let total = offset.checked_add(name_bytes).ok_or_else(invalid)?;
    let capacity = total.max(size_of::<FILE_RENAME_INFORMATION>());
    // u64 storage keeps the buffer aligned for the structure's HANDLE field.
    let mut buffer = vec![0u64; capacity.div_ceil(8)];
    let base = buffer.as_mut_ptr().cast::<u8>();
    let header = FILE_RENAME_INFORMATION {
        Anonymous: FILE_RENAME_INFORMATION_0 {
            ReplaceIfExists: false,
        },
        RootDirectory: directory.as_raw_handle(),
        FileNameLength: u32::try_from(name_bytes).map_err(|_| invalid())?,
        FileName: [0],
    };
    // SAFETY: the buffer is 8-byte aligned and at least `capacity` bytes, which covers both
    // the header and `offset + name_bytes`; the name is copied from a live Vec.
    unsafe {
        base.cast::<FILE_RENAME_INFORMATION>().write(header);
        std::ptr::copy_nonoverlapping(name.as_ptr().cast::<u8>(), base.add(offset), name_bytes);
    }
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: the handle was opened with DELETE access and the buffer holds `total` valid bytes
    // of FILE_RENAME_INFORMATION for this class.
    let status = unsafe {
        NtSetInformationFile(
            file.as_raw_handle(),
            &mut status_block,
            base.cast_const().cast(),
            u32::try_from(total).map_err(|_| invalid())?,
            FileRenameInformation,
        )
    };
    if status < 0 {
        return Err(nt_error(status));
    }
    Ok(())
}

pub(super) fn flush(handle: &OwnedHandle) -> io::Result<()> {
    // SAFETY: the handle is open with write access.
    if unsafe { FlushFileBuffers(handle.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Flushes the directory entry for the published name through a write handle on the parent.
pub(super) fn flush_directory(directory: &OwnedHandle) -> io::Result<()> {
    let writable = handle::open_relative(
        directory,
        "",
        Kind::Directory,
        FILE_GENERIC_WRITE,
        0,
        SHARE_ALL,
        windows_sys::Wdk::Storage::FileSystem::FILE_OPEN,
    )?;
    flush(&writable)
}
