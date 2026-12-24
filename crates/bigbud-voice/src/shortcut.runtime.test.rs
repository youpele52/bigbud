use super::{Down, State, protocol, watchdog, write_message};
use crate::protocol::{MAX_FRAME_BYTES, read_envelope};
use global_hotkey::{GlobalHotKeyEvent, HotKeyState};
use serde_json::{Value, json};
use std::{
    io::Cursor,
    sync::{
        Arc,
        atomic::AtomicBool,
        mpsc::{self, SyncSender},
    },
    time::Instant,
};

fn state() -> (State, SyncSender<GlobalHotKeyEvent>) {
    let (sender, receiver) = mpsc::sync_channel(64);
    (
        State {
            epoch: "test-epoch".to_owned(),
            sequence: 0,
            activation_counter: 0,
            last_generation: 0,
            active: None,
            pending: None,
            down: None,
            local: None,
            observation: None,
            event_stream: super::events::EventStream {
                receiver,
                overflowed: Arc::new(AtomicBool::new(false)),
            },
            next_key_check: Instant::now(),
        },
        sender,
    )
}

fn binding() -> Result<super::protocol::Binding, protocol::ParseError> {
    protocol::parse_binding(&json!({
        "generation": 3,
        "key": "V",
        "alt": true,
        "control": false,
        "shift": false,
        "meta": false,
        "activation": "hold"
    }))
}

#[test]
fn all_responses_share_epoch_and_monotonic_sequence() {
    let (mut state, _sender) = state();
    let mut bytes = Vec::new();
    assert!(
        write_message(
            &mut state,
            &mut bytes,
            json!({"type":"ready","version":1,"maxBytes":MAX_FRAME_BYTES})
        )
        .is_ok()
    );
    assert!(
        write_message(
            &mut state,
            &mut bytes,
            json!({"type":"rejected","generation":7,"reason":"unsupported"})
        )
        .is_ok()
    );

    let mut cursor = Cursor::new(bytes);
    for (expected_type, expected_sequence) in [("ready", 0), ("rejected", 1)] {
        let envelope = read_envelope(&mut cursor);
        assert!(matches!(envelope, Ok(Some(_))));
        let Ok(Some(envelope)) = envelope else {
            return;
        };
        let decoded: Result<Value, _> = serde_json::from_str(&envelope.json);
        assert!(decoded.is_ok());
        let Ok(decoded) = decoded else {
            return;
        };
        assert_eq!(
            decoded.get("type").and_then(Value::as_str),
            Some(expected_type)
        );
        assert_eq!(
            decoded.get("epoch").and_then(Value::as_str),
            Some("test-epoch")
        );
        assert_eq!(
            decoded.get("sequence").and_then(Value::as_u64),
            Some(expected_sequence)
        );
    }
}

#[test]
fn toggle_practice_requires_a_native_release() {
    let (mut state, _sender) = state();
    let Ok(mut binding) = binding() else {
        panic!("invalid fixture")
    };
    binding.activation = protocol::Activation::Toggle;
    state.active = Some(binding);
    state.down = Some(Down {
        activation_id: "practice".to_owned(),
        generation: 3,
        last_held: Instant::now(),
    });
    let mut output = Vec::new();
    assert!(watchdog::check_held_keys(&mut state, &mut output).is_ok());
    assert!(state.down.is_some());
    assert!(output.is_empty());
}

#[test]
fn duplicate_presses_are_ignored_and_release_keeps_activation_identity() {
    let (mut state, sender) = state();
    let parsed = binding();
    assert!(parsed.is_ok());
    let Ok(binding) = parsed else {
        return;
    };
    let id = binding.hotkey.id();
    state.active = Some(binding);
    for state_kind in [
        HotKeyState::Pressed,
        HotKeyState::Pressed,
        HotKeyState::Released,
        HotKeyState::Released,
    ] {
        assert!(
            sender
                .send(GlobalHotKeyEvent {
                    id,
                    state: state_kind
                })
                .is_ok()
        );
    }
    let mut bytes = Vec::new();
    assert!(watchdog::drain_hotkey_events(&mut state, None, &mut bytes).is_ok());
    assert_eq!(state.sequence, 2);

    let mut cursor = Cursor::new(bytes);
    let Ok(Some(press_frame)) = read_envelope(&mut cursor) else {
        return;
    };
    let Ok(Some(release_frame)) = read_envelope(&mut cursor) else {
        return;
    };
    let press: Result<Value, _> = serde_json::from_str(&press_frame.json);
    let release: Result<Value, _> = serde_json::from_str(&release_frame.json);
    assert!(press.is_ok() && release.is_ok());
    let (Ok(press), Ok(release)) = (press, release) else {
        return;
    };
    assert_eq!(press.get("type").and_then(Value::as_str), Some("pressed"));
    assert_eq!(
        release.get("type").and_then(Value::as_str),
        Some("released")
    );
    assert_eq!(press.get("activationId"), release.get("activationId"));
    assert_eq!(press.get("sequence").and_then(Value::as_u64), Some(0));
    assert_eq!(release.get("sequence").and_then(Value::as_u64), Some(1));
}

#[test]
fn bounded_event_overflow_cancels_and_disarms() {
    let (mut state, _sender) = state();
    let parsed = binding();
    assert!(parsed.is_ok());
    let Ok(binding) = parsed else {
        return;
    };
    state.down = Some(Down {
        activation_id: "test-activation".to_owned(),
        generation: binding.generation,
        last_held: Instant::now(),
    });
    state.active = Some(binding);
    state
        .event_stream
        .overflowed
        .store(true, std::sync::atomic::Ordering::Release);

    let mut bytes = Vec::new();
    assert!(watchdog::drain_hotkey_events(&mut state, None, &mut bytes).is_err());
    assert!(state.down.is_none() && state.active.is_none());
    let Ok(Some(frame)) = read_envelope(&mut Cursor::new(bytes)) else {
        return;
    };
    let response: Result<Value, _> = serde_json::from_str(&frame.json);
    assert!(response.is_ok());
    let Ok(response) = response else {
        return;
    };
    assert_eq!(
        response.get("type").and_then(Value::as_str),
        Some("cancelled")
    );
}
