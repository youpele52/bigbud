import { describe, expect, it } from "vitest";

import { resolveWorkspaceKind, resolveWorkspaceKindStatus } from "./workspaceKind";

describe("resolveWorkspaceKind", () => {
  it("treats a missing or local target as local", () => {
    expect(
      resolveWorkspaceKind({ workspaceExecutionTargetId: undefined, isBoundBackendWindow: false }),
    ).toBe("local");
    expect(
      resolveWorkspaceKind({ workspaceExecutionTargetId: "local", isBoundBackendWindow: false }),
    ).toBe("local");
  });
  it("treats an SSH target as remote", () => {
    expect(
      resolveWorkspaceKind({ workspaceExecutionTargetId: "ssh:host", isBoundBackendWindow: false }),
    ).toBe("remote");
  });
  it("treats every project of a bound window as remote-backend", () => {
    expect(
      resolveWorkspaceKind({ workspaceExecutionTargetId: "local", isBoundBackendWindow: true }),
    ).toBe("remote-backend");
  });
});

describe("resolveWorkspaceKindStatus", () => {
  it("maps reachability and backend connection to dot status", () => {
    expect(resolveWorkspaceKindStatus({ kind: "local" })).toBe("none");
    expect(resolveWorkspaceKindStatus({ kind: "remote", reachability: null })).toBe("none");
    expect(resolveWorkspaceKindStatus({ kind: "remote", reachability: "connected" })).toBe("ok");
    expect(resolveWorkspaceKindStatus({ kind: "remote", reachability: "connecting" })).toBe(
      "pending",
    );
    expect(resolveWorkspaceKindStatus({ kind: "remote", reachability: "disconnected" })).toBe(
      "failed",
    );
    expect(resolveWorkspaceKindStatus({ kind: "remote", reachability: "paused" })).toBe("failed");
    expect(resolveWorkspaceKindStatus({ kind: "remote-backend", backendConnected: true })).toBe(
      "ok",
    );
    expect(resolveWorkspaceKindStatus({ kind: "remote-backend", backendConnected: false })).toBe(
      "failed",
    );
  });
});
