use bigbud_delivery::{
    AckDecision, AckOutcome, AckRejectReason, AckRequest, CursorAck, CursorDecision, DispatchBatch,
    IgnoreReason, JobDecision, JobSnapshot, JobState, Lease, MAX_ATTEMPTS, decide_ack,
    decide_batch, retry_delay_ms, validate_cursor_ack,
};

fn batch(jobs: Vec<JobSnapshot>) -> DispatchBatch {
    DispatchBatch {
        now_ms: 10_000,
        owner_generation: 7,
        lease_ms: 500,
        limit: 10,
        jobs,
    }
}

fn job(job_id: &str, state: JobState, due_at_ms: u64, attempt: u32) -> JobSnapshot {
    JobSnapshot {
        job_id: job_id.to_owned(),
        state,
        due_at_ms,
        attempt,
        lease: None,
    }
}

#[test]
fn schedule_claims_only_ready_due_jobs_and_preserves_input_order() {
    let input = batch(vec![
        job("ready", JobState::Ready, 9_000, 0),
        job("future", JobState::Ready, 11_000, 0),
        job("done", JobState::Complete, 0, 0),
    ]);
    let result = decide_batch(&input, "nonce");
    assert!(
        matches!(result, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::Claim { job_id, attempt: 1, lease })
            if job_id == "ready" && lease.owner_generation == 7 && lease.expires_at_ms == 10_500)
        && matches!(decisions.get(1), Some(JobDecision::Ignore { reason: IgnoreReason::NotDue, .. }))
        && matches!(decisions.get(2), Some(JobDecision::Ignore { reason: IgnoreReason::AlreadyComplete, .. })))
    );
}

#[test]
fn valid_live_lease_is_not_reclaimed_but_expired_lease_is_fenced() {
    let live = Lease {
        owner_generation: 7,
        token: "old".to_owned(),
        expires_at_ms: 10_001,
    };
    let mut leased = job("active", JobState::Leased, 0, 2);
    leased.lease = Some(live);
    let result = decide_batch(&batch(vec![leased]), "new");
    assert!(
        matches!(result, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::KeepLease { .. })))
    );

    let mut expired = job("expired", JobState::Leased, 0, 2);
    expired.lease = Some(Lease {
        owner_generation: 4,
        token: "expired".to_owned(),
        expires_at_ms: 10_000,
    });
    let result = decide_batch(&batch(vec![expired]), "new");
    assert!(
        matches!(result, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::Claim { attempt: 3, lease, .. })
            if lease.owner_generation == 7 && lease.token.contains(":new:7:")))
    );
    let saved_lease = match &result {
        Ok(bigbud_delivery::Decision::Claims(decisions)) => {
            decisions.first().and_then(|decision| match decision {
                JobDecision::Claim { lease, .. } => Some(lease.clone()),
                _ => None,
            })
        }
        _ => None,
    };
    let mut repeated = job("expired", JobState::Leased, 0, 3);
    repeated.lease = saved_lease;
    let replayed = decide_batch(&batch(vec![repeated]), "new");
    assert!(
        matches!(replayed, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::Claim { attempt: 3, .. })))
    );
    let mut delayed = job("delayed", JobState::Leased, 11_000, 2);
    delayed.lease = Some(Lease {
        owner_generation: 6,
        token: "expired".to_owned(),
        expires_at_ms: 9_000,
    });
    let deferred = decide_batch(&batch(vec![delayed]), "new");
    assert!(
        matches!(deferred, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::Defer { due_at_ms: 11_000, .. })))
    );
}

#[test]
fn scheduling_rejects_duplicate_ids_and_enforces_attempt_limit() {
    let duplicate = batch(vec![
        job("same", JobState::Ready, 0, 0),
        job("same", JobState::Ready, 0, 0),
    ]);
    assert_eq!(
        decide_batch(&duplicate, "nonce"),
        Err(bigbud_delivery::DecisionError::DuplicateJobId)
    );

    let result = decide_batch(
        &batch(vec![job("spent", JobState::Ready, 0, MAX_ATTEMPTS)]),
        "nonce",
    );
    assert!(
        matches!(result, Ok(bigbud_delivery::Decision::Claims(ref decisions))
        if matches!(decisions.first(), Some(JobDecision::Park { .. })))
    );
}

fn ack(outcome: AckOutcome, now_ms: u64) -> AckRequest {
    let lease = Lease {
        owner_generation: 7,
        token: "lease".to_owned(),
        expires_at_ms: 12_000,
    };
    AckRequest {
        job_id: "job-1".to_owned(),
        expected_lease: lease.clone(),
        current_lease: Some(lease),
        owner_generation: 7,
        attempt: 2,
        now_ms,
        outcome,
    }
}

#[test]
fn acknowledgments_complete_retry_park_or_reject_under_lease_fence() {
    assert!(matches!(
        decide_ack(&ack(
            AckOutcome::Delivered {
                receipt_id: "receipt".to_owned()
            },
            11_000
        )),
        AckDecision::Complete { .. }
    ));
    assert!(matches!(
        decide_ack(&ack(
            AckOutcome::TransientFailure {
                retry_after_ms: Some(u64::MAX)
            },
            11_000
        )),
        AckDecision::Retry {
            due_at_ms: 3_611_000,
            ..
        }
    ));
    assert!(matches!(
        decide_ack(&ack(
            AckOutcome::PermanentFailure {
                reason: "invalid".to_owned()
            },
            11_000
        )),
        AckDecision::Park { .. }
    ));

    let expired = ack(
        AckOutcome::Delivered {
            receipt_id: "r".to_owned(),
        },
        12_000,
    );
    assert!(matches!(
        decide_ack(&expired),
        AckDecision::Reject {
            reason: AckRejectReason::ExpiredLease,
            ..
        }
    ));
    let mut stale = ack(
        AckOutcome::Delivered {
            receipt_id: "r".to_owned(),
        },
        11_000,
    );
    stale.current_lease = None;
    assert!(matches!(
        decide_ack(&stale),
        AckDecision::Reject {
            reason: AckRejectReason::LeaseMismatch,
            ..
        }
    ));
}

