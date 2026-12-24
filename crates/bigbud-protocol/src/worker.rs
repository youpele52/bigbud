use prost::Message;
use thiserror::Error;

use crate::generated::worker_v1::{Envelope, MessageKind, Worker};

pub const WORKER_PROTOCOL_MAJOR: u32 = 1;
pub const WORKER_PROTOCOL_MINOR: u32 = 0;
pub const DEFAULT_MAX_WORKER_MESSAGE_BYTES: usize = 1024 * 1024;
pub const MAX_WORKER_REQUEST_ID_BYTES: usize = 128;
pub const MAX_WORKER_CAPABILITIES: usize = 64;

#[derive(Debug, Error)]
pub enum WorkerProtocolError {
    #[error("worker message exceeds limit: {actual} bytes (maximum {maximum})")]
    Oversized { actual: usize, maximum: usize },
    #[error("worker frame length does not match the encoded payload")]
    InvalidLength,
    #[error("invalid worker envelope: {0}")]
    InvalidEnvelope(&'static str),
    #[error("worker protobuf decode failed: {0}")]
    Decode(#[from] prost::DecodeError),
    #[error("worker protobuf encode failed: {0}")]
    Encode(#[from] prost::EncodeError),
}

/// Encode one protobuf envelope with a four-byte big-endian size prefix.
/// `maximum` bounds protobuf bytes, excluding the prefix.
pub fn encode_worker_envelope(
    envelope: &Envelope,
    maximum: usize,
) -> Result<Vec<u8>, WorkerProtocolError> {
    validate_envelope(envelope)?;
    let maximum = effective_maximum(maximum);
    let length = envelope.encoded_len();
    if length > maximum {
        return Err(WorkerProtocolError::Oversized {
            actual: length,
            maximum,
        });
    }
    let prefix = u32::try_from(length).map_err(|_| WorkerProtocolError::Oversized {
        actual: length,
        maximum,
    })?;
    let mut encoded = Vec::with_capacity(length.saturating_add(4));
    encoded.extend_from_slice(&prefix.to_be_bytes());
    envelope.encode(&mut encoded)?;
    Ok(encoded)
}

/// Decode exactly one length-prefixed envelope, checking bounds before protobuf allocation.
pub fn decode_worker_envelope(
    encoded: &[u8],
    maximum: usize,
) -> Result<Envelope, WorkerProtocolError> {
    let maximum = effective_maximum(maximum);
    let prefix = encoded.get(..4).ok_or(WorkerProtocolError::InvalidLength)?;
    let length_bytes: [u8; 4] = prefix
        .try_into()
        .map_err(|_| WorkerProtocolError::InvalidLength)?;
    let length = usize::try_from(u32::from_be_bytes(length_bytes)).map_err(|_| {
        WorkerProtocolError::Oversized {
            actual: encoded.len(),
            maximum,
        }
    })?;
    if length > maximum {
        return Err(WorkerProtocolError::Oversized {
            actual: length,
            maximum,
        });
    }
    if encoded.len() != length.saturating_add(4) {
        return Err(WorkerProtocolError::InvalidLength);
    }
    let bytes = encoded.get(4..).ok_or(WorkerProtocolError::InvalidLength)?;
    let envelope = Envelope::decode(bytes)?;
    validate_envelope(&envelope)?;
    Ok(envelope)
}

fn effective_maximum(maximum: usize) -> usize {
    maximum.min(DEFAULT_MAX_WORKER_MESSAGE_BYTES)
}

fn validate_envelope(envelope: &Envelope) -> Result<(), WorkerProtocolError> {
    if envelope.protocol_major != WORKER_PROTOCOL_MAJOR {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "unsupported major version",
        ));
    }
    if Worker::try_from(envelope.worker)
        .map(|worker| worker == Worker::Unspecified)
        .unwrap_or(true)
    {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "worker value is invalid",
        ));
    }
    if MessageKind::try_from(envelope.kind)
        .map(|kind| kind == MessageKind::Unspecified)
        .unwrap_or(true)
    {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "message kind value is invalid",
        ));
    }
    if envelope.request_id.is_empty() || envelope.request_id.len() > MAX_WORKER_REQUEST_ID_BYTES {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "request ID length is invalid",
        ));
    }
    if envelope.request_id.chars().any(char::is_control) {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "request ID contains control characters",
        ));
    }
    if envelope.capabilities.len() > MAX_WORKER_CAPABILITIES {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "too many capabilities",
        ));
    }
    if envelope.max_message_bytes == 0
        || envelope.max_message_bytes as usize > DEFAULT_MAX_WORKER_MESSAGE_BYTES
    {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "advertised message limit is invalid",
        ));
    }
    if envelope
        .capabilities
        .iter()
        .any(|capability| capability.name.is_empty() || capability.name.len() > 128)
    {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "capability name length is invalid",
        ));
    }
    if envelope.json_payload.len() > DEFAULT_MAX_WORKER_MESSAGE_BYTES {
        return Err(WorkerProtocolError::Oversized {
            actual: envelope.json_payload.len(),
            maximum: DEFAULT_MAX_WORKER_MESSAGE_BYTES,
        });
    }
    if !envelope.json_payload.is_empty() && std::str::from_utf8(&envelope.json_payload).is_err() {
        return Err(WorkerProtocolError::InvalidEnvelope(
            "payload is not UTF-8 JSON",
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "worker.tests.rs"]
mod tests;

/// Read one length-prefixed worker envelope, rejecting the size before allocating its payload.
pub fn read_worker_envelope<R: std::io::Read>(
    reader: &mut R,
    maximum: usize,
) -> std::io::Result<Option<Envelope>> {
    let mut prefix = [0_u8; 4];
    let first_byte = prefix.get_mut(..1).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            WorkerProtocolError::InvalidLength,
        )
    })?;
    let first = reader.read(first_byte)?;
    if first == 0 {
        return Ok(None);
    }
    let rest = prefix.get_mut(1..).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            WorkerProtocolError::InvalidLength,
        )
    })?;
    reader.read_exact(rest)?;
    let length = usize::try_from(u32::from_be_bytes(prefix)).map_err(std::io::Error::other)?;
    let maximum = effective_maximum(maximum);
    if length > maximum {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            WorkerProtocolError::Oversized {
                actual: length,
                maximum,
            },
        ));
    }
    let mut encoded = Vec::with_capacity(length.saturating_add(4));
    encoded.extend_from_slice(&prefix);
    encoded.resize(length.saturating_add(4), 0);
    reader.read_exact(encoded.get_mut(4..).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            WorkerProtocolError::InvalidLength,
        )
    })?)?;
    decode_worker_envelope(&encoded, maximum)
        .map(Some)
        .map_err(std::io::Error::other)
}
