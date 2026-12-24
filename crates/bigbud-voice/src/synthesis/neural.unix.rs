use super::{CStr, NonNull, Path, Result, Str, Unavailable, c_void, path_string};
use std::ffi::c_int;
#[cfg_attr(target_os = "linux", link(name = "dl"))]
unsafe extern "C" {
    fn dlopen(name: Str, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: Str) -> *mut c_void;
    fn dlclose(handle: *mut c_void) -> c_int;
}

pub(super) struct Library(NonNull<c_void>);
impl Library {
    pub(super) fn open(path: &Path) -> Result<Self> {
        let path = path_string(path)?;
        // Darwin RTLD_NOW | RTLD_LOCAL | RTLD_FIRST. Bind this image's symbols
        // only; neither search PATH nor accept a caller-provided library name.
        #[cfg(target_os = "macos")]
        const FLAGS: i32 = 0x2 | 0x4 | 0x100;
        // glibc RTLD_NOW | RTLD_LOCAL. Preload ONNX by absolute path.
        #[cfg(target_os = "linux")]
        const FLAGS: i32 = 2;
        // SAFETY: The caller verified both pinned images and path is NUL terminated.
        let handle = unsafe { dlopen(path.as_ptr(), FLAGS) };
        NonNull::new(handle).map(Self).ok_or(Unavailable)
    }

    pub(super) fn symbol(&self, name: &CStr) -> Result<*mut c_void> {
        // SAFETY: The owned handle is live and name is NUL terminated.
        let symbol = unsafe { dlsym(self.0.as_ptr(), name.as_ptr()) };
        NonNull::new(symbol).map(NonNull::as_ptr).ok_or(Unavailable)
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        // SAFETY: One close per successful open after all dependent objects
        // are destroyed. A failed close leaves the image resident until exit.
        let _status = unsafe { dlclose(self.0.as_ptr()) };
    }
}
