#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::transfer::TRANSFER_STAGE_RETENTION_SECS;
use crate::workspace::WorkspaceRoot;

use super::TransferStage;

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-sweep-{}-{sequence}",
                std::process::id()
            ));
            match fs::create_dir(&path) {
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

fn age_marker(path: &std::path::Path) {
    let mut marker = OpenOptions::new().write(true).open(path).unwrap();
    marker.seek(SeekFrom::Start(5)).unwrap();
    marker.write_all(&[0; 8]).unwrap();
}

#[test]
fn sweeps_only_old_owned_stages_and_keeps_open_ids_and_symlinks() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    fs::create_dir(root.0.join("outside")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let active_id = [0x11; 16];
    let stale_id = [0x22; 16];
    let active = TransferStage::open_or_create(&workspace, b"dest", active_id).unwrap();
    let _stale = TransferStage::open_or_create(&workspace, b"dest", stale_id).unwrap();
    age_marker(
        &root
            .0
            .join("dest/.bigbud-xfer-22222222222222222222222222222222/owner"),
    );
    symlink(
        root.0.join("outside"),
        root.0
            .join("dest/.bigbud-xfer-33333333333333333333333333333333"),
    )
    .unwrap();

    let removed = TransferStage::sweep_destination(
        &workspace,
        b"dest",
        TRANSFER_STAGE_RETENTION_SECS,
        &[active_id],
    )
    .unwrap();

    assert_eq!(removed.removed_stages, 1);
    assert!(removed.removed_bytes >= 29);
    assert!(
        root.0
            .join("dest/.bigbud-xfer-11111111111111111111111111111111")
            .exists()
    );
    assert!(
        !root
            .0
            .join("dest/.bigbud-xfer-22222222222222222222222222222222")
            .exists()
    );
    assert!(
        root.0
            .join("dest/.bigbud-xfer-33333333333333333333333333333333")
            .exists()
    );
    assert!(active.created_at_unix_secs() > 0);
}

#[test]
fn sweep_retains_stage_with_owner_marker_for_a_different_uid() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let id = [0x27; 16];
    let _stage = TransferStage::open_or_create(&workspace, b"dest", id).unwrap();
    let stage_path = root
        .0
        .join("dest/.bigbud-xfer-27272727272727272727272727272727");
    let marker_path = stage_path.join("owner");
    let mut marker = fs::read(&marker_path).unwrap();
    marker[1] ^= 0xff;
    fs::write(&marker_path, marker).unwrap();
    age_marker(&marker_path);

    let removed = TransferStage::sweep_destination(&workspace, b"dest", 0, &[]).unwrap();

    assert_eq!(removed.removed_stages, 0);
    assert!(stage_path.exists());
    assert!(marker_path.is_file());
}

#[test]
fn recursively_sweeps_workspace_stages_without_following_symlinks() {
    let root = TestRoot::new();
    fs::create_dir_all(root.0.join("project/nested/dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stale_id = [0x44; 16];
    let kept_id = [0x55; 16];
    let _stale =
        TransferStage::open_or_create(&workspace, b"project/nested/dest", stale_id).unwrap();
    let _kept = TransferStage::open_or_create(&workspace, b"project/nested/dest", kept_id).unwrap();
    age_marker(
        &root
            .0
            .join("project/nested/dest/.bigbud-xfer-44444444444444444444444444444444/owner"),
    );

    let summary = TransferStage::sweep_workspace(&workspace, 0, &[kept_id]).unwrap();

    assert_eq!(summary.removed_stages, 1);
    assert!(
        !root
            .0
            .join("project/nested/dest/.bigbud-xfer-44444444444444444444444444444444")
            .exists()
    );
    assert!(
        root.0
            .join("project/nested/dest/.bigbud-xfer-55555555555555555555555555555555")
            .exists()
    );
}

#[test]
fn sweeps_skip_a_stage_locked_by_another_agent_without_waiting() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let id = [0x66; 16];
    let held = TransferStage::open_locked_tree(&workspace, b"dest", id).unwrap();
    let stage_path = root
        .0
        .join("dest/.bigbud-xfer-66666666666666666666666666666666");
    age_marker(&stage_path.join("owner"));

    let started = std::time::Instant::now();
    let destination = TransferStage::sweep_destination(&workspace, b"dest", 0, &[]).unwrap();
    let workspace_wide = TransferStage::sweep_workspace(&workspace, 0, &[]).unwrap();

    // Removal and resume wait up to 250 ms for a contended stage lock; sweeps must not.
    assert!(started.elapsed() < std::time::Duration::from_millis(200));
    assert_eq!(destination.removed_stages, 0);
    assert_eq!(workspace_wide.removed_stages, 0);
    assert!(stage_path.exists());
    drop(held);
}
