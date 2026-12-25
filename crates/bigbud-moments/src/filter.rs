//! Client-side eligibility: window and audience. Mirrored by
//! `@bigbud/shared/moments/filter`. Rust uses it for validation tooling and
//! `preview`; the random pick lives only in TypeScript.

use semver::Version;

use crate::model::{Audience, Hemisphere, Moment, Platform};
use crate::time::{Now, window_contains};

/// Everything a viewer knows about itself when filtering.
#[derive(Debug, Clone, Copy)]
pub struct FilterContext<'a> {
    pub now: Now,
    pub platform: Platform,
    pub channel: Option<&'a str>,
    pub version: Option<&'a Version>,
    pub locale: Option<&'a str>,
    pub hemisphere: Option<Hemisphere>,
}

/// A locale entry matches the viewer's locale exactly or as a language prefix
/// (`en` matches `en-GB`), case-insensitively.
fn locale_matches(entry: &str, locale: &str) -> bool {
    let entry = entry.to_ascii_lowercase();
    let locale = locale.to_ascii_lowercase();
    locale == entry
        || locale
            .strip_prefix(entry.as_str())
            .is_some_and(|rest| rest.starts_with('-'))
}

fn version_bound_holds(bound: Option<&String>, version: Option<&Version>, below: bool) -> bool {
    let Some(raw) = bound else { return true };
    let (Ok(bound), Some(version)) = (Version::parse(raw), version) else {
        return false;
    };
    let ordering = version.cmp_precedence(&bound);
    if below {
        ordering.is_le()
    } else {
        ordering.is_ge()
    }
}

fn audience_matches(audience: &Audience, context: &FilterContext<'_>) -> bool {
    let platform_ok = audience
        .platforms
        .as_ref()
        .is_none_or(|platforms| platforms.contains(&context.platform));
    let channel_ok = audience.channels.as_ref().is_none_or(|channels| {
        context
            .channel
            .is_some_and(|channel| channels.iter().any(|entry| entry == channel))
    });
    let locale_ok = audience.locales.as_ref().is_none_or(|locales| {
        context
            .locale
            .is_some_and(|locale| locales.iter().any(|entry| locale_matches(entry, locale)))
    });
    let hemisphere_ok = audience
        .hemisphere
        .is_none_or(|hemisphere| context.hemisphere == Some(hemisphere));
    platform_ok
        && channel_ok
        && locale_ok
        && hemisphere_ok
        && version_bound_holds(audience.min_version.as_ref(), context.version, false)
        && version_bound_holds(audience.max_version.as_ref(), context.version, true)
}

/// Whether the moment's window contains now and its audience matches.
pub fn is_eligible(moment: &Moment, context: &FilterContext<'_>) -> bool {
    window_contains(&moment.window, &context.now)
        && moment
            .audience
            .as_ref()
            .is_none_or(|audience| audience_matches(audience, context))
}

/// The eligible subset, in pool order.
pub fn eligible<'m>(moments: &'m [Moment], context: &FilterContext<'_>) -> Vec<&'m Moment> {
    moments
        .iter()
        .filter(|moment| is_eligible(moment, context))
        .collect()
}

/// Each eligible moment's pick probability (weight over total weight). This
/// ignores the "no immediate repeat" rule, which depends on client history.
pub fn pick_probabilities<'m>(eligible: &[&'m Moment]) -> Vec<(&'m Moment, f64)> {
    let total: u32 = eligible
        .iter()
        .map(|moment| moment.effective_weight())
        .sum();
    eligible
        .iter()
        .map(|moment| {
            let share = f64::from(moment.effective_weight()) / f64::from(total.max(1));
            (*moment, share)
        })
        .collect()
}

#[cfg(test)]
#[path = "filter.tests.rs"]
mod tests;
