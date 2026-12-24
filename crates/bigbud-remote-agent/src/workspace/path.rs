use std::fs;
#[cfg(unix)]
use std::io;
use std::path::{Component, Path, PathBuf};
#[cfg(unix)]
use std::sync::Arc;

#[cfg(unix)]
use std::ffi::CString;
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;

use super::{WorkspaceError, map_io};

#[derive(Debug, Clone)]
pub struct WorkspaceRoot {
    canonical_root: PathBuf,
    #[cfg(unix)]
    pub(super) root_directory: Arc<fs::File>,
}

#[cfg(unix)]
pub(super) fn walk_absolute(absolute: &Path) -> Result<fs::File, WorkspaceError> {
    walk_checked(absolute, |_| Ok(()))
}

#[cfg(unix)]
pub(super) fn walk_checked(
    absolute: &Path,
    check: impl Fn(&fs::File) -> Result<(), WorkspaceError>,
) -> Result<fs::File, WorkspaceError> {
    if !absolute.is_absolute() {
        return Err(WorkspaceError::OutsideRoot);
    }
    let mut current = fs::File::open("/").map_err(map_io)?;
    for part in absolute.components() {
        if part == Component::RootDir {
            continue;
        }
        let Component::Normal(name) = part else {
            return Err(WorkspaceError::OutsideRoot);
        };
        let name = CString::new(name.as_bytes()).map_err(|_| WorkspaceError::OutsideRoot)?;
        let fd = open_directory_at(current.as_raw_fd(), &name).map_err(map_io)?;
        // SAFETY: open_directory_at returned a fresh descriptor transferred exactly once.
        current = unsafe { fs::File::from_raw_fd(fd) };
        check(&current)?;
    }
    Ok(current)
}

impl WorkspaceRoot {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(super) fn open_scoped(absolute: &str) -> Result<Self, WorkspaceError> {
        let canonical_root = PathBuf::from(absolute);
        let directory = walk_absolute(&canonical_root)?;
        Ok(Self {
            canonical_root,
            root_directory: Arc::new(directory),
        })
    }

    pub fn open(root: impl AsRef<Path>) -> Result<Self, WorkspaceError> {
        if fs::symlink_metadata(root.as_ref())
            .map_err(map_io)?
            .file_type()
            .is_symlink()
        {
            return Err(WorkspaceError::SymlinkComponent);
        }
        let canonical_root = fs::canonicalize(root).map_err(map_io)?;
        if !fs::metadata(&canonical_root).map_err(map_io)?.is_dir() {
            return Err(WorkspaceError::RootNotDirectory);
        }
        #[cfg(unix)]
        let root_directory = fs::File::open(&canonical_root).map_err(map_io)?;
        Ok(Self {
            canonical_root,
            #[cfg(unix)]
            root_directory: Arc::new(root_directory),
        })
    }

    pub fn root(&self) -> &Path {
        &self.canonical_root
    }

    pub fn resolve_directory(&self, relative_path: &str) -> Result<PathBuf, WorkspaceError> {
        let path = self.resolve_existing(relative_path)?;
        if !fs::metadata(&path).map_err(map_io)?.is_dir() {
            return Err(WorkspaceError::NotDirectory);
        }
        Ok(path)
    }

    pub(super) fn resolve_existing(&self, relative_path: &str) -> Result<PathBuf, WorkspaceError> {
        let relative = validate_relative_path(relative_path)?;
        let mut current = self.canonical_root.clone();
        for component in relative.components() {
            let Component::Normal(name) = component else {
                return Err(WorkspaceError::InvalidPath(relative_path.to_owned()));
            };
            current.push(name);
            let metadata = fs::symlink_metadata(&current).map_err(|error| {
                if error.kind() == std::io::ErrorKind::NotFound {
                    WorkspaceError::NotFound(relative_path.to_owned())
                } else {
                    WorkspaceError::Io(error)
                }
            })?;
            if metadata.file_type().is_symlink() {
                return Err(WorkspaceError::SymlinkComponent);
            }
        }
        let canonical = fs::canonicalize(&current).map_err(map_io)?;
        if !canonical.starts_with(&self.canonical_root) {
            return Err(WorkspaceError::OutsideRoot);
        }
        Ok(canonical)
    }

    #[cfg(unix)]
    pub(crate) fn open_file(&self, relative_path: &str) -> Result<fs::File, WorkspaceError> {
        self.open_file_os(std::ffi::OsStr::new(relative_path))
    }

