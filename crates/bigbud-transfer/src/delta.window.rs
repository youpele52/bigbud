use std::io::Read;

use crate::TransferError;

pub(super) struct RingWindow {
    bytes: Vec<u8>,
    start: usize,
    len: usize,
}

impl RingWindow {
    pub(super) fn read<R: Read>(
        reader: &mut R,
        capacity: usize,
        len: usize,
    ) -> Result<Self, TransferError> {
        let mut window = Self {
            bytes: vec![0; capacity],
            start: 0,
            len: 0,
        };
        window.fill(reader, len)?;
        Ok(window)
    }

    pub(super) fn fill<R: Read>(
        &mut self,
        reader: &mut R,
        len: usize,
    ) -> Result<(), TransferError> {
        if len > self.bytes.len() {
            return Err(TransferError::InvalidSignature);
        }
        self.start = 0;
        self.len = len;
        let (target, _) = self.bytes.split_at_mut(len);
        super::read_exact_or_changed(reader, target)
    }

    pub(super) fn len(&self) -> usize {
        self.len
    }

    pub(super) fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub(super) fn slices(&self) -> (&[u8], &[u8]) {
        let (before, after) = self.bytes.split_at(self.start);
        let first_len = self.len.min(after.len());
        let (first, _) = after.split_at(first_len);
        let (second, _) = before.split_at(self.len - first_len);
        (first, second)
    }

    pub(super) fn weak(&self) -> u32 {
        let (first, second) = self.slices();
        let (a, b) = first.iter().chain(second.iter()).enumerate().fold(
            (0u32, 0u32),
            |(a, b), (index, byte)| {
                let value = u32::from(*byte);
                let weight = ((self.len - index) & 0xffff) as u32;
                (
                    a.wrapping_add(value),
                    b.wrapping_add(weight.wrapping_mul(value)),
                )
            },
        );
        (b & 0xffff) << 16 | (a & 0xffff)
    }

    pub(super) fn pop_front(&mut self) -> Option<u8> {
        if self.len == 0 {
            return None;
        }
        let value = self.bytes.get(self.start).copied()?;
        self.start = (self.start + 1) % self.bytes.len();
        self.len -= 1;
        Some(value)
    }

    pub(super) fn push_back(&mut self, value: u8) -> Result<(), TransferError> {
        if self.len >= self.bytes.len() || self.bytes.is_empty() {
            return Err(TransferError::InvalidSignature);
        }
        let index = (self.start + self.len) % self.bytes.len();
        if let Some(slot) = self.bytes.get_mut(index) {
            *slot = value;
            self.len += 1;
            Ok(())
        } else {
            Err(TransferError::InvalidSignature)
        }
    }

    pub(super) fn clear(&mut self) {
        self.start = 0;
        self.len = 0;
    }
}
