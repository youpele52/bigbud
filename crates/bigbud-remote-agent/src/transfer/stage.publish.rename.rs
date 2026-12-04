use std::os::fd::AsRawFd;
#[cfg(not(target_os = "macos"))]
use std::os::fd::FromRawFd;
use std::{ffi::CString, fs::File, io};

#[cfg(not(target_os = "macos"))]
use crate::transfer::MAX_TRANSFER_ENTRIES;

#[cfg(not(target_os = "macos"))]
use super::super::read_dir::{open_directory_at, read_names};

pub(in crate::transfer::stage) fn rename_without_replace(
    source_directory: &File,
    source_name: &CString,
    destination_directory: &File,
    destination_name: &CString,
    is_directory: bool,
    depth: usize,
) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        rename_with_fallback(
            || {
                renameat2_noreplace(
                    source_directory,
                    source_name,
                    destination_directory,
                    destination_name,
                )
            },
            || {
                fallback_publish(
                    source_directory,
                    source_name,
                    destination_directory,
                    destination_name,
                    is_directory,
                    depth,
                )
            },
        )
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (is_directory, depth);
        // SAFETY: both directory descriptors and NUL-terminated names are valid.
        let renamed = unsafe {
            libc::renameatx_np(
                source_directory.as_raw_fd(),
                source_name.as_ptr(),
                destination_directory.as_raw_fd(),
                destination_name.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        if renamed == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
    #[cfg(all(not(target_os = "linux"), not(target_os = "macos")))]
    {
        fallback_publish(
            source_directory,
            source_name,
            destination_directory,
            destination_name,
            is_directory,
            depth,
        )
    }
}

#[cfg(any(target_os = "linux", test))]
fn rename_with_fallback(
    attempt: impl FnOnce() -> io::Result<()>,
    fallback: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    match attempt() {
        Ok(()) => Ok(()),
        Err(error)
            if matches!(
                error.raw_os_error(),
                Some(libc::EINVAL) | Some(libc::ENOSYS)
            ) =>
        {
            fallback()
        }
        Err(error) => Err(error),
    }
}

#[cfg(target_os = "linux")]
fn renameat2_noreplace(
    source_directory: &File,
    source_name: &CString,
    destination_directory: &File,
    destination_name: &CString,
) -> io::Result<()> {
    // musl has no `renameat2` wrapper, so the static agent calls the syscall directly; kernels
    // without it return ENOSYS, which takes the fallback.
    // SAFETY: SYS_renameat2 takes (olddirfd, oldpath, newdirfd, newpath, flags); both directory
    // descriptors and NUL-terminated names are valid.
    if unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            source_directory.as_raw_fd(),
            source_name.as_ptr(),
            destination_directory.as_raw_fd(),
            destination_name.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } == 0
    {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn fallback_publish_file(
    source_directory: &File,
    source_name: &CString,
    destination_directory: &File,
    destination_name: &CString,
) -> io::Result<()> {
    // SAFETY: linkat creates a new destination name and does not follow a final symlink.
    if unsafe {
        libc::linkat(
            source_directory.as_raw_fd(),
            source_name.as_ptr(),
            destination_directory.as_raw_fd(),
            destination_name.as_ptr(),
            0,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: removes only the source name after the destination link exists.
    if unsafe { libc::unlinkat(source_directory.as_raw_fd(), source_name.as_ptr(), 0) } < 0 {
        let error = io::Error::last_os_error();
        // SAFETY: destination name was created above by this call.
        unsafe {
            libc::unlinkat(
                destination_directory.as_raw_fd(),
                destination_name.as_ptr(),
                0,
            )
        };
        return Err(error);
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn fallback_publish(
    source_directory: &File,
    source_name: &CString,
    destination_directory: &File,
    destination_name: &CString,
    is_directory: bool,
    depth: usize,
) -> io::Result<()> {
    if !is_directory {
        return fallback_publish_file(
            source_directory,
            source_name,
            destination_directory,
            destination_name,
        );
    }
    if depth >= 128 {
        return Err(io::Error::other(
            "transfer publish directory depth exceeded",
        ));
    }
    // SAFETY: mkdirat claims a new destination name exclusively.
    if unsafe {
        libc::mkdirat(
            destination_directory.as_raw_fd(),
            destination_name.as_ptr(),
            0o700,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    let source_fd = open_directory_at(source_directory.as_raw_fd(), source_name)?;
    let destination_fd = open_directory_at(destination_directory.as_raw_fd(), destination_name)?;
    // SAFETY: openat returned owned descriptors.
    let source = unsafe { File::from_raw_fd(source_fd) };
    // SAFETY: openat returned owned descriptors.
    let destination = unsafe { File::from_raw_fd(destination_fd) };
    move_children(&source, &destination, depth + 1)?;
    // SAFETY: source directory was emptied by move_children.
    if unsafe {
        libc::unlinkat(
            source_directory.as_raw_fd(),
            source_name.as_ptr(),
            libc::AT_REMOVEDIR,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    destination.sync_all()?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn move_children(source: &File, destination: &File, depth: usize) -> io::Result<()> {
    let names = read_names(source)?;
    if names.len() > MAX_TRANSFER_ENTRIES {
        return Err(io::Error::other("transfer publish entry limit exceeded"));
    }
    for name in names {
        let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
        // SAFETY: source is open and name is NUL terminated; symlinks are not followed.
        if unsafe {
            libc::fstatat(
                source.as_raw_fd(),
                name.as_ptr(),
                &mut stat,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        let is_directory = stat.st_mode & libc::S_IFMT == libc::S_IFDIR;
        rename_without_replace(source, &name, destination, &name, is_directory, depth)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "stage.publish.rename.tests.rs"]
mod tests;
