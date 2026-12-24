#[path = "shortcut.runtime.bind.rs"]
mod bind;
#[path = "shortcut.runtime.events.rs"]
mod events;
#[path = "shortcut.runtime.identity.rs"]
mod identity;
#[path = "shortcut.runtime.watchdog.rs"]
mod watchdog;

use super::{
    backend,
    protocol::{self, Activation, Binding, ParseError},
};
use crate::protocol::{Envelope, FrameError, MAX_FRAME_BYTES, read_envelope, write_envelope};
use serde_json::{Value, json};
use std::{
    io,
    sync::mpsc::{self, SyncSender, TryRecvError},
    thread,
    time::{Duration, Instant},
};

const INPUT_CAPACITY: usize = 8;
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const KEY_CHECK_INTERVAL: Duration = Duration::from_millis(25);

#[cfg(test)]
#[path = "shortcut.runtime.test.rs"]
mod tests;
enum Input {
    Command(Value),
    Eof,
    Failed(String),
}

struct Pending {
    binding: Binding,
    registered_separately: bool,
}

struct Down {
    activation_id: String,
    generation: u64,
    last_held: Instant,
}

struct LocalObservation {
    generation: u64,
    activation_id: String,
    last_held: Instant,
}

struct State {
    epoch: String,
    sequence: u64,
    activation_counter: u64,
    last_generation: u64,
    active: Option<Binding>,
    pending: Option<Pending>,
    down: Option<Down>,
    local: Option<Binding>,
    observation: Option<LocalObservation>,
    event_stream: events::EventStream,
    next_key_check: Instant,
}

pub(super) fn run() -> Result<(), Box<dyn std::error::Error>> {
    let stdin = io::stdin();
    let mut reader = stdin.lock();
    let first = read_envelope(&mut reader)?.ok_or("shortcut helper expected hello")?;
    let hello: Value = serde_json::from_str(&first.json)?;
    if hello.get("type").and_then(Value::as_str) != Some("hello")
        || hello.get("version").and_then(Value::as_u64) != Some(1)
    {
        return Err("invalid shortcut hello".into());
    }
    let mut stdout = io::stdout().lock();
    let event_stream = events::create();
    let mut state = State {
        epoch: identity::create_epoch()?,
        sequence: 0,
        activation_counter: 0,
        last_generation: 0,
        active: None,
        pending: None,
        down: None,
        local: None,
        observation: None,
        event_stream,
        next_key_check: Instant::now() + KEY_CHECK_INTERVAL,
    };
    write_message(
        &mut state,
        &mut stdout,
        json!({"type":"ready","version":1,"maxBytes":MAX_FRAME_BYTES}),
    )?;

    let (sender, receiver) = mpsc::sync_channel(INPUT_CAPACITY);
    drop(reader);
    let reader_thread = thread::Builder::new()
        .name("bigbud-shortcut-stdin".to_owned())
        .spawn(move || read_inputs(io::stdin(), sender))?;
    let mut manager = None;
    let mut eof = false;

    while !eof {
        backend::pump_platform_loop();
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(Input::Command(value)) => {
                handle_command(&mut state, &mut manager, value, &mut stdout)?;
            }
            Ok(Input::Eof) => eof = true,
            Ok(Input::Failed(message)) => return Err(message.into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => eof = true,
        }
        loop {
            match receiver.try_recv() {
                Ok(Input::Command(value)) => {
                    handle_command(&mut state, &mut manager, value, &mut stdout)?
                }
                Ok(Input::Eof) => {
                    eof = true;
                    break;
                }
                Ok(Input::Failed(message)) => return Err(message.into()),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    eof = true;
                    break;
                }
            }
        }
        watchdog::drain_hotkey_events(&mut state, manager.as_ref(), &mut stdout)?;
        if Instant::now() >= state.next_key_check {
            watchdog::check_held_keys(&mut state, &mut stdout)?;
            state.next_key_check = Instant::now() + KEY_CHECK_INTERVAL;
        }
    }

    watchdog::shutdown(&mut state, &mut stdout)?;
    let _joined = reader_thread.join();
    Ok(())
}

fn read_inputs(mut reader: impl io::Read, sender: SyncSender<Input>) {
    loop {
        let input = match read_envelope(&mut reader) {
            Ok(Some(envelope)) => match serde_json::from_str(&envelope.json) {
                Ok(value) if envelope.json.len() <= MAX_FRAME_BYTES => Input::Command(value),
                _ => Input::Failed("invalid shortcut command".to_owned()),
            },
            Ok(None) => Input::Eof,
            Err(error) => Input::Failed(error.to_string()),
        };
        let done = !matches!(input, Input::Command(_));
        if sender.send(input).is_err() || done {
            return;
        }
    }
}

fn handle_command(
    state: &mut State,
    manager: &mut Option<global_hotkey::GlobalHotKeyManager>,
    value: Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    match value.get("type").and_then(Value::as_str) {
        Some("bind") => bind::bind(state, manager, &value, output),
        Some("arm-local") => bind::arm_local(state, &value, output),
        Some("observe") => observe(state, &value, output),
        Some("commit") => commit(state, manager.as_ref(), &value, output),
        Some("rollback") => rollback(state, manager.as_ref(), &value, output),
        Some("unbind") => unbind(state, manager.as_ref(), &value, output),
        _ => reject_reason(state, 0, "unavailable", output),
    }
}

