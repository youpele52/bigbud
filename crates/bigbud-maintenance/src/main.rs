use std::io::{self, Write};
use std::process::ExitCode;

use std::path::PathBuf;
use std::sync::Arc;

use bigbud_maintenance::{Context, Engine, MAX_FRAME_BYTES, ToolId, Worker as Maintenance};
use bigbud_protocol::{
    WORKER_PROTOCOL_MAJOR, WORKER_PROTOCOL_MINOR, encode_worker_envelope, read_worker_envelope,
    worker_v1::{Capability, Envelope, MessageKind, Worker},
};
use serde::Deserialize;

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
    let options = Options::parse()?;
    let generation = options.generation;
    let context = Arc::new(Context::from_process(options.qualify)?);
    let engine = options
        .state
        .map(|state| Engine::open(&state, Arc::clone(&context)))
        .transpose()?;
    let maintenance = Maintenance { context, engine };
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
            minor: 1,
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
        let payload = maintenance.handle_frame(&envelope.json_payload, generation)?;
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

struct Options {
    generation: u64,
    /// Turns the journal on. Only one worker may own a directory.
    state: Option<PathBuf>,
    /// Hidden: opens one unproven route for a gate G1 run in a disposable home folder.
    qualify: Option<ToolId>,
}

impl Options {
    fn parse() -> Result<Self, Box<dyn std::error::Error>> {
        const USAGE: &str =
            "expected --owner-generation <positive-integer> [--state-dir <absolute-path>]";
        let mut args = std::env::args_os().skip(1);
        let (mut generation, mut state, mut qualify) = (None, None, None);
        while let Some(flag) = args.next() {
            let value = args.next().ok_or(USAGE)?;
            match flag.to_str() {
                Some("--owner-generation") if generation.is_none() => {
                    let value = value.to_str().ok_or(USAGE)?;
                    generation = Some(value.parse::<u64>()?).filter(|value| *value > 0);
                }
                Some("--state-dir") if state.is_none() => state = Some(PathBuf::from(value)),
                Some("--qualify") if qualify.is_none() => {
                    let tool = serde_json::Value::from(value.to_str().ok_or(USAGE)?);
                    qualify = Some(serde_json::from_value(tool)?);
                }
                _ => return Err(USAGE.into()),
            }
        }
        Ok(Self {
            generation: generation.ok_or(USAGE)?,
            state,
            qualify,
        })
    }
}
