#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_transfer::{JournalEntry, JournalState, TransferJournal};

use super::{JournalStore, TransferStage};
use crate::workspace::{WorkspaceError, WorkspaceRoot};

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-stage-{}-{sequence}",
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

#[test]
fn stage_is_private_resumable_and_creates_files_exclusively() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let id = [0x12; 16];
    let stage = TransferStage::open_or_create(&workspace, b"dest", id).unwrap();
    let created = stage.created_at_unix_secs();
    let mut file = stage.create_file(b"folder/file").unwrap();
    file.write_all(b"payload").unwrap();
    file.sync_all().unwrap();
    assert!(stage.create_file(b"folder/file").is_err());
    let resumed = TransferStage::open_or_create(&workspace, b"dest", id).unwrap();
    assert_eq!(resumed.created_at_unix_secs(), created);
    let mut file = resumed.open_file(b"folder/file").unwrap();
    let mut contents = Vec::new();
    file.read_to_end(&mut contents).unwrap();
    assert_eq!(contents, b"payload");
}

#[test]
fn creates_only_relative_symlinks_that_stay_inside_the_stage_tree() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x17; 16]).unwrap();
    stage.create_directory(b"folder").unwrap();
    stage.create_symlink(b"folder/link", b"target").unwrap();
    assert!(
        fs::symlink_metadata(
            root.0
                .join("dest/.bigbud-xfer-17171717171717171717171717171717/tree/folder/link")
        )
        .unwrap()
        .file_type()
        .is_symlink()
    );
    assert!(
        stage
            .create_symlink(b"folder/escape", b"../../outside")
            .is_err()
    );
    assert!(
        stage
            .create_symlink(b"folder/absolute", b"/tmp/outside")
            .is_err()
    );
}

#[test]
fn terminal_stage_is_confined_and_rejects_a_symlinked_bigbud_directory() {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::symlink;

    let root = TestRoot::new();
    let stage = TransferStage::open_terminal_at(&root.0, b"chat-1", [0x14; 16]).unwrap();
    assert_eq!(
        stage.absolute_root_bytes(),
        fs::canonicalize(&root.0)
            .unwrap()
            .join(".bigbud/transfers/chat-1/14141414141414141414141414141414")
            .as_os_str()
            .as_bytes()
    );
    assert!(TransferStage::open_terminal_at(&root.0, b"../outside", [0x15; 16]).is_err());

    let second_root = TestRoot::new();
    let outside = TestRoot::new();
    symlink(&outside.0, second_root.0.join(".bigbud")).unwrap();
    assert!(TransferStage::open_terminal_at(&second_root.0, b"chat-2", [0x16; 16]).is_err());
}

#[test]
fn journal_store_atomically_replaces_and_reopens_a_transfer_journal() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x44; 16]).unwrap();
    let store = JournalStore::for_stage(&stage);
    assert!(store.read().unwrap().is_none());
    let journal = TransferJournal {
        transfer_id: [0x44; 16],
        manifest_digest: [0x55; 32],
        entries: vec![JournalEntry {
            index: 2,
            state: JournalState::Partial,
            verified_bytes: 8192,
        }],
        committed: false,
    };
    store.write(&journal).unwrap();
    assert_eq!(store.read().unwrap(), Some(journal.clone()));
    let committed = TransferJournal {
        committed: true,
        ..journal
    };
    store.write(&committed).unwrap();
    assert_eq!(store.read().unwrap(), Some(committed));
}

#[test]
fn refuses_symlinked_stage_and_file_entries() {
    use std::os::unix::fs::symlink;

    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    fs::create_dir(root.0.join("outside")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    symlink(
        root.0.join("outside"),
        root.0
            .join("dest/.bigbud-xfer-12121212121212121212121212121212"),
    )
    .unwrap();
    assert!(TransferStage::open_or_create(&workspace, b"dest", [0x12; 16]).is_err());

    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x13; 16]).unwrap();
    symlink(
        root.0.join("outside"),
        root.0
            .join("dest/.bigbud-xfer-13131313131313131313131313131313/tree/link"),
    )
    .unwrap();
    assert!(stage.open_file(b"link").is_err());
}

#[test]
fn refuses_removal_when_the_owner_marker_is_invalid() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x20; 16]).unwrap();
    let marker = root
        .0
        .join("dest/.bigbud-xfer-20202020202020202020202020202020/owner");
    fs::write(marker, b"not an owner marker").unwrap();

    assert!(stage.remove().is_err());
    assert!(
        root.0
            .join("dest/.bigbud-xfer-20202020202020202020202020202020")
            .exists()
    );
}

