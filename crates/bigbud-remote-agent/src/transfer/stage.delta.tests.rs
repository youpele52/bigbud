#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{TransferStage, WorkspaceRoot};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("bigbud-stage-delta-{}-{id}", std::process::id()));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("dest")).unwrap();
        Self(path)
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn stage(root: &Root) -> (WorkspaceRoot, TransferStage) {
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let stage = TransferStage::open_or_create(&workspace, b"dest", [0x61; 16]).unwrap();
    (workspace, stage)
}

#[test]
fn existing_basis_is_read_only_and_rejects_symlinks_and_non_regular_files() {
    let root = Root::new();
    fs::write(root.0.join("dest/basis"), b"unchanged").unwrap();
    fs::create_dir(root.0.join("dest/directory")).unwrap();
    fs::write(root.0.join("outside"), b"outside").unwrap();
    symlink(root.0.join("outside"), root.0.join("dest/link")).unwrap();
    let (_, transfer_stage) = stage(&root);

    let mut basis = transfer_stage
        .open_existing_basis(b"basis", 9)
        .unwrap()
        .unwrap();
    let mut bytes = Vec::new();
    basis.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, b"unchanged");
    assert!(
        transfer_stage
            .open_existing_basis(b"basis", 2)
            .unwrap()
            .is_none()
    );
    assert!(
        transfer_stage
            .open_existing_basis(b"directory", 0)
            .unwrap()
            .is_none()
    );
    assert!(
        transfer_stage
            .open_existing_basis(b"link", 7)
            .unwrap()
            .is_none()
    );
    drop(basis);
    assert_eq!(fs::read(root.0.join("dest/basis")).unwrap(), b"unchanged");
    assert_eq!(fs::read(root.0.join("outside")).unwrap(), b"outside");
}

#[test]
fn part_reopens_after_interruption_and_promotes_atomically_into_tree() {
    let root = Root::new();
    let (_, stage) = stage(&root);
    {
        let mut part = stage.create_part(7).unwrap();
        part.write_all(b"verified output").unwrap();
        part.sync_all().unwrap();
    }
    let mut reopened = stage.open_part(7).unwrap();
    let mut contents = Vec::new();
    reopened.read_to_end(&mut contents).unwrap();
    assert_eq!(contents, b"verified output");
    drop(reopened);

    stage.create_directory(b"nested").unwrap();
    let target = root
        .0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161/tree/nested/result");
    stage.publish_part(7, b"nested/result").unwrap();
    assert_eq!(fs::read(target).unwrap(), b"verified output");
    assert!(
        !root
            .0
            .join("dest/.bigbud-xfer-61616161616161616161616161616161/7.part")
            .exists()
    );
}

#[test]
fn checkpoint_rotation_keeps_a_read_only_basis_separate_from_new_output() {
    let root = Root::new();
    let (_, stage) = stage(&root);
    let mut part = stage.create_part(5).unwrap();
    part.write_all(b"checkpoint plus unverified tail").unwrap();
    part.sync_all().unwrap();
    drop(part);

    stage.rotate_part_to_basis(5, 10).unwrap();
    let mut basis = stage.open_basis(5).unwrap().unwrap();
    let mut bytes = Vec::new();
    basis.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, b"checkpoint");
    assert!(basis.write_all(b"mutate").is_err());
    drop(basis);

    let mut fresh = stage.create_part(5).unwrap();
    fresh.write_all(b"new attempt").unwrap();
    fresh.sync_all().unwrap();
    drop(fresh);
    let mut basis = stage.open_basis(5).unwrap().unwrap();
    let mut bytes = Vec::new();
    basis.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, b"checkpoint");
    stage.remove_part(5).unwrap();
    assert!(stage.open_part(5).is_err());
}

#[test]
fn remove_basis_is_idempotent_and_rejects_unowned_symlink_or_bad_marker() {
    let root = Root::new();
    let (_, stage) = stage(&root);
    stage.remove_basis(8).unwrap();

    let mut part = stage.create_part(8).unwrap();
    part.write_all(b"basis bytes").unwrap();
    part.sync_all().unwrap();
    drop(part);
    stage.rotate_part_to_basis(8, 11).unwrap();
    let basis_path = root
        .0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161/8.basis");
    let linked_copy = root.0.join("basis-hardlink");
    fs::hard_link(&basis_path, &linked_copy).unwrap();
    assert!(stage.remove_basis(8).is_err());
    fs::remove_file(linked_copy).unwrap();
    stage.remove_basis(8).unwrap();
    stage.remove_basis(8).unwrap();

    let outside = root.0.join("outside-basis");
    fs::write(&outside, b"keep").unwrap();
    symlink(
        &outside,
        root.0
            .join("dest/.bigbud-xfer-61616161616161616161616161616161/9.basis"),
    )
    .unwrap();
    assert!(stage.remove_basis(9).is_err());
    assert_eq!(fs::read(outside).unwrap(), b"keep");

    let marker = root
        .0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161/owner");
    fs::write(marker, b"invalid marker").unwrap();
    assert!(stage.remove_basis(8).is_err());
}

