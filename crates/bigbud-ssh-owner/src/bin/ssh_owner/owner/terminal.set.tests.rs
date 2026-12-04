//! The per-target terminal lane's bound, reservation expiry and single use.
//! No PTY starts here; live terminals are covered by `terminal.multi.tests.rs`.

use super::super::TerminalPreparation;
use super::*;
use crate::owner::targets::LeaseScope;
use std::time::Duration;

fn reservation(lease: u8, expires: Instant) -> TerminalPreparation {
    TerminalPreparation {
        lease: [lease; 32],
        scope: LeaseScope::new("ssh:box", [7; 32]),
        cwd: "/home/box".into(),
        cols: 80,
        rows: 24,
        shell: None,
        hook_env_file: None,
        expires,
    }
}

fn fill(terminals: &mut Terminals, count: usize, cap: usize, expires: Instant) {
    for index in 0..count {
        terminals.admit(cap, Instant::now()).unwrap();
        terminals.reserve(reservation(u8::try_from(index).unwrap(), expires));
    }
}

#[test]
fn a_target_holds_up_to_its_cap_then_refuses_typed() {
    let later = Instant::now() + Duration::from_secs(20);
    let mut terminals = Terminals::default();
    fill(&mut terminals, MAX_TERMINALS, MAX_TERMINALS, later);
    assert_eq!(terminals.reservation_count(), MAX_TERMINALS);
    assert_eq!(
        terminals.admit(MAX_TERMINALS, Instant::now()),
        Err(ErrorCode::TerminalLimit)
    );
    // Cancelling (taking) one reservation frees exactly one slot.
    assert!(terminals.take_reservation(&[3; 32]).is_some());
    assert!(terminals.take_reservation(&[3; 32]).is_none());
    assert_eq!(terminals.admit(MAX_TERMINALS, Instant::now()), Ok(()));
}

#[test]
fn expired_reservations_free_their_slot() {
    let soon = Instant::now() + Duration::from_millis(5);
    let mut terminals = Terminals::default();
    fill(&mut terminals, MAX_TERMINALS, MAX_TERMINALS, soon);
    std::thread::sleep(Duration::from_millis(10));
    assert_eq!(terminals.admit(MAX_TERMINALS, Instant::now()), Ok(()));
    assert_eq!(terminals.reservation_count(), 0);
}

#[test]
fn each_reservation_is_found_and_taken_by_its_own_lease_only() {
    let later = Instant::now() + Duration::from_secs(20);
    let mut terminals = Terminals::default();
    fill(&mut terminals, 3, MAX_TERMINALS, later);
    assert!(terminals.reservation(&[1; 32]).is_some());
    assert!(terminals.reservation(&[9; 32]).is_none());
    assert_eq!(
        terminals.take_reservation(&[1; 32]).map(|prep| prep.lease),
        Some([1; 32])
    );
    assert!(terminals.reservation(&[0; 32]).is_some());
    assert!(terminals.reservation(&[2; 32]).is_some());
    terminals.clear_reservations();
    assert!(!terminals.has_reservations());
    assert!(!terminals.has_live());
    assert_eq!(terminals.revoke_all(), Ok(()));
    assert_eq!(
        terminals.revoke_one(&[1; 32]),
        Err(ErrorCode::OperationDenied)
    );
}
