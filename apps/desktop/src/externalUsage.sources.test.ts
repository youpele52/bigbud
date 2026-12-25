import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readExternalUsageSources } from "./externalUsage.sources.ts";

let tempHome: string | null = null;
const originalXdgDataHome = process.env.XDG_DATA_HOME;
const originalCopilotHome = process.env.COPILOT_HOME;

async function writeJsonl(relativePath: string, rows: ReadonlyArray<unknown>) {
  const file = Path.join(tempHome!, relativePath);
  await FS.mkdir(Path.dirname(file), { recursive: true });
  await FS.writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n"), "utf8");
}

async function makeHome() {
  tempHome = await FS.realpath(
    await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-provider-usage-fixture-")),
  );
  process.env.XDG_DATA_HOME = Path.join(tempHome, "xdg-data");
  process.env.COPILOT_HOME = Path.join(tempHome, ".copilot");
  return tempHome;
}

afterEach(async () => {
  if (tempHome) await FS.rm(tempHome, { recursive: true, force: true });
  tempHome = null;
  if (originalXdgDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = originalXdgDataHome;
  if (originalCopilotHome === undefined) delete process.env.COPILOT_HOME;
  else process.env.COPILOT_HOME = originalCopilotHome;
});

describe("bounded local provider source scanning", () => {
  it("reads synthetic local usage from six JSONL providers without retaining payload text", async () => {
    await makeHome();
    const timestamp = "2026-12-01T10:00:00Z";
    await writeJsonl(".claude/projects/p/session.jsonl", [
      {
        type: "assistant",
        timestamp,
        requestId: "claude-r",
        message: {
          id: "claude-m",
          model: "claude-model",
          usage: {
            input_tokens: 10,
            output_tokens: 2,
            cache_read_input_tokens: 1,
          },
          content: [{ text: "synthetic private content" }],
        },
      },
    ]);
    await writeJsonl(".claude/projects/p/replayed-session.jsonl", [
      {
        type: "assistant",
        timestamp,
        requestId: "claude-r",
        message: {
          id: "claude-m",
          model: "claude-model",
          usage: { input_tokens: 15, output_tokens: 1, cache_read_input_tokens: 2 },
        },
      },
    ]);
    const codexResponse = {
      type: "token_usage_record",
      timestamp,
      payload: {
        response_id: "codex-r",
        usage: { input_tokens: 9, cached_input_tokens: 2, output_tokens: 3 },
      },
    };
    await writeJsonl(".codex/sessions/session.jsonl", [
      { type: "turn_context", payload: { model: "codex-model" } },
      codexResponse,
      codexResponse,
    ]);
    await writeJsonl(".muse/sessions/session.jsonl", [
      {
        schema_version: 1,
        record_type: "event",
        payload_type: "runtime.session",
        payload_schema_version: 1,
        id: "muse-e",
        recorded_at: 1_798_500_000_000_000,
        stream: { kind: "session", id: "muse-s" },
        payload: {
          event: {
            kind: "model_completed",
            model: "muse-model",
            usage: {
              input_tokens: 10,
              cached_tokens: 2,
              output_tokens: 4,
            },
          },
        },
      },
    ]);
    await writeJsonl(".pi/agent/sessions/session.jsonl", [
      {
        type: "message",
        id: "pi-m",
        timestamp,
        message: {
          role: "assistant",
          model: "pi-model",
          usage: { input: 8, output: 1 },
          content: [{ text: "synthetic private content" }],
        },
      },
    ]);
    await writeJsonl(".cursor/projects/p/agent-transcripts/session.jsonl", [
      {
        role: "assistant",
        timestamp: Date.parse(timestamp) / 1_000,
        message: {
          id: "cursor-m",
          model: "cursor-model",
          usage: { input_tokens: 7, output_tokens: 2 },
        },
      },
    ]);
    await writeJsonl(".cursor/projects/p/unrelated.jsonl", [
      {
        role: "assistant",
        id: "cursor-unrelated",
        timestamp,
        message: {
          id: "cursor-unrelated",
          model: "unrelated",
          usage: { input_tokens: 500, output_tokens: 1 },
        },
      },
    ]);
    await writeJsonl(".copilot/session-state/s/events.jsonl", [
      {
        type: "session.shutdown",
        id: "copilot-end-1",
        timestamp: "2026-12-01T10:00:00Z",
        data: {
          sessionStartTime: Date.parse("2026-12-01T09:00:00Z"),
          modelMetrics: {
            "copilot-model": {
              usage: { inputTokens: 6, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 0 },
            },
          },
        },
      },
      {
        type: "session.shutdown",
        id: "copilot-end-2",
        timestamp: "2026-12-01T11:00:00Z",
        data: {
          sessionStartTime: Date.parse("2026-12-01T09:00:00Z"),
          modelMetrics: {
            "copilot-model": {
              usage: { inputTokens: 9, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 0 },
            },
          },
        },
      },
    ]);
    await writeJsonl(".copilot/session-state/s/unrelated.jsonl", [
      {
        type: "session.shutdown",
        id: "copilot-unrelated",
        timestamp,
        data: {
          sessionStartTime: Date.parse(timestamp),
          modelMetrics: { "unrelated-model": { usage: { inputTokens: 500, outputTokens: 1 } } },
        },
      },
    ]);

    const result = await readExternalUsageSources(tempHome!, () => true);
    expect(result.records.map((record) => record.provider).toSorted()).toEqual([
      "claude",
      "codex",
      "copilot",
      "copilot",
      "cursor",
      "muse",
      "pi",
    ]);
    expect(result.records).toHaveLength(7);
    expect(result.records.find((record) => record.provider === "claude")).toMatchObject({
      inputTokens: 15,
      outputTokens: 2,
    });
    expect(result.partial).toBe(false);
    expect(result.providers.filter((item) => item.status === "available")).toHaveLength(6);
    expect(
      result.records
        .filter((record) => record.provider === "copilot")
        .reduce((sum, record) => sum + record.inputTokens, 0),
    ).toBe(9);
    expect(JSON.stringify(result)).not.toContain("synthetic private content");
  });

  it("excludes conflicting stable response IDs instead of retaining a fabricated first value", async () => {
    await makeHome();
    const timestamp = "2026-12-01T10:00:00Z";
    await writeJsonl(".codex/sessions/session.jsonl", [
      { type: "turn_context", payload: { model: "codex-model" } },
      {
        type: "token_usage_record",
        timestamp,
        payload: {
          response_id: "conflicting-response",
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      },
      {
        type: "token_usage_record",
        timestamp,
        payload: {
          response_id: "conflicting-response",
          usage: { input_tokens: 100, output_tokens: 2 },
        },
      },
    ]);
    const result = await readExternalUsageSources(tempHome!, () => true);
    expect(result.records.some((record) => record.id === "conflicting-response")).toBe(false);
    expect(result.providers.find((item) => item.provider === "codex")?.status).toBe("partial");
  });

  // Hundreds of real file writes: a busy disk needs more than the default 5 seconds.
  it(
    "prioritizes recently modified Claude projects when traversal limits are reached",
    { timeout: 30_000 },
    async () => {
      await makeHome();
      const projects = Path.join(tempHome!, ".claude", "projects");
      const timestamp = new Date().toISOString();
      const staleTime = new Date("2020-01-01T00:00:00.000Z");
      for (let index = 0; index < 405; index += 1) {
        const directory = Path.join(projects, `project-${String(index).padStart(3, "0")}`);
        await FS.mkdir(directory, { recursive: true });
        await FS.writeFile(
          Path.join(directory, "session.jsonl"),
          `${JSON.stringify({
            type: "assistant",
            timestamp,
            requestId: `request-${index}`,
            message: {
              id: `message-${index}`,
              model: "claude-model",
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          })}\n`,
          "utf8",
        );
        await FS.utimes(directory, staleTime, staleTime);
      }
      const recentDirectory = Path.join(projects, "recent-project");
      await FS.mkdir(recentDirectory, { recursive: true });
      await FS.writeFile(
        Path.join(recentDirectory, "session.jsonl"),
        `${JSON.stringify({
          type: "assistant",
          timestamp,
          requestId: "recent-request",
          message: {
            id: "recent-message",
            model: "claude-model",
            usage: { input_tokens: 2, output_tokens: 3 },
          },
        })}\n`,
        "utf8",
      );
      const recentTime = new Date();
      await FS.utimes(recentDirectory, recentTime, recentTime);

      const result = await readExternalUsageSources(tempHome!, () => true);

      expect(result.records.some((record) => record.id === "recent-message:recent-request")).toBe(
        true,
      );
      expect(result.partial).toBe(true);
    },
  );

  it("fails closed for a symlinked provider root", async () => {
    await makeHome();
    const outside = await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-provider-outside-"));
    try {
      await FS.mkdir(Path.join(outside, "sessions"), { recursive: true });
      await FS.writeFile(Path.join(outside, "sessions", "session.jsonl"), "{}", "utf8");
      await FS.mkdir(Path.join(tempHome!, ".pi", "agent"), { recursive: true });
      await FS.symlink(
        Path.join(outside, "sessions"),
        Path.join(tempHome!, ".pi", "agent", "sessions"),
      );
      const result = await readExternalUsageSources(tempHome!, () => true);
      expect(result.records).toHaveLength(0);
      expect(result.providers.find((item) => item.provider === "pi")?.status).toBe("partial");
    } finally {
      await FS.rm(outside, { recursive: true, force: true });
    }
  });
});
