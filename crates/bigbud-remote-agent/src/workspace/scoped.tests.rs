use super::super::write_test_support::TestRoot;
use super::*;
use std::fs;
use std::os::unix::fs::symlink;

fn fixture() -> (TestRoot, WorkspaceRoot) {
    let tmp = TestRoot::new();
    fs::create_dir(tmp.0.join("dir")).unwrap();
    fs::write(tmp.0.join("dir/item"), b"abcd").unwrap();
    let root = WorkspaceRoot::open(&tmp.0).unwrap();
    (tmp, root)
}

#[test]
fn exact_bounds_and_revision() {
    let (tmp, root) = fixture();
    let lease = ExactRead::bind(&root, "dir/item", 4).unwrap();
    assert!(lease.read(5, 4).is_err());
    assert!(lease.read(4, 3).is_err());
    assert!(lease.read(4, usize::MAX).is_err());
    for _ in 0..2 {
        assert_eq!(lease.read(4, 4).unwrap(), b"abcd");
    }
    fs::write(tmp.0.join("dir/item"), b"abcde").unwrap();
    assert!(lease.read(4, 5).is_err());
}

#[test]
fn rejects_aliases_and_swapped_files() {
    let (tmp, root) = fixture();
    for path in [
        "",
        "/item",
        "dir//item",
        "dir/./item",
        "dir/../dir/item",
        "C:/item",
        "dir\\item",
        "dir/item\0",
        "dir",
    ] {
        assert!(ExactRead::bind(&root, path, 1).is_err());
    }
    let lease = ExactRead::bind(&root, "dir/item", 1).unwrap();
    let path = tmp.0.join("dir/item");
    fs::rename(&path, tmp.0.join("other")).unwrap();
    fs::write(&path, b"abcd").unwrap();
    assert!(lease.read(1, 4).is_err());
    fs::hard_link(&path, tmp.0.join("alias")).unwrap();
    assert!(ExactRead::bind(&root, "dir/item", 1).is_err());
    fs::remove_file(&path).unwrap();
    symlink("../other", path).unwrap();
    assert!(ExactRead::bind(&root, "dir/item", 1).is_err());
}

#[test]
fn refuses_directory_and_root_substitution() {
    let (tmp, root) = fixture();
    let lease = ExactRead::bind(&root, "dir/item", 1).unwrap();
    fs::rename(tmp.0.join("dir"), tmp.0.join("old")).unwrap();
    symlink("old", tmp.0.join("dir")).unwrap();
    assert!(lease.read(1, 4).is_err());
    assert!(ExactRead::bind(&root, "dir/item", 1).is_err());
    fs::remove_file(tmp.0.join("dir")).unwrap();
    fs::rename(tmp.0.join("old"), tmp.0.join("dir")).unwrap();
    let other = TestRoot::new();
    fs::rename(&tmp.0, other.0.join("old")).unwrap();
    fs::create_dir(&tmp.0).unwrap();
    assert!(lease.read(1, 4).is_err());
}

#[cfg(target_os = "linux")]
fn stage(tmp: &TestRoot) -> File {
    linux::anonymous_file(&File::open(&tmp.0).unwrap()).unwrap()
}

#[cfg(target_os = "macos")]
fn stage(tmp: &TestRoot) -> File {
    use std::os::unix::fs::OpenOptionsExt;
    let path = tmp.0.join("stage");
    let file = File::options()
        .create_new(true)
        .mode(0o600)
        .read(true)
        .write(true)
        .open(&path)
        .unwrap();
    fs::remove_file(path).unwrap();
    file
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn staged_create_never_overwrites_a_racing_writer() {
    let (tmp, root) = fixture();
    let bind = || ExactCreate::bind(&root, "dir/new", 1).unwrap();
    assert!(matches!(
        ExactCreate::bind(&root, "dir/item", 1),
        Err(WorkspaceError::AlreadyExists)
    ));
    symlink("missing", tmp.0.join("dir/link")).unwrap();
    assert!(matches!(
        ExactCreate::bind(&root, "dir/link", 1),
        Err(WorkspaceError::AlreadyExists)
    ));
    let first = bind();
    let other = bind();
    assert!(bind().publish(2, stage(&tmp), b"stale").is_err());
    assert!(!tmp.0.join("dir/new").exists());
    first.publish(1, stage(&tmp), b"winner").unwrap();
    assert!(matches!(
        other.publish(1, stage(&tmp), b"loser"),
        Err(WorkspaceError::AlreadyExists)
    ));
    assert_eq!(fs::read(tmp.0.join("dir/new")).unwrap(), b"winner");
    let lease = ExactCreate::bind(&root, "dir/next", 1).unwrap();
    fs::rename(tmp.0.join("dir"), tmp.0.join("old")).unwrap();
    fs::create_dir(tmp.0.join("dir")).unwrap();
    assert!(lease.publish(1, stage(&tmp), b"wrong").is_err());
    for parent in ["dir", "old"] {
        assert!(!tmp.0.join(parent).join("next").exists());
    }
}