#[test]
fn path_resolution_probes_case_and_nfc_aliases_and_replays_nested_mapping() {
    use bigbud_transfer::{Entry, EntryKind, EntrySkip, manifest_digest};

    fn entry(path: &[u8], kind: EntryKind) -> Entry {
        Entry {
            relative_path: path.to_vec(),
            kind,
            skip: EntrySkip::None,
            size: 0,
            mode: 0o644,
            mtime_ns: 0,
            link_target: None,
        }
    }

    fn aliases_collide(root: &std::path::Path, first: &[u8], second: &[u8]) -> bool {
        use std::os::unix::ffi::OsStrExt;
        let directory = root.join("alias-probe");
        fs::create_dir(&directory).unwrap();
        let first_path = directory.join(std::ffi::OsStr::from_bytes(first));
        let second_path = directory.join(std::ffi::OsStr::from_bytes(second));
        fs::create_dir(first_path).unwrap();
        let collided = fs::create_dir(second_path).is_err();
        fs::remove_dir_all(directory).unwrap();
        collided
    }

    let root = Root::new();
    let (_, transfer_stage) = stage(&root);
    let entries = vec![
        entry(b"folder", EntryKind::Directory),
        entry(b"Folder", EntryKind::Directory),
        entry(b"folder/child.txt", EntryKind::File),
        entry(b"Folder/child.txt", EntryKind::File),
    ];
    let digest = manifest_digest(&entries).unwrap();
    let first = transfer_stage
        .resolve_manifest_paths(&entries, &digest)
        .unwrap();
    let replay = transfer_stage
        .resolve_manifest_paths(&entries, &digest)
        .unwrap();
    assert_eq!(first, replay);
    let folds_case = aliases_collide(&root.0, b"alias", b"ALIAS");
    if folds_case {
        assert_eq!(first[0].relative_path, b"folder (2)");
        assert_eq!(first[2].relative_path, b"folder (2)/child.txt");
        assert_eq!(first[0].rename_attempt, 1);
        assert_eq!(first[1].relative_path, b"Folder");
        assert_eq!(first[3].relative_path, b"Folder/child.txt");
    } else {
        assert_eq!(first[0].relative_path, b"folder");
        assert_eq!(first[2].relative_path, b"folder/child.txt");
        assert_eq!(first[1].relative_path, b"Folder");
        assert_eq!(first[3].relative_path, b"Folder/child.txt");
        assert!(first.iter().all(|path| path.rename_attempt == 0));
    }
    assert!(fs::read_dir(stage_path(&root)).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("path-probe-")
    }));

    let unicode_root = Root::new();
    let (_, unicode_stage) = stage(&unicode_root);
    let composed = "é".as_bytes();
    let decomposed = "e\u{301}".as_bytes();
    let unicode_entries = vec![
        entry(composed, EntryKind::Directory),
        entry(decomposed, EntryKind::Directory),
    ];
    let unicode_digest = manifest_digest(&unicode_entries).unwrap();
    let resolved = unicode_stage
        .resolve_manifest_paths(&unicode_entries, &unicode_digest)
        .unwrap();
    let normalizes = aliases_collide(&unicode_root.0, composed, decomposed);
    if normalizes {
        assert!(resolved.iter().any(|path| path.rename_attempt != 0));
    } else {
        assert!(resolved.iter().all(|path| path.rename_attempt == 0));
    }
}

fn stage_path(root: &Root) -> PathBuf {
    root.0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161")
}

#[test]
fn promotion_refuses_to_replace_symlink_or_non_regular_entry() {
    let root = Root::new();
    fs::write(root.0.join("outside"), b"preserve").unwrap();
    let (_, stage) = stage(&root);
    stage.create_part(2).unwrap().write_all(b"payload").unwrap();
    symlink(
        root.0.join("outside"),
        root.0
            .join("dest/.bigbud-xfer-61616161616161616161616161616161/tree/target"),
    )
    .unwrap();
    assert!(stage.publish_part(2, b"target").is_err());
    assert_eq!(fs::read(root.0.join("outside")).unwrap(), b"preserve");

    stage
        .create_part(4)
        .unwrap()
        .write_all(b"transfer payload")
        .unwrap();
    let competing = root
        .0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161/tree/competing");
    fs::write(&competing, b"concurrent winner").unwrap();
    assert!(stage.publish_part(4, b"competing").is_err());
    assert_eq!(fs::read(&competing).unwrap(), b"concurrent winner");
    assert!(
        root.0
            .join("dest/.bigbud-xfer-61616161616161616161616161616161/4.part")
            .exists()
    );

    stage.create_part(3).unwrap().write_all(b"payload").unwrap();
    fs::create_dir(
        root.0
            .join("dest/.bigbud-xfer-61616161616161616161616161616161/tree/directory"),
    )
    .unwrap();
    assert!(stage.publish_part(3, b"directory").is_err());
}
