#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::{Entry, EntryKind, EntrySkip, manifest_digest, validate_relative};

#[test]
fn validates_safe_relative_byte_paths_and_accepts_non_utf8_names() {
    for invalid in [
        b"".as_slice(),
        b"/absolute",
        b"a/../b",
        b"a//b",
        b"a/./b",
        b"a\0b",
    ] {
        assert!(validate_relative(invalid).is_err(), "{invalid:?}");
    }
    assert!(validate_relative(b"dir/file").is_ok());
    assert!(validate_relative(&[b'f', b'/', 0xff]).is_ok());
}

#[test]
fn manifest_digest_covers_all_metadata_and_raw_names() {
    let entry = Entry {
        relative_path: vec![b'f', 0xff],
        kind: EntryKind::File,
        skip: EntrySkip::None,
        size: 12,
        mode: 0o640,
        mtime_ns: -10,
        link_target: None,
    };
    let first = manifest_digest(std::slice::from_ref(&entry)).unwrap();
    let mut changed = entry.clone();
    changed.mode = 0o600;
    assert_ne!(first, manifest_digest(&[changed]).unwrap());
    let mut skipped = entry.clone();
    skipped.skip = EntrySkip::SpecialFile;
    assert_ne!(first, manifest_digest(&[skipped]).unwrap());
    assert!(
        manifest_digest(&[Entry {
            relative_path: b"../escape".to_vec(),
            ..entry
        }])
        .is_err()
    );
}
