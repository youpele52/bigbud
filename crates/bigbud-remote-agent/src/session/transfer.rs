#[path = "transfer.control.rs"]
mod control;
#[path = "transfer.file.rs"]
mod file;
#[path = "transfer.open.rs"]
mod open;
#[path = "transfer.receive.rs"]
mod receive;
#[path = "transfer.signature.rs"]
mod signature;
#[path = "transfer.status.rs"]
mod status;
#[path = "transfer.sweep.rs"]
mod sweep;

pub use file::{PreparedTransferFile, TransferFilePreparation};
pub(super) use signature::SignatureAccumulator;
pub(super) const MAX_PENDING_TRANSFER_FILES: usize =
    crate::transfer::MAX_OPEN_TRANSFERS_PER_SESSION * 4;
pub use open::{PreparedTransferOpen, TransferOpenCompletion, TransferOpenPreparation};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferRole {
    Sender,
    Receiver,
}

pub struct TransferSession {
    pub id: [u8; 16],
    pub role: TransferRole,
    pub workspace: Option<crate::workspace::WorkspaceRoot>,
    pub manifest: Option<crate::transfer::ScannedManifest>,
    pub stage: Option<crate::transfer::TransferStage>,
    receiver: Option<receive::TransferReceiver>,
    pub destination: Vec<u8>,
    pub terminal_placement: bool,
    pub flow: crate::transfer::TransferFlow,
}

impl Drop for TransferSession {
    fn drop(&mut self) {
        crate::transfer::unregister_transfer(&self.id);
    }
}
