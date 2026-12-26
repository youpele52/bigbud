import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachBackendCleanupChannel,
  cleanupFailureReason,
  detachBackendCleanupChannel,
  requestBackendCleanupChannel,
} from "./backendCleanupChannel";

function fakeChildPipe() {
  return new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      const request = JSON.parse(String(chunk)) as { requestId: string; operation: string };
      if (!["cleanup", "summary"].includes(request.operation)) {
        callback(new Error("Unexpected fake operation"));
        return;
      }
      const value = request.operation === "summary" ? "A concise recap." : [3];
      this.push(`${JSON.stringify({ requestId: request.requestId, ok: true, value })}\n`);
      callback();
    },
  });
}

afterEach(() => detachBackendCleanupChannel());

describe("backend cleanup inherited channel", () => {
  it("correlates a bounded private request with its child reply", async () => {
    const childPipe = fakeChildPipe();
    const detach = attachBackendCleanupChannel(childPipe);
    await expect(requestBackendCleanupChannel("cleanup", { text: "final" })).resolves.toEqual([3]);
    detach();
    childPipe.destroy();
  });

  it("rejects requests when the locally owned child channel is detached", async () => {
    const childPipe = fakeChildPipe();
    attachBackendCleanupChannel(childPipe);
    const pending = requestBackendCleanupChannel("destination", {});
    detachBackendCleanupChannel();
    await expect(pending).rejects.toThrow("Private cleanup channel unavailable");
    childPipe.destroy();
  });

  it("rejects oversized replies before JSON parsing", async () => {
    const childPipe = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    attachBackendCleanupChannel(childPipe);
    const pending = requestBackendCleanupChannel("destination", {});
    childPipe.push(
      `${JSON.stringify({ requestId: "large", ok: true, value: "x".repeat(4_100) })}\n`,
    );
    await expect(pending).rejects.toThrow("Private cleanup channel unavailable");
    childPipe.destroy();
  });

  it("cancels a request when its owner aborts", async () => {
    const childPipe = fakeChildPipe();
    attachBackendCleanupChannel(childPipe);
    const controller = new AbortController();
    const pending = requestBackendCleanupChannel("cleanup", {}, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Private cleanup request cancelled");
    childPipe.destroy();
  });

  it("keeps only the closed no-model reason from a refused operation", async () => {
    const childPipe = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const { requestId, reason } = JSON.parse(String(chunk));
        this.push(`${JSON.stringify({ requestId, ok: false, reason })}\n`);
        callback();
      },
    });
    attachBackendCleanupChannel(childPipe);
    const refused = (reason: unknown) =>
      requestBackendCleanupChannel("summary", { reason }).catch(cleanupFailureReason);
    await expect(refused("no-model")).resolves.toBe("no-model");
    await expect(refused("/private/provider/body")).resolves.toBeUndefined();
    childPipe.destroy();
  });
});
