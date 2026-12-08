use std::ffi::CStr;
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;

use super::{
    Marker, STAGE_LOCK_WAIT, TransferStage, c_name, effective_uid, hex, lock_stage,
    verify_private_directory,
};
use crate::workspace::{WorkspaceError, WorkspaceRoot};

impl TransferStage {
    pub(crate) fn remove_finished_tree(
        workspace: &WorkspaceRoot,
        destination: &[u8],
        id: [u8; 16],
    ) -> Result<(), WorkspaceError> {
        let parent = match workspace.open_directory_bytes(destination) {
            Err(WorkspaceError::Io(e)) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            other => other?,
        };
        let name = c_name(format!(".bigbud-xfer-{}", hex(&id)).as_bytes())?;
        let stage = match parent.open_directory(&name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            other => other.map_err(WorkspaceError::Io)?,
        };
        verify_private_directory(&stage)?;
        lock_stage(&stage, STAGE_LOCK_WAIT)?;
        if !Marker::read(&stage, &id)?.locked {
            return Err(invalid());
        }
        let journal = crate::transfer::JournalStore::decode_file(super::marker::read_at(
            &stage, c"journal",
        )?)?;
        if journal.transfer_id != id || !journal.committed {
            return Err(invalid());
        }
        let opened = stage.metadata().map_err(WorkspaceError::Io)?;
        let entries = super::read_dir::read_names(&stage).map_err(WorkspaceError::Io)?;
        let mut files = Vec::new();
        let mut tree = false;
        for entry in &entries {
            match entry.to_bytes() {
                b"owner" => continue,
                b"tree" => {
                    let subtree = stage.open_directory(entry).map_err(WorkspaceError::Io)?;
                    verify_private_directory(&subtree)?;
                    if !super::read_dir::read_names(&subtree)
                        .map_err(WorkspaceError::Io)?
                        .is_empty()
                    {
                        return Err(invalid());
                    }
                    tree = true;
                }
                b"journal" | b"path-map" => files.push(entry),
                bytes
                    if bytes.strip_prefix(b"publish-").is_some_and(|suffix| {
                        suffix.len() == 8 && suffix.iter().all(u8::is_ascii_hexdigit)
                    }) =>
                {
                    files.push(entry)
                }
                _ => return Err(invalid()),
            }
        }
        for file in &files {
            let stat = stat_at(&stage, file)?;
            if stat.st_mode & libc::S_IFMT != libc::S_IFREG
                || stat.st_uid != effective_uid()
                || stat.st_nlink != 1
                || stat.st_mode & 0o777 != 0o600
            {
                return Err(invalid());
            }
        }
        let same_stage = || -> Result<(), WorkspaceError> {
            let current = stat_at(&parent, &name)?;
            if u64::try_from(i128::from(current.st_dev)).ok() != Some(opened.dev())
                || u128::from(current.st_ino) != u128::from(opened.ino())
            {
                return Err(invalid());
            }
            Ok(())
        };
        same_stage()?;
        if tree {
            unlink(&stage, c"tree", libc::AT_REMOVEDIR)?;
        }
        for file in files {
            unlink(&stage, file, 0)?;
        }
        same_stage()?;
        unlink(&stage, c"owner", 0)?;
        unlink(&parent, &name, libc::AT_REMOVEDIR)?;
        parent.sync_all().map_err(WorkspaceError::Io)
    }
}

fn unlink(dir: &File, name: &CStr, flags: i32) -> Result<(), WorkspaceError> {
    // SAFETY: name is a single leaf under the opened directory; unlinkat does not follow it.
    if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), flags) } < 0 {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    Ok(())
}

fn stat_at(dir: &File, name: &CStr) -> Result<libc::stat, WorkspaceError> {
    let mut stat = std::mem::MaybeUninit::uninit();
    // SAFETY: name and fd are valid, and fstatat initializes stat on success without following symlinks.
    if unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            stat.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        return Err(WorkspaceError::Io(io::Error::last_os_error()));
    }
    // SAFETY: fstatat succeeded.
    Ok(unsafe { stat.assume_init() })
}

trait DirectoryAt {
    fn open_directory(&self, name: &CStr) -> io::Result<File>;
}
impl DirectoryAt for File {
    fn open_directory(&self, name: &CStr) -> io::Result<File> {
        use std::os::fd::FromRawFd;
        let fd = super::read_dir::open_directory_at(self.as_raw_fd(), name)?;
        // SAFETY: openat transferred ownership of the fresh descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}

fn invalid() -> WorkspaceError {
    WorkspaceError::InvalidPath(
        "unverified or unfinished transfer stage; nothing outside the stage was removed".into(),
    )
}
