#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_protocol::v1::frame::Payload;
use bigbud_transfer::{EntryKind, EntrySkip};

use super::scan_sources;
use crate::workspace::WorkspaceRoot;

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-sender-{}-{sequence}",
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
fn recursive_manifest_includes_hidden_files_and_empty_directories_but_skips_stages() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("src")).unwrap();
    fs::create_dir(root.0.join("src/empty")).unwrap();
    fs::create_dir(root.0.join("src/.bigbud-xfer-old")).unwrap();
    fs::write(root.0.join("src/.hidden"), b"hidden").unwrap();
    fs::write(root.0.join("src/data"), b"content").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let manifest = scan_sources(&workspace, &[b"src".to_vec()]).unwrap();
    let paths = manifest
        .entries
        .iter()
        .map(|entry| entry.relative_path.as_slice())
        .collect::<Vec<_>>();
    assert!(paths.contains(&b"src".as_slice()));
    assert!(paths.contains(&b"src/empty".as_slice()));
    assert!(paths.contains(&b"src/.hidden".as_slice()));
    assert!(paths.contains(&b"src/data".as_slice()));
    assert!(
        !paths
            .iter()
            .any(|path| path.starts_with(b"src/.bigbud-xfer-old"))
    );
    assert_eq!(manifest.total_bytes, 13);
}

#[test]
fn manifest_frames_batch_entries_and_put_the_digest_on_the_final_sequence() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("src")).unwrap();
    for index in 0..513u32 {
        fs::write(root.0.join("src").join(format!("file-{index:03}")), b"x").unwrap();
    }
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let manifest = scan_sources(&workspace, &[b"src".to_vec()]).unwrap();
    let digest = manifest.digest;
    let transfer_id = [0x77; 16];
    let frames = manifest.manifest_frames(&transfer_id).unwrap();
    assert_eq!(frames.len(), 2);
    let Some(Payload::TransferManifest(first)) =
        frames.first().and_then(|frame| frame.payload.as_ref())
    else {
        panic!("first manifest frame")
    };
    assert_eq!(first.seq, 0);
    assert_eq!(first.entries.len(), 512);
    assert!(!first.last);
    assert!(first.manifest_digest.is_empty());
    let Some(Payload::TransferManifest(last)) =
        frames.get(1).and_then(|frame| frame.payload.as_ref())
    else {
        panic!("last manifest frame")
    };
    assert_eq!(last.seq, 1);
    assert_eq!(last.entries.len(), 2);
    assert!(last.last);
    assert_eq!(last.manifest_digest.as_slice(), digest.as_slice());
    assert_eq!(last.transfer_id.as_slice(), transfer_id.as_slice());
}

#[cfg(unix)]
#[test]
fn scans_non_utf8_names_and_lists_special_files_as_skipped() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let root = TestRoot::new();
    fs::create_dir(root.0.join("src")).unwrap();
    let raw_name = [b'n', 0xff];
    let raw_path = root
        .0
        .join("src")
        .join(std::ffi::OsStr::from_bytes(&raw_name));
    match fs::write(&raw_path, b"raw") {
        Ok(()) => {}
        Err(error) if error.raw_os_error() == Some(libc::EILSEQ) => return,
        Err(error) => panic!("create non-UTF-8 test file: {error}"),
    }
    let fifo = root.0.join("src/pipe");
    let fifo_name = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    // SAFETY: fifo_name is a valid NUL-terminated pathname and mode is a permission mask.
    assert_eq!(unsafe { libc::mkfifo(fifo_name.as_ptr(), 0o600) }, 0);
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let manifest = scan_sources(&workspace, &[b"src".to_vec()]).unwrap();
    let raw_path = [b"src/".as_slice(), &raw_name].concat();
    let raw = manifest
        .entries
        .iter()
        .find(|entry| entry.relative_path == raw_path)
        .unwrap();
    assert_eq!(raw.skip, EntrySkip::None);
    let pipe = manifest
        .entries
        .iter()
        .find(|entry| entry.relative_path == b"src/pipe")
        .unwrap();
    assert_eq!(pipe.skip, EntrySkip::SpecialFile);
    assert_eq!(manifest.total_bytes, 3);
}

#[cfg(unix)]
#[test]
fn symlink_policy_keeps_only_existing_relative_targets_inside_the_source_tree() {
    use std::os::unix::fs::symlink;

    let root = TestRoot::new();
    fs::create_dir(root.0.join("src")).unwrap();
    fs::write(root.0.join("src/target"), b"data").unwrap();
    fs::write(root.0.join("outside"), b"outside").unwrap();
    symlink("target", root.0.join("src/good-link")).unwrap();
    symlink("../outside", root.0.join("src/escape-link")).unwrap();
    symlink("missing", root.0.join("src/dangling-link")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let manifest = scan_sources(&workspace, &[b"src".to_vec()]).unwrap();
    let good = manifest
        .entries
        .iter()
        .find(|entry| entry.relative_path == b"src/good-link")
        .unwrap();
    assert_eq!(good.kind, EntryKind::Symlink);
    assert_eq!(good.skip, EntrySkip::None);
    let escaped = manifest
        .entries
        .iter()
        .find(|entry| entry.relative_path == b"src/escape-link")
        .unwrap();
    assert_eq!(escaped.skip, EntrySkip::UnsafeSymlink);
    let dangling = manifest
        .entries
        .iter()
        .find(|entry| entry.relative_path == b"src/dangling-link")
        .unwrap();
    assert_eq!(dangling.skip, EntrySkip::UnsafeSymlink);
}

#[test]
fn assigns_u1_unique_manifest_roots_for_duplicate_source_basenames() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("left")).unwrap();
    fs::create_dir(root.0.join("right")).unwrap();
    fs::write(root.0.join("left/report.txt"), b"left").unwrap();
    fs::write(root.0.join("right/report.txt"), b"right").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let manifest = scan_sources(
        &workspace,
        &[b"left/report.txt".to_vec(), b"right/report.txt".to_vec()],
    )
    .unwrap();

    assert_eq!(manifest.entries.len(), 2);
    assert_eq!(manifest.entries[0].relative_path, b"report.txt");
    assert_eq!(manifest.entries[1].relative_path, b"report (2).txt");
    assert_eq!(
        manifest.source_paths,
        [b"left/report.txt".to_vec(), b"right/report.txt".to_vec()]
    );
}
