//! The Linux implementation. Every layer refuses instead of degrading.

pub mod landlock;
pub mod launch;
pub mod lifecycle;
pub mod mounts;
pub mod network;
pub mod privileges;
pub mod probe_run;
pub mod seccomp;
pub mod sys;

#[cfg(test)]
#[path = "layers.tests.rs"]
mod layers_tests;