fn observe(
    state: &mut State,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let generation = value.get("generation").and_then(Value::as_u64);
    let activation_id = value.get("activationId").and_then(Value::as_str);
    let Some(binding) = state
        .local
        .as_ref()
        .filter(|binding| Some(binding.generation) == generation)
        .cloned()
    else {
        return Ok(());
    };
    let Some(activation_id) = activation_id.filter(|id| identity::valid_activation_id(id)) else {
        return Ok(());
    };
    if let Some(previous) = state.observation.take() {
        watchdog::emit(
            state,
            "cancelled",
            previous.generation,
            &previous.activation_id,
            output,
        )?;
    }
    match backend::key_is_down(&binding) {
        Some(true) => {
            state.observation = Some(LocalObservation {
                generation: binding.generation,
                activation_id: activation_id.to_owned(),
                last_held: Instant::now(),
            });
        }
        Some(false) | None => watchdog::emit(
            state,
            "cancelled",
            binding.generation,
            activation_id,
            output,
        )?,
    }
    Ok(())
}

fn commit(
    state: &mut State,
    manager: Option<&global_hotkey::GlobalHotKeyManager>,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let Some(generation) = value.get("generation").and_then(Value::as_u64) else {
        return reject_reason(state, 0, "unavailable", output);
    };
    if state
        .pending
        .as_ref()
        .is_none_or(|item| item.binding.generation != generation)
    {
        return reject_reason(state, generation, "unavailable", output);
    }
    let Some(candidate) = state.pending.take() else {
        return reject_reason(state, generation, "unavailable", output);
    };
    if let Some(down) = state.down.take() {
        watchdog::emit(
            state,
            "cancelled",
            down.generation,
            &down.activation_id,
            output,
        )?;
    }
    let previous = state.active.clone();
    if let Some(previous) = previous
        .as_ref()
        .filter(|old| old.hotkey != candidate.binding.hotkey)
        && let Some(manager) = manager
        && manager.unregister(previous.hotkey).is_err()
    {
        if manager.unregister(candidate.binding.hotkey).is_err() {
            return Err("failed to release staged shortcut during commit recovery".into());
        }
        return reject_reason(state, generation, "unavailable", output);
    }
    state.active = Some(candidate.binding.clone());
    state.local = None;
    state.observation = None;
    let _was_new_registration = candidate.registered_separately;
    write_message(
        state,
        output,
        json!({"type":"committed","generation":generation}),
    )
}

fn rollback(
    state: &mut State,
    manager: Option<&global_hotkey::GlobalHotKeyManager>,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let Some(generation) = value.get("generation").and_then(Value::as_u64) else {
        return reject_reason(state, 0, "unavailable", output);
    };
    if state
        .pending
        .as_ref()
        .is_none_or(|item| item.binding.generation != generation)
    {
        return reject_reason(state, generation, "unavailable", output);
    }
    let Some(candidate) = state.pending.take() else {
        return reject_reason(state, generation, "unavailable", output);
    };
    if candidate.registered_separately
        && let Some(manager) = manager
    {
        manager.unregister(candidate.binding.hotkey)?;
    }
    write_message(
        state,
        output,
        json!({"type":"rolled-back","generation":generation}),
    )
}

fn unbind(
    state: &mut State,
    manager: Option<&global_hotkey::GlobalHotKeyManager>,
    value: &Value,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let Some(generation) = value.get("generation").and_then(Value::as_u64) else {
        return reject_reason(state, 0, "unavailable", output);
    };
    if generation <= state.last_generation {
        return reject_reason(state, generation, "unavailable", output);
    }
    state.last_generation = generation;
    if let Some(candidate) = state.pending.take()
        && candidate.registered_separately
        && let Some(manager) = manager
    {
        manager.unregister(candidate.binding.hotkey)?;
    }
    if let Some(active) = state.active.take()
        && let Some(manager) = manager
    {
        manager.unregister(active.hotkey)?;
    }
    state.down = None;
    state.local = None;
    state.observation = None;
    write_message(
        state,
        output,
        json!({"type":"unbound","generation":generation}),
    )
}

fn reject(
    state: &mut State,
    value: &Value,
    error: ParseError,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let generation = value
        .get("generation")
        .and_then(Value::as_u64)
        .unwrap_or_default();
    let reason = match error {
        ParseError::Invalid => "unavailable",
        ParseError::Reserved => "reserved",
        ParseError::Unsupported => "unsupported",
    };
    reject_reason(state, generation, reason, output)
}

fn reject_reason(
    state: &mut State,
    generation: u64,
    reason: &str,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    write_message(
        state,
        output,
        json!({"type":"rejected","generation":generation,"reason":reason}),
    )
}

fn write_message(
    state: &mut State,
    output: &mut impl io::Write,
    mut value: Value,
) -> Result<(), Box<dyn std::error::Error>> {
    let object = value
        .as_object_mut()
        .ok_or("shortcut response must be an object")?;
    let sequence = state.sequence;
    state.sequence = state
        .sequence
        .checked_add(1)
        .ok_or("shortcut event sequence exhausted")?;
    object.insert("epoch".to_owned(), Value::String(state.epoch.clone()));
    object.insert("sequence".to_owned(), Value::from(sequence));
    let envelope = Envelope {
        json: serde_json::to_string(&value)?,
    };
    write_envelope(output, &envelope)
        .map_err(|error: FrameError| Box::new(error) as Box<dyn std::error::Error>)
}
