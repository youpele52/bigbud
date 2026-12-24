use super::*;

#[test]
fn completion_keeps_only_correlated_lifecycle_metadata() {
    assert_eq!(normalize(br#"{"hook_event_name":"Stop","session_id":"session-1","prompt_id":"prompt-2","last_assistant_message":"ignored","transcript_path":"ignored"}"#), Some(Event {kind: Kind::TurnFinished, session: "session-1".into(), prompt: Some("prompt-2".into())}));
}

#[test]
fn uncertain_and_nested_events_are_not_completions() {
    for payload in [
        r#"{"hook_event_name":"Stop","session_id":"s"}"#,
        r#"{"hook_event_name":"Stop","session_id":"s","prompt_id":"p","agent_id":"child"}"#,
        r#"{"hook_event_name":"Stop","session_id":"s","prompt_id":"p","stop_hook_active":true}"#,
        r#"{"hook_event_name":"PermissionRequest","session_id":"s","prompt_id":"p"}"#,
        r#"{"hook_event_name":"Stop","session_id":"s","prompt_id":"bad\nvalue"}"#,
        "{",
    ] {
        assert_eq!(normalize(payload.as_bytes()), None);
    }
    assert_eq!(normalize(&vec![b' '; MAX_INPUT_BYTES + 1]), None);
}

#[test]
fn failure_is_distinct_from_completion() {
    assert_eq!(
        normalize(br#"{"hook_event_name":"StopFailure","session_id":"s","prompt_id":"p"}"#)
            .map(|event| event.kind),
        Some(Kind::TurnFailed)
    );
}

#[test]
fn only_a_displayed_permission_prompt_and_tool_end_are_approval_evidence() {
    let kind = |payload: &str| normalize(payload.as_bytes()).map(|event| event.kind);
    assert_eq!(
        kind(
            r#"{"hook_event_name":"Notification","notification_type":"permission_prompt","session_id":"s","prompt_id":"p","message":"ignored"}"#
        ),
        Some(Kind::ApprovalShown)
    );
    for payload in [
        r#"{"hook_event_name":"Notification","notification_type":"idle_prompt","session_id":"s","prompt_id":"p"}"#,
        r#"{"hook_event_name":"Notification","notification_type":"permission_prompt","session_id":"s"}"#,
        r#"{"hook_event_name":"PostToolUse","session_id":"s","prompt_id":"p","agent_id":"child"}"#,
    ] {
        assert_eq!(kind(payload), None);
    }
    for name in ["PostToolUse", "PostToolUseFailure"] {
        let payload = format!(
            r#"{{"hook_event_name":"{name}","session_id":"s","prompt_id":"p","tool_response":"ignored"}}"#
        );
        assert_eq!(kind(&payload), Some(Kind::ToolDone));
    }
}

#[test]
fn question_requires_display_and_is_cleared_only_by_its_own_result_or_interrupt() {
    use super::super::terminal_hook_correlation::{Correlated, Correlation};
    let mut state = Correlation::default();
    let mut apply = |name: &str, tool: &str, prompt: &str| {
        let payload = serde_json::json!({"hook_event_name":name, "session_id":"s", "prompt_id":prompt,
            "tool_name":tool, "notification_type":"permission_prompt", "reason":"permission_denied"});
        state.accept(normalize(payload.to_string().as_bytes())?)
    };
    apply("SessionStart", "", "");
    apply("UserPromptSubmit", "", "p");
    assert_eq!(apply("PermissionRequest", "AskUserQuestion", "p"), None);
    assert_eq!(apply("Notification", "", "other"), None);
    assert_eq!(
        apply("Notification", "", "p"),
        Some(Correlated::QuestionRequested(1, 1))
    );
    assert_eq!(apply("PostToolUse", "Bash", "p"), None);
    assert_eq!(
        apply("PostToolUse", "AskUserQuestion", "p"),
        Some(Correlated::QuestionResolved(1, 1))
    );
    assert_eq!(apply("PermissionRequest", "Bash", "p"), None);
    assert_eq!(
        apply("Notification", "", "p"),
        Some(Correlated::ApprovalRequested(1, 2))
    );
    assert_eq!(apply("Interrupt", "", "other"), None);
    assert_eq!(
        apply("Interrupt", "", "p"),
        Some(Correlated::Interrupted(1))
    );
    assert_eq!(apply("Stop", "", "p"), None);
    apply("UserPromptSubmit", "", "next");
    apply("PermissionRequest", "AskUserQuestion", "next");
    apply("PermissionRequest", "Bash", "next");
    assert_eq!(apply("Notification", "", "next"), None);
    apply("UserPromptSubmit", "", "fresh");
    apply("PermissionRequest", "AskUserQuestion", "fresh");
    assert_eq!(
        apply("Notification", "", "fresh"),
        Some(Correlated::QuestionRequested(3, 3))
    );
    assert_eq!(
        apply("Interrupt", "", "fresh"),
        Some(Correlated::Interrupted(3))
    );
}
