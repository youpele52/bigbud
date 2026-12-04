use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::super::{WorkspaceError, WorkspaceRoot};
use super::WriteAccess;

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "bigbud-agent-access-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = chmod(&self.0.join("locked folder"), 0o755);
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn chmod(path: &Path, mode: u32) -> std::io::Result<()> {
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

fn privileged() -> bool {
    // SAFETY: geteuid has no preconditions.
    unsafe { libc::geteuid() == 0 }
}

#[test]
fn reports_file_and_folder_writability_from_the_host() {
    let root = Root::new();
    let name = "My Notes \u{fc} \u{2014} $(x).txt";
    fs::write(root.0.join(name), b"hello").unwrap();
    fs::write(root.0.join("read only.txt"), b"hello").unwrap();
    chmod(&root.0.join("read only.txt"), 0o444).unwrap();
    fs::create_dir(root.0.join("locked folder")).unwrap();
    fs::write(root.0.join("locked folder/inside.txt"), b"hello").unwrap();
    chmod(&root.0.join("locked folder"), 0o555).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let writable = WriteAccess {
        file: true,
        folder: true,
    };
    assert_eq!(workspace.write_access(name).unwrap(), writable);
    if privileged() {
        return;
    }
    assert_eq!(
        workspace.write_access("read only.txt").unwrap(),
        WriteAccess {
            file: false,
            folder: true
        }
    );
    assert_eq!(
        workspace.write_access("locked folder/inside.txt").unwrap(),
        WriteAccess {
            file: true,
            folder: false
        }
    );
}

#[test]
fn never_follows_a_symlinked_folder_or_reports_a_missing_one() {
    let root = Root::new();
    fs::create_dir(root.0.join("real")).unwrap();
    fs::write(root.0.join("real/file.txt"), b"x").unwrap();
    symlink(root.0.join("real"), root.0.join("link")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    assert!(matches!(
        workspace.write_access("link/file.txt"),
        Err(WorkspaceError::SymlinkComponent)
    ));
    assert!(matches!(
        workspace.write_access("missing/file.txt"),
        Err(WorkspaceError::NotFound(_))
    ));
    assert!(matches!(
        workspace.write_access(""),
        Err(WorkspaceError::InvalidPath(_))
    ));
}

#[test]
fn a_final_symlink_or_special_file_is_never_reported_writable() {
    let root = Root::new();
    fs::write(root.0.join("target.txt"), b"x").unwrap();
    symlink(root.0.join("target.txt"), root.0.join("link.txt")).unwrap();
    fs::create_dir(root.0.join("folder")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    // `faccessat` alone would follow the link to the writable target.
    assert!(!workspace.write_access("link.txt").unwrap().file);
    assert!(!workspace.write_access("folder").unwrap().file);
    assert!(workspace.write_access("target.txt").unwrap().file);
}

#[test]
fn a_save_never_replaces_a_file_the_agent_may_not_write() {
    let root = Root::new();
    let path = root.0.join("read only.txt");
    fs::write(&path, b"original").unwrap();
    chmod(&path, 0o444).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    if privileged() {
        return;
    }
    let guarded = workspace.write_file(
        "read only.txt",
        b"next",
        Some(&super::super::content_sha256(b"original")),
    );
    assert!(matches!(guarded, Err(WorkspaceError::FileNotWritable)));
    assert!(matches!(
        workspace.write_file("read only.txt", b"next", None),
        Err(WorkspaceError::FileNotWritable)
    ));
    assert_eq!(fs::read(&path).unwrap(), b"original");
    let leftovers = fs::read_dir(&root.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.starts_with(".bigbud-write-"))
        .count();
    assert_eq!(leftovers, 0);
    // A new file needs only the folder.
    workspace.write_file("new.txt", b"x", None).unwrap();
}
