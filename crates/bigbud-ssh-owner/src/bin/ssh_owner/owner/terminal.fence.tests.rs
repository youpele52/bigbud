//! Phase 7 verification, item 3: a target fenced by a terminal start with an unknown
//! outcome recovers per target. Connect/Disconnect stay admitted and confirm the reap
//! of an identified child; an unidentifiable one is forgotten only on an explicit
//! Disconnect. Uses the owner test support of this module.

use super::*;
use crate::owner_terminal::UncertainLaunch;

fn transition(owner: &mut Owner, id: u8, disconnect: bool, seq: u64) -> TestResult<Reply> {
    let operation = if disconnect {
        Operation::Disconnect(Empty {})
    } else {
        Operation::Connect(Empty {})
    };
    let request = grant(owner, id, operation);
    let ack = frames([Payload::ProofStorageResult(ProofStorageResult {
        request_id: request.request_id.clone(),
        seq,
        committed: true,
        error: 0,
    })])?;
    owner.request(&mut Pipe::new(ack.as_slice(), Vec::new()), request)
}

fn refused(owner: &mut Owner, id: u8) -> i32 {
    owner
        .issue(request(owner, id, Operation::ListTerminalShells(Empty {})))
        .error
}

#[test]
fn an_identified_child_confirmed_gone_lifts_the_fence_on_connect() -> TestResult {
    let fixture = Fixture::new("fencereap")?;
    let mut owner = fixture.owner()?;
    owner.lanes.terminal_uncertain = true;
    owner.lanes.uncertain_launch = Some(UncertainLaunch::SetupCleanup);
    // The PTY cleanup registry has settled: the child is confirmed gone, so the
    // target's other work is no longer refused.
    assert!(!owner.lanes.terminal_uncertain());
    assert_eq!(refused(&mut owner, 1), i32::from(ErrorCode::Unspecified));
    let reply = transition(&mut owner, 2, false, 2)?;
    assert!(matches!(reply.outcome, Some(Outcome::Connection(_))));
    assert!(!owner.lanes.terminal_uncertain);
    assert!(owner.lanes.uncertain_launch.is_none());
    Ok(())
}

#[test]
fn an_unidentifiable_start_stays_fenced_until_an_explicit_disconnect() -> TestResult {
    let fixture = Fixture::new("fenceforget")?;
    let mut owner = fixture.owner()?;
    owner.lanes.terminal_uncertain = true;
    // Every other request for the target is refused, before any grant.
    assert_eq!(refused(&mut owner, 1), i32::from(ErrorCode::OutcomeUnknown));
    // Connect is admitted (it is the recovery) but never forgets silently.
    let connect = transition(&mut owner, 2, false, 2)?;
    assert!(matches!(
        connect.outcome,
        Some(Outcome::Error(ref error)) if error.code == i32::from(ErrorCode::OutcomeUnknown)
    ));
    assert!(owner.lanes.terminal_uncertain());
    // The user's explicit Disconnect forgets it (the owner records the event).
    let disconnect = transition(&mut owner, 3, true, 2)?;
    assert!(matches!(disconnect.outcome, Some(Outcome::Connection(_))));
    assert!(!owner.lanes.terminal_uncertain());
    transition(&mut owner, 4, false, 3)?;
    assert_eq!(refused(&mut owner, 5), i32::from(ErrorCode::Unspecified));
    Ok(())
}

#[test]
fn a_fence_settles_by_its_own_record_only() {
    let mut lanes = crate::owner::targets::Lanes::default();
    assert_eq!(lanes.settle_terminal_fence(false), Ok(None));
    lanes.terminal_uncertain = true;
    // Unidentifiable: every request stays refused, and Connect never forgets it.
    assert!(lanes.terminal_fence_holds());
    assert_eq!(
        lanes.settle_terminal_fence(false),
        Err(ErrorCode::OutcomeUnknown)
    );
    assert_eq!(
        lanes.settle_terminal_fence(true),
        Ok(Some("terminal_fence_forgotten"))
    );
    lanes.terminal_uncertain = true;
    lanes.uncertain_launch = Some(UncertainLaunch::SetupCleanup);
    // Identified and confirmed gone: the next request is admitted.
    assert!(!lanes.terminal_fence_holds());
    assert_eq!(
        lanes.settle_terminal_fence(false),
        Ok(Some("terminal_fence_reaped"))
    );
    assert!(!lanes.terminals_unsettled());
}
