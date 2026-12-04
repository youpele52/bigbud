//! A starting master answers at once instead of holding the owner for its whole dial
//! (review round 3, finding 5: one host's slow or silent dial blocked every other host).

use super::*;

#[test]
fn a_master_still_starting_answers_target_connecting_then_is_reaped_past_its_bound() {
    let fixture = Fixture::new();
    let mut slot = fixture.sleeping_slot();
    // A dial that has not produced its control socket yet, with 2 s left of its bound.
    slot.master.as_mut().unwrap().starting_until = Some(Instant::now() + Duration::from_secs(2));
    let started = Instant::now();
    assert_eq!(
        slot.await_started(&fixture.transport, GEN, Duration::from_millis(100)),
        Err(ErrorCode::TargetConnecting)
    );
    assert!(started.elapsed() < Duration::from_secs(1));
    assert!(slot.master.as_mut().unwrap().live_pid().is_ok());
    // Past its own bound the dial failed: the master is reaped as before.
    slot.master.as_mut().unwrap().starting_until = Some(Instant::now());
    assert_eq!(
        slot.await_started(&fixture.transport, GEN, Duration::from_millis(100)),
        Err(ErrorCode::TransportLost)
    );
    assert!(slot.master.is_none());
}