    /// [`open_file`](Self::open_file) for any path bytes (E4d: names that aren't UTF-8).
    #[cfg(unix)]
    pub(crate) fn open_file_os(
        &self,
        relative_os: &std::ffi::OsStr,
    ) -> Result<fs::File, WorkspaceError> {
        let label = relative_os.to_string_lossy();
        let relative_path: &str = &label;
        let relative = validate_relative_os(relative_os)?;
        let components = relative
            .components()
            .map(|component| match component {
                Component::Normal(name) => Ok(name.to_owned()),
                _ => Err(WorkspaceError::InvalidPath(relative_path.to_owned())),
            })
            .collect::<Result<Vec<_>, _>>()?;
        if components.is_empty() {
            let current = CString::new(".")
                .map_err(|_| WorkspaceError::InvalidPath(relative_path.to_owned()))?;
            let descriptor =
                open_directory_at(self.root_directory.as_raw_fd(), &current).map_err(map_io)?;
            return Ok(unsafe { fs::File::from_raw_fd(descriptor) });
        }

        let mut directory = self.root_directory.try_clone().map_err(map_io)?;
        for (index, component) in components.iter().enumerate() {
            let name = CString::new(component.as_bytes())
                .map_err(|_| WorkspaceError::InvalidPath(relative_path.to_owned()))?;
            let last = index + 1 == components.len();
            let flags = if last {
                // O_NONBLOCK: a FIFO swapped in at the path must not hang the open (E4b
                // review); reads of regular files are unaffected, and callers refuse
                // anything that isn't a regular file (or a folder for listings).
                libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK
            } else {
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW
            };
            let descriptor = unsafe { libc::openat(directory.as_raw_fd(), name.as_ptr(), flags) };
            if descriptor < 0 {
                return Err(map_open_error(relative_path));
            }
            let opened = unsafe { fs::File::from_raw_fd(descriptor) };
            if last {
                return Ok(opened);
            }
            directory = opened;
        }
        Err(WorkspaceError::NotFound(relative_path.to_owned()))
    }

    #[cfg(unix)]
    pub(super) fn open_or_create_directory(
        &self,
        relative_path: &Path,
    ) -> Result<fs::File, WorkspaceError> {
        let mut directory = self.root_directory.try_clone().map_err(map_io)?;
        for component in relative_path.components() {
            let Component::Normal(name) = component else {
                return Err(WorkspaceError::InvalidPath(
                    relative_path.display().to_string(),
                ));
            };
            let name = CString::new(name.as_bytes())
                .map_err(|_| WorkspaceError::InvalidPath(relative_path.display().to_string()))?;
            let descriptor = open_directory_at(directory.as_raw_fd(), &name);
            let descriptor = match descriptor {
                Ok(descriptor) => descriptor,
                Err(error) if error.raw_os_error() == Some(libc::ENOENT) => {
                    let created =
                        unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) };
                    if created < 0 {
                        let create_error = std::io::Error::last_os_error();
                        if create_error.raw_os_error() != Some(libc::EEXIST) {
                            return Err(map_io(create_error));
                        }
                    }
                    open_directory_at(directory.as_raw_fd(), &name).map_err(|open_error| {
                        map_directory_open_error(&open_error, relative_path)
                    })?
                }
                Err(error) => return Err(map_directory_open_error(&error, relative_path)),
            };
            directory = unsafe { fs::File::from_raw_fd(descriptor) };
        }
        Ok(directory)
    }

    #[cfg(not(unix))]
    pub(crate) fn open_file(&self, relative_path: &str) -> Result<fs::File, WorkspaceError> {
        fs::File::open(self.resolve_existing(relative_path)?).map_err(map_io)
    }

    /// Non-Unix hosts address UTF-8 paths only.
    #[cfg(not(unix))]
    pub(crate) fn open_file_os(
        &self,
        relative_os: &std::ffi::OsStr,
    ) -> Result<fs::File, WorkspaceError> {
        let relative_path = relative_os.to_str().ok_or_else(|| {
            WorkspaceError::InvalidPath(relative_os.to_string_lossy().into_owned())
        })?;
        self.open_file(relative_path)
    }

    #[cfg(not(unix))]
    pub(super) fn resolve_or_create_directory(
        &self,
        relative_path: &Path,
    ) -> Result<PathBuf, WorkspaceError> {
        let mut current = self.canonical_root.clone();
        for component in relative_path.components() {
            let Component::Normal(name) = component else {
                return Err(WorkspaceError::InvalidPath(
                    relative_path.display().to_string(),
                ));
            };
            current.push(name);
            match fs::symlink_metadata(&current) {
                Ok(metadata) => {
                    if metadata.file_type().is_symlink() {
                        return Err(WorkspaceError::SymlinkComponent);
                    }
                    if !metadata.is_dir() {
                        return Err(WorkspaceError::NotDirectory);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    fs::create_dir(&current).map_err(map_io)?;
                }
                Err(error) => return Err(WorkspaceError::Io(error)),
            }
        }
        Ok(current)
    }

    pub(crate) fn relative_path(&self, path: &Path) -> Result<String, WorkspaceError> {
        path.strip_prefix(&self.canonical_root)
            .map_err(|_| WorkspaceError::OutsideRoot)
            .and_then(|relative| {
                let value = relative
                    .to_str()
                    .ok_or_else(|| WorkspaceError::InvalidPath("non-UTF-8 path".to_owned()))?;
                wire_path(value)
            })
    }
}

