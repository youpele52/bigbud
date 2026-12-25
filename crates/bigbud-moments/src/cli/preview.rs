//! `preview`: which moments a viewer would see at a given time.

use anyhow::Context;
use bigbud_moments::filter::{FilterContext, eligible, pick_probabilities};
use bigbud_moments::pool::resolve_pool;
use bigbud_moments::time::Now;
use bigbud_moments::validate::Rules;
use semver::Version;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::args::PreviewArgs;
use super::content::{BUNDLED_DIR, REMOTE_DIR, load_dir};

pub fn preview(options: &PreviewArgs) -> anyhow::Result<()> {
    let at = OffsetDateTime::parse(&options.at, &Rfc3339).context("--at must be RFC 3339")?;
    let version = options
        .app_version
        .as_deref()
        .map(Version::parse)
        .transpose()
        .context("--app-version must be a semantic version")?;
    let remote = load_dir(
        &options.content.join(REMOTE_DIR),
        &Rules::REMOTE_CONTENT,
        true,
    )?;
    let bundled = load_dir(
        &options.content.join(BUNDLED_DIR),
        &Rules::BUNDLED_CONTENT,
        false,
    )?;
    let feed = bigbud_moments::assemble::assemble(
        remote.moments,
        remote.retired_ids,
        at,
        &Rules::REMOTE_CONTENT,
    )?
    .feed;
    let pool = resolve_pool(&bundled.moments, Some(&feed));
    let context = FilterContext {
        now: Now::at(at),
        platform: options.platform.into(),
        channel: options.channel.as_deref(),
        version: version.as_ref(),
        locale: options.locale.as_deref(),
        hemisphere: options.hemisphere.map(Into::into),
    };
    let eligible = eligible(&pool, &context);
    if eligible.is_empty() {
        println!("no eligible moments");
        return Ok(());
    }
    for (moment, share) in pick_probabilities(&eligible) {
        let source = if feed.moments.iter().any(|remote| remote.id == moment.id) {
            "remote"
        } else {
            "built-in"
        };
        println!(
            "{:>6.1}%  {}  ({source})  {}",
            share * 100.0,
            moment.id,
            moment.message.title
        );
    }
    Ok(())
}
