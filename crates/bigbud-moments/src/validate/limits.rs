//! Section 6 limits, mirrored by `@bigbud/shared/moments/validate`.

pub const MAX_FEED_BYTES: usize = 64 * 1024;
pub const MAX_MOMENTS: usize = 50;
pub const MAX_RETIRED_IDS: usize = 200;
pub const MAX_ID_CHARS: usize = 64;
pub const MIN_WEIGHT: u32 = 1;
pub const MAX_WEIGHT: u32 = 10;
pub const MAX_TITLE_CHARS: usize = 80;
pub const MAX_BODY_CHARS: usize = 240;
pub const MAX_CTA_LABEL_CHARS: usize = 32;
pub const MAX_PREFILL_CHARS: usize = 500;
pub const MAX_ROUTE_CHARS: usize = 128;
pub const MAX_PALETTE_COLORS: usize = 4;
pub const MAX_AUDIENCE_ITEMS: usize = 16;
pub const MAX_AUDIENCE_TOKEN_CHARS: usize = 35;
/// How far `generatedAt` may run ahead of the checking clock (servers, the CLI).
pub const MAX_GENERATED_AT_SKEW_HOURS: i64 = 24;
