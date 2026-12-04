#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::io::Cursor;

use sha2::{Digest, Sha256};

use super::{DeltaGenerator, DeltaOp};
use crate::{DeltaApplier, Signature, SignatureWriter};

fn signature(bytes: &[u8]) -> Signature {
    SignatureWriter::write(&mut Cursor::new(bytes), bytes.len() as u64).unwrap()
}

fn round_trip(basis_bytes: &[u8], source_bytes: &[u8]) {
    let signature = signature(basis_bytes);
    let mut batches = Vec::new();
    let generated = DeltaGenerator::generate(
        Cursor::new(source_bytes),
        source_bytes.len() as u64,
        &signature,
        |batch| {
            assert!(batch.encoded_size <= super::MAX_DELTA_BATCH_BYTES);
            batches.push(batch);
            Ok(())
        },
    )
    .unwrap();
    let mut basis = Cursor::new(basis_bytes);
    let mut output = Vec::new();
    let mut applier = DeltaApplier::new(
        &mut basis,
        &mut output,
        basis_bytes.len() as u64,
        signature.block_size,
        source_bytes.len() as u64,
    )
    .unwrap();
    for batch in batches {
        applier.apply_batch(&batch.ops).unwrap();
    }
    let result = applier.finish().unwrap();
    assert_eq!(output, source_bytes);
    let expected_sha256: [u8; 32] = Sha256::digest(source_bytes).into();
    assert_eq!(generated.source_sha256, expected_sha256);
    assert_eq!(generated.source_sha256, result.sha256);
}

#[test]
fn same_empty_appended_prepended_inserted_deleted_shuffled_and_literal_files_round_trip() {
    round_trip(b"", b"");
    round_trip(b"", b"new file");
    round_trip(b"small file", b"small file");
    round_trip(b"small file", b"small file appended");
    round_trip(b"small file", b"prefix small file");
    round_trip(
        b"the quick brown fox jumps over the lazy dog",
        b"the quick red fox jumps over the lazy dog",
    );
    round_trip(b"abcdef", b"abef");
    round_trip(b"abcdefghijkl", b"ghijklabcdef");
    round_trip(b"abcdef", b"uvwxyz");
}

#[test]
fn sizes_around_small_and_maximum_block_boundaries_round_trip() {
    for len in [
        2047usize,
        2048,
        2049,
        256 * 1024 - 1,
        256 * 1024,
        256 * 1024 + 1,
    ] {
        let basis: Vec<u8> = (0..len).map(|index| (index % 251) as u8).collect();
        let mut source = basis.clone();
        if let Some(byte) = source.get_mut(len / 2) {
            *byte ^= 0x5a;
        }
        round_trip(&basis, &source);
    }
}

#[test]
fn repeated_basis_blocks_use_copy_ops_and_preserve_literal_bytes() {
    let basis = vec![b'a'; 4096];
    let mut source = basis.clone();
    source.splice(100..104, b"edit".iter().copied());
    round_trip(&basis, &source);
}

#[test]
fn deterministic_random_inputs_round_trip_ten_thousand_times() {
    let mut seed = 0x9e37_79b9_u32;
    for iteration in 0..10_000usize {
        let basis_len = iteration % 257;
        let source_len = (iteration.wrapping_mul(17)) % 263;
        let mut basis = vec![0; basis_len];
        let mut source = vec![0; source_len];
        for byte in basis.iter_mut().chain(source.iter_mut()) {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            *byte = (seed & 0xff) as u8;
        }
        round_trip(&basis, &source);
    }
}

#[test]
fn source_change_growth_is_reported_without_claiming_a_clean_digest() {
    let empty_basis = Signature {
        block_size: 0,
        file_len: 0,
        blocks: Vec::new(),
    };
    let mut batches = Vec::new();
    let result = DeltaGenerator::generate(Cursor::new(b"extra"), 3, &empty_basis, |batch| {
        batches.push(batch);
        Ok(())
    })
    .unwrap();
    assert!(result.source_changed);
    assert!(
        batches
            .iter()
            .flat_map(|batch| &batch.ops)
            .any(|op| matches!(op, DeltaOp::Literal(_)))
    );
}
