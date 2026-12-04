//! E4c: the owner's compose plan, lock names, ids bound to the binding and reply mapping.
//! The host recipe itself is exercised in `transport/workspace/patch_recipe.tests.rs` and over
//! real SSH by the server's live harness.

use super::super::workspace_patch_plan::{lock_name, plan_copies};
use super::*;
use crate::transport::workspace::patch_recipe::{COMPOSE_STEP_BYTES, Copy};

fn binding(base_size: u64, edits: Vec<PatchEdit>) -> PatchBinding {
    let inserted: u64 = edits.iter().map(|edit| edit.insert_length).sum();
    let deleted: u64 = edits.iter().map(|edit| edit.delete_length).sum();
    PatchBinding {
        path: "notes.txt".into(),
        base_sha256: "a".repeat(64),
        base_size,
        result_sha256: "b".repeat(64),
        result_size: base_size - deleted + inserted,
        edits,
    }
}

fn edit(offset: u64, delete_length: u64, insert_length: u64) -> PatchEdit {
    PatchEdit {
        offset,
        delete_length,
        insert_length,
    }
}

#[test]
fn one_step_copies_base_inserted_bytes_and_base_skipping_deleted_ranges() {
    let patch = binding(100, vec![edit(10, 5, 3), edit(50, 0, 2)]);
    let (copies, cursor, length) = plan_copies(&patch, (0, 0));
    let copy = |from_base, start, length| Copy {
        from_base,
        start,
        length,
    };
    assert_eq!(
        copies,
        vec![
            copy(true, 0, 10),
            copy(false, 0, 3),
            copy(true, 15, 35),
            copy(false, 3, 2),
            copy(true, 50, 50),
        ]
    );
    assert_eq!((cursor, length), ((5, 0), patch.result_size));
}

#[test]
fn a_large_file_is_composed_in_bounded_steps_that_resume_where_they_stopped() {
    let size = 3 * COMPOSE_STEP_BYTES + 7;
    let patch = binding(size, vec![edit(COMPOSE_STEP_BYTES + 1, 1, 4)]);
    let mut cursor = (0, 0);
    let mut composed = 0;
    let mut steps = 0;
    loop {
        let (copies, next, length) = plan_copies(&patch, cursor);
        if copies.is_empty() {
            break;
        }
        assert!(length <= COMPOSE_STEP_BYTES);
        composed += length;
        cursor = next;
        steps += 1;
    }
    assert_eq!(composed, patch.result_size);
    assert_eq!(steps, 4);
}

#[test]
fn an_empty_result_plans_no_copies() {
    let patch = binding(5, vec![edit(0, 5, 0)]);
    let (copies, _, length) = plan_copies(&patch, (0, 0));
    assert!(copies.is_empty());
    assert_eq!(length, 0);
}

#[test]
fn lock_names_match_the_guarded_recipe_for_ascii_names() {
    // sha256("readme.md"): the guarded recipe lowercases ASCII leaves.
    assert_eq!(lock_name("docs/README.md"), lock_name("docs/readme.md"));
    assert_eq!(lock_name("README.md").len(), ".bigbud-lock-".len() + 64);
    assert_ne!(lock_name("a.txt"), lock_name("b.txt"));
}

#[test]
fn upload_ids_are_bound_to_the_root_and_the_binding() {
    let patch = binding(10, vec![edit(1, 0, 1)]);
    let mut other = patch.clone();
    other.result_sha256 = "c".repeat(64);
    assert_eq!(digest8("/srv/a", &patch).len(), 16);
    assert_ne!(digest8("/srv/a", &patch), digest8("/srv/b", &patch));
    assert_ne!(digest8("/srv/a", &patch), digest8("/srv/a", &other));
}

#[test]
fn upload_id_binding_matches_the_typescript_transfer_client_vector() {
    let patch = PatchBinding {
        path: ".bigbud-xfer-00000000000000000000000000000000".into(),
        base_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
        base_size: 0,
        result_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
        result_size: 3,
        edits: vec![edit(0, 0, 3)],
    };
    assert_eq!(digest8("/workspace", &patch), "19ffc1c9a0f47eb9");
}

