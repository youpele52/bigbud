//! Update steps that outlive the request, the worker and the app that started them.
//!
//! The journal, not this process, owns a running installer. Nothing here can signal one.

mod engine;
mod failure;
mod install;
mod journal;
mod launch;
mod output;
mod record;
mod redact;
mod restore;
mod slot;
mod snapshot;
mod steps;
mod verify;

pub use engine::Engine;
pub(crate) use failure::Failure;
pub(crate) use redact::{plain, redact_command};

#[cfg(test)]
#[cfg(unix)]
#[path = "engine.fixture.rs"]
pub(crate) mod fixture;
#[cfg(test)]
#[cfg(unix)]
#[path = "journal.tests.rs"]
mod journal_tests;
#[cfg(test)]
#[cfg(unix)]
#[path = "restore.tests.rs"]
mod restore_tests;
#[cfg(test)]
#[cfg(unix)]
#[path = "engine.tests.rs"]
mod tests;
