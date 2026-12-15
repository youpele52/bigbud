use crate::generated::worker_v1::{Capability, Envelope, MessageKind, Worker};
use crate::{
    DEFAULT_MAX_WORKER_MESSAGE_BYTES, WorkerProtocolError, decode_worker_envelope,
    encode_worker_envelope, read_worker_envelope,
};

fn envelope() -> Envelope {
    Envelope {
        protocol_major: 1,
        protocol_minor: 0,
        worker: Worker::Delivery.into(),
        kind: MessageKind::Request.into(),
        generation: 7,
        request_id: "req-1".to_owned(),
        json_payload: br#"{"operation":"dispatch"}"#.to_vec(),
        capabilities: vec![Capability {
            name: "delivery.dispatch".to_owned(),
            major: 1,
            minor: 0,
        }],
        max_message_bytes: 4096,
    }
}

#[test]
fn envelope_round_trips_and_matches_stable_golden_bytes() {
    let encoded = encode_worker_envelope(&envelope(), DEFAULT_MAX_WORKER_MESSAGE_BYTES)
        .expect("encode envelope");
    assert_eq!(
        decode_worker_envelope(&encoded, 4096).expect("decode envelope"),
        envelope()
    );
    assert_eq!(
        hex(&encoded),
        "00000043080118012002280732057265712d313a187b226f7065726174696f6e223a226469737061746368227d42150a1164656c69766572792e64697370617463681001488020"
    );
}

#[test]
fn rejects_oversized_truncated_and_incompatible_envelopes() {
    let encoded = encode_worker_envelope(&envelope(), 4096).expect("encode");
    assert!(matches!(
        decode_worker_envelope(&encoded, 8),
        Err(WorkerProtocolError::Oversized { .. })
    ));
    assert!(matches!(
        decode_worker_envelope(&encoded[..encoded.len() - 1], 4096),
        Err(WorkerProtocolError::InvalidLength)
    ));

    let mut incompatible = envelope();
    incompatible.protocol_major = 2;
    assert!(matches!(
        encode_worker_envelope(&incompatible, 4096),
        Err(WorkerProtocolError::InvalidEnvelope(_))
    ));
}

#[test]
fn rejects_non_utf8_payload_and_unbounded_request_ids() {
    let mut invalid_json = envelope();
    invalid_json.json_payload = vec![0xff];
    assert!(matches!(
        encode_worker_envelope(&invalid_json, 4096),
        Err(WorkerProtocolError::InvalidEnvelope(_))
    ));
    let mut invalid_id = envelope();
    invalid_id.request_id = "x".repeat(129);
    assert!(matches!(
        encode_worker_envelope(&invalid_id, 4096),
        Err(WorkerProtocolError::InvalidEnvelope(_))
    ));
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
fn bounded_reader_handles_complete_truncated_and_oversized_frames() {
    use std::io::Cursor;

    let encoded = encode_worker_envelope(&envelope(), 4096).expect("encode");
    let mut complete = Cursor::new(encoded.clone());
    assert_eq!(
        read_worker_envelope(&mut complete, 4096).expect("read"),
        Some(envelope())
    );
    assert_eq!(
        read_worker_envelope(&mut complete, 4096).expect("eof"),
        None
    );

    let mut truncated = Cursor::new(encoded[..3].to_vec());
    assert!(read_worker_envelope(&mut truncated, 4096).is_err());

    let mut oversized = Cursor::new(5_u32.to_be_bytes().to_vec());
    assert!(read_worker_envelope(&mut oversized, 4).is_err());
}
