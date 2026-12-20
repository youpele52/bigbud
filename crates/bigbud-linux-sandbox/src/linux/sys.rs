//! Thin checked wrappers over the raw syscalls the launcher needs.

use std::ffi::CString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use crate::error::SandboxError;

pub fn errno() -> i32 {
    io::Error::last_os_error().raw_os_error().unwrap_or(-1)
}

/// Maps a `-1` return to a staged setup error.
pub fn check(result: libc::c_long, stage: &'static str) -> Result<libc::c_long, SandboxError> {
    if result == -1 {
        Err(SandboxError::Setup {
            stage,
            errno: errno(),
        })
    } else {
        Ok(result)
    }
}

pub fn check_int(result: libc::c_int, stage: &'static str) -> Result<libc::c_int, SandboxError> {
    check(libc::c_long::from(result), stage).map(|_| result)
}

pub fn cstring(path: &Path, stage: &'static str) -> Result<CString, SandboxError> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| SandboxError::Setup {
        stage,
        errno: libc::EINVAL,
    })
}

pub fn write_file(path: &str, contents: &str, stage: &'static str) -> Result<(), SandboxError> {
    std::fs::write(path, contents).map_err(|error| SandboxError::Setup {
        stage,
        errno: error.raw_os_error().unwrap_or(-1),
    })
}

/// Terminates a forked child without running parent-owned destructors or atexit hooks.
pub fn exit_child(code: i32) -> ! {
    // SAFETY: `_exit` takes no pointers and never returns; it is the documented
    // way to leave a forked child without touching state shared with the parent.
    unsafe { libc::_exit(code) }
}
