//! E4c patch-save frames (`workspace.write-patch` 1.0) shared with the TypeScript codec.
#![allow(clippy::unwrap_used, clippy::expect_used)]
use bigbud_protocol::{DEFAULT_MAX_FRAME_BYTES, decode_frame, encode_frame, v1};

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

fn fixtures() -> Vec<(&'static str, v1::frame::Payload)> {
    use v1::frame::Payload::{WritePatchRequest, WritePatchResponse};
    let upload_id = "0123456789abcdef".repeat(2);
    vec![
        (
            "write_patch_request_begin",
            WritePatchRequest(Box::new(v1::WritePatchRequest {
                request_id: "patch-1".to_owned(),
                operation_id: "save-1".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                path: "notes.txt".to_owned(),
                step: 1,
                base_sha256: "ab".repeat(32),
                base_size: 12,
                result_sha256: "cd".repeat(32),
                result_size: 18,
                edits: vec![v1::WritePatchEdit {
                    offset: 6,
                    delete_length: 0,
                    insert_length: 6,
                }],
                ..Default::default()
            })),
        ),
        (
            "write_patch_request_part",
            WritePatchRequest(Box::new(v1::WritePatchRequest {
                request_id: "patch-2".to_owned(),
                operation_id: "save-1".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                path: "notes.txt".to_owned(),
                step: 2,
                upload_id: upload_id.clone(),
                offset: 1_048_576,
                data: b"there ".to_vec(),
                ..Default::default()
            })),
        ),
        (
            "write_patch_response_committed",
            WritePatchResponse(Box::new(v1::WritePatchResponse {
                request_id: "patch-4".to_owned(),
                operation_id: "save-1".to_owned(),
                upload_id: upload_id.clone(),
                state: 4,
                received: 6,
                composed: 18,
                result_sha256: "cd".repeat(32),
                in_place: true,
                ..Default::default()
            })),
        ),
        (
            "write_patch_response_conflict",
            WritePatchResponse(Box::new(v1::WritePatchResponse {
                request_id: "patch-3".to_owned(),
                operation_id: "save-1".to_owned(),
                upload_id,
                error_code: "WRITE_CONFLICT".to_owned(),
                error_message: "workspace file changed since it was read".to_owned(),
                current_sha256: "ef".repeat(32),
                ..Default::default()
            })),
        ),
    ]
}

#[test]
fn write_patch_frames_match_the_typescript_goldens() {
    for (name, payload) in fixtures() {
        let golden = golden_frame(name);
        let frame = v1::Frame {
            payload: Some(payload),
        };
        assert_eq!(
            encode_frame(&frame, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            golden,
            "{name}"
        );
        assert_eq!(
            decode_frame(&golden, DEFAULT_MAX_FRAME_BYTES).unwrap(),
            frame,
            "{name}"
        );
    }
}
