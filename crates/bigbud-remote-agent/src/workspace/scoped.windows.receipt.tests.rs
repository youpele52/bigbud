//! Native NTFS tests for the Windows publication receipt journal (phase W1). Built and run
//! only on Windows by the W4 job, single-threaded.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::super::super::scoped_receipt_proof::{V2_DIRECTORY, V2_GUARD, v2_slot_name};
use super::*;
use crate::workspace::content_sha256;

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// `(guard, journal folder, workspace root, workspace root identity)`, all long-form `C:\…`.
fn fixture(name: &str) -> (Scratch, String, String, String) {
    let base = std::env::temp_dir().join(format!("bigbud-receipt-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(base.join("state")).unwrap();
    fs::create_dir_all(base.join("work")).unwrap();
    let canonical = fs::canonicalize(&base).unwrap();
    let text = canonical.to_str().unwrap();
    let plain = text.strip_prefix(r"\\?\").unwrap_or(text).to_owned();
    let work = format!(r"{plain}\work");
    let id = identity_of(&Root::open(&work).unwrap().handle).unwrap();
    (Scratch(base), format!(r"{plain}\state"), work, id)
}

fn claim<'a>(id: &'a str, root: &'a str, root_id: &'a str, version: &'a str) -> Publication<'a> {
    Publication {
        id,
        host: "machine-v1:owner",
        account: "sid:S-1-5-21-1",
        root,
        root_id,
        leaf: "proposal",
        revision: 1,
        task_revision: 2,
        version,
        size: 4,
    }
}

const TICKET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

#[test]
fn receipt_publishes_once_and_remembers_the_outcome() {
    let (_guard, state, work, id) = fixture("v1");
    let version = content_sha256(b"data");
    let store = ReceiptStore::open(&state).unwrap();
    let first = claim(TICKET, &work, &id, &version);
    assert_eq!(
        store.transact(&first, None).unwrap(),
        PublicationStatus::Unknown
    );
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    assert_eq!(
        store.transact(&first, Some(stage)).unwrap(),
        PublicationStatus::Confirmed
    );
    assert_eq!(
        fs::read(Path::new(&work).join("proposal")).unwrap(),
        b"data"
    );
    drop(store);
    // A fresh process sees the committed outcome without touching the destination.
    let store = ReceiptStore::open(&state).unwrap();
    assert_eq!(
        store.transact(&first, None).unwrap(),
        PublicationStatus::Confirmed
    );
    // A leaf that appears after staging is never replaced: the outcome is a durable denial.
    fs::remove_file(Path::new(&work).join("proposal")).unwrap();
    let other = "b".repeat(64);
    let second = claim(&other, &work, &id, &version);
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    fs::write(Path::new(&work).join("proposal"), b"mine").unwrap();
    assert_eq!(
        store.transact(&second, Some(stage)).unwrap(),
        PublicationStatus::Denied
    );
    assert_eq!(
        fs::read(Path::new(&work).join("proposal")).unwrap(),
        b"mine"
    );
    assert_eq!(
        store.transact(&second, None).unwrap(),
        PublicationStatus::Denied
    );
}

#[test]
fn receipt_torn_intent_stays_unknown_and_never_republishes() {
    let (_guard, state, work, id) = fixture("torn");
    let version = content_sha256(b"data");
    let store = ReceiptStore::open(&state).unwrap();
    let pending = claim(TICKET, &work, &id, &version);
    let proof = Proof::new(&pending, &store.directory_id);
    write_at(&store.file, &proof.pending(), MAGIC.len() as u64).unwrap();
    store.sync().unwrap();
    drop(store);
    let store = ReceiptStore::open(&state).unwrap();
    assert_eq!(
        store.transact(&pending, None).unwrap(),
        PublicationStatus::Unknown
    );
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    assert_eq!(
        store.transact(&pending, Some(stage)).unwrap(),
        PublicationStatus::Unknown
    );
    assert!(!Path::new(&work).join("proposal").exists());
}

#[test]
fn receipt_entries_are_owner_only_and_a_shared_folder_is_refused() {
    let (_guard, state, _work, _id) = fixture("dacl");
    let store = ReceiptStore::open(&state).unwrap();
    let user = security::current_user_sid().unwrap();
    let journal = entry(
        &store.root.handle,
        name_of(V1_NAME).unwrap(),
        Use::File,
        &user,
        false,
    );
    drop(journal.unwrap());
    drop(store);
    // Everyone (S-1-1-0) gains modify rights on the folder: the journal must be refused.
    let status = Command::new("icacls")
        .args([state.as_str(), "/grant", "*S-1-1-0:(OI)(CI)M"])
        .status()
        .unwrap();
    assert!(status.success());
    assert!(matches!(
        ReceiptStore::open(&state),
        Err(WorkspaceError::OutsideRoot)
    ));
}

#[test]
fn receipt_v2_slot_confirms_then_retires() {
    let (_guard, state, work, id) = fixture("v2");
    let version = content_sha256(b"data");
    let handle = "c".repeat(64);
    let ticket = format!(
        "v2:{}:{}",
        "d".repeat(64),
        content_sha256(handle.as_bytes())
    );
    let store = ReceiptStore::open(&state).unwrap();
    assert!(store.recyclable());
    let publication = claim(&ticket, &work, &id, &version);
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    let wrong = "e".repeat(64);
    assert!(
        store
            .transact_v2(&publication, Some((stage, &wrong)), false)
            .is_err()
    );
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    let published = store.transact_v2(&publication, Some((stage, &handle)), false);
    assert_eq!(published.unwrap(), PublicationStatus::Confirmed);
    assert_eq!(
        store.transact_v2(&publication, None, false).unwrap(),
        PublicationStatus::Confirmed
    );
    assert_eq!(
        store.transact_v2(&publication, None, true).unwrap(),
        PublicationStatus::Retired
    );
    // An absent ticket is never proof of publication.
    assert_eq!(
        store.transact_v2(&publication, None, false).unwrap(),
        PublicationStatus::Unknown
    );
}

fn icacls(path: &str, args: &[&str]) {
    let status = Command::new("icacls")
        .arg(path)
        .args(args)
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn receipt_lock_excludes_a_second_handle_until_released() {
    let (_guard, state, _work, _id) = fixture("lock");
    let store = ReceiptStore::open(&state).unwrap();
    let held = store.lock().unwrap();
    let name = name_of(V1_NAME).unwrap();
    let other = entry(&store.root.handle, name, Use::File, &store.user, false).unwrap();
    let started = std::time::Instant::now();
    assert!(lock_within(&other).is_err());
    assert!(started.elapsed() >= LOCK_WAIT);
    drop(held);
    lock_within(&other).unwrap();
}

#[test]
fn receipt_journal_with_an_extra_grant_is_refused() {
    let (_guard, state, _work, _id) = fixture("grant");
    drop(ReceiptStore::open(&state).unwrap());
    let journal = format!(r"{state}\{}", name_of(V1_NAME).unwrap());
    icacls(&journal, &["/grant", "*S-1-1-0:R"]);
    assert!(matches!(
        ReceiptStore::open(&state),
        Err(WorkspaceError::OutsideRoot)
    ));
}

#[test]
fn receipt_torn_success_without_the_commit_marker_stays_unknown() {
    let (_guard, state, work, id) = fixture("commit");
    let version = content_sha256(b"data");
    let store = ReceiptStore::open(&state).unwrap();
    let torn = claim(TICKET, &work, &id, &version);
    let proof = Proof::new(&torn, &store.directory_id);
    let offset = MAGIC.len() as u64;
    write_at(&store.file, &proof.pending(), offset).unwrap();
    let sealed = proof.seal(PublicationStatus::Confirmed);
    write_at(&store.file, &sealed, offset + TERMINAL_OFFSET).unwrap();
    store.sync().unwrap();
    drop(store);
    let store = ReceiptStore::open(&state).unwrap();
    assert_eq!(
        store.transact(&torn, None).unwrap(),
        PublicationStatus::Unknown
    );
}

#[test]
fn receipt_v2_torn_slot_never_confirms_or_retires() {
    let (_guard, state, work, id) = fixture("v2torn");
    let version = content_sha256(b"data");
    let handle = "c".repeat(64);
    let ticket = format!(
        "v2:{}:{}",
        "d".repeat(64),
        content_sha256(handle.as_bytes())
    );
    let store = ReceiptStore::open(&state).unwrap();
    let publication = claim(&ticket, &work, &id, &version);
    let directory = store.recyclable.as_ref().unwrap();
    let dir = entry(
        &store.root.handle,
        name_of(V2_DIRECTORY).unwrap(),
        Use::Directory,
        &store.user,
        false,
    )
    .unwrap();
    // An intent-only slot, as left by a crash before publication.
    let proof = Proof::new(
        &publication,
        &format!("v2:{}:{}", store.directory_id, directory.identity()),
    );
    let name = v2_slot_name(&ticket);
    let slot = File::from(entry(&dir, &name, Use::Slot, &store.user, true).unwrap());
    write_at(&slot, &proof.pending(), 0).unwrap();
    drop(slot);
    let status = store.transact_v2(&publication, None, false).unwrap();
    assert_eq!(status, PublicationStatus::Unknown);
    let retired = store.transact_v2(&publication, None, true).unwrap();
    assert_eq!(retired, PublicationStatus::Unknown);
    let stage = StagedCreate::prepare(&work, &id, "proposal", 1, b"data").unwrap();
    let again = store.transact_v2(&publication, Some((stage, &handle)), false);
    assert_ne!(again.ok(), Some(PublicationStatus::Confirmed));
    assert!(!Path::new(&work).join("proposal").exists());
}

#[test]
fn receipt_corrupt_v2_guard_disables_recycling() {
    let (_guard, state, _work, _id) = fixture("guard");
    let store = ReceiptStore::open(&state).unwrap();
    assert!(store.recyclable());
    let dir_name = name_of(V2_DIRECTORY).unwrap();
    let dir = entry(
        &store.root.handle,
        dir_name,
        Use::Directory,
        &store.user,
        false,
    )
    .unwrap();
    let guard = entry(
        &dir,
        name_of(V2_GUARD).unwrap(),
        Use::File,
        &store.user,
        false,
    )
    .unwrap();
    write_at(&File::from(guard), b"x", 0).unwrap();
    drop((dir, store));
    assert!(!ReceiptStore::open(&state).unwrap().recyclable());
}
