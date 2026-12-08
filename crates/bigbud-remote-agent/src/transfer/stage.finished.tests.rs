#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_transfer::TransferJournal;

use super::TransferStage;
use crate::transfer::JournalStore;
use crate::workspace::WorkspaceRoot;

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-finished-stage-{}-{sequence}",
                std::process::id()
            ));
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create test root: {error}"),
            }
        }
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn committed_journal(id: [u8; 16], committed: bool) -> TransferJournal {
    TransferJournal {
        transfer_id: id,
        manifest_digest: [0x55; 32],
        entries: Vec::new(),
        committed,
    }
}

fn create_locked_stage(root: &TestRoot, id: [u8; 16], committed: bool) -> TransferStage {
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_locked_tree(&workspace, b"dest", id).unwrap();
    JournalStore::for_stage(&stage)
        .write(&committed_journal(id, committed))
        .unwrap();
    stage
}

#[test]
fn removes_only_the_matching_committed_tree_stage_and_preserves_published_files() {
    let root = TestRoot::new();
    fs::DirBuilder::new()
        .mode(0o700)
        .create(root.0.join("dest"))
        .unwrap();
    let id = [0x41; 16];
    let stage = create_locked_stage(&root, id, true);
    let published = root.0.join("dest/payload.bin");
    fs::write(&published, b"published bytes").unwrap();
    let mut permissions = fs::metadata(&published).unwrap().permissions();
    permissions.set_mode(0o600);
    fs::set_permissions(&published, permissions).unwrap();
    drop(stage);

    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    TransferStage::remove_finished_tree(&workspace, b"dest", [0x42; 16]).unwrap();
    assert!(
        root.0
            .join(format!("dest/.bigbud-xfer-{}", "41".repeat(16)))
            .exists()
    );

    TransferStage::remove_finished_tree(&workspace, b"dest", id).unwrap();
    assert!(
        !root
            .0
            .join(format!("dest/.bigbud-xfer-{}", "41".repeat(16)))
            .exists()
    );
    assert_eq!(fs::read(published).unwrap(), b"published bytes");
}

#[test]
fn rejects_unfinished_unlocked_and_contended_stages_without_removing_them() {
    let root = TestRoot::new();
    fs::DirBuilder::new()
        .mode(0o700)
        .create(root.0.join("dest"))
        .unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let unfinished_id = [0x43; 16];
    let unfinished = create_locked_stage(&root, unfinished_id, false);
    drop(unfinished);
    assert!(TransferStage::remove_finished_tree(&workspace, b"dest", unfinished_id).is_err());
    assert!(
        root.0
            .join(format!("dest/.bigbud-xfer-{}", "43".repeat(16)))
            .exists()
    );

    let legacy_id = [0x44; 16];
    let legacy = TransferStage::open_or_create(&workspace, b"dest", legacy_id).unwrap();
    JournalStore::for_stage(&legacy)
        .write(&committed_journal(legacy_id, true))
        .unwrap();
    drop(legacy);
    assert!(TransferStage::remove_finished_tree(&workspace, b"dest", legacy_id).is_err());
    assert!(
        root.0
            .join(format!("dest/.bigbud-xfer-{}", "44".repeat(16)))
            .exists()
    );

    let contended_id = [0x45; 16];
    let contended = create_locked_stage(&root, contended_id, true);
    assert!(TransferStage::remove_finished_tree(&workspace, b"dest", contended_id).is_err());
    assert!(
        root.0
            .join(format!("dest/.bigbud-xfer-{}", "45".repeat(16)))
            .exists()
    );
    drop(contended);
}

/// A child forked by another thread (PTY, backend or helper spawns) shares the stage's open file
/// description, and so its `flock`, until its `exec` closes the CLOEXEC copy. Cleanup right after
/// the stage is dropped must wait out that window rather than fail with `WriteLockTimeout`.
#[test]
fn removal_waits_out_a_lock_copy_held_by_a_child_forked_before_exec() {
    let root = TestRoot::new();
    fs::DirBuilder::new()
        .mode(0o700)
        .create(root.0.join("dest"))
        .unwrap();
    let id = [0x46; 16];
    let stage = create_locked_stage(&root, id, true);
    let gate = crate::spawn_gate::lock().unwrap();
    // SAFETY: the child only sleeps and calls _exit; no Rust allocation, lock or destructor runs.
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0);
    if pid == 0 {
        // About 15 ms, well inside the 250 ms stage lock wait, standing in for the pre-exec window.
        let pause = libc::timespec {
            tv_sec: 0,
            tv_nsec: 15_000_000,
        };
        // SAFETY: nanosleep and _exit are async-signal-safe, and `pause` outlives the call.
        unsafe {
            libc::nanosleep(&pause, std::ptr::null_mut());
            libc::_exit(0);
        }
    }
    drop(gate);
    drop(stage);

    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let result = TransferStage::remove_finished_tree(&workspace, b"dest", id);
    let mut status = 0;
    // SAFETY: this test exclusively owns the direct child and its wait status.
    assert_eq!(unsafe { libc::waitpid(pid, &mut status, 0) }, pid);
    result.unwrap();
    assert!(
        !root
            .0
            .join(format!("dest/.bigbud-xfer-{}", "46".repeat(16)))
            .exists()
    );
}
