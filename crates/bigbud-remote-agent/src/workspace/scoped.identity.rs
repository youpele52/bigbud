use super::*;

pub(crate) fn file_identity(file: &File) -> Result<String, WorkspaceError> {
    let meta = file.metadata().map_err(map_io)?;
    #[cfg(target_os = "linux")]
    let birth = linux::stat(file, c"")?.birth();
    #[cfg(target_os = "macos")]
    let birth = meta
        .created()
        .map_err(map_io)?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| WorkspaceError::FileChanged)?
        .as_nanos();
    if meta.ino() == 0 || birth == 0 {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(format!("{}:{}:{birth}", meta.dev(), meta.ino()))
}

fn verify(file: &File, expected: &str) -> Result<(), WorkspaceError> {
    if file_identity(file)? != expected {
        return Err(WorkspaceError::FileChanged);
    }
    Ok(())
}

impl ExactRead {
    pub(crate) fn bind_verified(
        absolute: &str,
        root_id: &str,
        relative: &str,
        leaf_id: &str,
        revision: u64,
    ) -> Result<Self, WorkspaceError> {
        let root = verified_root(absolute, root_id)?;
        let lease = Self::bind(&root, relative, revision)?;
        verify(&lease.pinned, leaf_id)?;
        Ok(lease)
    }
}

pub(super) fn verified_root(
    absolute: &str,
    root_id: &str,
) -> Result<WorkspaceRoot, WorkspaceError> {
    let root = qualified_root(absolute)?;
    verify(&root.root_directory, root_id)?;
    Ok(root)
}

pub(super) fn qualified_root(absolute: &str) -> Result<WorkspaceRoot, WorkspaceError> {
    let suffix = absolute
        .strip_prefix('/')
        .ok_or(WorkspaceError::OutsideRoot)?;
    if absolute.len() > 4095
        || suffix
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(WorkspaceError::OutsideRoot);
    }
    let root = WorkspaceRoot::open_scoped(absolute)?;
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: the directory is live and info is writable for exactly one statfs.
    if unsafe { libc::fstatfs(root.root_directory.as_raw_fd(), info.as_mut_ptr()) } != 0 {
        return Err(map_io(io::Error::last_os_error()));
    }
    // SAFETY: successful fstatfs initialized the structure.
    let info = unsafe { info.assume_init() };
    #[cfg(target_os = "linux")]
    if !matches!(info.f_type, 0x794c7630 | 0xef53 | 0x01021994) {
        // OverlayFS, ext-family or tmpfs only. Birth/mount checks and the actual
        // O_TMPFILE/linkat operations must also succeed; no network or path fallback.
        return Err(WorkspaceError::OutsideRoot);
    }
    #[cfg(target_os = "macos")]
    if info.f_flags & libc::MNT_LOCAL as u32 == 0
        || !info
            .f_fstypename
            .iter()
            .take(5)
            .map(|c| *c as u8)
            .eq(*b"apfs\0")
    {
        return Err(WorkspaceError::OutsideRoot);
    }
    Ok(root)
}
