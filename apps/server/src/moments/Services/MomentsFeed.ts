/**
 * MomentsFeed - fetches the static remote moments feed published with the
 * marketing site, validates it and hands the latest accepted feed to
 * `MomentsPool`.
 *
 * The feed is unsigned in v1: HTTPS plus strict validation
 * (`@bigbud/shared/moments/validate`). A feed is accepted only when its
 * `generatedAt` is newer than the held one (equal is a silent no-op, older is
 * rejected) and at most 24 hours ahead of the server clock, so a wrongly stamped
 * feed can never block later fixes. The feed lives in memory only; nothing is
 * cached or persisted.
 * Fetching stops while `ServerSettings.moments` is `off` (the held feed is
 * dropped) or when `BIGBUD_MOMENTS_FEED=off`. Failures log at debug level and
 * never reach users.
 *
 * @module MomentsFeed
 */
import type { MomentsFeed as MomentsFeedDocument } from "@bigbud/contracts/moments/feed";
import { Context, type Effect } from "effect";

export interface MomentsFeedShape {
  /** The feed held in memory now, or `null` when none was accepted (or it was dropped). */
  readonly current: Effect.Effect<MomentsFeedDocument | null>;
  /** Fetches once now; a no-op while fetching is off. Never fails. */
  readonly refresh: Effect.Effect<void>;
}

export class MomentsFeed extends Context.Service<MomentsFeed, MomentsFeedShape>()(
  "@bigbud/server/moments/Services/MomentsFeed",
) {}
