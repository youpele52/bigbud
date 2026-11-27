import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestBackendDrainControl } from "@bigbud/shared/backendDrain.client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BACKEND_DRAIN_ADMISSION_MS,
  BACKEND_DRAIN_CONNECTION_LIFETIME_MS,
  BACKEND_DRAIN_MAX_WAIT_MS,
} from "./backendDrain.protocol.ts";
import { startBackendDrainControlServer } from "./backendDrain.server.ts";

// Regression: the Unix socket used to destroy every connection after admission + 5 s (7 s),
// cutting a UI-consent answer that arrives later even though the request may wait 25 s.
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("backend drain connection lifetime", () => {
  it("covers admission plus the longest consent wait on every transport", () => {
    expect(BACKEND_DRAIN_CONNECTION_LIFETIME_MS).toBe(
      BACKEND_DRAIN_ADMISSION_MS + BACKEND_DRAIN_MAX_WAIT_MS + 5_000,
    );
  });

  it.skipIf(process.platform === "win32")(
    "keeps the Unix connection open for a consent answer after 8 s",
    async () => {
      // Short root: Unix socket paths are limited to ~104 bytes on macOS.
      const stateDir = await mkdtemp(join(tmpdir(), "bb-life-"));
      cleanups.push(() => rm(stateDir, { recursive: true, force: true }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let entered!: () => void;
      const handlerEntered = new Promise<void>((resolve) => (entered = resolve));
      const server = await startBackendDrainControlServer({
        stateDir,
        token: "f".repeat(64),
        handle: () => {
          entered();
          // The user answers the consent dialog 8 s later.
          return new Promise((resolve) =>
            setTimeout(() => resolve({ v: 1, ok: true, status: "drained" }), 8_000),
          );
        },
      });
      cleanups.push(server.close);
      const response = requestBackendDrainControl({
        stateDir,
        artifactId: "bigbud-server@0.5.0",
        consent: "ui",
        waitMs: BACKEND_DRAIN_MAX_WAIT_MS,
      });
      await handlerEntered;
      await vi.advanceTimersByTimeAsync(8_000);
      await expect(response).resolves.toEqual({ v: 1, ok: true, status: "drained" });
    },
  );
});
