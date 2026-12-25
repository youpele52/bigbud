/**
 * Strict feed validation, the browser-safe TypeScript mirror of
 * `crates/bigbud-moments/src/validate/`: size, JSON, the `schemaVersion` gate,
 * shape (via `@bigbud/contracts/moments/feed`), then limits, the link
 * allowlist, time formats and `retiredIds` disjointness. Used by the server's
 * feed fetcher and the marketing build. Unknown presets and CTA actions pass
 * (clients degrade); unknown keys are stripped.
 *
 * JSON parity with `serde_json`: string escapes that leave a lone UTF-16
 * surrogate (`"\ud800"`) are rejected like Rust rejects them. Duplicate object
 * keys are accepted by both sides and the last value wins (`JSON.parse` and
 * `serde_json::Value` behave the same), so the validators agree on them too;
 * `fixtures/valid/duplicate-keys-last-wins.json` pins that.
 */
import { MOMENTS_SCHEMA_VERSION, MomentsFeed } from "@bigbud/contracts/moments/feed";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { parseMomentUtc } from "./time";
import { MOMENTS_LIMITS } from "./validate.limits";
import {
  checkMoment,
  isValidMomentId,
  type MomentRules,
  type MomentsFeedIssue,
} from "./validate.moment";

export { MOMENTS_LIMITS, isValidMomentId, type MomentsFeedIssue };

export type MomentsFeedFailure = "tooLarge" | "json" | "schemaVersion" | "shape" | "invalid";

export type MomentsFeedValidation =
  | { readonly ok: true; readonly feed: MomentsFeed }
  | {
      readonly ok: false;
      readonly failure: MomentsFeedFailure;
      readonly issues: readonly MomentsFeedIssue[];
    };

export interface MomentsFeedValidationOptions {
  /** Require `window.to` on every moment (the built-in moments file). */
  readonly requireWindowEnd?: boolean;
  /**
   * The checking clock. When set, a `generatedAt` more than
   * `MOMENTS_LIMITS.maxGeneratedAtSkewHours` ahead of it is rejected, so a wrongly stamped feed
   * cannot outrank every later fix (servers and the marketing build pass their clock).
   */
  readonly now?: Date;
}

const MAX_GENERATED_AT_SKEW_MS = MOMENTS_LIMITS.maxGeneratedAtSkewHours * 3_600_000;

/** Whether `generatedAt` is more than the allowed skew ahead of `nowMs`; malformed stamps are not. */
export function isMomentsFeedStampAhead(generatedAt: string, nowMs: number): boolean {
  const stamp = parseMomentUtc(generatedAt);
  return stamp !== undefined && stamp - nowMs > MAX_GENERATED_AT_SKEW_MS;
}

// A lone UTF-16 surrogate, which only a `\uD800`-style escape can produce in parsed JSON.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** `JSON.parse` reviver rejecting lone surrogates in keys and strings, as `serde_json` does. */
function rejectLoneSurrogates(key: string, value: unknown): unknown {
  if (LONE_SURROGATE.test(key) || (typeof value === "string" && LONE_SURROGATE.test(value))) {
    throw new SyntaxError("lone surrogate in a string escape");
  }
  return value;
}

const decodeFeed = Schema.decodeUnknownResult(MomentsFeed);

const fail = (
  failure: MomentsFeedFailure,
  path: string,
  message: string,
): MomentsFeedValidation => ({
  ok: false,
  failure,
  issues: [{ path, message }],
});

/** Checks an already decoded feed against every section 6 rule. */
export function checkMomentsFeed(
  feed: MomentsFeed,
  options: MomentsFeedValidationOptions = {},
): MomentsFeedIssue[] {
  const issues: MomentsFeedIssue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });
  const rules: MomentRules = { requireWindowEnd: options.requireWindowEnd ?? false };
  if (feed.schemaVersion !== MOMENTS_SCHEMA_VERSION) {
    push("schemaVersion", `must be ${MOMENTS_SCHEMA_VERSION}`);
  }
  if (parseMomentUtc(feed.generatedAt) === undefined) {
    push("generatedAt", "must be YYYY-MM-DDTHH:MM:SSZ");
  } else if (options.now && isMomentsFeedStampAhead(feed.generatedAt, options.now.getTime())) {
    push(
      "generatedAt",
      `must not be more than ${MOMENTS_LIMITS.maxGeneratedAtSkewHours} hours in the future`,
    );
  }
  if (feed.moments.length > MOMENTS_LIMITS.maxMoments) {
    push("moments", `must hold at most ${MOMENTS_LIMITS.maxMoments} moments`);
  }
  if (feed.retiredIds.length > MOMENTS_LIMITS.maxRetiredIds) {
    push("retiredIds", `must hold at most ${MOMENTS_LIMITS.maxRetiredIds} ids`);
  }
  const ids = new Set<string>();
  feed.moments.forEach((moment, index) => {
    const path = `moments[${index}]`;
    checkMoment(push, path, moment, rules);
    if (ids.has(moment.id)) push(`${path}.id`, "duplicates another moment id");
    ids.add(moment.id);
  });
  feed.retiredIds.forEach((id, index) => {
    const path = `retiredIds[${index}]`;
    if (!isValidMomentId(id)) push(path, "must be lowercase kebab case, at most 64 characters");
    else if (ids.has(id)) push(path, "must not also be a moment id in this feed");
  });
  return issues;
}

/** Validates a parsed JSON value: version gate, shape, then {@link checkMomentsFeed}. */
export function validateMomentsFeedValue(
  value: unknown,
  options: MomentsFeedValidationOptions = {},
): MomentsFeedValidation {
  const version =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>).schemaVersion
      : undefined;
  if (version !== MOMENTS_SCHEMA_VERSION) {
    return fail("schemaVersion", "schemaVersion", "unsupported feed schemaVersion");
  }
  const decoded = decodeFeed(value);
  if (Result.isFailure(decoded)) return fail("shape", "", decoded.failure.message);
  const issues = checkMomentsFeed(decoded.success, options);
  return issues.length === 0
    ? { ok: true, feed: decoded.success }
    : { ok: false, failure: "invalid", issues };
}

/** Validates raw feed bytes or text: size first (UTF-8 bytes), then JSON, then the value. */
export function validateMomentsFeedText(
  raw: string | Uint8Array,
  options: MomentsFeedValidationOptions = {},
): MomentsFeedValidation {
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
  if (bytes.byteLength > MOMENTS_LIMITS.maxFeedBytes) {
    return fail("tooLarge", "", `feed is ${bytes.byteLength} bytes, above the limit`);
  }
  let value: unknown;
  try {
    value = JSON.parse(
      typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw),
      rejectLoneSurrogates,
    );
  } catch (error) {
    return fail("json", "", error instanceof Error ? error.message : "invalid JSON");
  }
  return validateMomentsFeedValue(value, options);
}
