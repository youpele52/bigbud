use super::*;
use crate::model::{Hemisphere, Intensity, Message, OrnamentAnchor, Platform};
use crate::test_support::{local_window, moment};

fn issues_for(moment: &Moment, rules: &Rules) -> Vec<String> {
    match validate_moment(moment, rules) {
        Ok(()) => Vec::new(),
        Err(error) => error.issues.into_iter().map(|issue| issue.path).collect(),
    }
}

#[test]
fn accepts_a_complete_moment() {
    let mut full = moment("new-year-2027");
    full.weight = Some(10);
    full.audience = Some(Audience {
        channels: Some(vec!["stable".to_owned()]),
        platforms: Some(vec![Platform::Desktop, Platform::MobileWeb]),
        min_version: Some("0.5.0".to_owned()),
        max_version: Some("0.6.0-beta.1".to_owned()),
        locales: Some(vec!["en".to_owned(), "pt-BR".to_owned()]),
        hemisphere: Some(Hemisphere::North),
    });
    full.message.body = Some("b".repeat(240));
    full.cta = Some(Cta {
        label: "c".repeat(32),
        action: CtaAction::Settings {
            route: "/settings/appearance".to_owned(),
        },
    });
    full.effect = Some(Effect {
        preset: EffectPreset::Snow,
        intensity: Intensity::Medium,
        palette: Some(vec!["#ffffff".to_owned(), "#A0B1C2".to_owned()]),
    });
    full.ornament = Some(Ornament {
        preset: OrnamentPreset::SantaHat,
        anchor: OrnamentAnchor::Logo,
    });
    assert_eq!(
        issues_for(&full, &Rules::BUNDLED_CONTENT),
        Vec::<String>::new()
    );
}

#[test]
fn enforces_id_weight_and_text_limits() {
    let mut bad = moment("Not_Kebab");
    bad.weight = Some(11);
    bad.message = Message {
        title: "t".repeat(81),
        body: Some("  ".to_owned()),
    };
    assert_eq!(
        issues_for(&bad, &Rules::FEED),
        [
            "moment.id",
            "moment.weight",
            "moment.message.title",
            "moment.message.body"
        ]
    );
    assert!(is_valid_id(&"a".repeat(64)));
    assert!(!is_valid_id(&"a".repeat(65)));
    assert!(!is_valid_id("a--b"));
    assert!(!is_valid_id("-a"));
}

#[test]
fn built_in_moments_require_an_end_and_windows_must_be_ordered() {
    let mut open = moment("open");
    open.window = local_window("2027-01-01T00:00:00", None);
    assert_eq!(issues_for(&open, &Rules::FEED), Vec::<String>::new());
    assert_eq!(
        issues_for(&open, &Rules::BUNDLED_CONTENT),
        ["moment.window.to"]
    );
    let mut reversed = moment("reversed");
    reversed.window = local_window("2027-01-02T00:00:00", Some("2027-01-02T00:00:00"));
    assert_eq!(issues_for(&reversed, &Rules::FEED), ["moment.window.to"]);
    let mut mixed = moment("mixed");
    mixed.window = local_window("2027-01-01T00:00:00Z", Some("2027-01-02T00:00:00"));
    assert_eq!(issues_for(&mixed, &Rules::FEED), ["moment.window.from"]);
}

#[test]
fn unknown_presets_and_actions_pass_feeds_but_not_content() {
    let mut future = moment("future");
    future.cta = Some(Cta {
        label: "Go".to_owned(),
        action: CtaAction::Unknown,
    });
    future.effect = Some(Effect {
        preset: EffectPreset::Unknown,
        intensity: Intensity::Low,
        palette: None,
    });
    future.ornament = Some(Ornament {
        preset: OrnamentPreset::Unknown,
        anchor: OrnamentAnchor::Logo,
    });
    assert_eq!(issues_for(&future, &Rules::FEED), Vec::<String>::new());
    assert_eq!(
        issues_for(&future, &Rules::REMOTE_CONTENT),
        [
            "moment.cta.action.type",
            "moment.effect.preset",
            "moment.ornament.preset"
        ]
    );
}

#[test]
fn checks_cta_targets_palette_and_audience_values() {
    let mut bad = moment("bad");
    bad.cta = Some(Cta {
        label: "Open".to_owned(),
        action: CtaAction::Url {
            href: "https://example.com".to_owned(),
        },
    });
    bad.effect = Some(Effect {
        preset: EffectPreset::Glow,
        intensity: Intensity::Low,
        palette: Some(vec!["#fff".to_owned(); 5]),
    });
    bad.audience = Some(Audience {
        min_version: Some("1.0.0".to_owned()),
        max_version: Some("0.9.0".to_owned()),
        locales: Some(vec!["e".to_owned()]),
        ..Audience::default()
    });
    let issues = issues_for(&bad, &Rules::FEED);
    assert!(issues.contains(&"moment.cta.action.href".to_owned()));
    assert!(issues.contains(&"moment.effect.palette".to_owned()));
    assert!(issues.contains(&"moment.effect.palette[0]".to_owned()));
    assert!(issues.contains(&"moment.audience.minVersion".to_owned()));
    assert!(issues.contains(&"moment.audience.locales[0]".to_owned()));
    for route in ["/settings", "/settings/appearance", "/settings/a-1/b"] {
        assert!(is_settings_route(route), "{route}");
    }
    for route in [
        "/setting",
        "/settings/",
        "/settingsx",
        "/settings//a",
        "/settings/A",
    ] {
        assert!(!is_settings_route(route), "{route}");
    }
}
