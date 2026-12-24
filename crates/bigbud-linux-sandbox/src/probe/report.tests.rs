#![allow(clippy::indexing_slicing)]

use super::report::{EXPECTATIONS, Outcome, evaluate, line, refused};

fn all_expected() -> String {
    EXPECTATIONS
        .iter()
        .map(|(check, outcome)| line(check, *outcome, 0) + "\n")
        .collect()
}

#[test]
fn qualifies_only_when_every_expectation_matches() {
    let report = evaluate(&all_expected(), 6);
    assert_eq!(report["qualified"], true);
    assert_eq!(report["reason"], serde_json::Value::Null);
    assert_eq!(report["landlockAbi"], 6);
}

#[test]
fn one_allowed_denial_disqualifies() {
    let output = all_expected().replace("probe spawn-shell denied", "probe spawn-shell allowed");
    let report = evaluate(&output, 6);
    assert_eq!(report["qualified"], false);
    assert_eq!(report["reason"], "probe-mismatch");
}

#[test]
fn missing_duplicate_unknown_or_malformed_lines_disqualify() {
    let full = all_expected();
    let missing: String = full
        .lines()
        .skip(1)
        .map(|text| format!("{text}\n"))
        .collect();
    let duplicate = format!("{full}{}\n", line("use-model-channel", Outcome::Allowed, 0));
    let unknown = format!("{full}{}\n", line("read-anything", Outcome::Denied, 0));
    for output in [missing, duplicate, unknown, format!("{full}garbage\n")] {
        assert_eq!(evaluate(&output, 6)["qualified"], false);
    }
}

#[test]
fn refusal_is_never_qualified() {
    let report = refused("userns-restricted", "errno 1", 0);
    assert_eq!(report["qualified"], false);
    assert_eq!(report["reason"], "userns-restricted");
}
