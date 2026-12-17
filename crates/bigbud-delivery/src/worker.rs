use std::io::{self, Write};

use crate::{
    Command, Decision, Output, PROTOCOL_VERSION, Request, Response, decide_ack, decide_batch,
    decide_dispatch_lease, decide_reclaim, plan_replay, validate_cursor_ack,
};
use bigbud_protocol::{
    WORKER_PROTOCOL_MAJOR, WORKER_PROTOCOL_MINOR, encode_worker_envelope, read_worker_envelope,
    worker_v1::{Capability, Envelope, MessageKind, Worker},
};

const MAX_FRAME_BYTES: usize = 1_048_576;
const WORKER_CAPABILITY: &str = "delivery.v1";
const WORKER_CAPABILITY_MINOR: u32 = 1;

pub fn run_worker() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();
    let hello = read_worker_envelope(&mut reader, MAX_FRAME_BYTES)
        .map_err(io::Error::other)?
        .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "worker hello is required"))?;
    validate_hello(&hello)?;
    let generation = hello.generation;
    let negotiated_maximum = (hello.max_message_bytes as usize).min(MAX_FRAME_BYTES);
    let hello_reply = Envelope {
        protocol_major: WORKER_PROTOCOL_MAJOR,
        protocol_minor: WORKER_PROTOCOL_MINOR,
        worker: Worker::Delivery as i32,
        kind: MessageKind::Hello as i32,
        generation,
        request_id: hello.request_id,
        json_payload: Vec::new(),
        capabilities: vec![Capability {
            name: WORKER_CAPABILITY.to_owned(),
            major: 1,
            minor: WORKER_CAPABILITY_MINOR,
        }],
        max_message_bytes: negotiated_maximum as u32,
    };
    write_envelope(&mut writer, &hello_reply, negotiated_maximum)?;

    while let Some(envelope) =
        read_worker_envelope(&mut reader, MAX_FRAME_BYTES).map_err(io::Error::other)?
    {
        if envelope.worker != Worker::Delivery as i32
            || envelope.kind != MessageKind::Request as i32
            || envelope.generation != generation
            || envelope.protocol_minor > WORKER_PROTOCOL_MINOR
            || envelope.max_message_bytes as usize > MAX_FRAME_BYTES
            || envelope.json_payload.len() > negotiated_maximum
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "worker request is incompatible or stale",
            ));
        }
        let request: Request = serde_json::from_slice(&envelope.json_payload)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        if request.request_id != envelope.request_id {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "inner request ID does not match worker envelope",
            ));
        }
        let response = handle_frame(&envelope.json_payload);
        if response.request_id != envelope.request_id {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "inner response ID does not match worker envelope",
            ));
        }
        let payload = serde_json::to_vec(&response).map_err(io::Error::other)?;
        let reply = Envelope {
            protocol_major: WORKER_PROTOCOL_MAJOR,
            protocol_minor: WORKER_PROTOCOL_MINOR,
            worker: Worker::Delivery as i32,
            kind: MessageKind::Response as i32,
            generation,
            request_id: envelope.request_id,
            json_payload: payload,
            capabilities: Vec::new(),
            max_message_bytes: negotiated_maximum as u32,
        };
        write_envelope(&mut writer, &reply, negotiated_maximum)?;
    }
    Ok(())
}

fn validate_hello(hello: &Envelope) -> io::Result<()> {
    if hello.protocol_major != WORKER_PROTOCOL_MAJOR
        || hello.protocol_minor > WORKER_PROTOCOL_MINOR
        || hello.worker != Worker::Delivery as i32
        || hello.kind != MessageKind::Hello as i32
        || hello.generation == 0
        || !hello.json_payload.is_empty()
        || hello.max_message_bytes == 0
        || hello.max_message_bytes as usize > MAX_FRAME_BYTES
        || !hello
            .capabilities
            .iter()
            .any(|capability| capability.name == WORKER_CAPABILITY && capability.major == 1)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "worker hello is incompatible",
        ));
    }
    Ok(())
}

fn write_envelope(writer: &mut impl Write, envelope: &Envelope, maximum: usize) -> io::Result<()> {
    let frame = encode_worker_envelope(envelope, maximum).map_err(io::Error::other)?;
    writer.write_all(&frame)?;
    writer.flush()
}

