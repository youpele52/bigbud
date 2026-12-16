use std::fs::{self, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use super::catalog::Package;
use super::filesystem::{
    MAX_CANDIDATES, MAX_DEPTH, MAX_DISCOVERY_HASH_BYTES, MAX_ENTRIES, checked_file, invalid_data,
    is_safe_directory, package_path, partial_path, safe_directory_metadata, safe_file_metadata,
    verify_directory, verify_file,
};

pub(super) fn verify(package: &Package, dir: &Path) -> io::Result<()> {
    verify_directory(package, dir)
}

pub(super) fn install(
    package: &Package,
    root: &Path,
    probe: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let root = fs::canonicalize(root)?;
    if !is_safe_directory(&root)? {
        return Err(invalid_data(
            "package root must be an existing safe directory",
        ));
    }
    let target = package_path(&root, package);
    let lock_path = root.join(format!(".{}.{}.install-lock", package.id, package.digest()));
    let _lock = InstallLock::create(&lock_path)?;
    if is_safe_directory(&target)? {
        if verify_directory(package, &target).is_ok() {
            remove_partials(package, &root)?;
            return Ok(());
        }
        remove_damaged_managed(package, &target)?;
    }
    let staging = root.join(format!(".{}.{}.installing", package.id, package.digest()));
    if is_safe_directory(&staging)? {
        cleanup_staging(package, &staging)?;
    } else if fs::symlink_metadata(&staging).is_ok() {
        return Err(invalid_data("refusing to reuse unsafe stale staging path"));
    }
    create_private_directory(&staging)?;
    if let Err(error) = stage_files(package, &root, &staging) {
        cleanup_staging(package, &staging)?;
        return Err(error);
    }
    if let Err(error) = probe(&staging) {
        cleanup_staging(package, &staging)?;
        return Err(error);
    }
    if let Err(error) = verify_directory(package, &staging) {
        cleanup_staging(package, &staging)?;
        return Err(error);
    }
    match fs::rename(&staging, &target) {
        Ok(()) => remove_partials(package, &root),
        Err(error) => {
            cleanup_staging(package, &staging)?;
            if is_safe_directory(&target)? {
                verify_directory(package, &target)
            } else {
                Err(error)
            }
        }
    }
}

struct InstallLock {
    _file: std::fs::File,
}

impl InstallLock {
    fn create(path: &Path) -> io::Result<Self> {
        let file = match fs::File::create_new(path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => checked_file(path, 0)?,
            Err(e) => return Err(e),
        };
        file.try_lock()?;
        Ok(Self { _file: file })
    }
}

fn stage_files(package: &Package, root: &Path, staging: &Path) -> io::Result<()> {
    for pin in package.files {
        let source = partial_path(root, package, pin);
        if let Err(error) = verify_file(&source, pin) {
            remove_owned_partial(&source)?;
            return Err(error);
        }
        let input = checked_file(&source, pin.bytes)?;
        let destination = staging.join(pin.filename());
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)?;
        io::copy(&mut input.take(pin.bytes), &mut output)?;
        output.sync_all()?;
        verify_file(&destination, pin)?;
    }
    verify_directory(package, staging)
}

pub(super) fn remove(package: &Package, root: &Path) -> io::Result<()> {
    let Ok(root) = fs::canonicalize(root) else {
        return Ok(());
    };
    if !is_safe_directory(&root)? {
        return Ok(());
    }
    let lock_path = root.join(format!(".{}.{}.install-lock", package.id, package.digest()));
    let _lock = InstallLock::create(&lock_path)?;
    let target = package_path(&root, package);
    if is_safe_directory(&target)? {
        remove_damaged_managed(package, &target)?;
    } else if fs::symlink_metadata(&target).is_ok() {
        return Err(invalid_data(
            "refusing to remove a non-directory package path",
        ));
    }
    remove_partials(package, &root)
}

pub(super) fn discover(
    package: &Package,
    root: &Path,
    approved: &[String],
) -> Option<(PathBuf, bool)> {
    if let Ok(canonical_root) = fs::canonicalize(root)
        && is_safe_directory(&canonical_root).ok()?
    {
        let managed = package_path(&canonical_root, package);
        if verify_directory(package, &managed).is_ok() {
            return Some((managed, false));
        }
    }
    let mut remaining = MAX_ENTRIES;
    let mut remaining_hash_bytes = MAX_DISCOVERY_HASH_BYTES;
    let mut candidates = 0;
    for approved_root in approved {
        let path = PathBuf::from(approved_root);
        if !path.is_absolute() {
            continue;
        }
        let Ok(canonical) = fs::canonicalize(path) else {
            continue;
        };
        if !is_safe_directory(&canonical).ok()? {
            continue;
        }
        if let Some(found) = search_tree(
            package,
            &canonical,
            &canonical,
            0,
            &mut remaining,
            &mut remaining_hash_bytes,
            &mut candidates,
        ) {
            return Some((found, true));
        }
        if remaining == 0 || candidates >= MAX_CANDIDATES {
            break;
        }
    }
    None
}

