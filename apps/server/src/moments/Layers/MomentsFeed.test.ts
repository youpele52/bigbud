import { assert, it } from "@effect/vitest";
import { Duration, Effect, Fiber, PubSub, Stream } from "effect";
import * as TestClock from "effect/testing/TestClock";

import {
  MOMENTS_FEED_INTERVAL,
  MOMENTS_FEED_TIMEOUT,
  MOMENTS_FEED_URL,
  nextMomentsFeedDelay,
  resolveMomentsFeedConfig,
} from "./MomentsFeed.fetch.ts";
import {
  feedJson,
  ids,
  settle,
  waitUntil,
  withFeed,
  withMode,
  type FeedHarness,
} from "./MomentsFeed.test.helpers.ts";

const T1 = "2027-01-01T00:00:00Z";
const T2 = "2027-01-02T00:00:00Z";

/** Advances to the next hourly poll and waits until it has called `fetch`. */
const nextPoll = ({ stub }: FeedHarness) =>
  Effect.gen(function* () {
    const before = stub.calls.length;
    yield* TestClock.adjust(MOMENTS_FEED_INTERVAL);
    yield* waitUntil(
      Effect.sync(() => stub.calls.length),
      (count) => count > before,
    );
    yield* settle;
  });

const heldFeed = (harness: FeedHarness) => waitUntil(harness.feed.current, (feed) => feed !== null);

it.effect("a new feed replaces the remote part and a removed moment disappears", () =>
  withFeed({ replies: [{ body: feedJson(T1, ["c"], ["a"]) }, { body: feedJson(T2, []) }] }, (h) =>
    Effect.gen(function* () {
      yield* heldFeed(h);
      // retiredIds hides built-in `a`; the feed adds `c`.
      assert.deepStrictEqual(ids(yield* h.pool.current), ["b", "c"]);
      const fiber = yield* h.pool.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* nextPoll(h);
      const events = Array.from(yield* Fiber.join(fiber));
      assert.deepStrictEqual(
        events.map((event) => ids(event.moments)),
        [
          ["b", "c"],
          ["a", "b"],
        ],
      );
      assert.deepStrictEqual(h.stub.calls, [MOMENTS_FEED_URL, MOMENTS_FEED_URL]);
    }),
  ),
);

it.effect("ignores a feed with an equal or older generatedAt", () =>
  withFeed(
    {
      replies: [
        { body: feedJson(T2, ["c"]) },
        { body: feedJson(T2, ["d"]) },
        { body: feedJson(T1, ["e"]) },
      ],
    },
    (h) =>
      Effect.gen(function* () {
        yield* heldFeed(h);
        yield* nextPoll(h);
        yield* nextPoll(h);
        assert.strictEqual(h.stub.calls.length, 3);
        assert.deepStrictEqual(ids((yield* h.feed.current)!.moments), ["c"]);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b", "c"]);
      }),
  ),
);

it.effect("timeout, oversize, HTTP error and invalid feeds keep the held feed", () =>
  withFeed(
    {
      replies: [
        { body: feedJson(T1, ["c"]) },
        "hang",
        { body: feedJson(T2, ["d"]).padEnd(70 * 1024, " ") },
        { body: feedJson(T2, ["d"]), status: 500 },
        { body: "not json" },
        { body: JSON.stringify({ ...JSON.parse(feedJson(T2, ["d"])), schemaVersion: 2 }) },
        {
          body: JSON.stringify({
            schemaVersion: 1,
            generatedAt: T2,
            moments: [
              {
                ...JSON.parse(feedJson(T2, ["d"])).moments[0],
                cta: { label: "Go", action: { type: "url", href: "https://example.com" } },
              },
            ],
            retiredIds: [],
          }),
        },
      ],
    },
    (h) =>
      Effect.gen(function* () {
        yield* heldFeed(h);
        yield* nextPoll(h); // hangs
        yield* TestClock.adjust(MOMENTS_FEED_TIMEOUT);
        yield* settle;
        for (let poll = 0; poll < 5; poll += 1) yield* nextPoll(h);
        assert.strictEqual(h.stub.calls.length, 7);
        assert.deepStrictEqual(ids((yield* h.feed.current)!.moments), ["c"]);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b", "c"]);
      }),
  ),
);

it.effect("refuses a feed stamped more than a day ahead; the next fix still lands", () =>
  withFeed(
    { replies: [{ body: feedJson("2099-01-01T00:00:00Z", ["c"]) }, { body: feedJson(T2, []) }] },
    (h) =>
      Effect.gen(function* () {
        yield* waitUntil(
          Effect.sync(() => h.stub.calls.length),
          (count) => count === 1,
        );
        yield* settle;
        assert.isNull(yield* h.feed.current);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b"]);
        // The kill switch (an empty feed) published afterwards is accepted.
        yield* nextPoll(h);
        assert.strictEqual((yield* heldFeed(h))!.generatedAt, T2);
      }),
  ),
);

