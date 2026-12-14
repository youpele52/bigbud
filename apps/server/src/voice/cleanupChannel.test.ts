import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serveCleanupChannel, type CleanupChannelHandlers } from "./cleanupChannel.ts";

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
  return { close, reply, send, socket };
}

afterEach(() => vi.useRealTimers());

describe("private voice cleanup channel dispatch", () => {
  it("returns no model destination when no qualified stateless adapter is configured", async () => {
    const requestCleanup = vi.fn();
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup,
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

  it("dispatches only bounded summary text and validates its plain-text result", async () => {
    const requestSummary = vi.fn(async () => "A short result.");
    const fixture = channelFixture({
      getDestination: async () => null,
      requestCleanup: vi.fn(),
      requestSummary,
    });
    const text = "x".repeat(32 * 1024);
    fixture.send({ requestId: "summary", operation: "summary", text, workspace: "/ignored" });
    await expect(fixture.reply()).resolves.toEqual({
      requestId: "summary",
      ok: true,
      value: "A short result.",
    });
    expect(requestSummary).toHaveBeenCalledWith(text, expect.any(AbortSignal));
    fixture.send({ requestId: "oversized", operation: "summary", text: `${text}x` });
    await expect(fixture.reply()).resolves.toMatchObject({ requestId: "oversized", ok: false });
    expect(requestSummary).toHaveBeenCalledOnce();
    fixture.close();
  });
});
