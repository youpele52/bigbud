import {
  EventId,
  type ProviderRuntimeEvent,
  RuntimeItemId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { handleItemCompleted } from "../../provider/Layers/Codex/Adapter.stream.handlers.turn.ts";
import { deriveWorkLogEntries } from "@bigbud/shared/workLog";
import { describe, expect, it } from "vitest";

import {
  handleToolExecutionEnd,
  handleToolExecutionStart,
} from "../../provider/Layers/Pi/Adapter.stream.handlers.ts";
import type { ActivePiSession, PiEmitEvents } from "../../provider/Layers/Pi/Adapter.types.ts";

import { toolingRuntimeEventToActivities } from "./ProviderRuntimeIngestion.helpers.activities.tooling.ts";
import {
  toApprovalRequestId,
  toTurnId,
  truncateDetail,
} from "./ProviderRuntimeIngestion.helpers.ts";

const threadId = ThreadId.make("thread-1");
const turnId = TurnId.make("turn-1");
const createdAt = "2026-07-26T00:00:00.000Z";

const helpers = {
  toTurnId,
  toApprovalRequestId,
  truncateDetail,
  requestKindFromCanonicalRequestType: () => undefined,
  buildContextWindowActivityPayload: () => undefined,
};

describe("toolingRuntimeEventToActivities", () => {
  it.each(["failed", "completed", "declined", undefined])(
    "keeps Codex command failure and only verified report totals (%s)",
    (status) => {
      const failed = status === "failed";
      const aggregatedOutput = JSON.stringify({
        success: !failed,
        numTotalTests: 2,
        numFailedTests: Number(failed),
        numPassedTests: failed ? 1 : 2,
        numPendingTests: 0,
        numTodoTests: 0,
        testResults: [
          {
            status: failed ? "failed" : "passed",
            name: "private-sentinel",
            assertionResults: [{ status: "passed" }, { status: failed ? "failed" : "passed" }],
          },
        ],
      });
      const [event] = handleItemCompleted(
        {
          id: EventId.make("cmd"),
          kind: "notification",
          provider: "codex",
          threadId,
          turnId,
          createdAt,
          method: "item/completed",
          payload: {
            item: {
              type: "commandExecution",
              id: "cmd",
              command: "vitest run --reporter=json",
              status,
              aggregatedOutput,
              exitCode: failed ? 1 : 0,
            },
          },
        },
        threadId,
      );
      if (event?.type !== "item.completed") throw new Error("missing command");
      const activities = toolingRuntimeEventToActivities(event, helpers, {});
      expect(JSON.stringify(activities)).not.toContain("private-sentinel");
      const [entry] = deriveWorkLogEntries(activities, undefined);
      expect(entry?.commandFailed).toBe(failed ? true : undefined);
      expect(entry?.testSummary).toEqual(
        failed || status === "completed"
          ? { passed: failed ? 1 : 2, failed: Number(failed), skipped: 0 }
          : undefined,
      );
    },
  );

  it("bounds and redacts tool data before projecting it", () => {
    const activities = toolingRuntimeEventToActivities(
      {
        type: "item.updated",
        eventId: EventId.make("event-1"),
        provider: "claudeAgent",
        createdAt,
        threadId,
        turnId,
        payload: {
          itemType: "command_execution",
          title: "Run command",
          data: {
            token: "sk_topsecretvalue",
            endpoint: "https://example.com/private?token=secret",
            nested: { password: "not-for-display" },
          },
        },
      } as Extract<ProviderRuntimeEvent, { type: "item.updated" }>,
      helpers,
      {},
    );

    expect(activities[0]?.payload).toEqual({
      itemType: "command_execution",
      data: {
        token: "[redacted]",
        endpoint: "[redacted-url]",
        nested: { password: "[redacted]" },
      },
    });
  });

  it("keeps the runtime item ID on tool lifecycle activities so start and end pair up", () => {
    const base = {
      eventId: EventId.make("event-tool"),
      provider: "claudeAgent" as const,
      createdAt,
      threadId,
      turnId,
      itemId: RuntimeItemId.make("item-7"),
    };
    const started = toolingRuntimeEventToActivities(
      {
        ...base,
        type: "item.started",
        payload: { itemType: "command_execution", title: "Run tests" },
      } as Extract<ProviderRuntimeEvent, { type: "item.started" }>,
      helpers,
      {},
    );
    const updated = toolingRuntimeEventToActivities(
      {
        ...base,
        type: "item.updated",
        payload: { itemType: "command_execution", title: "Run tests", status: "inProgress" },
      } as Extract<ProviderRuntimeEvent, { type: "item.updated" }>,
      helpers,
      {},
    );
    const completed = toolingRuntimeEventToActivities(
      {
        ...base,
        type: "item.completed",
        payload: { itemType: "command_execution", title: "Run tests" },
      } as Extract<ProviderRuntimeEvent, { type: "item.completed" }>,
      helpers,
      {},
    );
    expect(started[0]?.payload).toEqual({ itemType: "command_execution", itemId: "item-7" });
    expect(updated[0]?.kind).toBe("tool.updated");
    expect(updated[0]?.payload).toEqual({
      itemType: "command_execution",
      itemId: "item-7",
      status: "inProgress",
    });
    expect(completed[0]?.payload).toEqual({ itemType: "command_execution", itemId: "item-7" });
  });

  it.each([true, false, undefined])(
    "preserves only explicit Pi shell failures (isError: %s)",
    async (isError) => {
      const events: ProviderRuntimeEvent[] = [];
      const emit: PiEmitEvents = (batch) =>
        Effect.sync(() => {
          events.push(...batch);
        });
      const session = {
        threadId,
        activeTurnId: turnId,
        sessionEpoch: 1,
        turns: [{ id: turnId, items: [] as unknown[] }],
        currentToolInfoById: new Map(),
        currentToolOutputById: new Map(),
      } as ActivePiSession;
      const toolCallId = "shell-1";
      const deps = {
        emit,
        session,
        raw: { source: "pi.rpc.event" as const, payload: { metadata: "private-sentinel" } },
      };
      await Effect.runPromise(
        handleToolExecutionStart({
          ...deps,
          stamp: { eventId: EventId.make("shell-start"), createdAt },
          message: { toolCallId, toolName: "bash", args: { command: "test -f fixture" } },
        }),
      );
      await Effect.runPromise(
        handleToolExecutionEnd({
          ...deps,
          stamp: { eventId: EventId.make("shell-end"), createdAt },
          message: { toolCallId, ...(isError !== undefined ? { isError } : {}) },
        }),
      );
      const [start, end] = events;
      if (start?.type !== "item.started" || end?.type !== "item.completed") {
        throw new Error("Expected a paired Pi tool lifecycle");
      }
      expect(end.payload.status).toBe(isError ? "failed" : "completed");
      const identity = { itemType: "command_execution", itemId: toolCallId };
      const [started] = toolingRuntimeEventToActivities(start, helpers, {});
      const [completed] = toolingRuntimeEventToActivities(end, helpers, {});
      expect(started?.payload).toEqual(identity);
      expect(completed).toMatchObject({ kind: "tool.completed", tone: "tool" });
      expect(JSON.stringify(completed)).not.toContain("private-sentinel");
      expect(completed?.payload).toEqual({ ...identity, ...(isError ? { status: "failed" } : {}) });
    },
  );

  it.each([
    ["command_execution", "declined"],
    ["command_execution", "inProgress"],
    ["dynamic_tool_call", "failed"],
  ] as const)("keeps %s / %s completion neutral and excludes result data", (itemType, status) => {
    const [activity] = toolingRuntimeEventToActivities(
      {
        eventId: EventId.make("event-neutral"),
        provider: "pi",
        createdAt,
        threadId,
        turnId,
        type: "item.completed",
        payload: { itemType, status, data: { metadata: "private-sentinel" } },
      },
      helpers,
      {},
    );
    expect(activity?.payload).toEqual({ itemType });
  });

  it("uses the correlated tool use as the stable summary identity", () => {
    const activities = toolingRuntimeEventToActivities(
      {
        type: "tool.summary",
        eventId: EventId.make("summary-event-1"),
        provider: "claudeAgent",
        createdAt,
        threadId,
        turnId,
        payload: {
          summary: "Completed https://example.com/private with bearer top-secret",
          precedingToolUseIds: ["tool-1", "tool-2"],
        },
      } as Extract<ProviderRuntimeEvent, { type: "tool.summary" }>,
      helpers,
      {},
    );

    expect(activities[0]).toMatchObject({
      id: "tool-summary:tool-2",
      payload: {
        detail: "Completed [redacted-url] with [redacted]",
        precedingToolUseIds: ["tool-1", "tool-2"],
      },
    });
  });

  it("defensively redacts MCP status activity metadata", () => {
    const activities = toolingRuntimeEventToActivities(
      {
        type: "mcp.status.updated",
        eventId: EventId.make("mcp-event-1"),
        provider: "claudeAgent",
        createdAt,
        threadId,
        payload: {
          status: [
            {
              name: "docs",
              status: "needs-auth",
              message: "Open https://example.test/login?token=secret token=hidden",
            },
          ],
        },
        raw: {
          source: "claude.sdk.message",
          method: "mcp/status",
          payload: { token: "native-secret" },
        },
      } as Extract<ProviderRuntimeEvent, { type: "mcp.status.updated" }>,
      helpers,
      {},
    );

    expect(activities[0]?.payload).toEqual({
      status: [
        {
          name: "docs",
          status: "needs-auth",
          message: "Open [redacted-url] [redacted]",
        },
      ],
    });
    expect(JSON.stringify(activities)).not.toContain("native-secret");
  });
});
