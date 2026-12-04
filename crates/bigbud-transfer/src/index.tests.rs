#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::BlockIndex;
use crate::{Signature, SignatureBlock, rolling::weak_checksum, signature::strong_hash};

#[test]
fn weak_checksum_collisions_are_confirmed_with_the_strong_hash() {
    let first = [1, 0, 1];
    let second = [0, 2, 0];
    assert_eq!(weak_checksum(&first), weak_checksum(&second));
    let signature = Signature {
        block_size: 3,
        file_len: 6,
        blocks: vec![
            SignatureBlock {
                weak: weak_checksum(&first),
                strong: strong_hash(&first),
                len: 3,
            },
            SignatureBlock {
                weak: weak_checksum(&second),
                strong: strong_hash(&second),
                len: 3,
            },
        ],
    };
    let index = BlockIndex::new(&signature);
    assert_eq!(index.candidate_count(weak_checksum(&first)), 2);
    assert_eq!(index.find(&first, &signature), Some(0));
    assert_eq!(index.find(&second, &signature), Some(1));
    assert_eq!(index.find(&[2, 0, 0], &signature), None);
}
