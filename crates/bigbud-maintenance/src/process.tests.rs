use super::{handle_frame, read_bounded_frame};
use crate::MAX_FRAME_BYTES;
use std::io::Cursor;

#[test]
fn reads_one_bounded_ndjson_line_without_consuming_the_next() {
    let mut input = Cursor::new(b"{\"a\":1}\n{\"a\":2}\n".to_vec());
    let first = read_bounded_frame(&mut input);
    assert_eq!(first, Ok(Some(br#"{"a":1}"#.to_vec())));
    let second = read_bounded_frame(&mut input);
    assert_eq!(second, Ok(Some(br#"{"a":2}"#.to_vec())));
    assert_eq!(read_bounded_frame(&mut input), Ok(None));
}

#[test]
fn oversized_frame_fails_before_json_decoding() {
    let input = vec![b'x'; MAX_FRAME_BYTES + 1];
    let result = read_bounded_frame(&mut Cursor::new(input));
    assert_eq!(
        result,
        Err("request frame exceeds the configured byte limit")
    );
}

#[test]
fn protocol_rejects_malformed_and_oversized_requests() {
    assert!(handle_frame(b"not-json", 7).is_err());
    assert_eq!(
        handle_frame(&vec![b' '; MAX_FRAME_BYTES + 1], 7),
        Err("request frame exceeds the configured byte limit")
    );
}

#[test]
fn typed_failure_evidence_does_not_turn_warnings_or_disconnects_into_incidents() {
    use super::classify_failure;
    use crate::protocol::{FailureDecision, FailureEvidence, FailureInput, FailurePhase, Outcome};

    let make_input = |evidence, reconciliation_complete| FailureInput {
        operation_id: "operation-1".to_owned(),
        attempt_id: "attempt-1".to_owned(),
        phase: FailurePhase::Install,
        evidence,
        reconciliation_complete,
        evidence_digest: "sha256:fixture".to_owned(),
    };
    assert_eq!(
        classify_failure(make_input(FailureEvidence::Warning, false)),
        Outcome::FailureClassified(FailureDecision::Quiet)
    );
    assert_eq!(
        classify_failure(make_input(FailureEvidence::ConnectionLost, false)),
        Outcome::FailureClassified(FailureDecision::Quiet)
    );
    assert_eq!(
        classify_failure(make_input(FailureEvidence::UncertainWrite, false)),
        Outcome::FailureClassified(FailureDecision::DeferredUncertain)
    );
    assert_eq!(
        classify_failure(make_input(FailureEvidence::UncertainWrite, true)),
        Outcome::FailureClassified(FailureDecision::TerminalIncident)
    );
}

#[test]
fn npm_candidate_checks_are_advisory_and_current_versions_are_empty() {
    use crate::protocol::{Action, MaintenanceRequest, Outcome};

    let (root, proof) = crate::npm::fixture(crate::ToolId::Codex);
    let metadata = r#"{"name":"@openai/codex","version":"1.0.0","dist":{"integrity":"sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==","tarball":"https://registry.npmjs.org/@openai%2fcodex/-/codex-1.0.0.tgz"}}"#;
    let check = |version: &str| {
        super::handle_request(
            MaintenanceRequest {
                protocol_version: crate::PROTOCOL_VERSION,
                request_id: "npm-current".to_owned(),
                owner_generation: 7,
                action: Action::Candidate {
                    installation: Box::new(proof.clone()),
                    metadata: Some(metadata.replace("1.0.0", version)),
                },
            },
            7,
        )
    };
    assert!(matches!(
        check("1.0.0").outcome,
        Outcome::Versions(crate::protocol::VersionResult {
            candidates,
            disabled_reason: Some(_),
        }) if candidates.is_empty()
    ));

    assert!(matches!(
        check("1.1.0").outcome,
        Outcome::Versions(crate::protocol::VersionResult {
            candidates,
            disabled_reason: Some(_),
        }) if matches!(candidates.as_slice(), [offer] if offer.version == "1.1.0")
    ));

    let installation_id = proof.installation_id.clone();
    let candidate = crate::protocol::Candidate {
        version: "1.1.0".to_owned(),
        digest: "sha512-fixture".to_owned(),
        source: "https://registry.npmjs.org/".to_owned(),
        channel: "latest".to_owned(),
        compatible: true,
        pinned: false,
        exact_package_id: proof.package_id.clone(),
    };
    let versions = super::available_versions(&proof, vec![candidate.clone()]);
    assert!(matches!(
        versions,
        Outcome::Versions(crate::protocol::VersionResult {
            candidates,
            disabled_reason: Some(_),
        }) if candidates.is_empty()
    ));
    let denied = super::handle_request(
        MaintenanceRequest {
            protocol_version: crate::PROTOCOL_VERSION,
            request_id: "npm-execute".to_owned(),
            owner_generation: 7,
            action: Action::Execute {
                plan: crate::protocol::ExecutionPlan {
                    expected_evidence_digest: proof.evidence_digest.clone(),
                    attempt: 1,
                    installation: proof,
                    candidate: candidate.clone(),
                },
                grant: crate::protocol::ExecutionGrant {
                    authorized: true,
                    installation_id,
                    candidate_digest: candidate.digest,
                    grant_generation: 1,
                },
            },
        },
        7,
    );
    assert!(matches!(denied.outcome, Outcome::ExecutionRejected { .. }));
    std::fs::remove_dir_all(root).expect("remove fixture tree");
}

#[test]
fn invalid_npm_metadata_remains_rejected() {
    use crate::protocol::{Action, ErrorCode, MaintenanceRequest, Outcome};

    let (root, proof) = crate::npm::fixture(crate::ToolId::Codex);
    let response = super::handle_request(
        MaintenanceRequest {
            protocol_version: crate::PROTOCOL_VERSION,
            request_id: "npm-invalid".to_owned(),
            owner_generation: 7,
            action: Action::Candidate {
                installation: Box::new(proof),
                metadata: Some(r#"{"name":"@openai/codex","version":"1.1.0"}"#.to_owned()),
            },
        },
        7,
    );
    assert!(matches!(
        response.outcome,
        Outcome::Error {
            code: ErrorCode::InvalidEvidence,
            ..
        }
    ));
    std::fs::remove_dir_all(root).expect("remove fixture tree");
}