fn search_tree(
    package: &Package,
    directory: &Path,
    approved_root: &Path,
    depth: usize,
    remaining: &mut usize,
    remaining_hash_bytes: &mut u64,
    candidates: &mut usize,
) -> Option<PathBuf> {
    if depth > MAX_DEPTH || *remaining == 0 || *candidates >= MAX_CANDIDATES {
        return None;
    }
    let metadata = fs::symlink_metadata(directory).ok()?;
    if !safe_directory_metadata(&metadata) {
        return None;
    }
    let entries = fs::read_dir(directory).ok()?;
    let mut child_dirs = Vec::new();
    let mut has_package_names = false;
    for entry in entries {
        if *remaining == 0 {
            break;
        }
        *remaining -= 1;
        let entry = entry.ok()?;
        let name = entry.file_name();
        if package.files.iter().any(|file| name == file.filename()) {
            has_package_names = true;
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).ok()?;
        if safe_directory_metadata(&metadata) {
            child_dirs.push(entry.path());
        }
    }
    if has_package_names {
        *candidates += 1;
        if verify_candidate(package, directory, approved_root, remaining_hash_bytes).is_ok() {
            return Some(directory.to_path_buf());
        }
    }
    for child in child_dirs {
        if let Some(found) = search_tree(
            package,
            &child,
            approved_root,
            depth + 1,
            remaining,
            remaining_hash_bytes,
            candidates,
        ) {
            return Some(found);
        }
    }
    None
}

fn verify_candidate(
    package: &Package,
    dir: &Path,
    approved_root: &Path,
    remaining_hash_bytes: &mut u64,
) -> io::Result<()> {
    let snapshot = dir
        .ancestors()
        .find(|ancestor| ancestor.file_name().is_some_and(|name| name == "snapshots"));
    for pin in package.files {
        if pin.bytes > *remaining_hash_bytes {
            return Err(invalid_data(
                "external package hash scan exceeded its byte budget",
            ));
        }
        *remaining_hash_bytes -= pin.bytes;
        let path = dir.join(pin.filename());
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            let snapshots = snapshot
                .ok_or_else(|| invalid_data("external package contains an unapproved link"))?;
            let repository = snapshots
                .parent()
                .ok_or_else(|| invalid_data("invalid snapshot layout"))?;
            let canonical_repository = fs::canonicalize(repository)?;
            let canonical_root = fs::canonicalize(approved_root)?;
            if !canonical_repository.starts_with(&canonical_root) {
                return Err(invalid_data("snapshot escaped its approved root"));
            }
            let target = fs::canonicalize(&path)?;
            if !target.starts_with(canonical_repository.join("blobs")) {
                return Err(invalid_data("snapshot link does not target its blob store"));
            }
            verify_file(&target, pin)?;
        } else {
            verify_file(&path, pin)?;
        }
    }
    verify_names(package, dir)
}

fn verify_names(package: &Package, dir: &Path) -> io::Result<()> {
    let mut names = Vec::with_capacity(package.files.len());
    for entry in fs::read_dir(dir)? {
        if names.len() == package.files.len() {
            return Err(invalid_data("external package contains too many files"));
        }
        names.push(entry?.file_name());
    }
    names.sort();
    let mut expected: Vec<std::ffi::OsString> = package
        .files
        .iter()
        .map(|pin| pin.filename().into())
        .collect();
    expected.sort();
    if names == expected {
        Ok(())
    } else {
        Err(invalid_data(
            "external package is incomplete or contains undeclared files",
        ))
    }
}

fn cleanup_staging(package: &Package, staging: &Path) -> io::Result<()> {
    if !is_safe_directory(staging)? {
        return Ok(());
    }
    verify_owned_names(package, staging)?;
    for pin in package.files {
        let path = staging.join(pin.filename());
        remove_fixed_entry(&path)?;
    }
    fs::remove_dir(staging)
}

fn remove_damaged_managed(package: &Package, dir: &Path) -> io::Result<()> {
    verify_owned_names(package, dir)?;
    for pin in package.files {
        remove_fixed_entry(&dir.join(pin.filename()))?;
    }
    fs::remove_dir(dir)
}

fn verify_owned_names(package: &Package, dir: &Path) -> io::Result<()> {
    let mut count = 0;
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        if !package.files.iter().any(|pin| name == pin.filename()) {
            return Err(invalid_data(
                "refusing to alter a package directory with undeclared data",
            ));
        }
        count += 1;
        if count > package.files.len() {
            return Err(invalid_data(
                "refusing to alter an oversized package directory",
            ));
        }
    }
    Ok(())
}

fn remove_fixed_entry(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.is_file() || metadata.file_type().is_symlink() {
        fs::remove_file(path)
    } else {
        Err(invalid_data("refusing to remove a non-file package entry"))
    }
}

fn remove_partials(package: &Package, root: &Path) -> io::Result<()> {
    for pin in package.files {
        remove_owned_partial(&partial_path(root, package, pin))?;
    }
    Ok(())
}

fn remove_owned_partial(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if safe_file_metadata(&metadata) => fs::remove_file(path),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn create_private_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    fs::create_dir(path)
}
