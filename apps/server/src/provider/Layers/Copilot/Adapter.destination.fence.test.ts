import { randomUUID } from "node:crypto";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { SessionEvent } from "@microsoft/copilot-sdk";
import { expect, it, vi } from "vitest";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { copilotTurnFence } from "./Adapter.destination.fence.ts";

const sessionId = randomUUID();
const ack = randomUUID();
const interactionId = randomUUID();
const userId = randomUUID();
const threadId = ThreadId.make("fixture");
const model = "gpt-5.4";
const prompt = "Read the fixture";
const toolName = "destination_read";
const args = { destinationId: "approved" };
const toolCallId = "one";
const request = {
  kind: "custom-tool" as const,
  toolName,
  toolCallId,
  args,
  toolDescription: "read",
};
const ctx = { toolCallId, toolName, sessionId, requestId: randomUUID(), arguments: args };
function fixture(allow = true) {
  const lifetime = new AbortController();
  let native: WorkspaceTurnValue["admission"]["native"];
  const dispatch = vi.fn(async () => ({
    success: true,
    contentItems: [{ type: "inputText" as const, text: "authorized" }],
  }));
  const admission = {
    backendId: "offline",
    threadId,
    sessionEpoch: 1,
    orchestrationTurnId: "auth",
    grantRevision: 1,
    get native() {
      return native;
    },
    signal: lifetime.signal,
    revoke: () => lifetime.abort(),
  };
  const bind = vi.fn((token: WorkspaceTurnValue["admission"], pair: NonNullable<typeof native>) => {
    if (!allow || token !== admission || native) return false;
    native = pair;
    return true;
  });
  let current = true;
  const fence = copilotTurnFence({
    sessionId,
    threadId,
    model,
    prompt,
    runtime: { threadId, bind, endpoint: "http://127.0.0.1:1/v1" },
    workspace: { admission, dispatch },
    current: () => current,
  });
  const observe = (type: string, data: object, extra: object = {}) =>
    fence.observe({ type, data, id: randomUUID(), parentId: userId, ...extra } as SessionEvent);
  const user = (override = {}) =>
    observe(
      "user.message",
      { content: prompt, interactionId, messageId: ack, ...override },
      { id: userId },
    );
  const root = (override = {}, extra = {}) =>
    observe("assistant.turn_start", { model, turnId: "0", interactionId, ...override }, extra);
  const announce = (name = toolName) =>
    observe("assistant.message", {
      model,
      turnId: "0",
      interactionId,
      originatingMessageId: ack,
      toolRequests: [{ toolCallId, name, arguments: args }],
    });
  const start = () =>
    observe("tool.execution_start", { toolCallId, toolName, turnId: "0", arguments: args });
  const prepare = () => {
    fence.acknowledge(ack);
    user();
    root();
    announce();
    start();
  };
  return {
    fence,
    observe,
    user,
    root,
    announce,
    start,
    prepare,
    bind,
    dispatch,
    lifetime,
    rotate: () => {
      current = false;
    },
  };
}

it("requires a real ACK and the exact root user interaction before binding", () => {
  const early = fixture();
  expect(() => early.user()).toThrow();
  expect(() => fixture().fence.acknowledge("")).toThrow();
  for (const patch of [
    { messageId: randomUUID() },
    { interactionId: "" },
    { content: "different" },
    { source: "system" },
  ]) {
    const f = fixture();
    f.fence.acknowledge(ack);
    expect(() => f.user(patch)).toThrow();
    expect(f.bind).not.toHaveBeenCalled();
  }
  for (const [data, extra] of [
    [{ interactionId: "" }, {}],
    [{ interactionId: randomUUID() }, {}],
    [{ parentToolCallId: "child" }, {}],
    [{}, { agentId: "foreign" }],
    [{}, { parentId: randomUUID() }],
  ]) {
    const f = fixture();
    f.fence.acknowledge(ack);
    f.user();
    expect(() => f.root(data, extra)).toThrow();
    expect(f.bind).not.toHaveBeenCalled();
  }
  const refused = fixture(false);
  expect(refused.prepare).toThrow();
  expect(refused.dispatch).not.toHaveBeenCalled();
});

it("follows only the single system message recorded directly after the user event", () => {
  const systemId = randomUUID();
  const system = (f: ReturnType<typeof fixture>, extra = {}) =>
    f.observe("system.message", { role: "system", content: "x" }, { id: systemId, ...extra });
  const linked = fixture();
  linked.fence.acknowledge(ack);
  linked.user();
  system(linked);
  linked.root({}, { parentId: systemId });
  expect(linked.bind).toHaveBeenCalledOnce();

  for (const arrange of [
    // Before the user event, from an unrelated parent, or a second link in the chain.
    (f: ReturnType<typeof fixture>) => (system(f), f.user(), systemId),
    (f: ReturnType<typeof fixture>) => (f.user(), system(f, { parentId: randomUUID() }), systemId),
    (f: ReturnType<typeof fixture>) => {
      const second = randomUUID();
      f.user();
      system(f);
      system(f, { id: second, parentId: systemId });
      return second;
    },
  ]) {
    const f = fixture();
    f.fence.acknowledge(ack);
    const parentId = arrange(f);
    expect(() => f.root({}, { parentId })).toThrow();
    expect(f.bind).not.toHaveBeenCalled();
    expect(f.lifetime.signal.aborted).toBe(true);
  }
});

