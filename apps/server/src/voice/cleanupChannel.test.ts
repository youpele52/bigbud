import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serveCleanupChannel, type CleanupChannelHandlers } from "./cleanupChannel.ts";
import { NoTextGenerationModelError } from "./summary.ts";

function channelFixture(handlers: CleanupChannelHandlers) {
  const replies: string[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      replies.push(String(chunk));
      callback();
    },
  });
  const close = serveCleanupChannel(socket as never, handlers);
  const send = (value: unknown) => socket.push(`${JSON.stringify(value)}\n`);
  const reply = async () => {
    await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0));
    return JSON.parse(replies.shift()!) as Record<string, unknown>;
  };
  const register = async () => {
    const binding = "a".repeat(64);
    send({ operation: "summary-begin", requestId: "begin", binding });
    return { binding, ticket: (await reply()).value };
  };
  return { close, reply, send, socket, register };
}

afterEach(() => vi.useRealTimers());

describe("private voice cleanup channel dispatch", () => {
  it("returns no model destination when no qualified stateless adapter is configured", async () => {
    const requestCleanup = vi.fn();
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup,
      summaryEpoch: () => 0,
      requestSummary: vi.fn(),
    });
    fixture.send({ requestId: "dest", operation: "destination" });
    await expect(fixture.reply()).resolves.toEqual({
      requestId: "dest",
      ok: true,
      value: null,
    });
    expect(requestCleanup).not.toHaveBeenCalled();
    fixture.close();
  });

  it("passes only bounded final text and candidate metadata to the injected adapter", async () => {
    const requestCleanup = vi.fn(async () => [4]);
    const fixture = channelFixture({
      getDestination: async () => ({ label: "test", fingerprint: "a".repeat(64) }),
      requestCleanup,
      summaryEpoch: () => 0,
      requestSummary: vi.fn(),
    });
    fixture.send({
      requestId: "cleanup",
      operation: "cleanup",
      fingerprint: "a".repeat(64),
      text: "hello",
      candidates: [{ id: 4, start: 0, end: 2 }],
      audio: "must not be forwarded",
      workspace: "/must/not/be/forwarded",
    });
    await expect(fixture.reply()).resolves.toEqual({
      requestId: "cleanup",
      ok: true,
      value: [4],
    });
    expect(requestCleanup).toHaveBeenCalledWith(
      {
        fingerprint: "a".repeat(64),
        text: "hello",
        candidates: [{ id: 4, start: 0, end: 2 }],
      },
      expect.any(AbortSignal),
    );
    fixture.close();
  });

  it("rejects malformed candidate byte ranges before adapter dispatch", async () => {
    const requestCleanup = vi.fn();
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup,
      summaryEpoch: () => 0,
      requestSummary: vi.fn(),
    });
    fixture.send({
      requestId: "invalid",
      operation: "cleanup",
      fingerprint: "a".repeat(64),
      text: "é",
      candidates: [{ id: 1, start: 1, end: 2 }],
    });
    await expect(fixture.reply()).resolves.toMatchObject({ requestId: "invalid", ok: false });
    expect(requestCleanup).not.toHaveBeenCalled();
    fixture.close();
  });

  it("cancels in-flight cleanup when the owning desktop pipe closes", async () => {
    let captured: AbortSignal | undefined;
    const requestCleanup = vi.fn(
      (_input: unknown, signal: AbortSignal) =>
        new Promise<number[]>((resolve) => {
          captured = signal;
          signal.addEventListener("abort", () => resolve([]), { once: true });
        }),
    );
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup,
      summaryEpoch: () => 0,
      requestSummary: vi.fn(),
    });
    fixture.send({
      requestId: "in-flight",
      operation: "cleanup",
      fingerprint: "a".repeat(64),
      text: "hello",
      candidates: [{ id: 1, start: 0, end: 2 }],
    });
    await vi.waitFor(() => expect(captured).toBeInstanceOf(AbortSignal));
    fixture.close();
    expect(captured?.aborted).toBe(true);
  });

  it("does not let delayed registration replace a newer ticket", async () => {
    const selected = { label: "test", fingerprint: "b".repeat(64) };
    let finish!: (value: typeof selected) => void;
    const delayed = new Promise<typeof selected>((resolve) => {
      finish = resolve;
    });
    const getDestination = vi
      .fn(async (_signal?: AbortSignal) => selected)
      .mockReturnValueOnce(delayed);
    const fixture = channelFixture({
      getDestination,
      requestCleanup: vi.fn(),
      summaryEpoch: () => 0,
      requestSummary: async () => "Result.",
    });
    fixture.send({ operation: "summary-begin", requestId: "old", binding: "a".repeat(64) });
    const lease = await fixture.register();
    expect(getDestination.mock.calls[0]![0]?.aborted).toBe(true);
    finish(selected);
    expect(await fixture.reply()).toEqual({ requestId: "old", ok: false });
    fixture.send({ operation: "summary", requestId: "new", text: "reply", ...lease });
    expect(await fixture.reply()).toMatchObject({ requestId: "new", ok: true });
    fixture.close();
  });
  it("binds fallback approval at registration, even when the local provider is offline", async () => {
    const requestSummary = vi.fn(async () => "Done.");
    const fixture = channelFixture({
      getDestination: async () => {
        throw new Error("offline");
      },
      requestCleanup: vi.fn(),
      summaryEpoch: () => 1,
      requestSummary,
    });
    const fallback = { threadId: "thread", turnId: "turn", sessionEpoch: 5 };
    const begin = { operation: "summary-begin", requestId: "begin", binding: "b".repeat(64) };
    for (const invalid of [undefined, true, { ...fallback, sessionEpoch: -1 }]) {
      fixture.send({ ...begin, fallback: invalid });
      expect(await fixture.reply()).toMatchObject({ ok: false });
    }
    fixture.send({ ...begin, fallback });
    const { value: ticket } = await fixture.reply();
    const frame = {
      operation: "summary",
      requestId: "request",
      binding: begin.binding,
      ticket,
      text: "The original answer.",
      fallback: { ...fallback, turnId: "replacement" },
    };
    fixture.send(frame);
    expect(await fixture.reply()).toMatchObject({ ok: true, value: "Done." });
    expect(requestSummary).toHaveBeenCalledWith(
      frame.text,
      expect.any(AbortSignal),
      null,
      fallback,
    );
    fixture.send(frame);
    expect(await fixture.reply()).toMatchObject({ ok: false });
    expect(requestSummary).toHaveBeenCalledOnce();
    fixture.close();
  });
  it("dispatches only bounded summary text and validates its plain-text result", async () => {
    const requestSummary = vi.fn(async () => "A short result.");
    const fixture = channelFixture({
      getDestination: async () => ({ label: "test", fingerprint: "b".repeat(64) }),
      requestCleanup: vi.fn(),
      summaryEpoch: () => 0,
      requestSummary,
    });
    const text = "x".repeat(32 * 1024);
    fixture.send({
      ...(await fixture.register()),
      requestId: "summary",
      operation: "summary",
      text,
      workspace: "/ignored",
    });
    await expect(fixture.reply()).resolves.toEqual({
      requestId: "summary",
      ok: true,
      value: "A short result.",
    });
    expect(requestSummary).toHaveBeenCalledWith(
      text,
      expect.any(AbortSignal),
      "b".repeat(64),
      undefined,
    );
    fixture.send({
      ...(await fixture.register()),
      requestId: "oversized",
      operation: "summary",
      text: `${text}x`,
    });
    await expect(fixture.reply()).resolves.toMatchObject({ requestId: "oversized", ok: false });
    expect(requestSummary).toHaveBeenCalledOnce();
    fixture.close();
  });
  it("rejects missing, mismatched, stale and already consumed summary tickets", async () => {
    let epoch = 0;
    const requestSummary = vi.fn(async () => "Result.");
    const fixture = channelFixture({
      getDestination: async () => ({ label: "test", fingerprint: "b".repeat(64) }),
      requestCleanup: vi.fn(),
      requestSummary,
      summaryEpoch: () => epoch,
    });
    const attempt = async (lease: object, ok = false) => {
      fixture.send({ requestId: "attempt", operation: "summary", text: "reply", ...lease });
      await expect(fixture.reply()).resolves.toMatchObject({ ok });
    };
    await attempt({});
    const stale = await fixture.register();
    await attempt({ ...stale, binding: "b".repeat(64) });
    epoch++;
    await attempt(stale);
    const live = await fixture.register();
    await attempt(live, true);
    await attempt(live);
    expect(requestSummary).toHaveBeenCalledOnce();
    fixture.close();
  });
  it("holds one summary slot through cancellation and drops a late adapter result", async () => {
    let finish!: (value: string) => void;
    const requestSummary = vi.fn(
      (_text: string, _signal: AbortSignal) =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const fixture = channelFixture({
      getDestination: async () => ({ label: "test", fingerprint: "b".repeat(64) }),
      requestCleanup: vi.fn(),
      summaryEpoch: () => 0,
      requestSummary,
    });
    fixture.send({
      ...(await fixture.register()),
      requestId: "first",
      operation: "summary",
      text: "reply",
    });
    fixture.send({ requestId: "stop", operation: "cancel", targetRequestId: "first" });
    fixture.send({
      ...(await fixture.register()),
      requestId: "second",
      operation: "summary",
      text: "reply",
    });
    await expect(fixture.reply()).resolves.toEqual({ requestId: "second", ok: false });
    expect(requestSummary).toHaveBeenCalledOnce();
    expect(requestSummary.mock.calls[0]![1].aborted).toBe(true);
    finish("Too late");
    await expect(fixture.reply()).resolves.toEqual({ requestId: "first", ok: false });
    fixture.close();
  });
  it("forwards only the closed no-model reason for refused summaries", async () => {
    const requestSummary = vi.fn<CleanupChannelHandlers["requestSummary"]>(async () => {
      throw new NoTextGenerationModelError();
    });
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup: vi.fn(),
      summaryEpoch: () => 1,
      requestSummary,
    });
    const begin = { operation: "summary-begin", requestId: "begin", binding: "c".repeat(64) };
    fixture.send(begin);
    await expect(fixture.reply()).resolves.toEqual({
      requestId: "begin",
      ok: false,
      reason: "no-model",
    });
    const fallback = { threadId: "thread", turnId: "turn", sessionEpoch: 5 };
    const summarize = async (requestId: string) => {
      fixture.send({ ...begin, fallback });
      const { value: ticket } = await fixture.reply();
      fixture.send({ operation: "summary", requestId, binding: begin.binding, ticket, text: "A." });
      return fixture.reply();
    };
    await expect(summarize("route")).resolves.toEqual({
      requestId: "route",
      ok: false,
      reason: "no-model",
    });
    requestSummary.mockRejectedValueOnce(new Error("provider body /private/path"));
    await expect(summarize("other")).resolves.toEqual({ requestId: "other", ok: false });
    fixture.close();
  });
  it("keeps failed probes and stale settings generic", async () => {
    let epoch = 1;
    const fixture = channelFixture({
      getDestination: async () => {
        throw new Error("Ollama stopped");
      },
      requestCleanup: vi.fn(),
      summaryEpoch: () => epoch,
      requestSummary: async () => {
        epoch++;
        throw new NoTextGenerationModelError();
      },
    });
    const begin = { operation: "summary-begin", requestId: "begin", binding: "d".repeat(64) };
    fixture.send(begin);
    await expect(fixture.reply()).resolves.toEqual({ requestId: "begin", ok: false });
    fixture.send({ ...begin, fallback: { threadId: "thread", turnId: "turn", sessionEpoch: 1 } });
    const { value: ticket } = await fixture.reply();
    fixture.send({
      operation: "summary",
      requestId: "s",
      binding: begin.binding,
      ticket,
      text: "A.",
    });
    await expect(fixture.reply()).resolves.toEqual({ requestId: "s", ok: false });
    fixture.close();
  });
});
