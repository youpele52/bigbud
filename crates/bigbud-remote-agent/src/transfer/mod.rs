mod active;
mod flow;
mod journal_store;
mod limits;
mod metadata;
mod names;
mod sender;
mod stage;
#[path = "stage.terminal.rs"]
mod stage_terminal;
mod workers;

pub(crate) use active::{
    current as active_transfers, register as register_transfer, unregister as unregister_transfer,
};
pub use flow::TransferFlow;
pub use journal_store::JournalStore;
pub use limits::{
    MAX_OPEN_TRANSFERS_PER_SESSION, MAX_TRANSFER_ENTRIES, MAX_TRANSFER_TOTAL_BYTES,
    TRANSFER_CREDIT_WINDOW_BYTES, TRANSFER_METADATA_CHECKPOINT_BYTES, TRANSFER_SPACE_MARGIN_BYTES,
    TRANSFER_STAGE_RETENTION_SECS,
};
pub(crate) use metadata::{effective_receiver_file_mode, system_time_from_unix_nanos};
pub use metadata::{initialize_receiver_umask, receiver_file_mode};
pub use sender::{ScannedManifest, scan_sources};
pub use stage::{ResolvedManifestPath, TransferStage, TransferSweepSummary};
pub use workers::TransferWorkers;

#[cfg(test)]
#[path = "flow.tests.rs"]
mod flow_tests;
#[cfg(test)]
#[path = "sender.tests.rs"]
mod sender_tests;
#[cfg(test)]
#[path = "stage.sweep.tests.rs"]
mod stage_sweep_tests;
#[cfg(test)]
#[path = "stage.tests.rs"]
mod stage_tests;
