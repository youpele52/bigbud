#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::sync::atomic::AtomicBool;

use bigbud_transfer::TransferError;

use super::TransferFlow;

#[test]
fn literal_credit_is_bounded_consumed_and_cancelled() {
    let flow = TransferFlow::with_initial_credit(10);
    let cancelled = AtomicBool::new(false);
    flow.acquire(4, &cancelled).unwrap();
    flow.grant(5);
    flow.acquire(11, &cancelled).unwrap();
    flow.cancel();
    assert!(matches!(
        flow.acquire(1, &cancelled),
        Err(TransferError::Cancelled)
    ));
}
