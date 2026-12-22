//! Tools installed by their own maker into the user's home folder.

mod binary;
mod command;
mod discover;
mod folders;
mod muse;
mod offer;
mod settings;

pub(crate) use command::update;
pub(crate) use discover::{discover, files, single_binary};
pub(crate) use offer::offer;

#[cfg(test)]
#[cfg(unix)]
#[path = "vendor.tests.rs"]
mod tests;
