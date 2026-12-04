#![allow(clippy::expect_used, clippy::unwrap_used, clippy::indexing_slicing)]

use bigbud_transfer::{SignatureBlock, SignatureWriter};

use super::{SignatureAccumulator, signature_frames, signature_params};

fn make_signature(len: usize) -> bigbud_transfer::Signature {
    SignatureWriter::write(&mut std::io::Cursor::new(vec![7; len]), len as u64).unwrap()
}

#[test]
fn signature_round_trip_and_split_frames() {
    let signature = make_signature(20 * 1024 * 1024);
    let id = [9; 16];
    let frames = signature_frames(&id, 3, &signature).unwrap();
    assert!(frames.len() > 1);
    let mut accumulator = SignatureAccumulator::new(id, 3, signature.file_len).unwrap();
    let mut result = None;
    for frame in frames {
        result = accumulator.push(frame).unwrap().or(result);
    }
    assert_eq!(result.unwrap(), signature);
}

#[test]
fn rejects_identity_sequence_hash_and_last_mismatches() {
    let signature = make_signature(10_000);
    let id = [1; 16];
    let frame = signature_frames(&id, 4, &signature).unwrap().remove(0);
    for mutate in 0..5 {
        let mut accumulator = SignatureAccumulator::new(id, 4, signature.file_len).unwrap();
        let mut bad = frame.clone();
        match mutate {
            0 => bad.transfer_id[0] ^= 1,
            1 => bad.index += 1,
            2 => bad.seq += 1,
            3 => {
                bad.strong.truncate(bad.strong.len().saturating_sub(1));
            }
            _ => bad.last = false,
        }
        assert!(accumulator.push(bad).is_err());
    }
    let mut accumulator = SignatureAccumulator::new(id, 4, signature.file_len).unwrap();
    assert!(accumulator.push(frame.clone()).unwrap().is_some());
    assert!(accumulator.push(frame).is_err());
}

#[test]
fn rejects_wrong_count_and_block_length_on_serialization() {
    let mut signature = make_signature(10_000);
    signature.blocks.pop();
    assert!(signature_frames(&[0; 16], 0, &signature).is_err());
    let mut signature = make_signature(10_000);
    signature.blocks[0].len -= 1;
    assert!(signature_frames(&[0; 16], 0, &signature).is_err());
    let _: SignatureBlock = signature.blocks[0].clone();
}

#[test]
fn empty_and_oversized_bases_fall_back() {
    assert!(signature_params(0).is_none());
    assert!(SignatureAccumulator::new([0; 16], 0, 0).is_none());
    assert!(signature_params(u64::MAX).is_none());
    assert!(signature_frames(&[0; 16], 0, &make_signature(0)).is_err());
}
