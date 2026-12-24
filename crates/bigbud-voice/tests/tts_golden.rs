use bigbud_voice::protocol::{Envelope, read_envelope, write_envelope};

#[test]
fn desktop_tts_frames_round_trip_with_native_codec() {
    let frames: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../../protocol/voice/tts.golden.json"))
            .expect("parse shared TTS fixtures");
    assert_eq!(frames.len(), 2);
    for frame in frames {
        let mut header: Vec<u8> =
            serde_json::from_value(frame["header"].clone()).expect("frame header");
        let json = frame["json"].as_str().expect("frame payload").to_owned();
        header.extend_from_slice(json.as_bytes());
        let envelope = Envelope { json };
        let mut encoded = Vec::new();
        write_envelope(&mut encoded, &envelope).expect("encode TTS frame");
        assert_eq!(encoded, header);
        let mut reader = header.as_slice();
        assert_eq!(
            read_envelope(&mut reader).expect("decode TTS frame"),
            Some(envelope)
        );
        assert!(reader.is_empty());
    }
}
