use super::{ASSETS, File, Metadata, Path, Value, matches, runtime_files};
use std::{
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Prefix},
};

const OPEN_REPARSE_POINT: u32 = 0x00200000;
const BACKUP_SEMANTICS: u32 = 0x02000000;
const SHARE_READ: u32 = 1;

fn ordinary(metadata: &Metadata) -> bool {
    // Reject reparse points (including junctions), devices and offline files.
    metadata.file_attributes() & (0x400 | 0x40 | 0x1000) == 0
}

pub(super) fn private_directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && ordinary(&m))
}

#[repr(C)]
#[derive(Default)]
struct FileInformation {
    // BY_HANDLE_FILE_INFORMATION: attributes, three FILETIMEs, volume, size.
    prefix: [u32; 10],
    links: u32,
    index: [u32; 2],
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut FileInformation)
    -> i32;
}

pub(super) fn open_asset(path: &Path, asset: &Value) -> Option<File> {
    let path = path.join(asset.get("name")?.as_str()?);
    let file = File::options()
        .read(true)
        .share_mode(SHARE_READ)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let m = file.metadata().ok()?;
    if !m.is_file() || !ordinary(&m) || m.len() != asset.get("bytes")?.as_u64()? {
        return None;
    }
    let mut info = FileInformation::default();
    // SAFETY: the live file owns this handle; info has the Win32 layout and is writable.
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
    (ok != 0 && info.links == 1).then_some(file)
}

// Deny rename/delete of every directory component until both images are mapped.
// Do not accept remote shares, device paths or junctions as executable roots.
pub(super) fn pin_directories(path: &Path) -> Option<Vec<File>> {
    let mut parts = path.components();
    if !matches!(parts.next()?,Component::Prefix(p) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
        || parts.next()? != Component::RootDir
        || !parts.all(|p| matches!(p, Component::Normal(_)))
    {
        return None;
    }
    let mut pins = Vec::new();
    for dir in path
        .ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .skip(1)
    {
        let pin = File::options()
            .access_mode(0x80)
            .share_mode(SHARE_READ | 2)
            .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
            .open(dir)
            .ok()?;
        let meta = pin.metadata().ok()?;
        if !ordinary(&meta) || !meta.is_dir() {
            return None;
        }
        pins.push(pin);
    }
    Some(pins)
}

pub(in super::super) fn with_runtime<T>(
    root: &Path,
    load: impl FnOnce(&Path, &Path) -> Option<T>,
) -> Option<T> {
    const ONNX: &str = "onnxruntime.dll";
    const SHERPA: &str = "sherpa-onnx-c-api.dll";
    let source = root.join("runtime");
    let _dirs = pin_directories(&source)?;
    let manifest = serde_json::from_str::<Value>(ASSETS).ok()?;
    let assets = runtime_files(&manifest)?;
    if assets.len() != 2 {
        return None;
    }
    // Windows cannot unlink mapped DLLs. Hold deny-write/delete handles across
    // verification and LoadLibraryExW instead of leaving temporary executables.
    let pin = |name: &str| {
        let asset = assets
            .iter()
            .find(|a| a.get("name").and_then(Value::as_str) == Some(name))?;
        let file = open_asset(&source, asset)?;
        matches(file.try_clone().ok()?, asset)?;
        Some(file)
    };
    let _onnx = pin(ONNX)?;
    let _sherpa = pin(SHERPA)?;
    load(&source.join(ONNX), &source.join(SHERPA))
}

pub(super) use open_asset as open_external;

// A user-selected TEMP may be shared. Install a protected, owner-only DACL
// atomically, including inheritance for the model files created under it.
pub(super) fn create_private(path: &Path) -> Option<()> {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr};
    #[repr(C)]
    struct Attributes {
        size: u32,
        descriptor: *mut c_void,
        inherit: i32,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text: *const u16,
            revision: u32,
            result: *mut *mut c_void,
            size: *mut u32,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateDirectoryW(path: *const u16, attributes: *const Attributes) -> i32;
        fn LocalFree(pointer: *mut c_void) -> *mut c_void;
    }
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let acl: Vec<_> = "D:P(A;OICI;FA;;;OW)\0".encode_utf16().collect();
    let mut descriptor = ptr::null_mut();
    // SAFETY: NUL-terminated constant SDDL and writable out-pointer; no size requested.
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            acl.as_ptr(),
            1,
            &mut descriptor,
            ptr::null_mut(),
        )
    } == 0
    {
        return None;
    }
    let attributes = Attributes {
        size: std::mem::size_of::<Attributes>() as u32,
        descriptor,
        inherit: 0,
    };
    // SAFETY: the terminated path and descriptor outlive this synchronous call.
    let created = unsafe { CreateDirectoryW(name.as_ptr(), &attributes) };
    // SAFETY: successful conversion transferred one LocalAlloc buffer to us.
    let _unreleased = unsafe { LocalFree(descriptor) };
    (created != 0).then_some(())
}
