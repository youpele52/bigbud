use super::super::super::super::scoped_receipt_proof::checksum;
use super::super::tests::{claim, fixture};
use super::*;
use crate::workspace::content_sha256;
use PublicationStatus::{Capacity, Confirmed, Denied, Retired, Unknown};
use std::fs;
use std::os::unix::fs::symlink;

fn ticket(n: usize, handle: &str) -> String {
    format!("v2:{n:064x}:{}", content_sha256(handle.as_bytes()))
}
fn stage(c: &Publication<'_>) -> StagedCreate {
    StagedCreate::prepare(c.root, c.root_id, c.leaf, c.revision, b"data").unwrap()
}
fn record(proof: &Proof, status: PublicationStatus) -> [u8; SLOT] {
    let mut slot = proof.pending();
    if status != Unknown {
        let terminal = proof.seal(status);
        slot[96..128].copy_from_slice(&terminal);
        slot[128..].copy_from_slice(&checksum(&proof.key, &terminal, b"committed"));
    }
    slot
}

// Fill without doing 8,192 fsyncs or real user publications. The last vacancy is
// admitted and recycled through the real locked publication path.
#[test]
fn exact_saturation_retirement_and_reuse_preserve_unresolved_and_full_legacy() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let legacy = claim(&root, &identity, &version);
    let store = ReceiptStore::open(&root).unwrap();
    let mut prior = Vec::new();
    for i in 0..CAPACITY {
        let id = format!("{:064x}", i);
        let proof = Proof::new(&Publication { id: &id, ..legacy }, &store.directory_id);
        prior.extend_from_slice(&record(&proof, if i == 0 { Confirmed } else { Unknown }));
    }
    store.file.write_all_at(&prior, MAGIC.len() as u64).unwrap();
    store.sync().unwrap();
    let before = store.records().unwrap();
    let handle = "c".repeat(64);
    let key = |i| ticket(i, &handle);
    let directory = store.recyclable.as_ref().unwrap();
    for i in 0..CAPACITY - 1 {
        let id = key(i);
        let proof = directory.proof(&store, &Publication { id: &id, ..legacy });
        let slot = record(
            &proof,
            match i % 3 {
                0 => Confirmed,
                1 => Unknown,
                _ => Denied,
            },
        );
        let file = open_named(&directory.root, &Directory::name(&id).unwrap(), true).unwrap();
        file.write_all_at(&slot, 0).unwrap();
    }
    directory.root.sync_all().unwrap();
    let last = Publication {
        id: &key(CAPACITY - 1),
        ..legacy
    };
    assert_eq!(
        store
            .transact_v2(&last, Some((stage(&last), &handle)), false)
            .unwrap(),
        Confirmed
    );
    assert_eq!(Directory::count(&directory.root).unwrap(), 8192);
    drop(store);
    let store = ReceiptStore::open(&root).unwrap();
    let fresh = Publication {
        id: &key(CAPACITY),
        leaf: "next",
        ..legacy
    };
    let attempt = || {
        store
            .transact_v2(&fresh, Some((stage(&fresh), &handle)), false)
            .unwrap()
    };
    assert_eq!(attempt(), Capacity);
    assert!(!tmp.0.join("next").exists());
    for i in [1, 2] {
        let c = Publication {
            id: &key(i),
            ..legacy
        };
        assert_eq!(store.transact_v2(&c, None, true).unwrap(), Unknown);
        assert_eq!(
            store.transact_v2(&c, None, false).unwrap(),
            if i == 1 { Unknown } else { Denied }
        );
    }
    let confirmed = Publication {
        id: &key(0),
        ..legacy
    };
    for changed in [
        Publication {
            host: "other",
            ..confirmed
        },
        Publication {
            account: "other",
            ..confirmed
        },
        Publication {
            root: "/other",
            ..confirmed
        },
        Publication {
            root_id: "other",
            ..confirmed
        },
        Publication {
            leaf: "other",
            ..confirmed
        },
        Publication {
            revision: 5,
            ..confirmed
        },
        Publication {
            task_revision: 3,
            ..confirmed
        },
        Publication {
            size: 7,
            ..confirmed
        },
        Publication {
            version: "bad",
            ..confirmed
        },
    ] {
        assert_eq!(store.transact_v2(&changed, None, true).unwrap(), Unknown);
    }
    assert_eq!(attempt(), Capacity);
    assert_eq!(store.transact_v2(&confirmed, None, true).unwrap(), Retired);
    assert_eq!(attempt(), Confirmed);
    assert_eq!(store.transact_v2(&confirmed, None, true).unwrap(), Retired);
    assert_eq!(store.transact_v2(&confirmed, None, false).unwrap(), Unknown);
    assert_eq!(store.transact_v2(&fresh, None, false).unwrap(), Confirmed);
    assert_eq!(store.transact_v2(&last, None, false).unwrap(), Confirmed);
    assert_eq!(store.records().unwrap(), before);
    assert_eq!(
        store
            .transact(
                &Publication {
                    id: &"0".repeat(64),
                    ..legacy
                },
                None
            )
            .unwrap(),
        Confirmed
    );
    assert!(store.transact(&fresh, None).is_err());
    assert_eq!(fs::read(tmp.0.join("proposal")).unwrap(), b"data");
    assert_eq!(fs::read(tmp.0.join("next")).unwrap(), b"data");
}

