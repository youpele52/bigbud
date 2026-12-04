//! E4c patch saves: binding validation, resumable uploads, re-attach, space checks, stale
//! cleanup and composing.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use std::fs;
use std::time::{Duration, Instant, SystemTime};

use super::files_patch_plan::{PatchBinding, PatchEdit};
use super::files_seams::Fault;
use super::write_test_support::{Seams, TestRoot};
use super::*;

/// A one-edit patch from the common prefix and suffix, and its inserted bytes.
pub(super) fn diff(path: &str, base: &[u8], result: &[u8]) -> (PatchBinding, Vec<u8>) {
    let prefix = base
        .iter()
        .zip(result)
        .take_while(|(left, right)| left == right)
        .count();
    let limit = base.len().min(result.len()) - prefix;
    let suffix = base
        .iter()
        .rev()
        .zip(result.iter().rev())
        .take(limit)
        .take_while(|(left, right)| left == right)
        .count();
    let inserted = result[prefix..result.len() - suffix].to_vec();
    let delete = (base.len() - prefix - suffix) as u64;
    let edits = if delete == 0 && inserted.is_empty() {
        Vec::new()
    } else {
        vec![PatchEdit {
            offset: prefix as u64,
            delete_length: delete,
            insert_length: inserted.len() as u64,
        }]
    };
    (
        PatchBinding {
            path: path.to_owned(),
            base_sha256: content_sha256(base),
            base_size: base.len() as u64,
            result_sha256: content_sha256(result),
            result_size: result.len() as u64,
            edits,
        },
        inserted,
    )
}

/// Runs a whole save: begin, parts of `part` bytes, compose to the end, commit.
pub(super) fn save(
    uploads: &mut PatchUploads,
    workspace: &WorkspaceRoot,
    binding: &PatchBinding,
    inserted: &[u8],
    part: usize,
) -> Result<PatchProgress, WorkspaceError> {
    let now = Instant::now();
    let id = uploads
        .begin(workspace, binding.clone(), None, now)?
        .upload_id;
    for (index, chunk) in inserted.chunks(part.max(1)).enumerate() {
        uploads.part(workspace, &id, (index * part) as u64, chunk, now)?;
    }
    while uploads.compose(workspace, &id, now)?.state != PatchState::Composed {}
    uploads.commit(workspace, &id, now)
}

pub(super) fn staged(root: &TestRoot) -> Vec<String> {
    root.entries()
        .into_iter()
        .filter(|entry| entry.contains(".bigbud-upload-"))
        .collect()
}

fn big(size: usize) -> Vec<u8> {
    b"The quick brown fox jumps over the lazy dog 0123456789.\n"
        .iter()
        .copied()
        .cycle()
        .take(size)
        .collect()
}

#[test]
fn bindings_are_validated_before_anything_is_staged() {
    let (good, _) = diff("a.txt", b"hello world", b"hello there world");
    assert_eq!(good.validate().unwrap(), 6);
    let mut cases: Vec<PatchBinding> = Vec::new();
    cases.push(PatchBinding {
        base_sha256: "AB".repeat(32),
        ..good.clone()
    });
    cases.push(PatchBinding {
        result_size: good.result_size + 1,
        ..good.clone()
    });
    let edit = |offset, delete_length, insert_length| PatchEdit {
        offset,
        delete_length,
        insert_length,
    };
    cases.push(PatchBinding {
        edits: vec![edit(4, 3, 0), edit(5, 0, 1)],
        ..good.clone()
    });
    cases.push(PatchBinding {
        edits: vec![edit(1, 0, 0)],
        ..good.clone()
    });
    cases.push(PatchBinding {
        edits: vec![edit(10, 5, 0)],
        ..good.clone()
    });
    cases.push(PatchBinding {
        edits: vec![edit(0, 0, 1); PATCH_MAX_EDITS + 1],
        ..good.clone()
    });
    for case in cases {
        assert!(
            matches!(case.validate(), Err(WorkspaceError::PatchInvalid(_))),
            "{case:?}"
        );
    }
    let huge = PatchBinding {
        base_size: PATCH_MAX_BYTES + 1,
        ..good
    };
    assert!(matches!(
        huge.validate(),
        Err(WorkspaceError::WriteLimitExceeded)
    ));
}

