use std::fs;
use std::path::PathBuf;

use bigbud_moments::time::format_utc;
use time::Duration;

use super::*;

struct TempFile(PathBuf);

impl TempFile {
    fn new(name: &str, text: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("bigbud-moments-{name}-{}", std::process::id()));
        fs::write(&path, text).expect("write temp feed");
        Self(path)
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn feed_at(generated_at: &str) -> String {
    format!(r#"{{"schemaVersion":1,"generatedAt":"{generated_at}","moments":[],"retiredIds":[]}}"#)
}

#[test]
fn build_refuses_a_now_more_than_a_day_ahead() {
    let clock = OffsetDateTime::now_utc();
    let soon = format_utc(clock.saturating_add(Duration::hours(1))).expect("soon");
    assert!(resolve_now(Some(&soon)).is_ok());
    let far = format_utc(clock.saturating_add(Duration::hours(25))).expect("far");
    assert!(resolve_now(Some(&far)).is_err());
    assert!(resolve_now(Some("2027-01-01T00:00:00")).is_err());
}

#[test]
fn validate_checks_the_built_feed_stamp() {
    let now = parse_utc("2027-01-01T00:00:00Z").expect("now");
    let current = TempFile::new("feed-current.json", &feed_at("2027-01-01T00:00:00Z"));
    assert!(matches!(validate_built_feed(&current.0, now), Ok(true)));
    let future = TempFile::new("feed-future.json", &feed_at("2099-01-01T00:00:00Z"));
    assert!(validate_built_feed(&future.0, now).is_err());
    let missing = std::env::temp_dir().join("bigbud-moments-no-such-feed.json");
    assert!(matches!(validate_built_feed(&missing, now), Ok(false)));
}
