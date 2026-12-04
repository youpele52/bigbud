#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::sync::atomic::Ordering;
use std::sync::{Arc, Barrier};

use super::{TransferFlow, TransferWorkers};

#[test]
fn workers_allow_distinct_indices_reject_duplicates_and_cancel_all() {
    let mut workers = TransferWorkers::default();
    let release = Arc::new(Barrier::new(5));
    for index in 0..4 {
        let release_worker = Arc::clone(&release);
        workers
            .spawn([7; 16], index, TransferFlow::default(), move |cancelled| {
                release_worker.wait();
                assert!(cancelled.load(Ordering::Acquire));
            })
            .unwrap();
    }
    assert!(
        workers
            .spawn([7; 16], 0, TransferFlow::default(), |_| {})
            .is_err()
    );
    assert!(
        workers
            .spawn([7; 16], 4, TransferFlow::default(), |_| {})
            .is_err()
    );
    assert!(workers.cancel(&[7; 16]));
    release.wait();
    workers.cancel_and_join();
    assert!(workers.running.is_empty());
}

#[test]
fn workers_enforce_session_capacity() {
    let mut workers = TransferWorkers::default();
    let release = Arc::new(Barrier::new(17));
    for transfer in 0..4 {
        for index in 0..4 {
            let release_worker = Arc::clone(&release);
            workers
                .spawn([transfer; 16], index, TransferFlow::default(), move |_| {
                    release_worker.wait();
                })
                .unwrap();
        }
    }
    assert!(
        workers
            .spawn([9; 16], 0, TransferFlow::default(), |_| {})
            .is_err()
    );
    release.wait();
    workers.reap_finished();
}
