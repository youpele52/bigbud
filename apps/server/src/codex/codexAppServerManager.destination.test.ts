import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { afterEach, expect, it, vi } from "vitest";
import { createCodexThreadOrchestrationDynamicToolHandler } from "../orchestration-tools/codexThreadDynamicTools.ts";
import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../orchestration-tools/codexThreadDynamicTools.specs.ts";
import { createCodexDestinationAdmission } from "./codexAppServerManager.destination.ts";
import { handleServerNotification } from "./codexAppServerManager.handlers.notification.ts";
import { handleServerRequest } from "./codexAppServerManager.handlers.ts";
import { asThreadId, createSendTurnHarness } from "./codexAppServerManager.test.helpers.ts";
import { closeCodexTransport } from "./codexAppServerManager.transport.ts";
import type { CodexSessionContext } from "./codexAppServerManager.types.ts";

const isolatedSessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("./codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("./codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => isolatedSessions.get(epoch),
}));
const threadId = asThreadId("thread_1");
const native = { threadId: "native", turnId: "turn_1" };
const args = { destinationId: "file" };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(epoch = 1) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-boundary-")));
  roots.push(root);
  const home = join(root, "home");
  const outside = join(root, "outside");
  mkdirSync(home);
  mkdirSync(outside);
  const file = join(outside, "target");
  writeFileSync(file, "original");
  const { manager, context: base, sendRequest, updateSession } = createSendTurnHarness();
  updateSession.mockRestore();
  const context = base as unknown as CodexSessionContext;
  Object.assign(context.session, {
    sessionEpoch: epoch,
    runtimeMode: "approval-required",
    cwd: home,
    resumeCursor: { threadId: native.threadId },
  });
  Object.assign(context, { child: { stdin: new PassThrough() }, pending: new Map() });
  isolatedSessions.set(epoch, context);
  const issue = (turn = "A") =>
    createCodexDestinationAdmission({
      backendId: "backend",
      threadId,
      sessionEpoch: epoch,
      orchestrationTurnId: turn,
      grantRevision: 1,
    });
  const admission = issue();
  const owner = vi.fn<CodexDestinationDispatcher>(async (authority, call) => {
    if (authority !== admission || call.arguments.destinationId !== "file")
      throw new Error("Unapproved file");
    if (call.tool === "destination_edit") {
      if (readFileSync(file, "utf8") !== call.arguments.expected) throw new Error("Conflict");
      writeFileSync(file, call.arguments.replacement!);
    }
    const text =
      call.tool === "destination_metadata"
        ? String(statSync(file).size)
        : readFileSync(file, "utf8");
    return { success: true, contentItems: [{ type: "inputText", text }] };
  });
  context.dynamicToolCallHandler = createCodexThreadOrchestrationDynamicToolHandler(
    threadId,
    undefined,
    owner,
  );
  const start = (destinationAdmission = admission) =>
    manager.sendTurn({ threadId, input: "inspect", destinationAdmission });
  const emitEvent = vi.fn();
  const call = async (overrides: Record<string, unknown> = {}, current = true) => {
    const writeMessage = vi.fn();
    handleServerRequest(
      context,
      {
        method: "item/tool/call",
        id: 1,
        params: {
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool: "destination_read",
          arguments: args,
          ...native,
          ...overrides,
        },
      },
      { writeMessage, emitEvent, isCurrent: () => current },
    );
    await setImmediate();
    return writeMessage.mock.calls[0]?.[1];
  };
  return {
    manager,
    context,
    sendRequest,
    admission,
    issue,
    owner,
    start,
    call,
    emitEvent,
    home,
    outside,
    file,
  };
}

it("mediates metadata, exact reads and conditional edits without leaking authority or adding roots", async () => {
  const f = fixture();
  await f.start();
  expect(f.admission.native).toEqual({
    nativeThreadId: native.threadId,
    nativeTurnId: native.turnId,
  });
  expect(f.sendRequest.mock.calls[0]?.[2]).toMatchObject({
    approvalPolicy: "untrusted",
    sandboxPolicy: { type: "readOnly" },
  });
  expect(JSON.stringify(f.sendRequest.mock.calls[0]?.[2])).not.toContain(f.outside);
  expect((await f.call({ tool: "destination_metadata" })).result.contentItems[0].text).toBe("8");
  expect((await f.call()).result.contentItems[0].text).toBe("original");
  const edit = {
    tool: "destination_edit",
    arguments: { ...args, expected: "original", replacement: "updated" },
  };
  expect((await f.call(edit)).result.success).toBe(true);
  expect((await f.call(edit)).error.message).toBe("Conflict");
  expect((await f.call({ arguments: { destinationId: "sibling" } })).error).toBeDefined();
  expect(readFileSync(f.file, "utf8")).toBe("updated");
  for (const wire of [f.emitEvent.mock.calls, f.sendRequest.mock.calls[0]?.[2]])
    expect(JSON.stringify(wire)).not.toContain("grantRevision");
});

