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
            "scoped_publication_request",
            v1::frame::Payload::ScopedPublicationRequest(v1::ScopedPublicationRequest {
                request_id: "publication".into(),
                agent_epoch: "epoch".into(),
                publication_id: "a".repeat(64),
                host_id: "host".into(),
                account_id: "uid:1000".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                leaf: "file".into(),
                revision: 2,
                task_revision: 4,
                version: "b".repeat(64),
                size: 456,
                action: "publish".into(),
                handle: "c".repeat(64),
                binding_digest: "d".repeat(64),
                open_request_id: "open".into(),
            }),
        ),
        (
            "scoped_publication_response",
            v1::frame::Payload::ScopedPublicationResponse(v1::ScopedPublicationResponse {
                request_id: "publication".into(),
                publication_id: "a".repeat(64),
                status: "confirmed".into(),
                version: "b".repeat(64),
                size: 456,
            }),
        ),
        (
            "scoped_copy_open",
            v1::frame::Payload::ScopedCopyOpenRequest(v1::ScopedCopyOpenRequest {
                request_id: "open".into(),
                agent_epoch: "epoch".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                role: "read".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                leaf: "file".into(),
                leaf_identity: "1:3:4".into(),
                expected_version: "b".repeat(64),
                expected_size: 1048576,
            }),
        ),
        (
            "scoped_copy_step",
            v1::frame::Payload::ScopedCopyStepRequest(v1::ScopedCopyStepRequest {
                request_id: "step".into(),
                agent_epoch: "epoch".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                open_request_id: "open".into(),
                handle: "b".repeat(64),
                action: "read".into(),
                offset: 262144,
                limit: 262144,
                content: vec![],
                digest: "c".repeat(64),
            }),
        ),
        (
            "scoped_copy_reply",
            v1::frame::Payload::ScopedCopyResponse(v1::ScopedCopyResponse {
                request_id: "step".into(),
                binding_digest: "a".repeat(64),
                handle: "b".repeat(64),
                version: "c".repeat(64),
                size: 1048576,
                offset: 262146,
                digest: "d".repeat(64),
                content: vec![1, 2],
                ..Default::default()
            }),
        ),
        (
            "scoped_create_release",
            v1::frame::Payload::ScopedCreateReleaseRequest(v1::ScopedCreateReleaseRequest {
                request_id: "release".into(),
                stage_request_id: "stage".into(),
                agent_epoch: "epoch".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                sha256: "c".repeat(64),
                handle: "b".repeat(64),
            }),
        ),
        (
            "scoped_create_released",
            v1::frame::Payload::ScopedCreateReleaseResponse(v1::ScopedCreateReleaseResponse {
                request_id: "release".into(),
                stage_request_id: "stage".into(),
                released: true,
                error_code: String::new(),
            }),
        ),
        (
            "scoped_metadata_request",
            v1::frame::Payload::ScopedMetadataRequest(v1::ScopedMetadataRequest {
                request_id: "probe".into(),
                agent_epoch: "epoch".into(),
                host_identity: "machine-v1:fixture".into(),
                account_identity: "uid:1000".into(),
                scope: "file".into(),
                path: "/root/file".into(),
                measure: None,
            }),
        ),
        (
            "scoped_metadata_response",
            v1::frame::Payload::ScopedMetadataResponse(v1::ScopedMetadataResponse {
                request_id: "probe".into(),
                agent_epoch: "epoch".into(),
                host_identity: "machine-v1:fixture".into(),
                account_identity: "uid:1000".into(),
                platform: "linux".into(),
                scope: "file".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                leaf: "file".into(),
                leaf_identity: String::new(),
                absent: true,
                error_code: String::new(),
                measurement: None,
            }),
        ),
        (
            "scoped_list_bind",
            v1::frame::Payload::ScopedListBindRequest(v1::ScopedListBindRequest {
                request_id: "list".into(),
                agent_epoch: "epoch".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                max_entries: 256,
            }),
        ),
        (
            "scoped_list_consume",
            v1::frame::Payload::ScopedListRequest(v1::ScopedListRequest {
                request_id: "items".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                revision: 2,
            }),
        ),
        (
            "scoped_list_reply",
            v1::frame::Payload::ScopedListResponse(v1::ScopedListResponse {
                request_id: "items".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                entries: vec![v1::ScopedListEntry {
                    name: "sample".into(),
                    kind: "file".into(),
                    identity: "1:3:4".into(),
                }],
                truncated: true,
                error_code: String::new(),
            }),
        ),
        (
            "scoped_create_stage",
            v1::frame::Payload::ScopedCreateStageRequest(v1::ScopedCreateStageRequest {
                request_id: "stage".into(),
                agent_epoch: "epoch".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                leaf: "proposal".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                content: vec![1, 2],
                sha256: "c".repeat(64),
            }),
        ),
        (
            "scoped_create_publish",
            v1::frame::Payload::ScopedCreatePublishRequest(v1::ScopedCreatePublishRequest {
                request_id: "commit".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                revision: 2,
            }),
        ),
        (
            "scoped_create_reply",
            v1::frame::Payload::ScopedCreateResponse(v1::ScopedCreateResponse {
                request_id: "commit".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                sha256: "c".repeat(64),
                published: true,
                error_code: String::new(),
            }),
        ),
        (
            "scoped_bind",
            v1::frame::Payload::ScopedReadBindRequest(v1::ScopedReadBindRequest {
                request_id: "bind".into(),
                agent_epoch: "epoch".into(),
                canonical_root: "/root".into(),
                root_identity: "1:2:3".into(),
                relative_path: "file".into(),
                leaf_identity: "1:4:5".into(),
                binding_digest: "a".repeat(64),
                revision: 2,
                max_bytes: 524288,
            }),
        ),
        (
            "scoped_read",
            v1::frame::Payload::ScopedReadRequest(v1::ScopedReadRequest {
                request_id: "read".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                revision: 2,
            }),
        ),
        (
            "scoped_reply",
            v1::frame::Payload::ScopedReadResponse(v1::ScopedReadResponse {
                request_id: "read".into(),
                handle: "b".repeat(64),
                binding_digest: "a".repeat(64),
                content: vec![1, 2],
                sha256: "c".repeat(64),
                error_code: String::new(),
            }),
        ),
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
