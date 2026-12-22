import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createOhMyPiOrchestrationBridge } from "./OhMyPiOrchestrationBridge.ts";
import { readThreadOrchestrationToolAuth } from "./ThreadOrchestrationToolAuth.ts";

const call = {
  type: "host_tool_call",
  id: "request",
  toolName: "create_thread",
  toolCallId: "native",
  arguments: {
    title: "Child",
    task: "Review",
    modelSelection: { provider: "ohMyPi", effort: "high" },
  },
};
afterEach(() => {
  vi.unstubAllGlobals();
});
async function setup(threadId = "parent") {
  const stateDir = await mkdtemp(join(tmpdir(), "omp-tools-"));
  const send = vi.fn();
  const input = { stateDir, threadId, host: undefined, port: 1234, send };
  const bridge = await createOhMyPiOrchestrationBridge(input);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, result: { status: "confirmation_required" } }));
  vi.stubGlobal("fetch", fetcher);
  return {
    input,
    bridge,
    send,
    fetcher,
    async [Symbol.asyncDispose]() {
      await bridge.cleanup();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}
it("registers unique non-reserved tools and keeps auth server-side across restarts", async () => {
  await using ctx = await setup();
  const { bridge, input, fetcher, send } = ctx;
  const auth = await readThreadOrchestrationToolAuth(input);
  const names = bridge.tools.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
  expect(names.some((n) => n.startsWith("mcp__"))).toBe(false);
  expect(names).toEqual(
    expect.arrayContaining([
      "create_thread",
      "list_available_models",
      "send_thread_message",
      "get_thread_status",
    ]),
  );
  expect(JSON.stringify(bridge.tools)).not.toContain(auth!.token);
  await bridge.handleFrame(call);
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe("http://127.0.0.1:1234/api/internal/thread-tools");
  expect(options?.headers).toMatchObject({ "x-bigbud-thread-tool-token": auth!.token });
  expect(JSON.parse(String(options?.body))).toMatchObject({
    ...call.arguments,
    action: "create_thread",
    invocationId: "native",
    sourceMessageId: expect.stringMatching(/^mcp-source:/),
  });
  expect(send.mock.calls.map(([f]) => [f.type, f.id])).toEqual([
    ["host_tool_update", "request"],
    ["host_tool_result", "request"],
  ]);
  expect(send.mock.calls[1]![0].result.content[0].text).toContain("confirmation_required");
  const replacement = await createOhMyPiOrchestrationBridge(input);
  await bridge.cleanup();
  expect((await readThreadOrchestrationToolAuth(input))?.token).not.toBe(auth!.token);
  await replacement.cleanup();
  expect(await readThreadOrchestrationToolAuth(input)).toBeNull();
});
it("preserves queued delivery and reports a scoped authorization failure as a tool error", async () => {
  await using ctx = await setup();
  ctx.fetcher.mockResolvedValueOnce(
    Response.json({ ok: false, message: "Denied" }, { status: 403 }),
  );
  const args = { threadId: "child", message: "Follow up", delivery: "queue" };
  await ctx.bridge.handleFrame({ ...call, toolName: "send_thread_message", arguments: args });
  expect(JSON.parse(String(ctx.fetcher.mock.calls[0]![1]?.body))).toEqual({
    action: "send_thread_message",
    invocationId: call.toolCallId,
    ...args,
  });
  expect(ctx.send).toHaveBeenLastCalledWith({
    type: "host_tool_result",
    id: call.id,
    isError: true,
    result: { content: [{ type: "text", text: "Denied" }] },
  });
});

it("rejects malformed, unregistered and spoofed calls before dispatch", async () => {
  await using ctx = await setup();
  for (const invalid of [
    { toolName: "mcp__create_thread" },
    { arguments: { title: 123 } },
    { arguments: { ...call.arguments, threadId: "other" } },
    { toolCallId: "" },
  ]) {
    await ctx.bridge.handleFrame({ ...call, ...invalid });
    expect(ctx.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "host_tool_result", id: call.id, isError: true }),
    );
  }
  expect(ctx.fetcher).not.toHaveBeenCalled();
});
it("aborts only the targeted call, drops duplicate and late responses, and closes outstanding requests", async () => {
  await using ctx = await setup();
  const { bridge, fetcher, send } = ctx;
  const signals: AbortSignal[] = [];
  fetcher.mockImplementation(
    async (_, options) =>
      new Promise((_, reject) => {
        const signal = options!.signal!;
        signals.push(signal);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const first = bridge.handleFrame(call);
  const second = bridge.handleFrame({ ...call, id: "second", toolCallId: "two" });
  await bridge.handleFrame(call);
  await bridge.handleFrame({ type: "host_tool_cancel", id: "cancel", targetId: "request" });
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  await bridge.cleanup();
  await Promise.all([first, second]);
  await bridge.handleFrame(call);
  expect(send).toHaveBeenCalledTimes(2);
});

it("registers the shared browser, desktop, resources and host tools without shadowing native names", async () => {
  await using ctx = await setup();
  const names = ctx.bridge.tools.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "bigbud_browser",
      "bigbud_computer_use",
      "get_system_resources",
      "configure_system_resource_rules",
      "remote_agent_status",
      "remote_agent_install",
      "delegate_to_host",
      "peer_dispatch_status",
      "peer_dispatch_cancel",
    ]),
  );
  expect(names).not.toContain("browser");
  ctx.fetcher.mockResolvedValueOnce(
    Response.json({
      ok: true,
      result: { screenshot: { mimeType: "image/png", dataBase64: "aQ==" } },
    }),
  );
  await ctx.bridge.handleFrame({
    ...call,
    toolName: "bigbud_browser",
    arguments: { action: "navigate", url: "https://example.invalid" },
  });
  expect(JSON.parse(String(ctx.fetcher.mock.calls[0]![1]?.body))).toEqual({
    action: "browser",
    browserAction: { action: "navigate", url: "https://example.invalid" },
  });
  const result = ctx.send.mock.calls.at(-1)![0].result;
  expect(result.content[0].text).not.toContain("aQ==");
  expect(result.content[1]).toEqual({ type: "image", mimeType: "image/png", data: "aQ==" });
});
it("refuses peer requests even if injected into a background session", async () => {
  await using ctx = await setup("learning-test");
  expect(ctx.bridge.tools.some((t) => t.name === "peer_dispatch_status")).toBe(false);
  await ctx.bridge.handleFrame({
    ...call,
    toolName: "peer_dispatch_status",
    arguments: { dispatchId: "test" },
  });
  expect(ctx.fetcher).not.toHaveBeenCalled();
  expect(ctx.send).toHaveBeenLastCalledWith(expect.objectContaining({ isError: true }));
});
