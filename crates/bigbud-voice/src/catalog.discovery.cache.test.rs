use super::*;
use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

static NEXT_ROOT: AtomicUsize = AtomicUsize::new(0);

struct TestFile(PathBuf);

impl TestFile {
    fn new(contents: &[u8]) -> Self {
        let id = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bigbud-voice-cache-{}-{id}.bin",
            std::process::id()
        ));
        fs::write(&path, contents).expect("failed to write test file");
        Self(path)
    }

    fn touch(&self, offset: Duration) {
        let file = File::options().write(true).open(&self.0).unwrap();
        let modified = fs::metadata(&self.0).unwrap().modified().unwrap() + offset;
        file.set_modified(modified).unwrap();
    }
}

impl Drop for TestFile {
    fn drop(&mut self) {
        fs::remove_file(&self.0).expect("failed to remove owned test file");
    }
}

fn artifact() -> &'static Artifact {
    ARTIFACTS.first().expect("catalog is not empty")
}

fn counted(
    cache: &mut VerificationCache,
    path: &Path,
    calls: &Cell<usize>,
    result: fn() -> Result<&'static Artifact, VerificationError>,
) -> Result<&'static Artifact, VerificationError> {
    cache.verify_with(path, |_, _| {
        calls.set(calls.get() + 1);
        result()
    })
}

#[test]
fn reuses_a_verification_only_while_the_file_identity_is_unchanged() {
    let file = TestFile::new(b"model");
    let mut cache = VerificationCache::default();
    let calls = Cell::new(0);
    let ok = || Ok(artifact());
    assert!(counted(&mut cache, &file.0, &calls, ok).is_ok());
    assert!(counted(&mut cache, &file.0, &calls, ok).is_ok());
    assert_eq!(calls.get(), 1);

    file.touch(Duration::from_secs(5));
    assert!(counted(&mut cache, &file.0, &calls, ok).is_ok());
    assert_eq!(calls.get(), 2, "a new mtime must re-hash");

    fs::write(&file.0, b"model!").unwrap();
    assert!(counted(&mut cache, &file.0, &calls, ok).is_ok());
    assert_eq!(calls.get(), 3, "a new size must re-hash");
}

#[test]
fn a_cached_failure_never_becomes_a_success() {
    let file = TestFile::new(b"model");
    let mut cache = VerificationCache::default();
    let calls = Cell::new(0);
    let integrity = || Err(VerificationError::Integrity);
    assert!(counted(&mut cache, &file.0, &calls, integrity).is_err());
    assert!(matches!(
        counted(&mut cache, &file.0, &calls, || Ok(artifact())),
        Err(VerificationError::Integrity)
    ));
    assert_eq!(calls.get(), 1);
}

#[test]
fn read_errors_are_not_remembered() {
    let file = TestFile::new(b"model");
    let mut cache = VerificationCache::default();
    let calls = Cell::new(0);
    let read = || Err(VerificationError::Read(std::io::Error::other("busy")));
    assert!(counted(&mut cache, &file.0, &calls, read).is_err());
    assert!(counted(&mut cache, &file.0, &calls, || Ok(artifact())).is_ok());
    assert_eq!(calls.get(), 2);
}

#[cfg(unix)]
#[test]
fn a_replaced_file_with_the_same_size_and_mtime_re_hashes() {
    let file = TestFile::new(b"model");
    let mut cache = VerificationCache::default();
    let calls = Cell::new(0);
    assert!(counted(&mut cache, &file.0, &calls, || Ok(artifact())).is_ok());
    let modified = fs::metadata(&file.0).unwrap().modified().unwrap();
    let replacement = TestFile::new(b"other");
    File::options()
        .write(true)
        .open(&replacement.0)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    fs::rename(&replacement.0, &file.0).unwrap();
    fs::write(&replacement.0, b"").unwrap();
    assert!(counted(&mut cache, &file.0, &calls, || Ok(artifact())).is_ok());
    assert_eq!(calls.get(), 2, "a new inode must re-hash");
}
