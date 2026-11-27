import { describe, expect, it } from "vitest";

import { sshConnectionCheck, sshConnectionToastKey } from "./sshConnectionState.logic";

const event = (phase: string, extra: Record<string, unknown> = {}) =>
  ({ executionTargetId: "ssh:box", phase, updatedAt: "2026-11-27T00:00:00Z", ...extra }) as never;

describe("per-host SSH connection status", () => {
  it("maps each server state onto the one remote access status", () => {
    expect(sshConnectionCheck(event("connected"))).toMatchObject({
      check: { status: "verified" },
      verified: true,
    });
    expect(sshConnectionCheck(event("reconnecting", { attempt: 2 })).check.message).toBe(
      "Reconnecting… (attempt 2 of 3)",
    );
    expect(sshConnectionCheck(event("heartbeatMissed", { missedHeartbeats: 3 }))).toMatchObject({
      check: { status: "checking" },
      verified: undefined,
    });
    expect(sshConnectionCheck(event("needsCredential")).check.status).toBe("auth_required");
    const down = sshConnectionCheck(event("disconnected", { reason: "transportLost" }));
    expect(down.check).toMatchObject({ status: "error" });
    expect(down.check.message).toContain("Reconnect to continue.");
    expect(down.check.message).not.toMatch(/transportLost|ssh:/u);
  });

  it("toasts once per host and reason, and never for the user's own Disconnect", () => {
    expect(sshConnectionToastKey(event("connecting"))).toBeNull();
    expect(
      sshConnectionToastKey(event("disconnected", { reason: "targetDisconnected" })),
    ).toBeNull();
    expect(sshConnectionToastKey(event("disconnected", { reason: "transportLost" }))).toBe(
      "ssh:box|disconnected|transportLost",
    );
  });
});
