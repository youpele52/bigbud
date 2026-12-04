use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use super::test_helpers::hello;
use super::*;

#[test]
fn rejects_a_clock_before_unix_epoch() {
    assert!(matches!(
        session_epoch(UNIX_EPOCH - Duration::from_secs(1)),
        Err(SessionError::ClockBeforeUnixEpoch(_))
    ));
}

#[test]
fn negotiates_a_compatible_hello() {
    let mut session = AgentSession::new().unwrap();
    let response = session.handle(hello()).unwrap();
    let Some(v1::frame::Payload::AgentHello(agent)) = response.payload else {
        panic!("expected agent hello");
    };
    assert_eq!(agent.protocol_major, PROTOCOL_MAJOR);
    assert_eq!(agent.protocol_minor, PROTOCOL_MINOR);
    assert_eq!(agent.capabilities[0].name, "diagnostic");
}

#[test]
fn transfer_capability_matches_dispatch_on_this_platform() {
    let mut session = AgentSession::with_epoch("transfer-capability");
    let Some(v1::frame::Payload::AgentHello(agent)) = session.handle(hello()).unwrap().payload
    else {
        panic!("expected agent hello");
    };
    assert_eq!(
        agent
            .capabilities
            .iter()
            .any(|c| c.name == "transfer.delta" && c.major == 1),
        cfg!(unix)
    );
    let result = session.handle(v1::Frame {
        payload: Some(v1::frame::Payload::TransferStatusRequest(Box::default())),
    });
    if cfg!(unix) {
        assert!(matches!(
            result.unwrap().payload,
            Some(v1::frame::Payload::TransferStatusResponse(_))
        ));
    } else {
        assert!(matches!(result, Err(SessionError::UnexpectedMessage)));
    }
}

#[test]
fn rejects_conflicting_operation_digests() {
    let mut session = AgentSession::new().unwrap();
    session.handle(hello()).unwrap();
    let request = |digest: &[u8]| v1::Frame {
        payload: Some(v1::frame::Payload::DiagnosticRequest(
            v1::DiagnosticRequest {
                request_id: "request-1".to_owned(),
                operation_id: "operation-1".to_owned(),
                request_digest: digest.to_vec(),
                workspace_handle: "workspace-1".to_owned(),
                deadline_unix_ms: 1,
                kind: "diagnostic".to_owned(),
            },
        )),
    };

    session.handle(request(b"one")).unwrap();
    let error = session.handle(request(b"two")).unwrap_err();
    assert!(matches!(error, SessionError::OperationIdConflict));
}

#[test]
fn rejects_environment_values_outside_the_agent_allowlist() {
    let result = process_environment_from_entries(&[v1::ProcessEnvironment {
        name: "AWS_SECRET_ACCESS_KEY".to_owned(),
        value: "should-not-forward".to_owned(),
    }]);
    assert!(
        matches!(result, Err(SessionError::Process(message)) if message.contains("not permitted"))
    );
}

#[test]
fn rejects_protected_remote_identity_environment_overrides() {
    for name in ["HOME", "PATH", "XDG_CONFIG_HOME", "SSH_AUTH_SOCK"] {
        let result = process_environment_from_entries(&[v1::ProcessEnvironment {
            name: name.to_owned(),
            value: "untrusted".to_owned(),
        }]);
        assert!(
            matches!(result, Err(SessionError::Process(message)) if message.contains("not permitted"))
        );
    }
}

#[test]
fn accepts_explicit_git_identity_environment() {
    let result = process_environment_from_entries(&[
        v1::ProcessEnvironment {
            name: "GIT_AUTHOR_NAME".to_owned(),
            value: "Remote Author".to_owned(),
        },
        v1::ProcessEnvironment {
            name: "GIT_COMMITTER_EMAIL".to_owned(),
            value: "committer@example.com".to_owned(),
        },
    ])
    .unwrap();
    assert_eq!(
        result,
        vec![
            ("GIT_AUTHOR_NAME".to_owned(), "Remote Author".to_owned()),
            (
                "GIT_COMMITTER_EMAIL".to_owned(),
                "committer@example.com".to_owned()
            ),
        ]
    );
}

#[test]
fn accepts_bounded_git_configuration_environment() {
    let result = process_environment_from_entries(&[
        v1::ProcessEnvironment {
            name: "GIT_CONFIG".to_owned(),
            value: "/remote/config".to_owned(),
        },
        v1::ProcessEnvironment {
            name: "GIT_ASKPASS".to_owned(),
            value: "/remote/askpass".to_owned(),
        },
        v1::ProcessEnvironment {
            name: "GIT_SSH_COMMAND".to_owned(),
            value: "ssh -o BatchMode=yes".to_owned(),
        },
        v1::ProcessEnvironment {
            name: "GIT_CONFIG_COUNT".to_owned(),
            value: "1".to_owned(),
        },
    ])
    .unwrap();
    assert_eq!(result.len(), 4);
}

#[test]
fn accepts_terminal_locale_environment_without_identity_overrides() {
    let result = process_environment_from_entries(&[
        v1::ProcessEnvironment {
            name: "COLORTERM".to_owned(),
            value: "truecolor".to_owned(),
        },
        v1::ProcessEnvironment {
            name: "LC_MESSAGES".to_owned(),
            value: "en_US.UTF-8".to_owned(),
        },
    ])
    .unwrap();
    assert_eq!(result[0].0, "COLORTERM");
    assert_eq!(result[1].0, "LC_MESSAGES");
}

