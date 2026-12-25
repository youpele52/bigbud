use super::*;
use crate::test_support::moment;

fn feed(moments: usize) -> Feed {
    Feed {
        schema_version: SCHEMA_VERSION,
        generated_at: "2027-01-01T00:00:00Z".to_owned(),
        moments: (0..moments)
            .map(|index| moment(&format!("m-{index}")))
            .collect(),
        retired_ids: Vec::new(),
    }
}

fn bytes(feed: &Feed) -> Vec<u8> {
    serde_json::to_vec(feed).unwrap_or_default()
}

#[test]
fn accepts_a_valid_feed_and_ignores_unknown_top_level_fields() {
    let mut value = serde_json::to_value(feed(2)).unwrap_or_default();
    if let Some(object) = value.as_object_mut() {
        object.insert("signature".to_owned(), serde_json::json!("future"));
    }
    let raw = serde_json::to_vec(&value).unwrap_or_default();
    assert_eq!(
        parse_feed(&raw, &Rules::FEED).map(|feed| feed.moments.len()),
        Ok(2)
    );
}

#[test]
fn rejects_oversized_bodies_before_parsing() {
    let raw = vec![b' '; MAX_FEED_BYTES + 1];
    assert_eq!(
        parse_feed(&raw, &Rules::FEED),
        Err(FeedError::TooLarge {
            size: MAX_FEED_BYTES + 1
        })
    );
}

#[test]
fn rejects_unknown_schema_versions() {
    let mut future = feed(0);
    future.schema_version = 2;
    assert_eq!(
        parse_feed(&bytes(&future), &Rules::FEED),
        Err(FeedError::UnsupportedSchemaVersion)
    );
}

#[test]
fn enforces_counts_uniqueness_and_retired_ids() {
    assert!(validate_feed(&feed(MAX_MOMENTS), &Rules::FEED).is_ok());
    assert!(validate_feed(&feed(MAX_MOMENTS + 1), &Rules::FEED).is_err());
    let mut retired = feed(1);
    retired.retired_ids = vec!["m-0".to_owned()];
    assert!(validate_feed(&retired, &Rules::FEED).is_err());
    retired.retired_ids = (0..=MAX_RETIRED_IDS)
        .map(|index| format!("old-{index}"))
        .collect();
    assert!(validate_feed(&retired, &Rules::FEED).is_err());
    let mut duplicate = feed(2);
    duplicate.moments = vec![moment("same"), moment("same")];
    assert!(validate_feed(&duplicate, &Rules::FEED).is_err());
    let mut stamped = feed(0);
    stamped.generated_at = "2027-01-01T00:00:00".to_owned();
    assert!(validate_feed(&stamped, &Rules::FEED).is_err());
}

#[test]
fn rejects_explicit_nulls_and_missing_required_fields() {
    let raw = br#"{"schemaVersion":1,"generatedAt":"2027-01-01T00:00:00Z","moments":[],"retiredIds":null}"#;
    assert!(matches!(
        parse_feed(raw, &Rules::FEED),
        Err(FeedError::Shape(_))
    ));
    let raw = br#"{"schemaVersion":1,"generatedAt":"2027-01-01T00:00:00Z","moments":[]}"#;
    assert!(matches!(
        parse_feed(raw, &Rules::FEED),
        Err(FeedError::Shape(_))
    ));
}

#[test]
fn rejects_a_generated_at_more_than_a_day_ahead_of_the_clock() {
    let now = parse_utc("2027-01-01T00:00:00Z").expect("now");
    let mut stamped = feed(0);
    stamped.generated_at = "2027-01-02T00:00:00Z".to_owned();
    assert!(check_generated_at(&stamped, now).is_ok());
    stamped.generated_at = "2027-01-02T00:00:01Z".to_owned();
    let issues = check_generated_at(&stamped, now)
        .err()
        .map(|error| error.issues);
    let paths: Vec<&str> = issues
        .iter()
        .flatten()
        .map(|issue| issue.path.as_str())
        .collect();
    assert_eq!(paths, ["generatedAt"]);
    stamped.generated_at = "2027-01-01T00:00:00".to_owned();
    assert!(check_generated_at(&stamped, now).is_err());
    assert!(is_stamp_ahead(
        parse_utc("2099-01-01T00:00:00Z").expect("stamp"),
        now
    ));
    assert!(!is_stamp_ahead(now, now));
}
