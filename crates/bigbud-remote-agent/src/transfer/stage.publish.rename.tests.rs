#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::ffi::CString;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{fallback_publish_file, rename_with_fallback};

struct TestRoot(std::path::PathBuf);

impl TestRoot {
    fn new() -> Self {
        static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);
        loop {
            let id = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-rename-fallback-{}-{id}",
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
fn unsupported_renameat2_fallback_preserves_competing_destination() {
    let root = TestRoot::new();
    let source_path = root.0.join("source");
    let destination_path = root.0.join("destination");
    fs::create_dir(&source_path).unwrap();
    fs::create_dir(&destination_path).unwrap();
    fs::write(source_path.join("part"), b"source bytes").unwrap();
    fs::write(destination_path.join("result"), b"competing bytes").unwrap();
    let source = fs::File::open(&source_path).unwrap();
    let destination = fs::File::open(&destination_path).unwrap();
    let source_name = CString::new("part").unwrap();
    let destination_name = CString::new("result").unwrap();

    let error = rename_with_fallback(
        || Err(std::io::Error::from_raw_os_error(libc::EINVAL)),
        || fallback_publish_file(&source, &source_name, &destination, &destination_name),
    )
    .unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(source_path.join("part")).unwrap(), b"source bytes");
    assert_eq!(
        fs::read(destination_path.join("result")).unwrap(),
        b"competing bytes"
    );
}

#[test]
fn unsupported_renameat2_fallback_publishes_when_name_is_free() {
    let root = TestRoot::new();
    let source_path = root.0.join("source");
    let destination_path = root.0.join("destination");
    fs::create_dir(&source_path).unwrap();
    fs::create_dir(&destination_path).unwrap();
    fs::write(source_path.join("part"), b"source bytes").unwrap();
    let source = fs::File::open(&source_path).unwrap();
    let destination = fs::File::open(&destination_path).unwrap();
    let source_name = CString::new("part").unwrap();
    let destination_name = CString::new("result").unwrap();

    rename_with_fallback(
        || Err(std::io::Error::from_raw_os_error(libc::ENOSYS)),
        || fallback_publish_file(&source, &source_name, &destination, &destination_name),
    )
    .unwrap();

    assert!(!source_path.join("part").exists());
    assert_eq!(
        fs::read(destination_path.join("result")).unwrap(),
        b"source bytes"
    );
}
