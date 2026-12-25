/**
 * Feed fetching for `MomentsFeedLive`: where to fetch from (production URL,
 * the `devUrl`-gated test override, the `BIGBUD_MOMENTS_FEED=off` operator
 * switch) and one bounded HTTP GET (10 s timeout, 64 KiB body cap, no
 * redirects, no credentials, no conditional requests).
 *
 * @module MomentsFeed.fetch
 */
import { MOMENTS_LIMITS } from "@bigbud/shared/moments/validate";
import { Data, Duration, Effect } from "effect";

export const MOMENTS_FEED_URL = "https://bigbud.app/moments/v1/feed.json";
export const MOMENTS_FEED_TIMEOUT = Duration.seconds(10);
export const MOMENTS_FEED_INTERVAL = Duration.hours(1);
export const MOMENTS_FEED_JITTER = Duration.minutes(5);

/** The `fetch` subset the feed uses; injected by tests. */
export type MomentsFeedFetch = (url: string, init: RequestInit) => Promise<Response>;

export type MomentsFeedEnv = Readonly<Record<string, string | undefined>>;

export interface MomentsFeedConfig {
  /** `false` when the operator set `BIGBUD_MOMENTS_FEED=off`. */
  readonly enabled: boolean;
  readonly url: string;
}

export class MomentsFeedFetchError extends Data.TaggedError("MomentsFeedFetchError")<{
  readonly reason: string;
}> {}

/** Test-feed override: honoured only for a dev server, `http(s)` only. */
const devOverrideUrl = (env: MomentsFeedEnv, devUrl: URL | undefined): string | undefined => {
  const raw = env.BIGBUD_MOMENTS_FEED_URL?.trim();
  if (devUrl === undefined || !raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
};

export function resolveMomentsFeedConfig(
  env: MomentsFeedEnv,
  devUrl: URL | undefined,
): MomentsFeedConfig {
  return {
    enabled: env.BIGBUD_MOMENTS_FEED?.trim().toLowerCase() !== "off",
    url: devOverrideUrl(env, devUrl) ?? MOMENTS_FEED_URL,
  };
}

/** Next poll delay: the interval plus or minus up to the jitter. */
export function nextMomentsFeedDelay(random: () => number): Duration.Duration {
  const jitter = Duration.toMillis(MOMENTS_FEED_JITTER);
  const offset = Math.round((random() * 2 - 1) * jitter);
  return Duration.millis(Duration.toMillis(MOMENTS_FEED_INTERVAL) + offset);
}

class FeedTooLarge extends Error {
  constructor() {
    super("feed body is above the size limit");
  }
}

/** Reads the body, stopping as soon as it passes `maxBytes`. */
async function readCappedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new FeedTooLarge();
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new FeedTooLarge();
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/** One GET of the feed; fails with {@link MomentsFeedFetchError} on any problem. */
export const fetchMomentsFeedBytes = (fetchFeed: MomentsFeedFetch, url: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetchFeed(url, {
        method: "GET",
        signal,
        redirect: "error",
        credentials: "omit",
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${response.status}`);
      }
      return readCappedBody(response, MOMENTS_LIMITS.maxFeedBytes);
    },
    catch: (cause) =>
      new MomentsFeedFetchError({
        reason: cause instanceof Error ? cause.message : "fetch failed",
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: MOMENTS_FEED_TIMEOUT,
      orElse: () => Effect.fail(new MomentsFeedFetchError({ reason: "timed out" })),
    }),
  );
