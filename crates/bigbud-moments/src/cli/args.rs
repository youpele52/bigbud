//! Command-line arguments.

use std::path::PathBuf;

use bigbud_moments::model::{Hemisphere, Platform};
use clap::{Args, Parser, Subcommand, ValueEnum};

const DEFAULT_CONTENT: &str = "content/moments";
const DEFAULT_FEED: &str = "apps/marketing/public/moments/v1/feed.json";

#[derive(Debug, Parser)]
#[command(
    name = "bigbud-moments",
    about = "Validate, build and preview bigbud home moments"
)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Validate `remote/` and `bundled/` content, and the built feed when it exists.
    Validate {
        #[arg(long, default_value = DEFAULT_CONTENT)]
        content: PathBuf,
        /// The built remote feed; also checked so its `generatedAt` is not in the future.
        #[arg(long, default_value = DEFAULT_FEED)]
        feed: PathBuf,
    },
    /// Build the remote feed from `remote/` (drops moments whose window ended).
    Build {
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value = DEFAULT_CONTENT)]
        content: PathBuf,
        /// Write a feed with no moments (kill switch); keeps `retiredIds`.
        #[arg(long)]
        empty: bool,
        /// `generatedAt` and the ended-window cut-off (`YYYY-MM-DDTHH:MM:SSZ`); defaults to now.
        /// At most 24 hours ahead of the system clock.
        #[arg(long)]
        now: Option<String>,
    },
    /// Generate the built-in moments file from `bundled/`.
    Bundle {
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value = DEFAULT_CONTENT)]
        content: PathBuf,
        #[arg(long)]
        now: Option<String>,
    },
    /// Print the moments eligible at a time and their pick probabilities.
    Preview(PreviewArgs),
}

#[derive(Debug, Args)]
pub struct PreviewArgs {
    /// RFC 3339 time; its offset sets the viewer's local wall clock.
    #[arg(long)]
    pub at: String,
    #[arg(long, value_enum)]
    pub platform: PlatformArg,
    #[arg(long, default_value = DEFAULT_CONTENT)]
    pub content: PathBuf,
    #[arg(long)]
    pub channel: Option<String>,
    #[arg(long = "app-version")]
    pub app_version: Option<String>,
    #[arg(long)]
    pub locale: Option<String>,
    #[arg(long, value_enum)]
    pub hemisphere: Option<HemisphereArg>,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
#[value(rename_all = "camelCase")]
pub enum PlatformArg {
    Desktop,
    MobileWeb,
    Marketing,
    MobileApp,
}

impl From<PlatformArg> for Platform {
    fn from(value: PlatformArg) -> Self {
        match value {
            PlatformArg::Desktop => Platform::Desktop,
            PlatformArg::MobileWeb => Platform::MobileWeb,
            PlatformArg::Marketing => Platform::Marketing,
            PlatformArg::MobileApp => Platform::MobileApp,
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum HemisphereArg {
    North,
    South,
}

impl From<HemisphereArg> for Hemisphere {
    fn from(value: HemisphereArg) -> Self {
        match value {
            HemisphereArg::North => Hemisphere::North,
            HemisphereArg::South => Hemisphere::South,
        }
    }
}
