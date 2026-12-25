//! `validate`, `build` and `bundle`.

use std::fs;
use std::path::Path;

use anyhow::{Context, bail};
use bigbud_moments::assemble::{Assembled, assemble};
use bigbud_moments::time::parse_utc;
use bigbud_moments::validate::limits::MAX_GENERATED_AT_SKEW_HOURS;
use bigbud_moments::validate::{Rules, check_generated_at, is_stamp_ahead, parse_feed};
use time::OffsetDateTime;

use super::content::{BUNDLED_DIR, ContentSet, REMOTE_DIR, load_dir, load_retired};

/// `--now` when given, otherwise the system clock. A `--now` more than
/// [`MAX_GENERATED_AT_SKEW_HOURS`] ahead of the clock is refused: servers only
/// accept newer feeds, so a future `generatedAt` would block every later fix.
pub fn resolve_now(now: Option<&str>) -> anyhow::Result<OffsetDateTime> {
    let clock = OffsetDateTime::now_utc();
    let Some(raw) = now else {
        return Ok(clock);
    };
    let parsed = parse_utc(raw).context("--now")?;
    if is_stamp_ahead(parsed, clock) {
        bail!("--now {raw} is more than {MAX_GENERATED_AT_SKEW_HOURS} hours in the future");
    }
    Ok(parsed)
}

/// Checks the built feed (shape and rules, and a `generatedAt` not in the future).
fn validate_built_feed(feed: &Path, now: OffsetDateTime) -> anyhow::Result<bool> {
    if !feed.exists() {
        eprintln!(
            "warning: {} not found; skipped the feed check",
            feed.display()
        );
        return Ok(false);
    }
    let bytes = fs::read(feed).with_context(|| format!("reading {}", feed.display()))?;
    let parsed = parse_feed(&bytes, &Rules::FEED).with_context(|| feed.display().to_string())?;
    check_generated_at(&parsed, now).with_context(|| feed.display().to_string())?;
    Ok(true)
}

fn report_ended(label: &str, assembled: &Assembled) {
    for id in &assembled.ended {
        eprintln!("warning: {label}: leaving out `{id}`, its window has ended");
    }
}

fn assemble_set(set: ContentSet, now: OffsetDateTime, rules: &Rules) -> anyhow::Result<Assembled> {
    Ok(assemble(set.moments, set.retired_ids, now, rules)?)
}

fn write(out: &Path, json: &str) -> anyhow::Result<()> {
    if let Some(parent) = out.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        fs::create_dir_all(parent).with_context(|| format!("creating {}", parent.display()))?;
    }
    fs::write(out, json).with_context(|| format!("writing {}", out.display()))
}

pub fn validate(content: &Path, feed: &Path) -> anyhow::Result<()> {
    let now = OffsetDateTime::now_utc();
    let remote = load_dir(&content.join(REMOTE_DIR), &Rules::REMOTE_CONTENT, true)?;
    let bundled = load_dir(&content.join(BUNDLED_DIR), &Rules::BUNDLED_CONTENT, false)?;
    let bundled_ids: Vec<String> = bundled.moments.iter().map(|m| m.id.clone()).collect();
    for id in &remote.retired_ids {
        if !bundled_ids.contains(id) {
            eprintln!("warning: retired id `{id}` is not a built-in moment");
        }
    }
    let remote = assemble_set(remote, now, &Rules::REMOTE_CONTENT).context("remote content")?;
    let bundled = assemble_set(bundled, now, &Rules::BUNDLED_CONTENT).context("bundled content")?;
    report_ended(REMOTE_DIR, &remote);
    report_ended(BUNDLED_DIR, &bundled);
    if validate_built_feed(feed, now)? {
        println!("ok: {} is valid", feed.display());
    }
    println!(
        "ok: {} remote and {} built-in moment(s) live or upcoming",
        remote.feed.moments.len(),
        bundled.feed.moments.len()
    );
    Ok(())
}

pub fn build(out: &Path, content: &Path, empty: bool, now: Option<&str>) -> anyhow::Result<()> {
    let now = resolve_now(now)?;
    let remote_dir = content.join(REMOTE_DIR);
    let set = if empty {
        let retired_ids = load_retired(&remote_dir).unwrap_or_else(|error| {
            eprintln!("warning: kill switch without retiredIds: {error:#}");
            Vec::new()
        });
        ContentSet {
            moments: Vec::new(),
            retired_ids,
        }
    } else {
        load_dir(&remote_dir, &Rules::REMOTE_CONTENT, true)?
    };
    let assembled = assemble_set(set, now, &Rules::REMOTE_CONTENT)?;
    report_ended(REMOTE_DIR, &assembled);
    write(out, &assembled.json)?;
    println!(
        "wrote {} with {} moment(s) and {} retired id(s)",
        out.display(),
        assembled.feed.moments.len(),
        assembled.feed.retired_ids.len()
    );
    Ok(())
}

pub fn bundle(out: &Path, content: &Path, now: Option<&str>) -> anyhow::Result<()> {
    let now = resolve_now(now)?;
    let set = load_dir(&content.join(BUNDLED_DIR), &Rules::BUNDLED_CONTENT, false)?;
    let assembled = assemble_set(set, now, &Rules::BUNDLED_CONTENT)?;
    report_ended(BUNDLED_DIR, &assembled);
    write(out, &assembled.json)?;
    println!(
        "wrote {} with {} built-in moment(s)",
        out.display(),
        assembled.feed.moments.len()
    );
    Ok(())
}

#[cfg(test)]
#[path = "commands.tests.rs"]
mod tests;
