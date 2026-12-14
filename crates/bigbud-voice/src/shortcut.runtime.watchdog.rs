use super::{Down, State, backend};
use global_hotkey::HotKeyState;
use serde_json::Value;
use std::sync::atomic::Ordering;
use std::{
    io,
    time::{Duration, Instant},
};

const HELD_INTERVAL: Duration = Duration::from_millis(250);

pub(super) fn drain_hotkey_events(
    state: &mut State,
    manager: Option<&global_hotkey::GlobalHotKeyManager>,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    if state.event_stream.overflowed.swap(false, Ordering::AcqRel) {
        if let Some(down) = state.down.take() {
            emit(
                state,
                "cancelled",
                down.generation,
                &down.activation_id,
                output,
            )?;
        }
        if let Some(observation) = state.observation.take() {
            emit(
                state,
                "cancelled",
                observation.generation,
                &observation.activation_id,
                output,
            )?;
        }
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
        state.local = None;
        return Err("native shortcut event queue overflowed; broker disarmed".into());
    }
    for _ in 0..32 {
        let event = match state.event_stream.receiver.try_recv() {
            Ok(event) => event,
            Err(
                std::sync::mpsc::TryRecvError::Empty | std::sync::mpsc::TryRecvError::Disconnected,
            ) => break,
        };
        let Some(binding) = state
            .active
            .as_ref()
            .filter(|binding| backend::matches_event(event.id, &binding.hotkey))
            .cloned()
        else {
            continue;
        };
        match event.state {
            HotKeyState::Pressed if state.down.is_none() => {
                state.activation_counter = state
                    .activation_counter
                    .checked_add(1)
                    .ok_or("activation counter exhausted")?;
                let activation_id = format!("{}-{}", state.epoch, state.activation_counter);
                state.down = Some(Down {
                    activation_id: activation_id.clone(),
                    generation: binding.generation,
                    last_held: Instant::now(),
                });
                emit(state, "pressed", binding.generation, &activation_id, output)?;
            }
            HotKeyState::Released => {
                if let Some(down) = state.down.take() {
                    emit(
                        state,
                        "released",
                        down.generation,
                        &down.activation_id,
                        output,
                    )?;
                }
            }
            HotKeyState::Pressed => {}
        }
    }
    Ok(())
}

pub(super) fn check_held_keys(
    state: &mut State,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    if let (Some(binding), Some(down)) = (state.active.as_ref(), state.down.as_ref())
        && binding.activation == super::Activation::Hold
    {
        let still_down = backend::key_is_down(binding);
        match still_down {
            Some(true) if down.last_held.elapsed() >= HELD_INTERVAL => {
                let generation = down.generation;
                let activation_id = down.activation_id.clone();
                emit(state, "held", generation, &activation_id, output)?;
                if let Some(down) = state.down.as_mut() {
                    down.last_held = Instant::now();
                }
            }
            Some(false) | None => {
                if let Some(down) = state.down.take() {
                    emit(
                        state,
                        if still_down.is_some() {
                            "released"
                        } else {
                            "cancelled"
                        },
                        down.generation,
                        &down.activation_id,
                        output,
                    )?;
                }
            }
            _ => {}
        }
    }
    if let Some(observation) = state.observation.as_ref() {
        let still_down = state.local.as_ref().and_then(backend::key_is_down);
        match still_down {
            Some(true) if observation.last_held.elapsed() >= HELD_INTERVAL => {
                let generation = observation.generation;
                let activation_id = observation.activation_id.clone();
                emit(state, "held", generation, &activation_id, output)?;
                if let Some(observation) = state.observation.as_mut() {
                    observation.last_held = Instant::now();
                }
            }
            Some(false) | None => {
                if let Some(observation) = state.observation.take() {
                    emit(
                        state,
                        if still_down.is_some() {
                            "released"
                        } else {
                            "cancelled"
                        },
                        observation.generation,
                        &observation.activation_id,
                        output,
                    )?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn shutdown(
    state: &mut State,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(down) = state.down.take() {
        emit(
            state,
            "cancelled",
            down.generation,
            &down.activation_id,
            output,
        )?;
    }
    if let Some(observation) = state.observation.take() {
        emit(
            state,
            "cancelled",
            observation.generation,
            &observation.activation_id,
            output,
        )?;
    }
    // Registration lifetime is the helper process; avoid blocking a shutdown frame on a
    // backend round trip. Dropping the manager at process exit releases its OS registrations.
    state.pending = None;
    state.active = None;
    state.local = None;
    Ok(())
}

pub(super) fn emit(
    state: &mut State,
    kind: &str,
    generation: u64,
    activation_id: &str,
    output: &mut impl io::Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut event = serde_json::Map::new();
    event.insert("type".to_owned(), Value::String(kind.to_owned()));
    event.insert("generation".to_owned(), Value::from(generation));
    event.insert(
        "activationId".to_owned(),
        Value::String(activation_id.to_owned()),
    );
    super::write_message(state, output, Value::Object(event))
}
