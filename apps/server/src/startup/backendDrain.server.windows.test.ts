import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestBackendDrainControl } from "@bigbud/shared/backendDrain.client";
import { afterEach, describe, expect, it } from "vitest";

import type { BackendDrainRequest } from "./backendDrain.protocol.ts";
import { startBackendDrainControlServer } from "./backendDrain.server.ts";

// Injected `win32` on macOS/Linux: the Windows drain path (loopback + HMAC) runs for real here,
// but it has never run on native Windows; that remains a W6 verification item.
const token = "e".repeat(64);
const gate = { BIGBUD_WINDOWS_BACKEND_DRAIN: "1" };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function stateDirectory() {
  const stateDir = await mkdtemp(join(tmpdir(), "bb-drain-win-"));
  cleanups.push(() => rm(stateDir, { recursive: true, force: true }));
  return stateDir;
}

describe("Windows backend drain control (injected platform)", () => {
  it("stays off without the gate", async () => {
    const stateDir = await stateDirectory();
    await expect(
      startBackendDrainControlServer({
        stateDir,
        token,
        platform: "win32",
        env: {},
        handle: async () => ({ v: 1, ok: true, status: "drained" }),
      }),
    ).rejects.toThrow(/BIGBUD_WINDOWS_BACKEND_DRAIN=1/);
  });

  it("serves the same validated request as the Unix socket and cleans up on close", async () => {
    const stateDir = await stateDirectory();
    const seen: BackendDrainRequest[] = [];
    const server = await startBackendDrainControlServer({
      stateDir,
      token,
      platform: "win32",
      env: gate,
      handle: async (request) => {
        seen.push(request);
        return { v: 1, ok: true, status: "drained" };
      },
    });
    const response = await requestBackendDrainControl({
      stateDir,
      artifactId: "bigbud-server@0.5.0",
      consent: "ui",
      waitMs: 1_000,
      trigger: "desktop-updater",
      platform: "win32",
    });
    expect(response).toEqual({ v: 1, ok: true, status: "drained" });
    expect(seen).toEqual([
      {
        v: 1,
        token,
        method: "drain",
        artifactId: "bigbud-server@0.5.0",
        consent: "ui",
        waitMs: 1_000,
        trigger: "desktop-updater",
      },
    ]);
    await server.close();
    const control = join(stateDir, "control");
    await expect(stat(join(control, "backend-drain.endpoint"))).rejects.toThrow();
    await expect(stat(join(control, "backend-drain.token"))).rejects.toThrow();
    await expect(
      requestBackendDrainControl({
        stateDir,
        artifactId: "bigbud-server@0.5.0",
        consent: "ui",
        platform: "win32",
      }),
    ).rejects.toThrow();
  });

  it("answers invalid requests with the shared parser's refusal", async () => {
    const stateDir = await stateDirectory();
    let calls = 0;
    const server = await startBackendDrainControlServer({
      stateDir,
      token,
      platform: "win32",
      env: gate,
      handle: async () => {
        calls += 1;
        return { v: 1, ok: true, status: "drained" };
      },
    });
    cleanups.push(server.close);
    await expect(
      requestBackendDrainControl({
        stateDir,
        artifactId: "bigbud-server@0.5.0",
        consent: "bogus" as never,
        platform: "win32",
      }),
    ).resolves.toEqual({
      v: 1,
      ok: false,
      error: { code: "invalid-request", message: "Request fields are invalid." },
    });
    expect(calls).toBe(0);
  });
});