#[test]
fn removes_only_the_owned_stage_without_following_symlinks() {
    use std::os::unix::fs::symlink;

    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    fs::create_dir(root.0.join("outside")).unwrap();
    fs::write(root.0.join("outside/keep"), b"outside").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x21; 16]).unwrap();
    stage.create_directory(b"nested").unwrap();
    let mut nested_file = stage.create_file(b"nested/file").unwrap();
    nested_file.write_all(b"staged").unwrap();
    symlink(
        root.0.join("outside"),
        root.0
            .join("dest/.bigbud-xfer-21212121212121212121212121212121/tree/link"),
    )
    .unwrap();

    stage.remove().unwrap();

    assert!(
        !root
            .0
            .join("dest/.bigbud-xfer-21212121212121212121212121212121")
            .exists()
    );
    assert_eq!(fs::read(root.0.join("outside/keep")).unwrap(), b"outside");
}

#[test]
fn recovers_a_publish_interrupted_after_the_atomic_rename() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x23; 16]).unwrap();
    let mut staged = stage.create_file(b"payload.bin").unwrap();
    staged.write_all(b"durable bytes").unwrap();
    staged.sync_all().unwrap();
    stage.prepare_publish_intent(4, b"payload.bin").unwrap();
    fs::rename(
        root.0
            .join("dest/.bigbud-xfer-23232323232323232323232323232323/tree/payload.bin"),
        root.0.join("dest/payload.bin"),
    )
    .unwrap();

    let (published, renamed) = stage.publish_top_level(4, b"payload.bin").unwrap();

    assert_eq!(published, b"payload.bin");
    assert!(!renamed);
    assert_eq!(
        fs::read(root.0.join("dest/payload.bin")).unwrap(),
        b"durable bytes"
    );
}

#[test]
fn publishes_without_overwrite_and_uses_the_next_u1_suffix() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    fs::write(root.0.join("dest/report.tar.gz"), b"existing one").unwrap();
    fs::write(root.0.join("dest/report.tar (2).gz"), b"existing two").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x22; 16]).unwrap();
    let mut staged = stage.create_file(b"report.tar.gz").unwrap();
    staged.write_all(b"new payload").unwrap();
    staged.sync_all().unwrap();

    let (published, renamed) = stage.publish_top_level(0, b"report.tar.gz").unwrap();
    let (recovered, recovered_renamed) = stage.publish_top_level(0, b"report.tar.gz").unwrap();

    assert_eq!(published, b"report.tar (3).gz");
    assert_eq!(recovered, published);
    assert_eq!(recovered_renamed, renamed);
    assert!(renamed);
    assert_eq!(
        fs::read(root.0.join("dest/report.tar.gz")).unwrap(),
        b"existing one"
    );
    assert_eq!(
        fs::read(root.0.join("dest/report.tar (2).gz")).unwrap(),
        b"existing two"
    );
    assert_eq!(
        fs::read(root.0.join("dest/report.tar (3).gz")).unwrap(),
        b"new payload"
    );
}

#[test]
fn ensure_space_failure_precedes_any_stage_output_or_publish_record() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x24; 16]).unwrap();

    let error = stage
        .ensure_space_with(91, |_directory, needed| {
            Err(WorkspaceError::InsufficientSpace { needed })
        })
        .unwrap_err();

    assert!(matches!(
        error,
        WorkspaceError::InsufficientSpace { needed: 91 }
    ));
    assert!(
        fs::read_dir(
            root.0
                .join("dest/.bigbud-xfer-24242424242424242424242424242424/tree")
        )
        .unwrap()
        .next()
        .is_none()
    );
    assert!(stage.published_path(0, b"payload.bin").unwrap().is_none());
}

#[test]
fn concurrent_stages_publish_same_basename_without_replacing_either_payload() {
    use std::os::unix::ffi::OsStrExt;
    use std::sync::{Arc, Barrier};
    use std::thread;

    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let first = TransferStage::open_or_create(&workspace, b"dest", [0x25; 16]).unwrap();
    let second = TransferStage::open_or_create(&workspace, b"dest", [0x26; 16]).unwrap();
    for (stage, bytes) in [
        (&first, b"first".as_slice()),
        (&second, b"second".as_slice()),
    ] {
        let mut file = stage.create_file(b"same.bin").unwrap();
        file.write_all(bytes).unwrap();
        file.sync_all().unwrap();
    }

    let barrier = Arc::new(Barrier::new(2));
    let publish = |stage: TransferStage, barrier: Arc<Barrier>| {
        thread::spawn(move || {
            barrier.wait();
            stage.publish_top_level(0, b"same.bin").unwrap().0
        })
    };
    let first_join = publish(first, Arc::clone(&barrier));
    let second_join = publish(second, barrier);
    let first_name = first_join.join().unwrap();
    let second_name = second_join.join().unwrap();

    assert_ne!(first_name, second_name);
    let first_contents = fs::read(
        root.0
            .join("dest")
            .join(std::ffi::OsStr::from_bytes(&first_name)),
    )
    .unwrap();
    let second_contents = fs::read(
        root.0
            .join("dest")
            .join(std::ffi::OsStr::from_bytes(&second_name)),
    )
    .unwrap();
    assert!(
        (first_contents == b"first" && second_contents == b"second")
            || (first_contents == b"second" && second_contents == b"first")
    );
}
