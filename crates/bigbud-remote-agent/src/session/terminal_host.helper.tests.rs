use super::*;
use terminal_host::helper_handle;
use v1::frame::Payload;

fn frame(payload: Payload) -> v1::Frame {
    v1::Frame {
        payload: Some(payload),
    }
}

#[test]
fn helper_ids_must_round_trip_through_inventory_and_detach() {
    let allowed = |pty_id: String| {
        terminal_host::helper_create_allowed(&v1::PtyCreateRequest {
            pty_id,
            lifecycle_managed: true,
            request_digest: vec![1; 32],
            ..Default::default()
        })
    };
    assert!(allowed("x".repeat(256)));
    for id in [
        "x".repeat(257),
        "bad\nname".into(),
        "界".into(),
        "\u{7f}".into(),
    ] {
        assert!(!allowed(id));
    }
}

#[test]
fn handshake_is_connection_scoped_and_offloaded_requests_are_denied() {
    let hello = test_helpers::hello();
    assert!(HostLifecycle::helper_allows(&hello, true));
    assert!(!HostLifecycle::helper_allows(&hello, false));
    assert!(!HostLifecycle::helper_allows(&v1::Frame::default(), false));
    for payload in [
        Payload::ProcessRequest(Default::default()),
        Payload::WorkspaceSearchRequest(Default::default()),
        Payload::ReadFileRequest(Default::default()),
        Payload::WriteFileRequest(Default::default()),
        Payload::SupervisorShutdownRequest(Default::default()),
        Payload::PtyCloseAllRequest(Default::default()),
        Payload::HostPolicyUpdateRequest(Default::default()),
        Payload::TransferOpenRequest(Default::default()),
        Payload::TerminalHostRetireSshSpawnRequest(Default::default()),
    ] {
        assert!(!HostLifecycle::helper_allows(&frame(payload), false));
    }
    for payload in [
        Payload::PtyAttachRequest(Default::default()),
        Payload::PtyDetachRequest(Default::default()),
        Payload::PtyInput(Default::default()),
        Payload::PtyInputReconcileRequest(Default::default()),
        Payload::PtyOutputAck(Default::default()),
        Payload::PtyResizeRequest(Default::default()),
        Payload::PtySignalRequest(Default::default()),
        Payload::PtyCloseRequest(Default::default()),
        Payload::PtyListRequest(Default::default()),
        Payload::PtyScreenSnapshotRequest(Default::default()),
        Payload::PtyViewStateRequest(Default::default()),
        Payload::PtyKeepOpenRequest(Default::default()),
        Payload::HostNoticeReplayRequest(Default::default()),
    ] {
        let request = frame(payload);
        assert!(!HostLifecycle::helper_allows(&request, true));
        assert!(HostLifecycle::helper_allows(&request, false));
    }
}

#[test]
fn restricted_hello_and_fixed_keep_policy() {
    let root = scratch();
    let mut session = AgentSession::new().unwrap();
    session.enable_terminal_helper(&root);
    let host = session.terminal_host().unwrap();
    assert!(host.terminal_helper());
    assert!(!host.local_desktop_host());
    let _ignored = host.apply_policy(None);
    assert_eq!(host.policy().orphan_ms, 0);
    assert!(host.policy().lifecycle_enabled);
    let Some(Payload::AgentHello(hello)) = session.handle(test_helpers::hello()).unwrap().payload
    else {
        panic!("expected hello")
    };
    assert!(!hello.agent_epoch.is_empty());
    assert_eq!(
        hello
            .capabilities
            .iter()
            .map(|cap| (cap.name.as_str(), cap.major, cap.minor))
            .collect::<Vec<_>>(),
        [
            ("terminal.workspace-bind", 1, 0),
            ("terminal.pty", 1, 0),
            ("terminal.pty-inventory", 1, 0),
            ("terminal.screen", 1, 0),
            ("terminal.query-responder", 1, 0),
            ("terminal.pty-input-reconcile", 1, 0),
        ]
    );
    assert!(matches!(
        session.handle(frame(Payload::HostPolicyUpdateRequest(Default::default()))),
        Err(SessionError::UnexpectedMessage)
    ));
    std::fs::remove_dir_all(root).unwrap();
}

fn bind(session: &mut AgentSession, handle: &str, path: &str) -> bool {
    let request = frame(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
        request_id: "open".into(),
        workspace_handle: handle.into(),
        root: path.into(),
    }));
    let Some(Payload::WorkspaceOpenResponse(response)) = session.handle(request).unwrap().payload
    else {
        panic!("expected workspace response")
    };
    response.accepted
}

#[test]
fn exact_binding_managed_create_and_denied_eviction_preserve_first_shell() {
    assert_eq!(
        helper_handle("/tmp/project"),
        "terminal-root-75ccb7a6043b02d374777c6fb30c5ecb"
    );
    let root = scratch().canonicalize().unwrap();
    let mut session = AgentSession::new().unwrap();
    session.enable_terminal_helper(&root.join("state"));
    session.handle(test_helpers::hello()).unwrap();
    let path = root.to_str().unwrap();
    let handle = helper_handle(path);
    for alias in [".".to_owned(), format!("{path}/."), format!("{path}/")] {
        assert!(!bind(&mut session, &helper_handle(&alias), &alias));
    }
    assert!(!bind(&mut session, &handle, "/"));
    assert!(bind(&mut session, &handle, path));
    let request = v1::PtyCreateRequest {
        request_id: "create".into(),
        pty_id: "helper-first".into(),
        request_digest: vec![1; 32],
        workspace_handle: handle.clone(),
        lifecycle_managed: true,
        shell: "/bin/sh".into(),
        args: vec!["-c".into(), "read answer; exit 7".into()],
        cols: 80,
        rows: 24,
        ..Default::default()
    };
    assert!(HostLifecycle::helper_allows(
        &frame(Payload::PtyCreateRequest(request.clone())),
        false
    ));
    let (_, job) = session.prepare_pty_create(request.clone()).unwrap();
    let job = job.unwrap();
    let mut second = request.clone();
    second.pty_id = "helper-second".into();
    for invalid in [
        v1::PtyCreateRequest {
            evict_pty_id: request.pty_id.clone(),
            ..second.clone()
        },
        v1::PtyCreateRequest {
            local_launch: true,
            ..second.clone()
        },
        v1::PtyCreateRequest {
            agent_hooks: Some(Default::default()),
            ..second.clone()
        },
        v1::PtyCreateRequest {
            shell_integration: Some(Default::default()),
            ..second.clone()
        },
        v1::PtyCreateRequest {
            lifecycle_managed: false,
            ..second.clone()
        },
        v1::PtyCreateRequest {
            pty_id: String::new(),
            ..second.clone()
        },
        v1::PtyCreateRequest {
            spool: true,
            ..second.clone()
        },
        v1::PtyCreateRequest {
            request_digest: vec![0; 31],
            ..second
        },
    ] {
        assert!(!HostLifecycle::helper_allows(
            &frame(Payload::PtyCreateRequest(invalid.clone())),
            false
        ));
        assert!(matches!(
            session.prepare_pty_create(invalid),
            Err(SessionError::UnexpectedMessage)
        ));
    }
    assert!(!bind(&mut session, &handle, "/"));
    assert!(bind(&mut session, &handle, path));
    assert_eq!(session.live_pty_count(), 1);
    assert!(!job.handle.child_reaped());
    Pane {
        id: request.pty_id,
        job,
    }
    .finish();
    std::fs::remove_dir_all(root).unwrap();
}
