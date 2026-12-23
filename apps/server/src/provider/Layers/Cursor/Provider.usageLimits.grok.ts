/**
 * Plan usage for Grok Build hosts, read from the supported `grok usage --json` command
 * instead of the legacy Cursor dashboard.
 *
 * Seen live on a Free plan (agent-host 2.0.25):
 * `{status: "ok", plan: "Free", period: null, usedPercent: 21.5, resetsAt: "…Z",
 * payAsYouGo: {mode: "disabled"}, partialFailure: null}`. The other `status` values
 * (`managedByTeam`, `apiKey`, `modelEndpoint`, `selfMetered`, `noBillingData`), the `period`
 * values (`weekly`, `monthly`) and the pay-as-you-go modes (`limited`, `unlimited`,
 * `noPersonalLimit`, with `usedCents`/`limitCents`) come from the binary's strings, so every
 * field is optional here and nothing missing is read as zero.
 *
 * @module Cursor/Provider.usageLimits.grok
 */
import type {
  ServerProviderExtraUsage,
  ServerProviderUsageLimits,
  ServerProviderUsageLimitWindow,
} from "@bigbud/contracts/server/usageLimits.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";
import { type Duration, Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { collectStreamAsString } from "../../providerSnapshot.ts";
import {
  availableUsageLimits,
  failedUsageLimits,
  usageNumber,
  usagePercent,
  usageRecord,
  usageResetAt,
  usageString,
} from "../../providerUsageLimits.ts";

export const GROK_USAGE_SOURCE = "grok-cli" as const;
/** The command took about 2.7 s on macOS; it asks Grok's background service. */
export const GROK_USAGE_TIMEOUT: Duration.Input = "15 seconds";
const MAX_USAGE_OUTPUT_CHARS = 64 * 1024;

function planWindow(
  period: string | undefined,
  utilization: number,
  resetAt: string | undefined,
): ServerProviderUsageLimitWindow {
  const [kind, label] =
    period === "weekly"
      ? (["seven-day", "Weekly limit"] as const)
      : period === "monthly"
        ? (["monthly", "Monthly limit"] as const)
        : (["rolling", "Plan limit"] as const);
  return { id: "plan", kind, label, utilization, ...(resetAt ? { resetAt } : {}) };
}

function payAsYouGo(value: unknown): ServerProviderExtraUsage | undefined {
  if (value == null) return undefined;
  const record = usageRecord(value);
  const mode = usageString(record.mode);
  if (mode === "disabled") return { enabled: false };
  if (mode !== "limited" && mode !== "unlimited" && mode !== "noPersonalLimit") return undefined;
  const usedCents = usageNumber(record.usedCents);
  const limitCents = mode === "limited" ? usageNumber(record.limitCents) : undefined;
  return {
    enabled: true,
    ...(usedCents === undefined ? {} : { usedCredits: usedCents / 100 }),
    ...(limitCents === undefined ? {} : { monthlyLimit: limitCents / 100 }),
    currency: "USD",
  };
}

/** Maps `grok usage --json`; a non-`ok` status (team-managed, API key, …) has no plan limit. */
export function normalizeGrokUsageLimits(
  value: unknown,
  checkedAt: string,
): ServerProviderUsageLimits {
  const response = usageRecord(value);
  const subscriptionType = usageString(response.plan);
  if (usageString(response.status) !== "ok") {
    return availableUsageLimits(
      GROK_USAGE_SOURCE,
      checkedAt,
      [],
      subscriptionType ? { subscriptionType } : {},
    );
  }
  const utilization = usagePercent(response.usedPercent);
  const windows =
    utilization === undefined
      ? []
      : [planWindow(usageString(response.period), utilization, usageResetAt(response.resetsAt))];
  const extraUsage = payAsYouGo(response.payAsYouGo);
  return availableUsageLimits(GROK_USAGE_SOURCE, checkedAt, windows, {
    ...(subscriptionType ? { subscriptionType } : {}),
    ...(extraUsage ? { extraUsage } : {}),
  });
}

/** One `usage --json` run: the limits, or `undefined` when it could not be read. */
function runGrokUsage(
  binaryPath: string,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  checkedAt: string,
): Effect.Effect<ServerProviderUsageLimits | undefined> {
  return Effect.gen(function* () {
    const child = yield* spawner.spawn(
      makeShellSafeCommand(binaryPath, ["--no-auto-update", "usage", "--json"], {}),
    );
    return yield* collectStreamAsString(child.stdout);
  }).pipe(
    Effect.scoped,
    Effect.timeout(GROK_USAGE_TIMEOUT),
    Effect.flatMap((text) =>
      Effect.try(() => {
        if (text.length > MAX_USAGE_OUTPUT_CHARS) throw new Error("Usage output too large.");
        return normalizeGrokUsageLimits(JSON.parse(text), checkedAt);
      }),
    ),
    Effect.orElseSucceed(() => undefined),
    Effect.catchDefect(() => Effect.succeed(undefined)),
  );
}

/**
 * Reads `<binary> --no-auto-update usage --json` (about 2.7 s), bounded, never failing. Like the
 * dashboard reader it caches a result for 60 s (a failure for 15 s) per binary, and a failed
 * read shows the last good values as `stale` instead of blanking them.
 */
export function makeGrokUsageLimitsReader(now: () => number = Date.now) {
  let lastGood: { binaryPath: string; limits: ServerProviderUsageLimits } | undefined;
  let cached:
    | { binaryPath: string; limits: ServerProviderUsageLimits; expiresAt: number }
    | undefined;
  return (
    binaryPath: string,
    spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
    force = false,
  ): Effect.Effect<ServerProviderUsageLimits> =>
    Effect.gen(function* () {
      if (!force && cached?.binaryPath === binaryPath && cached.expiresAt > now()) {
        return cached.limits;
      }
      const checkedAt = new Date(now()).toISOString();
      const read = yield* runGrokUsage(binaryPath, spawner, checkedAt);
      if (read?.status === "available") lastGood = { binaryPath, limits: read };
      const limits =
        read ??
        failedUsageLimits(
          GROK_USAGE_SOURCE,
          checkedAt,
          lastGood?.binaryPath === binaryPath ? lastGood.limits : undefined,
        );
      cached = { binaryPath, limits, expiresAt: now() + (read ? 60_000 : 15_000) };
      return limits;
    }).pipe(Effect.withSpan("grok-usage-limits"));
}
