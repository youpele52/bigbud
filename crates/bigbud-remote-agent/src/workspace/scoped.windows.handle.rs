//! Handle-relative NT opens and handle queries for the Windows scoped owner. Every component is
//! opened from an already-open directory handle with `OBJ_DONT_REPARSE` and
//! `FILE_OPEN_REPARSE_POINT`, so no junction, symlink, mount point or cloud placeholder is
//! traversed, and each opened entry is checked against the name the filesystem reports.

use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT,
    FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
};
use windows_sys::Win32::Foundation::{
    HANDLE, NTSTATUS, OBJ_DONT_REPARSE, RtlNtStatusToDosError, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
    FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_BASIC_INFO, FILE_ID_INFO, FILE_INFO_BY_HANDLE_CLASS, FILE_LIST_DIRECTORY,
    FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FILE_STANDARD_INFO, FILE_TRAVERSE, FileAttributeTagInfo, FileBasicInfo,
    FileIdInfo, FileStandardInfo, GetFileInformationByHandleEx, GetFinalPathNameByHandleW,
    SYNCHRONIZE, VOLUME_NAME_NONE,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

use super::super::WorkspaceError;

/// Directory handles: list and traverse only.
pub(super) const DIRECTORY_ACCESS: u32 = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES;
/// Other openers keep full sharing; changes are caught by identity and version rechecks.
pub(super) const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
const REFUSED_ATTRIBUTES: u32 = FILE_ATTRIBUTE_REPARSE_POINT
    | FILE_ATTRIBUTE_OFFLINE
    | FILE_ATTRIBUTE_RECALL_ON_OPEN
    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Directory,
    File,
    /// Either kind; used only for the absence test, which never reads the entry.
    Any,
}

pub(super) fn nt_error(status: NTSTATUS) -> io::Error {
    // SAFETY: RtlNtStatusToDosError only translates the status value.
    let code = unsafe { RtlNtStatusToDosError(status) };
    io::Error::from_raw_os_error(i32::try_from(code).unwrap_or(i32::MAX))
}

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidInput)
}

/// Opens `name` relative to `parent`. An empty name reopens `parent` itself.
pub(super) fn open_relative(
    parent: &OwnedHandle,
    name: &str,
    kind: Kind,
    access: u32,
    attributes: u32,
    share: u32,
    disposition: u32,
) -> io::Result<OwnedHandle> {
    let request = (kind, access, attributes, share, disposition);
    open_with_security(parent, name, request, null())
}

/// As [`open_relative`], applying `security` (a valid security descriptor or null) to an entry
/// this call creates.
pub(super) fn open_with_security(
    parent: &OwnedHandle,
    name: &str,
    (kind, access, attributes, share, disposition): (Kind, u32, u32, u32, u32),
    security: *const std::ffi::c_void,
) -> io::Result<OwnedHandle> {
    let wide: Vec<u16> = name.encode_utf16().collect();
    let bytes =
        u16::try_from(wide.len().checked_mul(2).ok_or_else(invalid)?).map_err(|_| invalid())?;
    let object_name = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: wide.as_ptr().cast_mut(),
    };
    let object = OBJECT_ATTRIBUTES {
        Length: u32::try_from(size_of::<OBJECT_ATTRIBUTES>()).map_err(|_| invalid())?,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &object_name,
        Attributes: OBJ_DONT_REPARSE,
        SecurityDescriptor: security.cast(),
        SecurityQualityOfService: null(),
    };
    let options = FILE_OPEN_REPARSE_POINT
        | FILE_SYNCHRONOUS_IO_NONALERT
        | match kind {
            Kind::Directory => FILE_DIRECTORY_FILE,
            Kind::File => FILE_NON_DIRECTORY_FILE,
            Kind::Any => 0,
        };
    let mut handle: HANDLE = null_mut();
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: every pointer refers to a live local (the name buffer outlives the call), the
    // parent handle is open, `security` is null or a caller-owned live descriptor, and no
    // extended-attribute buffer is passed.
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            access | SYNCHRONIZE,
            &object,
            &mut status_block,
            null(),
            attributes,
            share,
            disposition,
            options,
            null(),
            0,
        )
    };
    if status < 0 {
        return Err(nt_error(status));
    }
    // SAFETY: a successful NtCreateFile returns a new handle that nothing else owns.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

/// Reads one fixed-size information class. Each public wrapper pairs a class with its type.
fn query<T: Default>(handle: &impl AsRawHandle, class: FILE_INFO_BY_HANDLE_CLASS) -> io::Result<T> {
    let mut value = T::default();
    let size = u32::try_from(size_of::<T>()).map_err(|_| invalid())?;
    // SAFETY: `value` is writable for exactly `size` bytes and `class` matches `T`.
    let ok = unsafe {
        GetFileInformationByHandleEx(handle.as_raw_handle(), class, (&raw mut value).cast(), size)
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(value)
}

pub(super) fn id(handle: &impl AsRawHandle) -> io::Result<FILE_ID_INFO> {
    query(handle, FileIdInfo)
}

pub(super) fn standard(handle: &impl AsRawHandle) -> io::Result<FILE_STANDARD_INFO> {
    query(handle, FileStandardInfo)
}

pub(super) fn basic(handle: &impl AsRawHandle) -> io::Result<FILE_BASIC_INFO> {
    query(handle, FileBasicInfo)
}

fn tag(handle: &impl AsRawHandle) -> io::Result<FILE_ATTRIBUTE_TAG_INFO> {
    query(handle, FileAttributeTagInfo)
}

/// The final component the filesystem stores for this handle, in its stored case and long form.
fn stored_leaf(handle: &impl AsRawHandle) -> io::Result<String> {
    let mut buffer = vec![0u16; 32_768];
    let capacity = u32::try_from(buffer.len()).map_err(|_| invalid())?;
    // SAFETY: the buffer is writable for `capacity` UTF-16 units.
    let written = unsafe {
        GetFinalPathNameByHandleW(
            handle.as_raw_handle(),
            buffer.as_mut_ptr(),
            capacity,
            FILE_NAME_NORMALIZED | VOLUME_NAME_NONE,
        )
    };
    let length = usize::try_from(written).map_err(|_| invalid())?;
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    let path =
        String::from_utf16(buffer.get(..length).ok_or_else(invalid)?).map_err(|_| invalid())?;
    Ok(path.rsplit('\\').next().unwrap_or_default().to_owned())
}

/// Refuses reparse points, cloud placeholders, the wrong kind, extra hard links and any name
/// the filesystem stores differently (case-only aliases and 8.3 short names).
pub(super) fn check_entry(
    handle: &OwnedHandle,
    expected: &str,
    kind: Kind,
) -> Result<(), WorkspaceError> {
    let attributes = tag(handle).map_err(WorkspaceError::Io)?.FileAttributes;
    if attributes & REFUSED_ATTRIBUTES != 0 {
        return Err(WorkspaceError::SymlinkComponent);
    }
    let is_directory = attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    match kind {
        Kind::Directory if !is_directory => return Err(WorkspaceError::NotDirectory),
        Kind::File if is_directory => return Err(WorkspaceError::NotRegularFile),
        _ => {}
    }
    if kind == Kind::File {
        let info = standard(handle).map_err(WorkspaceError::Io)?;
        if info.NumberOfLinks != 1 || info.DeletePending {
            return Err(WorkspaceError::NotRegularFile);
        }
    }
    if !expected.is_empty() && stored_leaf(handle).map_err(WorkspaceError::Io)? != expected {
        return Err(WorkspaceError::InvalidPath(
            "name differs from the stored name".into(),
        ));
    }
    Ok(())
}
