use super::{CStr, NonNull, Path, Result, Str, Unavailable, c_void};
use std::os::windows::ffi::OsStrExt;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn LoadLibraryExW(path: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: Str) -> *mut c_void;
    fn FreeLibrary(module: *mut c_void) -> i32;
}

pub(super) struct Library(NonNull<c_void>);
impl Library {
    pub(super) fn open(path: &Path) -> Result<Self> {
        let mut wide: Vec<_> = path.as_os_str().encode_wide().collect();
        if !path.is_absolute() || wide.contains(&0) {
            return Err(Unavailable);
        }
        wide.push(0);
        // LOAD_LIBRARY_SEARCH_SYSTEM32 only. ONNX is preloaded by absolute path;
        // never look for dependencies in the pack, working directory or PATH.
        // SAFETY: the pinned verified DLL path is terminated and file must be null.
        let handle = unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), 0x800) };
        NonNull::new(handle).map(Self).ok_or(Unavailable)
    }
    pub(super) fn symbol(&self, name: &CStr) -> Result<*mut c_void> {
        // SAFETY: the module is live and name is a terminated export name.
        NonNull::new(unsafe { GetProcAddress(self.0.as_ptr(), name.as_ptr()) })
            .map(NonNull::as_ptr)
            .ok_or(Unavailable)
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        // SAFETY: release exactly one successful load after dependent objects drop.
        // A failed release keeps the image resident until worker exit.
        let _status = unsafe { FreeLibrary(self.0.as_ptr()) };
    }
}
