import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { afterEach, describe, expect, it } from "vitest";

import {
  makeGrokUsageLimitsReader,
  normalizeGrokUsageLimits,
} from "./Provider.usageLimits.grok.ts";

const CHECKED_AT = "2026-12-23T12:00:00.000Z";

/** The output agent-host 2.0.25 printed for a Free account in the live qualification run. */
const LIVE_FREE = {
  status: "ok",
  plan: "Free",
  period: null,
  usedPercent: 21.5,
  resetsAt: "2026-12-30T10:18:52Z",
  payAsYouGo: { mode: "disabled" },
  partialFailure: null,
};

describe("normalizeGrokUsageLimits", () => {
  it("maps the live Free-plan output", () => {
    expect(normalizeGrokUsageLimits(LIVE_FREE, CHECKED_AT)).toEqual({
      source: "grok-cli",
      checkedAt: CHECKED_AT,
      lastSuccessfulAt: CHECKED_AT,
      status: "available",
      subscriptionType: "Free",
      windows: [
        {
          id: "plan",
          kind: "rolling",
          label: "Plan limit",
          utilization: 21.5,
          resetAt: "2026-12-30T10:18:52.000Z",
        },
      ],
      extraUsage: { enabled: false },
    });
  });

  it("names weekly and monthly periods and reads limited pay-as-you-go in dollars", () => {
    const weekly = normalizeGrokUsageLimits(
      {
        ...LIVE_FREE,
        plan: "SuperGrok",
        period: "weekly",
        usedPercent: 140,
        payAsYouGo: { mode: "limited", usedCents: 250, limitCents: 2000 },
      },
      CHECKED_AT,
    );
    expect(weekly.windows[0]).toMatchObject({
      kind: "seven-day",
      label: "Weekly limit",
      utilization: 100,
    });
    expect(weekly.extraUsage).toEqual({
      enabled: true,
      usedCredits: 2.5,
      monthlyLimit: 20,
      currency: "USD",
    });
    const monthly = normalizeGrokUsageLimits({ ...LIVE_FREE, period: "monthly" }, CHECKED_AT);
    expect(monthly.windows[0]).toMatchObject({ kind: "monthly", label: "Monthly limit" });
  });

  it("never invents usage that is missing or not plan-metered", () => {
    expect(normalizeGrokUsageLimits({ status: "ok" }, CHECKED_AT)).toMatchObject({
      status: "unavailable",
      windows: [],
    });
    expect(
      normalizeGrokUsageLimits({ status: "managedByTeam", plan: "Team" }, CHECKED_AT),
    ).toMatchObject({ status: "unavailable", windows: [], subscriptionType: "Team" });
    expect(
      normalizeGrokUsageLimits({ ...LIVE_FREE, payAsYouGo: { mode: "somethingNew" } }, CHECKED_AT)
        .extraUsage,
    ).toBeUndefined();
  });

  it("rejects malformed values", () => {
    expect(() => normalizeGrokUsageLimits([], CHECKED_AT)).toThrow();
    expect(() => normalizeGrokUsageLimits({ ...LIVE_FREE, usedPercent: -1 }, CHECKED_AT)).toThrow();
  });
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake `grok` that records its arguments, counts runs and prints `<dir>/output`. */
function writeUsageBinary(output: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-grok-usage-"));
  tempDirs.push(dir);
  const binaryPath = path.join(dir, "grok");
  fs.writeFileSync(path.join(dir, "output"), output);
  fs.writeFileSync(
    binaryPath,
    `#!/bin/sh\necho "$@" > '${dir}/args'\necho run >> '${dir}/runs'\ncat '${dir}/output'\n`,
    { mode: 0o755 },
  );
  return binaryPath;
}

function runCount(binaryPath: string): number {
  return fs
    .readFileSync(path.join(path.dirname(binaryPath), "runs"), "utf8")
    .trim()
    .split("\n").length;
}

const runRead = (binaryPath: string, reader = makeGrokUsageLimitsReader(), force = false) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return yield* reader(binaryPath, spawner, force);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

describe("makeGrokUsageLimitsReader", () => {
  it("runs the usage command without auto-update and reads its JSON", async () => {
    const binaryPath = writeUsageBinary(JSON.stringify(LIVE_FREE));
    const limits = await runRead(binaryPath);
    expect(limits).toMatchObject({ source: "grok-cli", status: "available" });
    expect(fs.readFileSync(path.join(path.dirname(binaryPath), "args"), "utf8").trim()).toBe(
      "--no-auto-update usage --json",
    );
  });

  it("reports an error status for unreadable output or a missing binary", async () => {
    expect(await runRead(writeUsageBinary("not json"))).toMatchObject({
      source: "grok-cli",
      status: "error",
    });
    expect(await runRead("/nonexistent/grok-for-bigbud-test")).toMatchObject({
      status: "error",
    });
  });

  it("caches a read, and keeps the last good values as stale after a failure", async () => {
    const binaryPath = writeUsageBinary(JSON.stringify(LIVE_FREE));
    const reader = makeGrokUsageLimitsReader();
    await runRead(binaryPath, reader);
    await runRead(binaryPath, reader);
    expect(runCount(binaryPath)).toBe(1);
    fs.writeFileSync(path.join(path.dirname(binaryPath), "output"), "broken");
    const stale = await runRead(binaryPath, reader, true);
    expect(runCount(binaryPath)).toBe(2);
    expect(stale).toMatchObject({ status: "stale", subscriptionType: "Free" });
    expect(stale.windows).toHaveLength(1);
  });
});
