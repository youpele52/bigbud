//! Global installs made by npm, pnpm, Bun, Yarn classic and Scoop.

mod command;
mod discover;
mod npm;
mod others;
mod owners;
mod pnpm;
mod registry;
mod scoop;

pub(crate) use command::install;
pub(crate) use discover::{discover, launched_target, package_root};
pub(crate) use others::others;
pub(crate) use registry::{latest, latest_url};

#[cfg(test)]
#[cfg(unix)]
#[path = "packages.fixture.rs"]
pub(crate) mod fixture;
#[cfg(test)]
#[cfg(unix)]
#[path = "packages.tests.rs"]
mod tests;
