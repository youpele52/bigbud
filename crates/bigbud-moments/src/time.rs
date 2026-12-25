//! Fixed-format moment timestamps.
//!
//! * UTC: exactly `YYYY-MM-DDTHH:MM:SSZ` (RFC 3339 subset, no fractions, no offsets).
//! * Local: exactly `YYYY-MM-DDTHH:MM:SS`, a floating wall-clock time compared
//!   against the viewer's local clock.
//!
//! The byte shape is checked first so the `time` crate's flexible year and
//! sign handling cannot accept anything the TypeScript mirror rejects; the
//! `time` crate then checks calendar validity (for example February 30).

use time::macros::format_description;
use time::{Duration, OffsetDateTime, PrimitiveDateTime};

use crate::model::{Timezone, Window};

/// The largest distance between UTC and any civil time zone's wall clock that
/// is behind UTC, rounded up. A floating local time `t` has passed everywhere
/// once UTC is past `t + LOCAL_END_GRACE`.
pub const LOCAL_END_GRACE: Duration = Duration::hours(14);

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TimeError {
    #[error("expected `YYYY-MM-DDTHH:MM:SSZ`, got `{0}`")]
    UtcShape(String),
    #[error("expected `YYYY-MM-DDTHH:MM:SS`, got `{0}`")]
    LocalShape(String),
    #[error("`{0}` is not a valid calendar date and time")]
    Calendar(String),
    #[error("could not format a timestamp")]
    Format,
}

/// A point in time seen from one viewer: the UTC instant and the wall clock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Now {
    pub utc: OffsetDateTime,
    pub local: PrimitiveDateTime,
}

impl Now {
    /// A viewer whose wall clock is the given instant in its own offset.
    pub fn at(instant: OffsetDateTime) -> Self {
        Self {
            utc: instant.to_offset(time::UtcOffset::UTC),
            local: PrimitiveDateTime::new(instant.date(), instant.time()),
        }
    }
}

/// A parsed window bound in the window's own time zone mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bound {
    Utc(OffsetDateTime),
    Local(PrimitiveDateTime),
}

const SHAPE: &[u8; 19] = b"dddd-dd-ddTdd:dd:dd";

fn has_shape(bytes: &[u8]) -> bool {
    bytes.len() == SHAPE.len()
        && bytes
            .iter()
            .zip(SHAPE.iter())
            .all(|(byte, expected)| match expected {
                b'd' => byte.is_ascii_digit(),
                other => byte == other,
            })
}

fn parse_primitive(value: &str) -> Result<PrimitiveDateTime, TimeError> {
    let format = format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]");
    PrimitiveDateTime::parse(value, format).map_err(|_| TimeError::Calendar(value.to_owned()))
}

/// Parses `YYYY-MM-DDTHH:MM:SSZ`.
pub fn parse_utc(value: &str) -> Result<OffsetDateTime, TimeError> {
    let shaped = value
        .strip_suffix('Z')
        .filter(|body| has_shape(body.as_bytes()))
        .ok_or_else(|| TimeError::UtcShape(value.to_owned()))?;
    parse_primitive(shaped).map(PrimitiveDateTime::assume_utc)
}

/// Parses floating `YYYY-MM-DDTHH:MM:SS`.
pub fn parse_local(value: &str) -> Result<PrimitiveDateTime, TimeError> {
    if !has_shape(value.as_bytes()) {
        return Err(TimeError::LocalShape(value.to_owned()));
    }
    parse_primitive(value)
}

/// Parses a window bound according to the window's time zone mode.
pub fn parse_bound(value: &str, timezone: Timezone) -> Result<Bound, TimeError> {
    match timezone {
        Timezone::Utc => parse_utc(value).map(Bound::Utc),
        Timezone::Local => parse_local(value).map(Bound::Local),
    }
}

/// Formats an instant as `YYYY-MM-DDTHH:MM:SSZ` (sub-seconds dropped).
pub fn format_utc(instant: OffsetDateTime) -> Result<String, TimeError> {
    let format = format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]Z");
    instant
        .to_offset(time::UtcOffset::UTC)
        .format(format)
        .map_err(|_| TimeError::Format)
}

fn compare(bound: Bound, now: &Now) -> std::cmp::Ordering {
    match bound {
        Bound::Utc(instant) => instant.cmp(&now.utc),
        Bound::Local(wall) => wall.cmp(&now.local),
    }
}

/// Whether `now` lies inside the window, both ends inclusive. A window whose
/// bounds do not parse never contains anything.
pub fn window_contains(window: &Window, now: &Now) -> bool {
    let Ok(from) = parse_bound(&window.from, window.timezone) else {
        return false;
    };
    if compare(from, now).is_gt() {
        return false;
    }
    match &window.to {
        None => true,
        Some(to) => parse_bound(to, window.timezone).is_ok_and(|to| compare(to, now).is_ge()),
    }
}

/// Whether the window has ended for every viewer at UTC instant `now`. Local
/// windows only count as ended once their end has passed in every time zone.
pub fn window_ended_everywhere(window: &Window, now: OffsetDateTime) -> Result<bool, TimeError> {
    let Some(to) = &window.to else {
        return Ok(false);
    };
    Ok(match parse_bound(to, window.timezone)? {
        Bound::Utc(end) => end < now,
        Bound::Local(end) => end.assume_utc().saturating_add(LOCAL_END_GRACE) < now,
    })
}

#[cfg(test)]
#[path = "time.tests.rs"]
mod tests;
