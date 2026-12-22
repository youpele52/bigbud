import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readExternalUsageSources } from "./externalUsage.sources.ts";

let tempHome: string | null = null;
const originalCopilotHome = process.env.COPILOT_HOME;

async function makeHome() {
  tempHome = await FS.realpath(
    await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-usage-checkpoint-")),
  );
  process.env.COPILOT_HOME = Path.join(tempHome, ".copilot");
}

function copilotSnapshot(id: string, total: number) {
  return {
    type: "session.shutdown",
    id,
    data: {
      modelMetrics: {
        model: {
          usage: { totalTokens: total, inputTokens: total, outputTokens: 0 },
        },
      },
    },
  };
}

function copilotCheckpoint(id: string, usage: Record<string, number>) {
  return { type: "session.shutdown", id, data: { modelMetrics: { model: { usage } } } };
}

function claudeReplayRow(input: number, output: number, total: number) {
  return {
    type: "assistant",
    timestamp: "2026-12-01T10:00:00Z",
    requestId: "same-request",
    message: {
      id: "same-message",
      model: "claude-model",
      usage: { input_tokens: input, output_tokens: output, total_tokens: total },
    },
  };
}

async function writeRows(relativePath: string, rows: ReadonlyArray<unknown>) {
  const file = Path.join(tempHome!, relativePath);
  await FS.mkdir(Path.dirname(file), { recursive: true });
  await FS.writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n"), "utf8");
}

afterEach(async () => {
  if (tempHome) await FS.rm(tempHome, { recursive: true, force: true });
  tempHome = null;
  if (originalCopilotHome === undefined) delete process.env.COPILOT_HOME;
  else process.env.COPILOT_HOME = originalCopilotHome;
});

describe("local external usage source counter coverage", () => {
  it("keeps oh-my-pi sessions distinct from Pi even with matching message IDs", async () => {
    await makeHome();
    const message = {
      type: "message",
      id: "same",
      timestamp: "2026-12-01T10:00:00Z",
      message: { role: "assistant", model: "model", usage: { input: 12, output: 4 } },
    };
    await writeRows(".pi/agent/sessions/session.jsonl", [message]);
    await writeRows(".omp/agent/sessions/session.jsonl", [message]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    expect(result.records.map((record) => record.provider).toSorted()).toEqual(["ohMyPi", "pi"]);
  });

  it("keeps Copilot totals monotonic across stale and replayed checkpoints", async () => {
    await makeHome();
    const latest = copilotSnapshot("checkpoint-12k", 12_000);
    await writeRows(".copilot/session-state/session/events.jsonl", [
      copilotSnapshot("checkpoint-10k", 10_000),
      copilotSnapshot("stale-8k", 8_000),
      latest,
      latest,
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    const copilotRecords = result.records.filter((record) => record.provider === "copilot");
    expect(copilotRecords.map((record) => record.reportedTokens)).toEqual([10_000, 2_000]);
    expect(copilotRecords.reduce((sum, record) => sum + (record.reportedTokens ?? 0), 0)).toBe(
      12_000,
    );
    expect(result.providers.find((provider) => provider.provider === "copilot")?.status).toBe(
      "partial",
    );
  });

  it("keeps Copilot totals correct when checkpoints switch representation", async () => {
    await makeHome();
    await writeRows(".copilot/session-state/session-a/events.jsonl", [
      copilotCheckpoint("total-first", { totalTokens: 100, inputTokens: 90, outputTokens: 10 }),
      copilotCheckpoint("components-next", { inputTokens: 110, outputTokens: 10 }),
    ]);
    await writeRows(".copilot/session-state/session-b/events.jsonl", [
      copilotCheckpoint("components-first", { inputTokens: 100, outputTokens: 0 }),
      copilotCheckpoint("total-next", { totalTokens: 120, inputTokens: 110, outputTokens: 10 }),
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    const records = result.records.filter((record) => record.provider === "copilot");
    expect(records.map((record) => record.reportedTokens)).toEqual([100, 20, undefined, 20]);
    expect(
      records.reduce(
        (sum, record) =>
          sum +
          (record.reportedTokens ??
            record.inputTokens +
              record.outputTokens +
              record.cacheReadTokens +
              record.cacheWriteTokens),
        0,
      ),
    ).toBe(240);
    expect(records[1]).toMatchObject({ inputTokens: 20, outputTokens: 0, unclassifiedTokens: 0 });
    expect(records[3]).toMatchObject({ inputTokens: 10, outputTokens: 10, unclassifiedTokens: 0 });
  });

  it("keeps the session increase unsplit when a later checkpoint revises component attribution", async () => {
    await makeHome();
    await writeRows(".copilot/session-state/revised/events.jsonl", [
      copilotCheckpoint("first", { inputTokens: 90, outputTokens: 10 }),
      copilotCheckpoint("next", { inputTokens: 70, outputTokens: 50 }),
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    expect(result.records[1]).toMatchObject({
      reportedTokens: 20,
      unclassifiedTokens: 20,
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("reconciles merged Claude replay maxima against the reported total", async () => {
    await makeHome();
    await writeRows(".claude/projects/project/session.jsonl", [
      claudeReplayRow(90, 10, 100),
      claudeReplayRow(50, 60, 110),
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    const records = result.records.filter((record) => record.provider === "claude");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      reportedTokens: 110,
      inputTokens: 0,
      outputTokens: 0,
      unclassifiedTokens: 110,
    });
  });

  it("retains allowlisted counters from unchartable records without retaining payloads", async () => {
    await makeHome();
    await writeRows(".pi/agent/sessions/session.jsonl", [
      {
        type: "message",
        message: { role: "assistant", usage: { reasoning_tokens: 31, cached_tokens: 12 } },
        privatePayload: "must not survive",
      },
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    const pi = result.providers.find((provider) => provider.provider === "pi");
    expect(pi?.uncombinedCounters).toEqual([
      { field: "reasoning_tokens", value: 31 },
      { field: "cached_tokens", value: 12 },
    ]);
    expect(result.records).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("must not survive");
  });
});
