//! Provider-neutral maintenance decisions and bounded local-process protocol.
//!
//! Persistence, authorization, network access, and package-manager selection
//! remain owned by the authenticated application process.

mod brew;
mod command;
mod context;
mod custom;
mod evidence;
mod network;
mod operation;
mod packages;
mod probe;
mod process;
mod protocol;
mod route;
mod schedule;
mod service;
mod usage;
mod vendor;
mod version;

pub use context::Context;
pub use operation::Engine;
pub use process::Worker;
pub use protocol::*;

pub const PROTOCOL_VERSION: u16 = 1;
pub const MAX_FRAME_BYTES: usize = 64 * 1024;
