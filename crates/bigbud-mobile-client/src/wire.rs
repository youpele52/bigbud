//! Effect JSON transport framing. Payloads borrow the input, never a cloned JSON tree.
use bigbud_mobile_protocol::{DEFAULT_CLIENT_RECEIVE_BYTES, DEFAULT_CLIENT_SEND_BYTES};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::borrow::Cow;

#[derive(Debug, thiserror::Error, Eq, PartialEq)]
pub enum FrameError {
    #[error("message exceeds the transport budget")]
    TooLarge,
    #[error("malformed RPC message")]
    Invalid,
    #[error("unsupported recovery revision or route")]
    Incompatible,
}

/// One accumulator per incoming message. A rejected message must be discarded in full.
pub struct Incoming {
    bytes: Vec<u8>,
    limit: usize,
}
impl Incoming {
    pub fn new(negotiated: usize, declared: Option<u64>) -> Result<Self, FrameError> {
        let limit = negotiated.min(DEFAULT_CLIENT_RECEIVE_BYTES);
        if declared.is_some_and(|size| size > limit as u64) {
            return Err(FrameError::TooLarge);
        }
        Ok(Self {
            bytes: Vec::new(),
            limit,
        })
    }
    pub fn append(&mut self, data: &[u8]) -> Result<(), FrameError> {
        if data.len() > self.limit.saturating_sub(self.bytes.len()) {
            self.limit = 0;
            self.bytes.clear();
            return Err(FrameError::TooLarge);
        }
        self.bytes.extend_from_slice(data);
        Ok(())
    }
    pub fn finish(self) -> Result<Vec<u8>, FrameError> {
        if self.bytes.is_empty() {
            return Err(FrameError::Invalid);
        }
        Ok(self.bytes)
    }
}

fn identity(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.encode_utf16().count() <= 256
}

pub fn baseline_request(
    id: &str,
    attempt: &str,
    thread: Option<&str>,
) -> Result<Vec<u8>, FrameError> {
    if !identity(id) || !identity(attempt) || thread.is_some_and(|t| !identity(t)) {
        return Err(FrameError::Invalid);
    }
    let mut payload = serde_json::json!({"recoveryAttemptId":attempt});
    if let Some(thread) = thread {
        payload
            .as_object_mut()
            .ok_or(FrameError::Invalid)?
            .insert("selectedThreadId".into(), thread.into());
    }
    let body = serde_json::to_vec(&serde_json::json!({
        "_tag": "Request",
        "id": id,
        "tag": "mobile.recovery.getBaseline",
        "payload": payload,
        "headers": []
    }))
    .map_err(|_| FrameError::Invalid)?;
    if body.len() > DEFAULT_CLIENT_SEND_BYTES {
        return Err(FrameError::TooLarge);
    }
    Ok(body)
}

#[derive(Deserialize)]
#[serde(transparent)]
struct Identifier<'a>(#[serde(borrow)] Cow<'a, str>);

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(rename = "_tag")]
    kind: &'a str,
    #[serde(rename = "requestId")]
    #[serde(borrow)]
    id: Option<Identifier<'a>>,
    #[serde(borrow)]
    values: Option<&'a RawValue>,
    #[serde(borrow)]
    exit: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct ExitEnvelope<'a> {
    #[serde(rename = "_tag")]
    kind: &'a str,
    #[serde(borrow)]
    cause: Option<&'a RawValue>,
}

/// The envelope stays borrowed, including the distinction between absent and null values.
#[derive(PartialEq, Eq, Debug)]
pub enum ExitKind {
    Success,
    PermanentBaselineFailure,
    Failure,
}

#[derive(Deserialize)]
struct FailureCause<'a> {
    #[serde(rename = "_tag")]
    kind: &'a str,
    #[serde(borrow)]
    error: Option<&'a RawValue>,
}
#[derive(Deserialize)]
struct BaselineFailure<'a> {
    #[serde(rename = "_tag")]
    kind: &'a str,
    retryable: Option<bool>,
}

struct Causes;
impl<'de> serde::de::Visitor<'de> for Causes {
    type Value = ExitKind;
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Effect failure causes")
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<ExitKind, A::Error> {
        let mut kind = ExitKind::Failure;
        while let Some(cause) = seq.next_element::<FailureCause>()? {
            if cause.kind == "Fail"
                && let Some(raw) = cause.error
                && let Ok(BaselineFailure {
                    kind: "MobileRecoveryBaselineError",
                    retryable: Some(false),
                }) = serde_json::from_str(raw.get())
            {
                kind = ExitKind::PermanentBaselineFailure;
            }
        }
        Ok(kind)
    }
}
fn exit_kind(exit: &RawValue) -> Result<ExitKind, FrameError> {
    let decoded: ExitEnvelope =
        serde_json::from_str(exit.get()).map_err(|_| FrameError::Invalid)?;
    match (decoded.kind, decoded.cause) {
        ("Success", None) => Ok(ExitKind::Success),
        ("Failure", Some(raw)) => serde::Deserializer::deserialize_seq(
            &mut serde_json::Deserializer::from_str(raw.get()),
            Causes,
        )
        .map_err(|_| FrameError::Invalid),
        _ => Err(FrameError::Invalid),
    }
}