#[test]
fn a_one_line_edit_of_a_large_file_composes_in_steps_and_commits() {
    let root = TestRoot::new();
    let base = big(20 * 1024 * 1024);
    fs::write(root.0.join("big.log"), &base).unwrap();
    let mut result = base.clone();
    result.splice(
        10_000_000..10_000_010,
        b"EDITED LINE, longer than before".iter().copied(),
    );
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, inserted) = diff("big.log", &base, &result);
    let mut uploads = PatchUploads::default();
    let now = Instant::now();
    let id = uploads
        .begin(&workspace, binding.clone(), None, now)
        .unwrap()
        .upload_id;
    uploads.part(&workspace, &id, 0, &inserted, now).unwrap();
    let first = uploads.compose(&workspace, &id, now).unwrap();
    assert_eq!(first.state, PatchState::Composing);
    assert!(first.composed > 0 && first.composed < result.len() as u64);
    while uploads.compose(&workspace, &id, now).unwrap().state != PatchState::Composed {}
    let done = uploads.commit(&workspace, &id, now).unwrap();
    assert_eq!(done.state, PatchState::Committed);
    assert_eq!(done.result_sha256, Some(content_sha256(&result)));
    assert!(!done.in_place);
    assert_eq!(fs::read(root.0.join("big.log")).unwrap(), result);
    assert!(staged(&root).is_empty(), "{:?}", staged(&root));
}

#[test]
fn several_edits_insert_delete_and_replace_in_order() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"0123456789abcdef").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let base = b"0123456789abcdef";
    let result = b"X0123789bYYccdef!";
    let edit = |offset, delete_length, insert_length| PatchEdit {
        offset,
        delete_length,
        insert_length,
    };
    let binding = PatchBinding {
        path: "f.txt".into(),
        base_sha256: content_sha256(base),
        base_size: 16,
        result_sha256: content_sha256(result),
        result_size: result.len() as u64,
        edits: vec![
            edit(0, 0, 1),
            edit(4, 2, 0),
            edit(6, 1, 0),
            edit(10, 2, 4),
            edit(16, 0, 1),
        ],
    };
    // Inserted: "X", then "bYYc" (replacing "ab"), then "!".
    let mut uploads = PatchUploads::default();
    save(&mut uploads, &workspace, &binding, b"XbYYc!", 2).unwrap();
    assert_eq!(fs::read(root.0.join("f.txt")).unwrap(), result);
}

#[test]
fn a_resent_part_replaces_what_follows_and_a_gap_is_refused() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, inserted) = diff("f.txt", b"base", b"bXXXXXXXXXXase");
    let mut uploads = PatchUploads::default();
    let now = Instant::now();
    let id = uploads
        .begin(&workspace, binding, None, now)
        .unwrap()
        .upload_id;
    assert_eq!(
        uploads
            .part(&workspace, &id, 0, &inserted[..6], now)
            .unwrap()
            .received,
        6
    );
    // The acknowledgement was lost: the same part is sent again, then the rest.
    assert_eq!(
        uploads
            .part(&workspace, &id, 0, &inserted[..6], now)
            .unwrap()
            .received,
        6
    );
    match uploads.part(&workspace, &id, 8, &inserted[8..], now) {
        Err(WorkspaceError::UploadOutOfOrder { received: 6 }) => {}
        other => panic!("expected out of order, got {other:?}"),
    }
    uploads
        .part(&workspace, &id, 6, &inserted[6..], now)
        .unwrap();
    while uploads.compose(&workspace, &id, now).unwrap().state != PatchState::Composed {}
    uploads.commit(&workspace, &id, now).unwrap();
    assert_eq!(fs::read(root.0.join("f.txt")).unwrap(), b"bXXXXXXXXXXase");
}

