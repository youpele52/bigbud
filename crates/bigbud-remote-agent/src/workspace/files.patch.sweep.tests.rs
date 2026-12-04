//! E4c review finding 12: a session's start and end sweep the folders this agent recently
//! staged in, removing only residue idle past the upload timeout.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;
use std::time::{Duration, Instant, SystemTime};

use super::files_patch_disk::recent_folder_count;
use super::patch_tests::diff;
use super::write_test_support::TestRoot;
use super::*;

#[test]
fn a_new_session_sweeps_recent_folders_of_stale_residue_only() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("docs")).unwrap();
    fs::write(root.0.join("docs/f.txt"), b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, _) = diff("docs/f.txt", b"base", b"bases");
    let mut first = PatchUploads::default();
    first
        .begin(&workspace, binding, None, Instant::now())
        .unwrap();
    assert!(recent_folder_count() >= 1);
    drop(first);
    // Residue an ended save left an hour ago, and a fresh file of another live upload.
    let stale = root
        .0
        .join(format!("docs/.bigbud-upload-{}.stage", "2".repeat(32)));
    let fresh = root
        .0
        .join(format!("docs/.bigbud-upload-{}.payload", "3".repeat(32)));
    fs::write(&stale, b"old").unwrap();
    fs::write(&fresh, b"new").unwrap();
    fs::File::options()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(3600))
        .unwrap();
    let _second = PatchUploads::default();
    assert!(!stale.exists());
    assert!(fresh.exists());
}
