import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { grokSessionsRoot, parseGrokUsageDocument, scanGrokUsage } from "./externalUsage.grok.ts";

/** The shape agent-host 2.0.25 wrote after a one-turn session in the live qualification run. */
function usageDocument(sessionId: string, turns: unknown[]) {
  return JSON.stringify({ sessionId, updatedAt: "2026-12-23T10:37:51.547+00:00", turns }, null, 2);
}

const LIVE_TURN = {
  turnNumber: 1,
  endedAt: "2026-12-23T10:37:51.547+00:00",
  turnId: "53d66d1a-427a-4c27-ad12-36d92d8b88d6",
  modelUsage: {
    "grok-4.7": {
      inputTokens: 27690,
      outputTokens: 122,
      cachedReadTokens: 27392,
      cacheCreationTokens: 0,
      reasoningTokens: 93,
      totalTokens: 27812,
      modelCalls: 2,
    },
  },
};

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await FS.rm(dir, { recursive: true, force: true });
});

describe("parseGrokUsageDocument", () => {
  it("reads one record per turn and model with cache counted inside input", () => {
    const [record] = parseGrokUsageDocument(usageDocument("session-a", [LIVE_TURN]));
    expect(record).toMatchObject({
      provider: "cursor",
      model: "grok-4.7",
      timestamp: "2026-12-23T10:37:51.547Z",
      inputTokens: 298,
      outputTokens: 122,
      cacheReadTokens: 27392,
      cacheWriteTokens: 0,
      reportedTokens: 27812,
      unclassifiedTokens: 0,
    });
    expect(record?.id).toMatch(/^cursor:grok:[0-9a-f]{64}:53d66d1a-[^:]+:grok-4\.7$/);
  });

  it("keeps the total but not the parts when cache exceeds input", () => {
    const turn = {
      ...LIVE_TURN,
      modelUsage: {
        m: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 20, totalTokens: 15 },
      },
    };
    expect(parseGrokUsageDocument(usageDocument("s", [turn]))[0]).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      reportedTokens: 15,
      unclassifiedTokens: 15,
    });
  });

  it("drops a turn whose cache exceeds input when no total is given", () => {
    const turn = {
      ...LIVE_TURN,
      modelUsage: { m: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 20 } },
    };
    expect(parseGrokUsageDocument(usageDocument("s", [turn]))).toEqual([null]);
  });

  it("marks unreadable documents and turns", () => {
    expect(parseGrokUsageDocument("{")).toEqual([null]);
    expect(parseGrokUsageDocument(JSON.stringify({ sessionId: "s" }))).toEqual([null]);
    expect(parseGrokUsageDocument(usageDocument("s", [{ endedAt: "x" }]))).toEqual([null]);
  });
});

describe("scanGrokUsage", () => {
  async function sessionsRoot(): Promise<string> {
    const home = await FS.realpath(await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-grok-usage-")));
    tempDirs.push(home);
    const root = grokSessionsRoot(home, undefined);
    await FS.mkdir(root, { recursive: true });
    return root;
  }

  it("reads session usage files and skips sessions without turns", async () => {
    const root = await sessionsRoot();
    await FS.mkdir(Path.join(root, "a"));
    await FS.writeFile(Path.join(root, "a", "usage.json"), usageDocument("a", [LIVE_TURN]));
    await FS.mkdir(Path.join(root, "probe-without-turns"));
    const scan = await scanGrokUsage(root, () => true);
    expect(scan).toMatchObject({ detected: true, partial: false });
    expect(scan.records).toHaveLength(1);
  });

  it("reports a missing folder as not detected and a bad file as partial", async () => {
    expect(await scanGrokUsage("/nonexistent/bigbud-grok-sessions", () => true)).toEqual({
      records: [],
      partial: false,
      detected: false,
    });
    const root = await sessionsRoot();
    await FS.mkdir(Path.join(root, "b"));
    await FS.writeFile(Path.join(root, "b", "usage.json"), "not json");
    expect(await scanGrokUsage(root, () => true)).toMatchObject({ partial: true, detected: true });
  });

  it("uses GROK_HOME when it is set", () => {
    expect(grokSessionsRoot("/home/u", "/opt/grok")).toBe("/opt/grok/agent-host/sessions");
    expect(grokSessionsRoot("/home/u", undefined)).toBe("/home/u/.grok/agent-host/sessions");
  });
});