#[test]
fn a_restarted_agent_re_attaches_to_the_staged_bytes_of_the_same_binding() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"one two").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, inserted) = diff("f.txt", b"one two", b"one and a half two");
    let now = Instant::now();
    let id = {
        let mut first = PatchUploads::default();
        let id = first
            .begin(&workspace, binding.clone(), None, now)
            .unwrap()
            .upload_id;
        first.part(&workspace, &id, 0, &inserted[..5], now).unwrap();
        id
    };
    let mut other = binding.clone();
    other.result_sha256 = content_sha256(b"something else");
    let mut second = PatchUploads::default();
    assert!(matches!(
        second.begin(&workspace, other, Some(&id), now),
        Err(WorkspaceError::UploadUnknown)
    ));
    let resumed = second.begin(&workspace, binding, Some(&id), now).unwrap();
    assert_eq!(
        (resumed.upload_id.as_str(), resumed.received),
        (id.as_str(), 5)
    );
    second
        .part(&workspace, &id, 5, &inserted[5..], now)
        .unwrap();
    while second.compose(&workspace, &id, now).unwrap().state != PatchState::Composed {}
    second.commit(&workspace, &id, now).unwrap();
    assert_eq!(
        fs::read(root.0.join("f.txt")).unwrap(),
        b"one and a half two"
    );
    assert!(staged(&root).is_empty());
}

#[test]
fn too_little_space_refuses_before_staging() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"base").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, _) = diff("f.txt", b"base", b"bases");
    let seams = Seams::new();
    seams.fault(Fault::NoSpace, libc::ENOSPC);
    let mut uploads = PatchUploads::default();
    assert!(matches!(
        uploads.begin(&workspace, binding, None, Instant::now()),
        Err(WorkspaceError::InsufficientSpace { .. })
    ));
    assert!(staged(&root).is_empty());
}

#[test]
fn abort_and_idling_remove_staged_files_and_stale_ones_are_swept() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"base").unwrap();
    let stale = root
        .0
        .join(format!(".bigbud-upload-{}.payload", "0".repeat(32)));
    let fresh = root
        .0
        .join(format!(".bigbud-upload-{}.stage", "1".repeat(32)));
    fs::write(&stale, b"left by an ended agent").unwrap();
    fs::write(&fresh, b"still in use elsewhere").unwrap();
    fs::File::options()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(3600))
        .unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, inserted) = diff("f.txt", b"base", b"bases");
    let mut uploads = PatchUploads::default();
    let now = Instant::now();
    let id = uploads
        .begin(&workspace, binding.clone(), None, now)
        .unwrap()
        .upload_id;
    assert!(!stale.exists() && fresh.exists());
    uploads.part(&workspace, &id, 0, &inserted, now).unwrap();
    assert_eq!(uploads.abort(&workspace, &id).state, PatchState::Aborted);
    assert_eq!(
        staged(&root),
        vec![fresh.file_name().unwrap().to_string_lossy()]
    );
    let id = uploads
        .begin(&workspace, binding, None, now)
        .unwrap()
        .upload_id;
    uploads.part(&workspace, &id, 0, &inserted, now).unwrap();
    let later = now + PATCH_UPLOAD_IDLE + Duration::from_secs(1);
    assert!(matches!(
        uploads.status(&workspace, &id, later),
        Err(WorkspaceError::UploadUnknown)
    ));
    assert_eq!(staged(&root).len(), 1);
}

#[test]
fn a_base_changed_before_composing_is_a_conflict_with_its_hash() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"original").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, inserted) = diff("f.txt", b"original", b"original!");
    let mut uploads = PatchUploads::default();
    let now = Instant::now();
    let id = uploads
        .begin(&workspace, binding, None, now)
        .unwrap()
        .upload_id;
    uploads.part(&workspace, &id, 0, &inserted, now).unwrap();
    fs::write(root.0.join("f.txt"), b"external").unwrap();
    match uploads.compose(&workspace, &id, now) {
        Err(WorkspaceError::WriteConflict { actual, .. }) => {
            assert_eq!(actual, Some(content_sha256(b"external")));
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert!(staged(&root).is_empty());
    assert_eq!(fs::read(root.0.join("f.txt")).unwrap(), b"external");
}

#[test]
fn a_patch_that_does_not_produce_the_declared_result_writes_nothing() {
    let root = TestRoot::new();
    fs::write(root.0.join("f.txt"), b"abc").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let (binding, _) = diff("f.txt", b"abc", b"abXc");
    let mut uploads = PatchUploads::default();
    assert!(matches!(
        save(&mut uploads, &workspace, &binding, b"Y", 1),
        Err(WorkspaceError::PatchMismatch)
    ));
    assert_eq!(fs::read(root.0.join("f.txt")).unwrap(), b"abc");
    assert!(staged(&root).is_empty());
}
