use super::Worker;
use crate::MAX_FRAME_BYTES;
use crate::context::fixture::Sandbox;
use crate::protocol::{FailureDecision, FailureEvidence, FailureInput, FailurePhase, Outcome};
use std::sync::Arc;

fn worker(sandbox: &Sandbox) -> Worker {
    Worker {
        context: Arc::new(sandbox.context.clone()),
        engine: None,
    }
}

#[test]
fn protocol_rejects_malformed_and_oversized_requests() {
    let sandbox = Sandbox::new();
    let worker = worker(&sandbox);
    assert!(worker.handle_frame(b"not-json", 7).is_err());
    assert_eq!(
        worker.handle_frame(&vec![b' '; MAX_FRAME_BYTES + 1], 7),
        Err("request frame exceeds the configured byte limit")
    );
}

#[test]
fn a_worker_without_a_journal_refuses_journaled_actions() {
    let sandbox = Sandbox::new();
    let frame = br#"{"protocol_version":1,"request_id":"r","owner_generation":7,
        "action":"status","input":{"operation_id":"one"}}"#;
    let response = worker(&sandbox).handle_frame(frame, 7).expect("answer");
    let response: serde_json::Value = serde_json::from_slice(&response).expect("JSON");
    assert_eq!(response["outcome"]["kind"], "error");
    assert_eq!(response["outcome"]["data"]["code"], "invalid_request");
}

#[test]
fn an_unknown_installer_is_an_answer_and_not_an_error() {
    let sandbox = Sandbox::new();
    let path = sandbox.write("elsewhere/gh", "gh");
    let frame = serde_json::json!({
        "protocol_version": 1, "request_id": "r", "owner_generation": 7, "action": "identify",
        "input": {
            "installation_id": "gh", "tool": "git_hub_cli",
            "launcher_path": path, "manager_path": null,
        },
    });
    let response = worker(&sandbox)
        .handle_frame(frame.to_string().as_bytes(), 7)
        .expect("answer");
    let response: serde_json::Value = serde_json::from_slice(&response).expect("JSON");
    let data = &response["outcome"]["data"];
    assert_eq!(response["outcome"]["kind"], "identified");
    assert_eq!(data["proof"], serde_json::Value::Null);
    assert_eq!(data["update_enabled"], false);
    if cfg!(unix) {
        assert_eq!(data["reason_code"], "unknown_installer");
    }
}

#[test]
fn typed_failure_evidence_does_not_turn_warnings_or_disconnects_into_incidents() {
    for (evidence, reconciled, expected) in [
        (FailureEvidence::Warning, false, FailureDecision::Quiet),
        (
            FailureEvidence::ConnectionLost,
            false,
            FailureDecision::Quiet,
        ),
        (
            FailureEvidence::UncertainWrite,
            false,
            FailureDecision::DeferredUncertain,
        ),
        (
            FailureEvidence::UncertainWrite,
            true,
            FailureDecision::TerminalIncident,
        ),
    ] {
        let decision = super::classify_failure(FailureInput {
            operation_id: "operation-1".to_owned(),
            attempt_id: "attempt-1".to_owned(),
            phase: FailurePhase::Install,
            evidence,
            reconciliation_complete: reconciled,
            evidence_digest: "sha256:fixture".to_owned(),
        });
        assert_eq!(decision, Outcome::FailureClassified(expected));
    }
}
