#![expect(
    clippy::panic_in_result_fn,
    reason = "test assertions report mismatches; ? propagates setup failures"
)]

use bigbud_mobile_client::wire::{
    Frame, FrameError, Incoming, Response, baseline_request, recovery, response,
};
use bigbud_mobile_protocol::DEFAULT_CLIENT_RECEIVE_BYTES;
use serde_json::json;

#[test]
fn refuse_oversized_lengths_and_discard_partial_messages() -> Result<(), FrameError> {
    assert!(matches!(
        Incoming::new(usize::MAX, Some(u64::MAX)),
        Err(FrameError::TooLarge)
    ));
    let mut full = Incoming::new(usize::MAX, Some(DEFAULT_CLIENT_RECEIVE_BYTES as u64))?;
    full.append(&vec![0; DEFAULT_CLIENT_RECEIVE_BYTES])?;
    assert_eq!(full.finish()?.len(), DEFAULT_CLIENT_RECEIVE_BYTES);
    let mut partial = Incoming::new(8, None)?;
    partial.append(b"1234")?;
    assert_eq!(partial.append(b"56789"), Err(FrameError::TooLarge));
    assert_eq!(partial.finish(), Err(FrameError::Invalid));
    Ok(())
}

#[test]
fn request_and_response_keep_string_ids() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = baseline_request("9007199254740993", "a", None)?;
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&bytes)?,
        json!({"_tag":"Request","id":"9007199254740993","tag":"mobile.recovery.getBaseline","payload":{"recoveryAttemptId":"a"},"headers":[]})
    );
    assert!(matches!(
        response(br#"{"_tag":"Exit","requestId":"01","exit":{"_tag":"Success","value":null}}"#),
        Ok(Response::Exit { id, .. }) if id == "01"
    ));
    assert!(matches!(
        response(br#"{"_tag":"Chunk","requestId":"01","values":[{}]}"#),
        Ok(Response::Chunk { id, .. }) if id == "01"
    ));
    for invalid in [
        r#"{"_tag":"Chunk","requestId":"01","values":[]}"#,
        r#"{"_tag":"Exit","requestId":1,"exit":{}}"#,
        "{",
        "[]",
    ] {
        assert!(response(invalid.as_bytes()).is_err());
    }
    Ok(())
}

#[test]
fn recovery_limits_apply_to_the_inner_frame() -> Result<(), FrameError> {
    let batch = |count| {
        json!({"version":1,"route":"direct-unmanaged","recoveryAttemptId":"a","serverEpoch":"e","type":"batch","batchId":"b","events":vec![json!({"sequence":1});count]}).to_string()
    };
    let mut bytes = batch(500).into_bytes();
    bytes.resize(256 * 1024, b' ');
    assert!(matches!(
        recovery(&bytes)?.frame,
        Frame::Batch { id, .. } if id == "b"
    ));
    bytes.push(b' ');
    assert!(matches!(recovery(&bytes), Err(FrameError::TooLarge)));
    assert!(recovery(batch(501).as_bytes()).is_err());
    Ok(())
}

#[test]
fn recovery_variants_preserve_epoch_attempt_and_sequence() -> Result<(), FrameError> {
    for reason in [
        "timeout",
        "invalid-cursor",
        "gap",
        "overflow",
        "unavailable",
    ] {
        let msg=json!({"version":1,"route":"direct-unmanaged","recoveryAttemptId":"a","serverEpoch":"e","type":"resync-required","reason":reason}).to_string();
        let decoded = recovery(msg.as_bytes())?;
        assert_eq!(
            (decoded.attempt.as_ref(), decoded.epoch.as_ref()),
            ("a", "e")
        );
        assert!(matches!(decoded.frame, Frame::Resync(value) if value==reason));
    }
    let msg = |v| {
        json!({"version":v,"route":"direct-unmanaged","recoveryAttemptId":"a","serverEpoch":"e","type":"caught-up","throughSequence":9007199254740993_u64}).to_string()
    };
    assert!(matches!(
        recovery(msg(1).as_bytes())?.frame,
        Frame::CaughtUp(9007199254740993)
    ));
    assert!(matches!(
        recovery(msg(2).as_bytes()),
        Err(FrameError::Incompatible)
    ));
    Ok(())
}

#[test]
fn escaped_identifiers_round_trip_without_altering_plain_ids() -> Result<(), FrameError> {
    let attempt = r#"attempt\one"two"#;
    let epoch = r#"epoch\three"#;
    let input = json!({
        "version": 1, "route": "direct-unmanaged", "type": "batch",
        "recoveryAttemptId": attempt, "serverEpoch": epoch,
        "batchId": attempt, "events": [{"sequence": 1}]
    })
    .to_string();
    let frame = recovery(input.as_bytes())?;
    assert_eq!(frame.attempt, attempt);
    assert_eq!(frame.epoch, epoch);
    assert!(matches!(frame.frame, Frame::Batch { id, .. } if id == attempt));
    let message = json!({"_tag":"Chunk", "requestId":attempt, "values":[{}]}).to_string();
    assert!(matches!(response(message.as_bytes())?,Response::Chunk{id,..} if id==attempt));
    Ok(())
}

#[test]
fn permanent_baseline_failure_is_not_an_ordinary_rpc_failure() {
    use bigbud_mobile_client::wire::ExitKind;
    let message = |retryable: bool| {
        json!({
        "_tag":"Exit", "requestId":"01", "exit": {"_tag":"Failure", "cause":[
            {"_tag":"Fail","error":{"_tag":"MobileRecoveryBaselineError", "message":"too large", "retryable":retryable}}
        ]}
    }).to_string()
    };
    assert!(matches!(
        response(message(false).as_bytes()),
        Ok(Response::Exit {
            kind: ExitKind::PermanentBaselineFailure,
            ..
        })
    ));
    assert!(matches!(
        response(message(true).as_bytes()),
        Ok(Response::Exit {
            kind: ExitKind::Failure,
            ..
        })
    ));
    assert!(response(br#"{"_tag":"Exit","requestId":"1","exit":{}}"#).is_err());
}
