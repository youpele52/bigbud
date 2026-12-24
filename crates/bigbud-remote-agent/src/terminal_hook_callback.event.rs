//! Compact allowlisted callback metadata. Provider text is excluded by construction.
use super::terminal_hook_claude::{Event, Kind};
use std::io;
const MAX_EVENT_BYTES: usize = 3 + 128 + 128;
fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid terminal callback event",
    )
}
pub(super) fn encode_event(event: &Event) -> io::Result<Vec<u8>> {
    let mut result = Vec::with_capacity(MAX_EVENT_BYTES);
    result.push(match event.kind {
        Kind::SessionStart => 1,
        Kind::TurnStart => 2,
        Kind::TurnFinished => 3,
        Kind::TurnFailed => 4,
        Kind::SessionEnd => 5,
        Kind::ApprovalShown => 6,
        Kind::ToolDone => 7,
        Kind::TurnInterrupted => 8,
        Kind::QuestionShown => 9,
        Kind::QuestionDone => 10,
        Kind::ClaudeQuestionCandidate => 11,
        Kind::ClaudeApprovalCandidate => 12,
    });
    put_id(&mut result, &event.session)?;
    match event.prompt.as_deref() {
        Some(prompt) => put_id(&mut result, prompt)?,
        None => result.push(0),
    }
    Ok(result)
}

pub(super) fn decode_event(bytes: &[u8]) -> Option<Event> {
    let (&kind, rest) = bytes.split_first()?;
    let (session, rest) = take_id(rest)?;
    if session.is_empty() {
        return None;
    }
    let (prompt, rest) = take_id(rest)?;
    if !rest.is_empty() {
        return None;
    }
    let prompt = (!prompt.is_empty()).then_some(prompt);
    let kind = match kind {
        1 => Kind::SessionStart,
        2 => Kind::TurnStart,
        3 => Kind::TurnFinished,
        4 => Kind::TurnFailed,
        5 => Kind::SessionEnd,
        6 => Kind::ApprovalShown,
        7 => Kind::ToolDone,
        8 => Kind::TurnInterrupted,
        9 => Kind::QuestionShown,
        10 => Kind::QuestionDone,
        11 => Kind::ClaudeQuestionCandidate,
        12 => Kind::ClaudeApprovalCandidate,
        _ => return None,
    };
    // Keyless turn events are allowed for providers without turn identity (Copilot).
    if matches!(kind, Kind::SessionStart | Kind::SessionEnd) && prompt.is_some() {
        return None;
    }
    Some(Event {
        kind,
        session,
        prompt,
    })
}

fn put_id(output: &mut Vec<u8>, value: &str) -> io::Result<()> {
    let bytes = value.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 128
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-' || *byte == b'_')
    {
        return Err(invalid());
    }
    output.push(u8::try_from(bytes.len()).map_err(|_| invalid())?);
    output.extend_from_slice(bytes);
    Ok(())
}
fn take_id(bytes: &[u8]) -> Option<(String, &[u8])> {
    let (&length, rest) = bytes.split_first()?;
    if length == 0 {
        return Some((String::new(), rest));
    }
    let length = usize::from(length);
    let id = rest.get(..length)?;
    let rest = rest.get(length..)?;
    if !id
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-' || *byte == b'_')
    {
        return None;
    }
    Some((String::from_utf8(id.to_vec()).ok()?, rest))
}
