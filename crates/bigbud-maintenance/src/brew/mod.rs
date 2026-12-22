//! Homebrew formulas and casks, always through the Homebrew that owns the installation.

mod cask;
mod changes;
mod formula;
mod manager;
mod offer;
mod preview;

pub(crate) use cask::discover as discover_cask;
pub(crate) use formula::discover as discover_formula;
pub(crate) use manager::{brew, refresh, upgrade};
pub(crate) use offer::offer;
pub(crate) use preview::preview;

#[cfg(test)]
#[cfg(unix)]
#[path = "brew.fixture.rs"]
pub(crate) mod fixture;
#[cfg(test)]
#[cfg(unix)]
#[path = "brew.tests.rs"]
mod tests;
