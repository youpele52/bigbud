import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@bigbud/contracts";
import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { Moment } from "@bigbud/contracts/moments/feed";
import { Effect, Layer, PubSub, Stream } from "effect";
import * as TestClock from "effect/testing/TestClock";

import { ServerSettingsService } from "../../ws/serverSettings.ts";
import type { MomentsFeedShape } from "../Services/MomentsFeed.ts";
import { MomentsPool, type MomentsPoolShape } from "../Services/MomentsPool.ts";
import type { MomentsFeedEnv } from "./MomentsFeed.fetch.ts";
import { makeMomentsFeed } from "./MomentsFeed.ts";
import { makeMomentsPool } from "./MomentsPool.ts";

export const moment = (id: string): Moment => ({
  id,
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", to: "2027-01-08T00:00:00Z", timezone: "utc" },
  message: { title: id },
});

export const feedJson = (generatedAt: string, ids: string[], retiredIds: string[] = []) =>
  JSON.stringify({ schemaVersion: 1, generatedAt, moments: ids.map(moment), retiredIds });

/** One scripted reply of the stub `fetch`. */
export type FetchReply =
  | { readonly body: string; readonly status?: number }
  | "reject"
  /** Never answers; rejects only when the request is aborted. */
  | "hang";

export interface FetchStub {
  readonly calls: string[];
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
}

/** Answers with `replies` in order, then rejects (offline). */
export const makeFetchStub = (replies: FetchReply[]): FetchStub => {
  const calls: string[] = [];
  const queue = [...replies];
  return {
    calls,
    fetch: (url, init) => {
      calls.push(url);
      const reply = queue.shift() ?? "reject";
      if (reply === "reject") return Promise.reject(new Error("offline"));
      if (reply === "hang") {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return Promise.resolve(new Response(reply.body, { status: reply.status ?? 200 }));
    },
  };
};

export const withMode = (moments: MomentsMode): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  moments,
});

const settingsLayer = (initial: ServerSettings, changes: PubSub.PubSub<ServerSettings>) =>
  Layer.mock(ServerSettingsService)({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Effect.succeed(initial),
    updateSettings: () => Effect.succeed(initial),
    streamChanges: Stream.fromPubSub(changes),
  });

/** The test server clock: after every `generatedAt` the tests use, so none is in the future. */
export const TEST_NOW = "2027-01-03T00:00:00Z";

export const ids = (moments: ReadonlyArray<Moment>) => moments.map((entry) => entry.id);

/** Lets pending promises (the stub fetch, body reads) settle. */
export const settle = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
).pipe(Effect.repeat({ times: 4 }));

/** Re-reads `read` until `ok` holds (bounded), then returns the last value. */
export const waitUntil = <A>(read: Effect.Effect<A>, ok: (value: A) => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const value = yield* read;
      if (ok(value)) return value;
      yield* settle;
    }
    return yield* read;
  });

export interface FeedHarness {
  readonly pool: MomentsPoolShape;
  readonly feed: MomentsFeedShape;
  readonly stub: FetchStub;
  readonly changes: PubSub.PubSub<ServerSettings>;
}

export interface FeedHarnessOptions {
  readonly replies: FetchReply[];
  readonly initial?: ServerSettings;
  readonly env?: MomentsFeedEnv;
  readonly devUrl?: URL;
}

/** Real pool + feed over a scripted `fetch`, a mocked settings service and built-ins a, b. */
export const withFeed = <A, E>(
  options: FeedHarnessOptions,
  body: (harness: FeedHarness) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(TEST_NOW));
    const changes = yield* PubSub.unbounded<ServerSettings>();
    const settings = settingsLayer(options.initial ?? DEFAULT_SERVER_SETTINGS, changes);
    const stub = makeFetchStub(options.replies);
    const pool = yield* makeMomentsPool({ bundled: [moment("a"), moment("b")] }).pipe(
      Effect.provide(settings),
    );
    const feed = yield* makeMomentsFeed({
      fetch: stub.fetch,
      env: options.env ?? {},
      random: () => 0.5,
      devUrl: options.devUrl,
    }).pipe(Effect.provideService(MomentsPool, pool));
    return yield* body({ pool, feed, stub, changes });
  }).pipe(Effect.scoped);
