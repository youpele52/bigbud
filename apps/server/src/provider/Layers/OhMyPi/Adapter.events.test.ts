import { ThreadId, TurnId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";
import { createOhMyPiEventMapper } from "./Adapter.events.ts";

const turn = TurnId.make("turn");
const mapper = (sessionEpoch = 1) =>
  createOhMyPiEventMapper({ threadId: ThreadId.make("thread"), sessionEpoch, sessionId: "native" });
const lifecycle = (id: string, status = "started", extra = {}) => ({
  type: "subagent_lifecycle",
  payload: { agent: "review", id, status, ...extra },
});

describe("ohMyPi providerSubagent RPC mapping", () => {
  it("keeps siblings live across yield and preserves hierarchy, metrics and terminal outcomes", () => {
    const { map, liveSubagents } = mapper();
    const parent = map(lifecycle("a"), turn)[0];
    if (parent?.type !== "task.updated") throw new Error("missing parent");
    map(
      {
        type: "subagent_event",
        payload: { id: "a", event: { type: "tool_execution_start", toolCallId: "spawn" } },
      },
      turn,
    );
    map(lifecycle("b", "started", { parentToolCallId: "spawn", detached: true }), turn);
    map(lifecycle("c", "started", { parentToolCallId: "unknown" }), turn);
    expect(map({ type: "agent_end" }, turn)).toEqual([]);
    expect(liveSubagents.size).toBe(3);
    const progress = {
      type: "subagent_progress",
      payload: {
        progress: {
          id: "b",
          resolvedModelIdentity: "provider/model",
          stage: "Reading",
          tokens: 42,
          toolCount: 2,
          currentTool: "read",
        },
      },
    };
    expect(map(progress)).toMatchObject([
      {
        type: "task.updated",
        payload: {
          kind: "providerSubagent",
          parentTaskId: parent.payload.taskId,
          background: true,
          turnId: turn,
          model: "provider/model",
          progressSummary: "Reading",
          lastToolName: "read",
        },
      },
    ]);
    expect(map(lifecycle("b", "aborted"), TurnId.make("later"))).toMatchObject([
      { turnId: turn, payload: { status: "stopped", metrics: { totalTokens: 42, toolUses: 2 } } },
    ]);
    expect([...liveSubagents.values()]).toEqual(["a", "c"]);
    expect(map(progress)).toEqual([]);
    expect(map(lifecycle("b"))).toEqual([]);
    const failed = map(lifecycle("c", "failed"))[0];
    expect(failed?.payload).toMatchObject({ status: "failed", endedAt: expect.any(String) });
    expect(failed?.payload).not.toHaveProperty("parentTaskId");
  });
  it("reuses session identity across reconnect without treating absence as success", () => {
    const first = mapper();
    first.map(lifecycle("a"), turn);
    const next = mapper(2);
    const snapshot = {
      type: "response",
      command: "get_subagents",
      success: true,
      data: {
        subagents: [{ id: "a", agent: "review", status: "running", sessionFile: "private" }],
      },
    };
    const result = next.map(snapshot);
    expect(JSON.stringify(result)).not.toContain("private");
    expect([...next.liveSubagents]).toEqual([...first.liveSubagents]);
    expect(next.map({ ...snapshot, data: { subagents: [] } })).toEqual([]);
  });
});

describe("ohMyPi RPC events", () => {
  it("correlates interleaved deltas and accounts for assistant usage once, not worker copies", () => {
    const { map } = mapper();
    const frame = { messageId: "msg-1", message: { role: "assistant" } };
    const delta = (type: string) =>
      map(
        {
          ...frame,
          type: "message_update",
          assistantMessageEvent: { type, delta: " ", contentIndex: 0 },
        },
        turn,
      )[0];
    const first = delta("thinking_delta");
    expect(first?.payload).toMatchObject({ streamKind: "reasoning_text", delta: " " });
    map({ type: "message_start", messageId: "msg-2", message: { role: "user" } }, turn);
    expect(delta("text_delta")).toMatchObject({
      itemId: first?.itemId,
      payload: { streamKind: "assistant_text" },
    });
    const end = {
      ...frame,
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "final" }],
        usage: { input: 4, cacheRead: 2, cacheWrite: 1, output: 3, totalTokens: 10 },
      },
    };
    expect(map(end, turn)).toMatchObject([
      {
        type: "thread.token-usage.updated",
        payload: {
          usage: { usedTokens: 10 },
          accounting: { canonical: { inputTokens: 7, outputTokens: 3 } },
        },
      },
      { type: "item.completed", itemId: first?.itemId, payload: { detail: "final" } },
    ]);
    expect(map(end, turn)).toEqual([]);
    expect(map({ type: "subagent_event", payload: { id: "worker", event: end } }, turn)).toEqual(
      [],
    );
  });
  it("separates permission gates, plan choices, confirmations and structured questions", () => {
    const { map } = mapper();
    const ui = {
      type: "extension_ui_request",
      id: "request",
      title: "Choose",
      method: "select",
      approval: true,
      options: ["A", "B"],
      toolCallId: "t",
    };
    expect(map(ui, turn)).toMatchObject([{ type: "request.opened", requestId: "request" }]);
    const plan = {
      ...ui,
      toolCallId: undefined,
      planFilePath: "/tmp/PLAN.md",
      options: ["Approve and execute", "Refine plan"],
    };
    expect(map(plan, turn)).toMatchObject([{ type: "user-input.requested" }]);
    expect(map({ ...plan, options: ["Always", "Approve Once"] }, turn)).toEqual([]);
    expect(map({ ...ui, toolCallId: undefined }, turn)).toEqual([]);
    expect(map({ ...ui, method: "confirm" }, turn)).toEqual([]);
    const ordinary = { ...ui, approval: false };
    expect(map({ ...ordinary, method: "confirm" }, turn)).toMatchObject([
      { type: "user-input.requested", payload: { questions: [{ id: "answer" }] } },
    ]);
    expect(map({ ...ordinary, selectionMarker: "checkbox" }, turn)).toMatchObject([
      { payload: { questions: [{ multiSelect: false }] } },
    ]);
    expect(
      map(
        {
          ...ordinary,
          method: "ask",
          questions: [{ id: "q", question: "Which?", options: [{ label: "X" }], multi: true }],
        },
        turn,
      ),
    ).toMatchObject([{ payload: { questions: [{ id: "q", multiSelect: true }] } }]);
    expect(map({ ...ui, method: "form", html: "private" }, turn)).toEqual([]);
    expect(map({ ...ordinary, method: "input", secret: true }, turn)).toEqual([]);
  });
  it("reconciles interleaved snapshots and incremental chunks per call and clears abandoned calls", () => {
    const { map, clearTurn } = mapper();
    const chunk = (toolCallId: string, update: string) =>
      map({ toolCallId, type: "tool_stream_update", update }, turn);
    const snapshot = (toolCallId: string, partialResult: string) =>
      map({ toolCallId, type: "tool_execution_update", partialResult }, turn);
    expect(chunk("a", "hello")).toMatchObject([{ payload: { delta: "hello" } }]);
    chunk("b", "he");
    expect(snapshot("a", "hello world")).toMatchObject([{ payload: { delta: " world" } }]);
    expect(snapshot("b", "hello")).toMatchObject([{ payload: { delta: "llo" } }]);
    expect(snapshot("a", "hello")).toEqual([]);
    map({ type: "tool_execution_start", toolCallId: "a", toolName: "bash" }, turn);
    expect(snapshot("a", "hello")).toMatchObject([{ payload: { delta: "hello" } }]);
    clearTurn();
    expect(snapshot("b", "hello")).toMatchObject([{ payload: { delta: "hello" } }]);
  });
  it("reconciles multi-megabyte mixed streams without retaining their full contents", () => {
    const { map } = mapper();
    const toolCallId = "verbose";
    const chunk = "hello 🌎".repeat(1024);
    for (let i = 0; i < 256; i++)
      map({ type: "tool_stream_update", toolCallId, update: chunk }, turn);
    const partialResult = chunk.repeat(256) + "done";
    expect(map({ type: "tool_execution_update", toolCallId, partialResult }, turn)).toMatchObject([
      { payload: { delta: "done" } },
    ]);
    expect(map({ type: "tool_execution_update", toolCallId, partialResult }, turn)).toEqual([]);
  });
  it("maps cumulative tool output without duplicating prefixes", () => {
    const { map } = mapper();
    const tool = { toolName: "bash", toolCallId: "call" };
    expect(map({ ...tool, type: "tool_execution_start" }, turn)).toMatchObject([
      { type: "item.started", itemId: "call" },
    ]);
    const update = (content: string) =>
      map({ ...tool, type: "tool_execution_update", partialResult: { content } }, turn);
    update("once");
    expect(update("once more")).toMatchObject([
      { payload: { delta: " more", streamKind: "command_output" } },
    ]);
    expect(map({ ...tool, type: "tool_execution_end", isError: true }, turn)).toMatchObject([
      { type: "item.completed", payload: { status: "failed" } },
    ]);
  });
});