#[test]
fn transient_failure_parks_at_attempt_ceiling_and_backoff_is_bounded() {
    let mut last_attempt = ack(
        AckOutcome::TransientFailure {
            retry_after_ms: None,
        },
        100,
    );
    last_attempt.attempt = MAX_ATTEMPTS;
    assert!(matches!(
        decide_ack(&last_attempt),
        AckDecision::Park { .. }
    ));
    assert_eq!(retry_delay_ms("stable", 1), retry_delay_ms("stable", 1));
    assert!(retry_delay_ms("stable", u32::MAX) <= 3_600_000);
}

#[test]
fn cursor_advances_only_through_a_contiguous_verified_prefix() {
    let ack = CursorAck {
        expected_generation: 4,
        actual_generation: 4,
        committed_position: 10,
        offered_through: 14,
        acknowledged_position: 13,
        verified_positions: vec![12, 13],
    };
    assert_eq!(
        validate_cursor_ack(&ack),
        Ok(CursorDecision::HoldGap {
            committed: 10,
            missing: 11
        })
    );
    let contiguous = CursorAck {
        verified_positions: vec![11, 12, 13],
        ..ack
    };
    assert_eq!(
        validate_cursor_ack(&contiguous),
        Ok(CursorDecision::Advance {
            from: 10,
            through: 13
        })
    );
}

#[test]
fn cursor_rejects_stale_backward_and_unoffered_acknowledgments() {
    let base = CursorAck {
        expected_generation: 2,
        actual_generation: 3,
        committed_position: 8,
        offered_through: 10,
        acknowledged_position: 9,
        verified_positions: vec![9],
    };
    assert_eq!(
        validate_cursor_ack(&base),
        Err(bigbud_delivery::CursorError::StaleGeneration)
    );
    let backward = CursorAck {
        expected_generation: 3,
        committed_position: 10,
        acknowledged_position: 9,
        ..base.clone()
    };
    assert_eq!(
        validate_cursor_ack(&backward),
        Err(bigbud_delivery::CursorError::BackwardAcknowledgment)
    );
    let beyond = CursorAck {
        expected_generation: 3,
        acknowledged_position: 11,
        ..base
    };
    assert_eq!(
        validate_cursor_ack(&beyond),
        Err(bigbud_delivery::CursorError::BeyondOffered)
    );
}

#[test]
fn dispatcher_lease_acquisition_renews_and_fences_stale_generations() {
    use bigbud_delivery::{
        DispatchLease, FenceDecision, LeaseDecision, LeaseRejectReason, LeaseRequest,
        decide_dispatch_lease, validate_fence,
    };

    let initial = LeaseRequest {
        owner_id: "server-a".to_owned(),
        now_ms: 100,
        lease_ms: 1_000,
        current: None,
    };
    let acquired = decide_dispatch_lease(&initial);
    assert!(matches!(acquired, LeaseDecision::Acquire { lease } if lease.generation == 1));
    let active = DispatchLease {
        owner_id: "server-a".to_owned(),
        generation: 4,
        expires_at_ms: 1_000,
    };
    let conflict = LeaseRequest {
        owner_id: "server-b".to_owned(),
        now_ms: 500,
        lease_ms: 1_000,
        current: Some(active.clone()),
    };
    assert_eq!(
        decide_dispatch_lease(&conflict),
        LeaseDecision::Reject {
            reason: LeaseRejectReason::OwnedByAnotherProcess
        }
    );
    let takeover = LeaseRequest {
        owner_id: "server-b".to_owned(),
        now_ms: 1_000,
        lease_ms: 1_000,
        current: Some(active),
    };
    assert!(
        matches!(decide_dispatch_lease(&takeover), LeaseDecision::Acquire { lease }
        if lease.generation == 5 && lease.owner_id == "server-b")
    );
    let current = DispatchLease {
        owner_id: "server-a".to_owned(),
        generation: 4,
        expires_at_ms: 1_000,
    };
    assert_eq!(
        validate_fence("server-a", 4, 999, Some(&current)),
        FenceDecision::Current
    );
    assert_eq!(
        validate_fence("server-a", 3, 999, Some(&current)),
        FenceDecision::StaleGeneration
    );
    assert_eq!(
        validate_fence("server-a", 4, 1_000, Some(&current)),
        FenceDecision::Expired
    );
}

#[test]
fn replay_returns_bounded_ranges_or_an_explicit_retention_gap() {
    use bigbud_delivery::{ReplayDecision, ReplayRequest, plan_replay};

    let request = ReplayRequest {
        after_position: 5,
        high_water_mark: 20,
        earliest_retained: 1,
        limit: 3,
    };
    assert_eq!(
        plan_replay(&request),
        Ok(ReplayDecision::Read {
            from: 6,
            through: 8
        })
    );
    let gap = ReplayRequest {
        earliest_retained: 9,
        ..request
    };
    assert_eq!(
        plan_replay(&gap),
        Ok(ReplayDecision::Gap {
            requested_from: 6,
            earliest_available: 9,
            high_water_mark: 20,
        })
    );
}
