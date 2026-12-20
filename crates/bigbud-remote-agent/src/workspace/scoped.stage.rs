//! APFS renameatx_np supports EXCL and SWAP, not expected-inode/version replacement.
//! The only publication here is from a private unlinked descriptor into a
//! separately approved, absent leaf. No named intermediate in the workspace.
use super::*;

#[cfg(target_os = "macos")]
fn anonymous_file() -> io::Result<File> {
    // SAFETY: tmpfile takes no arguments and returns a new stream or null. No bytes
    // are written until after the descriptor has been checked for privacy and links.
    let stream = unsafe { libc::tmpfile() };
    if stream.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: stream is live and uniquely owned, and fcntl duplicates its descriptor.
    let fd = unsafe { libc::fcntl(libc::fileno(stream), libc::F_DUPFD_CLOEXEC, 0) };
    let file = if fd < 0 {
        Err(io::Error::last_os_error())
    } else {
        // SAFETY: the successful duplication returned a fresh descriptor owned by File.
        Ok(unsafe { File::from_raw_fd(fd) })
    };
    // SAFETY: this is the only close of the original stream. The duplicate is independent.
    if unsafe { libc::fclose(stream) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file
}

impl StagedCreate {
    pub(crate) fn prepare(
        absolute: &str,
        root_id: &str,
        leaf: &str,
        revision: u64,
        content: &[u8],
    ) -> Result<Self, WorkspaceError> {
        if leaf.contains('/') || content.len() > MAX_WRITE_BYTES {
            return Err(WorkspaceError::OutsideRoot);
        }
        let root = identity::verified_root(absolute, root_id)?;
        let create = ExactCreate::bind(&root, leaf, revision)?;
        #[cfg(target_os = "linux")]
        let file = linux::anonymous_file(&create.0.directory).map_err(map_io)?;
        #[cfg(target_os = "macos")]
        let file = anonymous_file().map_err(map_io)?;
        create.stage(revision, file, content)
    }
}
