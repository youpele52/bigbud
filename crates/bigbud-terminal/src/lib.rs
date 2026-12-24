//! Provider-neutral terminal primitives. Host admission, RPC and lifecycle wiring belong to callers.
pub mod hooks;
pub mod private_dir;
pub mod pty;
pub mod spawn_gate;
pub mod terminal_policy;
pub mod terminal_screen;
pub mod terminal_spool;
