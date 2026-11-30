mod apply;
mod block;
mod delta;
mod error;
mod index;
mod journal;
mod manifest;
mod rolling;
mod signature;
mod symlink;

pub use apply::{ApplyResult, DeltaApplier};
pub use block::{MAX_BLOCK_SIZE, MIN_BLOCK_SIZE, block_size};
pub use delta::{
    DeltaBatch, DeltaGeneration, DeltaGenerator, DeltaOp, MAX_DELTA_BATCH_BYTES, MAX_LITERAL_BYTES,
};
pub use error::TransferError;
pub use index::BlockIndex;
pub use journal::{JournalEntry, JournalState, MAX_JOURNAL_BYTES, TransferJournal};
pub use manifest::{Entry, EntryKind, EntrySkip, manifest_digest, validate_relative};
pub use rolling::{roll, weak_checksum};
pub use signature::{Signature, SignatureBlock, SignatureWriter, strong_hash};
pub use symlink::keep_link;

#[cfg(test)]
#[path = "apply.tests.rs"]
mod apply_tests;
#[cfg(test)]
#[path = "block.tests.rs"]
mod block_tests;
#[cfg(test)]
#[path = "delta.tests.rs"]
mod delta_tests;
#[cfg(test)]
#[path = "index.tests.rs"]
mod index_tests;
#[cfg(test)]
#[path = "journal.tests.rs"]
mod journal_tests;
#[cfg(test)]
#[path = "manifest.tests.rs"]
mod manifest_tests;
#[cfg(test)]
#[path = "rolling.tests.rs"]
mod rolling_tests;
#[cfg(test)]
#[path = "signature.tests.rs"]
mod signature_tests;
#[cfg(test)]
#[path = "symlink.tests.rs"]
mod symlink_tests;
