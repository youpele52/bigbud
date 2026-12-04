use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{
    Empty, Error, ErrorCode, FileChunk, FileDigest, FileRange, FileVersion,
    WorkspaceCreateDirectory, WorkspaceDeleteEntry, WorkspaceDirectory, WorkspaceEntry,
    WorkspaceEntryMutation, WorkspaceFile, WorkspaceList, WorkspaceRead, WorkspaceWriteAbort,
    WorkspaceWriteBegin, WorkspaceWriteBinding, WorkspaceWriteChunk, WorkspaceWriteCommit,
    WorkspaceWriteStage, reply::Outcome, request::Operation, workspace_entry_mutation,
    workspace_read::Read, workspace_write_stage,
};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    for (name, relative_dir) in [
        ("proof_directory_root", ""),
        ("proof_directory_nested", "folder with space"),
    ] {
        assert_frame(
            values,
            name,
            request(Operation::WorkspaceList(WorkspaceList {
                workspace_root: "/fixture/root".into(),
                relative_dir: relative_dir.into(),
            })),
        );
    }
    assert_frame(
        values,
        "proof_directory_result",
        reply(Outcome::ProofWorkspaceDirectory(WorkspaceDirectory {
            entries: vec![
                WorkspaceEntry {
                    name: "hidden".into(),
                    directory: true,
                    name_not_utf8: false,
                },
                WorkspaceEntry {
                    name: "name\twith-tab".into(),
                    directory: false,
                    name_not_utf8: false,
                },
            ],
            truncated: true,
        })),
    );
    // E4a: set values cross TS and Rust (an explicitly present `false` is meaningful).
    assert_frame(
        values,
        "proof_directory_result_undecodable",
        reply(Outcome::ProofWorkspaceDirectory(WorkspaceDirectory {
            entries: vec![WorkspaceEntry {
                name: "caf\\xE9.txt".into(),
                directory: false,
                name_not_utf8: true,
            }],
            truncated: false,
        })),
    );
    assert_frame(
        values,
        "proof_workspace_result_host_access",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            data: b"hi".to_vec(),
            size_bytes: 2,
            truncated: false,
            sha256: None,
            file_writable: Some(false),
            preview_socket: None,
            folder_writable: Some(true),
            version: None,
        })),
    );
    // E4b full read: a 1 MiB part with the write verdict and version, and the digest.
    let version = FileVersion {
        size_bytes: 1_048_578,
        modified_unix_seconds: 1_764_288_000,
        changed_unix_seconds: 1_764_288_001,
        inode: 4242,
    };
    assert_frame(
        values,
        "proof_workspace_result_chunk",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            data: vec![0, 255],
            size_bytes: 1_048_578,
            truncated: true,
            sha256: None,
            file_writable: Some(false),
            preview_socket: None,
            folder_writable: Some(true),
            version: Some(version),
        })),
    );
    assert_frame(
        values,
        "proof_workspace_result_digest",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            data: Vec::new(),
            size_bytes: 1_048_578,
            truncated: false,
            sha256: Some(vec![0xab; 32]),
            file_writable: None,
            preview_socket: None,
            folder_writable: None,
            version: Some(version),
        })),
    );
    assert_frame(
        values,
        "preview_stream_listening",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            preview_socket: Some("/tmp/bigbud-oc1-0123456789abcdef/s".into()),
            ..Default::default()
        })),
    );
    for (name, read) in [
        (
            "preview_stream_open",
            Read::PreviewStreamOpen(vec![0x7a; 32]),
        ),
        (
            "preview_stream_close",
            Read::PreviewStreamClose(vec![0x7a; 32]),
        ),
        ("proof_workspace_preview", Read::Preview(Empty {})),
        (
            "proof_workspace_chunk",
            Read::Chunk(FileChunk { offset: 1_048_576 }),
        ),
        (
            "proof_workspace_digest",
            Read::Digest(FileDigest {
                offset: 33_554_432,
                length: 33_554_432,
            }),
        ),
        (
            "proof_workspace_range",
            Read::Range(FileRange {
                offset: 31,
                max_bytes: 2,
            }),
        ),
    ] {
        assert_frame(
            values,
            name,
            request(Operation::WorkspaceRead(WorkspaceRead {
                workspace_root: "/fixture/root".into(),
                relative_path: "data.bin".into(),
                read: Some(read),
                relative_path_bytes: Vec::new(),
            })),
        );
    }
    // E4d: the stat step, and a preview by the raw bytes of a non-UTF-8 name.
    assert_frame(
        values,
        "proof_workspace_stat",
        request(Operation::WorkspaceRead(WorkspaceRead {
            workspace_root: "/fixture/root".into(),
            relative_path: "data.bin".into(),
            read: Some(Read::Stat(Empty {})),
            relative_path_bytes: Vec::new(),
        })),
    );
    assert_frame(
        values,
        "proof_workspace_preview_name_bytes",
        request(Operation::WorkspaceRead(WorkspaceRead {
            workspace_root: "/fixture/root".into(),
            relative_path: String::new(),
            read: Some(Read::Preview(Empty {})),
            relative_path_bytes: b"caf\xe9.txt".to_vec(),
        })),
    );
    assert_frame(
        values,
        "proof_workspace_result_stat",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            data: Vec::new(),
            size_bytes: 1_048_578,
            truncated: false,
            sha256: None,
            file_writable: None,
            preview_socket: None,
            folder_writable: None,
            version: Some(version),
        })),
    );
    assert_frame(
        values,
        "proof_workspace_result",
        reply(Outcome::ProofWorkspaceFile(WorkspaceFile {
            data: vec![0, 255],
            size_bytes: 34,
            truncated: true,
            sha256: None,
            file_writable: None,
            preview_socket: None,
            folder_writable: None,
            version: None,
        })),
    );
    for (name, operation) in [
        (
            "proof_workspace_guarded_write_begin",
            Operation::WorkspaceGuardedWriteBegin(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_chunk",
            Operation::WorkspaceGuardedWriteChunk(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_commit",
            Operation::WorkspaceGuardedWriteCommit(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_abort",
            Operation::WorkspaceGuardedWriteAbort(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_apply",
            Operation::WorkspaceGuardedWriteApply(Default::default()),
        ),
        (
            "proof_workspace_create",
            Operation::WorkspaceCreate(Default::default()),
        ),
        (
            "proof_workspace_readiness",
            Operation::WorkspaceReadiness(Default::default()),
        ),
    ] {
        // Empty operands: these vectors are syntactic, not admission proofs.
        assert_frame(values, name, request(operation));
    }
    let binding = WorkspaceWriteBinding {
        operation_id: "op-1".into(),
        workspace_root: "/fixture/root".into(),
        relative_path: "a.txt".into(),
        body_bytes: Some(3),
    };
    let lease: Vec<u8> = (0..40).collect();
    for (name, operation) in [
        (
            "proof_workspace_create_directory",
            Operation::WorkspaceCreateDirectory(WorkspaceCreateDirectory {
                workspace_root: "/fixture/root".into(),
                relative_path: "new folder".into(),
                transfer_stage: false,
            }),
        ),
        (
            "proof_workspace_delete_entry",
            Operation::WorkspaceDeleteEntry(WorkspaceDeleteEntry {
                workspace_root: "/fixture/root".into(),
                relative_path: "old.txt".into(),
                expected_directory: true,
                transfer_stage: false,
            }),
        ),
        (
            "proof_workspace_write_begin",
            Operation::WorkspaceWriteBegin(WorkspaceWriteBegin {
                binding: Some(binding.clone()),
            }),
        ),
        (
            "proof_workspace_write_chunk",
            Operation::WorkspaceWriteChunk(WorkspaceWriteChunk {
                binding: Some(binding.clone()),
                lease: lease.clone(),
                offset: 0,
                data: b"abc".to_vec(),
            }),
        ),
        (
            "proof_workspace_write_commit",
            Operation::WorkspaceWriteCommit(WorkspaceWriteCommit {
                binding: Some(binding.clone()),
                lease: lease.clone(),
            }),
        ),
        (
            "proof_workspace_write_abort",
            Operation::WorkspaceWriteAbort(WorkspaceWriteAbort {
                binding: Some(binding),
                lease: lease.clone(),
            }),
        ),
    ] {
        assert_frame(values, name, request(operation));
    }
    for (name, outcome) in [
        (
            "proof_workspace_readiness_result",
            Outcome::ProofWorkspaceReadiness(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_stage",
            Outcome::ProofWorkspaceGuardedWriteStage(Default::default()),
        ),
        (
            "proof_workspace_guarded_write_result",
            Outcome::ProofWorkspaceGuardedWriteResult(Default::default()),
        ),
        (
            "proof_workspace_create_result",
            Outcome::ProofWorkspaceCreateResult(Default::default()),
        ),
        (
            "proof_workspace_entry_mutation",
            Outcome::ProofWorkspaceEntryMutation(WorkspaceEntryMutation {
                outcome: Some(workspace_entry_mutation::Outcome::Created(Empty {})),
            }),
        ),
        (
            "proof_workspace_write_stage",
            Outcome::ProofWorkspaceWriteStage(WorkspaceWriteStage {
                outcome: Some(workspace_write_stage::Outcome::Begun(lease)),
            }),
        ),
    ] {
        assert_frame(values, name, reply(outcome));
    }
    for (name, code) in [
        (
            "error_workspace_path_denied",
            ErrorCode::WorkspacePathDenied,
        ),
        (
            "error_workspace_read_failed",
            ErrorCode::WorkspaceReadFailed,
        ),
        (
            "error_workspace_file_too_large",
            ErrorCode::WorkspaceFileTooLarge,
        ),
    ] {
        assert_frame(
            values,
            name,
            reply(Outcome::Error(Error {
                code: code.into(),
                jump_failure: None,
            })),
        );
    }
}
