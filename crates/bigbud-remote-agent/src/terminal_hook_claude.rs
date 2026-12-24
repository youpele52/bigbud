//! Allowlisted facts at the hook producer edge. This module is not used by the workspace decoder.
use serde_json::Value;

const MAX_INPUT_BYTES: usize = 256 * 1024;
const MAX_ID_BYTES: usize = 128;

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    SessionStart,
    TurnStart,
    TurnFinished,
    TurnFailed,
    /// A permission dialog proven displayed by `Notification`/`permission_prompt`.
    ApprovalShown,
    // Claude labels a request before display, but its eventual notification omits the tool.
    ClaudeQuestionCandidate,
    ClaudeApprovalCandidate,
    QuestionShown,
    QuestionDone,
    /// A tool of the same prompt finished, so a displayed dialog was answered with allow.
    ToolDone,
    /// The provider reported the turn was interrupted.
    TurnInterrupted,
    SessionEnd,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct Event {
    pub(crate) kind: Kind,
    pub(crate) session: String,
    pub(crate) prompt: Option<String>,
}

pub(crate) fn normalize(input: &[u8]) -> Option<Event> {
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    let payload: Value = serde_json::from_slice(input).ok()?;
    let fields = payload.as_object()?;
    if fields.get("agent_id").is_some_and(|id| !id.is_null()) {
        return None;
    }
    let kind = match fields.get("hook_event_name")?.as_str()? {
        "SessionStart" => Kind::SessionStart,
        "UserPromptSubmit" => Kind::TurnStart,
        "Stop" if fields.get("stop_hook_active").and_then(Value::as_bool) != Some(true) => {
            Kind::TurnFinished
        }
        "StopFailure" => Kind::TurnFailed,
        "Interrupt"
            if matches!(
                fields.get("reason")?.as_str()?,
                "permission_denied" | "stop" | "rewind" | "other"
            ) =>
        {
            Kind::TurnInterrupted
        }
        "PermissionRequest" => match fields.get("tool_name")?.as_str()? {
            "AskUserQuestion" => Kind::ClaudeQuestionCandidate,
            "" => return None,
            _ => Kind::ClaudeApprovalCandidate,
        },
        "Notification"
            if fields.get("notification_type").and_then(Value::as_str)
                == Some("permission_prompt") =>
        {
            Kind::ApprovalShown
        }
        "PostToolUse" | "PostToolUseFailure"
            if fields.get("tool_name").and_then(Value::as_str) == Some("AskUserQuestion") =>
        {
            Kind::QuestionDone
        }
        "PostToolUse" | "PostToolUseFailure" => Kind::ToolDone,
        "SessionEnd" => Kind::SessionEnd,
        _ => return None,
    };
    let session = id(fields.get("session_id")?)?.to_owned();
    let prompt = match kind {
        Kind::TurnStart
        | Kind::TurnFinished
        | Kind::TurnFailed
        | Kind::ClaudeQuestionCandidate
        | Kind::ClaudeApprovalCandidate
        | Kind::QuestionShown
        | Kind::QuestionDone
        | Kind::ApprovalShown
        | Kind::ToolDone
        | Kind::TurnInterrupted => Some(id(fields.get("prompt_id")?)?.to_owned()),
        Kind::SessionStart | Kind::SessionEnd => None,
    };
    Some(Event {
        kind,
        session,
        prompt,
    })
}

pub(crate) fn id(value: &Value) -> Option<&str> {
    let value = value.as_str()?;
    (!value.is_empty()
        && value.len() <= MAX_ID_BYTES
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some(value)
}

#[cfg(test)]
#[path = "terminal_hook_claude.tests.rs"]
mod tests;