it("rejects pre-ack, inferred, missing, foreign, forged and unsupported calls before owner dispatch", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<unknown>();
  f.sendRequest.mockReturnValueOnce(pending.promise);
  const started = f.start();
  expect((await f.call()).error).toBeDefined();
  pending.resolve({ turn: { id: native.turnId } });
  await started;
  f.context.collabReceiverTurns.set("child", TurnId.make(native.turnId));
  for (const bad of [
    { turnId: undefined },
    { threadId: undefined },
    { threadId: "child" },
    { threadId: "foreign" },
    { turnId: undefined, turn: { id: native.turnId } },
    { turnId: "foreign" },
    { arguments: { ...args, destinationAdmission: f.admission, turnId: native.turnId } },
    { tool: "destination_command" },
    { namespace: "foreign" },
  ])
    expect((await f.call(bad)).error).toBeDefined();
  expect(f.owner).not.toHaveBeenCalled();
});

it("keeps production dispatch disabled even for a matched admission", async () => {
  const f = fixture();
  await f.start();
  f.context.dynamicToolCallHandler = createCodexThreadOrchestrationDynamicToolHandler(threadId);
  expect((await f.call()).error.message).toMatch(/unavailable/);
});

it.each(["completed", "conflicting start", "interrupted before ack"])(
  "does not resurrect authority on late acknowledgement: %s",
  async (scenario) => {
    const f = fixture();
    const pending = Promise.withResolvers<unknown>();
    f.sendRequest.mockReturnValueOnce(pending.promise);
    const started = f.start();
    if (scenario === "interrupted before ack") await f.manager.interruptTurn(threadId);
    if (scenario === "conflicting start")
      handleServerNotification(
        f.context,
        {
          method: "turn/started",
          params: { threadId: native.threadId, turn: { id: "foreign" } },
        },
        { emitEvent: vi.fn(), updateSession: vi.fn() },
      );
    pending.resolve({
      turn: { id: native.turnId, status: scenario === "completed" ? "completed" : "inProgress" },
    });
    await started;
    expect(f.admission.signal.aborted).toBe(true);
    expect((await f.call()).error).toBeDefined();
    expect(f.owner).not.toHaveBeenCalled();
  },
);

it("rejects A during B, a stale process, and expansion via steering", async () => {
  const f = fixture();
  await f.start();
  const second = f.issue("B");
  const steer = {
    threadId,
    input: "expand",
    expectedTurnId: TurnId.make(native.turnId),
    clientUserMessageId: "m",
    destinationAdmission: second,
  };
  await expect(f.manager.steerTurn(steer)).rejects.toThrow(/fresh/);
  f.sendRequest.mockResolvedValueOnce({ turn: { id: "turn_2" } });
  await f.start(second);
  expect(f.admission.signal.aborted).toBe(true);
  await expect(f.start()).rejects.toThrow(/unavailable/);
  expect((await f.call()).error).toBeDefined();
  const restarted = fixture(2);
  await expect(restarted.start(f.issue())).rejects.toThrow(/unavailable/);
  await restarted.start();
  await f.call({ turnId: "turn_2" }, false);
  expect(f.owner).not.toHaveBeenCalled();
  expect(restarted.owner).not.toHaveBeenCalled();
});

it.each(["turn/completed", "turn/aborted", "interrupt", "close", "revoke", "ordinary turn"])(
  "retires the binding on %s",
  async (method) => {
    const f = fixture();
    await f.start();
    if (method === "interrupt") await f.manager.interruptTurn(threadId);
    else if (method === "close") closeCodexTransport(f.context, new Error("closed"));
    else if (method === "revoke") f.admission.revoke();
    else if (method === "ordinary turn") await f.manager.sendTurn({ threadId, input: "ordinary" });
    else
      handleServerNotification(
        f.context,
        { method, params: { threadId: native.threadId, turn: { id: native.turnId } } },
        { emitEvent: vi.fn(), updateSession: vi.fn() },
      );
    expect(f.admission.signal.aborted).toBe(true);
    expect((await f.call()).error).toBeDefined();
    expect(f.owner).not.toHaveBeenCalled();
  },
);

it("leaves full access untouched and refuses remote and unauthenticated admissions", async () => {
  for (const patch of [
    { runtimeMode: "full-access" },
    { providerRuntimeExecutionTargetId: "remote" },
    { workspaceExecutionTargetId: "remote" },
  ]) {
    const f = fixture();
    Object.assign(f.context.session, patch);
    await expect(f.start()).rejects.toThrow(/unavailable/);
    expect(f.context.session).toMatchObject(patch);
    expect(f.sendRequest).not.toHaveBeenCalled();
  }
  const f = fixture();
  await expect(f.start({ ...f.admission })).rejects.toThrow(/unavailable/);
  f.sendRequest.mockRejectedValueOnce(new Error("failed"));
  await expect(f.start()).rejects.toThrow("failed");
  expect(f.admission.signal.aborted).toBe(true);
});