/// A native relative path as a `/`-separated wire path. On Unix a backslash is part of a name,
/// so rewriting it to `/` would alias another entry (`a\\b` would become `a/b`); such a path
/// is refused instead (no read or write accepts a backslash). Windows separators are rewritten.
pub(super) fn wire_path(value: &str) -> Result<String, WorkspaceError> {
    if cfg!(unix) {
        if value.contains('\\') {
            return Err(WorkspaceError::InvalidPath("backslash in name".to_owned()));
        }
        Ok(value.to_owned())
    } else {
        Ok(value.replace('\\', "/"))
    }
}

pub(super) fn validate_relative_path(relative_path: &str) -> Result<PathBuf, WorkspaceError> {
    validate_relative_os(std::ffi::OsStr::new(relative_path))
}

/// [`validate_relative_path`] for any path bytes (E4d: a name that isn't UTF-8 is read by its
/// bytes, with the same rules).
pub(super) fn validate_relative_os(
    relative_os: &std::ffi::OsStr,
) -> Result<PathBuf, WorkspaceError> {
    let relative_path = relative_os.to_string_lossy();
    let bytes = relative_os.as_encoded_bytes();
    if bytes.contains(&0) || bytes.contains(&b'\\') {
        return Err(WorkspaceError::InvalidPath(relative_path.into_owned()));
    }
    let path = Path::new(relative_os);
    if path.is_absolute() {
        return Err(WorkspaceError::InvalidPath(relative_path.into_owned()));
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => normalized.push(name),
            Component::CurDir => {}
            Component::RootDir | Component::Prefix(_) | Component::ParentDir => {
                return Err(WorkspaceError::InvalidPath(relative_path.into_owned()));
            }
        }
    }
    Ok(normalized)
}

/// [`validate_relative_path`] plus the D10 name rules for a write, create or folder create:
/// every component must be [`editable_component`](crate::workspace::names::editable_component).
/// Like reads, `./` and repeated separators are normalised away first; the root has no
/// components and keeps its own refusal at the caller.
pub(super) fn validate_editable_path(relative_path: &str) -> Result<PathBuf, WorkspaceError> {
    let relative = validate_relative_path(relative_path)?;
    #[cfg(unix)]
    let editable = relative.components().all(|component| {
        crate::workspace::names::editable_component(component.as_os_str().as_bytes())
    });
    #[cfg(not(unix))]
    let editable = relative.components().all(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| crate::workspace::names::editable_component(name.as_bytes()))
    });
    if editable {
        Ok(relative)
    } else {
        Err(WorkspaceError::InvalidPath(relative_path.to_owned()))
    }
}

#[cfg(unix)]
fn map_open_error(relative_path: &str) -> WorkspaceError {
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() == Some(libc::ELOOP)
        || error.kind() == std::io::ErrorKind::NotADirectory
    {
        WorkspaceError::SymlinkComponent
    } else if error.kind() == std::io::ErrorKind::NotFound {
        WorkspaceError::NotFound(relative_path.to_owned())
    } else {
        WorkspaceError::Io(error)
    }
}

#[cfg(unix)]
pub(super) fn open_directory_at(
    directory_fd: std::os::unix::io::RawFd,
    name: &CString,
) -> io::Result<i32> {
    let descriptor = unsafe {
        libc::openat(
            directory_fd,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if descriptor < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(descriptor)
    }
}

#[cfg(unix)]
fn map_directory_open_error(error: &io::Error, relative_path: &Path) -> WorkspaceError {
    if error.raw_os_error() == Some(libc::ELOOP) || error.kind() == io::ErrorKind::NotADirectory {
        WorkspaceError::SymlinkComponent
    } else if error.kind() == io::ErrorKind::NotFound {
        WorkspaceError::NotFound(relative_path.display().to_string())
    } else {
        WorkspaceError::Io(io::Error::new(error.kind(), error.to_string()))
    }
}
