use super::super::super::write_test_support::TestRoot;
use super::*;
use crate::workspace::content_sha256;
use std::fs;
use std::os::unix::fs::PermissionsExt;

pub(super) fn fixture() -> (TestRoot, String, String) {
    let tmp = TestRoot::new();
    let root = tmp.0.canonicalize().unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    let identity = identity::file_identity(&File::open(&root).unwrap()).unwrap();
    (tmp, root.to_str().unwrap().to_owned(), identity)
}

pub(super) fn claim<'a>(root: &'a str, root_id: &'a str, version: &'a str) -> Publication<'a> {
    Publication {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        host: "owner",
        account: "account",
        root,
        root_id,
        leaf: "proposal",
        revision: 1,
        task_revision: 2,
        version,
        size: 4,
    }
}

#[test]
fn interrupted_intents_and_torn_success_never_confirm_or_republish() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let claim = claim(&root, &identity, &version);
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(
        store.transact(&claim, None).unwrap(),
        PublicationStatus::Unknown
    );
    // Simulate process loss after journal admission, with an indistinguishable file on disk.
    let proof = Proof::new(&claim, &store.directory_id);
    store
        .file
        .write_all_at(&proof.pending(), MAGIC.len() as u64)
        .unwrap();
    store.sync().unwrap();
    fs::write(tmp.0.join("proposal"), b"data").unwrap();
    drop(store);
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(
        store.transact(&claim, None).unwrap(),
        PublicationStatus::Unknown
    );
    // The full terminal bytes alone are insufficient without the post-sync marker.
    store
        .file
        .write_all_at(
            &proof.seal(PublicationStatus::Confirmed),
            MAGIC.len() as u64 + 96,
        )
        .unwrap();
    store.sync().unwrap();
    drop(store);
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(
        store.transact(&claim, None).unwrap(),
        PublicationStatus::Unknown
    );
    fs::remove_file(tmp.0.join("proposal")).unwrap();
    let stage = StagedCreate::prepare(&root, &identity, "proposal", 1, b"data").unwrap();
    assert_eq!(
        store.transact(&claim, Some(stage)).unwrap(),
        PublicationStatus::Unknown
    );
    assert!(!tmp.0.join("proposal").exists());
}

#[test]
fn remembers_an_exclusive_conflict_and_rejects_mismatched_staging() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let claim = claim(&root, &identity, &version);
    let store = ReceiptStore::open(&root).unwrap();
    let wrong = StagedCreate::prepare(&root, &identity, "wrong", 1, b"data").unwrap();
    assert!(store.transact(&claim, Some(wrong)).is_err());
    assert!(!tmp.0.join("wrong").exists());
    let stage = StagedCreate::prepare(&root, &identity, "proposal", 1, b"data").unwrap();
    fs::write(tmp.0.join("proposal"), b"winner").unwrap();
    assert_eq!(
        store.transact(&claim, Some(stage)).unwrap(),
        PublicationStatus::Denied
    );
    assert_eq!(fs::read(tmp.0.join("proposal")).unwrap(), b"winner");
    drop(store);
    fs::remove_file(tmp.0.join("proposal")).unwrap();
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(
        store.transact(&claim, None).unwrap(),
        PublicationStatus::Denied
    );
    let other = Publication {
        task_revision: 3,
        ..claim
    };
    assert_eq!(
        store.transact(&other, None).unwrap(),
        PublicationStatus::Unknown
    );
}

#[test]
fn receipt_store_rejects_linked_or_replaced_journal_and_never_resets_it() {
    let (tmp, root, identity) = fixture();
    let store = ReceiptStore::open(&root).unwrap();
    let path = tmp.0.join(NAME.to_str().unwrap());
    let alias = tmp.0.join("alias");
    fs::hard_link(&path, &alias).unwrap();
    assert!(ReceiptStore::open(&root).is_err());
    fs::remove_file(&path).unwrap();
    fs::write(&path, b"not a journal").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    assert!(ReceiptStore::open(&root).is_err());
    let stage = StagedCreate::prepare(&root, &identity, "proposal", 1, b"data").unwrap();
    assert!(
        store
            .transact(
                &claim(&root, &identity, &content_sha256(b"data")),
                Some(stage)
            )
            .is_err()
    );
    assert!(!tmp.0.join("proposal").exists());
    assert_eq!(fs::read(path).unwrap(), b"not a journal");
}

#[test]
fn full_receipt_journal_is_never_evicted_to_admit_new_publication() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let store = ReceiptStore::open(&root).unwrap();
    let other = claim(&root, &identity, &version);
    let entry = Proof::new(&other, &store.directory_id).pending();
    store
        .file
        .write_all_at(&entry.repeat(CAPACITY), MAGIC.len() as u64)
        .unwrap();
    store.sync().unwrap();
    let claim = Publication {
        id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ..other
    };
    let stage = StagedCreate::prepare(&root, &identity, "proposal", 1, b"data").unwrap();
    assert!(matches!(
        store.transact(&claim, Some(stage)),
        Err(WorkspaceError::TransferLimitExceeded)
    ));
    assert!(!tmp.0.join("proposal").exists());
    assert_eq!(
        store.file.metadata().unwrap().len(),
        (MAGIC.len() + CAPACITY * SLOT) as u64
    );
}
