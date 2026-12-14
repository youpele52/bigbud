use super::{Output, Service, write_event};
use crate::protocol::{MAX_FRAME_BYTES, read_envelope};
use serde_json::{Value, json};

pub(super) fn run() -> Result<(), Box<dyn std::error::Error>> {
    let output = Output::new(std::io::stdout());
    let mut service = Service::new(output);
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    loop {
        let envelope = match read_envelope(&mut reader) {
            Ok(Some(envelope)) => envelope,
            Ok(None) => break,
            Err(error) => {
                write_event(
                    &service.output,
                    json!({"type":"error","message":error.to_string()}),
                );
                service.shutdown();
                return Err(Box::new(error));
            }
        };
        if envelope.json.len() > MAX_FRAME_BYTES {
            write_event(
                &service.output,
                json!({"type":"error","message":"invalid JSON request"}),
            );
            continue;
        }
        match serde_json::from_str::<Value>(&envelope.json) {
            Ok(value) => service.handle(value),
            Err(_) => write_event(
                &service.output,
                json!({"type":"error","message":"invalid JSON request"}),
            ),
        }
    }
    service.shutdown();
    Ok(())
}
