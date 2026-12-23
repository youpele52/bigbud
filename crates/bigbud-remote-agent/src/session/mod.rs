mod core;
#[cfg(any(
    target_os = "linux",
    all(target_os = "macos", target_arch = "aarch64"),
    windows
))]
pub use core::workspace_scoped::stdio::run_scoped_workspace_stdio;

#[cfg(unix)]
pub(crate) use core::DecodedHost;
pub use core::{
    AgentSession, PreparedOsIndexSearch, PreparedProcess, PreparedPtyControl, PreparedSearch,
    PreparedWorkspaceWatch, ProcessJob, SessionError, is_pty_control, protocol_error_frame,
    workspace_watch_event_frame,
};
pub(crate) use core::{
    HostLifecycle, PtyLifecycle, SnapshotSource, SnapshotTransfer, is_blocking_pty_control,
    produce_snapshot,
};
#[cfg(unix)]
pub use core::{
    PreparedTransferFile, PreparedTransferOpen, TransferFilePreparation, TransferOpenCompletion,
    TransferOpenPreparation,
};
