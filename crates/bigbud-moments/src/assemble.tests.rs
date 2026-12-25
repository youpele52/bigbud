use time::macros::datetime;

use super::*;
use crate::model::Timezone;
use crate::pool::resolve_pool;
use crate::test_support::moment;

#[test]
fn drops_ended_windows_sorts_and_stamps() {
    let mut ended = moment("ended");
    ended.window.to = Some("2027-01-02T00:00:00Z".to_owned());
    let result = assemble(
        vec![moment("zeta"), ended, moment("alpha")],
        vec!["old".to_owned(), "old".to_owned()],
        datetime!(2027-01-03 00:00:00 UTC),
        &Rules::REMOTE_CONTENT,
    );
    let Ok(assembled) = result else {
        panic!("assemble failed: {result:?}");
    };
    let ids: Vec<&str> = assembled
        .feed
        .moments
        .iter()
        .map(|m| m.id.as_str())
        .collect();
    assert_eq!(ids, ["alpha", "zeta"]);
    assert_eq!(assembled.ended, ["ended"]);
    assert_eq!(assembled.feed.retired_ids, ["old"]);
    assert_eq!(assembled.feed.generated_at, "2027-01-03T00:00:00Z");
    assert!(assembled.json.ends_with("}\n"));
}

#[test]
fn an_empty_feed_is_valid_and_bundles_require_window_end() {
    let now = datetime!(2027-01-03 00:00:00 UTC);
    assert!(assemble(Vec::new(), Vec::new(), now, &Rules::REMOTE_CONTENT).is_ok());
    let mut open = moment("open");
    open.window.to = None;
    open.window.timezone = Timezone::Utc;
    assert!(matches!(
        assemble(vec![open], Vec::new(), now, &Rules::BUNDLED_CONTENT),
        Err(AssembleError::Invalid(_))
    ));
}

#[test]
fn pool_removes_retired_and_lets_the_feed_replace_built_ins() {
    let bundled = [moment("kept"), moment("retired"), moment("replaced")];
    let mut replacement = moment("replaced");
    replacement.message.title = "Remote".to_owned();
    let feed = Feed {
        schema_version: SCHEMA_VERSION,
        generated_at: "2027-01-01T00:00:00Z".to_owned(),
        moments: vec![replacement],
        retired_ids: vec!["retired".to_owned()],
    };
    let pool = resolve_pool(&bundled, Some(&feed));
    let summary: Vec<(&str, &str)> = pool
        .iter()
        .map(|m| (m.id.as_str(), m.message.title.as_str()))
        .collect();
    assert_eq!(summary, [("kept", "Hello"), ("replaced", "Remote")]);
    assert_eq!(resolve_pool(&bundled, None).len(), 3);
}
