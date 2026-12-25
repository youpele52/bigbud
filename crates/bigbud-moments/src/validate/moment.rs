//! Per-moment rules (section 6 of the home moments plan).

use semver::Version;

use super::Rules;
use super::issue::{Issues, ValidationError};
use super::limits::*;
use super::url::is_allowed_url;
use crate::model::{
    Audience, Cta, CtaAction, Effect, EffectPreset, Moment, Ornament, OrnamentPreset,
};
use crate::time::{Bound, parse_bound};

/// Whether `id` is lowercase kebab case (`a-z`, `0-9`, single dashes) and ≤ 64 chars.
pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_CHARS
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

fn is_blank(value: &str) -> bool {
    value.chars().all(|c| c.is_ascii_whitespace())
}

fn check_text(issues: &mut Issues, path: &str, value: &str, max: usize) {
    if is_blank(value) {
        issues.push(path, "must not be empty");
    } else if value.chars().count() > max {
        issues.push(path, format!("must be at most {max} characters"));
    }
}

fn is_settings_route(route: &str) -> bool {
    route.len() <= MAX_ROUTE_CHARS
        && route.strip_prefix("/settings").is_some_and(|rest| {
            rest.is_empty()
                || rest.strip_prefix('/').is_some_and(|segments| {
                    segments.split('/').all(|segment| {
                        !segment.is_empty()
                            && segment
                                .bytes()
                                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    })
                })
        })
}

