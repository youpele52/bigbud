//! U33: an `IdentityAgent` that is the account's own symlink to the socket,
//! as 1Password documents (`~/.1password/agent.sock` pointing into
//! `~/Library/Group Containers/…/t/agent.sock`). One absolute hop is followed;
//! the link and every directory above it must be the account's (or root's)
//! and writable by no one else, and the socket itself then passes the usual
//! socket checks. The socket path may contain spaces, so the option quotes it.

use super::{ErrorCode, UNSUPPORTED};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub(super) struct LinkStamp {
    link: PathBuf,
    file: (u64, u64),
    changed: (i64, i64),
}

impl LinkStamp {
    /// The link still exists unchanged and still names `socket`.
    pub(super) fn unchanged(&self, socket: &Path) -> bool {
        follow(&self.link).is_ok_and(|(target, link)| {
            target == socket
                && link.is_some_and(|now| now.file == self.file && now.changed == self.changed)
        })
    }
}

/// The socket `path` names: itself, or the target of the account's own link.
pub(super) fn follow(path: &Path) -> Result<(PathBuf, Option<LinkStamp>), ErrorCode> {
    let meta = fs::symlink_metadata(path).map_err(|_| UNSUPPORTED)?;
    if !meta.file_type().is_symlink() {
        return Ok((path.to_owned(), None));
    }
    // SAFETY: geteuid takes no arguments and observes only the current process.
    let uid = unsafe { libc::geteuid() };
    if meta.uid() != uid {
        return Err(UNSUPPORTED);
    }
    for dir in path.ancestors().skip(1) {
        let parent = fs::symlink_metadata(dir).map_err(|_| UNSUPPORTED)?;
        if !parent.is_dir()
            || (parent.uid() != 0 && parent.uid() != uid)
            || (parent.mode() & 0o022 != 0 && !(parent.uid() == 0 && parent.mode() & 0o1000 != 0))
        {
            return Err(UNSUPPORTED);
        }
    }
    let target = fs::read_link(path).map_err(|_| UNSUPPORTED)?;
    if !socket_path(&target) {
        return Err(UNSUPPORTED);
    }
    let stamp = LinkStamp {
        link: path.to_owned(),
        file: (meta.dev(), meta.ino()),
        changed: (meta.ctime(), meta.ctime_nsec()),
    };
    Ok((target, Some(stamp)))
}

/// An absolute, normal path of printable ASCII (spaces allowed) that OpenSSH
/// will neither expand (`%`, `$`, `~`) nor mis-split (quotes, backslash).
fn socket_path(path: &Path) -> bool {
    let bytes = path.as_os_str().as_encoded_bytes();
    path.is_absolute()
        && bytes.len() <= 1024
        && bytes
            .iter()
            .all(|&byte| (0x20..0x7f).contains(&byte) && !b"%$~\"'\\".contains(&byte))
        && path.components().all(|part| {
            matches!(
                part,
                std::path::Component::RootDir | std::path::Component::Normal(_)
            )
        })
}

/// `IdentityAgent=<socket>`, quoted when the socket path has a space.
pub(super) fn option(socket: &Path) -> String {
    let path = socket.display();
    if socket.as_os_str().as_encoded_bytes().contains(&b' ') {
        format!("IdentityAgent=\"{path}\"")
    } else {
        format!("IdentityAgent={path}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn follows_one_own_link_and_quotes_a_spaced_socket() {
        // Short enough for a Unix socket address on every platform.
        let root = Path::new("/tmp").join(format!("bbl-{}", std::process::id()));
        let _stale = fs::remove_dir_all(&root);
        let root = {
            fs::create_dir(&root).unwrap();
            fs::canonicalize(&root).unwrap()
        };
        let group = root.join("Group Containers/t");
        fs::create_dir_all(&group).unwrap();
        let socket = group.join("agent.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let link = root.join("agent.sock");
        symlink(&socket, &link).unwrap();
        let (target, stamp) = follow(&link).unwrap();
        assert_eq!(target, socket);
        assert!(stamp.unwrap().unchanged(&socket));
        assert_eq!(follow(&socket).unwrap().0, socket);
        assert_eq!(
            option(&socket),
            format!("IdentityAgent=\"{}\"", socket.display())
        );
        // A link into an expanding or relative path, or under a writable directory, is refused.
        let bad = root.join("bad.sock");
        symlink("relative/agent.sock", &bad).unwrap();
        assert!(follow(&bad).is_err());
        fs::set_permissions(&root, fs::Permissions::from_mode(0o777)).unwrap();
        assert!(follow(&link).is_err());
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        let _cleanup = fs::remove_dir_all(&root);
    }
}
