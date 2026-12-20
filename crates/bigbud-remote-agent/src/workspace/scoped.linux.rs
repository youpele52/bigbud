//! Descriptor-relative Linux operations. No /proc/self/fd pathname fallback.
use super::*;
use std::ffi::CStr;

// Linux statx UAPI; std::fs::Metadata::created and libc::statx aren't available
// on our static musl builds. Require actual birth and mount IDs, never substitute ctime.
#[repr(C)]
#[derive(Default)]
pub(super) struct Stat {
    mask: u32,
    _block: u32,
    _attributes: u64,
    pub links: u32,
    _uid: u32,
    _gid: u32,
    pub mode: u16,
    _spare: u16,
    pub ino: u64,
    pub size: u64,
    _unused: [u64; 4],
    birth_seconds: i64,
    birth_nanos: u32,
    _reserved: u32,
    _tail: [u64; 6],
    pub mount: u64,
    _extension: [u64; 13],
}
const _: () = assert!(std::mem::size_of::<Stat>() == 256);
const _: () = assert!(std::mem::offset_of!(Stat, birth_seconds) == 80);
const _: () = assert!(std::mem::offset_of!(Stat, mount) == 144);

impl Stat {
    pub(super) fn birth(&self) -> u128 {
        (self.birth_seconds as u128) * 1_000_000_000 + u128::from(self.birth_nanos)
    }
}

pub(super) fn stat(file: &File, name: &CStr) -> Result<Stat, WorkspaceError> {
    stat_leaf(file, name, false)
}

pub(super) fn stat_leaf(file: &File, name: &CStr, measure: bool) -> Result<Stat, WorkspaceError> {
    const _: () = assert!(std::mem::offset_of!(Stat, size) == 40);
    // TYPE | NLINK | INO | BTIME | MNT_ID, plus SIZE only for a measurement.
    let mask = 0x0001_u32 | 0x0004 | 0x0100 | 0x0800 | 0x1000 | if measure { 0x0200 } else { 0 };
    let mut stat = Stat::default();
    // SAFETY: name and descriptor stay live and the checked 256-byte UAPI buffer
    // is writable. An empty name targets the descriptor, never the current directory.
    let status = unsafe {
        libc::syscall(
            libc::SYS_statx,
            file.as_raw_fd(),
            name.as_ptr(),
            libc::AT_EMPTY_PATH | libc::AT_SYMLINK_NOFOLLOW | libc::AT_NO_AUTOMOUNT,
            mask,
            std::ptr::from_mut(&mut stat),
        )
    };
    if status != 0 {
        return Err(map_io(io::Error::last_os_error()));
    }
    if stat.mask & mask != mask
        || stat.mount == 0
        || stat.ino == 0
        || stat.birth_seconds < 0
        || stat.birth_nanos >= 1_000_000_000
    {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(stat)
}

pub(super) fn anonymous_file(parent: &File) -> io::Result<File> {
    // SAFETY: the live directory and constant "." select only the pinned directory's
    // filesystem. O_TMPFILE creates an unnamed inode, not a visible staging path.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            c".".as_ptr(),
            libc::O_TMPFILE | libc::O_RDWR | libc::O_CLOEXEC,
            0o600 as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openat returned a new descriptor and ownership transfers exactly once.
    Ok(unsafe { File::from_raw_fd(fd) })
}

pub(super) fn publish(stage: &File, parent: &Parent) -> libc::c_int {
    // SAFETY: both owned descriptors and the validated leaf remain live. AT_EMPTY_PATH
    // links the exact unnamed inode; linkat never replaces an existing destination.
    unsafe {
        libc::linkat(
            stage.as_raw_fd(),
            c"".as_ptr(),
            parent.directory.as_raw_fd(),
            parent.leaf.as_ptr(),
            libc::AT_EMPTY_PATH,
        )
    }
}
