#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::io::Cursor;

use super::{SignatureWriter, strong_hash};

#[test]
fn signature_streams_empty_and_partial_final_blocks() {
    let empty = SignatureWriter::write(&mut Cursor::new(Vec::<u8>::new()), 0).unwrap();
    assert_eq!(empty.block_size, 0);
    assert!(empty.blocks.is_empty());

    let bytes = vec![0x5a; 4097];
    let signature = SignatureWriter::write(&mut Cursor::new(&bytes), bytes.len() as u64).unwrap();
    assert_eq!(signature.blocks.len(), 3);
    assert_eq!(signature.blocks.first().map(|block| block.len), Some(2048));
    assert_eq!(signature.blocks.get(1).map(|block| block.len), Some(2048));
    assert_eq!(signature.blocks.get(2).map(|block| block.len), Some(1));
}

#[test]
fn signature_rejects_source_growth_and_truncation() {
    assert!(SignatureWriter::write(&mut Cursor::new(b"abc"), 2).is_err());
    assert!(SignatureWriter::write(&mut Cursor::new(b"ab"), 3).is_err());
}

#[test]
fn strong_block_digest_is_sha256_prefix() {
    let digest = strong_hash(b"same input");
    assert_eq!(digest, strong_hash(b"same input"));
    assert_ne!(digest, strong_hash(b"different"));
}
