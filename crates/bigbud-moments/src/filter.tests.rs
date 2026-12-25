use semver::Version;
use time::macros::datetime;

use super::*;
use crate::model::{Audience, Hemisphere, Platform};
use crate::test_support::moment;

fn context(version: Option<&Version>) -> FilterContext<'_> {
    FilterContext {
        now: Now::at(datetime!(2027-01-03 12:00:00 UTC)),
        platform: Platform::Desktop,
        channel: Some("stable"),
        version,
        locale: Some("en-GB"),
        hemisphere: Some(Hemisphere::North),
    }
}

fn with_audience(audience: Audience) -> Moment {
    let mut target = moment("target");
    target.audience = Some(audience);
    target
}

#[test]
fn filters_by_window() {
    let version = Version::new(0, 5, 0);
    let mut late = moment("late");
    late.window.from = "2027-01-04T00:00:00Z".to_owned();
    let pool = [moment("live"), late];
    let ids: Vec<&str> = eligible(&pool, &context(Some(&version)))
        .iter()
        .map(|m| m.id.as_str())
        .collect();
    assert_eq!(ids, ["live"]);
}

#[test]
fn matches_platform_channel_locale_and_hemisphere() {
    let version = Version::new(0, 5, 0);
    let ctx = context(Some(&version));
    let matching = Audience {
        platforms: Some(vec![Platform::Desktop]),
        channels: Some(vec!["stable".to_owned()]),
        locales: Some(vec!["en".to_owned()]),
        hemisphere: Some(Hemisphere::North),
        ..Audience::default()
    };
    assert!(is_eligible(&with_audience(matching.clone()), &ctx));
    for audience in [
        Audience {
            platforms: Some(vec![Platform::MobileWeb]),
            ..matching.clone()
        },
        Audience {
            channels: Some(vec!["nightly".to_owned()]),
            ..matching.clone()
        },
        Audience {
            locales: Some(vec!["e".to_owned(), "en-US".to_owned()]),
            ..matching.clone()
        },
        Audience {
            hemisphere: Some(Hemisphere::South),
            ..matching.clone()
        },
    ] {
        assert!(!is_eligible(&with_audience(audience), &ctx));
    }
    let unknown_hemisphere = FilterContext {
        hemisphere: None,
        ..ctx
    };
    assert!(!is_eligible(&with_audience(matching), &unknown_hemisphere));
}

#[test]
fn compares_versions_by_semver_precedence() {
    let audience = Audience {
        min_version: Some("0.5.0-beta.2".to_owned()),
        max_version: Some("0.5.0".to_owned()),
        ..Audience::default()
    };
    let target = with_audience(audience);
    for (raw, expected) in [
        ("0.5.0-beta.10", true),
        ("0.5.0-beta.1", false),
        ("0.5.0", true),
        ("0.5.0+build.1", true),
        ("0.5.1", false),
    ] {
        let version = Version::parse(raw).unwrap_or_else(|_| Version::new(0, 0, 0));
        assert_eq!(
            is_eligible(&target, &context(Some(&version))),
            expected,
            "{raw}"
        );
    }
    assert!(!is_eligible(&target, &context(None)));
}

#[test]
fn probabilities_follow_weights() {
    let mut heavy = moment("heavy");
    heavy.weight = Some(3);
    let light = moment("light");
    let shares: Vec<f64> = pick_probabilities(&[&heavy, &light])
        .iter()
        .map(|(_, s)| *s)
        .collect();
    assert_eq!(shares, [0.75, 0.25]);
}
