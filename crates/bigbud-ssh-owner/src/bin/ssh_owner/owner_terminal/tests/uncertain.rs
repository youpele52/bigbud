//! Phase 7 verification, item 3: the record of an unconfirmed terminal start.

use super::*;

#[test]
fn an_identified_child_is_confirmed_gone_only_by_its_own_reap() {
    let directory = Directory::new();
    let transport = directory.transport(PAUSED_SSH, true);
    let lease = transport.open_proof_terminal().expect("native PTY launch");
    let record = UncertainLaunch::Child(Arc::clone(&lease.handle));
    // A live child is never treated as gone.
    assert!(!record.settled());
    assert!(record.reap());
    assert!(record.settled());
    assert!(lease.handle.child_reaped());
}

#[test]
fn a_start_takes_its_own_record_and_never_an_earlier_one() {
    uncertain::record(UncertainLaunch::SetupCleanup);
    assert!(matches!(
        take_uncertain_launch(),
        Some(UncertainLaunch::SetupCleanup)
    ));
    assert!(take_uncertain_launch().is_none());
    // A record left behind is dropped when the next start begins.
    uncertain::record(UncertainLaunch::SetupCleanup);
    let directory = Directory::new();
    let lease = directory
        .transport(PAUSED_SSH, true)
        .open_proof_terminal()
        .expect("native PTY launch");
    assert!(take_uncertain_launch().is_none());
    assert_eq!(lease.revoke(), Ok(()));
}
