/**
 * MomentsPoolLive - resolves the moments pool from the built-in moments and
 * the feed handed over by `MomentsFeedLive`, following `ServerSettings.moments`.
 *
 * @module MomentsPoolLive
 */
import { DEFAULT_MOMENTS_MODE, type MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { Moment, MomentsFeed } from "@bigbud/contracts/moments/feed";
import { loadBundledMoments } from "@bigbud/shared/moments/bundled";
import { resolveMomentsPool } from "@bigbud/shared/moments/pool";
import { Effect, Layer, Stream, SubscriptionRef } from "effect";

import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { MomentsPool, type MomentsPoolShape } from "../Services/MomentsPool.ts";

interface MomentsPoolState {
  /** `undefined` until the server settings are read. */
  readonly mode: MomentsMode | undefined;
  readonly feed: MomentsFeed | null;
}

const resolve = (bundled: readonly Moment[], state: MomentsPoolState): ReadonlyArray<Moment> =>
  state.mode === undefined || state.mode === "off" ? [] : resolveMomentsPool(bundled, state.feed);

const samePool = (left: ReadonlyArray<Moment>, right: ReadonlyArray<Moment>): boolean =>
  left.length === right.length && JSON.stringify(left) === JSON.stringify(right);

/** This build's built-in moments; an invalid generated file logs and yields none. */
const loadBuiltInMoments = Effect.gen(function* () {
  const { moments, validation } = loadBundledMoments();
  if (!validation.ok) {
    yield* Effect.logWarning("[MomentsPool] built-in moments failed validation", {
      failure: validation.failure,
      issues: validation.issues,
    });
  }
  return moments;
});

export interface MomentsPoolOptions {
  /** Built-in moments; defaults to this build's `bundled.generated.json`. */
  readonly bundled?: readonly Moment[];
}

export const makeMomentsPool = Effect.fn("makeMomentsPool")(function* (
  options: MomentsPoolOptions = {},
) {
  const settings = yield* ServerSettingsService;
  const bundled = options.bundled ?? (yield* loadBuiltInMoments);
  const state = yield* SubscriptionRef.make<MomentsPoolState>({ mode: undefined, feed: null });
  const setMode = (mode: MomentsMode) =>
    SubscriptionRef.update(state, (current) => ({ ...current, mode }));

  // Follow changes first; the initial read only fills a mode no change has set yet.
  yield* Stream.runForEach(settings.streamChanges, (next) => setMode(next.moments)).pipe(
    Effect.forkScoped,
  );
  yield* settings.getSettings.pipe(
    Effect.map((current) => current.moments),
    Effect.catch(() => Effect.succeed<MomentsMode>(DEFAULT_MOMENTS_MODE)),
    Effect.flatMap((mode) =>
      SubscriptionRef.update(state, (current) => ({ ...current, mode: current.mode ?? mode })),
    ),
    Effect.forkScoped,
  );

  return {
    current: SubscriptionRef.get(state).pipe(Effect.map((value) => resolve(bundled, value))),
    currentMode: SubscriptionRef.get(state).pipe(Effect.map((value) => value.mode)),
    mode: SubscriptionRef.changes(state).pipe(
      Stream.map((value) => value.mode),
      Stream.filter((mode): mode is MomentsMode => mode !== undefined),
      Stream.changes,
    ),
    changes: SubscriptionRef.changes(state).pipe(
      Stream.filter((value) => value.mode !== undefined),
      Stream.map((value) => resolve(bundled, value)),
      Stream.changesWith(samePool),
      Stream.map((moments) => ({ moments })),
    ),
    setFeed: (feed) => SubscriptionRef.update(state, (current) => ({ ...current, feed })),
  } satisfies MomentsPoolShape;
});

export const MomentsPoolLive = Layer.effect(MomentsPool, makeMomentsPool());
