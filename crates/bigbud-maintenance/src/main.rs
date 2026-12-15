use std::io::{self, Write};
use std::process::ExitCode;

use bigbud_maintenance::handle_frame;
use bigbud_protocol::{
    WORKER_PROTOCOL_MAJOR, WORKER_PROTOCOL_MINOR, encode_worker_envelope, read_worker_envelope,
    worker_v1::{Capability, Envelope, MessageKind, Worker},
};
use serde::Deserialize;

const MAX_FRAME_BYTES: usize = 64 * 1024;
const WORKER_CAPABILITY: &str = "maintenance.v1";

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(error) => {
            eprintln!("bigbud-maintenance: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<ExitCode, Box<dyn std::error::Error>> {
    let generation = parse_generation()?;
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let stdout = io::stdout();
    let mut output = stdout.lock();
    let hello =
        read_worker_envelope(&mut input, MAX_FRAME_BYTES)?.ok_or("worker hello is required")?;
    validate_hello(&hello, generation)?;
    let negotiated_maximum = (hello.max_message_bytes as usize).min(MAX_FRAME_BYTES);
    let hello_reply = Envelope {
        protocol_major: WORKER_PROTOCOL_MAJOR,
        protocol_minor: WORKER_PROTOCOL_MINOR,
        worker: Worker::Maintenance as i32,
        kind: MessageKind::Hello as i32,
        generation,
        request_id: hello.request_id,
        json_payload: Vec::new(),
        capabilities: vec![Capability {
            name: WORKER_CAPABILITY.to_owned(),
            major: 1,
            minor: 0,
        }],
        max_message_bytes: negotiated_maximum as u32,
    };
    write_envelope(&mut output, &hello_reply, negotiated_maximum)?;

    while let Some(envelope) = read_worker_envelope(&mut input, MAX_FRAME_BYTES)? {
        if envelope.worker != Worker::Maintenance as i32
            || envelope.kind != MessageKind::Request as i32
            || envelope.generation != generation
            || envelope.protocol_minor > WORKER_PROTOCOL_MINOR
            || envelope.max_message_bytes as usize > MAX_FRAME_BYTES
            || envelope.json_payload.len() > negotiated_maximum
        {
            return Err("worker request is incompatible or stale".into());
        }
        let identity: InnerIdentity = serde_json::from_slice(&envelope.json_payload)?;
        if identity.request_id != envelope.request_id || identity.owner_generation != generation {
            return Err("inner request identity does not match worker envelope".into());
        }
        let response = handle_frame(&envelope.json_payload, generation)?;
        let payload = response
            .strip_suffix(b"\n")
            .ok_or("maintenance response is not terminated")?
            .to_vec();
        let identity: InnerIdentity = serde_json::from_slice(&payload)?;
        if identity.request_id != envelope.request_id || identity.owner_generation != generation {
            return Err("inner response identity does not match worker envelope".into());
        }
        let reply = Envelope {
            protocol_major: WORKER_PROTOCOL_MAJOR,
            protocol_minor: WORKER_PROTOCOL_MINOR,
            worker: Worker::Maintenance as i32,
            kind: MessageKind::Response as i32,
            generation,
            request_id: envelope.request_id,
            json_payload: payload,
            capabilities: Vec::new(),
            max_message_bytes: negotiated_maximum as u32,
        };
        write_envelope(&mut output, &reply, negotiated_maximum)?;
    }
    Ok(ExitCode::SUCCESS)
}

#[derive(Deserialize)]
struct InnerIdentity {
    request_id: String,
    owner_generation: u64,
}

fn validate_hello(hello: &Envelope, generation: u64) -> Result<(), Box<dyn std::error::Error>> {
    if hello.protocol_major != WORKER_PROTOCOL_MAJOR
        || hello.protocol_minor > WORKER_PROTOCOL_MINOR
        || hello.worker != Worker::Maintenance as i32
        || hello.kind != MessageKind::Hello as i32
        || hello.generation != generation
        || !hello.json_payload.is_empty()
        || hello.max_message_bytes == 0
        || hello.max_message_bytes as usize > MAX_FRAME_BYTES
        || !hello
            .capabilities
            .iter()
            .any(|capability| capability.name == WORKER_CAPABILITY && capability.major == 1)
    {
        return Err("worker hello is incompatible or stale".into());
    }
    Ok(())
}

fn write_envelope(writer: &mut impl Write, envelope: &Envelope, maximum: usize) -> io::Result<()> {
    let frame = encode_worker_envelope(envelope, maximum).map_err(io::Error::other)?;
    writer.write_all(&frame)?;
    writer.flush()
}

fn parse_generation() -> Result<u64, Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let flag = args.next();
    let value = args.next();
    if args.next().is_some() || flag.as_deref() != Some(std::ffi::OsStr::new("--owner-generation"))
    {
        return Err("expected --owner-generation <positive-integer>".into());
    }
    let generation = value
        .ok_or("owner generation is required")?
        .into_string()
        .map_err(|_| "owner generation must be UTF-8")?
        .parse::<u64>()?;
    if generation == 0 {
        return Err("owner generation must be positive".into());
    }
    Ok(generation)
}
