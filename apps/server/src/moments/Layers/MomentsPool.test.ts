import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@bigbud/contracts";
import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { Moment, MomentsFeed } from "@bigbud/contracts/moments/feed";
import { assert, it } from "@effect/vitest";
import { Effect, Fiber, Layer, PubSub, Stream } from "effect";

import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { MomentsPool } from "../Services/MomentsPool.ts";
import { makeMomentsPool, MomentsPoolLive } from "./MomentsPool.ts";

const moment = (id: string): Moment => ({
  id,
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", to: "2027-01-08T00:00:00Z", timezone: "utc" },
  message: { title: id },
});

const feed = (moments: Moment[], retiredIds: string[] = []): MomentsFeed => ({
  schemaVersion: 1,
  generatedAt: "2027-01-01T00:00:00Z",
  moments,
  retiredIds,
});

const settingsLayer = (initial: ServerSettings, changes: PubSub.PubSub<ServerSettings>) =>
  Layer.mock(ServerSettingsService)({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Effect.succeed(initial),
    updateSettings: () => Effect.succeed(initial),
    streamChanges: Stream.fromPubSub(changes),
  });

const withMode = (moments: MomentsMode): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  moments,
});

const ids = (events: ReadonlyArray<{ readonly moments: ReadonlyArray<Moment> }>) =>
  events.map((event) => event.moments.map((entry) => entry.id));

const withPool = <A, E>(
  initial: ServerSettings,
  body: (
    pool: typeof MomentsPool.Service,
    changes: PubSub.PubSub<ServerSettings>,
  ) => Effect.Effect<A, E>,
  bundled: readonly Moment[] = [moment("a"), moment("b")],
) =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<ServerSettings>();
    const pool = yield* makeMomentsPool({ bundled }).pipe(
      Effect.provide(settingsLayer(initial, changes)),
    );
    return yield* body(pool, changes);
  }).pipe(Effect.scoped);

it.effect("resolves the pool from built-in moments, then follows the feed", () =>
  withPool(DEFAULT_SERVER_SETTINGS, (pool) =>
    Effect.gen(function* () {
      const fiber = yield* pool.changes.pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* pool.setFeed(feed([moment("c")], ["a"]));
      yield* pool.setFeed(feed([]));
      const events = Array.from(yield* Fiber.join(fiber));
      assert.deepStrictEqual(ids(events), [
        ["a", "b"],
        ["b", "c"],
        ["a", "b"],
      ]);
      assert.deepStrictEqual(
        (yield* pool.current).map((entry) => entry.id),
        ["a", "b"],
      );
    }),
  ),
);

it.effect("streams an empty pool while the setting is off and resumes when it turns on", () =>
  withPool(withMode("off"), (pool, changes) =>
    Effect.gen(function* () {
      const fiber = yield* pool.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(yield* pool.current, []);
      yield* PubSub.publish(changes, withMode("still"));
      const events = Array.from(yield* Fiber.join(fiber));
      assert.deepStrictEqual(ids(events), [[], ["a", "b"]]);
    }),
  ),
);

it.effect("does not re-emit an unchanged pool", () =>
  withPool(DEFAULT_SERVER_SETTINGS, (pool, changes) =>
    Effect.gen(function* () {
      const fiber = yield* pool.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* PubSub.publish(changes, withMode("still"));
      yield* PubSub.publish(changes, withMode("off"));
      assert.deepStrictEqual(ids(Array.from(yield* Fiber.join(fiber))), [["a", "b"], []]);
    }),
  ),
);

it.effect("the live layer serves this build's built-in moments", () =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<ServerSettings>();
    const live = MomentsPoolLive.pipe(
      Layer.provide(settingsLayer(DEFAULT_SERVER_SETTINGS, changes)),
    );
    const [first] = yield* Effect.gen(function* () {
      const pool = yield* MomentsPool;
      return Array.from(yield* pool.changes.pipe(Stream.take(1), Stream.runCollect));
    }).pipe(Effect.provide(live));
    assert.include(
      first!.moments.map((entry) => entry.id),
      "new-year-2027",
    );
  }),
);

it.effect("streams the setting once known, then each distinct change", () =>
  withPool(withMode("off"), (pool, changes) =>
    Effect.gen(function* () {
      const fiber = yield* pool.mode.pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* PubSub.publish(changes, withMode("off"));
      yield* PubSub.publish(changes, withMode("still"));
      yield* PubSub.publish(changes, withMode("on"));
      assert.deepStrictEqual(Array.from(yield* Fiber.join(fiber)), ["off", "still", "on"]);
      assert.strictEqual(yield* pool.currentMode, "on");
    }),
  ),
);
