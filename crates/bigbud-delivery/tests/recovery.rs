use bigbud_delivery::{
    DispatchLease, EffectReceipt, FenceDecision, LeaseDecision, LeaseRejectReason, LeaseRequest,
    ReclaimDecision, ReclaimParkReason, decide_dispatch_lease, decide_reclaim, validate_fence,
};

#[test]
fn zero_generation_leases_are_rejected_and_cannot_pass_a_fence() {
    let invalid = DispatchLease {
        owner_id: "server".to_owned(),
        generation: 0,
        expires_at_ms: 100,
    };
    assert_eq!(
        decide_dispatch_lease(&LeaseRequest {
            owner_id: "server".to_owned(),
            now_ms: 1,
            lease_ms: 10,
            current: Some(invalid.clone()),
        }),
        LeaseDecision::Reject {
            reason: LeaseRejectReason::InvalidGeneration,
        },
    );
    assert_eq!(
        validate_fence("server", 0, 1, Some(&invalid)),
        FenceDecision::StaleGeneration,
    );
}

#[test]
fn a_reclaimed_effect_runs_only_after_destination_proves_absence() {
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::ProvenAbsent {
                operation_id: "job-1".to_owned(),
                previous_generation: 4,
                previous_owner_stopped: true,
            },
        ),
        ReclaimDecision::Execute,
    );
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::Missing {
                operation_id: "job-1".to_owned(),
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::MissingReceipt,
        },
    );
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::Uncertain {
                operation_id: "job-1".to_owned(),
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::UncertainEffect,
        },
    );
}

#[test]
fn an_absence_receipt_cannot_reclaim_while_the_previous_owner_may_still_run() {
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::ProvenAbsent {
                operation_id: "job-1".to_owned(),
                previous_generation: 4,
                previous_owner_stopped: false,
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousOwnerActive,
        },
    );
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::ProvenAbsent {
                operation_id: "job-1".to_owned(),
                previous_generation: 3,
                previous_owner_stopped: true,
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousGenerationMismatch,
        },
    );
}

#[test]
fn a_committed_effect_reuses_only_its_matching_stable_receipt() {
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::Applied {
                operation_id: "job-1".to_owned(),
                receipt_id: "job-1".to_owned(),
            },
        ),
        ReclaimDecision::Complete {
            receipt_id: "job-1".to_owned(),
        },
    );
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::Applied {
                operation_id: "job-1".to_owned(),
                receipt_id: "foreign".to_owned(),
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::ReceiptMismatch,
        },
    );
    assert_eq!(
        decide_reclaim(
            "job-1",
            4,
            &EffectReceipt::ProvenAbsent {
                operation_id: "another-job".to_owned(),
                previous_generation: 4,
                previous_owner_stopped: true,
            },
        ),
        ReclaimDecision::Park {
            reason: ReclaimParkReason::ReceiptMismatch,
        },
    );
}

#[test]
fn a_guarded_resume_is_not_a_new_execution_grant() {
    let receipt = EffectReceipt::Resume {
        operation_id: "interrupted".into(),
    };
    assert_eq!(
        decide_reclaim("interrupted", 2, &receipt),
        ReclaimDecision::Resume
    );
    assert!(matches!(
        decide_reclaim("other", 2, &receipt),
        ReclaimDecision::Park { .. }
    ));
    assert!(matches!(
        decide_reclaim("interrupted", 0, &receipt),
        ReclaimDecision::Park { .. }
    ));
}
