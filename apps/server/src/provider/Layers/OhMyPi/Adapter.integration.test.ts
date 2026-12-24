import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerTurnText } from "../../../orchestration/Layers/ProviderCommandReactorSessionOps.context.ts";
import { mcpOutput, ohMyPiCommand, supportsBuiltin } from "./Adapter.commands.ts";
import { openSession, type Session } from "./Adapter.lifecycle.ts";
import { configure, getState, prepareSession } from "./Adapter.session.ts";
import * as remote from "./Remote.ts";
import type { OhMyPiProcessOptions } from "./RpcProcess.ts";

const threadId = ThreadId.make("omp-integration");
const cwd = "/srv/target/project";
const directory = "/home/remote/.bigbud-omp/thread";
const target = {
  threadId,
  cwd,
  executionTargetId: "ssh-1",
  runtimeMode: "approval-required" as const,
  sessionEpoch: 7,
};
const catalog = {
  commands: [
    { name: "usage", source: "builtin" },
    { name: "mcp", source: "builtin", subcommands: [{ name: "list" }, { name: "disable" }] },
  ],
};
let session: Session | undefined;
let root: string | undefined;
afterEach(async () => {
  await session?.close();
  session = undefined;
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
  vi.restoreAllMocks();
});
async function fixture(fault?: "stale" | "lost" | "catalog", termination?: Promise<void>) {
  root = await mkdtemp(join(tmpdir(), "omp-lease-"));
  const events: ProviderRuntimeEvent[] = [];
  const handle = { cwd, start: vi.fn() };
  const prepare = vi
    .spyOn(remote, "prepareRemoteOhMyPi")
    .mockResolvedValue({ directory, remote: handle });
  const prompts: string[] = [];
  const spawn = vi.fn(async (options: OhMyPiProcessOptions) => {
    const send = vi.fn();
    return {
      send,
      close: vi.fn(() => termination),
      async request(command: { type: string; [key: string]: unknown }) {
        switch (command.type) {
          case "get_state":
            return {
              sessionFile: `${directory}/one.jsonl`,
              sessionId: "one",
              model: { id: "model", provider: "account" },
              isSettled: true,
            };
          case "set_subagent_subscription":
            return { level: command.level };
          case "set_host_tools":
            return { toolNames: (command.tools as { name: string }[]).map((t) => t.name) };
          case "get_subagents":
            return { subagents: [] };
          case "get_available_commands":
            if (fault === "stale")
              options.onFrame(
                { type: "command_output", text: 'Server "demo" disabled (project config).' },
                send,
              );
            if (fault === "catalog") return { commands: [] };
            return catalog;
          case "prompt": {
            prompts.push(String(command.message));
            if (command.message === "/usage") {
              options.onFrame(
                { type: "command_output", text: "Usage: 42 tokens\ntoken=private" },
                send,
              );
              return { agentInvoked: false };
            }
            if (fault === "lost") throw new Error("lost ack");
            if (fault === "stale") return { agentInvoked: false };
            options.onFrame(
              {
                type: "command_output",
                text:
                  command.message === "/mcp list"
                    ? "demo | http | enabled | https://example.invalid/private [project]"
                    : 'Server "demo" disabled (project config).',
              },
              send,
            );
            return { agentInvoked: false };
          }
          default:
            return {};
        }
      },
    };
  });
  session = await openSession(
    target,
    { stateDir: root, attachmentsDir: root, host: "127.0.0.1", port: 4444 },
    "not-a-local-binary",
    new AbortController().signal,
    (e) => events.push(e),
    () => {},
    spawn,
  );
  return { events, session, prepare, spawn, handle, prompts };
}

