//! Strict validation for feeds and authored content.

mod feed;
mod issue;
pub mod limits;
mod moment;
mod url;

pub use feed::{FeedError, check_generated_at, is_stamp_ahead, parse_feed, validate_feed};
pub use issue::{Issue, ValidationError};
pub use moment::{is_valid_id, validate_moment};
pub use url::is_allowed_url;

/// Which source is being validated; the rules differ only in two switches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rules {
    /// Accept presets and CTA actions this version does not know. True for
    /// received feeds (forward compatibility), false for authored content.
    pub allow_unknown: bool,
    /// Require `window.to` (built-in moments ship inside the app).
    pub require_window_end: bool,
}

impl Rules {
    /// A feed received over the network or read at build time.
    pub const FEED: Self = Self {
        allow_unknown: true,
        require_window_end: false,
    };
    /// The generated built-in moments file.
    pub const BUNDLED_FEED: Self = Self {
        allow_unknown: true,
        require_window_end: true,
    };
    /// Authored `content/moments/remote/` files.
    pub const REMOTE_CONTENT: Self = Self {
        allow_unknown: false,
        require_window_end: false,
    };
    /// Authored `content/moments/bundled/` files.
    pub const BUNDLED_CONTENT: Self = Self {
        allow_unknown: false,
        require_window_end: true,
    };
}
