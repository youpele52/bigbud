//! Allowlisted GitHub Copilot CLI facts. Copilot reports no turn identity, so turn-scoped
//! events carry no key and the owner binds them to the single active prompt-started turn.
use super::terminal_hook_claude::{Event, Kind, id};
use serde_json::Value;

const MAX_INPUT_BYTES: usize = 256 * 1024;

/// `event` is fixed by the registered hook command, never read from the payload alone.
pub(crate) fn normalize(event: &str, input: &[u8]) -> Option<Event> {
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    let payload: Value = serde_json::from_slice(input).ok()?;
    let fields = payload.as_object()?;
    let kind = match event {
        "sessionStart" => Kind::SessionStart,
        "userPromptSubmitted" => Kind::TurnStart,
        "agentStop" if fields.get("stop_hook_active").and_then(Value::as_bool) != Some(true) => {
            Kind::TurnFinished
        }
        "notification"
            if fields.get("notification_type").and_then(Value::as_str)
                == Some("permission_prompt") =>
        {
            Kind::ApprovalShown
        }
        "postToolUse" => Kind::ToolDone,
        "errorOccurred" if fields.get("recoverable").and_then(Value::as_bool) == Some(false) => {
            Kind::TurnFailed
        }
        "sessionEnd" => Kind::SessionEnd,
        _ => return None,
    };
    Some(Event {
        kind,
        session: id(fields.get("sessionId")?)?.to_owned(),
        prompt: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ask_user_invocation_is_not_a_display_signal() {
        // Copilot 1.0.129 emits only pre/post tool events for an interactive ask_user.
        let payload =
            br#"{"sessionId":"s","toolName":"ask_user","toolArgs":{"question":"private"}}"#;
        assert_eq!(normalize("preToolUse", payload), None);
        assert_eq!(normalize("permissionRequest", payload), None);
        assert_eq!(normalize("notification", payload), None);
        assert_eq!(
            normalize("postToolUse", payload).map(|event| event.kind),
            Some(Kind::ToolDone)
        );
    }

    #[test]
    fn keeps_only_allowlisted_lifecycle_without_text() {
        let kind = |event, payload: &str| normalize(event, payload.as_bytes()).map(|e| e.kind);
        assert_eq!(
            normalize(
                "userPromptSubmitted",
                br#"{"sessionId":"s-1","prompt":"secret","cwd":"/x"}"#
            ),
            Some(Event {
                kind: Kind::TurnStart,
                session: "s-1".into(),
                prompt: None
            })
        );
        assert_eq!(
            kind("agentStop", r#"{"sessionId":"s","stopReason":"end_turn"}"#),
            Some(Kind::TurnFinished)
        );
        assert_eq!(
            kind("agentStop", r#"{"sessionId":"s","stop_hook_active":true}"#),
            None
        );
        assert_eq!(
            kind(
                "notification",
                r#"{"sessionId":"s","notification_type":"permission_prompt","message":"x"}"#
            ),
            Some(Kind::ApprovalShown)
        );
        assert_eq!(
            kind(
                "notification",
                r#"{"sessionId":"s","notification_type":"agent_idle"}"#
            ),
            None
        );
        assert_eq!(
            kind("errorOccurred", r#"{"sessionId":"s","recoverable":true}"#),
            None
        );
        assert_eq!(
            kind("errorOccurred", r#"{"sessionId":"s","recoverable":false}"#),
            Some(Kind::TurnFailed)
        );
        assert_eq!(kind("preToolUse", r#"{"sessionId":"s"}"#), None);
        assert_eq!(kind("sessionEnd", r#"{"sessionId":"bad id"}"#), None);
    }
}
