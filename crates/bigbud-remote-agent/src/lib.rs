pub mod operations;
pub mod os_index;
pub mod paste_staging;
pub mod process;
pub mod pty;
pub mod resource_cleanup;
pub mod search;
pub mod state;
pub mod supervisor;
pub mod terminal_policy;
pub mod terminal_screen;
pub mod terminal_spool;
#[cfg(unix)]
pub mod transfer;
pub mod workspace;

mod session;

pub use session::{
    AgentSession, PreparedOsIndexSearch, PreparedProcess, PreparedPtyControl, PreparedSearch,
    PreparedTransferFile, PreparedTransferOpen, PreparedWorkspaceWatch, ProcessJob, SessionError,
    TransferFilePreparation, TransferOpenCompletion, TransferOpenPreparation, is_pty_control,
    protocol_error_frame, workspace_watch_event_frame,
};
pub mod identity;
pub mod inspect_local;
mod spawn_gate;

pub mod backend_service;
pub mod local_control;

pub mod service_lease;
