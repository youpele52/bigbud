//! Reads the whole change list from `brew upgrade --dry-run`. Any line that is not understood
//! rejects the plan, because it may describe a change the user has not been shown.

use crate::protocol::{Change, ChangeKind};
use crate::version;

struct Section {
    kind: ChangeKind,
    installs: bool,
    expected: usize,
    seen: usize,
}

pub(super) fn parse(output: &str, requested: &str) -> Result<Vec<Change>, &'static str> {
    let mut changes: Vec<Change> = Vec::new();
    let mut section: Option<Section> = None;
    for line in output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let text = line.strip_prefix("==> ").unwrap_or(line);
        if let Some(next) = heading(text)? {
            finish(section.replace(next))?;
            continue;
        }
        let current = section.as_mut().ok_or("unknown_change")?;
        let change = row(text, current).ok_or("unknown_change")?;
        current.seen += 1;
        if (change.kind == ChangeKind::Requested) != (change.name == requested) {
            return Err("unknown_change");
        }
        match changes.iter().find(|known| known.name == change.name) {
            // Homebrew can print the same package in its plan and again in its summary.
            Some(known) if known.from == change.from && known.to == change.to => {}
            Some(_) => return Err("unknown_change"),
            None => changes.push(change),
        }
    }
    finish(section)?;
    changes.sort_by(|left, right| (left.kind, &left.name).cmp(&(right.kind, &right.name)));
    Ok(changes)
}

fn finish(section: Option<Section>) -> Result<(), &'static str> {
    match section {
        Some(section) if section.expected != section.seen => Err("unknown_change"),
        _ => Ok(()),
    }
}

/// Homebrew has printed these with and without a trailing colon.
fn heading(text: &str) -> Result<Option<Section>, &'static str> {
    let text = text.strip_suffix(':').unwrap_or(text);
    let mut words = text.split(' ');
    let first = words.next().ok_or("unknown_change")?;
    if first.parse::<usize>().is_ok() && words.next() == Some("Pinned") {
        return Err("pinned");
    }
    if first != "Would" {
        return Ok(None);
    }
    let installs = match words.next() {
        Some("upgrade") => false,
        Some("install") => true,
        _ => return Err("unknown_change"),
    };
    let expected = words
        .next()
        .and_then(|count| count.parse().ok())
        .ok_or("unknown_change")?;
    let subject: Vec<&str> = words.collect();
    let kind = match subject.as_slice() {
        ["outdated", "package" | "packages"]
        | ["requested", "outdated", "package" | "packages"]
        | ["formula" | "formulae"]
            if !installs =>
        {
            ChangeKind::Requested
        }
        ["dependency" | "dependencies"] | ["dependency" | "dependencies", "for", _] => {
            ChangeKind::Dependency
        }
        ["dependent" | "dependents"]
        | [
            "dependent" | "dependents",
            "of",
            "upgraded",
            "formula" | "formulae",
        ] if !installs => ChangeKind::Dependent,
        _ => return Err("unknown_change"),
    };
    Ok(Some(Section {
        kind,
        installs,
        expected,
        seen: 0,
    }))
}

/// `name 1.0 -> 2.0 (10MB)`, or `name 2.0 (10MB)` for a package that is not installed yet.
fn row(text: &str, section: &Section) -> Option<Change> {
    let text = match text.split_once(" (") {
        Some((change, size)) if is_size(size.strip_suffix(')')?) => change,
        Some(_) => return None,
        None => text,
    };
    let words: Vec<&str> = text.split_ascii_whitespace().collect();
    let (name, from, to) = match words.as_slice() {
        [name, from, "->", to] if !section.installs => (name, Some(from), to),
        [name, to] if section.installs => (name, None, to),
        _ => return None,
    };
    let named = name
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"@+-_./".contains(&byte));
    (named && version::is_token(to) && from.is_none_or(|from| version::is_token(from))).then(|| {
        Change {
            name: (*name).to_owned(),
            from: from.map(|from| (*from).to_owned()),
            to: (*to).to_owned(),
            kind: section.kind,
        }
    })
}

fn is_size(value: &str) -> bool {
    let unit = value.trim_start_matches(|letter: char| letter.is_ascii_digit() || letter == '.');
    unit.len() < value.len()
        && matches!(
            unit.trim_start(),
            "B" | "KB" | "MB" | "GB" | "KiB" | "MiB" | "GiB"
        )
}

#[cfg(test)]
#[path = "changes.tests.rs"]
mod tests;