pub enum Response<'a> {
    Pong,
    Chunk {
        id: Cow<'a, str>,
        values: &'a RawValue,
    },
    Exit {
        id: Cow<'a, str>,
        exit: &'a RawValue,
        kind: ExitKind,
    },
}

/// Decodes a single envelope. The caller must route its id before parsing its payload.
pub fn response(data: &[u8]) -> Result<Response<'_>, FrameError> {
    if data.len() > DEFAULT_CLIENT_RECEIVE_BYTES {
        return Err(FrameError::TooLarge);
    }
    let msg: Envelope = serde_json::from_slice(data).map_err(|_| FrameError::Invalid)?;
    match (msg.kind, msg.id.map(|v| v.0), msg.values, msg.exit) {
        ("Pong", None, None, None) => Ok(Response::Pong),
        ("Chunk", Some(id), Some(values), None)
            if identity(&id)
                && values
                    .get()
                    .strip_prefix('[')
                    .is_some_and(|v| !v.trim_start().starts_with(']')) =>
        {
            Ok(Response::Chunk { id, values })
        }
        ("Exit", Some(id), None, Some(exit)) if identity(&id) && exit.get().starts_with('{') => {
            Ok(Response::Exit {
                id,
                exit,
                kind: exit_kind(exit)?,
            })
        }
        _ => Err(FrameError::Invalid),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    version: u32,
    route: &'a str,
    #[serde(borrow)]
    server_epoch: Cow<'a, str>,
    #[serde(borrow)]
    recovery_attempt_id: Cow<'a, str>,
    #[serde(rename = "type")]
    kind: &'a str,
    through_sequence: Option<u64>,
    reason: Option<&'a str>,
    #[serde(borrow)]
    batch_id: Option<Identifier<'a>>,
    #[serde(borrow)]
    events: Option<&'a RawValue>,
}

pub struct Recovery<'a> {
    pub attempt: Cow<'a, str>,
    pub epoch: Cow<'a, str>,
    pub frame: Frame<'a>,
}
pub enum Frame<'a> {
    CaughtUp(u64),
    Resync(&'a str),
    Batch {
        id: Cow<'a, str>,
        events: &'a RawValue,
    },
}

/// Count without materializing the event list. Event schema validation belongs to projection.
struct Events;
impl<'de> serde::de::Visitor<'de> for Events {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("at most 500 events")
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let mut count = 0;
        while let Some(event) = seq.next_element::<&RawValue>()? {
            count += 1;
            if count > 500 || !event.get().starts_with('{') {
                return Err(serde::de::Error::custom("invalid batch"));
            }
        }
        Ok(())
    }
}

pub fn recovery(data: &[u8]) -> Result<Recovery<'_>, FrameError> {
    if data.len() > 256 * 1024 {
        return Err(FrameError::TooLarge);
    }
    let h: Header = serde_json::from_slice(data).map_err(|_| FrameError::Invalid)?;
    if h.version != 1 || h.route != "direct-unmanaged" {
        return Err(FrameError::Incompatible);
    }
    if !identity(&h.server_epoch) || !identity(&h.recovery_attempt_id) {
        return Err(FrameError::Invalid);
    }
    let frame = match h.kind {
        "caught-up" => Frame::CaughtUp(h.through_sequence.ok_or(FrameError::Invalid)?),
        "resync-required" => match h.reason {
            Some(reason @ ("gap" | "overflow" | "unavailable" | "invalid-cursor" | "timeout")) => {
                Frame::Resync(reason)
            }
            _ => return Err(FrameError::Invalid),
        },
        "batch" => {
            let id = h
                .batch_id
                .map(|v| v.0)
                .filter(|id| identity(id))
                .ok_or(FrameError::Invalid)?;
            let events = h.events.ok_or(FrameError::Invalid)?;
            serde::Deserializer::deserialize_seq(
                &mut serde_json::Deserializer::from_str(events.get()),
                Events,
            )
            .map_err(|_| FrameError::Invalid)?;
            Frame::Batch { id, events }
        }
        _ => return Err(FrameError::Invalid),
    };
    Ok(Recovery {
        attempt: h.recovery_attempt_id,
        epoch: h.server_epoch,
        frame,
    })
}
