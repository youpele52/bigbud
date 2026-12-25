//! CLI composition. Filesystem and TOML access live only here.

pub mod args;
mod commands;
mod content;
mod preview;

use args::{Cli, Command};

pub fn run(cli: Cli) -> anyhow::Result<()> {
    match cli.command {
        Command::Validate { content, feed } => commands::validate(&content, &feed),
        Command::Build {
            out,
            content,
            empty,
            now,
        } => commands::build(&out, &content, empty, now.as_deref()),
        Command::Bundle { out, content, now } => commands::bundle(&out, &content, now.as_deref()),
        Command::Preview(options) => preview::preview(&options),
    }
}
