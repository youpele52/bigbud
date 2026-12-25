//! Whole-feed rules: version gate, size, counts, unique ids and `retiredIds`.

use std::collections::HashSet;

use time::{Duration, OffsetDateTime};

use super::Rules;
use super::issue::{Issues, ValidationError};
use super::limits::{MAX_FEED_BYTES, MAX_GENERATED_AT_SKEW_HOURS, MAX_MOMENTS, MAX_RETIRED_IDS};
use super::moment::{check_moment, is_valid_id};
use crate::model::{Feed, SCHEMA_VERSION};
use crate::time::parse_utc;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FeedError {
    #[error("feed is {size} bytes, above the {MAX_FEED_BYTES}-byte limit")]
    TooLarge { size: usize },
    #[error("feed is not valid JSON: {0}")]
    Json(String),
    #[error("unsupported feed schemaVersion")]
    UnsupportedSchemaVersion,
    #[error("feed does not match the schema: {0}")]
    Shape(String),
    #[error("{0}")]
    Invalid(#[from] ValidationError),
}

/// Checks a decoded feed against every section 6 rule.
pub fn validate_feed(feed: &Feed, rules: &Rules) -> Result<(), ValidationError> {
    let mut issues = Issues::default();
    if feed.schema_version != SCHEMA_VERSION {
        issues.push("schemaVersion", format!("must be {SCHEMA_VERSION}"));
    }
    if let Err(error) = parse_utc(&feed.generated_at) {
        issues.push("generatedAt", error.to_string());
    }
    if feed.moments.len() > MAX_MOMENTS {
        issues.push(
            "moments",
            format!("must hold at most {MAX_MOMENTS} moments"),
        );
    }
    if feed.retired_ids.len() > MAX_RETIRED_IDS {
        issues.push(
            "retiredIds",
            format!("must hold at most {MAX_RETIRED_IDS} ids"),
        );
    }
    let mut ids = HashSet::new();
    for (index, moment) in feed.moments.iter().enumerate() {
        let path = format!("moments[{index}]");
        check_moment(&mut issues, &path, moment, rules);
        if !ids.insert(moment.id.as_str()) {
            issues.push(format!("{path}.id"), "duplicates another moment id");
        }
    }
    for (index, id) in feed.retired_ids.iter().enumerate() {
        let path = format!("retiredIds[{index}]");
        if !is_valid_id(id) {
            issues.push(path, "must be lowercase kebab case, at most 64 characters");
        } else if ids.contains(id.as_str()) {
            issues.push(path, "must not also be a moment id in this feed");
        }
    }
    issues.into_result()
}

/// Whether `stamp` is more than [`MAX_GENERATED_AT_SKEW_HOURS`] ahead of `now`.
pub fn is_stamp_ahead(stamp: OffsetDateTime, now: OffsetDateTime) -> bool {
    stamp > now.saturating_add(Duration::hours(MAX_GENERATED_AT_SKEW_HOURS))
}

/// Rejects a feed whose `generatedAt` is more than [`MAX_GENERATED_AT_SKEW_HOURS`]
/// ahead of `now`: servers only accept newer feeds, so a future stamp would
/// outrank every later fix, including the kill switch. The library has no
/// clock; callers pass theirs (mirrors the TypeScript validator's `now` option).
pub fn check_generated_at(feed: &Feed, now: OffsetDateTime) -> Result<(), ValidationError> {
    let mut issues = Issues::default();
    match parse_utc(&feed.generated_at) {
        Err(error) => issues.push("generatedAt", error.to_string()),
        Ok(stamp) if is_stamp_ahead(stamp, now) => issues.push(
            "generatedAt",
            format!("must not be more than {MAX_GENERATED_AT_SKEW_HOURS} hours in the future"),
        ),
        Ok(_) => {}
    }
    issues.into_result()
}

/// Decodes and validates raw feed bytes: size first, then JSON, then the
/// `schemaVersion` gate, then shape, then [`validate_feed`].
pub fn parse_feed(bytes: &[u8], rules: &Rules) -> Result<Feed, FeedError> {
    if bytes.len() > MAX_FEED_BYTES {
        return Err(FeedError::TooLarge { size: bytes.len() });
    }
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|error| FeedError::Json(error.to_string()))?;
    let version = value
        .get("schemaVersion")
        .and_then(serde_json::Value::as_u64);
    if version != Some(u64::from(SCHEMA_VERSION)) {
        return Err(FeedError::UnsupportedSchemaVersion);
    }
    let feed: Feed =
        serde_json::from_value(value).map_err(|error| FeedError::Shape(error.to_string()))?;
    validate_feed(&feed, rules)?;
    Ok(feed)
}

#[cfg(test)]
#[path = "feed.tests.rs"]
mod tests;
