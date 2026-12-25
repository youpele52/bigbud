//! Fixture parity: the Vitest suite in `packages/shared/src/moments/` reads the
//! same files, so both validators must agree on every one of them. Each invalid
//! fixture must fail for the reason recorded in `fixtures/invalid-reasons.json`
//! (failure kind, plus the first issue path for rule failures).

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use bigbud_moments::validate::{FeedError, Rules, parse_feed};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct ExpectedFailure {
    failure: String,
    path: Option<String>,
}

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixtures(kind: &str) -> io::Result<Vec<(String, Vec<u8>)>> {
    let dir = crate_dir().join("fixtures").join(kind);
    let mut files = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let path = entry?.path();
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            files.push(path);
        }
    }
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let name = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            Ok((name, fs::read(&path)?))
        })
        .collect()
}

fn expected_failures() -> io::Result<BTreeMap<String, ExpectedFailure>> {
    let raw = fs::read(crate_dir().join("fixtures/invalid-reasons.json"))?;
    serde_json::from_slice(&raw).map_err(io::Error::other)
}

/// The failure kind and first issue path, named like the TypeScript validator's `failure`.
fn failure_of(error: &FeedError) -> (&'static str, Option<&str>) {
    match error {
        FeedError::TooLarge { .. } => ("tooLarge", None),
        FeedError::Json(_) => ("json", None),
        FeedError::UnsupportedSchemaVersion => ("schemaVersion", None),
        FeedError::Shape(_) => ("shape", None),
        FeedError::Invalid(invalid) => (
            "invalid",
            invalid.issues.first().map(|issue| issue.path.as_str()),
        ),
    }
}

fn read_repo_file(relative: &str) -> io::Result<Vec<u8>> {
    fs::read(Path::new(&crate_dir()).join("../..").join(relative))
}

#[test]
fn every_valid_fixture_passes() {
    let fixtures = fixtures("valid").expect("valid fixtures");
    assert!(!fixtures.is_empty());
    for (name, bytes) in fixtures {
        if let Err(error) = parse_feed(&bytes, &Rules::FEED) {
            panic!("{name} should be valid: {error}");
        }
    }
}

#[test]
fn every_invalid_fixture_fails_for_its_recorded_reason() {
    let fixtures = fixtures("invalid").expect("invalid fixtures");
    let expected = expected_failures().expect("invalid-reasons.json");
    assert!(!fixtures.is_empty());
    let names: Vec<&str> = fixtures.iter().map(|(name, _)| name.as_str()).collect();
    let recorded: Vec<&str> = expected.keys().map(String::as_str).collect();
    assert_eq!(
        recorded, names,
        "invalid-reasons.json must list every invalid fixture"
    );
    for (name, bytes) in &fixtures {
        let Err(error) = parse_feed(bytes, &Rules::FEED) else {
            panic!("{name} should be invalid");
        };
        let (failure, path) = failure_of(&error);
        let reason = &expected[name];
        assert_eq!(failure, reason.failure, "{name}: {error}");
        if let Some(expected_path) = &reason.path {
            assert_eq!(path, Some(expected_path.as_str()), "{name}: {error}");
        }
    }
}

#[test]
fn generated_feed_and_built_in_file_are_valid() {
    let feed = read_repo_file("apps/marketing/public/moments/v1/feed.json").expect("feed.json");
    if let Err(error) = parse_feed(&feed, &Rules::FEED) {
        panic!("feed.json: {error}");
    }
    let bundled = read_repo_file("packages/shared/src/moments/bundled.generated.json")
        .expect("bundled.generated.json");
    if let Err(error) = parse_feed(&bundled, &Rules::BUNDLED_FEED) {
        panic!("bundled.generated.json: {error}");
    }
}
