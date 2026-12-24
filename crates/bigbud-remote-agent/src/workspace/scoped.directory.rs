//! Direct children only. Inspect leaf metadata without opening child directories or content.
use super::super::{entries_unix, transfer_visibility::is_transfer_stage_name};
use super::*;
use crate::workspace::names::editable_component;
use std::ffi::CStr;

pub(crate) struct ExactDirectory(WorkspaceRoot);

pub(crate) struct Child {
    pub name: String,
    pub directory: bool,
    pub identity: String,
}

impl ExactDirectory {
    pub(crate) fn bind(absolute: &str, root_id: &str) -> Result<Self, WorkspaceError> {
        identity::verified_root(absolute, root_id).map(Self)
    }

    pub(crate) fn list(self, limit: usize) -> Result<(Vec<Child>, bool), WorkspaceError> {
        if !(1..=256).contains(&limit) {
            return Err(WorkspaceError::DirectoryLimitExceeded);
        }
        recheck_root(&self.0)?;
        let dir = &self.0.root_directory;
        let device = dir.metadata().map_err(map_io)?.dev();
        let (names, truncated) = entries_unix::bounded_names(dir.as_raw_fd(), limit)?;
        let mut entries = Vec::new();
        #[cfg(target_os = "linux")]
        let mount = linux::stat(dir, c"")?.mount;
        for name in names {
            let Ok(text) = name.to_str() else {
                continue;
            };
            if !editable_component(name.as_bytes())
                || text.contains(':')
                || is_transfer_stage_name(name.as_bytes())
            {
                continue;
            }
            #[cfg(target_os = "linux")]
            let facts = child(dir, &name, mount)?;
            #[cfg(target_os = "macos")]
            let facts = child(dir, &name, device)?;
            let Some((directory, ino, birth)) = facts else {
                continue;
            };
            if ino == 0 || birth == 0 {
                continue;
            }
            entries.push(Child {
                name: text.to_owned(),
                directory,
                identity: format!("{device}:{ino}:{birth}"),
            });
        }
        recheck_root(&self.0)?;
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok((entries, truncated))
    }
}

#[cfg(target_os = "linux")]
fn child(dir: &File, name: &CStr, mount: u64) -> Result<Option<(bool, u64, u128)>, WorkspaceError> {
    let stat = linux::stat(dir, name)?;
    if stat.mount != mount {
        return Ok(None);
    }
    let directory = match libc::mode_t::from(stat.mode) & libc::S_IFMT {
        libc::S_IFDIR => true,
        libc::S_IFREG if stat.links == 1 => false,
        _ => return Ok(None),
    };
    Ok(Some((directory, stat.ino, stat.birth())))
}

#[cfg(target_os = "macos")]
fn child(
    dir: &File,
    name: &CStr,
    device: u64,
) -> Result<Option<(bool, u64, u128)>, WorkspaceError> {
    let Some(stat) = entries_unix::stat_at(dir.as_raw_fd(), name)? else {
        return Ok(None);
    };
    if stat.st_dev as u64 != device
        || stat.st_birthtime < 0
        || !(0..1_000_000_000).contains(&stat.st_birthtime_nsec)
    {
        return Ok(None);
    }
    let directory = match stat.st_mode & libc::S_IFMT {
        libc::S_IFDIR => true,
        libc::S_IFREG if stat.st_nlink == 1 => false,
        _ => return Ok(None),
    };
    Ok(Some((
        directory,
        stat.st_ino,
        stat.st_birthtime as u128 * 1_000_000_000 + stat.st_birthtime_nsec as u128,
    )))
}
