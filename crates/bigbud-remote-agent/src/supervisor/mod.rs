mod control;
mod core;
#[cfg(target_os = "linux")]
pub(crate) use core::forward_authenticated_proxy;
#[cfg(unix)]
mod logging;

#[cfg(unix)]
pub(crate) use control::register_exit_receipt;
pub use control::{request_restart, request_shutdown, shutdown_response};
#[cfg(unix)]
pub use core::daemonize::detach_from_launcher;
#[cfg(unix)]
pub use core::upgrade::{UpgradeOutcome, check_upgrade, request_upgrade, resume_supervisor};
pub use core::{SupervisorOptions, run_supervisor_with};
pub use core::{SupervisorPreparation, prepare_supervisor, run_proxy, run_supervisor};
#[cfg(unix)]
pub use logging::SupervisorLogging;
