use crate::protocol::{Envelope, MAX_FRAME_BYTES, write_envelope};
use serde_json::Value;
use std::io::Write;
use std::sync::{Arc, Mutex};

struct Stream {
    writer: Box<dyn Write + Send>,
    sequence: u64,
    epoch: String,
}
#[derive(Clone)]
pub(super) struct Output(Arc<Mutex<Stream>>);
impl Output {
    pub(super) fn new(writer: impl Write + Send + 'static) -> Self {
        let epoch = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        Self(Arc::new(Mutex::new(Stream {
            writer: Box::new(writer),
            sequence: 0,
            epoch,
        })))
    }
}
pub(super) fn write_event(output: &Output, mut event: Value) {
    let Ok(mut stream) = output.0.lock() else {
        return;
    };
    let Some(fields) = event.as_object_mut() else {
        return;
    };
    fields.insert("epoch".into(), Value::String(stream.epoch.clone()));
    fields.insert("sequence".into(), Value::from(stream.sequence));
    let Ok(mut encoded) = serde_json::to_string(&event) else {
        return;
    };
    if encoded.len() > MAX_FRAME_BYTES - 4 {
        if matches!(
            event.get("type").and_then(Value::as_str),
            Some("partial" | "level")
        ) {
            return;
        }
        let id = event
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| id.len() <= 128);
        encoded = serde_json::json!({"type":"error", "message":"Voice result exceeded the transport limit", "id":id, "epoch":stream.epoch, "sequence":stream.sequence}).to_string();
    }
    if write_envelope(&mut stream.writer, &Envelope { json: encoded }).is_ok() {
        stream.sequence += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[derive(Clone, Default)]
    struct Buffer(Arc<Mutex<Vec<u8>>>);
    impl Write for Buffer {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    #[test]
    fn oversized_preview_is_dropped_but_final_fails_the_owner_without_a_sequence_gap() {
        let buffer = Buffer::default();
        let output = Output::new(buffer.clone());
        for kind in ["partial", "final"] {
            write_event(
                &output,
                json!({"type":kind,"id":"owner","text":"x".repeat(MAX_FRAME_BYTES)}),
            );
        }
        write_event(&output, json!({"type":"devices","devices":[]}));
        let bytes = buffer.0.lock().unwrap();
        let mut reader = bytes.as_slice();
        for (sequence, kind) in [(0, "error"), (1, "devices")] {
            let frame = crate::protocol::read_envelope(&mut reader)
                .unwrap()
                .unwrap();
            let value: Value = serde_json::from_str(&frame.json).unwrap();
            assert_eq!(value.get("type"), Some(&json!(kind)));
            assert_eq!(value.get("sequence"), Some(&json!(sequence)));
            if sequence == 0 {
                assert_eq!(value.get("id"), Some(&json!("owner")));
            }
        }
        assert!(reader.is_empty());
    }
}
