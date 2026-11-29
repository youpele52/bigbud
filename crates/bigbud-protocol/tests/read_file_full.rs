//! E4b `workspace.read-full` frames shared with the TypeScript codec
//! (`apps/server/src/remote-agent/remoteAgentProtocol.fullRead.fixtures.ts`).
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
    use v1::frame::Payload::{ReadFileRequest, ReadFileResponse};
    vec![
        (
            "read_file_request_full_read",
            ReadFileRequest(v1::ReadFileRequest {
                request_id: "read-2".to_owned(),
                operation_id: "full-read-1-1032192".to_owned(),
                request_digest: vec![7],
                workspace_handle: "workspace-1".to_owned(),
                path: "logs/big.txt".to_owned(),
                offset: 1_032_192,
                max_bytes: 1_032_192,
                read_lease: "lease-1".to_owned(),
                release_lease: false,
                path_bytes: Vec::new(),
            }),
        ),
        (
            "read_file_request_release_lease",
            ReadFileRequest(v1::ReadFileRequest {
                request_id: "read-4".to_owned(),
                operation_id: "full-read-1-release".to_owned(),
                request_digest: vec![7],
                workspace_handle: "workspace-1".to_owned(),
                path: "logs/big.txt".to_owned(),
                offset: 1,
                max_bytes: 0,
                read_lease: "lease-1".to_owned(),
                release_lease: true,
                path_bytes: Vec::new(),
            }),
        ),
        // E4d: a read by the raw bytes of a non-UTF-8 name; `path` is empty.
        (
            "read_file_request_name_bytes",
            ReadFileRequest(v1::ReadFileRequest {
                request_id: "read-5".to_owned(),
                operation_id: "full-read-2-0".to_owned(),
                request_digest: vec![7],
                workspace_handle: "workspace-1".to_owned(),
                path: String::new(),
                offset: 0,
                max_bytes: 1_032_192,
                read_lease: "lease-2".to_owned(),
                release_lease: false,
                path_bytes: b"caf\xe9.txt".to_vec(),
            }),
        ),
        (
            "read_file_response_full_read_part",
            ReadFileResponse(v1::ReadFileResponse {
                request_id: "read-1".to_owned(),
                operation_id: "full-read-1-0".to_owned(),
                terminal: true,
                bytes: b"hi".to_vec(),
                total_bytes: 1_032_196,
                truncated: true,
                // An explicitly present `false` is meaningful (E4a).
                file_writable: Some(false),
                folder_writable: Some(true),
                modified_unix_ms: Some(1_764_288_000_123),
                ..Default::default()
            }),
        ),
        (
            "read_file_response_full_read_final",
            ReadFileResponse(v1::ReadFileResponse {
                request_id: "read-2".to_owned(),
                operation_id: "full-read-1-1032192".to_owned(),
                terminal: true,
                bytes: b"!\n".to_vec(),
                total_bytes: 1_032_196,
                modified_unix_ms: Some(1_764_288_000_123),
                sha256: vec![0xab; 32],
                ..Default::default()
            }),
        ),
        (
            "read_file_response_file_changed",
            ReadFileResponse(v1::ReadFileResponse {
                request_id: "read-3".to_owned(),
                operation_id: "full-read-1-1032192".to_owned(),
                terminal: true,
                error_code: "FILE_CHANGED".to_owned(),
                error_message: "workspace file changed while it was being read".to_owned(),
                ..Default::default()
            }),
        ),
    ]
}

#[test]
fn full_read_frames_match_the_typescript_goldens() {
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
