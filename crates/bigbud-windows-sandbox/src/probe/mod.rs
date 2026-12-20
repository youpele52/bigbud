//! The qualification probe: the exact production profile, checked from inside.

pub mod report;
#[cfg(test)]
#[path = "report.tests.rs"]
mod report_tests;

#[cfg(windows)]
pub mod checks;
#[cfg(windows)]
pub mod echo;
