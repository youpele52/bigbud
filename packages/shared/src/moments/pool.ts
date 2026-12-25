/**
 * Pool resolution, mirroring `crates/bigbud-moments/src/pool.rs`: built-in
 * moments minus the feed's `retiredIds`, plus the feed's moments; a feed moment
 * replaces a built-in one with the same id. No feed means built-in moments only.
 */
import type { Moment, MomentsFeed } from "@bigbud/contracts/moments/feed";

export function resolveMomentsPool(
  bundled: readonly Moment[],
  feed: MomentsFeed | null | undefined,
): Moment[] {
  if (!feed) return [...bundled];
  const replaced = new Set([...feed.retiredIds, ...feed.moments.map((moment) => moment.id)]);
  return [...bundled.filter((moment) => !replaced.has(moment.id)), ...feed.moments];
}
