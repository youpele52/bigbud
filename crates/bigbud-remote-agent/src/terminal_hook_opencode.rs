//! Allowlisted OpenCode facts from bigbud's owned plugin. Busy then idle is a finished turn,
//! matching managed chat; a bare idle without an observed busy turn is never a completion.
use super::terminal_hook_claude::{Event, Kind, id};
use serde_json::Value;

const MAX_INPUT_BYTES: usize = 4 * 1024;

pub(crate) fn normalize(input: &[u8]) -> Option<Event> {
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    let payload: Value = serde_json::from_slice(input).ok()?;
    let fields = payload.as_object()?;
    let text = |key: &str| fields.get(key).and_then(Value::as_str);
    let kind = match (text("type")?, text("statusType"), text("errorName")) {
        ("bind", _, _) => Kind::SessionStart,
        ("session.status", Some("busy"), _) => Kind::TurnStart,
        ("session.status", Some("idle"), _) => Kind::TurnFinished,
        ("session.error", _, Some("MessageAbortedError")) => Kind::TurnInterrupted,
        ("session.error", _, _) => Kind::TurnFailed,
        ("permission.asked", _, _) => Kind::ApprovalShown,
        ("permission.replied", _, _) => Kind::ToolDone,
        ("question.asked", _, _) => Kind::QuestionShown,
        ("question.replied" | "question.rejected", _, _) => Kind::QuestionDone,
        _ => return None,
    };
    Some(Event {
        kind,
        session: id(fields.get("sessionID")?)?.to_owned(),
        prompt: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_only_the_plugin_allowlist() {
        let kind = |payload: &str| normalize(payload.as_bytes()).map(|event| event.kind);
        assert_eq!(
            kind(r#"{"type":"bind","sessionID":"ses_1"}"#),
            Some(Kind::SessionStart)
        );
        assert_eq!(
            kind(r#"{"type":"session.status","sessionID":"s","statusType":"busy"}"#),
            Some(Kind::TurnStart)
        );
        assert_eq!(
            kind(r#"{"type":"session.status","sessionID":"s","statusType":"idle"}"#),
            Some(Kind::TurnFinished)
        );
        assert_eq!(
            kind(r#"{"type":"session.status","sessionID":"s","statusType":"retry"}"#),
            None
        );
        assert_eq!(
            kind(r#"{"type":"session.error","sessionID":"s","errorName":"MessageAbortedError"}"#),
            Some(Kind::TurnInterrupted)
        );
        assert_eq!(
            kind(r#"{"type":"session.error","sessionID":"s","errorName":"APIError"}"#),
            Some(Kind::TurnFailed)
        );
        assert_eq!(
            kind(r#"{"type":"permission.asked","sessionID":"s"}"#),
            Some(Kind::ApprovalShown)
        );
        for (name, expected) in [
            ("question.asked", Kind::QuestionShown),
            ("question.replied", Kind::QuestionDone),
            ("question.rejected", Kind::QuestionDone),
        ] {
            assert_eq!(
                kind(&format!(r#"{{"type":"{name}","sessionID":"s"}}"#)),
                Some(expected)
            );
        }
        assert_eq!(kind(r#"{"type":"message.updated","sessionID":"s"}"#), None);
        assert_eq!(kind(r#"{"type":"bind","sessionID":"bad id"}"#), None);
    }
}
