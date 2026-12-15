use bigbud_delivery::{Command, DispatchBatch, JobSnapshot, JobState, PROTOCOL_VERSION, Request};

#[test]
fn schedule_wire_shape_is_versioned_and_round_trips() {
    let request = Request {
        version: PROTOCOL_VERSION,
        request_id: "req-1".to_owned(),
        command: Command::Schedule {
            claim_nonce: "nonce-1".to_owned(),
            batch: DispatchBatch {
                now_ms: 100,
                owner_generation: 9,
                lease_ms: 500,
                limit: 1,
                jobs: vec![JobSnapshot {
                    job_id: "job-42".to_owned(),
                    state: JobState::Ready,
                    due_at_ms: 80,
                    attempt: 0,
                    lease: None,
                }],
            },
        },
    };
    let encoded = serde_json::to_string(&request);
    assert!(matches!(encoded, Ok(ref json)
        if json.contains("\"operation\":\"schedule\"")
        && json.contains("\"job_id\":\"job-42\"")
        && json.contains("\"due_at_ms\":80")
        && json.contains("\"lease\":null")));
    let decoded = encoded.and_then(|json| serde_json::from_str::<Request>(&json));
    assert!(matches!(decoded, Ok(actual) if actual == request));
}
