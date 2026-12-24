//! Ordering for released versions such as `25.08.0`, `1.57.0_1` and `1.5.1-R11278.1`.

use std::cmp::Ordering;

const MAX_LENGTH: usize = 80;

struct Version {
    release: Vec<u64>,
    revision: Vec<u64>,
}

fn numbers(value: &str) -> Option<Vec<u64>> {
    value
        .split('.')
        .map(|part| {
            // Zero-padded parts are ordinary release numbers for calendar-versioned projects.
            (!part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
                .then(|| part.parse().ok())
                .flatten()
        })
        .collect()
}

fn parse(value: &str) -> Option<Version> {
    if value.len() > MAX_LENGTH {
        return None;
    }
    let (release, revision) = match value.split_once('_').or_else(|| value.split_once("-R")) {
        Some((release, revision)) => (release, numbers(revision)?),
        None => (value, Vec::new()),
    };
    Some(Version {
        release: numbers(release)?,
        revision,
    })
}

fn compare_parts(left: &[u64], right: &[u64]) -> Ordering {
    (0..left.len().max(right.len()))
        .map(|index| {
            // A missing part means zero: 1.2 and 1.2.0 are the same release.
            let left = left.get(index).copied().unwrap_or(0);
            left.cmp(&right.get(index).copied().unwrap_or(0))
        })
        .find(|ordering| ordering.is_ne())
        .unwrap_or(Ordering::Equal)
}

/// Compares the release first, then the packaging revision. None when either is not a
/// stable release number.
pub(crate) fn compare(left: &str, right: &str) -> Option<Ordering> {
    let (left, right) = (parse(left)?, parse(right)?);
    Some(
        compare_parts(&left.release, &right.release)
            .then_with(|| compare_parts(&left.revision, &right.revision)),
    )
}

pub(crate) fn is_stable(value: &str) -> bool {
    parse(value).is_some()
}

/// What the program itself reports: a packaging revision never appears in `--version`.
pub(crate) fn release(value: &str) -> &str {
    value
        .split_once('_')
        .or_else(|| value.split_once("-R"))
        .map_or(value, |(release, _)| release)
}

/// Any package version Homebrew may print, including `1.1.1w` and `2025-02-25`.
pub(crate) fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_LENGTH
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-+_,:".contains(&byte))
        && value.bytes().any(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_the_release_before_the_revision() {
        for (left, right, expected) in [
            ("1.57.0_1", "1.57.0", Ordering::Greater),
            ("1.59.0", "1.57.0_1", Ordering::Greater),
            ("9.1_1", "8.0.1", Ordering::Greater),
            ("4.1.1_2", "4.1.1_10", Ordering::Less),
            ("25.08.0", "25.8.0", Ordering::Equal),
            ("25.11.0", "25.08.0", Ordering::Greater),
            ("1.2", "1.2.0", Ordering::Equal),
            ("1.5.1-R11278.1", "1.5.1-R11277", Ordering::Greater),
        ] {
            assert_eq!(compare(left, right), Some(expected), "{left} vs {right}");
        }
    }

    #[test]
    fn refuses_prereleases_and_unbounded_text() {
        for value in ["", "1..2", "2.0.0-beta.1", "latest", "1.2_x", "1_"] {
            assert!(!is_stable(value), "{value}");
        }
        assert!(!is_stable(&"1".repeat(81)));
        assert_eq!(release("4.1.1_2"), "4.1.1");
        assert!(is_token("2025-02-25") && is_token("1.1.1w"));
        assert!(!is_token("1.0 && rm") && !is_token("latest"));
    }
}
