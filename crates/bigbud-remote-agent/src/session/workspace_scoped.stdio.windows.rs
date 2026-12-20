//! Windows private stdio (phase W1): both standard handles must be pipes owned by the
//! launching process, never a file, console, character device or socket.

use std::os::windows::io::AsRawHandle;

use windows_sys::Win32::Storage::FileSystem::{FILE_TYPE_PIPE, GetFileType};

fn is_pipe(handle: &impl AsRawHandle) -> bool {
    // SAFETY: GetFileType only inspects the live standard handle.
    unsafe { GetFileType(handle.as_raw_handle()) == FILE_TYPE_PIPE }
}

pub(super) fn private_stdio() -> bool {
    is_pipe(&std::io::stdin()) && is_pipe(&std::io::stdout())
}
