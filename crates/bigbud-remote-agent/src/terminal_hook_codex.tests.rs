use super::*;

#[test]
fn hooks_keep_only_turn_scoped_lifecycle() {
    let kind = |payload: &str| normalize_hook(payload.as_bytes()).map(|event| event.kind);
    assert_eq!(
        normalize_hook(br#"{"hook_event_name":"UserPromptSubmit","session_id":"thr_1","turn_id":"t1","prompt":"secret","cwd":"/x"}"#),
        Some(Event { kind: Kind::TurnStart, session: "thr_1".into(), prompt: Some("t1".into()) })
    );
    assert_eq!(
        kind(r#"{"hook_event_name":"Stop","session_id":"s","turn_id":"t"}"#),
        Some(Kind::TurnFinished)
    );
    assert_eq!(
        kind(r#"{"hook_event_name":"Interrupt","session_id":"s","turn_id":"t"}"#),
        Some(Kind::TurnInterrupted)
    );
    assert_eq!(
        kind(r#"{"hook_event_name":"SessionStart","session_id":"s","source":"resume"}"#),
        Some(Kind::SessionStart)
    );
    assert_eq!(
        kind(r#"{"hook_event_name":"SessionEnd","session_id":"s","reason":"other"}"#),
        Some(Kind::SessionEnd)
    );
    for payload in [
        r#"{"hook_event_name":"Stop","session_id":"s","turn_id":"t","stop_hook_active":true}"#,
        r#"{"hook_event_name":"PermissionRequest","session_id":"s","turn_id":"t"}"#,
        r#"{"hook_event_name":"Stop","session_id":"s"}"#,
        r#"{"hook_event_name":"Stop","session_id":"s","turn_id":"bad id"}"#,
        "[]",
    ] {
        assert_eq!(kind(payload), None, "{payload}");
    }
}

#[test]
fn notify_reports_only_turn_completion() {
    assert_eq!(
        normalize_notify(br#"{"type":"agent-turn-complete","thread-id":"thr_1","turn-id":"t9","input-messages":["secret"],"last-assistant-message":"secret"}"#),
        Some(Event { kind: Kind::TurnFinished, session: "thr_1".into(), prompt: Some("t9".into()) })
    );
    assert_eq!(
        normalize_notify(br#"{"type":"other","thread-id":"a","turn-id":"b"}"#),
        None
    );
    assert_eq!(
        normalize_notify(br#"{"type":"agent-turn-complete","thread-id":"a"}"#),
        None
    );
}
