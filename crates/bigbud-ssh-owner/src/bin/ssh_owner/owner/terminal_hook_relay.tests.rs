//! Owner-boundary admission for the relay lease: exact operands, one lease per
//! target, token-scoped observation and close, and target scoping of the lanes.
use super::super::terminal::production_tests::support::Fixture;
use super::{ErrorCode, Outcome};
use crate::v1::{TerminalHookRelayOpen, TerminalHookRelayPhase as Phase};

fn phase(outcome: &Outcome) -> Phase {
    match outcome {
        Outcome::TerminalHookRelay(state) => state.phase(),
        other => panic!("unexpected outcome {other:?}"),
    }
}

fn open(lease: u8) -> TerminalHookRelayOpen {
    TerminalHookRelayOpen {
        lease: vec![lease; 32],
    }
}

#[test]
fn relay_lease_is_exact_and_scoped_to_its_token_and_target() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    fixture.bind(&mut owner, "ssh:production-a", 22222);
    // The lease token is the only operand and must be exact.
    let short = TerminalHookRelayOpen { lease: vec![7; 31] };
    assert_eq!(
        owner.open_terminal_hook_relay(short).err(),
        Some(ErrorCode::InvalidOperands)
    );
    assert_eq!(
        owner.observe_terminal_hook_relay(&[7; 32], false).err(),
        Some(ErrorCode::OperationDenied)
    );
    let opened = owner.open_terminal_hook_relay(open(7)).unwrap();
    assert!(
        matches!(
            phase(&opened),
            Phase::Listening | Phase::Streaming | Phase::Lost | Phase::Exited
        ),
        "{opened:?}"
    );
    if let Outcome::TerminalHookRelay(state) = &opened
        && phase(&opened) == Phase::Listening
    {
        // The socket is owner-made and private; the request named no path.
        assert!(
            state
                .socket_path
                .as_deref()
                .is_some_and(|p| p.starts_with('/'))
        );
    }
    // Another token observes nothing; the holder can observe and close.
    assert_eq!(
        owner.observe_terminal_hook_relay(&[8; 32], false).err(),
        Some(ErrorCode::OperationDenied)
    );
    assert!(owner.observe_terminal_hook_relay(&[7; 32], false).is_ok());
    let closed = owner.observe_terminal_hook_relay(&[7; 32], true).unwrap();
    assert!(
        matches!(phase(&closed), Phase::Closed | Phase::Lost | Phase::Exited),
        "{closed:?}"
    );
    // A settled lease does not block the next relay on this target.
    assert!(owner.open_terminal_hook_relay(open(9)).is_ok());
    // Another target's lanes never see this target's relay.
    fixture.bind(&mut owner, "ssh:production-b", 22223);
    assert_eq!(
        owner.observe_terminal_hook_relay(&[9; 32], false).err(),
        Some(ErrorCode::OperationDenied)
    );
}
