import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { attachBackendCleanupChannel, detachBackendCleanupChannel } from "./backendCleanupChannel";
import { requestVoiceSummary } from "./voiceSummary";

afterEach(() => detachBackendCleanupChannel());

describe("private voice summary operation", () => {
  it("returns only the bounded response from its inherited local backend channel", async () => {
    const pipe = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const request = JSON.parse(String(chunk)) as { requestId: string; operation: string };
        expect(request.operation).toBe("summary");
        expect(request).toMatchObject({ text: "The assistant reply." });
        this.push(
          `${JSON.stringify({ requestId: request.requestId, ok: true, value: "A concise recap." })}\n`,
        );
        callback();
      },
    });
    attachBackendCleanupChannel(pipe);
    await expect(
      requestVoiceSummary("The assistant reply.", new AbortController().signal),
    ).resolves.toBe("A concise recap.");
    await expect(
      requestVoiceSummary("x".repeat(32 * 1024 + 1), new AbortController().signal),
    ).rejects.toThrow();
    pipe.destroy();
  });
});