it.effect("a held feed stamped ahead of a corrected clock never blocks a valid replacement", () =>
  withFeed(
    {
      replies: [{ body: feedJson("2027-01-03T12:00:00Z", ["c"]) }, { body: feedJson(T1, ["d"]) }],
    },
    (h) =>
      Effect.gen(function* () {
        yield* heldFeed(h);
        // The clock moves back two days: the held stamp is now 36 hours ahead.
        yield* TestClock.setTime(Date.parse("2027-01-01T00:00:00Z"));
        yield* h.feed.refresh;
        assert.deepStrictEqual(ids((yield* h.feed.current)!.moments), ["d"]);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b", "d"]);
      }),
  ),
);

it.effect("an offline start serves built-in moments only", () =>
  withFeed({ replies: ["reject"] }, (h) =>
    Effect.gen(function* () {
      yield* waitUntil(
        Effect.sync(() => h.stub.calls.length),
        (count) => count === 1,
      );
      yield* settle;
      assert.isNull(yield* h.feed.current);
      assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b"]);
    }),
  ),
);

it.effect("setting off: no fetch and an empty stream; on fetches at once; off drops the feed", () =>
  withFeed(
    {
      initial: withMode("off"),
      replies: [{ body: feedJson(T1, ["c"]) }, { body: feedJson(T1, ["c"]) }],
    },
    (h) =>
      Effect.gen(function* () {
        yield* settle;
        yield* TestClock.adjust(Duration.hours(3));
        yield* settle;
        assert.strictEqual(h.stub.calls.length, 0);
        assert.deepStrictEqual(yield* h.pool.current, []);
        const [first] = Array.from(yield* h.pool.changes.pipe(Stream.take(1), Stream.runCollect));
        assert.deepStrictEqual(first!.moments, []);
        yield* h.feed.refresh;
        assert.strictEqual(h.stub.calls.length, 0);

        yield* PubSub.publish(h.changes, withMode("on"));
        yield* heldFeed(h);
        assert.strictEqual(h.stub.calls.length, 1);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b", "c"]);

        yield* PubSub.publish(h.changes, withMode("off"));
        yield* waitUntil(h.feed.current, (feed) => feed === null);
        yield* TestClock.adjust(Duration.hours(2));
        yield* settle;
        assert.strictEqual(h.stub.calls.length, 1);
        assert.deepStrictEqual(yield* h.pool.current, []);

        // Back on ("still" also shows moments): fetched immediately; the dropped feed is
        // not held, so the same generatedAt is accepted again.
        yield* PubSub.publish(h.changes, withMode("still"));
        yield* heldFeed(h);
        assert.strictEqual(h.stub.calls.length, 2);
        assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b", "c"]);
      }),
  ),
);

it.effect("BIGBUD_MOMENTS_FEED=off never fetches", () =>
  withFeed({ env: { BIGBUD_MOMENTS_FEED: "off" }, replies: [{ body: feedJson(T1, ["c"]) }] }, (h) =>
    Effect.gen(function* () {
      yield* settle;
      yield* TestClock.adjust(Duration.hours(2));
      yield* h.feed.refresh;
      yield* settle;
      assert.strictEqual(h.stub.calls.length, 0);
      assert.deepStrictEqual(ids(yield* h.pool.current), ["a", "b"]);
    }),
  ),
);

it.effect("BIGBUD_MOMENTS_FEED_URL is ignored without devUrl", () =>
  withFeed(
    {
      env: { BIGBUD_MOMENTS_FEED_URL: "http://127.0.0.1:4321/feed.json" },
      replies: [{ body: feedJson(T1, ["c"]) }],
    },
    (h) =>
      Effect.gen(function* () {
        yield* heldFeed(h);
        assert.deepStrictEqual(h.stub.calls, [MOMENTS_FEED_URL]);
      }),
  ),
);

it.effect("BIGBUD_MOMENTS_FEED_URL is honoured for a dev server", () =>
  withFeed(
    {
      env: { BIGBUD_MOMENTS_FEED_URL: "http://127.0.0.1:4321/feed.json" },
      devUrl: new URL("http://localhost:5733"),
      replies: [{ body: feedJson(T1, ["c"]) }],
    },
    (h) =>
      Effect.gen(function* () {
        yield* heldFeed(h);
        assert.deepStrictEqual(h.stub.calls, ["http://127.0.0.1:4321/feed.json"]);
      }),
  ),
);

it("resolves the feed config and the jittered poll delay", () => {
  const dev = new URL("http://localhost:5733");
  assert.deepStrictEqual(resolveMomentsFeedConfig({}, undefined), {
    enabled: true,
    url: MOMENTS_FEED_URL,
  });
  assert.isFalse(resolveMomentsFeedConfig({ BIGBUD_MOMENTS_FEED: " OFF " }, undefined).enabled);
  assert.strictEqual(
    resolveMomentsFeedConfig({ BIGBUD_MOMENTS_FEED_URL: "file:///tmp/feed.json" }, dev).url,
    MOMENTS_FEED_URL,
  );
  assert.strictEqual(
    resolveMomentsFeedConfig({ BIGBUD_MOMENTS_FEED_URL: "not a url" }, dev).url,
    MOMENTS_FEED_URL,
  );
  const minutes = (random: number) => Duration.toMinutes(nextMomentsFeedDelay(() => random));
  assert.strictEqual(minutes(0), 55);
  assert.strictEqual(minutes(0.5), 60);
  assert.strictEqual(minutes(1), 65);
});
