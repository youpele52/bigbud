mod core;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::{launch_desktop_host, run_desktop_host, run_desktop_proxy};
#[cfg(unix)]
mod terminal;
#[cfg(unix)]
pub use terminal::{run_terminal_proxy, run_terminal_server};

pub use core::{AgentState, AgentStateError, supervisor_socket_path};
pub(crate) use core::{
    assert_secure_directory, create_private_directories, set_private_permissions,
};
