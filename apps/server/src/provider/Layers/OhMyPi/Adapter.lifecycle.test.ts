import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ThreadId, TurnId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { providerSubagentTaskId } from "../../providerSubagents.ts";
import * as cli from "./Cli.ts";
import { makeOhMyPiAdapter } from "./Adapter.ts";
import { openSession, type Session } from "./Adapter.lifecycle.ts";
import { approvalMode } from "./Adapter.session.ts";
import type { OhMyPiFrame, OhMyPiProcessOptions } from "./RpcProcess.ts";

const threadId = ThreadId.make("omp-test");
const input = {
  threadId,
  runtimeMode: "full-access" as const,
  sessionEpoch: 3,
  providerModeSelection: { permissions: { option: "native" } },
};
let dir: string;
const sessions: Session[] = [];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "omp-adapter-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const session of sessions.splice(0)) await session.close();
  await rm(dir, { recursive: true, force: true });
});

async function fixture(resumeCursor?: unknown, id = threadId) {
  const events: ProviderRuntimeEvent[] = [];
  const commands: OhMyPiFrame[] = [];
  const send = vi.fn();
  const close = vi.fn();
  let options!: OhMyPiProcessOptions;
  const frame = (frame: OhMyPiFrame) => options.onFrame(frame, send);
  let sessionFile = "";
  let prompt: () => Promise<unknown> = vi.fn().mockResolvedValue(undefined);
  let cancelled = false;
  let settled = true;
  let plan = false;
  let model = { id: "initial", provider: "account" };
  let level = "low";
  const session = await openSession(
    {
      ...input,
      threadId: id,
      resumeCursor,
      cwd: dir,
      modelSelection: { provider: "ohMyPi", model: "default" },
    },
    { stateDir: dir, attachmentsDir: dir, host: "127.0.0.1", port: 4444 },
    "omp",
    new AbortController().signal,
    (event) => events.push(event),
    () => {},
    async (opts) => {
      options = opts;
      sessionFile = path.join(
        opts.args[opts.args.indexOf("--session-dir") + 1]!,
        "transcript.jsonl",
      );
      return {
        send,
        close,
        async request(command) {
          commands.push(command);
          switch (command.type) {
            case "get_state":
              return {
                sessionFile,
                sessionId: "native",
                model,
                isSettled: settled,
                planModeEnabled: plan,
                thinkingLevel: level,
                thinkingLevels: ["low", "high"],
              };
            case "set_subagent_subscription":
              return { level: command.level };
            case "set_host_tools":
              return { toolNames: (command.tools as { name: string }[]).map((t) => t.name) };
            case "get_subagents":
              return {
                subagents: [
                  { id: "owned", status: "running" },
                  { id: "sibling", status: "running" },
                ],
              };
            case "cancel_subagent":
              return { cancelled };
            case "get_session_lease":
              return { held: [], unknown: [] };
            case "switch_session":
              return { cancelled: false };
            case "get_messages_page":
              return { messages: [{ role: "user" }], totalMessages: 1 };
            case "set_model":
              model = { id: String(command.modelId), provider: String(command.provider) };
              return;
            case "set_thinking_level":
              level = String(command.level);
              return;
            case "prompt":
              if (command.message === "/plan on") {
                plan = true;
                return { agentInvoked: false };
              }
              return prompt();
            default:
              return;
          }
        },
      };
    },
  );
  sessions.push(session);
  return {
    session,
    frame,
    events,
    commands,
    options,
    send,
    close,
    sessionFile,
    setPrompt: (fn: typeof prompt) => {
      prompt = fn;
    },
    allowCancel: () => {
      cancelled = true;
    },
    busy: () => {
      settled = false;
    },
  };
}

function sessionTestLayer(enabled: boolean) {
  return Layer.merge(
    ServerSettingsService.layerTest({
      providers: { ohMyPi: { enabled, binaryPath: "fixture-omp" } },
    }),
    ServerConfig.layerTest(dir, dir),
  ).pipe(Layer.provide(NodeServices.layer));
}

