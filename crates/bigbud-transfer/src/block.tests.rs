#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::{MAX_BLOCK_SIZE, MIN_BLOCK_SIZE, block_size};
use crate::block::validate_block_size;

#[test]
fn empty_and_square_root_edges_are_bounded_and_rounded() {
    assert_eq!(block_size(0), 0);
    assert_eq!(block_size(1), MIN_BLOCK_SIZE);
    assert_eq!(block_size(4_194_304), MIN_BLOCK_SIZE);
    assert_eq!(block_size(4_194_305), 3 * 1024);
    assert_eq!(block_size(u64::MAX), MAX_BLOCK_SIZE);
}

#[test]
fn one_gibibyte_uses_a_thirty_two_kibibyte_block() {
    assert_eq!(block_size(1024 * 1024 * 1024), 32 * 1024);
}

#[test]
fn signature_block_sizes_must_be_kib_rounded_and_in_range() {
    assert!(validate_block_size(MIN_BLOCK_SIZE).is_ok());
    assert!(validate_block_size(MAX_BLOCK_SIZE).is_ok());
    assert!(validate_block_size(1024).is_err());
    assert!(validate_block_size(3 * 1024 + 1).is_err());
}
