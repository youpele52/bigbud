#[path = "terminal_hook_control.rs"]
pub(super) mod control;
#[cfg(all(test, unix))]
#[path = "terminal_hook_input.rs"]
mod input;
#[cfg(all(test, unix))]
#[path = "terminal_hook_claude.rs"]
mod terminal_hook_claude;
#[cfg(all(test, unix))]
#[path = "terminal_hook_correlation.rs"]
mod terminal_hook_correlation;
#[cfg(all(test, unix))]
#[path = "terminal_hook_overlay.rs"]
mod terminal_hook_overlay;
#[cfg(all(test, unix))]
use bigbud_remote_agent::terminal_hook_owner::helper_command;

#[cfg(all(test, unix))]
#[path = "terminal_hook_pipeline.tests.rs"]
mod pipeline_tests;

#[path = "terminal_hook_launch.rs"]
pub(super) mod launch;
