#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;

use bigbud_protocol::v1::{self, frame::Payload};

use super::super::{AgentSession, test_helpers::hello};
use super::support::TestRoot;
use super::support::transfer_open;

#[test]
fn transfer_control_pauses_resumes_and_cancels_the_owned_stage() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let root_path = root.0.to_str().unwrap().to_owned();
    let mut session = AgentSession::with_epoch("transfer-control-test");
    session.handle(hello()).unwrap();
    session
        .handle(v1::Frame {
            payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                request_id: "workspace-open".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                root: root_path,
            })),
        })
        .unwrap();
    let id = [0x33; 16];
    session
        .handle_transfer_open(transfer_open(&id, 2, b"dest", Vec::new()))
        .unwrap();

    for (action, expected_state) in [(1, 2), (2, 1)] {
        let response = session
            .handle(v1::Frame {
                payload: Some(Payload::TransferControlRequest(Box::new(
                    v1::TransferControlRequest {
                        request_id: "control".to_owned(),
                        transfer_id: id.to_vec(),
                        action,
                    },
                ))),
            })
            .unwrap();
        assert!(
            matches!(response.payload, Some(Payload::TransferControlResponse(response)) if response.state == expected_state && response.error_code.is_empty())
        );
    }
    let cancelled = session
        .handle(v1::Frame {
            payload: Some(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "cancel".to_owned(),
                    transfer_id: id.to_vec(),
                    action: 4,
                },
            ))),
        })
        .unwrap();
    assert!(
        matches!(cancelled.payload, Some(Payload::TransferControlResponse(response)) if response.state == 5 && response.error_code.is_empty())
    );
    assert!(
        !root
            .0
            .join("dest/.bigbud-xfer-33333333333333333333333333333333")
            .exists()
    );
}