describe("oh-my-pi adapter", () => {
  it("gates production sessions before opening an unsupported binary", async () => {
    const version = vi.spyOn(cli, "getOhMyPiVersion").mockResolvedValue("19.8.8");
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* makeOhMyPiAdapter();
        return yield* Effect.flip(adapter.startSession(input));
      }).pipe(Effect.scoped, Effect.provide(sessionTestLayer(true))),
    );
    expect(version).toHaveBeenCalledWith("fixture-omp");
    expect(result.message).toContain("stable version 19.8.9 or later");
  });
  it("never launches a disabled provider", async () => {
    const spawn = vi.fn();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* makeOhMyPiAdapter(spawn);
        return yield* Effect.flip(adapter.startSession(input));
      }).pipe(Effect.scoped, Effect.provide(sessionTestLayer(false))),
    );
    expect(result.message).toContain("disabled");
    expect(spawn).not.toHaveBeenCalled();
  });
  it("keeps native permissions distinct from inherited access", () => {
    expect(approvalMode(input)).toBeUndefined();
    expect(approvalMode({ runtimeMode: "full-access" })).toBe("yolo");
    expect(approvalMode({ ...input, runtimeMode: "approval-required" })).toBe("always-ask");
    expect(approvalMode({ runtimeMode: "auto-accept-edits" })).toBe("write");
    expect(() =>
      approvalMode({
        runtimeMode: "approval-required",
        providerModeSelection: { permissions: { option: "yolo" } },
      }),
    ).toThrow();
  });
  it("subscribes and registers before prompt; correlates yield and settlement exactly once", async () => {
    const { session, options, commands, events, frame } = await fixture();
    expect(options.args).not.toContain("--approval-mode");
    expect(commands.map((c) => c.type)).toContain("set_host_tools");
    expect(commands).toContainEqual({ type: "set_subagent_subscription", level: "events" });
    expect(commands.some((c) => c.type === "set_model")).toBe(false);
    const { turnId } = await session.send({
      threadId,
      input: "go",
      interactionMode: "plan",
      modelSelection: {
        provider: "ohMyPi",
        model: "initial",
        subProviderID: "other",
        options: { thinkingLevel: "high" },
      },
    });
    expect(commands.at(-1)).toMatchObject({ type: "prompt", id: turnId, message: "go" });
    expect(session.snapshot().resumeCursor).toMatchObject({ subProviderID: "other" });
    frame({ type: "prompt_result", id: "stale", status: "error", sessionSettled: true });
    frame({ type: "prompt_result", id: turnId, status: "completed", sessionSettled: false });
    frame({ type: "agent_end" });
    expect(session.snapshot().status).toBe("running");
    await expect(session.send({ threadId, input: "again" })).rejects.toThrow("busy");
    frame({ type: "session_settled" });
    frame({ type: "session_settled" });
    expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
      { turnId, sessionEpoch: 3, payload: { state: "completed" } },
    ]);
  });
  it("accepts terminal frames before admission, local commands and interruption before admission", async () => {
    const { session, frame, setPrompt, commands, events } = await fixture();
    setPrompt(async () => {
      const id = commands.at(-1)?.id;
      await session.controller.interrupt();
      frame({ type: "prompt_result", id, status: "aborted", sessionSettled: true });
    });
    await session.send({ threadId, input: "go" });
    setPrompt(async () => ({ agentInvoked: false }));
    await session.send({ threadId, input: "/compact" });
    await expect(session.send({ threadId, input: "/session delete" })).rejects.toThrow();
    expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
      { payload: { state: "interrupted" } },
      { payload: { state: "completed" } },
    ]);
  });
  it("requires live ownership and a positive worker cancellation", async () => {
    const { session, commands, allowCancel, frame, events } = await fixture();
    expect(events.filter((e) => e.type === "task.updated")).toMatchObject([
      { payload: { nativeId: "owned", status: "inProgress" } },
      { payload: { nativeId: "sibling", status: "inProgress" } },
    ]);
    await expect(session.stopWorker("foreign")).rejects.toThrow();
    await expect(session.stopWorker("owned")).rejects.toThrow("rejected");
    allowCancel();
    const stopping = session.stopWorker("owned");
    await vi.waitFor(() => expect(commands.at(-1)?.type).toBe("cancel_subagent"));
    expect(events.filter((e) => e.type === "task.updated")).toHaveLength(2);
    frame({ type: "subagent_lifecycle", payload: { id: "owned", status: "pausing" } });
    frame({
      type: "subagent_lifecycle",
      payload: { agent: "review", id: "owned", status: "aborted" },
    });
    frame({
      type: "subagent_progress",
      payload: { id: "sibling", progress: { stage: "still running" } },
    });
    await stopping;
    expect(events.filter((e) => e.type === "task.updated").slice(-2)).toMatchObject([
      {
        payload: {
          taskId: providerSubagentTaskId("ohMyPi", threadId, "native", "owned"),
          nativeId: "owned",
          status: "stopped",
        },
      },
      { payload: { nativeId: "sibling", status: "inProgress" } },
    ]);
    expect(commands.filter((c) => c.type === "cancel_subagent")).toEqual(
      Array(2).fill({ type: "cancel_subagent", subagentId: "owned" }),
    );
  });
  it("rejects stale controls, exits once, suppresses late frames and isolates sessions", async () => {
    const { session, events, options, frame, commands } = await fixture();
    const other = await fixture(undefined, ThreadId.make("other"));
    await expect(session.send({ threadId, input: "go", sessionEpoch: 2 })).rejects.toThrow();
    await session.send({ threadId, input: "go" });
    await expect(session.controller.interrupt(TurnId.make("old"))).rejects.toThrow();
    expect(commands.some((c) => c.type === "abort")).toBe(false);
    options.onExit(1, null);
    options.onExit(1, null);
    const size = events.length;
    frame({ type: "session_settled" });
    frame({ type: "extension_ui_request", id: "old", method: "input" });
    expect(events).toHaveLength(size);
    expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
      { payload: { state: "failed" } },
    ]);
    expect(other.session.snapshot().status).toBe("ready");
  });
  it("reopens only the exact persisted file and checks history", async () => {
    const { session, sessionFile } = await fixture();
    const cursor = session.snapshot().resumeCursor;
    await session.close();
    await expect(fixture(cursor)).rejects.toThrow();
    await writeFile(sessionFile, "history");
    const resumed = await fixture(cursor);
    expect(resumed.commands).toContainEqual({ type: "switch_session", sessionPath: sessionFile });
    expect((await resumed.session.read()).turns).toHaveLength(1);
  });
  it("cancels unsupported forms and never selects a persistent grant", async () => {
    const { session, send, frame } = await fixture();
    await session.send({ threadId, input: "question" });
    frame({ type: "extension_ui_request", id: "form", method: "form", html: "<form>" });
    expect(send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "form",
      cancelled: true,
    });
    frame({
      type: "extension_ui_request",
      id: "tool",
      method: "select",
      approval: true,
      toolCallId: "edit",
      options: ["Always", "Approve Once", "Deny"],
    });
    session.dialogs.resolve("tool", "accept");
    expect(send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "tool",
      value: "Approve Once",
    });
    expect(() => session.dialogs.resolve("tool", "accept")).toThrow();
    frame({ type: "extension_ui_request", id: "confirm", method: "confirm", title: "Proceed?" });
    expect(() => session.dialogs.resolve("confirm", "accept")).toThrow();
    session.dialogs.resolve("confirm", undefined, { answer: "No" });
    expect(send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "confirm",
      confirmed: false,
    });
  });
  it("never replays an ambiguous prompt failure", async () => {
    const { session, setPrompt, commands, events, close } = await fixture();
    setPrompt(vi.fn().mockRejectedValue(new Error("lost admission")));
    await expect(session.send({ threadId, input: "once" })).rejects.toMatchObject({
      failureClass: "unsafe-to-replay",
    });
    expect(commands.filter((c) => c.type === "prompt")).toHaveLength(1);
    expect(close).toHaveBeenCalledOnce();
    expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
      { payload: { state: "failed" } },
    ]);
  });
  it("allows targeted steering and keeps yielded work busy until idle", async () => {
    const { session, frame, commands, busy } = await fixture();
    vi.useFakeTimers();
    const { turnId } = await session.send({ threadId, input: "go" });
    await session.controller.steer("also review", turnId);
    expect(commands.at(-1)).toMatchObject({ type: "steer", message: "also review" });
    busy();
    frame({ type: "prompt_result", id: turnId, status: "completed", sessionSettled: false });
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.snapshot().status).toBe("running");
    frame({ type: "session_settled" });
    expect(session.snapshot().status).toBe("ready");
  });
  it("fails closed on a missing result only after confirmed idleness", async () => {
    const { session, events } = await fixture();
    vi.useFakeTimers();
    await session.send({ threadId, input: "go" });
    await vi.advanceTimersByTimeAsync(15000);
    expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
      { payload: { state: "failed" } },
    ]);
  });
});
