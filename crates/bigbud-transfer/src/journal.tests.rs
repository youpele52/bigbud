#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::{JournalEntry, JournalState, TransferJournal};

fn sample() -> TransferJournal {
    TransferJournal {
        transfer_id: [0x11; 16],
        manifest_digest: [0x22; 32],
        committed: true,
        entries: vec![
            JournalEntry {
                index: 0,
                state: JournalState::Pending,
                verified_bytes: 0,
            },
            JournalEntry {
                index: 1,
                state: JournalState::Partial,
                verified_bytes: 8192,
            },
            JournalEntry {
                index: 2,
                state: JournalState::Staged,
                verified_bytes: 12_345,
            },
            JournalEntry {
                index: 3,
                state: JournalState::Skipped,
                verified_bytes: 0,
            },
            JournalEntry {
                index: 4,
                state: JournalState::Failed,
                verified_bytes: 0,
            },
        ],
    }
}

#[test]
fn journal_encoding_round_trips_all_states_and_identity() {
    let journal = sample();
    assert_eq!(
        TransferJournal::decode(&journal.encode().unwrap()).unwrap(),
        journal
    );
}

#[test]
fn journal_decoder_rejects_truncation_unknown_state_duplicates_and_trailing_bytes() {
    let encoded = sample().encode().unwrap();
    assert!(TransferJournal::decode(&encoded[..encoded.len() - 1]).is_err());
    let mut unknown_state = encoded.clone();
    if let Some(byte) = unknown_state.get_mut(58) {
        *byte = 255;
    }
    assert!(TransferJournal::decode(&unknown_state).is_err());
    let mut duplicate = sample();
    if let Some(last) = duplicate.entries.last_mut() {
        last.index = 0;
    }
    assert!(duplicate.encode().is_err());
    let mut trailing = encoded;
    trailing.push(0);
    assert!(TransferJournal::decode(&trailing).is_err());
}

#[test]
fn journal_lookup_uses_the_entry_index_even_when_positions_differ() {
    let mut journal = sample();
    let first = journal.entries.first().map(|entry| entry.index).unwrap();
    assert_eq!(journal.entry(first), journal.entries.first());
    journal.entries.reverse();
    assert_eq!(journal.entry(first), journal.entries.last());
    journal.entry_mut(first).unwrap().verified_bytes = 7;
    assert_eq!(journal.entries.last().unwrap().verified_bytes, 7);
    assert!(journal.entry(u32::MAX).is_none());
}