#[test]
fn exposes_explicit_terminal_cancellation_result() {
    let mut session = AgentSession::new().unwrap();
    session.handle(hello()).unwrap();
    let response = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::CancelRequest(v1::CancelRequest {
                request_id: "request-2".to_owned(),
                operation_id: "operation-1".to_owned(),
            })),
        })
        .unwrap();
    let Some(v1::frame::Payload::CancelResponse(cancel)) = response.payload else {
        panic!("expected cancel response");
    };
    assert!(!cancel.cancelled);
    assert!(cancel.terminal);
}

#[test]
fn opens_a_root_and_reads_through_the_bounded_workspace_protocol() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("bigbud-agent-session-{suffix}"));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("hello.txt"), "hello remote").unwrap();

    let mut session = AgentSession::new().unwrap();
    session.handle(hello()).unwrap();
    let opened = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                v1::WorkspaceOpenRequest {
                    request_id: "open-1".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: root.to_string_lossy().into_owned(),
                },
            )),
        })
        .unwrap();
    let Some(v1::frame::Payload::WorkspaceOpenResponse(opened)) = opened.payload else {
        panic!("expected workspace open response");
    };
    assert!(opened.accepted);

    let response = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::ReadFileRequest(v1::ReadFileRequest {
                request_id: "read-1".to_owned(),
                operation_id: "operation-1".to_owned(),
                request_digest: vec![1],
                workspace_handle: "workspace-1".to_owned(),
                path: "hello.txt".to_owned(),
                offset: 0,
                max_bytes: 5,
                read_lease: String::new(),
                release_lease: false,
                path_bytes: Vec::new(),
            })),
        })
        .unwrap();
    let Some(v1::frame::Payload::ReadFileResponse(response)) = response.payload else {
        panic!("expected read response");
    };
    assert_eq!(response.bytes, b"hello");
    assert!(response.truncated);
    // A whole-file read reports the host-side write check (E4a).
    assert_eq!(response.file_writable, Some(true));
    assert_eq!(response.folder_writable, Some(true));

    let write = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::WriteFileRequest(v1::WriteFileRequest {
                request_id: "write-1".to_owned(),
                operation_id: "write-operation-1".to_owned(),
                request_digest: vec![2],
                workspace_handle: "workspace-1".to_owned(),
                path: "nested/updated.txt".to_owned(),
                bytes: b"updated".to_vec(),
                expected_sha256: String::new(),
                create_only: false,
            })),
        })
        .unwrap();
    let Some(v1::frame::Payload::WriteFileResponse(write)) = write.payload else {
        panic!("expected write response");
    };
    assert_eq!(write.written_bytes, 7);
    assert_eq!(
        fs::read(root.join("nested/updated.txt")).unwrap(),
        b"updated"
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn retryable_workspace_reads_do_not_exhaust_retained_mutation_slots() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("bigbud-agent-read-limit-{suffix}"));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("hello.txt"), "hello remote").unwrap();

    let mut session = AgentSession::new().unwrap();
    session.handle(hello()).unwrap();
    session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                v1::WorkspaceOpenRequest {
                    request_id: "open-1".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: root.to_string_lossy().into_owned(),
                },
            )),
        })
        .unwrap();

    for index in 0..=MAX_ACCEPTED_OPERATIONS {
        let response = session
            .handle(v1::Frame {
                payload: Some(v1::frame::Payload::ReadFileRequest(v1::ReadFileRequest {
                    request_id: format!("read-{index}"),
                    operation_id: format!("read-operation-{index}"),
                    request_digest: index.to_le_bytes().to_vec(),
                    workspace_handle: "workspace-1".to_owned(),
                    path: "hello.txt".to_owned(),
                    offset: 0,
                    max_bytes: 5,
                    read_lease: String::new(),
                    release_lease: false,
                    path_bytes: Vec::new(),
                })),
            })
            .unwrap();
        assert!(matches!(
            response.payload,
            Some(v1::frame::Payload::ReadFileResponse(_))
        ));
    }

    let _ = fs::remove_dir_all(root);
}

#[test]
fn rejected_process_concurrency_is_not_persisted_to_the_journal() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("bigbud-agent-capacity-{suffix}"));
    let workspace = root.join("workspace");
    let journal_path = root.join("operations.journal");
    fs::create_dir_all(&workspace).unwrap();

    let mut session = AgentSession::with_epoch_and_journal("epoch-1", &journal_path).unwrap();
    session.handle(hello()).unwrap();
    session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                v1::WorkspaceOpenRequest {
                    request_id: "open-1".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: workspace.to_string_lossy().into_owned(),
                },
            )),
        })
        .unwrap();

    let request = |index: usize| v1::ProcessRequest {
        request_id: format!("process-{index}"),
        operation_id: format!("operation-{index}"),
        request_digest: index.to_le_bytes().to_vec(),
        workspace_handle: "workspace-1".to_owned(),
        command: "true".to_owned(),
        args: Vec::new(),
        timeout_ms: 1_000,
        max_output_bytes: 1_024,
        environment: Vec::new(),
        stdin: Vec::new(),
    };
    for index in 0..MAX_CONCURRENT_PROCESS_OPERATIONS {
        session.prepare_process_request(request(index)).unwrap();
    }
    assert!(matches!(
        session.prepare_process_request(request(MAX_CONCURRENT_PROCESS_OPERATIONS)),
        Err(SessionError::ResourceLimit(message)) if message.contains("concurrent process")
    ));
    drop(session);

    AgentSession::with_epoch_and_journal("epoch-2", &journal_path).unwrap();
    let _ = fs::remove_dir_all(root);
}
