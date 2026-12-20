//! Native NTFS tests for the Windows scoped owner (phase W1). Built and run only on Windows;
//! the W4 CI job runs them on `windows-2022` and `windows-11-arm`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::*;

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A long-form `C:\...` scratch root (the runner's TEMP may be an 8.3 short path).
fn scratch(name: &str) -> (Scratch, String) {
    let base = std::env::temp_dir().join(format!("bigbud-scoped-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    let canonical = fs::canonicalize(&base).unwrap();
    let text = canonical.to_str().unwrap();
    let plain = text.strip_prefix(r"\\?\").unwrap_or(text).to_owned();
    (Scratch(base), plain)
}

fn identity(path: &Path) -> String {
    file_identity(&File::open(path).unwrap()).unwrap()
}

fn root_identity(absolute: &str) -> String {
    root::identity_of(&Root::open(absolute).unwrap().handle).unwrap()
}

#[test]
fn reads_an_exact_file_and_detects_replacement() {
    let (_guard, root) = scratch("read");
    let file = Path::new(&root).join("a.txt");
    fs::write(&file, b"hello").unwrap();
    let lease =
        ExactRead::bind_verified(&root, &root_identity(&root), "a.txt", &identity(&file), 1)
            .unwrap();
    assert_eq!(lease.read(1, 1024).unwrap(), b"hello");
    assert!(matches!(
        lease.read(2, 1024),
        Err(WorkspaceError::ReadLeaseUnknown)
    ));
    fs::remove_file(&file).unwrap();
    fs::write(&file, b"hello").unwrap();
    assert!(
        lease.read(1, 1024).is_err(),
        "a replaced file must not be read"
    );
}

#[test]
fn refuses_aliases_streams_devices_and_hard_links() {
    let (_guard, root) = scratch("alias");
    let file = Path::new(&root).join("a.txt");
    fs::write(&file, b"x").unwrap();
    let root_id = root_identity(&root);
    let leaf_id = identity(&file);
    for alias in [
        "A.TXT",
        "a.txt:stream",
        "a.txt::$DATA",
        "CON",
        "a.txt.",
        "a.txt ",
    ] {
        assert!(
            ExactRead::bind_verified(&root, &root_id, alias, &leaf_id, 1).is_err(),
            "{alias}"
        );
    }
    fs::hard_link(&file, Path::new(&root).join("b.txt")).unwrap();
    assert!(ExactRead::bind_verified(&root, &root_id, "a.txt", &leaf_id, 1).is_err());
}

#[test]
fn refuses_junctions_in_the_root_and_below_it() {
    let (_guard, root) = scratch("junction");
    let target = Path::new(&root).join("target");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("a.txt"), b"x").unwrap();
    let link = Path::new(&root).join("link");
    let status = Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&target)
        .status()
        .unwrap();
    assert!(status.success(), "mklink /J needs no privilege");
    let root_id = root_identity(&root);
    let leaf_id = identity(&target.join("a.txt"));
    assert!(ExactRead::bind_verified(&root, &root_id, "link/a.txt", &leaf_id, 1).is_err());
    assert!(Root::open(link.to_str().unwrap()).is_err());
}

#[test]
fn refuses_symlinks_when_the_runner_may_create_them() {
    let (_guard, root) = scratch("symlink");
    let file = Path::new(&root).join("a.txt");
    fs::write(&file, b"x").unwrap();
    let link = Path::new(&root).join("link.txt");
    if let Err(error) = std::os::windows::fs::symlink_file(&file, &link) {
        eprintln!("skipped: symlink creation needs developer mode or privilege ({error})");
        return;
    }
    let root_id = root_identity(&root);
    assert!(ExactRead::bind_verified(&root, &root_id, "link.txt", &identity(&file), 1).is_err());
}

#[test]
fn creates_exclusively_and_never_replaces() {
    let (_guard, root) = scratch("create");
    let root_id = root_identity(&root);
    StagedCreate::prepare(&root, &root_id, "new.txt", 1, b"one")
        .unwrap()
        .publish(1)
        .unwrap();
    assert_eq!(fs::read(Path::new(&root).join("new.txt")).unwrap(), b"one");
    assert!(matches!(
        StagedCreate::prepare(&root, &root_id, "new.txt", 1, b"two"),
        Err(WorkspaceError::AlreadyExists)
    ));
    let staged = StagedCreate::prepare(&root, &root_id, "race.txt", 1, b"mine").unwrap();
    fs::write(Path::new(&root).join("race.txt"), b"theirs").unwrap();
    assert!(matches!(
        staged.publish(1),
        Err(WorkspaceError::AlreadyExists)
    ));
    assert_eq!(
        fs::read(Path::new(&root).join("race.txt")).unwrap(),
        b"theirs"
    );
    let leftovers: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .filter(|name| name.to_string_lossy().starts_with(".bigbud-stage-"))
        .collect();
    assert!(leftovers.is_empty(), "stages must vanish: {leftovers:?}");
}

#[test]
fn a_moved_root_is_refused() {
    let (_guard, root) = scratch("moved");
    let root_id = root_identity(&root);
    let file = Path::new(&root).join("a.txt");
    fs::write(&file, b"x").unwrap();
    let lease = ExactRead::bind_verified(&root, &root_id, "a.txt", &identity(&file), 1).unwrap();
    let moved = format!("{root}-moved");
    fs::rename(&root, &moved).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(&file, b"x").unwrap();
    assert!(lease.read(1, 1024).is_err());
    let _ = fs::remove_dir_all(&moved);
}
