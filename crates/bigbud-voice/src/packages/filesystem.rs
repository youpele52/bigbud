use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::catalog::{FilePin, Package};

pub(super) const MAX_DEPTH: usize = 6;
pub(super) const MAX_ENTRIES: usize = 10_000;
pub(super) const MAX_CANDIDATES: usize = 128;
pub(super) const MAX_DISCOVERY_HASH_BYTES: u64 = 2_000_000_000;
const HASH_BUFFER_SIZE: usize = 128 * 1024;

pub(super) fn package_path(root: &Path, package: &Package) -> PathBuf {
    root.join(format!("{}.{}", package.id, package.digest()))
}

pub(super) fn partial_path(root: &Path, package: &Package, file: &FilePin) -> PathBuf {
    root.join(format!(
        "{}.{}.{}.partial",
        package.id,
        package.digest(),
        file.role.as_str()
    ))
}

pub(super) fn checked_file(path: &Path, expected_bytes: u64) -> io::Result<File> {
    let before = fs::symlink_metadata(path)?;
    if !safe_file_metadata(&before) || before.len() != expected_bytes {
        return Err(invalid_data("package component is not a safe regular file"));
    }
    #[cfg(windows)]
    let file = open_file_without_reparse_point(path)?;
    #[cfg(not(windows))]
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if !safe_file_metadata(&opened) || opened.len() != expected_bytes {
        return Err(invalid_data("package component changed during open"));
    }
    #[cfg(unix)]
    if !same_file(&before, &opened) {
        return Err(invalid_data("package component changed during open"));
    }
    #[cfg(windows)]
    {
        let identity = windows_identity(&file)?;
        let reopened = open_file_without_reparse_point(path)?;
        let reopened_metadata = reopened.metadata()?;
        if !safe_file_metadata(&reopened_metadata)
            || reopened_metadata.len() != expected_bytes
            || windows_identity(&reopened)? != identity
        {
            return Err(invalid_data("package file replaced during verification"));
        }
        // Keep both validated handles alive while returning the original verified handle.
    }
    Ok(file)
}

#[cfg(windows)]
fn open_file_without_reparse_point(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
}

#[cfg(windows)]
pub(super) fn windows_identity(file: &File) -> io::Result<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        GetFileInformationByHandle,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The borrowed file keeps the handle live and info is writable for this synchronous call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| invalid_data("cannot identify package file"))?;
    if info.nNumberOfLinks != 1
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0
    {
        return Err(invalid_data("linked or non-regular package component"));
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

pub(super) fn verify_file(path: &Path, pin: &FilePin) -> io::Result<()> {
    let mut file = checked_file(path, pin.bytes)?;
    let mut hasher = Sha256::new();
    let mut remaining = pin.bytes;
    let mut buffer = vec![0; HASH_BUFFER_SIZE];
    while remaining > 0 {
        let count = file.read(&mut buffer)?;
        if count == 0 || count as u64 > remaining {
            return Err(invalid_data(
                "package component length changed while hashing",
            ));
        }
        hasher.update(
            buffer
                .get(..count)
                .ok_or_else(|| invalid_data("file read exceeded the hash buffer"))?,
        );
        remaining -= count as u64;
    }
    if file.read(&mut [0])? != 0 || format!("{:x}", hasher.finalize()) != pin.sha256 {
        return Err(invalid_data("package component checksum mismatch"));
    }
    Ok(())
}

pub(super) fn verify_directory(package: &Package, dir: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(dir)?;
    if !safe_directory_metadata(&metadata) {
        return Err(invalid_data("package path is not a private directory"));
    }
    let mut expected = package
        .files
        .iter()
        .map(|file| file.filename())
        .collect::<Vec<_>>();
    expected.sort_unstable();
    let mut actual = Vec::with_capacity(package.files.len());
    for entry in fs::read_dir(dir)? {
        if actual.len() == package.files.len() {
            return Err(invalid_data("package contains too many files"));
        }
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(invalid_data("package contains an invalid filename"));
        };
        actual.push(name.to_owned());
        let pin = package
            .files
            .iter()
            .find(|file| file.filename() == name)
            .ok_or_else(|| invalid_data("package contains an undeclared file"))?;
        verify_package_entry(&entry.path(), dir, pin)?;
    }
    actual.sort_unstable();
    if actual.iter().map(String::as_str).collect::<Vec<_>>() != expected {
        return Err(invalid_data("package is incomplete"));
    }
    Ok(())
}

fn verify_package_entry(path: &Path, dir: &Path, pin: &FilePin) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.file_type().is_symlink() {
        return verify_file(path, pin);
    }
    let snapshots = dir
        .ancestors()
        .find(|ancestor| ancestor.file_name().is_some_and(|name| name == "snapshots"))
        .ok_or_else(|| invalid_data("package contains an unapproved link"))?;
    let repository = snapshots
        .parent()
        .ok_or_else(|| invalid_data("invalid snapshot layout"))?;
    let canonical_repository = fs::canonicalize(repository)?;
    let target = fs::canonicalize(path)?;
    if !target.starts_with(canonical_repository.join("blobs")) {
        return Err(invalid_data("snapshot link does not target its blob store"));
    }
    verify_file(&target, pin)
}

pub(super) fn safe_file_metadata(metadata: &Metadata) -> bool {
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

#[cfg(unix)]
pub(super) fn same_file(left: &Metadata, right: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    left.dev() == right.dev() && left.ino() == right.ino()
}

pub(super) fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub(super) fn safe_directory_metadata(metadata: &Metadata) -> bool {
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

pub(super) fn is_safe_directory(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(safe_directory_metadata(&metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}
