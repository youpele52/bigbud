//! Pool resolution: built-in moments minus the feed's `retiredIds`, plus the
//! feed's moments; a feed moment replaces a built-in one with the same id.
//! Mirrored by the server's `MomentsPool` (Phase 2).

use crate::model::{Feed, Moment};

pub fn resolve_pool(bundled: &[Moment], feed: Option<&Feed>) -> Vec<Moment> {
    let Some(feed) = feed else {
        return bundled.to_vec();
    };
    let mut pool: Vec<Moment> = bundled
        .iter()
        .filter(|moment| {
            !feed.retired_ids.contains(&moment.id)
                && !feed.moments.iter().any(|remote| remote.id == moment.id)
        })
        .cloned()
        .collect();
    pool.extend(feed.moments.iter().cloned());
    pool
}
