import { describe, expect, it } from "vitest";

import type { RemoteBackendDetails } from "@bigbud/contracts/server/remoteBackendManagement.ts";

import {
  canStopRemoteBackend,
  remoteBackendCheckDescription,
  remoteBackendDetailsLine,
  remoteBackendStopFailureToast,
  remoteBackendStopToast,
} from "./RemoteBackendManage.logic";

const details = (overrides: Partial<RemoteBackendDetails> = {}): RemoteBackendDetails => ({
  profileId: "rb-1",
  label: "me@box",
  executionTargetId: "ssh:host=box&user=me&transport=agent",
  host: { host: "box", user: "me" },
  version: "0.4.1",
  bootEnabled: false,
  installedAt: "2026-11-17T00:00:00.000Z",
  runState: "unknown",
  ...overrides,
});

describe("remote backend management copy", () => {
  it("summarises version, state and boot on one line", () => {
    expect(remoteBackendDetailsLine(details())).toBe(
      "v0.4.1 · Status not checked · Doesn't start at boot",
    );
    expect(
      remoteBackendDetailsLine(details({ runState: "unknown", checkedAt: "2026-11-27T00:00:00Z" })),
    ).toBe("v0.4.1 · Status unknown · Doesn't start at boot");
    expect(remoteBackendDetailsLine(details({ runState: "running", bootEnabled: true }))).toBe(
      "v0.4.1 · Running · Starts when the server boots",
    );
  });

  it("describes the last check or why it failed", () => {
    const now = Date.parse("2026-11-27T00:05:00Z");
    expect(remoteBackendCheckDescription(null, now)).toBe(
      "Checks over SSH whether bigbud is running on this server.",
    );
    expect(
      remoteBackendCheckDescription(details({ checkedAt: "2026-11-27T00:00:00Z" }), now),
    ).toContain("Last checked 5 min ago.");
    expect(
      remoteBackendCheckDescription(
        details({
          checkedAt: "2026-11-27T00:05:00Z",
          checkMessage: "The host could not be checked.",
        }),
        now,
      ),
    ).toContain("Last check failed: The host could not be checked.");
  });

  it("offers Stop unless the backend is known stopped or gone", () => {
    expect(canStopRemoteBackend(null)).toBe(true);
    expect(canStopRemoteBackend(details({ runState: "running" }))).toBe(true);
    expect(canStopRemoteBackend(details({ runState: "stopped" }))).toBe(false);
    expect(canStopRemoteBackend(details({ runState: "not-installed" }))).toBe(false);
  });

  it("gives stop outcomes the right severity", () => {
    expect(remoteBackendStopToast("box", { profileId: "rb-1", runState: "stopped" }).type).toBe(
      "success",
    );
    expect(remoteBackendStopToast("box", { profileId: "rb-1", runState: "unknown" }).type).toBe(
      "warning",
    );
    expect(remoteBackendStopFailureToast("box", { code: "not-installed", message: "x" })).toEqual({
      type: "warning",
      title: "No remote backend on box",
      description: "x",
    });
    expect(remoteBackendStopFailureToast("box", new Error("")).type).toBe("error");
  });
});