describe("oh-my-pi remote session ownership", () => {
  it("routes only to the probed owner and binds the cursor to the original host", async () => {
    const { session, prepare, spawn, handle } = await fixture();
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId,
        executionTargetId: "ssh-1",
        sessionEpoch: 7,
        cwd,
        access: "always-ask",
      }),
    );
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cwd, remote: handle, args: [] }));
    const resumeCursor = session.snapshot().resumeCursor;
    expect(resumeCursor).toMatchObject({
      executionTargetId: "ssh-1",
      sessionFile: `${directory}/one.jsonl`,
    });
    await prepareSession({ ...target, resumeCursor }, "/unused");
    expect(prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionFile: `${directory}/one.jsonl` }),
    );
    for (const executionTargetId of ["ssh-2", "local"]) {
      await expect(
        prepareSession({ ...target, executionTargetId, resumeCursor }, "/unused"),
      ).rejects.toThrow(/host/);
    }
    expect(prepare).toHaveBeenCalledTimes(2);
  });
  it("rejects mixed targets, private sandbox and an unavailable owner without local fallback", async () => {
    const bind = vi.fn().mockRejectedValue(new Error("No owner"));
    await expect(
      prepareSession({ ...target, workspaceExecutionTargetId: "ssh-2" }, "/unused", bind),
    ).rejects.toThrow(/same host/);
    await expect(
      prepareSession({ ...target, sandboxMode: "read-only" }, "/unused", bind),
    ).rejects.toThrow(/isolated/);
    expect(bind).not.toHaveBeenCalled();
    await expect(prepareSession(target, "/unused", bind)).rejects.toThrow("No owner");
  });
});

describe("oh-my-pi MCP configuration commands", () => {
  it("only recognizes standalone commands from the original message", () => {
    expect(providerTurnText("ohMyPi", "/mcp", true, null, "telemetry", "expanded")).toBe(
      "/mcp list",
    );
    expect(providerTurnText("pi", "/mcp", true, null, "telemetry", "expanded")).toContain(
      "telemetry",
    );
    expect(
      providerTurnText("ohMyPi", "hello", true, null, "telemetry", "/mcp disable other"),
    ).not.toBe("/mcp disable other");
    expect(providerTurnText("ohMyPi", "/mcp", false, "workspace", null, "expanded")).toBeNull();
    for (const unsafe of [
      "/mcp disable bigbud_orchestration",
      "/mcp add a -- x",
      "/mcp reload",
      "/mcp enable a\n/quit",
      "/mcp enable --name",
    ]) {
      expect(ohMyPiCommand(unsafe)).toBeUndefined();
      expect(providerTurnText("ohMyPi", unsafe, true, null, null, "expanded")).toBeNull();
    }
    expect(
      supportsBuiltin({ commands: [{ ...catalog.commands[1], source: "extension" }] }, "/mcp list"),
    ).toBe(false);
    expect(mcpOutput("/mcp list", "unstructured secret")).toBeUndefined();
  });
  it("displays only safe configuration fields, not server locations or invented health", async () => {
    const { session, events } = await fixture();
    await session.send({ threadId, input: "/mcp list" });
    await vi.waitFor(() => expect(events.some((e) => e.type === "turn.completed")).toBe(true));
    expect(JSON.stringify(events)).toContain("demo: enabled (project)");
    expect(JSON.stringify(events)).not.toContain("example.invalid");
  });
  it.each(["accept", "decline"] as const)(
    "requires one-shot approval before changing configuration: %s",
    async (decision) => {
      const { session, events, prompts } = await fixture();
      await session.send({ threadId, input: "/mcp disable demo" });
      const request = events.find((e) => e.type === "request.opened");
      expect(prompts).toEqual([]);
      session.dialogs.resolve(request!.requestId!, decision);
      await vi.waitFor(() => expect(events.some((e) => e.type === "turn.completed")).toBe(true));
      expect(prompts).toEqual(decision === "accept" ? ["/mcp disable demo"] : []);
      expect(() => session.dialogs.resolve(request!.requestId!, "accept")).toThrow(/Stale/);
    },
  );
});

