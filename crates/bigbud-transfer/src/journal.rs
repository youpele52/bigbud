use std::collections::HashSet;

use crate::TransferError;

const VERSION: u8 = 1;
const HEADER_BYTES: usize = 54;
const ENTRY_BYTES: usize = 13;
pub const MAX_JOURNAL_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum JournalState {
    Pending = 0,
    Partial = 1,
    Staged = 2,
    Skipped = 3,
    Failed = 4,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JournalEntry {
    pub index: u32,
    pub state: JournalState,
    pub verified_bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferJournal {
    pub transfer_id: [u8; 16],
    pub manifest_digest: [u8; 32],
    pub entries: Vec<JournalEntry>,
    pub committed: bool,
}

impl TransferJournal {
    /// Journals keep entries in index order, so the position is tried before a scan. Callers
    /// look up every file of a transfer, where a scan each time is quadratic.
    pub fn entry(&self, index: u32) -> Option<&JournalEntry> {
        self.position(index)
            .and_then(|position| self.entries.get(position))
    }

    pub fn entry_mut(&mut self, index: u32) -> Option<&mut JournalEntry> {
        self.position(index)
            .and_then(|position| self.entries.get_mut(position))
    }

    fn position(&self, index: u32) -> Option<usize> {
        let direct = index as usize;
        if self
            .entries
            .get(direct)
            .is_some_and(|entry| entry.index == index)
        {
            return Some(direct);
        }
        self.entries.iter().position(|entry| entry.index == index)
    }

    pub fn encode(&self) -> Result<Vec<u8>, TransferError> {
        let encoded_len = HEADER_BYTES
            .checked_add(
                self.entries
                    .len()
                    .checked_mul(ENTRY_BYTES)
                    .ok_or(TransferError::JournalTooLarge)?,
            )
            .ok_or(TransferError::JournalTooLarge)?;
        if encoded_len > MAX_JOURNAL_BYTES {
            return Err(TransferError::JournalTooLarge);
        }
        validate_unique_indices(&self.entries)?;
        let entry_count =
            u32::try_from(self.entries.len()).map_err(|_| TransferError::JournalTooLarge)?;
        let mut output = Vec::with_capacity(encoded_len);
        output.push(VERSION);
        output.extend_from_slice(&self.transfer_id);
        output.extend_from_slice(&self.manifest_digest);
        output.push(u8::from(self.committed));
        output.extend_from_slice(&entry_count.to_be_bytes());
        for entry in &self.entries {
            output.extend_from_slice(&entry.index.to_be_bytes());
            output.push(entry.state as u8);
            output.extend_from_slice(&entry.verified_bytes.to_be_bytes());
        }
        Ok(output)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, TransferError> {
        if bytes.len() > MAX_JOURNAL_BYTES {
            return Err(TransferError::JournalTooLarge);
        }
        if bytes.len() < HEADER_BYTES {
            return Err(TransferError::InvalidJournal);
        }
        let mut cursor = Cursor { bytes, offset: 0 };
        if cursor.take_u8()? != VERSION {
            return Err(TransferError::InvalidJournal);
        }
        let transfer_id = cursor.take_array::<16>()?;
        let manifest_digest = cursor.take_array::<32>()?;
        let committed = match cursor.take_u8()? {
            0 => false,
            1 => true,
            _ => return Err(TransferError::InvalidJournal),
        };
        let count = cursor.take_u32()? as usize;
        let expected_len = HEADER_BYTES
            .checked_add(
                count
                    .checked_mul(ENTRY_BYTES)
                    .ok_or(TransferError::JournalTooLarge)?,
            )
            .ok_or(TransferError::JournalTooLarge)?;
        if expected_len != bytes.len() {
            return Err(TransferError::InvalidJournal);
        }
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            entries.push(JournalEntry {
                index: cursor.take_u32()?,
                state: JournalState::decode(cursor.take_u8()?)?,
                verified_bytes: cursor.take_u64()?,
            });
        }
        validate_unique_indices(&entries)?;
        Ok(Self {
            transfer_id,
            manifest_digest,
            entries,
            committed,
        })
    }
}

impl JournalState {
    fn decode(value: u8) -> Result<Self, TransferError> {
        match value {
            0 => Ok(Self::Pending),
            1 => Ok(Self::Partial),
            2 => Ok(Self::Staged),
            3 => Ok(Self::Skipped),
            4 => Ok(Self::Failed),
            _ => Err(TransferError::InvalidJournal),
        }
    }
}

fn validate_unique_indices(entries: &[JournalEntry]) -> Result<(), TransferError> {
    let mut indices = HashSet::with_capacity(entries.len());
    if entries.iter().all(|entry| indices.insert(entry.index)) {
        Ok(())
    } else {
        Err(TransferError::InvalidJournal)
    }
}

struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl Cursor<'_> {
    fn take(&mut self, length: usize) -> Result<&[u8], TransferError> {
        let end = self
            .offset
            .checked_add(length)
            .ok_or(TransferError::InvalidJournal)?;
        let value = self
            .bytes
            .get(self.offset..end)
            .ok_or(TransferError::InvalidJournal)?;
        self.offset = end;
        Ok(value)
    }

    fn take_array<const N: usize>(&mut self) -> Result<[u8; N], TransferError> {
        let mut value = [0u8; N];
        for (destination, source) in value.iter_mut().zip(self.take(N)?.iter()) {
            *destination = *source;
        }
        Ok(value)
    }

    fn take_u8(&mut self) -> Result<u8, TransferError> {
        self.take(1)?
            .first()
            .copied()
            .ok_or(TransferError::InvalidJournal)
    }

    fn take_u32(&mut self) -> Result<u32, TransferError> {
        let mut value = 0u32;
        for byte in self.take(4)? {
            value = (value << 8) | u32::from(*byte);
        }
        Ok(value)
    }

    fn take_u64(&mut self) -> Result<u64, TransferError> {
        let mut value = 0u64;
        for byte in self.take(8)? {
            value = (value << 8) | u64::from(*byte);
        }
        Ok(value)
    }
}
