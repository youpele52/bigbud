use std::ffi::CString;
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::workspace::WorkspaceError;

static NEXT_PROBE: AtomicU64 = AtomicU64::new(0);

pub(super) struct Probe {
    stage: File,
    root: File,
    root_name: CString,
    top: File,
    top_name: CString,
    child_dirs: Vec<CString>,
    reservations: Vec<(File, CString, bool)>,
    finished: bool,
}

impl Probe {
    pub(super) fn new(stage: File) -> Result<Self, WorkspaceError> {
        let root_name = loop {
            let sequence = NEXT_PROBE.fetch_add(1, Ordering::Relaxed);
            let candidate =
                name(format!("path-probe-{}-{sequence}", std::process::id()).as_bytes())?;
            // SAFETY: stage is an opened private directory and candidate is NUL terminated.
            if unsafe { libc::mkdirat(stage.as_raw_fd(), candidate.as_ptr(), 0o700) } == 0 {
                break candidate;
            }
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(WorkspaceError::Io(error));
            }
        };
        let root = match open_directory(&stage, &root_name) {
            Ok(root) => root,
            Err(error) => {
                // SAFETY: this call created the empty root directory under the open stage descriptor.
                let _removed = unsafe {
                    libc::unlinkat(stage.as_raw_fd(), root_name.as_ptr(), libc::AT_REMOVEDIR)
                };
                return Err(error);
            }
        };
        let top_name = name(b"top")?;
        // SAFETY: root is a private scratch directory and top_name is a NUL-terminated leaf.
        if unsafe { libc::mkdirat(root.as_raw_fd(), top_name.as_ptr(), 0o700) } < 0 {
            let error = std::io::Error::last_os_error();
            // SAFETY: root was created above and is still empty.
            let _removed = unsafe {
                libc::unlinkat(stage.as_raw_fd(), root_name.as_ptr(), libc::AT_REMOVEDIR)
            };
            return Err(WorkspaceError::Io(error));
        }
        let top = match open_directory(&root, &top_name) {
            Ok(top) => top,
            Err(error) => {
                // SAFETY: both directories were created above and remain empty.
                let _top_removed = unsafe {
                    libc::unlinkat(root.as_raw_fd(), top_name.as_ptr(), libc::AT_REMOVEDIR)
                };
                let _root_removed = unsafe {
                    libc::unlinkat(stage.as_raw_fd(), root_name.as_ptr(), libc::AT_REMOVEDIR)
                };
                return Err(error);
            }
        };
        Ok(Self {
            stage,
            root,
            root_name,
            top,
            top_name,
            child_dirs: Vec::new(),
            reservations: Vec::new(),
            finished: false,
        })
    }

    pub(super) fn root(&self) -> Result<File, WorkspaceError> {
        self.top.try_clone().map_err(WorkspaceError::Io)
    }

    /// Returns false only when the filesystem reports a name collision.
    pub(super) fn reserve(
        &mut self,
        parent: &File,
        component: &[u8],
        directory: bool,
    ) -> Result<bool, WorkspaceError> {
        let component = name(component)?;
        let parent_entry = parent.try_clone().map_err(WorkspaceError::Io)?;
        let result = if directory {
            // SAFETY: parent is a probe directory and component is a NUL-terminated leaf.
            unsafe { libc::mkdirat(parent.as_raw_fd(), component.as_ptr(), 0o700) }
        } else {
            // SAFETY: exclusive create detects aliases, does not follow links, and writes only in probe.
            unsafe {
                libc::openat(
                    parent.as_raw_fd(),
                    component.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600,
                )
            }
        };
        if result < 0 {
            let error = std::io::Error::last_os_error();
            return if error.kind() == std::io::ErrorKind::AlreadyExists {
                Ok(false)
            } else {
                Err(WorkspaceError::Io(error))
            };
        }
        self.reservations.push((parent_entry, component, directory));
        if !directory {
            // SAFETY: openat returned a new descriptor and is closed exactly once.
            if unsafe { libc::close(result) } < 0 {
                return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
            }
        }
        Ok(true)
    }

    pub(super) fn new_child_parent(&mut self) -> Result<File, WorkspaceError> {
        let name = name(format!("d{}", self.child_dirs.len()).as_bytes())?;
        // SAFETY: root is a private directory and name is NUL terminated.
        if unsafe { libc::mkdirat(self.root.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
            return Err(WorkspaceError::Io(std::io::Error::last_os_error()));
        }
        let child = match open_directory(&self.root, &name) {
            Ok(child) => child,
            Err(error) => {
                // SAFETY: this call created the empty child probe directory.
                let _removed = unsafe {
                    libc::unlinkat(self.root.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR)
                };
                return Err(error);
            }
        };
        self.child_dirs.push(name);
        Ok(child)
    }

    pub(super) fn finish(mut self) -> Result<(), WorkspaceError> {
        self.cleanup()?;
        self.finished = true;
        Ok(())
    }

    fn cleanup(&mut self) -> Result<(), WorkspaceError> {
        for (parent, entry, directory) in self.reservations.iter().rev() {
            // SAFETY: each name was exclusively created by this probe under its retained parent.
            let flags = if *directory { libc::AT_REMOVEDIR } else { 0 };
            if unsafe { libc::unlinkat(parent.as_raw_fd(), entry.as_ptr(), flags) } < 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(WorkspaceError::Io(error));
                }
            }
        }
        for child in self.child_dirs.iter().rev() {
            // SAFETY: child is an empty probe directory owned by this probe.
            if unsafe { libc::unlinkat(self.root.as_raw_fd(), child.as_ptr(), libc::AT_REMOVEDIR) }
                < 0
            {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(WorkspaceError::Io(error));
                }
            }
        }
        // SAFETY: top is empty after its reservations have been removed.
        if unsafe {
            libc::unlinkat(
                self.root.as_raw_fd(),
                self.top_name.as_ptr(),
                libc::AT_REMOVEDIR,
            )
        } < 0
        {
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(WorkspaceError::Io(error));
            }
        }
        // SAFETY: root is empty after the top and child probe directories were removed.
        if unsafe {
            libc::unlinkat(
                self.stage.as_raw_fd(),
                self.root_name.as_ptr(),
                libc::AT_REMOVEDIR,
            )
        } < 0
        {
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(WorkspaceError::Io(error));
            }
        }
        self.stage.sync_all().map_err(WorkspaceError::Io)
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        if !self.finished {
            let _cleanup_result = self.cleanup();
            self.finished = true;
        }
    }
}

fn open_directory(parent: &File, leaf: &CString) -> Result<File, WorkspaceError> {
    // SAFETY: parent is open and O_NOFOLLOW prevents following the final entry.
    let descriptor = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            leaf.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if descriptor < 0 {
        Err(WorkspaceError::Io(std::io::Error::last_os_error()))
    } else {
        // SAFETY: openat returned an owned descriptor.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

fn name(bytes: &[u8]) -> Result<CString, WorkspaceError> {
    CString::new(bytes)
        .map_err(|_| WorkspaceError::InvalidPath("invalid transfer path component".to_owned()))
}
