//! Home moments: the feed model, strict validation, eligibility filtering and
//! pure feed assembly.
//!
//! The library performs no I/O, starts no runtimes and builds for
//! `wasm32-unknown-unknown`, so a future Cloudflare Worker or browser tool can
//! reuse it. The `cli` feature adds the authoring binary (`validate`, `build`,
//! `bundle`, `preview`), which owns filesystem and TOML access.
//!
//! Dependency review for `time` (approved 2026-12-25): MIT OR Apache-2.0,
//! actively maintained by the `time-rs` project, used with default features off
//! (`parsing`, `formatting`, `macros`; `formatting` implies `std`). It adds only
//! the small `deranged`, `num-conv`, `powerfmt`, `time-core` and `time-macros`
//! crates and compiles for `wasm32-unknown-unknown`. The library never calls
//! `OffsetDateTime::now_utc`, which needs a platform clock; callers pass the
//! current time in. `clap` and `toml` are optional behind the `cli` feature.

pub mod assemble;
pub mod filter;
pub mod model;
pub mod pool;
pub mod time;
pub mod validate;

#[cfg(test)]
mod test_support;