#[test]
fn simultaneous_settlement_and_restart_do_not_republish_or_delete_replacements() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let handle = "d".repeat(64);
    let id = ticket(1, &handle);
    let receipt = Publication {
        id: &id,
        ..claim(&root, &identity, &version)
    };
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(
        store
            .transact_v2(&receipt, Some((stage(&receipt), &handle)), false)
            .unwrap(),
        Confirmed
    );
    let barrier = std::sync::Barrier::new(8);
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                let other = ReceiptStore::open(&root).unwrap();
                barrier.wait();
                assert_eq!(other.transact_v2(&receipt, None, true).unwrap(), Retired);
            });
        }
    });
    drop(store);
    let store = ReceiptStore::open(&root).unwrap();
    assert_eq!(store.transact_v2(&receipt, None, false).unwrap(), Unknown);
    fs::remove_file(tmp.0.join("proposal")).unwrap();
    let fresh = "e".repeat(64);
    assert!(
        store
            .transact_v2(&receipt, Some((stage(&receipt), &fresh)), false)
            .is_err()
    );
    assert!(!tmp.0.join("proposal").exists());
    let replacement = Publication {
        id: &ticket(2, &fresh),
        ..receipt
    };
    assert_eq!(
        store
            .transact_v2(&replacement, Some((stage(&replacement), &fresh)), false)
            .unwrap(),
        Confirmed
    );
    assert_eq!(store.transact_v2(&receipt, None, true).unwrap(), Retired);
    assert_eq!(
        store.transact_v2(&replacement, None, false).unwrap(),
        Confirmed
    );
}

#[test]
fn corrupt_or_torn_proofs_are_not_recyclable_and_invalid_guard_never_falls_back() {
    let (tmp, root, identity) = fixture();
    let version = content_sha256(b"data");
    let store = ReceiptStore::open(&root).unwrap();
    let dir = store.recyclable.as_ref().unwrap();
    let id = ticket(3, &"a".repeat(64));
    let c = Publication {
        id: &id,
        ..claim(&root, &identity, &version)
    };
    let file = open_named(&dir.root, &Directory::name(&id).unwrap(), true).unwrap();
    let mut slot = record(&dir.proof(&store, &c), Confirmed);
    for offset in [0, 32, 64, 96, 128] {
        slot[offset] ^= 1;
        file.write_all_at(&slot, 0).unwrap();
        assert_eq!(store.transact_v2(&c, None, true).unwrap(), Unknown);
        assert_eq!(Directory::count(&dir.root).unwrap(), 1);
        slot[offset] ^= 1;
    }
    file.set_len(7).unwrap();
    assert!(store.transact_v2(&c, None, true).is_err());
    let path = tmp
        .0
        .join(DIRECTORY.to_str().unwrap())
        .join(GUARD.to_str().unwrap());
    fs::remove_file(&path).unwrap();
    symlink("../.bigbud-scoped-publications-v1", path).unwrap();
    assert!(store.transact_v2(&c, None, true).is_err());
    let reopened = ReceiptStore::open(&root).unwrap();
    assert!(!reopened.recyclable());
    assert!(reopened.transact_v2(&c, None, false).is_err());
    assert_eq!(reopened.records().unwrap(), MAGIC);
}
