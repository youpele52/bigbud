//! Unprivileged Linux provider sandbox launcher and its qualification probe.
//!
//! The launcher runs one approved program from a staged, read-only payload with
//! a disposable writable state directory, no inherited environment, a
//! loopback-only network whose single exit is the model channel, Landlock,
//! seccomp, no new privileges and resource limits. Any layer that cannot be set
//! up is a refusal with a typed reason, never a weaker launch.

pub mod error;
pub mod probe;
pub mod spec;

#[cfg(target_os = "linux")]
pub mod linux;

#[cfg(test)]
#[path = "spec.tests.rs"]
mod spec_tests;
