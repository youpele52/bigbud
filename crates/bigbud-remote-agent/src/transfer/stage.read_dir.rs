use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;

use crate::transfer::MAX_TRANSFER_ENTRIES;

pub(super) fn read_names(directory: &File) -> io::Result<Vec<CString>> {
    // SAFETY: F_DUPFD_CLOEXEC returns a separately owned close-on-exec descriptor for
    // fdopendir, so a child spawned meanwhile never keeps it (or the stage lock) past exec.
    let duplicate = unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
    if duplicate < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fdopendir takes ownership of duplicate on success.
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        let error = io::Error::last_os_error();
        // SAFETY: fdopendir failed, so duplicate is still owned here.
        unsafe { libc::close(duplicate) };
        return Err(error);
    }
    let stream = DirectoryStream(stream);
    let mut names = Vec::new();
    loop {
        clear_errno();
        // SAFETY: stream stays open until DirectoryStream drops.
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error().is_some_and(|code| code != 0) {
                return Err(error);
            }
            break;
        }
        // SAFETY: d_name is NUL-terminated and valid until the next readdir call.
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name != b"." && name != b".." {
            names.push(CString::new(name).map_err(|_| io::Error::other("invalid directory name"))?);
            if names.len() > MAX_TRANSFER_ENTRIES {
                return Err(io::Error::other("transfer directory entry limit exceeded"));
            }
        }
    }
    stream.close()?;
    Ok(names)
}

pub(super) fn open_directory_at(
    parent: std::os::fd::RawFd,
    name: &std::ffi::CStr,
) -> io::Result<std::os::fd::RawFd> {
    // SAFETY: parent is an open directory descriptor, and O_NOFOLLOW rejects symlink swaps.
    let descriptor = unsafe {
        libc::openat(
            parent,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if descriptor < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(descriptor)
    }
}

struct DirectoryStream(*mut libc::DIR);

impl DirectoryStream {
    fn close(mut self) -> io::Result<()> {
        let stream = std::mem::replace(&mut self.0, std::ptr::null_mut());
        // SAFETY: stream is owned and closed exactly once.
        if unsafe { libc::closedir(stream) } < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

impl Drop for DirectoryStream {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: stream is still owned by this wrapper.
            let _closed = unsafe { libc::closedir(self.0) };
            self.0 = std::ptr::null_mut();
        }
    }
}

fn clear_errno() {
    #[cfg(target_os = "linux")]
    {
        // SAFETY: errno is thread-local and this clears the current thread's value.
        unsafe { *libc::__errno_location() = 0 };
    }
    #[cfg(target_os = "macos")]
    {
        // SAFETY: errno is thread-local and this clears the current thread's value.
        unsafe { *libc::__error() = 0 };
    }
}
