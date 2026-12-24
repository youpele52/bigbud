use super::validation::{optional_string, string_field};
use super::{CommandError, Service, session};
use serde_json::Value;

pub(super) fn control(
    service: &mut Service,
    value: &Value,
    cancel: bool,
) -> Result<(), CommandError> {
    let id = string_field(value, "id", 128)?;
    let hold_id = optional_string(value, "holdId", 128)?;
    let Some(active) = service.state.active.as_ref() else {
        return Ok(());
    };
    if active.id != id || active.hold_id != hold_id {
        return Err(CommandError::InvalidCommand);
    }
    if let Some(lease) = active.lease.as_ref() {
        lease.stop();
    }
    if cancel {
        active.cancel.cancel();
    }
    let command = if cancel {
        session::Control::Cancel
    } else {
        session::Control::Stop
    };
    active
        .sender
        .send(command)
        .map_err(|_| CommandError::InvalidCommand)?;
    Ok(())
}

pub(super) fn renew(service: &Service, value: &Value) -> Result<(), CommandError> {
    let id = string_field(value, "id", 128)?;
    let hold_id = string_field(value, "holdId", 128)?;
    let challenge = value
        .get("challenge")
        .and_then(Value::as_u64)
        .ok_or(CommandError::InvalidCommand)?;
    let Some(active) = service.state.active.as_ref() else {
        return Err(CommandError::InvalidCommand);
    };
    if active.id != id
        || !active
            .lease
            .as_ref()
            .is_some_and(|lease| lease.renew(&hold_id, challenge, std::time::Instant::now()))
    {
        return Err(CommandError::InvalidCommand);
    }
    Ok(())
}
