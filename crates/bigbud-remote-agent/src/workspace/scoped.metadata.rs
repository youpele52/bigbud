//! Discovery uses pinned directory descriptors and no-follow metadata; never open a leaf.
use super::*;

pub(crate) struct Probe {
    pub root: String,
    pub root_id: String,
    pub leaf: String,
    pub leaf_id: Option<String>,
    pub size: Option<u64>,
}

#[cfg(target_os = "macos")]
fn darwin_leaf(
    directory: &File,
    name: &std::ffi::CStr,
) -> Result<Option<(String, u64)>, WorkspaceError> {
    let Some(stat) = super::super::entries_unix::stat_at(directory.as_raw_fd(), name)? else {
        return Ok(None);
    };
    let device = directory.metadata().map_err(map_io)?.dev();
    if stat.st_mode & libc::S_IFMT != libc::S_IFREG
        || stat.st_nlink != 1
        || stat.st_dev as u64 != device
        || stat.st_ino == 0
        || stat.st_birthtime < 0
        || !(0..1_000_000_000).contains(&stat.st_birthtime_nsec)
    {
        return Err(WorkspaceError::NotRegularFile);
    }
    let birth = stat.st_birthtime as u128 * 1_000_000_000 + stat.st_birthtime_nsec as u128;
    if birth == 0 {
        return Err(WorkspaceError::FileChanged);
    }
    let size = u64::try_from(stat.st_size).map_err(|_| WorkspaceError::FileChanged)?;
    Ok(Some((format!("{device}:{}:{birth}", stat.st_ino), size)))
}

pub(crate) fn inspect(path: &str, scope: &str, measure: bool) -> Result<Probe, WorkspaceError> {
    let relative = path.strip_prefix('/').ok_or(WorkspaceError::OutsideRoot)?;
    if path.len() > 4095
        || relative.split('/').count() > 256
        || relative.contains(':')
        || !editable_relative_path(relative)
    {
        return Err(WorkspaceError::OutsideRoot);
    }
    let (absolute, leaf) = match scope {
        "subtree" => (path, ""),
        "file" => path.rsplit_once('/').ok_or(WorkspaceError::OutsideRoot)?,
        _ => return Err(WorkspaceError::OutsideRoot),
    };
    let root = identity::qualified_root(absolute)?;
    let directory = &root.root_directory;
    let root_id = identity::file_identity(directory)?;
    let (leaf_id, size) = if leaf.is_empty() {
        (Some(root_id.clone()), None)
    } else {
        let name = CString::new(leaf).map_err(|_| WorkspaceError::OutsideRoot)?;
        #[cfg(target_os = "macos")]
        let observation = darwin_leaf(directory, &name)?;
        #[cfg(target_os = "linux")]
        let observation = match linux::stat_leaf(directory, &name, measure) {
            Err(WorkspaceError::Io(e)) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
            Ok(stat) => {
                if libc::mode_t::from(stat.mode) & libc::S_IFMT != libc::S_IFREG
                    || stat.links != 1
                    || stat.birth() == 0
                    || stat.mount != linux::stat(directory, c"")?.mount
                {
                    return Err(WorkspaceError::NotRegularFile);
                }
                let device = directory.metadata().map_err(map_io)?.dev();
                Some((format!("{device}:{}:{}", stat.ino, stat.birth()), stat.size))
            }
        };
        observation.unzip()
    };
    recheck_root(&root)?;
    Ok(Probe {
        root: absolute.to_owned(),
        root_id,
        leaf: leaf.to_owned(),
        leaf_id,
        size: size.filter(|_| measure),
    })
}
