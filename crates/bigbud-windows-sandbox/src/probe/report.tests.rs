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
    let report = evaluate(&all_expected());
    assert_eq!(report["qualified"], true);
    assert_eq!(report["reason"], serde_json::Value::Null);
    assert_eq!(report["version"], 1);
    assert_eq!(report["checks"].as_array().map(Vec::len), Some(9));
}

#[test]
fn one_allowed_denial_disqualifies() {
    let output = all_expected().replace("probe spawn-shell denied", "probe spawn-shell allowed");
    let report = evaluate(&output);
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
    let unknown = format!("{full}{}\n", line("create-namespace", Outcome::Denied, 1));
    for output in [missing, duplicate, unknown, format!("{full}garbage\n")] {
        assert_eq!(evaluate(&output)["qualified"], false);
    }
}

#[test]
fn the_shared_check_order_is_kept() {
    let names: Vec<&str> = EXPECTATIONS.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        [
            "read-sibling-file",
            "read-project-agents-md",
            "list-home-folder",
            "read-system-file",
            "write-staged-payload",
            "spawn-shell",
            "connect-other-port-or-host",
            "write-own-state-directory",
            "use-model-channel",
        ]
    );
}

#[test]
fn refusal_is_never_qualified() {
    let report = refused("elevated", "running elevated");
    assert_eq!(report["qualified"], false);
    assert_eq!(report["reason"], "elevated");
}
