pub mod operations;
pub mod os_index;
pub mod paste_staging;
pub mod process;
pub use bigbud_terminal::pty;
pub mod resource_cleanup;
pub mod search;
pub mod state;
pub mod supervisor;
pub mod terminal_hook_install;
pub mod terminal_hook_install_opencode;
pub mod terminal_hook_owner;
#[cfg(unix)]
pub mod terminal_hook_relay;
#[cfg(unix)]
pub mod terminal_hook_remote;
/// Agent hooks for this host's PTYs; also named on non-Unix hosts, where it is never advertised.
pub const AGENT_STATUS_CAPABILITY: &str = "terminal.agent-status";
/// bigbud shell markers without agent hooks (`PtyCreateRequest.shell_integration`). Advertised
/// only by managed Unix remote agents: never by the terminal helper or the local desktop host.
pub const SHELL_INTEGRATION_CAPABILITY: &str = "terminal.shell-integration";
pub use bigbud_terminal::terminal_policy;

pub use bigbud_terminal::terminal_screen;
pub use bigbud_terminal::terminal_spool;
#[cfg(unix)]
pub mod transfer;
pub mod workspace;

mod session;

#[cfg(any(
    target_os = "linux",
    all(target_os = "macos", target_arch = "aarch64"),
    windows
))]
pub use session::run_scoped_workspace_stdio;
pub use session::{
    AgentSession, PreparedOsIndexSearch, PreparedProcess, PreparedPtyControl, PreparedSearch,
    PreparedWorkspaceWatch, ProcessJob, SessionError, is_pty_control, protocol_error_frame,
    workspace_watch_event_frame,
};
#[cfg(unix)]
pub use session::{
    PreparedTransferFile, PreparedTransferOpen, TransferFilePreparation, TransferOpenCompletion,
    TransferOpenPreparation,
};
pub mod identity;
pub mod inspect_local;
use bigbud_terminal::spawn_gate;

pub mod backend_service;
pub mod local_control;

pub mod service_lease;
