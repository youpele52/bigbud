//! Thin checked wrappers over the Win32 calls the launcher needs.

use std::io;
use std::os::windows::io::{FromRawHandle, OwnedHandle};

use windows_sys::Win32::Foundation::{
    GetLastError, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, LocalFree,
};
use windows_sys::core::BOOL;

use crate::error::SandboxError;

pub fn last_error() -> u32 {
    // SAFETY: reads the calling thread's last-error value; no arguments.
    unsafe { GetLastError() }
}

pub fn setup(stage: &'static str, code: u32) -> SandboxError {
    SandboxError::Setup { stage, code }
}

/// The Win32 code behind an I/O error, or `u32::MAX` when there is none.
pub fn io_code(error: &io::Error) -> u32 {
    error
        .raw_os_error()
        .and_then(|code| u32::try_from(code).ok())
        .unwrap_or(u32::MAX)
}

/// Maps a `FALSE` return to a staged setup error carrying `GetLastError`.
pub fn check(result: BOOL, stage: &'static str) -> Result<(), SandboxError> {
    if result == 0 {
        Err(setup(stage, last_error()))
    } else {
        Ok(())
    }
}

/// Maps a `WIN32_ERROR` return (0 is success) to a staged setup error.
pub fn check_code(code: u32, stage: &'static str) -> Result<(), SandboxError> {
    if code == 0 {
        Ok(())
    } else {
        Err(setup(stage, code))
    }
}

/// Takes ownership of a handle returned by a creating call, refusing both
/// failure sentinels (null and `INVALID_HANDLE_VALUE`). Call it right after the
/// creating call so `GetLastError` still describes a failure.
///
/// # Safety
/// `handle` must be a failure sentinel or a handle that was just created for
/// this process and that nothing else owns or will close.
pub unsafe fn owned(handle: HANDLE, stage: &'static str) -> Result<OwnedHandle, SandboxError> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(setup(stage, last_error()));
    }
    // SAFETY: not a sentinel (checked above); the caller guarantees that it is
    // a fresh handle with no other owner.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

/// Frees a `LocalAlloc`ed block (security descriptors, ACLs) on drop.
pub struct LocalBlock(pub HLOCAL);

impl Drop for LocalBlock {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: the pointer came from an API documented to return memory
            // the caller frees with LocalFree, and is freed exactly once here.
            // The return value only reports a failure nothing can recover from.
            let _leaked = unsafe { LocalFree(self.0) };
        }
    }
}
