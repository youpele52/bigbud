//! Background services that keep running an old version after their tool is updated.

mod opencode;
mod proxy;
mod restart;

pub(crate) use restart::{Restart, is_service, plan, running_services};

#[cfg(test)]
#[cfg(target_os = "macos")]
#[path = "service.tests.rs"]
mod tests;
