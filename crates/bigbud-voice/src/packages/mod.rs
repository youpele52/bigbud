mod catalog;
mod filesystem;
mod lifecycle;
mod validation;
pub use validation::validate;

#[cfg(test)]
mod tests;

pub use catalog::{FilePin, FileRole, PACKAGES, Package, Profile, find};
