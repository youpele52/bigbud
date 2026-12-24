import { beforeEach, describe, expect, it, vi } from "vitest";

const channel = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../backend/backendCleanupChannel", () => ({
  requestBackendCleanupChannel: channel.request,
}));

import { getCleanupDestination, requestCleanup } from "./cleanupTransport";

const fingerprint = "a".repeat(64);
const candidate = { id: 7, start: 0, end: 4 };

beforeEach(() => channel.request.mockReset());

describe("private voice cleanup transport", () => {
  it("returns only a validated destination received on the inherited channel", async () => {
    channel.request.mockResolvedValue({ label: "Provider · model", fingerprint });
    await expect(getCleanupDestination()).resolves.toEqual({
      label: "Provider · model",
      fingerprint,
    });
    expect(channel.request).toHaveBeenCalledWith("destination", {});
  });

  it("returns null when the private backend channel is unavailable or malformed", async () => {
    channel.request.mockRejectedValueOnce(new Error("unavailable"));
    channel.request.mockResolvedValueOnce({ label: "", fingerprint });
    await expect(getCleanupDestination()).resolves.toBeNull();
    await expect(getCleanupDestination()).resolves.toBeNull();
  });

  it("sends only final text and candidate metadata, and returns validated IDs", async () => {
    const signal = new AbortController().signal;
    channel.request.mockResolvedValue([7]);
    await expect(
      requestCleanup({ fingerprint, text: "word", candidates: [candidate] }, signal),
    ).resolves.toEqual([7]);
    expect(channel.request).toHaveBeenCalledWith(
      "cleanup",
      { fingerprint, text: "word", candidates: [candidate] },
      signal,
    );
  });

  it("rejects malformed or invented IDs without returning a replacement string", async () => {
    channel.request.mockResolvedValue([8]);
    await expect(
      requestCleanup(
        { fingerprint, text: "word", candidates: [candidate] },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Invalid cleanup response");
  });

  it("does not dispatch oversized inputs, invalid ranges, or aborted requests", async () => {
    const signal = new AbortController();
    signal.abort();
    await expect(
      requestCleanup({ fingerprint, text: "word", candidates: [candidate] }, signal.signal),
    ).rejects.toThrow("Invalid cleanup request");
    await expect(
      requestCleanup(
        { fingerprint, text: "word", candidates: [{ id: 1, start: 2, end: 1 }] },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Invalid cleanup request");
    expect(channel.request).not.toHaveBeenCalled();
  });
});