fn is_hex_color(value: &str) -> bool {
    value.len() == 7
        && value
            .strip_prefix('#')
            .is_some_and(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn is_channel(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_AUDIENCE_TOKEN_CHARS
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// BCP 47-like: a 2–8 letter language subtag, then 1–8 alphanumeric subtags.
fn is_locale(value: &str) -> bool {
    let mut parts = value.split('-');
    let language_ok = parts.next().is_some_and(|lang| {
        (2..=8).contains(&lang.len()) && lang.bytes().all(|b| b.is_ascii_alphabetic())
    });
    language_ok
        && value.len() <= MAX_AUDIENCE_TOKEN_CHARS
        && parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

fn check_list<T>(
    issues: &mut Issues,
    path: &str,
    list: &Option<Vec<T>>,
    valid: impl Fn(&T) -> bool,
) {
    let Some(items) = list else { return };
    if items.is_empty() || items.len() > MAX_AUDIENCE_ITEMS {
        issues.push(path, format!("must list 1 to {MAX_AUDIENCE_ITEMS} entries"));
    }
    for (index, item) in items.iter().enumerate() {
        if !valid(item) {
            issues.push(format!("{path}[{index}]"), "is not a valid entry");
        }
    }
}

fn check_audience(issues: &mut Issues, path: &str, audience: &Audience) {
    check_list(
        issues,
        &format!("{path}.channels"),
        &audience.channels,
        |c| is_channel(c),
    );
    check_list(
        issues,
        &format!("{path}.platforms"),
        &audience.platforms,
        |_| true,
    );
    check_list(issues, &format!("{path}.locales"), &audience.locales, |l| {
        is_locale(l)
    });
    let mut parse = |field: &str, value: &Option<String>| {
        let raw = value.as_deref()?;
        let parsed = Version::parse(raw).ok();
        if parsed.is_none() {
            issues.push(format!("{path}.{field}"), "must be a semantic version");
        }
        parsed
    };
    let min = parse("minVersion", &audience.min_version);
    let max = parse("maxVersion", &audience.max_version);
    if let (Some(min), Some(max)) = (min, max)
        && min.cmp_precedence(&max).is_gt()
    {
        issues.push(format!("{path}.minVersion"), "must not be above maxVersion");
    }
}

fn check_cta(issues: &mut Issues, path: &str, cta: &Cta, rules: &Rules) {
    check_text(
        issues,
        &format!("{path}.label"),
        &cta.label,
        MAX_CTA_LABEL_CHARS,
    );
    let action = format!("{path}.action");
    match &cta.action {
        CtaAction::WhatsNew => {}
        CtaAction::Settings { route } if !is_settings_route(route) => {
            issues.push(format!("{action}.route"), "must be a /settings route");
        }
        CtaAction::Settings { .. } => {}
        CtaAction::Prefill { text } => {
            check_text(issues, &format!("{action}.text"), text, MAX_PREFILL_CHARS);
        }
        CtaAction::Url { href } if !is_allowed_url(href) => {
            issues.push(format!("{action}.href"), "is not an allowed link");
        }
        CtaAction::Url { .. } => {}
        CtaAction::Unknown if !rules.allow_unknown => {
            issues.push(format!("{action}.type"), "is not a known action");
        }
        CtaAction::Unknown => {}
    }
}

fn check_effect(issues: &mut Issues, path: &str, effect: &Effect, rules: &Rules) {
    if effect.preset == EffectPreset::Unknown && !rules.allow_unknown {
        issues.push(format!("{path}.preset"), "is not a known effect preset");
    }
    if let Some(palette) = &effect.palette {
        if palette.is_empty() || palette.len() > MAX_PALETTE_COLORS {
            issues.push(
                format!("{path}.palette"),
                format!("must list 1 to {MAX_PALETTE_COLORS} colors"),
            );
        }
        for (index, color) in palette.iter().enumerate() {
            if !is_hex_color(color) {
                issues.push(
                    format!("{path}.palette[{index}]"),
                    "must be a #rrggbb color",
                );
            }
        }
    }
}

fn check_ornament(issues: &mut Issues, path: &str, ornament: &Ornament, rules: &Rules) {
    if ornament.preset == OrnamentPreset::Unknown && !rules.allow_unknown {
        issues.push(format!("{path}.preset"), "is not a known ornament preset");
    }
}

fn check_window(issues: &mut Issues, path: &str, moment: &Moment, rules: &Rules) {
    let window = &moment.window;
    let from = parse_bound(&window.from, window.timezone);
    if let Err(error) = &from {
        issues.push(format!("{path}.from"), error.to_string());
    }
    let Some(to_raw) = &window.to else {
        if rules.require_window_end {
            issues.push(format!("{path}.to"), "is required for built-in moments");
        }
        return;
    };
    match (from, parse_bound(to_raw, window.timezone)) {
        (_, Err(error)) => issues.push(format!("{path}.to"), error.to_string()),
        (Ok(Bound::Utc(from)), Ok(Bound::Utc(to))) if from >= to => {
            issues.push(format!("{path}.to"), "must be after from");
        }
        (Ok(Bound::Local(from)), Ok(Bound::Local(to))) if from >= to => {
            issues.push(format!("{path}.to"), "must be after from");
        }
        _ => {}
    }
}

/// Checks one moment, reporting issues under `path`.
pub(crate) fn check_moment(issues: &mut Issues, path: &str, moment: &Moment, rules: &Rules) {
    if !is_valid_id(&moment.id) {
        issues.push(
            format!("{path}.id"),
            "must be lowercase kebab case, at most 64 characters",
        );
    }
    if let Some(weight) = moment.weight
        && !(MIN_WEIGHT..=MAX_WEIGHT).contains(&weight)
    {
        issues.push(
            format!("{path}.weight"),
            format!("must be {MIN_WEIGHT} to {MAX_WEIGHT}"),
        );
    }
    check_window(issues, &format!("{path}.window"), moment, rules);
    if let Some(audience) = &moment.audience {
        check_audience(issues, &format!("{path}.audience"), audience);
    }
    check_text(
        issues,
        &format!("{path}.message.title"),
        &moment.message.title,
        MAX_TITLE_CHARS,
    );
    if let Some(body) = &moment.message.body {
        check_text(
            issues,
            &format!("{path}.message.body"),
            body,
            MAX_BODY_CHARS,
        );
    }
    if let Some(cta) = &moment.cta {
        check_cta(issues, &format!("{path}.cta"), cta, rules);
    }
    if let Some(effect) = &moment.effect {
        check_effect(issues, &format!("{path}.effect"), effect, rules);
    }
    if let Some(ornament) = &moment.ornament {
        check_ornament(issues, &format!("{path}.ornament"), ornament, rules);
    }
}

/// Checks one moment on its own (used per authored file). Paths start at the
/// moment, for example `message.title`.
pub fn validate_moment(moment: &Moment, rules: &Rules) -> Result<(), ValidationError> {
    let mut issues = Issues::default();
    check_moment(&mut issues, "moment", moment, rules);
    issues.into_result()
}

#[cfg(test)]
#[path = "moment.tests.rs"]
mod tests;
