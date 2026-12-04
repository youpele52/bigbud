use super::*;

#[test]
fn fake_provider_completion_is_live_once_and_not_in_snapshot() {
    let mut pane = Observation::new(7);
    assert!(pane.apply(7, Fact::Started { turn: 1 }).is_some());
    assert_eq!(
        pane.apply(7, Fact::Completed { turn: 1 })
            .and_then(|item| item.completed_turn),
        Some(1)
    );
    assert_eq!(pane.snapshot().status, Status::Finished);
    assert_eq!(pane.apply(7, Fact::Completed { turn: 1 }), None);
    assert!(pane.apply(7, Fact::Started { turn: 2 }).is_some());
    assert_eq!(pane.apply(7, Fact::Completed { turn: 1 }), None);
    assert_eq!(
        pane.apply(7, Fact::Completed { turn: 2 })
            .and_then(|item| item.completed_turn),
        Some(2)
    );
}

#[test]
fn stale_launch_and_repeated_approval_cannot_mutate_status() {
    let mut pane = Observation::new(8);
    assert_eq!(pane.apply(7, Fact::Started { turn: 5 }), None);
    assert!(pane.apply(8, Fact::Started { turn: 1 }).is_some());
    let request = Fact::ApprovalRequested {
        turn: 1,
        request: 3,
    };
    assert!(pane.apply(8, request).is_some());
    assert_eq!(
        pane.apply(
            8,
            Fact::ApprovalResolved {
                turn: 1,
                request: 2
            }
        ),
        None
    );
    assert_eq!(pane.snapshot().status, Status::NeedsApproval);
    assert!(
        pane.apply(
            8,
            Fact::ApprovalResolved {
                turn: 1,
                request: 3
            }
        )
        .is_some()
    );
    assert_eq!(pane.apply(8, request), None);
    assert!(pane.apply(8, Fact::Exited).is_some());
    assert_eq!(pane.apply(8, Fact::Started { turn: 2 }), None);
}

#[test]
fn failure_and_interrupt_never_complete() {
    for fact in [Fact::Failed { turn: 1 }, Fact::Interrupted { turn: 1 }] {
        let mut pane = Observation::new(2);
        assert!(pane.apply(2, Fact::Started { turn: 1 }).is_some());
        assert_eq!(
            pane.apply(2, fact).map(|item| item.completed_turn),
            Some(None)
        );
        assert_eq!(pane.apply(2, Fact::Completed { turn: 1 }), None);
    }
}

#[test]
fn completion_only_requires_no_turn_start_and_rejects_old_completions() {
    let mut pane = Observation::completion_only(9);
    assert_eq!(pane.apply(9, Fact::Started { turn: 1 }), None);
    for turn in [1, 2] {
        assert_eq!(
            pane.apply(9, Fact::Completed { turn })
                .and_then(|event| event.completed_turn),
            Some(turn)
        );
    }
    assert_eq!(pane.apply(9, Fact::Completed { turn: 1 }), None);
    assert_eq!(pane.apply(9, Fact::Completed { turn: 2 }), None);
    assert!(pane.apply(9, Fact::Exited).is_some());
    assert_eq!(pane.apply(9, Fact::Completed { turn: 3 }), None);
}

#[test]
fn registration_is_unknown_until_provider_evidence_arrives() {
    let mut pane = Observation::new(4);
    assert_eq!(pane.snapshot().status, Status::Unknown);
    assert_eq!(
        pane.apply(4, Fact::Observed)
            .map(|update| update.snapshot.status),
        Some(Status::Idle)
    );
    assert_eq!(pane.apply(4, Fact::Observed), None);
}

#[test]
fn explicit_completion_without_observed_start_finishes_only_newer_idle_turns() {
    let mut pane = Observation::new(1);
    pane.apply(1, Fact::Observed);
    let update = pane.apply(1, Fact::Completed { turn: 2 });
    assert_eq!(update.and_then(|u| u.completed_turn), Some(2));
    assert_eq!(pane.apply(1, Fact::Completed { turn: 2 }), None);
    assert_eq!(pane.apply(1, Fact::Completed { turn: 1 }), None);
    pane.apply(1, Fact::Started { turn: 3 });
    // A different turn cannot complete while one is active.
    assert_eq!(pane.apply(1, Fact::Completed { turn: 4 }), None);
    assert_eq!(
        pane.apply(1, Fact::Interrupted { turn: 3 })
            .map(|u| u.snapshot.status),
        Some(Status::Idle)
    );
}
