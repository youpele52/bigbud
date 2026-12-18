use crate::protocol::{Envelope, MAX_FRAME_BYTES, write_envelope};
use serde_json::Value;
use std::io::Write;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::thread;
use std::time::Duration;
use transcribe_cpp::CancelToken;

const OUTPUT_QUEUE_CAPACITY: usize = 64;

enum Pending {
    Event(Value, Option<CancelToken>),
    Barrier(SyncSender<()>),
}

struct Stream {
    writer: Box<dyn Write + Send>,
    sequence: u64,
    epoch: String,
}

#[derive(Clone)]
pub(super) struct Output(Arc<SyncSender<Pending>>);

impl Output {
    pub(super) fn new(writer: impl Write + Send + 'static) -> Self {
        let (sender, receiver) = mpsc::sync_channel(OUTPUT_QUEUE_CAPACITY);
        thread::spawn(move || write_events(writer, receiver));
        Self(Arc::new(sender))
    }

    #[cfg(test)]
    fn flush(&self) {
        let (sender, receiver) = mpsc::sync_channel(1);
        if self.0.send(Pending::Barrier(sender)).is_ok() {
            let _received = receiver.recv();
        }
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        if Arc::strong_count(&self.0) != 1 {
            return;
        }
        let (sender, receiver) = mpsc::sync_channel(1);
        if self.0.try_send(Pending::Barrier(sender)).is_ok() {
            let _received = receiver.recv_timeout(Duration::from_millis(100));
        }
    }
}

pub(super) fn write_event(output: &Output, event: Value) {
    let _sent = output.0.send(Pending::Event(event, None));
}

pub(super) fn try_write_cancellable_event(
    output: &Output,
    event: Value,
    cancel: &CancelToken,
) -> bool {
    match output
        .0
        .try_send(Pending::Event(event, Some(cancel.clone())))
    {
        Ok(()) => true,
        Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => false,
    }
}

fn write_events(writer: impl Write + Send + 'static, receiver: Receiver<Pending>) {
    let epoch = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let mut stream = Stream {
        writer: Box::new(writer),
        sequence: 0,
        epoch,
    };
    while let Ok(pending) = receiver.recv() {
        match pending {
            Pending::Event(event, cancel) => {
                if !cancel.is_some_and(|cancel| cancel.is_cancelled()) {
                    write_event_now(&mut stream, event);
                }
            }
            Pending::Barrier(sender) => {
                let _sent = sender.send(());
            }
        }
    }
}

fn write_event_now(stream: &mut Stream, mut event: Value) {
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
    use std::sync::{Arc, Mutex};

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
        output.flush();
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

    struct PausedWriter {
        entered: SyncSender<()>,
        release: Receiver<()>,
        first_write: bool,
        bytes: Buffer,
    }

    impl Write for PausedWriter {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            if self.first_write {
                self.first_write = false;
                self.entered
                    .send(())
                    .map_err(|_| std::io::Error::other("test writer signal closed"))?;
                self.release
                    .recv()
                    .map_err(|_| std::io::Error::other("test writer release closed"))?;
            }
            self.bytes.write(data)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            self.bytes.flush()
        }
    }

    #[test]
    fn cancelled_lease_challenge_is_skipped_when_the_writer_catches_up() {
        let buffer = Buffer::default();
        let (entered_tx, entered_rx) = mpsc::sync_channel(1);
        let (release_tx, release_rx) = mpsc::channel();
        let output = Output::new(PausedWriter {
            entered: entered_tx,
            release: release_rx,
            first_write: true,
            bytes: buffer.clone(),
        });
        write_event(&output, json!({"type":"blocker"}));
        entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        let cancel = CancelToken::new();
        assert!(try_write_cancellable_event(
            &output,
            json!({"type":"hold-challenge","id":"session","holdId":"hold","challenge":1}),
            &cancel,
        ));
        cancel.cancel();
        release_tx.send(()).unwrap();
        output.flush();
        let bytes = buffer.0.lock().unwrap();
        let mut reader = bytes.as_slice();
        let frame = crate::protocol::read_envelope(&mut reader)
            .unwrap()
            .unwrap();
        let value: Value = serde_json::from_str(&frame.json).unwrap();
        assert_eq!(value.get("type"), Some(&json!("blocker")));
        assert!(reader.is_empty());
    }
}
