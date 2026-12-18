use prost::Message;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

#[derive(Clone, PartialEq, Message)]
struct Envelope {
    #[prost(string, tag = "1")]
    json: String,
}

#[test]
fn handshake_catalog_missing_model_and_eof() {
    let root = std::env::temp_dir().join(format!("voice-stdio-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_bigbud-voice"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = child.stdout.take().unwrap();
    let mut request = |value: Value| -> Value {
        let encoded = Envelope {
            json: value.to_string(),
        }
        .encode_to_vec();
        input
            .write_all(&(encoded.len() as u32).to_le_bytes())
            .unwrap();
        input.write_all(&encoded).unwrap();
        if value["type"] == "preload" {
            return Value::Null;
        }
        let mut size = [0; 4];
        output.read_exact(&mut size).unwrap();
        let length = u32::from_le_bytes(size);
        assert!((1..=1048576).contains(&length));
        let mut bytes = vec![0; length as usize];
        output.read_exact(&mut bytes).unwrap();
        let reply = Envelope::decode(bytes.as_slice()).unwrap();
        serde_json::from_str(&reply.json).unwrap()
    };
    assert_eq!(
        request(json!({"type":"devices"})).get("type"),
        Some(&json!("error"))
    );
    let hello = request(json!({"type":"hello","version":1,"root":root}));
    assert_eq!(hello.get("type"), Some(&json!("ready")));
    assert_eq!(hello.get("version"), Some(&json!(1)));
    assert_eq!(hello.get("sequence"), Some(&json!(1)));
    assert!(hello.get("epoch").is_some());
    assert!(
        hello
            .get("capabilities")
            .and_then(Value::as_array)
            .is_some_and(|capabilities| capabilities.contains(&json!("hold-lease"))
                && capabilities.contains(&json!("preload")))
    );
    let catalog = request(
        json!({"type":"scan","language":"en","roots":[],"totalRam":17179869184_u64,"freeRam":1024,"freeDisk":0,"preferLive":true}),
    );
    assert_eq!(catalog.get("measured"), Some(&Value::Null));
    assert_eq!(catalog.get("language"), Some(&json!("en")));
    assert_eq!(catalog.get("epoch"), hello.get("epoch"));
    assert_eq!(catalog.get("sequence"), Some(&json!(2)));
    assert_eq!(
        catalog.get("recommended"),
        Some(&json!("parakeet-unified-english"))
    );
    let models = catalog.get("models").and_then(Value::as_array).unwrap();
    assert_eq!(models.len(), 23);
    for (id, live, size) in [
        ("tok234-mini", true, 139697184),
        ("tok234", false, 733831648),
    ] {
        let row = models.iter().find(|m| m["id"] == id).unwrap();
        assert_eq!(row["live"], live);
        assert_eq!(row["bytes"], size);
        assert!(row["filename"].as_str().unwrap().ends_with("-Q8_0.gguf"));
        assert!(row["license"].as_str().unwrap().contains("non-commercial"));
    }
    assert!(
        models
            .iter()
            .all(|model| model.get("id") != Some(&json!("fluid-speech-pro")))
    );
    assert!(
        models
            .iter()
            .all(|m| m.get("installed") == Some(&Value::Bool(false)))
    );
    let ranked = catalog.get("ranked").and_then(Value::as_array).unwrap();
    assert_eq!(ranked.first(), catalog.get("recommended"));
    assert!(!ranked.contains(&json!("fluid-speech-pro")));
    assert!(!ranked.contains(&json!("speech-detector")));
    for model in ["whisper", "apple-speech", "speech-detector", "../unknown"] {
        request(json!({"type":"preload", "model":model}));
    }
    let nigerian = request(json!({"type":"scan","language":"en-NG","roots":[]}));
    assert_eq!(nigerian["recommended"], "tok234-mini");
    assert_eq!(nigerian["ranked"][1], "tok234");
    let text = "Please check the logs, the logs before we release the update.";
    for (ids, expected) in [
        (
            json!([0]),
            "Please check the logs before we release the update.",
        ),
        (json!([0, 0]), text),
        (json!([8]), text),
    ] {
        let cleaned = request(json!({"type":"apply-cleanup","id":"test","text":text,"ids":ids}));
        assert_eq!(cleaned.get("text"), Some(&json!(expected)));
    }
    let missing = request(json!({"type":"start","language":"en","model":"whisper","id":"test"}));
    assert_eq!(missing.get("type"), Some(&json!("error")));
    assert_eq!(missing.get("id"), Some(&json!("test")));
    drop(input);
    assert!(child.wait().unwrap().success());
    std::fs::remove_dir(root).unwrap();
}
