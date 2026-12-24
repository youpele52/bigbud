//! The qualification probe: the exact production profile, checked from inside.

pub mod report;
#[cfg(test)]
#[path = "report.tests.rs"]
mod report_tests;

#[cfg(target_os = "linux")]
pub mod checks;
#[cfg(target_os = "linux")]
pub mod echo;
