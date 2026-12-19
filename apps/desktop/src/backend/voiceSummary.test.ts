import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  backendCleanupGeneration,
  attachBackendCleanupChannel,
  detachBackendCleanupChannel,
} from "./backendCleanupChannel";
import { beginVoiceSummary, requestVoiceSummary } from "./voiceSummary";

const lease = () => ({
  generation: backendCleanupGeneration(),
  binding: "a".repeat(64),
  ticket: crypto.randomUUID(),
});
afterEach(() => detachBackendCleanupChannel());

describe("private voice summary operation", () => {
  it("returns only the bounded response from its inherited local backend channel", async () => {
    const pipe = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const request = JSON.parse(String(chunk)) as { requestId: string; operation: string };
        expect(request.operation).toBe("summary");
        expect(request).toMatchObject({
          binding: "a".repeat(64),
          ticket: expect.any(String),
          text: "The assistant reply.",
        });
        this.push(
          `${JSON.stringify({ requestId: request.requestId, ok: true, value: "A concise recap." })}\n`,
        );
        callback();
      },
    });
    attachBackendCleanupChannel(pipe);
    await expect(
      requestVoiceSummary("The assistant reply.", new AbortController().signal, lease()),
    ).resolves.toBe("A concise recap.");
    await expect(
      requestVoiceSummary("x".repeat(32 * 1024 + 1), new AbortController().signal, lease()),
    ).rejects.toThrow();
    pipe.destroy();
  });
  it("rejects overlap and ignores a late cancelled reply before a split UTF-8 response", async () => {
    const ids: string[] = [];
    const pipe = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const frame = JSON.parse(String(chunk));
        if (frame.operation === "summary") ids.push(frame.requestId);
        callback();
      },
    });
    attachBackendCleanupChannel(pipe);
    const owner = new AbortController();
    const first = requestVoiceSummary("first", owner.signal, lease());
    await expect(requestVoiceSummary("overlap", owner.signal, lease())).rejects.toThrow();
    owner.abort();
    await expect(first).rejects.toThrow();
    const next = requestVoiceSummary("second", new AbortController().signal, lease());
    expect(ids).toHaveLength(2);
    const data = Buffer.from(
      ids
        .map(
          (requestId, i) =>
            JSON.stringify({ requestId, ok: true, value: i ? "Résumé" : "late" }) + "\n",
        )
        .join(""),
    );
    const split = data.indexOf("é") + 1;
    pipe.push(data.subarray(0, split));
    pipe.push(data.subarray(split));
    await expect(next).resolves.toBe("Résumé");
    pipe.destroy();
  });
});

it("does not release text to a replacement backend even with a valid ticket", async () => {
  const frames: unknown[] = [];
  const makePipe = () =>
    new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const request = JSON.parse(String(chunk));
        frames.push(request);
        this.push(
          `${JSON.stringify({ requestId: request.requestId, ok: true, value: crypto.randomUUID() })}\n`,
        );
        callback();
      },
    });
  attachBackendCleanupChannel(makePipe());
  const signal = new AbortController().signal;
  const registered = await beginVoiceSummary("synthetic-turn", "job", signal);
  expect(registered).not.toBeNull();
  attachBackendCleanupChannel(makePipe());
  await expect(requestVoiceSummary("private reply", signal, registered!)).rejects.toThrow();
  expect(frames).toEqual([
    {
      operation: "summary-begin",
      requestId: expect.any(String),
      binding: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  ]);
});
