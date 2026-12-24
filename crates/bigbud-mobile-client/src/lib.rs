//! Outbound mobile gateway client. No listener or host credentials.
#[cfg(feature = "probe")]
uniffi::setup_scaffolding!();

pub mod admission;
pub mod pairing;
#[cfg(feature = "probe")]
mod probe;
pub mod wire;
