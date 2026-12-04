//! D10 names through the real workspace operations: tricky names round-trip byte for byte,
//! reserved and overlong names are refused before anything is touched, and an undecodable
//! name is listed read only instead of failing the listing.
#![cfg(unix)]

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::workspace::{WorkspaceError, WorkspaceRoot, content_sha256};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "bigbud-agent-names-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const TRICKY: &[&str] = &[
    "My Notes \u{fc} \u{2014} $(x).txt",
    "it's \"quoted\".md",
    "$HOME `id` ; rm -rf x &&.txt",
    "line\nbreak.txt",
    "-leading-dash",
    "\u{1f600} emoji.txt",
    "caf\u{e9}.txt",
    "cafe\u{301}.txt",
];

#[test]
fn tricky_names_are_created_saved_and_listed_byte_for_byte() {
    let root = Root::new();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    for (index, name) in TRICKY.iter().enumerate() {
        // One folder each: APFS treats NFC and NFD spellings as the same name.
        let folder = format!("case {index} \u{e9}");
        let path = format!("{folder}/{name}");
        workspace.create_file(&path, b"one").unwrap();
        workspace
            .write_file(&path, b"two", Some(&content_sha256(b"one")))
            .unwrap();
        assert_eq!(workspace.read_file(&path, 0, 16).unwrap().bytes, b"two");
        let listed = workspace.list_directory(&folder).unwrap();
        let entry = listed
            .iter()
            .find(|entry| !entry.path.contains("/.bigbud-lock-"))
            .unwrap();
        assert_eq!(entry.path.as_bytes(), path.as_bytes(), "{name:?}");
        assert!(!entry.name_not_utf8);
        assert!(workspace.write_access(&path).unwrap().file);
    }
}

#[test]
fn reserved_and_overlong_names_are_refused_before_any_change() {
    let root = Root::new();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let overlong = "a".repeat(256);
    for path in [
        ".bigbud-lock-0",
        "dir/.BIGBUD-edit-1",
        ".BigBud-x/inner.txt",
        overlong.as_str(),
    ] {
        assert!(matches!(
            workspace.write_file(path, b"x", None),
            Err(WorkspaceError::InvalidPath(_))
        ));
        assert!(matches!(
            workspace.create_file(path, b"x"),
            Err(WorkspaceError::InvalidPath(_))
        ));
        assert!(matches!(
            workspace.create_directory(path),
            Err(WorkspaceError::InvalidPath(_))
        ));
    }
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 0);
    let longest = "b".repeat(255);
    workspace.create_file(&longest, b"ok").unwrap();
}

/// Linux filesystems store arbitrary bytes; macOS APFS refuses non-UTF-8 names (EILSEQ).
#[cfg(target_os = "linux")]
#[test]
fn undecodable_names_are_listed_escaped_and_never_opened() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let root = Root::new();
    fs::create_dir(root.0.join("dir")).unwrap();
    fs::write(
        root.0.join("dir").join(OsStr::from_bytes(b"caf\xe9.txt")),
        b"x",
    )
    .unwrap();
    fs::write(root.0.join("dir/caf\\xE9.txt"), b"literal").unwrap();
    fs::write(root.0.join("dir/plain.txt"), b"y").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let listed = workspace.list_directory("dir").unwrap();
    let flagged = listed
        .iter()
        .filter(|e| e.name_not_utf8)
        .collect::<Vec<_>>();
    assert_eq!(flagged.len(), 1);
    assert_eq!(flagged[0].path, "dir/caf\\xE9.txt");
    assert!(
        listed
            .iter()
            .any(|e| e.path == "dir/plain.txt" && !e.name_not_utf8)
    );
    // The escape never maps to a file: every path with a backslash is refused.
    assert!(matches!(
        workspace.read_file(&flagged[0].path, 0, 16),
        Err(WorkspaceError::InvalidPath(_))
    ));
    assert!(matches!(
        workspace.write_file(&flagged[0].path, b"z", None),
        Err(WorkspaceError::InvalidPath(_))
    ));
}

#[test]
fn a_backslash_name_is_never_listed_as_a_nested_path() {
    let root = Root::new();
    fs::create_dir(root.0.join("a")).unwrap();
    fs::write(root.0.join("a/b"), b"nested").unwrap();
    fs::write(root.0.join("a\\b"), b"backslash").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let top = workspace.list_directory("").unwrap();
    let paths = top
        .iter()
        .map(|entry| entry.path.as_str())
        .collect::<Vec<_>>();
    // Before E4a the agent listed `a\b` as `a/b`, which opens the other file.
    assert_eq!(paths, ["a"]);
    let nested = workspace.list_directory("a").unwrap();
    assert_eq!(nested.len(), 1);
    assert_eq!(nested[0].path, "a/b");
    assert_eq!(workspace.read_file("a/b", 0, 16).unwrap().bytes, b"nested");
    assert!(matches!(
        workspace.read_file("a\\b", 0, 16),
        Err(WorkspaceError::InvalidPath(_))
    ));
    // Search lists the real nested file once and never the backslash name.
    let found = workspace.search_names("", "b", 10).unwrap();
    assert_eq!(found.iter().filter(|path| *path == "a/b").count(), 1);
    assert!(!found.iter().any(|path| path.contains('\\')));
}
