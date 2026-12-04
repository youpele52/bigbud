#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};

use bigbud_protocol::v1::{self, frame::Payload};

use super::super::{AgentSession, test_helpers::hello};
use super::support::{TestRoot, transfer_open};

#[test]
fn transfer_delta_capability_is_advertised_with_version_one() {
    let mut session = AgentSession::with_epoch("transfer-capability-test");
    let response = session.handle(hello()).unwrap();
    let Some(Payload::AgentHello(response)) = response.payload else {
        panic!("agent hello response")
    };
    let advertised = response
        .capabilities
        .iter()
        .find(|capability| capability.name == "transfer.delta")
        .unwrap();
    assert_eq!((advertised.major, advertised.minor), (1, 0));
}

#[test]
fn sender_open_streams_an_open_response_then_a_manifest() {
    let root = TestRoot::new();
    fs::write(root.0.join("source.txt"), b"source bytes").unwrap();
    let root_path = root.0.to_str().unwrap().to_owned();
    let mut session = AgentSession::with_epoch("transfer-test");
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
    let frames = session
        .handle_transfer_open(transfer_open(
            &[0x11; 16],
            1,
            b"",
            vec![b"source.txt".to_vec()],
        ))
        .unwrap();
    assert_eq!(frames.len(), 2);
    assert!(matches!(
        frames.first().and_then(|frame| frame.payload.as_ref()),
        Some(Payload::TransferOpenResponse(_))
    ));
    let Some(Payload::TransferManifest(manifest)) =
        frames.get(1).and_then(|frame| frame.payload.as_ref())
    else {
        panic!("sender manifest response")
    };
    assert!(manifest.last);
    assert_eq!(manifest.entries.len(), 1);
    assert_eq!(
        manifest
            .entries
            .first()
            .map(|entry| entry.relative_path.as_slice()),
        Some(b"source.txt".as_slice())
    );
}

#[test]
fn sender_signature_rendezvous_waits_then_streams_once_complete() {
    let root = TestRoot::new();
    fs::write(root.0.join("source.bin"), vec![7u8; 128]).unwrap();
    let mut session = AgentSession::with_epoch("transfer-signature-test");
    session.handle(hello()).unwrap();
    session
        .handle(v1::Frame {
            payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                request_id: "workspace-open".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                root: root.0.to_str().unwrap().to_owned(),
            })),
        })
        .unwrap();
    let transfer_id = [0x33; 16];
    session
        .handle_transfer_open(transfer_open(
            &transfer_id,
            1,
            b"",
            vec![b"source.bin".to_vec()],
        ))
        .unwrap();

    let signature_block_size = bigbud_transfer::block_size(128);
    let signature_blocks = 128usize.div_ceil(signature_block_size);
    let request = v1::TransferFileRequest {
        transfer_id: transfer_id.to_vec(),
        index: 0,
        basis: 2,
        resume_from: 128,
        signature_blocks: signature_blocks as u32,
        block_size: signature_block_size as u32,
    };
    assert!(matches!(
        session.prepare_transfer_file(request).unwrap(),
        super::super::TransferFilePreparation::Waiting
    ));
    let completed = session
        .handle_transfer_signature(v1::TransferSignature {
            transfer_id: transfer_id.to_vec(),
            index: 0,
            seq: 0,
            weak: vec![1; signature_blocks],
            strong: vec![2; signature_blocks * 16],
            last: true,
        })
        .unwrap();
    assert!(matches!(
        completed,
        super::super::TransferFilePreparation::Stream(_)
    ));
    assert!(
        session
            .handle_transfer_signature(v1::TransferSignature {
                transfer_id: transfer_id.to_vec(),
                index: 0,
                ..Default::default()
            })
            .is_err()
    );
}

#[test]
fn receiver_open_creates_owned_stage_and_status_returns_a_resume_snapshot() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let root_path = root.0.to_str().unwrap().to_owned();
    let mut session = AgentSession::with_epoch("transfer-test");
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
    let id = [0x22; 16];
    let opened = session
        .handle_transfer_open(transfer_open(&id, 2, b"dest", Vec::new()))
        .unwrap();
    assert_eq!(opened.len(), 1);
    assert!(matches!(
        opened.first().and_then(|frame| frame.payload.as_ref()),
        Some(Payload::TransferOpenResponse(_))
    ));
    let status = session
        .handle(v1::Frame {
            payload: Some(Payload::TransferStatusRequest(Box::new(
                v1::TransferStatusRequest {
                    request_id: "status-1".to_owned(),
                    transfer_id: id.to_vec(),
                },
            ))),
        })
        .unwrap();
    assert!(
        matches!(status.payload, Some(Payload::TransferStatusResponse(response)) if response.state == 1 && response.error_code.is_empty())
    );
    assert!(
        root.0
            .join("dest/.bigbud-xfer-22222222222222222222222222222222/owner")
            .is_file()
    );
}

#[test]
fn opening_another_session_keeps_an_old_stage_held_by_the_first_session() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join("dest")).unwrap();
    let root_path = root.0.to_str().unwrap().to_owned();
    let first_id = [0x61; 16];
    let second_id = [0x62; 16];
    let mut first = AgentSession::with_epoch("open-stage-first-session");
    first.handle(hello()).unwrap();
    first
        .handle(v1::Frame {
            payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                request_id: "workspace-open-first".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                root: root_path.clone(),
            })),
        })
        .unwrap();
    first
        .handle_transfer_open(transfer_open(&first_id, 2, b"dest", Vec::new()))
        .unwrap();
    let active_stage = root
        .0
        .join("dest/.bigbud-xfer-61616161616161616161616161616161");
    let marker_path = active_stage.join("owner");
    let mut marker = OpenOptions::new().write(true).open(&marker_path).unwrap();
    marker.seek(SeekFrom::Start(5)).unwrap();
    marker.write_all(&0u64.to_be_bytes()).unwrap();
    marker.sync_all().unwrap();

    let mut second = AgentSession::with_epoch("open-stage-second-session");
    second.handle(hello()).unwrap();
    second
        .handle(v1::Frame {
            payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                request_id: "workspace-open-second".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                root: root_path,
            })),
        })
        .unwrap();
    second
        .handle_transfer_open(transfer_open(&second_id, 2, b"dest", Vec::new()))
        .unwrap();

    assert!(active_stage.join("owner").is_file());
    assert!(
        root.0
            .join("dest/.bigbud-xfer-62626262626262626262626262626262/owner")
            .is_file()
    );
}
