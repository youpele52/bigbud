//! E4c patch saves over Direct SSH (Request 220 `workspace_patch`, Reply 120), encoded
//! independently with prost.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{HelloAccepted, frame::Payload, reply::Outcome, request::Operation};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    let id = vec![
        0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd,
        0xef,
    ];
    let at = |step| v1::WorkspacePatchRequest {
        workspace_root: "/srv/work".into(),
        relative_path: "notes.txt".into(),
        step,
        ..Default::default()
    };
    for (name, payload) in [
        (
            "workspace_patch_begin",
            request(Operation::WorkspacePatch(Box::new(
                v1::WorkspacePatchRequest {
                    base_sha256: vec![0xab; 32],
                    base_size: 12,
                    result_sha256: vec![0xcd; 32],
                    result_size: 18,
                    edits: vec![v1::WorkspacePatchEdit {
                        offset: 6,
                        delete_length: 0,
                        insert_length: 6,
                    }],
                    ..at(1)
                },
            ))),
        ),
        (
            "workspace_patch_part",
            request(Operation::WorkspacePatch(Box::new(
                v1::WorkspacePatchRequest {
                    upload_id: id.clone(),
                    offset: 1_048_576,
                    data: b"there ".to_vec(),
                    ..at(2)
                },
            ))),
        ),
        (
            "workspace_patch_commit",
            request(Operation::WorkspacePatch(Box::new(
                v1::WorkspacePatchRequest {
                    upload_id: id.clone(),
                    ..at(4)
                },
            ))),
        ),
        (
            "workspace_patch_state_committed",
            reply(Outcome::WorkspacePatchState(v1::WorkspacePatchState {
                upload_id: id.clone(),
                state: 4,
                received: 6,
                composed: 18,
                result_sha256: vec![0xcd; 32],
                ..Default::default()
            })),
        ),
        (
            "workspace_patch_state_conflict",
            reply(Outcome::WorkspacePatchState(v1::WorkspacePatchState {
                upload_id: id.clone(),
                state: 5,
                refusal: v1::WorkspacePatchRefusal::Conflict as i32,
                current_sha256: vec![0xef; 32],
                ..Default::default()
            })),
        ),
        (
            "workspace_patch_state_too_many_saves",
            reply(Outcome::WorkspacePatchState(v1::WorkspacePatchState {
                upload_id: id.clone(),
                state: 5,
                refusal: v1::WorkspacePatchRefusal::TooManySaves as i32,
                ..Default::default()
            })),
        ),
    ] {
        assert_frame(values, name, payload);
    }
    // Review finding 16: the owner announces patch saves in HelloAccepted (field 14).
    assert_frame(
        values,
        "hello_accepted_capabilities",
        Payload::HelloAccepted(HelloAccepted {
            major: 1,
            owner_epoch: vec![0, 0x2a],
            profile_binding: vec![0, 0x61, 0xff],
            multi_target: true,
            capabilities: vec!["workspace.patch".into()],
            ..HelloAccepted::default()
        }),
    );
}