#[test]
fn refusals_map_to_the_wire_with_their_details() {
    let id = "00".repeat(16);
    let conflict = refused(&id, None, &Refused::Conflict(Some("ab".repeat(32))));
    assert_eq!(conflict.refusal, Refusal::Conflict as i32);
    assert_eq!(conflict.current_sha256, vec![0xab; 32]);
    assert_eq!(conflict.upload_id, vec![0; 16]);
    let gap = refused(&id, None, &Refused::OutOfOrder(42));
    assert_eq!(
        (gap.refusal, gap.received),
        (Refusal::OutOfOrder as i32, 42)
    );
    assert_eq!(
        refused(&id, None, &Refused::HardLinked).refusal,
        Refusal::HardLinked as i32
    );
    assert_eq!(state(&id, None, Refusal::None).state, STATE_ABORTED);
}

fn upload(path: &str, state: u32) -> Upload {
    Upload {
        root: "/srv".into(),
        path: path.into(),
        binding: binding(10, vec![edit(1, 0, 1)]),
        inserted_total: 1,
        received: 0,
        pending: Vec::new(),
        composed: 0,
        cursor: (0, 0),
        stage_started: false,
        state,
        last_used: Instant::now(),
    }
}

#[test]
fn a_generation_change_orphans_every_uncommitted_upload() {
    let mut lane = PatchLane::default();
    lane.bind([1; 32]);
    lane.uploads
        .insert("11".repeat(16), upload("notes.txt", STATE_UPLOADING));
    lane.bind([1; 32]);
    assert_eq!(lane.uploads.len(), 1);
    lane.bind([2; 32]);
    assert!(lane.uploads.is_empty());
    assert_eq!(
        lane.orphans,
        vec![("/srv".to_owned(), "notes.txt".to_owned(), "11".repeat(16))]
    );
}

#[test]
fn only_settled_uploads_make_room_and_live_ones_are_never_evicted() {
    let mut lane = PatchLane::default();
    for index in 0..MAX_UPLOADS {
        lane.uploads
            .insert(format!("{index:032x}"), upload("a.txt", STATE_UPLOADING));
    }
    assert!(!lane.make_room());
    assert_eq!(lane.uploads.len(), MAX_UPLOADS);
    if let Some(settled) = lane.uploads.get_mut(&format!("{:032x}", 3)) {
        settled.state = STATE_COMMITTED;
    }
    assert!(lane.make_room());
    assert!(!lane.uploads.contains_key(&format!("{:032x}", 3)));
    assert_eq!(lane.uploads.len(), MAX_UPLOADS - 1);
}

#[test]
fn an_upload_the_host_forgot_is_dropped_so_the_next_begin_starts_over() {
    let mut lane = PatchLane::default();
    let id = "22".repeat(16);
    lane.uploads
        .insert(id.clone(), upload("b.txt", STATE_COMPOSING));
    let reply = lane.forget(&id);
    assert_eq!(reply.refusal, Refusal::UploadUnknown as i32);
    assert!(lane.uploads.is_empty());
}

#[test]
fn orphans_beyond_the_limit_are_left_to_their_folder_sweep() {
    let mut lane = PatchLane::default();
    for index in 0..MAX_ORPHANS + 3 {
        lane.orphan(
            "/srv".into(),
            format!("dir{index}/f.txt"),
            format!("{index:032x}"),
        );
    }
    assert_eq!(lane.orphans.len(), MAX_ORPHANS);
    assert_eq!(lane.recent.len(), 3);
    // One entry per folder, the newest kept, at most MAX_RECENT_FOLDERS.
    for index in 0..40 {
        lane.remember("/srv".into(), format!("dir{}/g.txt", index % 20));
    }
    assert_eq!(lane.recent.len(), MAX_RECENT_FOLDERS);
    lane.orphan_all();
    assert!(lane.sweep_due);
}

#[test]
fn clean_up_drops_entries_the_host_refused_for_good_and_keeps_transport_failures() {
    use super::cleanup::permanent;
    use crate::transport::workspace::patch_recipe::Failure;
    let launched = |code| Failure {
        code,
        launched: true,
    };
    // A deleted folder (exit 3) or a path no longer admitted is dropped (second review, 4).
    assert!(permanent(launched(ErrorCode::WorkspacePathDenied)));
    assert!(permanent(launched(ErrorCode::InvalidOperands)));
    // The host or the connection is away: kept and retried later.
    assert!(!permanent(launched(ErrorCode::TransportLost)));
    assert!(!permanent(launched(ErrorCode::WorkspaceReadTimedOut)));
    assert!(!permanent(Failure {
        code: ErrorCode::WorkspacePathDenied,
        launched: false,
    }));
}
