//! Built-in transfer protocol round trips for Frame 150–163.
#![allow(clippy::expect_used, clippy::unwrap_used)]
use bigbud_protocol::{DEFAULT_MAX_FRAME_BYTES, decode_frame, encode_frame, v1};
use v1::frame::Payload;

fn frame(payload: Payload) -> v1::Frame {
    v1::Frame {
        payload: Some(payload),
    }
}

fn fixtures() -> Vec<(&'static str, v1::Frame)> {
    let id = (0..16).collect::<Vec<u8>>();
    let digest = vec![0xab; 32];
    let summary = v1::TransferResumeSummary {
        manifest_digest: digest.clone(),
        files_published: 1,
        files_staged: 2,
        verified_bytes: 42,
    };
    let exact = |role| {
        frame(Payload::TransferOpenRequest(Box::new(
            v1::TransferOpenRequest {
                request_id: "c".into(),
                transfer_id: id.clone(),
                role,
                workspace_handle: "w".into(),
                destination: b"d1".to_vec(),
                placement: 1,
                ..Default::default()
            },
        )))
    };
    vec![
        (
            "transfer_open_locked_tree",
            exact(v1::transfer_open_request::Role::TransferLockedTreeReceiver as i32),
        ),
        (
            "transfer_remove_existing_tree",
            exact(v1::transfer_open_request::Role::TransferRemoveExistingTreeStage as i32),
        ),
        (
            "transfer_open_request",
            frame(Payload::TransferOpenRequest(Box::new(
                v1::TransferOpenRequest {
                    request_id: "open-1".into(),
                    transfer_id: id.clone(),
                    role: 2,
                    workspace_handle: "workspace-1".into(),
                    destination: b"/t".to_vec(),
                    sources: vec![b"a".to_vec()],
                    placement: 1,
                    resume: true,
                    limits: Some(v1::TransferLimits {
                        max_entries: 100,
                        max_total_bytes: 1024,
                        credit_bytes: 8 * 1024 * 1024,
                    }),
                },
            ))),
        ),
        (
            "transfer_open_response",
            frame(Payload::TransferOpenResponse(Box::new(
                v1::TransferOpenResponse {
                    request_id: "open-1".into(),
                    transfer_id: id.clone(),
                    resume: Some(summary.clone()),
                    staging_root: b"/t".to_vec(),
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_manifest",
            frame(Payload::TransferManifest(Box::new(v1::TransferManifest {
                transfer_id: id.clone(),
                entries: vec![v1::TransferEntry {
                    index: 0,
                    relative_path: b"f".to_vec(),
                    kind: 1,
                    size: 0,
                    mode: 0o644,
                    mtime_ns: 1_700_000_000_123_456_789,
                    skip: 1,
                    ..Default::default()
                }],
                last: true,
                manifest_digest: digest.clone(),
                ..Default::default()
            }))),
        ),
        (
            "transfer_file_request",
            frame(Payload::TransferFileRequest(Box::new(
                v1::TransferFileRequest {
                    transfer_id: id.clone(),
                    basis: 1,
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_signature",
            frame(Payload::TransferSignature(Box::new(
                v1::TransferSignature {
                    transfer_id: id.clone(),
                    weak: vec![0, u32::MAX],
                    strong: vec![0xcd; 32],
                    last: true,
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_delta",
            frame(Payload::TransferDelta(Box::new(v1::TransferDelta {
                transfer_id: id.clone(),
                ops: vec![
                    v1::TransferOp {
                        op: Some(v1::transfer_op::Op::Copy(v1::transfer_op::Copy {
                            block: 0,
                            count: 1,
                        })),
                    },
                    v1::TransferOp {
                        op: Some(v1::transfer_op::Op::Literal(vec![1, 2, 3])),
                    },
                ],
                last: true,
                file_sha256: digest.clone(),
                ..Default::default()
            }))),
        ),
        (
            "transfer_file_result",
            frame(Payload::TransferFileResult(Box::new(
                v1::TransferFileResult {
                    transfer_id: id.clone(),
                    state: 1,
                    literal_bytes: 3,
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_credit",
            frame(Payload::TransferCredit(Box::new(v1::TransferCredit {
                transfer_id: id.clone(),
                bytes: 8 * 1024 * 1024,
            }))),
        ),
        (
            "transfer_status_request",
            frame(Payload::TransferStatusRequest(Box::new(
                v1::TransferStatusRequest {
                    request_id: "status-1".into(),
                    transfer_id: id.clone(),
                },
            ))),
        ),
        (
            "transfer_status_response",
            frame(Payload::TransferStatusResponse(Box::new(
                v1::TransferStatusResponse {
                    request_id: "status-1".into(),
                    transfer_id: id.clone(),
                    state: 3,
                    resume: Some(summary),
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_control_request",
            frame(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "control-1".into(),
                    transfer_id: id.clone(),
                    action: 3,
                },
            ))),
        ),
        (
            "transfer_control_response",
            frame(Payload::TransferControlResponse(Box::new(
                v1::TransferControlResponse {
                    request_id: "control-1".into(),
                    transfer_id: id.clone(),
                    state: 4,
                    published: vec![v1::TransferPublished {
                        index: 0,
                        relative_path: b"f".to_vec(),
                        renamed: false,
                    }],
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_sweep_request",
            frame(Payload::TransferSweepRequest(Box::new(
                v1::TransferSweepRequest {
                    keep: vec![id],
                    ..Default::default()
                },
            ))),
        ),
        (
            "transfer_sweep_response",
            frame(Payload::TransferSweepResponse(Box::new(
                v1::TransferSweepResponse {
                    removed_stages: 1,
                    removed_bytes: 20,
                    ..Default::default()
                },
            ))),
        ),
    ]
}

fn empty_fixtures() -> Vec<(&'static str, v1::Frame)> {
    vec![
        (
            "transfer_open_request_empty",
            frame(Payload::TransferOpenRequest(Box::default())),
        ),
        (
            "transfer_open_response_empty",
            frame(Payload::TransferOpenResponse(Box::default())),
        ),
        (
            "transfer_manifest_empty",
            frame(Payload::TransferManifest(Box::default())),
        ),
        (
            "transfer_file_request_empty",
            frame(Payload::TransferFileRequest(Box::default())),
        ),
        (
            "transfer_signature_empty",
            frame(Payload::TransferSignature(Box::default())),
        ),
        (
            "transfer_delta_empty",
            frame(Payload::TransferDelta(Box::default())),
        ),
        (
            "transfer_file_result_empty",
            frame(Payload::TransferFileResult(Box::default())),
        ),
        (
            "transfer_credit_empty",
            frame(Payload::TransferCredit(Box::default())),
        ),
        (
            "transfer_status_request_empty",
            frame(Payload::TransferStatusRequest(Box::default())),
        ),
        (
            "transfer_status_response_empty",
            frame(Payload::TransferStatusResponse(Box::default())),
        ),
        (
            "transfer_control_request_empty",
            frame(Payload::TransferControlRequest(Box::default())),
        ),
        (
            "transfer_control_response_empty",
            frame(Payload::TransferControlResponse(Box::default())),
        ),
        (
            "transfer_sweep_request_empty",
            frame(Payload::TransferSweepRequest(Box::default())),
        ),
        (
            "transfer_sweep_response_empty",
            frame(Payload::TransferSweepResponse(Box::default())),
        ),
    ]
}

fn transfer_max_literal_frame() -> v1::Frame {
    frame(Payload::TransferDelta(Box::new(v1::TransferDelta {
        transfer_id: (0..16).collect(),
        ops: vec![v1::TransferOp {
            op: Some(v1::transfer_op::Op::Literal(transfer_fill(0, 256 * 1024))),
        }],
        last: true,
        file_sha256: vec![0xaa; 32],
        ..Default::default()
    })))
}

fn transfer_fill(start: usize, length: usize) -> Vec<u8> {
    (start..start + length)
        .map(|index| (index % 251) as u8)
        .collect()
}

fn golden_frame(name: &str) -> Vec<u8> {
    let (_, hex) = include_str!("../../../protocol/remote-agent/v1.golden.frames")
        .lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| *key == name)
        .expect("golden frame exists");
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn large_transfer_golden(name: &str, fill_length: usize) -> Vec<u8> {
    let mut bytes = golden_frame(&format!("{name}_head"));
    bytes.extend(transfer_fill(0, fill_length));
    bytes.extend(golden_frame(&format!("{name}_tail")));
    bytes
}

#[test]
fn populated_transfer_frames_match_shared_goldens() {
    for (name, expected) in fixtures() {
        let golden = golden_frame(name);
        assert_eq!(
            encode_frame(&expected, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            golden,
            "{name}"
        );
        assert_eq!(
            decode_frame(&golden, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            expected,
            "{name}"
        );
    }
}

#[test]
fn maximum_transfer_literal_frame_matches_shared_golden() {
    let frame = transfer_max_literal_frame();
    let golden = large_transfer_golden("transfer_delta_max_literal", 256 * 1024 - 12);
    let encoded = encode_frame(&frame, DEFAULT_MAX_FRAME_BYTES).unwrap();
    assert_eq!(encoded, golden);
    assert_eq!(
        decode_frame(&golden, DEFAULT_MAX_FRAME_BYTES).unwrap(),
        frame
    );
    assert!(golden.len() < DEFAULT_MAX_FRAME_BYTES);
}

#[test]
fn empty_transfer_frames_match_shared_goldens() {
    for (name, expected) in empty_fixtures() {
        let golden = golden_frame(name);
        assert_eq!(
            encode_frame(&expected, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            golden,
            "{name}"
        );
        assert_eq!(
            decode_frame(&golden, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            expected,
            "{name}"
        );
    }
}
