//! The per-master session budget: shared by terminals and every other lease on
//! a shared-master target; never a refusal on a key target.

use super::*;
use crate::owner::terminal::production_tests::support::{Fixture, request};
use crate::v1::TargetAuthMode;

#[test]
fn the_budget_leaves_headroom_within_sshd_default_max_sessions() {
    assert_eq!(MASTER_SESSIONS, 10);
    assert_eq!(LONG_LIVED_SESSIONS + ONE_SHOT_HEADROOM, MASTER_SESSIONS);
    assert!(opens_master_session(&Operation::RunThreadShell(
        Default::default()
    )));
    assert!(opens_master_session(&Operation::ProviderLeaseOpen(
        Default::default()
    )));
    assert!(!opens_master_session(&Operation::ListFolders(
        Default::default()
    )));
}

#[test]
fn a_password_target_shares_one_budget_between_terminals_and_leases() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    let mut password = fixture.descriptor("ssh:budget-password", 22224);
    password.auth_mode = TargetAuthMode::Password as i32;
    password.identity_reference = String::new();
    fixture.bind_descriptor(&mut owner, password);
    assert!(owner.shares_one_master());
    let leases: Vec<_> = (0..LONG_LIVED_SESSIONS)
        .map(|_| {
            owner
                .prepare_terminal(request("/home/tester"))
                .unwrap()
                .lease
        })
        .collect();
    assert_eq!(owner.master_sessions_in_use(), LONG_LIVED_SESSIONS);
    // The next terminal and the next shell, provider or Git lease are refused.
    assert_eq!(
        owner.prepare_terminal(request("/home/tester")).err(),
        Some(ErrorCode::TerminalLimit)
    );
    assert_eq!(
        owner.admit_master_session(ErrorCode::SessionQuota),
        Err(ErrorCode::SessionQuota)
    );
    // Freeing one slot admits exactly one more session of any kind.
    owner.cancel_terminal_reservation(&leases[0]).unwrap();
    assert_eq!(owner.admit_master_session(ErrorCode::SessionQuota), Ok(()));
}

#[test]
fn a_key_target_never_refuses_for_the_budget() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    fixture.bind(&mut owner, "ssh:budget-key", 22225);
    assert!(!owner.shares_one_master());
    for _ in 0..12 {
        owner.prepare_terminal(request("/home/tester")).unwrap();
    }
    assert_eq!(owner.admit_master_session(ErrorCode::SessionQuota), Ok(()));
}
