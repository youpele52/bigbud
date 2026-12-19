use super::{File, Metadata, Path, Value};
use std::os::unix::fs::MetadataExt;
use std::os::unix::fs::OpenOptionsExt;
unsafe extern "C" {
    fn getuid() -> u32;
}

pub(super) fn owner() -> u32 {
    // SAFETY: POSIX getuid takes no arguments and returns the real uid_t.
    unsafe { getuid() }
}

pub(super) fn private_directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|s| s.uid() == owner() && s.is_dir() && s.mode() & 0o077 == 0)
}

pub(super) fn valid_file(metadata: &Metadata, bytes: u64, uid: u32) -> bool {
    metadata.uid() == uid
        && metadata.is_file()
        && metadata.nlink() == 1
        && metadata.len() == bytes
        && metadata.mode() & 0o022 == 0
}

pub(super) fn open_asset(path: &Path, asset: &Value) -> Option<File> {
    open(path, asset, false)
}
pub(super) fn open_external(path: &Path, asset: &Value) -> Option<File> {
    open(path, asset, true)
}
fn open(path: &Path, asset: &Value, external: bool) -> Option<File> {
    let file = path.join(asset.get("name")?.as_str()?);
    let bytes = asset.get("bytes")?.as_u64()?;
    let before = file.symlink_metadata().ok()?;
    let valid = |m: &Metadata| {
        if external {
            m.is_file() && m.nlink() == 1 && m.len() == bytes
        } else {
            valid_file(m, bytes, owner())
        }
    };
    if !valid(&before) {
        return None;
    }
    // O_NOFOLLOW | O_NONBLOCK: neither follow a replacement symlink
    // nor block on an unexpected FIFO between lstat and open.
    #[cfg(target_os = "macos")]
    const FLAGS: i32 = 0x100 | 0x4;
    #[cfg(target_os = "linux")]
    const FLAGS: i32 = 0o400000 | 0o4000;
    let reader = File::options()
        .read(true)
        .custom_flags(FLAGS)
        .open(file)
        .ok()?;
    let actual = reader.metadata().ok()?;
    (valid(&actual) && before.dev() == actual.dev() && before.ino() == actual.ino())
        .then_some(reader)
}
