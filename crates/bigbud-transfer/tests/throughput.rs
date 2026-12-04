#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::io::{Read, repeat};
use std::time::Instant;

use bigbud_transfer::{DeltaGenerator, SignatureWriter};

const GIB: u64 = 1024 * 1024 * 1024;

#[test]
#[ignore = "manual M1 throughput qualification; run with --release -- --ignored --nocapture"]
fn signature_one_gibibyte() {
    let started = Instant::now();
    let signature = SignatureWriter::write(&mut repeat(0x5a).take(GIB), GIB).unwrap();
    let elapsed = started.elapsed();
    eprintln!(
        "signature: {GIB} bytes, {} blocks, {:.1} MiB/s, {:.3}s",
        signature.blocks.len(),
        GIB as f64 / (1024.0 * 1024.0) / elapsed.as_secs_f64(),
        elapsed.as_secs_f64(),
    );
}

#[test]
#[ignore = "manual M1 throughput qualification; run with --release -- --ignored --nocapture"]
fn delta_one_gibibyte_against_identical_basis() {
    let signature = SignatureWriter::write(&mut repeat(0x5a).take(GIB), GIB).unwrap();
    let started = Instant::now();
    let mut batches = 0u64;
    let mut emitted = 0u64;
    let result = DeltaGenerator::generate(repeat(0x5a).take(GIB), GIB, &signature, |batch| {
        batches += 1;
        emitted += batch.encoded_size as u64;
        Ok(())
    })
    .unwrap();
    let elapsed = started.elapsed();
    eprintln!(
        "delta identical: {GIB} source bytes, {emitted} estimated wire bytes, {batches} batches, {:.1} MiB/s, {:.3}s, sha256={:02x?}",
        GIB as f64 / (1024.0 * 1024.0) / elapsed.as_secs_f64(),
        elapsed.as_secs_f64(),
        result.source_sha256,
    );
}
