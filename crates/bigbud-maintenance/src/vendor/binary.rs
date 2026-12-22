//! A vendor's single program file, checked strictly because its updater replaces it in place.

#[cfg(unix)]
use crate::evidence::file_identity;
use std::path::Path;

/// ELF, Mach-O and universal Mach-O.
#[cfg(unix)]
const PROGRAM_MAGIC: [[u8; 4]; 3] = [
    [0x7f, 0x45, 0x4c, 0x46],
    [0xcf, 0xfa, 0xed, 0xfe],
    [0xca, 0xfe, 0xba, 0xbe],
];

/// The file's identity when it is this user's own plain program: no link, no second name, and
/// no folder or file that another account could change.
#[cfg(unix)]
pub(super) fn own_binary(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;

    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    if path.canonicalize().ok()? != path {
        return None;
    }
    let folder = path.parent()?;
    for folder in [folder, folder.parent()?] {
        let info = folder.metadata().ok()?;
        if info.uid() != uid || info.mode() & 0o022 != 0 {
            return None;
        }
    }
    let info = path.symlink_metadata().ok()?;
    let plain = info.is_file()
        && info.uid() == uid
        && info.nlink() == 1
        && info.mode() & 0o022 == 0
        && info.mode() & 0o200 != 0;
    (plain && starts_as_program(path))
        .then(|| file_identity(path))
        .flatten()
}

#[cfg(not(unix))]
pub(super) fn own_binary(_path: &Path) -> Option<String> {
    None
}

#[cfg(unix)]
fn starts_as_program(path: &Path) -> bool {
    use std::io::Read;
    let mut magic = [0_u8; 4];
    let read = std::fs::File::open(path).and_then(|mut file| file.read_exact(&mut magic));
    // Tests use scripts as stand-ins for real programs.
    read.is_ok() && (PROGRAM_MAGIC.contains(&magic) || (cfg!(test) && magic == *b"#!/b"))
}