it.each(["lost", "stale", "catalog"] as const)(
  "keeps MCP preflight separate from dispatch: %s",
  async (fault) => {
    const { session, events, prompts, spawn } = await fixture(fault);
    await session.send({ threadId, input: "/mcp disable demo" });
    const request = events.find((e) => e.type === "request.opened")!;
    spawn.mock.calls[0]![0].onFrame(
      { type: "extension_ui_request", method: "cancel", targetId: request.requestId },
      vi.fn(),
    );
    session.dialogs.resolve(request.requestId!, "accept");
    await vi.waitFor(() =>
      expect(events.filter((e) => e.type === "turn.completed")).toMatchObject([
        { payload: { state: "failed" } },
      ]),
    );
    expect(prompts).toEqual(fault === "catalog" ? [] : ["/mcp disable demo"]);
    expect(events.filter((e) => e.type === "session.exited")).toHaveLength(
      fault === "catalog" ? 0 : 1,
    );
    expect(
      events.filter((e) => e.type === "session.state.changed" && e.payload.state === "ready"),
    ).toHaveLength(fault === "catalog" ? 2 : 1);
  },
);

it("publishes one redacted informational answer before completing, without sending the preamble", async () => {
  const { session, events, prompts } = await fixture();
  const input = providerTurnText("ohMyPi", "/usage", true, null, "telemetry", "expanded")!;
  await session.send({ threadId, input });
  await vi.waitFor(() => expect(events.some((e) => e.type === "turn.completed")).toBe(true));
  expect(prompts).toEqual(["/usage"]);
  const visible = events.filter((e) => e.type === "item.completed" || e.type === "turn.completed");
  expect(visible).toMatchObject([
    { type: "item.completed", payload: { detail: "Usage: 42 tokens\ntoken=[redacted]" } },
    { type: "turn.completed", payload: { state: "completed" } },
  ]);
});
it("does not leak /help into a model prompt when absent from the builtin list", async () => {
  const { session, events, prompts } = await fixture();
  await session.send({ threadId, input: "/help" });
  await vi.waitFor(() => expect(events.some((e) => e.type === "turn.completed")).toBe(true));
  expect(prompts).toEqual([]);
});

it("restores the native model effort when a user clears an override", async () => {
  let level = "auto";
  const request = vi.fn(async (command: { type: string; [key: string]: unknown }) => {
    if (command.type === "set_thinking_level") level = String(command.level);
    return {
      sessionId: "s",
      sessionFile: "/test/session",
      model: { provider: "account", id: "model" },
      isSettled: true,
      configuredThinkingLevel: level,
      thinkingLevels: ["auto", "high", "max"],
    };
  });
  const model = { provider: "ohMyPi" as const, model: "model", subProviderID: "account" };
  let state = await configure(request, await getState(request), {
    ...model,
    options: { thinkingLevel: "max" },
  });
  expect(state).toMatchObject({ thinkingLevel: "max", effortBeforeOverride: "auto" });
  state = await configure(
    request,
    await getState(request),
    { ...model, options: { thinkingLevel: "high" } },
    undefined,
    state,
  );
  expect(state).toMatchObject({ thinkingLevel: "high", effortBeforeOverride: "auto" });
  state = await configure(request, await getState(request), model, undefined, state);
  expect(state.thinkingLevel).toBe("auto");
  expect(state.effortBeforeOverride).toBeUndefined();
});

it("invalidates an unanswered local approval on Stop before the next turn", async () => {
  const { session, events, prompts } = await fixture();
  const { turnId } = await session.send({ threadId, input: "/mcp disable demo" });
  const approval = events.find((e) => e.type === "request.opened")!;
  await session.controller.interrupt(turnId);
  expect(events.filter((e) => e.type === "request.resolved")).toMatchObject([
    { payload: { decision: "cancel" } },
  ]);
  await session.send({ threadId, input: "/mcp list" });
  expect(() => session.dialogs.resolve(approval.requestId!, "accept")).toThrow(/Stale/);
  await vi.waitFor(() => expect(prompts).toEqual(["/mcp list"]));
});

it("does not report a closing session ready or release it early", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { session } = await fixture(undefined, promise);
  const close = session.close();
  try {
    expect(session.closing).toBe(true);
    expect(session.snapshot().status).toBe("closed");
    expect(session.close()).toBe(close);
    await expect(session.send({ threadId, input: "late" })).rejects.toThrow(/closing/);
  } finally {
    resolve();
    await close;
  }
});
