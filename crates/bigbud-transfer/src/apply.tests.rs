#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::io::Cursor;

use super::DeltaApplier;
use crate::DeltaOp;

#[test]
fn applies_copy_and_literal_ops_and_verifies_output_size() {
    let mut basis = Cursor::new(b"abcdef".to_vec());
    let mut output = Vec::new();
    let mut applier = DeltaApplier::new(&mut basis, &mut output, 6, 2048, 7).unwrap();
    applier
        .apply_batch(&[
            DeltaOp::Copy { block: 0, count: 1 },
            DeltaOp::Literal(b"!".to_vec()),
        ])
        .unwrap();
    let result = applier.finish().unwrap();
    assert_eq!(output, b"abcdef!");
    assert_eq!(result.bytes_written, 7);
}

#[test]
fn rejects_copy_ranges_that_exceed_the_basis_or_output() {
    let mut basis = Cursor::new(b"abc".to_vec());
    let mut output = Vec::new();
    let mut applier = DeltaApplier::new(&mut basis, &mut output, 3, 2048, 3).unwrap();
    assert!(
        applier
            .apply_batch(&[DeltaOp::Copy { block: 1, count: 1 }])
            .is_err()
    );
}

#[test]
fn reports_a_truncated_basis_and_exposes_the_output_digest_for_verification() {
    let mut basis = Cursor::new(b"abc".to_vec());
    let mut output = Vec::new();
    let mut truncated = DeltaApplier::new(&mut basis, &mut output, 4, 2048, 4).unwrap();
    assert!(
        truncated
            .apply_batch(&[DeltaOp::Copy { block: 0, count: 1 }])
            .is_err()
    );

    let mut empty_basis = Cursor::new(Vec::new());
    let mut output = Vec::new();
    let mut applier = DeltaApplier::new(&mut empty_basis, &mut output, 0, 0, 1).unwrap();
    applier.apply_batch(&[DeltaOp::Literal(vec![0])]).unwrap();
    let result = applier.finish().unwrap();
    assert_ne!(result.sha256, [0; 32]);
}

#[test]
fn rejects_literal_larger_than_the_protocol_bound() {
    let mut basis = Cursor::new(Vec::new());
    let mut output = Vec::new();
    let mut applier = DeltaApplier::new(&mut basis, &mut output, 0, 0, 0).unwrap();
    assert!(
        applier
            .apply_batch(&[DeltaOp::Literal(vec![0; 256 * 1024 + 1])])
            .is_err()
    );
}
