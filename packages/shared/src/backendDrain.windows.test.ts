import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  listenBackendDrainLoopback,
  readBackendDrainEndpoint,
  requestBackendDrainLoopback,
  windowsBackendDrainEnabled,
  writeBackendDrainEndpoint,
} from "./backendDrain.windows";

// Transport-level checks run on any OS: the Windows path is loopback TCP plus HMAC, so the
// framing, authentication and endpoint file are exercised here. Native Windows is unverified.
const token = "c".repeat(64);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function listen(handle: (payload: unknown) => Promise<unknown>) {
  const listener = await listenBackendDrainLoopback({
    token,
    maxClients: 4,
    connectionLifetimeMs: 5_000,
    handle,
  });
  cleanups.push(listener.close);
  return listener;
}

describe("Windows backend drain loopback transport", () => {
  it("is gated off unless BIGBUD_WINDOWS_BACKEND_DRAIN=1", () => {
    expect(windowsBackendDrainEnabled({})).toBe(false);
    expect(windowsBackendDrainEnabled({ BIGBUD_WINDOWS_BACKEND_DRAIN: "true" })).toBe(false);
    expect(windowsBackendDrainEnabled({ BIGBUD_WINDOWS_BACKEND_DRAIN: "1" })).toBe(true);
  });

  it("delivers an authenticated request and returns the authenticated result", async () => {
    const seen: unknown[] = [];
    const { port } = await listen(async (payload) => {
      seen.push(payload);
      return { v: 1, ok: true, status: "drained" };
    });
    await expect(
      requestBackendDrainLoopback({ port, token, request: { method: "drain" }, timeoutMs: 5_000 }),
    ).resolves.toEqual({ v: 1, ok: true, status: "drained" });
    expect(seen).toEqual([{ method: "drain" }]);
  });

  it("never reaches the handler with the wrong token", async () => {
    let calls = 0;
    const { port } = await listen(async () => {
      calls += 1;
      return "unexpected";
    });
    await expect(
      requestBackendDrainLoopback({
        port,
        token: "d".repeat(64),
        request: { method: "drain" },
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it("refuses a malformed token at listen time", async () => {
    await expect(
      listenBackendDrainLoopback({
        token: "short",
        maxClients: 1,
        connectionLifetimeMs: 1_000,
        handle: async () => null,
      }),
    ).rejects.toThrow(/malformed/);
  });

  it("publishes the endpoint atomically and treats malformed endpoints as absent", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-drain-win-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    expect(await readBackendDrainEndpoint(directory)).toBeUndefined();
    await writeBackendDrainEndpoint(directory, 43_210);
    expect(await readBackendDrainEndpoint(directory)).toBe(43_210);
    for (const raw of ['{"v":2,"port":1}', '{"v":1,"port":70000}', "not json"]) {
      await writeFile(join(directory, "backend-drain.endpoint"), raw);
      expect(await readBackendDrainEndpoint(directory)).toBeUndefined();
    }
  });
});
