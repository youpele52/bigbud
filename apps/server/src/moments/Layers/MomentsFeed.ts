/**
 * MomentsFeedLive - fetches the remote moments feed at startup and hourly
 * (plus or minus 5 minutes) while `MomentsPool.mode` is not `off`, validates it
 * against the server clock, applies the `generatedAt` ordering rule and hands
 * the accepted feed to `MomentsPool`. Held in memory only.
 *
 * @module MomentsFeedLive
 */
import type { MomentsFeed as MomentsFeedDocument } from "@bigbud/contracts/moments/feed";
import { isMomentsFeedStampAhead, validateMomentsFeedText } from "@bigbud/shared/moments/validate";
import { Clock, Effect, FiberHandle, Layer, Ref, Stream } from "effect";

import { ServerConfig } from "../../startup/config.ts";
import { MomentsFeed, type MomentsFeedShape } from "../Services/MomentsFeed.ts";
import { MomentsPool } from "../Services/MomentsPool.ts";
import {
  fetchMomentsFeedBytes,
  nextMomentsFeedDelay,
  resolveMomentsFeedConfig,
  type MomentsFeedEnv,
  type MomentsFeedFetch,
} from "./MomentsFeed.fetch.ts";

export interface MomentsFeedOptions {
  /** Defaults to the global `fetch`. */
  readonly fetch?: MomentsFeedFetch;
  /** Defaults to `process.env` (`BIGBUD_MOMENTS_FEED`, `BIGBUD_MOMENTS_FEED_URL`). */
  readonly env?: MomentsFeedEnv;
  /** Poll jitter source; defaults to `Math.random`. */
  readonly random?: () => number;
  /** The server's `devUrl`; the URL override is honoured only when set. */
  readonly devUrl?: URL | undefined;
}

type AcceptOutcome = "accepted" | "unchanged" | "older";

/**
 * Section 6 ordering: newer replaces, equal is a silent no-op, older is rejected. A held feed
 * stamped beyond the allowed clock skew (accepted while the clock was wrong) never blocks a valid
 * replacement; validation already refuses such a stamp in a new feed.
 */
const compareToHeld = (
  held: MomentsFeedDocument | null,
  next: MomentsFeedDocument,
  nowMs: number,
): AcceptOutcome => {
  if (held === null || isMomentsFeedStampAhead(held.generatedAt, nowMs)) return "accepted";
  const delta = Date.parse(next.generatedAt) - Date.parse(held.generatedAt);
  return delta > 0 ? "accepted" : delta === 0 ? "unchanged" : "older";
};

export const makeMomentsFeed = Effect.fn("makeMomentsFeed")(function* (
  options: MomentsFeedOptions = {},
) {
  const pool = yield* MomentsPool;
  const fetchFeed = options.fetch ?? ((url, init) => fetch(url, init));
  const random = options.random ?? Math.random;
  const config = resolveMomentsFeedConfig(options.env ?? process.env, options.devUrl);
  const held = yield* Ref.make<MomentsFeedDocument | null>(null);

  const fetchOnce = Effect.gen(function* () {
    const bytes = yield* fetchMomentsFeedBytes(fetchFeed, config.url);
    const nowMs = yield* Clock.currentTimeMillis;
    // A feed stamped more than a day ahead is refused, so it can never outrank later fixes.
    const validation = validateMomentsFeedText(bytes, { now: new Date(nowMs) });
    if (!validation.ok) {
      yield* Effect.logDebug("[MomentsFeed] ignored an invalid feed", {
        failure: validation.failure,
        issues: validation.issues.slice(0, 5),
      });
      return;
    }
    const outcome = compareToHeld(yield* Ref.get(held), validation.feed, nowMs);
    if (outcome === "older") {
      yield* Effect.logDebug("[MomentsFeed] ignored a feed older than the held one", {
        generatedAt: validation.feed.generatedAt,
      });
    }
    if (outcome !== "accepted") return;
    yield* Ref.set(held, validation.feed);
    yield* pool.setFeed(validation.feed);
  }).pipe(
    Effect.catch((error) =>
      Effect.logDebug("[MomentsFeed] feed fetch failed", { reason: error.reason }),
    ),
  );

  const pollForever = Effect.forever(
    fetchOnce.pipe(
      Effect.andThen(Effect.suspend(() => Effect.sleep(nextMomentsFeedDelay(random)))),
    ),
  );

  const dropFeed = Effect.gen(function* () {
    yield* Ref.set(held, null);
    yield* pool.setFeed(null);
  });

  if (!config.enabled) {
    yield* Effect.logDebug("[MomentsFeed] remote feed disabled by BIGBUD_MOMENTS_FEED=off");
  } else {
    const poller = yield* FiberHandle.make<void, never>();
    // Fetch while the setting is not `off`; turning it on fetches at once, `off` drops the feed.
    yield* pool.mode.pipe(
      Stream.map((value) => value !== "off"),
      Stream.changes,
      Stream.runForEach((active) =>
        active
          ? FiberHandle.run(poller, pollForever).pipe(Effect.asVoid)
          : FiberHandle.clear(poller).pipe(Effect.andThen(dropFeed)),
      ),
      Effect.forkScoped,
    );
  }

  const fetchingActive = pool.currentMode.pipe(
    Effect.map((value) => config.enabled && value !== undefined && value !== "off"),
  );

  return {
    current: Ref.get(held),
    refresh: fetchingActive.pipe(Effect.flatMap((active) => (active ? fetchOnce : Effect.void))),
  } satisfies MomentsFeedShape;
});

/** The live feed layer; tests pass `fetch`/`env`/`random` instead of touching the network. */
export const makeMomentsFeedLive = (options: Omit<MomentsFeedOptions, "devUrl"> = {}) =>
  Layer.effect(
    MomentsFeed,
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig;
      return yield* makeMomentsFeed({ ...options, devUrl: serverConfig.devUrl });
    }),
  );

export const MomentsFeedLive = makeMomentsFeedLive();
