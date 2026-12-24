use super::request::{self, Request};
use crate::protocol::{Envelope, MAX_FRAME_BYTES, read_envelope, write_envelope};
use serde_json::{Value, json};
use std::{
    io,
    sync::mpsc::{self, SyncSender},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const INPUT_CAPACITY: usize = 4;

enum Input {
    Command(Value),
    Failed,
}

struct State {
    epoch: String,
    sequence: u64,
    waiting: Option<(usize, Instant)>,
    playback: super::platform::Playback,
}

pub(super) fn run() -> Result<(), Box<dyn std::error::Error>> {
    let stdin = io::stdin();
    let mut reader = stdin.lock();
    let hello = read_envelope(&mut reader)?.ok_or("TTS helper expected hello")?;
    if hello.json.len() > MAX_FRAME_BYTES {
        return Err("invalid TTS hello".into());
    }
    let hello: Value = serde_json::from_str(&hello.json)?;
    if hello.get("type").and_then(Value::as_str) != Some("hello")
        || hello.get("version").and_then(Value::as_u64) != Some(1)
    {
        return Err("invalid TTS hello".into());
    }

    let mut state = State {
        epoch: create_epoch()?,
        sequence: 0,
        waiting: None,
        playback: super::platform::Playback::default(),
    };
    let mut output = io::stdout().lock();
    write_message(
        &mut state,
        &mut output,
        json!({"type":"ready","version":1,"capabilities":["tts"],"maxBytes":MAX_FRAME_BYTES}),
    )?;

    drop(reader);
    let (sender, receiver) = mpsc::sync_channel(INPUT_CAPACITY);
    let reader_thread = thread::Builder::new()
        .name("bigbud-tts-stdin".to_owned())
        .spawn(move || read_inputs(io::stdin(), sender))?;
    loop {
        match receiver.recv_timeout(Duration::from_secs(60)) {
            Ok(Input::Command(value)) => handle(&mut state, &mut output, value)?,
            Ok(Input::Failed) => write_message(&mut state, &mut output, request::error(None))?,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                state.playback = super::platform::Playback::default()
            }
        }
    }
    let _joined = reader_thread.join();
    Ok(())
}

fn read_inputs(mut reader: impl io::Read, sender: SyncSender<Input>) {
    loop {
        let (event, stop) = match read_envelope(&mut reader) {
            Ok(Some(envelope)) if envelope.json.len() <= MAX_FRAME_BYTES => {
                let event = match serde_json::from_str(&envelope.json) {
                    Ok(value) => Input::Command(value),
                    Err(_) => Input::Failed,
                };
                (event, false)
            }
            Ok(Some(_)) => (Input::Failed, false),
            #[expect(
                clippy::exit,
                reason = "Owner EOF must stop OS speech immediately, even when the main thread is blocked in synthesis"
            )]
            Ok(None) => std::process::exit(0),
            Err(_) => (Input::Failed, true),
        };
        if sender.send(event).is_err() || stop {
            return;
        }
    }
}

fn handle(
    state: &mut State,
    output: &mut impl io::Write,
    value: Value,
) -> Result<(), Box<dyn std::error::Error>> {
    match request::parse(&value) {
        Ok(Request::RuntimeProbe) => write_message(
            state,
            output,
            json!({"type":"runtime-probe","available":super::platform::runtime_available()}),
        ),
        Ok(Request::Voices(language)) => {
            write_message(state, output, request::inventory(language.as_deref()))
        }
        Ok(Request::Speak(speak)) => {
            // One playback cursor per helper. Desktop retries a waiting cursor
            // even when the stream stalls; new deltas do not reset its age.
            let offset = speak.offset;
            let since = state
                .waiting
                .filter(|(cursor, _)| *cursor == offset)
                .map_or_else(Instant::now, |(_, since)| since);
            let response = request::response(
                speak,
                since.elapsed() >= Duration::from_millis(500),
                &mut state.playback,
            );
            state.waiting = (response.get("type").and_then(Value::as_str) == Some("waiting"))
                .then_some((offset, since));
            write_message(state, output, response)
        }
        Err(id) => write_message(state, output, request::error(id.as_deref())),
    }
}

fn create_epoch() -> Result<String, Box<dyn std::error::Error>> {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    Ok(format!("{}-{nanos}", std::process::id()))
}

fn write_message(
    state: &mut State,
    output: &mut impl io::Write,
    mut value: Value,
) -> Result<(), Box<dyn std::error::Error>> {
    let object = value
        .as_object_mut()
        .ok_or("TTS response must be an object")?;
    let sequence = state.sequence;
    state.sequence = state
        .sequence
        .checked_add(1)
        .ok_or("TTS event sequence exhausted")?;
    object.insert("epoch".to_owned(), Value::String(state.epoch.clone()));
    object.insert("sequence".to_owned(), Value::from(sequence));
    write_envelope(
        output,
        &Envelope {
            json: serde_json::to_string(&value)?,
        },
    )?;
    Ok(())
}
