/**
 * MomentsPool - the server's resolved home-moments pool, relayed to desktop
 * web and mobile web.
 *
 * Pool = built-in moments minus the current feed's `retiredIds`, plus the
 * feed's moments (`@bigbud/shared/moments/pool`). Empty while
 * `ServerSettings.moments` is `off`. Nothing is persisted. The pool is the one
 * place that follows the setting; `MomentsFeedLive` reads it through `mode`.
 *
 * @module MomentsPool
 */
import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { Moment, MomentsFeed } from "@bigbud/contracts/moments/feed";
import type { MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import { Context, type Effect, type Stream } from "effect";

export interface MomentsPoolShape {
  /** The resolved pool now (empty while the setting is `off` or not yet known). */
  readonly current: Effect.Effect<ReadonlyArray<Moment>>;
  /** The current pool first, then each change; waits until the setting is known. */
  readonly changes: Stream.Stream<MomentsPoolEvent>;
  /** `ServerSettings.moments` now, or `undefined` until the server settings are read. */
  readonly currentMode: Effect.Effect<MomentsMode | undefined>;
  /** `ServerSettings.moments`: the current value once known, then each distinct change. */
  readonly mode: Stream.Stream<MomentsMode>;
  /**
   * Hands over the latest validated remote feed (`null` drops it). The remote part is replaced
   * wholesale, never merged. Used by the feed fetcher (`MomentsFeedLive`).
   */
  readonly setFeed: (feed: MomentsFeed | null) => Effect.Effect<void>;
}

export class MomentsPool extends Context.Service<MomentsPool, MomentsPoolShape>()(
  "@bigbud/server/moments/Services/MomentsPool",
) {}
