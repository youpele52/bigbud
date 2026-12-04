//! Allowlisted Codex facts at the hook producer edge. Prompts, messages and paths are dropped.
use super::terminal_hook_claude::{Event, Kind, id};
use serde_json::Value;

const MAX_INPUT_BYTES: usize = 256 * 1024;

/// A documented Codex command hook on stdin. `turn_id` is the turn key.
pub(crate) fn normalize_hook(input: &[u8]) -> Option<Event> {
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    let payload: Value = serde_json::from_slice(input).ok()?;
    let fields = payload.as_object()?;
    let kind = match fields.get("hook_event_name")?.as_str()? {
        "SessionStart" => Kind::SessionStart,
        "UserPromptSubmit" => Kind::TurnStart,
        "Stop" if fields.get("stop_hook_active").and_then(Value::as_bool) != Some(true) => {
            Kind::TurnFinished
        }
        "Interrupt" => Kind::TurnInterrupted,
        "SessionEnd" => Kind::SessionEnd,
        // A permission request is not proof that an approval became visible.
        _ => return None,
    };
    let session = id(fields.get("session_id")?)?.to_owned();
    let prompt = match kind {
        Kind::SessionStart | Kind::SessionEnd => None,
        _ => Some(id(fields.get("turn_id")?)?.to_owned()),
    };
    Some(Event {
        kind,
        session,
        prompt,
    })
}

/// The legacy `notify` program's single JSON argument: only `agent-turn-complete` is a fact.
pub(crate) fn normalize_notify(argument: &[u8]) -> Option<Event> {
    if argument.len() > MAX_INPUT_BYTES {
        return None;
    }
    let payload: Value = serde_json::from_slice(argument).ok()?;
    let fields = payload.as_object()?;
    if fields.get("type")?.as_str()? != "agent-turn-complete" {
        return None;
    }
    Some(Event {
        kind: Kind::TurnFinished,
        session: id(fields.get("thread-id")?)?.to_owned(),
        prompt: Some(id(fields.get("turn-id")?)?.to_owned()),
    })
}

#[cfg(test)]
#[path = "terminal_hook_codex.tests.rs"]
mod tests;