fn handle_frame(frame: &[u8]) -> Response {
    match serde_json::from_slice::<Request>(frame) {
        Ok(request) => process_request(request),
        Err(error) => Response {
            version: PROTOCOL_VERSION,
            request_id: String::new(),
            output: Output::Error {
                code: "invalid_request".to_owned(),
                message: error.to_string(),
            },
        },
    }
}

fn process_request(request: Request) -> Response {
    let request_id = request.request_id;
    if request.version != PROTOCOL_VERSION {
        return error_response(
            request_id,
            "unsupported_version",
            "protocol version must be 1",
        );
    }
    if request_id.is_empty() {
        return error_response(
            request_id,
            "invalid_request_id",
            "request_id must not be empty",
        );
    }
    let output = match request.command {
        Command::Schedule { batch, claim_nonce } => match decide_batch(&batch, &claim_nonce) {
            Ok(Decision::Claims(decisions)) => Output::Scheduled { decisions },
            _ => error_output("invalid_batch", "batch failed validation"),
        },
        Command::Acknowledge { ack } => Output::Acknowledged {
            decision: decide_ack(&ack),
        },
        Command::ValidateCursor { ack } => match validate_cursor_ack(&ack) {
            Ok(decision) => Output::Cursor { decision },
            Err(error) => error_output("invalid_cursor_ack", &format!("{error:?}")),
        },
        Command::PlanReplay { request } => match plan_replay(&request) {
            Ok(decision) => Output::Replay { decision },
            Err(error) => error_output("invalid_replay", &format!("{error:?}")),
        },
        Command::DispatchLease { request } => Output::DispatchLease {
            decision: decide_dispatch_lease(&request),
        },
        Command::ReconcileEffect {
            operation_id,
            previous_generation,
            receipt,
        } => Output::ReconcileEffect {
            decision: decide_reclaim(&operation_id, previous_generation, &receipt),
        },
    };
    Response {
        version: PROTOCOL_VERSION,
        request_id,
        output,
    }
}

fn error_response(request_id: String, code: &str, message: &str) -> Response {
    Response {
        version: PROTOCOL_VERSION,
        request_id,
        output: error_output(code, message),
    }
}
fn error_output(code: &str, message: &str) -> Output {
    Output::Error {
        code: code.to_owned(),
        message: message.to_owned(),
    }
}
#[cfg(test)]
mod tests {
    use super::{handle_frame, process_request};
    use crate::{Command, Output, Request};

    #[test]
    fn schedule_request_returns_a_correlated_versioned_response() {
        let request = br#"{"version":1,"request_id":"r1","command":{"operation":"schedule","batch":{"now_ms":1,"owner_generation":3,"lease_ms":50,"limit":1,"jobs":[]},"claim_nonce":"n1"}}"#;
        let response = handle_frame(request);
        assert_eq!(response.version, 1);
        assert_eq!(response.request_id, "r1");
        assert!(matches!(response.output, Output::Scheduled { decisions } if decisions.is_empty()));
    }

    #[test]
    fn effect_reconciliation_is_available_through_the_worker_contract() {
        let response = process_request(Request {
            version: 1,
            request_id: "recover-1".to_owned(),
            command: Command::ReconcileEffect {
                operation_id: "job-1".to_owned(),
                previous_generation: 4,
                receipt: crate::EffectReceipt::Missing {
                    operation_id: "job-1".to_owned(),
                },
            },
        });
        assert!(matches!(
            response.output,
            Output::ReconcileEffect {
                decision: crate::ReclaimDecision::Park {
                    reason: crate::ReclaimParkReason::MissingReceipt
                }
            }
        ));
    }

    #[test]
    fn dispatch_preserves_the_original_versioned_json_response_shape() {
        let request = Request {
            version: 1,
            request_id: "r2".to_owned(),
            command: Command::Schedule {
                batch: crate::DispatchBatch {
                    now_ms: 1,
                    owner_generation: 1,
                    lease_ms: 50,
                    limit: 1,
                    jobs: vec![],
                },
                claim_nonce: "n2".to_owned(),
            },
        };
        let response = process_request(request);
        let json = serde_json::to_value(response).expect("serialize original response");
        assert_eq!(
            json.get("version").and_then(serde_json::Value::as_u64),
            Some(1)
        );
        assert_eq!(
            json.get("request_id").and_then(serde_json::Value::as_str),
            Some("r2")
        );
        assert!(json.get("output").is_some());
    }
}
