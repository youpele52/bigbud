import { describe, expect, it } from "vitest";

import type { AcpToolCallState } from "./AcpRuntimeModel.ts";
import { makeAntigravityUpdateStepsTracker } from "./AntigravityProtocol.plans.ts";
import {
  antigravityMcpToolIdentity,
  isAntigravityAskQuestionToolCall,
  normalizeAntigravityToolCall,
  sanitizeAntigravityToolPayload,
} from "./AntigravityProtocol.toolCalls.ts";

const call = (state: Partial<AcpToolCallState> & { data?: Record<string, unknown> }) =>
  ({ toolCallId: "call_1", data: {}, ...state }) as AcpToolCallState;

describe("normalizeAntigravityToolCall", () => {
  const command = (exitCode: number | undefined, status: "inProgress" | "completed") =>
    normalizeAntigravityToolCall(
      call({
        kind: "execute",
        status,
        title: "sleep 20",
        data: {
          rawInput: { CommandLine: "sleep 20", Cwd: "/w", toolSummary: "Run sleep 20" },
          ...(exitCode === undefined ? {} : { rawOutput: { exitCode, combinedOutput: "out" } }),
        },
      }),
    );

  it("reads the command, cwd and exit code of run_command", () => {
    const normalized = command(0, "completed");
    expect(normalized.command).toBe("sleep 20");
    expect(normalized.detail).toBe("sleep 20");
    expect(normalized.status).toBe("completed");
    expect(normalized.data.item).toEqual({
      command: "sleep 20",
      cwd: "/w",
      aggregatedOutput: "out",
      exitCode: 0,
    });
  });

  it("marks a completed non-zero exit as failed only", () => {
    expect(command(2, "completed").status).toBe("failed");
    expect(command(undefined, "completed").status).toBe("completed");
    expect(command(2, "inProgress").status).toBe("inProgress");
    const edit = normalizeAntigravityToolCall(
      call({ kind: "edit", status: "completed", data: { rawOutput: { exitCode: 1 } } }),
    );
    expect(edit.status).toBe("completed");
  });

  it("strips toolSummary only from bigbud's own MCP tools", () => {
    const ours = normalizeAntigravityToolCall(
      call({
        title: "Run mcp_bigbud_orchestration_list_threads",
        data: { rawInput: { limit: 5, toolSummary: "List threads" } },
      }),
    );
    expect(ours.data.rawInput).toEqual({ limit: 5 });
    expect(ours.data.mcp).toEqual({ server: "bigbud_orchestration", tool: "list_threads" });
    const theirs = normalizeAntigravityToolCall(
      call({
        title: "Run mcp_other_server_tool",
        data: { rawInput: { toolSummary: "kept" } },
      }),
    );
    expect(theirs.data.rawInput).toEqual({ toolSummary: "kept" });
  });

  it("bounds long text and keeps a command line's head", () => {
    const long = "y".repeat(20_000);
    const normalized = normalizeAntigravityToolCall(
      call({
        kind: "execute",
        data: { rawInput: { CommandLine: `echo ${long}` }, rawOutput: { combinedOutput: long } },
      }),
    );
    expect(normalized.command?.startsWith("echo yyy")).toBe(true);
    expect(normalized.command?.endsWith("[Command truncated]")).toBe(true);
    const item = normalized.data.item as { aggregatedOutput: string };
    expect(item.aggregatedOutput.startsWith("[Earlier output truncated]")).toBe(true);
    expect(item.aggregatedOutput.length).toBeLessThan(8_100);
  });

  it("drops image bytes and bounds the whole payload", () => {
    const payload = sanitizeAntigravityToolPayload({
      image: { type: "image", data: "AAAA", mimeType: "image/png" },
      many: Array.from({ length: 2_000 }, (_, index) => index),
    }) as { image: Record<string, unknown>; many: Array<number> };
    expect(payload.image.data).toBeUndefined();
    expect(payload.many.length).toBeLessThan(512);
  });
});

describe("Antigravity tool identity", () => {
  it("recognises proxied call_mcp_tool calls", () => {
    expect(
      antigravityMcpToolIdentity(
        call({
          title: "MCP Tool list_threads",
          data: { rawInput: { ServerName: "bigbud_orchestration", ToolName: "list_threads" } },
        }),
      ),
    ).toEqual({ server: "bigbud_orchestration", tool: "list_threads" });
  });

  it("recognises ask_question", () => {
    expect(isAntigravityAskQuestionToolCall(call({ title: "Run ask_question" }))).toBe(true);
    expect(isAntigravityAskQuestionToolCall(call({ title: "Run update_steps" }))).toBe(false);
  });
});

describe("update_steps plans", () => {
  it("shows update_steps as a plan and drops its tool rows", () => {
    const track = makeAntigravityUpdateStepsTracker();
    expect(
      track(
        call({
          toolCallId: "steps",
          title: "Run update_steps",
          kind: "other",
          status: "pending",
          data: {
            rawInput: {
              steps: [
                { title: "Read code", status: "done" },
                { title: "Write fix", status: "in_progress" },
                { title: "Test" },
              ],
            },
          },
        }),
      ),
    ).toEqual({
      _tag: "plan",
      plan: {
        plan: [
          { step: "Read code", status: "completed" },
          { step: "Write fix", status: "inProgress" },
          { step: "Test", status: "pending" },
        ],
      },
    });
    expect(track(call({ toolCallId: "steps", status: "completed" }))).toEqual({ _tag: "drop" });
    expect(track(call({ toolCallId: "steps", status: "completed" }))).toEqual({ _tag: "pass" });
    expect(track(call({ toolCallId: "other", title: "Run ls" }))).toEqual({ _tag: "pass" });
  });
});
