import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const facts = vi.hoisted(() => []);
const callbacks = vi.hoisted(() => ({
  exit: (child) => queueMicrotask(() => child.emit("exit", 0)),
}));
vi.mock("node:child_process", () => ({
  spawn() {
    const child = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), {
      end(input) {
        facts.push(JSON.parse(input));
        callbacks.exit(child);
      },
    });
    return child;
  },
}));

afterEach(() => {
  facts.length = 0;
  callbacks.exit = (child) => queueMicrotask(() => child.emit("exit", 0));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ["ses_root", null, 2],
  ["ses_child", "ses_root", 0],
  ["", null, 0],
])(
  "binds the private requested root, never the first sibling or a child (%s)",
  async (root, parentID, count) => {
    vi.stubGlobal("__BIGBUD_HELPER__", "/fixture/helper");
    for (const key of ["TOKEN", "PANE", "LAUNCH", "CALLBACK_SOCKET"])
      vi.stubEnv(`BIGBUD_TERMINAL_HOOK_${key}`, "fixture");
    vi.stubEnv("BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION", root);
    const { default: plugin } =
      await import("../../../../../crates/bigbud-remote-agent/src/terminal_hook_opencode_plugin.js");
    const session = { get: vi.fn(async () => ({ id: root, parentID })) };
    const dispose = await plugin.setup({
      session,
      event: {
        async *subscribe() {
          for (const sessionID of ["ses_other", root])
            yield { type: "session.status", properties: { sessionID, status: { type: "busy" } } };
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(facts).toHaveLength(count);
    expect(facts.every((fact) => fact.sessionID === root)).toBe(true);
    expect(session.get).toHaveBeenCalledTimes(root ? 1 : 0);
    dispose?.();
  },
);

it.each(["session.status", "session.execution.started"])(
  "maps the installed OpenCode 2.x %s turn start and completion",
  async (startType) => {
    vi.stubGlobal("__BIGBUD_HELPER__", "/fixture/helper");
    for (const key of ["TOKEN", "PANE", "LAUNCH", "CALLBACK_SOCKET"])
      vi.stubEnv(`BIGBUD_TERMINAL_HOOK_${key}`, "fixture");
    const root = "ses_root";
    vi.stubEnv("BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION", root);
    const { default: plugin } =
      await import("../../../../../crates/bigbud-remote-agent/src/terminal_hook_opencode_plugin.js");
    const session = { get: vi.fn(async () => ({ id: root, parentID: undefined })) };
    const events =
      startType === "session.status"
        ? [
            { type: startType, properties: { sessionID: root, status: { type: "busy" } } },
            { type: "session.status", properties: { sessionID: root, status: { type: "idle" } } },
          ]
        : [
            { type: startType, data: { sessionID: root } },
            { type: "session.execution.succeeded", data: { sessionID: root } },
          ];
    const dispose = await plugin.setup({
      session,
      event: {
        async *subscribe() {
          yield* events;
        },
      },
    });
    await vi.waitFor(() => expect(facts).toHaveLength(3));
    expect(facts).toEqual([
      { type: "bind", sessionID: root },
      { type: "session.status", sessionID: root, statusType: "busy" },
      { type: "session.status", sessionID: root, statusType: "idle" },
    ]);
    expect(session.get).toHaveBeenCalledTimes(1);
    dispose?.();
  },
);

it("coalesces mixed status and execution aliases within one turn", async () => {
  vi.stubGlobal("__BIGBUD_HELPER__", "/fixture/helper");
  for (const key of ["TOKEN", "PANE", "LAUNCH", "CALLBACK_SOCKET"])
    vi.stubEnv(`BIGBUD_TERMINAL_HOOK_${key}`, "fixture");
  const root = "ses_root";
  vi.stubEnv("BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION", root);
  const { default: plugin } =
    await import("../../../../../crates/bigbud-remote-agent/src/terminal_hook_opencode_plugin.js");
  const session = { get: vi.fn(async () => ({ id: root, parentID: undefined })) };
  const dispose = await plugin.setup({
    session,
    event: {
      async *subscribe() {
        yield { type: "session.status", properties: { sessionID: root, status: { type: "busy" } } };
        yield { type: "session.execution.started", data: { sessionID: root } };
        yield { type: "session.status", properties: { sessionID: root, status: { type: "idle" } } };
        yield { type: "session.execution.succeeded", data: { sessionID: root } };
      },
    },
  });
  await vi.waitFor(() => expect(facts).toHaveLength(3));
  expect(facts).toEqual([
    { type: "bind", sessionID: root },
    { type: "session.status", sessionID: root, statusType: "busy" },
    { type: "session.status", sessionID: root, statusType: "idle" },
  ]);
  expect(session.get).toHaveBeenCalledTimes(1);
  dispose?.();
});

it.each([false, true])(
  "drains queued completion on shutdown, with a bounded wait (stuck=%s)",
  async (stuck) => {
    vi.stubGlobal("__BIGBUD_HELPER__", "/fixture/helper");
    for (const key of ["TOKEN", "PANE", "LAUNCH", "CALLBACK_SOCKET"])
      vi.stubEnv(`BIGBUD_TERMINAL_HOOK_${key}`, "fixture");
    const root = "ses_root";
    vi.stubEnv("BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION", root);
    let first;
    const kill = vi.fn();
    callbacks.exit = (child) => {
      if (!first) {
        first = child;
        child.kill = kill;
      } else queueMicrotask(() => child.emit("exit", 0));
    };
    const { default: plugin } =
      await import("../../../../../crates/bigbud-remote-agent/src/terminal_hook_opencode_plugin.js");
    const dispose = await plugin.setup({
      session: { get: async () => ({ id: root }) },
      event: {
        async *subscribe() {
          yield { type: "session.execution.started", data: { sessionID: root } };
          yield { type: "session.execution.succeeded", data: { sessionID: root } };
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(facts.map((f) => f.type)).toEqual(["bind"]);
    vi.useFakeTimers();
    const drained = dispose();
    expect(drained).toBeInstanceOf(Promise);
    if (stuck) await vi.advanceTimersByTimeAsync(1000);
    else first.emit("exit", 0);
    await drained;
    expect(kill).toHaveBeenCalledTimes(stuck ? 1 : 0);
    expect(facts.map((f) => f.statusType ?? f.type)).toEqual(
      stuck ? ["bind"] : ["bind", "busy", "idle"],
    );
  },
);

it.each(["session.execution.failed", "session.execution.interrupted"])(
  "keeps OpenCode %s terminal outcomes explicit",
  async (eventType) => {
    vi.stubGlobal("__BIGBUD_HELPER__", "/fixture/helper");
    for (const key of ["TOKEN", "PANE", "LAUNCH", "CALLBACK_SOCKET"])
      vi.stubEnv(`BIGBUD_TERMINAL_HOOK_${key}`, "fixture");
    const root = "ses_root";
    vi.stubEnv("BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION", root);
    const { default: plugin } =
      await import("../../../../../crates/bigbud-remote-agent/src/terminal_hook_opencode_plugin.js");
    const session = { get: vi.fn(async () => ({ id: root, parentID: undefined })) };
    const dispose = await plugin.setup({
      session,
      event: {
        async *subscribe() {
          yield { type: eventType, data: { sessionID: root } };
        },
      },
    });
    await vi.waitFor(() => expect(facts).toHaveLength(2));
    expect(facts[0]).toEqual({ type: "bind", sessionID: root });
    expect(facts[1]).toMatchObject({
      type: "session.error",
      sessionID: root,
      ...(eventType === "session.execution.interrupted"
        ? { errorName: "MessageAbortedError" }
        : {}),
    });
    dispose?.();
  },
);