it.each([
  "shell",
  "read_file",
  "mcp__other__foo",
  "home_read",
  "destination_edit",
  "create_thread",
])("rejects forbidden tool %s", (name) => {
  const f = fixture();
  f.fence.acknowledge(ack);
  f.user();
  f.root();
  expect(() => f.announce(name)).toThrow();
  expect(f.lifetime.signal.aborted).toBe(true);
  expect(f.dispatch).not.toHaveBeenCalled();
});

it("correlates declarations, permissions and callbacks and consumes the approval once", async () => {
  const f = fixture();
  f.prepare();
  expect(f.bind).toHaveBeenCalledWith(expect.anything(), {
    nativeThreadId: sessionId,
    nativeTurnId: interactionId,
  });
  await f.fence.invoke(toolName, args, ctx);
  expect(f.fence.permission({ ...request, managedApprovalRequired: true }, { sessionId })).toEqual({
    kind: "reject",
  });
  expect(f.fence.permission(request, { sessionId: randomUUID() })).toEqual({ kind: "reject" });
  expect(await f.fence.permission({ ...request, toolCallId: "foreign" }, { sessionId })).toEqual({
    kind: "reject",
  });
  expect(f.fence.permission({ ...request, args: {} }, { sessionId })).toEqual({ kind: "reject" });
  expect(f.fence.permission(request, { sessionId })).toEqual({ kind: "approve-once" });
  for (const patch of [
    { toolCallId: "" },
    { toolCallId: "foreign" },
    { agentId: "child" },
    { sessionId: randomUUID() },
    { requestId: "" },
    { arguments: {} },
    { toolName: "shell" },
    { signal: AbortSignal.abort() },
  ])
    await f.fence.invoke(toolName, args, { ...ctx, ...patch });
  await f.fence.invoke(toolName, { ...args, threadId: "forged" }, ctx);
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await f.fence.invoke(toolName, args, ctx)).toBe("authorized");
  await f.fence.invoke(toolName, args, ctx);
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(() => f.announce()).toThrow();
});

it.each(["revoke", "rotation", "step end", "retire"])(
  "denies a late callback after %s",
  async (reason) => {
    const f = fixture();
    f.prepare();
    f.fence.permission(request, { sessionId });
    if (reason === "revoke") f.lifetime.abort();
    else if (reason === "rotation") f.rotate();
    else if (reason === "step end") f.observe("assistant.turn_end", { turnId: "0" });
    else f.fence.retire();
    await f.fence.invoke(toolName, args, ctx);
    expect(f.dispatch).not.toHaveBeenCalled();
  },
);

it.each(["before declaration", "before start", "retired", "changed arguments", "new step"])(
  "holds a racing permission without authorizing early: %s",
  async (mode) => {
    const f = fixture();
    f.fence.acknowledge(ack);
    f.user();
    f.root();
    if (mode === "before start") f.announce();
    const decision = f.fence.permission(
      mode === "changed arguments" ? { ...request, args: { destinationId: "different" } } : request,
      { sessionId },
    );
    expect(decision).toBeInstanceOf(Promise);
    await f.fence.invoke(toolName, args, ctx);
    expect(f.dispatch).not.toHaveBeenCalled();
    if (mode === "retired") f.fence.retire();
    else if (mode === "new step") f.observe("assistant.turn_end", { turnId: "0" });
    else {
      if (mode !== "before start") f.announce();
      f.start();
    }
    const approved = mode.startsWith("before");
    expect(await decision).toEqual({ kind: approved ? "approve-once" : "reject" });
    await f.fence.invoke(toolName, args, ctx);
    expect(f.dispatch).toHaveBeenCalledTimes(approved ? 1 : 0);
  },
);

it.each(["assistant.message", "tool.execution_start"])(
  "rejects a nested %s that still carries an untyped parentToolCallId",
  (type) => {
    const f = fixture();
    f.fence.acknowledge(ack);
    f.user();
    f.root();
    if (type === "assistant.message") {
      expect(() =>
        f.observe(type, {
          model,
          turnId: "0",
          interactionId,
          originatingMessageId: ack,
          parentToolCallId: "child",
          toolRequests: [{ toolCallId, name: toolName, arguments: args }],
        }),
      ).toThrow();
    } else {
      f.announce();
      expect(() =>
        f.observe(type, {
          toolCallId,
          toolName,
          turnId: "0",
          arguments: args,
          parentToolCallId: "child",
        }),
      ).toThrow();
    }
    expect(f.lifetime.signal.aborted).toBe(true);
    expect(f.dispatch).not.toHaveBeenCalled();
  },
);
