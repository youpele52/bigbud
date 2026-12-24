use bigbud_voice::protocol::{Envelope, read_envelope, write_envelope};
use prost::Message;
use serde_json::{Value, json};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

#[cfg(test)]
mod fixture {
    use super::*;

    pub(super) fn spawn_tts() -> (Child, ChildStdin, ChildStdout) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_bigbud-voice"))
            .arg("--tts")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("start TTS process");
        let input = child.stdin.take().expect("TTS stdin");
        let output = child.stdout.take().expect("TTS stdout");
        (child, input, output)
    }

    pub(super) fn send(input: &mut ChildStdin, value: Value) {
        write_envelope(
            input,
            &Envelope {
                json: value.to_string(),
            },
        )
        .expect("write request envelope");
    }

    pub(super) fn receive(output: &mut ChildStdout) -> Value {
        let envelope = read_envelope(output)
            .expect("read response envelope")
            .expect("response available");
        serde_json::from_str(&envelope.json).expect("response JSON")
    }

    pub(super) fn hello(input: &mut ChildStdin, output: &mut ChildStdout) -> Value {
        send(input, json!({"type":"hello","version":1}));
        receive(output)
    }
}
use fixture::{hello, receive, send, spawn_tts};

#[test]
fn tts_mode_negotiates_and_returns_voice_inventory() {
    let (mut child, mut input, mut output) = spawn_tts();
    let ready = hello(&mut input, &mut output);
    assert_eq!(ready.get("type"), Some(&json!("ready")));
    assert_eq!(ready.get("version"), Some(&json!(1)));
    assert_eq!(ready.get("capabilities"), Some(&json!(["tts"])));
    assert_eq!(ready.get("maxBytes"), Some(&json!(1_048_576)));

    send(&mut input, json!({"type":"voices"}));
    let voices = receive(&mut output);
    assert_eq!(voices.get("type"), Some(&json!("voices")));
    assert!(voices.get("voices").is_some_and(Value::is_array));
    assert_eq!(voices.get("epoch"), ready.get("epoch"));
    assert_eq!(voices.get("sequence"), Some(&json!(1)));
    drop(input);
    assert!(child.wait().expect("wait for TTS process").success());
}

#[test]
fn tts_waits_for_more_text_and_finishes_empty_final_input() {
    let (mut child, mut input, mut output) = spawn_tts();
    let ready = hello(&mut input, &mut output);
    let id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    let base = json!({
        "type":"speak", "id":id, "text":"", "offset":0, "final":false,
        "voice":null, "language":"en", "rate":1.0, "includeCode":true,
        "includePaths":true, "includeUrls":true
    });
    send(&mut input, base.clone());
    let waiting = receive(&mut output);
    assert_eq!(waiting.get("type"), Some(&json!("waiting")));
    assert_eq!(waiting.get("id"), Some(&json!(id)));
    assert_eq!(waiting.get("epoch"), ready.get("epoch"));
    assert_eq!(waiting.get("sequence"), Some(&json!(1)));

    let mut final_request = base;
    final_request["final"] = json!(true);
    send(&mut input, final_request);
    let done = receive(&mut output);
    assert_eq!(done.get("type"), Some(&json!("done")));
    assert_eq!(done.get("offset"), Some(&json!(0)));
    assert_eq!(done.get("sequence"), Some(&json!(2)));
    drop(input);
    assert!(child.wait().expect("wait for TTS process").success());
}

#[test]
fn tts_rejects_pack_and_speaker_until_inference_is_approved() {
    let (mut child, mut input, mut output) = spawn_tts();
    let ready = hello(&mut input, &mut output);
    let request = json!({
        "type":"speak", "id":"f47ac10b-58cc-4372-a567-0e02b2c3d479",
        "text":"hello.", "offset":0, "final":true, "voice":null,
        "language":"en", "rate":1.0, "includeCode":true,
        "includePaths":true, "includeUrls":true, "pack":"/tmp/model"
    });
    send(&mut input, request.clone());
    let error = receive(&mut output);
    assert_eq!(error.get("type"), Some(&json!("error")));
    assert_eq!(
        error.get("message"),
        Some(&json!("speech request unavailable"))
    );
    assert_eq!(
        error.get("id"),
        Some(&json!("f47ac10b-58cc-4372-a567-0e02b2c3d479"))
    );
    assert_eq!(error.get("epoch"), ready.get("epoch"));
    assert_eq!(error.get("sequence"), Some(&json!(1)));
    let mut speaker_request = request;
    speaker_request
        .as_object_mut()
        .expect("request object")
        .remove("pack");
    speaker_request["speaker"] = json!(0);
    send(&mut input, speaker_request);
    let speaker_error = receive(&mut output);
    assert_eq!(speaker_error.get("type"), Some(&json!("error")));
    assert_eq!(speaker_error.get("id"), error.get("id"));
    assert_eq!(speaker_error.get("sequence"), Some(&json!(2)));
    drop(input);
    assert!(child.wait().expect("wait for TTS process").success());
}

#[test]
fn tts_protocol_fixture_uses_the_shared_protobuf_envelope() {
    let fixture = Envelope {
        json: r#"{"type":"hello","version":1}"#.to_owned(),
    };
    assert_eq!(
        fixture.encode_to_vec(),
        b"\x0a\x1c{\"type\":\"hello\",\"version\":1}"
    );
    let mut bytes = Vec::new();
    write_envelope(&mut bytes, &fixture).expect("frame protocol fixture");
    let mut frame = bytes.as_slice();
    let decoded = read_envelope(&mut frame)
        .expect("decode protocol fixture")
        .expect("fixture frame");
    assert_eq!(decoded, fixture);
}
