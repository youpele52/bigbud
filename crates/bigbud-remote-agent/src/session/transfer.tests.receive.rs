#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc;
use std::time::Duration;

use bigbud_protocol::v1::{self, frame::Payload};

use super::super::{AgentSession, TransferFilePreparation, test_helpers::hello};
use super::support::{TestRoot, transfer_open};

#[path = "transfer.tests.receive.paths.rs"]
mod paths;
#[path = "transfer.tests.receive.resume.rs"]
mod resume;

#[test]
fn receiver_validates_manifest_applies_literals_and_checks_the_whole_file_hash() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};

    let source_root = TestRoot::new();
    let destination_root = TestRoot::new();
    fs::create_dir(source_root.0.join("folder")).unwrap();
    fs::write(
        source_root.0.join("folder/child.txt"),
        b"receiver integration payload",
    )
    .unwrap();
    let file_mtime_ns = 1_700_000_000_123_456_789i64;
    let source_file = fs::OpenOptions::new()
        .write(true)
        .open(source_root.0.join("folder/child.txt"))
        .unwrap();
    source_file
        .set_permissions(fs::Permissions::from_mode(0o7777))
        .unwrap();
    source_file
        .set_times(fs::FileTimes::new().set_modified(
            std::time::UNIX_EPOCH
                + Duration::new(
                    (file_mtime_ns / 1_000_000_000) as u64,
                    (file_mtime_ns % 1_000_000_000) as u32,
                ),
        ))
        .unwrap();
    symlink("child.txt", source_root.0.join("folder/link")).unwrap();
    let source_symlink_metadata = fs::symlink_metadata(source_root.0.join("folder/link")).unwrap();
    let source_directory_metadata = fs::metadata(source_root.0.join("folder")).unwrap();
    fs::create_dir(destination_root.0.join("dest")).unwrap();
    fs::create_dir(destination_root.0.join("dest/folder")).unwrap();
    fs::write(destination_root.0.join("dest/folder/existing.txt"), b"keep").unwrap();
    fs::write(
        destination_root.0.join("dest/folder/child.txt"),
        b"receiver integration payload",
    )
    .unwrap();
    let mut sender = AgentSession::with_epoch("transfer-sender-test");
    let mut receiver = AgentSession::with_epoch("transfer-receiver-test");
    sender.handle(hello()).unwrap();
    receiver.handle(hello()).unwrap();
    for (session, root) in [
        (&mut sender, &source_root.0),
        (&mut receiver, &destination_root.0),
    ] {
        session
            .handle(v1::Frame {
                payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                    request_id: "workspace-open".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: root.to_str().unwrap().to_owned(),
                })),
            })
            .unwrap();
    }
    let id = [0x31; 16];
    let sender_frames = sender
        .handle_transfer_open(transfer_open(&id, 1, b"", vec![b"folder".to_vec()]))
        .unwrap();
    receiver
        .handle_transfer_open(transfer_open(&id, 2, b"dest", Vec::new()))
        .unwrap();
    let manifest = sender_frames
        .into_iter()
        .find_map(|frame| match frame.payload {
            Some(Payload::TransferManifest(manifest)) => Some(*manifest),
            _ => None,
        })
        .unwrap();
    let request_frames = receiver.handle_transfer_manifest(manifest).unwrap();
    let initial_request = request_frames
        .iter()
        .find_map(|frame| match &frame.payload {
            Some(Payload::TransferFileRequest(request)) => Some(request),
            _ => None,
        })
        .unwrap();
    assert_eq!(initial_request.basis, 3);
    let initial_index = initial_request.index;
    {
        let stage = receiver
            .transfer_sessions
            .get(&id)
            .and_then(|transfer| transfer.stage.as_ref())
            .unwrap();
        stage.rotate_part_to_basis(initial_index, 0).unwrap();
        stage.create_part(initial_index).unwrap();
    }
    let prepared = prepare_sender_file(&mut sender, request_frames);
    let mut deltas = Vec::new();
    prepared
        .execute(&AtomicBool::new(false), &mut |frame| {
            deltas.push(frame);
            true
        })
        .unwrap();
    assert!(deltas.iter().any(|frame| matches!(
        frame.payload.as_ref(),
        Some(Payload::TransferDelta(delta)) if delta.ops.iter().any(|operation| matches!(operation.op.as_ref(), Some(v1::transfer_op::Op::Copy(_))))
    )));
    let mut retry_request = None;
    let mut invalid_copy_rejected = false;
    for frame in deltas {
        let Some(Payload::TransferDelta(mut delta)) = frame.payload else {
            panic!("transfer delta")
        };
        if !invalid_copy_rejected {
            let mut invalid = (*delta).clone();
            if let Some(copy) =
                invalid
                    .ops
                    .iter_mut()
                    .find_map(|operation| match operation.op.as_mut() {
                        Some(v1::transfer_op::Op::Copy(copy)) => Some(copy),
                        _ => None,
                    })
            {
                copy.block = u32::MAX;
                assert!(receiver.handle_transfer_delta(invalid).is_err());
                invalid_copy_rejected = true;
            }
        }
        delta.file_sha256 = vec![0; 32];
        for response in receiver.handle_transfer_delta(*delta).unwrap() {
            match response.payload {
                Some(Payload::TransferCredit(credit)) => {
                    sender.accept_transfer_credit(*credit).unwrap();
                }
                Some(Payload::TransferFileRequest(request)) => retry_request = Some(*request),
                _ => {}
            }
        }
    }
    assert!(invalid_copy_rejected);
    let retry_request = retry_request.expect("receiver retries a hash mismatch once");
    assert_eq!(retry_request.basis, 1);
    let stage = receiver
        .transfer_sessions
        .get(&id)
        .and_then(|transfer| transfer.stage.as_ref())
        .unwrap();
    assert!(stage.open_basis(initial_index).unwrap().is_none());
    let prepared = prepare_sender_file(
        &mut sender,
        vec![v1::Frame {
            payload: Some(Payload::TransferFileRequest(Box::new(retry_request))),
        }],
    );
    let mut staged = false;
    prepared
        .execute(&AtomicBool::new(false), &mut |frame| {
            let Some(Payload::TransferDelta(delta)) = frame.payload else {
                panic!("transfer retry delta")
            };
            for response in receiver.handle_transfer_delta(*delta).unwrap() {
                match response.payload {
                    Some(Payload::TransferCredit(credit)) => {
                        sender.accept_transfer_credit(*credit).unwrap();
                    }
                    Some(Payload::TransferFileResult(result)) => staged = result.state == 1,
                    _ => {}
                }
            }
            true
        })
        .unwrap();
    assert!(staged);
    assert_eq!(
        fs::read(
            destination_root
                .0
                .join("dest/.bigbud-xfer-31313131313131313131313131313131/tree/folder/child.txt")
        )
        .unwrap(),
        b"receiver integration payload"
    );
    let committed = receiver
        .handle(v1::Frame {
            payload: Some(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "commit".to_owned(),
                    transfer_id: id.to_vec(),
                    action: 3,
                },
            ))),
        })
        .unwrap();
    assert!(
        matches!(committed.payload, Some(Payload::TransferControlResponse(response)) if response.state == 4 && response.published.iter().any(|entry| entry.relative_path == b"folder (2)" && entry.renamed))
    );
    let duplicate_commit = receiver
        .handle(v1::Frame {
            payload: Some(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "commit-retry".to_owned(),
                    transfer_id: id.to_vec(),
                    action: 3,
                },
            ))),
        })
        .unwrap();
    assert!(
        matches!(duplicate_commit.payload, Some(Payload::TransferControlResponse(response)) if response.state == 4 && response.published.iter().any(|entry| entry.relative_path == b"folder (2)" && entry.renamed))
    );
    let published_file =
        fs::metadata(destination_root.0.join("dest/folder (2)/child.txt")).unwrap();
    assert_eq!(
        published_file.mode() & 0o777,
        crate::transfer::receiver_file_mode(0o7777, 0)
    );
    assert_eq!(
        published_file.mtime(),
        file_mtime_ns.div_euclid(1_000_000_000)
    );
    assert_eq!(
        published_file.mtime_nsec(),
        file_mtime_ns.rem_euclid(1_000_000_000)
    );
    assert_eq!(
        fs::read(destination_root.0.join("dest/folder (2)/child.txt")).unwrap(),
        b"receiver integration payload"
    );
    assert_eq!(
        fs::read(destination_root.0.join("dest/folder/existing.txt")).unwrap(),
        b"keep"
    );
    assert_eq!(
        fs::read(destination_root.0.join("dest/folder/child.txt")).unwrap(),
        b"receiver integration payload"
    );
    let published_directory_metadata =
        fs::metadata(destination_root.0.join("dest/folder (2)")).unwrap();
    assert_eq!(
        published_directory_metadata.mode() & 0o777,
        source_directory_metadata.mode() & 0o777
    );
    assert_eq!(
        published_directory_metadata.mtime(),
        source_directory_metadata.mtime()
    );
    assert_eq!(
        published_directory_metadata.mtime_nsec(),
        source_directory_metadata.mtime_nsec()
    );
    let published_symlink_metadata =
        fs::symlink_metadata(destination_root.0.join("dest/folder (2)/link")).unwrap();
    assert!(published_symlink_metadata.file_type().is_symlink());
    assert_eq!(
        published_symlink_metadata.mtime_nsec(),
        source_symlink_metadata.mtime_nsec()
    );
}

fn prepare_sender_file(
    sender: &mut AgentSession,
    frames: Vec<v1::Frame>,
) -> super::super::PreparedTransferFile {
    let mut request = None;
    let mut signatures = Vec::new();
    for frame in frames {
        match frame.payload {
            Some(Payload::TransferFileRequest(frame)) => request = Some(*frame),
            Some(Payload::TransferSignature(frame)) => signatures.push(*frame),
            _ => {}
        }
    }
    let initial = sender
        .prepare_transfer_file(request.expect("file request"))
        .unwrap();
    let mut prepared = match initial {
        TransferFilePreparation::Stream(prepared) => Some(prepared),
        TransferFilePreparation::Waiting => None,
        TransferFilePreparation::Respond(_) => panic!("sender rejected receiver request"),
    };
    for signature in signatures {
        match sender.handle_transfer_signature(signature).unwrap() {
            TransferFilePreparation::Stream(stream) => prepared = Some(stream),
            TransferFilePreparation::Waiting => {}
            TransferFilePreparation::Respond(_) => panic!("sender rejected receiver signature"),
        }
    }
    prepared.expect("signature rendezvous completes")
}
