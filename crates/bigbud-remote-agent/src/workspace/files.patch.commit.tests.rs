//! E4c patch saves: the D13 commit (mode, races, in-place files, permissions, unknown outcomes).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::time::Instant;

use super::files_seams::Fault;
use super::patch_tests::{diff, save, staged};
use super::write_test_support::{Seams, TestRoot};
use super::*;

fn composed(
    uploads: &mut PatchUploads,
    workspace: &WorkspaceRoot,
    path: &str,
    base: &[u8],
    result: &[u8],
) -> String {
    let (binding, inserted) = diff(path, base, result);
    let now = Instant::now();
    let id = uploads
        .begin(workspace, binding, None, now)
        .unwrap()
        .upload_id;
    uploads.part(workspace, &id, 0, &inserted, now).unwrap();
    while uploads.compose(workspace, &id, now).unwrap().state != PatchState::Composed {}
    id
}

#[test]
fn a_commit_keeps_the_mode_replaces_atomically_and_answers_again_once_committed() {
    let root = TestRoot::new();
    let path = root.0.join("run.sh");
    fs::write(&path, b"echo one\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o751)).unwrap();
    let inode = fs::metadata(&path).unwrap().ino();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(
        &mut uploads,
        &workspace,
        "run.sh",
        b"echo one\n",
        b"echo two\n",
    );
    let first = uploads.commit(&workspace, &id, Instant::now()).unwrap();
    let again = uploads.commit(&workspace, &id, Instant::now()).unwrap();
    assert_eq!(first, again);
    let metadata = fs::metadata(&path).unwrap();
    assert_eq!(metadata.permissions().mode() & 0o7777, 0o751);
    assert_ne!(metadata.ino(), inode, "replaced by a rename");
    assert_eq!(fs::read(&path).unwrap(), b"echo two\n");
    assert!(staged(&root).is_empty());
}

#[test]
fn a_change_after_composing_conflicts_with_the_current_hash() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"base", b"mine");
    fs::write(root.0.join("f.txt"), b"theirs").unwrap();
    match uploads.commit(&workspace, &id, Instant::now()) {
        Err(WorkspaceError::WriteConflict { actual, .. }) => {
            assert_eq!(actual, Some(content_sha256(b"theirs")));
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(fs::read(root.0.join("f.txt")).unwrap(), b"theirs");
    assert!(staged(&root).is_empty());
}

#[test]
fn a_racing_writer_just_before_the_rename_is_caught() {
    let root = TestRoot::new();
    let path = root.0.join("f.txt");
    fs::write(&path, b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"base", b"mine");
    let seams = Seams::new();
    let racing = path.clone();
    seams.before_commit(move || fs::write(racing, b"racer!").unwrap());
    assert!(matches!(
        uploads.commit(&workspace, &id, Instant::now()),
        Err(WorkspaceError::WriteConflict { .. })
    ));
    assert_eq!(fs::read(&path).unwrap(), b"racer!");
}

#[test]
fn a_missing_target_is_a_conflict_without_a_hash() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"base", b"mine");
    fs::remove_file(root.0.join("f.txt")).unwrap();
    assert!(matches!(
        uploads.commit(&workspace, &id, Instant::now()),
        Err(WorkspaceError::WriteConflict { actual: None, .. })
    ));
    assert!(!root.0.join("f.txt").exists());
}

#[test]
fn a_hard_linked_file_is_rewritten_in_place_keeping_the_link() {
    let root = TestRoot::new();
    let path = root.0.join("f.txt");
    fs::write(&path, b"shared text").unwrap();
    fs::hard_link(&path, root.0.join("alias.txt")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let (binding, inserted) = diff("f.txt", b"shared text", b"shared new text");
    let done = save(&mut uploads, &workspace, &binding, &inserted, 4).unwrap();
    assert!(done.in_place);
    assert_eq!(
        fs::read(root.0.join("alias.txt")).unwrap(),
        b"shared new text"
    );
    assert_eq!(fs::metadata(&path).unwrap().nlink(), 2);
    assert!(staged(&root).is_empty());
}

#[test]
fn an_unwritable_file_is_refused_and_left_alone() {
    // SAFETY: geteuid takes no arguments and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        return; // root may write anything
    }
    let root = TestRoot::new();
    let path = root.0.join("f.txt");
    fs::write(&path, b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"base", b"mine");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
    assert!(matches!(
        uploads.commit(&workspace, &id, Instant::now()),
        Err(WorkspaceError::FileNotWritable)
    ));
    assert_eq!(fs::read(&path).unwrap(), b"base");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    // Still composed: once writable again, the same commit lands.
    uploads.commit(&workspace, &id, Instant::now()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"mine");
}

#[test]
fn a_failure_after_an_in_place_truncation_is_an_unknown_outcome() {
    let root = TestRoot::new();
    let path = root.0.join("f.txt");
    fs::write(&path, b"shared").unwrap();
    fs::hard_link(&path, root.0.join("alias.txt")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"shared", b"shared!");
    let seams = Seams::new();
    seams.fault(Fault::AfterTruncate, libc::EIO);
    assert!(matches!(
        uploads.commit(&workspace, &id, Instant::now()),
        Err(WorkspaceError::UnknownOutcome(_))
    ));
    assert!(matches!(
        uploads.status(&workspace, &id, Instant::now()),
        Err(WorkspaceError::UploadUnknown)
    ));
    assert!(staged(&root).is_empty());
}

#[test]
fn a_group_the_stage_cannot_take_falls_back_to_in_place() {
    let root = TestRoot::new();
    let path = root.0.join("f.txt");
    fs::write(&path, b"group").unwrap();
    let Some(group) = super::write_test_support::supplementary_group_other_than(
        fs::metadata(&path).unwrap().gid(),
    ) else {
        return; // the test user has a single group
    };
    std::os::unix::fs::chown(&path, None, Some(group)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut uploads = PatchUploads::default();
    let id = composed(&mut uploads, &workspace, "f.txt", b"group", b"group!");
    let seams = Seams::new();
    seams.fault(Fault::TemporaryChown, libc::EPERM);
    assert!(
        uploads
            .commit(&workspace, &id, Instant::now())
            .unwrap()
            .in_place
    );
    assert_eq!(fs::metadata(&path).unwrap().gid(), group);
    assert_eq!(fs::read(&path).unwrap(), b"group!");
}
