#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::panic_in_result_fn
)]

use std::fs;

use super::test_helpers::hello;
use super::*;
use crate::workspace::content_sha256;

fn open_session(root: &std::path::Path) -> (AgentSession, v1::AgentHello) {
    let mut session = AgentSession::new().unwrap();
    let Some(v1::frame::Payload::AgentHello(agent_hello)) =
        session.handle(hello()).unwrap().payload
    else {
        panic!("expected agent hello");
    };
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
    (session, agent_hello)
}

/// A fresh directory removed when dropped.
struct Root(std::path::PathBuf);

impl Root {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("bigbud-agent-patch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn step(
    session: &mut AgentSession,
    request: v1::WritePatchRequest,
) -> Result<v1::WritePatchResponse, SessionError> {
    let frame = session.handle(v1::Frame {
        payload: Some(v1::frame::Payload::WritePatchRequest(Box::new(request))),
    })?;
    let Some(v1::frame::Payload::WritePatchResponse(response)) = frame.payload else {
        panic!("expected a patch response");
    };
    Ok(*response)
}

fn binding(step: u32, upload_id: &str) -> v1::WritePatchRequest {
    v1::WritePatchRequest {
        request_id: format!("patch-{step}"),
        operation_id: "save-1".to_owned(),
        workspace_handle: "workspace-1".to_owned(),
        path: "notes.txt".to_owned(),
        step,
        upload_id: upload_id.to_owned(),
        base_sha256: content_sha256(b"hello world\n"),
        base_size: 12,
        result_sha256: content_sha256(b"hello there world\n"),
        result_size: 18,
        edits: vec![v1::WritePatchEdit {
            offset: 6,
            delete_length: 0,
            insert_length: 6,
        }],
        ..Default::default()
    }
}

#[test]
fn the_agent_advertises_patch_saves_and_runs_a_whole_save_through_frames() {
    let root = Root::new("frames");
    fs::write(root.path().join("notes.txt"), b"hello world\n").unwrap();
    let (mut session, hello) = open_session(root.path());
    assert!(
        hello
            .capabilities
            .iter()
            .any(|capability| capability.name == "workspace.write-patch" && capability.major == 1)
    );
    let begun = step(&mut session, binding(1, "")).unwrap();
    assert_eq!((begun.error_code.as_str(), begun.state), ("", 1));
    let id = begun.upload_id;
    assert_eq!(id.len(), 32);
    let gap = step(
        &mut session,
        v1::WritePatchRequest {
            offset: 3,
            data: b"x".to_vec(),
            ..binding(2, &id)
        },
    )
    .unwrap();
    assert_eq!(
        (gap.error_code.as_str(), gap.received),
        ("UPLOAD_OUT_OF_ORDER", 0)
    );
    let part = step(
        &mut session,
        v1::WritePatchRequest {
            data: b"there ".to_vec(),
            ..binding(2, &id)
        },
    )
    .unwrap();
    assert_eq!(part.received, 6);
    let composed = step(&mut session, binding(3, &id)).unwrap();
    assert_eq!((composed.state, composed.composed), (3, 18));
    let committed = step(&mut session, binding(4, &id)).unwrap();
    assert_eq!(committed.state, 4);
    assert_eq!(
        committed.result_sha256,
        content_sha256(b"hello there world\n")
    );
    let status = step(&mut session, binding(5, &id)).unwrap();
    assert_eq!(status.state, 4);
    assert_eq!(
        fs::read(root.path().join("notes.txt")).unwrap(),
        b"hello there world\n"
    );
}

#[test]
fn errors_are_typed_and_a_conflict_carries_the_current_hash() {
    let root = Root::new("errors");
    fs::write(root.path().join("notes.txt"), b"changed!\n").unwrap();
    let (mut session, _) = open_session(root.path());
    let unknown = step(&mut session, binding(3, &"a".repeat(32))).unwrap();
    assert_eq!(unknown.error_code, "UPLOAD_UNKNOWN");
    let begun = step(&mut session, binding(1, "")).unwrap();
    step(
        &mut session,
        v1::WritePatchRequest {
            data: b"there ".to_vec(),
            ..binding(2, &begun.upload_id)
        },
    )
    .unwrap();
    let conflict = step(&mut session, binding(3, &begun.upload_id)).unwrap();
    assert_eq!(conflict.error_code, "WRITE_CONFLICT");
    assert_eq!(conflict.current_sha256, content_sha256(b"changed!\n"));
    let missing_workspace = step(
        &mut session,
        v1::WritePatchRequest {
            workspace_handle: "nope".to_owned(),
            ..binding(5, &begun.upload_id)
        },
    );
    assert!(matches!(
        missing_workspace,
        Err(SessionError::UnknownWorkspace(_))
    ));
}
