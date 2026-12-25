//! Pure feed assembly for the `build` and `bundle` commands.

use time::OffsetDateTime;

use crate::model::{Feed, Moment, SCHEMA_VERSION};
use crate::time::{TimeError, format_utc, window_ended_everywhere};
use crate::validate::limits::MAX_FEED_BYTES;
use crate::validate::{Rules, ValidationError, validate_feed};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AssembleError {
    #[error(transparent)]
    Time(#[from] TimeError),
    #[error("assembled feed is invalid:\n{0}")]
    Invalid(#[from] ValidationError),
    #[error("assembled feed is {size} bytes, above the {MAX_FEED_BYTES}-byte limit")]
    TooLarge { size: usize },
    #[error("could not serialize the feed: {0}")]
    Serialize(String),
}

/// A feed ready to write, plus the ids left out because their window ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assembled {
    pub feed: Feed,
    pub json: String,
    pub ended: Vec<String>,
}

/// Drops moments whose window ended everywhere, sorts by id, stamps
/// `generatedAt`, validates with `rules` and serializes (pretty, trailing
/// newline). An empty moment list is valid: it is the kill switch.
pub fn assemble(
    moments: Vec<Moment>,
    retired_ids: Vec<String>,
    now: OffsetDateTime,
    rules: &Rules,
) -> Result<Assembled, AssembleError> {
    let mut kept = Vec::with_capacity(moments.len());
    let mut ended = Vec::new();
    for moment in moments {
        if window_ended_everywhere(&moment.window, now)? {
            ended.push(moment.id);
        } else {
            kept.push(moment);
        }
    }
    kept.sort_by(|left, right| left.id.cmp(&right.id));
    let mut retired_ids = retired_ids;
    retired_ids.sort();
    retired_ids.dedup();
    let feed = Feed {
        schema_version: SCHEMA_VERSION,
        generated_at: format_utc(now)?,
        moments: kept,
        retired_ids,
    };
    validate_feed(&feed, rules)?;
    let mut json = serde_json::to_string_pretty(&feed)
        .map_err(|error| AssembleError::Serialize(error.to_string()))?;
    json.push('\n');
    if json.len() > MAX_FEED_BYTES {
        return Err(AssembleError::TooLarge { size: json.len() });
    }
    Ok(Assembled { feed, json, ended })
}

#[cfg(test)]
#[path = "assemble.tests.rs"]
mod tests;
