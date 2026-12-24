//! R1 tests: scanner, model, serializer round trips (character sets included), the fixture
//! corpus, queries, the actor, golden outputs for the cross-engine harness, the alacritty
//! prototype, and benches.

mod actor;
mod alacritty;
mod bench;
mod charsets;
mod corpus;
mod dump;
mod fixtures;
mod goldens;
mod model;
mod random;
mod scanner;
mod shell_marks;

pub(super) use dump::{Dump, dump};
