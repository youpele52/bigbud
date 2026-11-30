use std::collections::HashMap;

use crate::{Signature, rolling::weak_checksum, signature::strong_hash};

#[derive(Clone, Debug, Default)]
pub struct BlockIndex {
    by_weak: HashMap<u32, Vec<usize>>,
}

impl BlockIndex {
    pub fn new(signature: &Signature) -> Self {
        let mut by_weak: HashMap<u32, Vec<usize>> = HashMap::new();
        for (index, block) in signature.blocks.iter().enumerate() {
            by_weak.entry(block.weak).or_default().push(index);
        }
        Self { by_weak }
    }

    /// Returns the first length-and-strong-hash-confirmed match for this window.
    pub fn find(&self, window: &[u8], signature: &Signature) -> Option<usize> {
        self.find_hashes(
            weak_checksum(window),
            strong_hash(window),
            window.len(),
            signature,
        )
    }

    pub(crate) fn find_hashes(
        &self,
        weak: u32,
        strong: [u8; 16],
        len: usize,
        signature: &Signature,
    ) -> Option<usize> {
        let candidates = self.by_weak.get(&weak)?;
        candidates.iter().copied().find(|index| {
            signature
                .blocks
                .get(*index)
                .is_some_and(|block| block.len == len && block.strong == strong)
        })
    }

    pub fn candidate_count(&self, weak: u32) -> usize {
        self.by_weak.get(&weak).map_or(0, Vec::len)
    }
}
