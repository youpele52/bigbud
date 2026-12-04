import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ add: vi.fn(() => "toast-1"), close: vi.fn() }));
vi.mock("../components/ui/toast", () => ({ toastManager: toast }));
vi.mock("../components/remote/SshTargetLine.target", () => ({
  describeSshTargetNow: () => null,
  nameSshTargetNow: (_id: string, fallback: string) => fallback,
}));

import {
  rememberRemoteInventory,
  useRemoteInventoryCache,
} from "../components/terminal/remoteTerminalInventory.cache";
import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";
import {
  applySshConnectionState,
  resetSshConnectionToastsForTest,
} from "./useSshConnectionStatesSync";

const event = (phase: string, extra: Record<string, unknown> = {}) =>
  ({ executionTargetId: "ssh:box", phase, updatedAt: "2026-11-27T00:00:00Z", ...extra }) as never;

beforeEach(() => {
  toast.add.mockClear();
  toast.close.mockClear();
  resetSshConnectionToastsForTest();
});
afterEach(() => {
  useRemoteAccessStore.setState({ executionTargetChecks: {}, verifiedExecutionTargetIds: {} });
});

describe("per-host SSH connection status sync", () => {
  it("forgets a host's cached shell inventory when it disconnects, not while it connects", () => {
    rememberRemoteInventory("ssh:box", [{ threadId: "t", terminalId: "a" }] as never);
    applySshConnectionState(event("connecting"));
    expect(useRemoteInventoryCache.getState().byTarget["ssh:box"]).toBeDefined();
    applySshConnectionState(event("disconnected", { reason: "transportLost" }));
    expect(useRemoteInventoryCache.getState().byTarget["ssh:box"]).toBeUndefined();
  });

  it("shows one disconnected toast per host and reason, and closes it on reconnect", () => {
    applySshConnectionState(event("disconnected", { reason: "transportLost" }));
    applySshConnectionState(event("disconnected", { reason: "transportLost" }));
    expect(toast.add).toHaveBeenCalledTimes(1);
    applySshConnectionState(event("connected"));
    expect(toast.close).toHaveBeenCalledWith("toast-1");
    expect(useRemoteAccessStore.getState().verifiedExecutionTargetIds["ssh:box"]).toBe(true);
  });

  it("never toasts for a sign-in (the prompt is the one surface) and keeps its prompt details", () => {
    useRemoteAccessStore.getState().setExecutionTargetCheck("ssh:box", {
      status: "auth_required",
      message: "Enter the password",
      tip: null,
      authMode: "password",
      promptLabel: "Password for dev@box",
    });
    applySshConnectionState(event("needsCredential", { reason: "credentialRequired" }));
    expect(toast.add).not.toHaveBeenCalled();
    expect(useRemoteAccessStore.getState().executionTargetChecks["ssh:box"]).toMatchObject({
      status: "auth_required",
      authMode: "password",
      promptLabel: "Password for dev@box",
    });
  });

  it("names an unreachable host's cause and the VPN check in its toast", () => {
    applySshConnectionState(event("disconnected", { reason: "targetUnreachableTimedOut" }));
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Can't reach The SSH host",
        description: "The connection timed out. Check your VPN or network connection, then retry.",
      }),
    );
    expect(useRemoteAccessStore.getState().executionTargetChecks["ssh:box"]).toMatchObject({
      status: "error",
      message:
        "The connection timed out. Check your VPN or network connection, then retry. Reconnect to continue.",
    });
  });

  it("leaves a host the user disconnected alone", () => {
    useRemoteAccessStore.setState({ disconnectedExecutionTargetIds: { "ssh:box": true } });
    applySshConnectionState(event("disconnected", { reason: "transportLost" }));
    expect(toast.add).not.toHaveBeenCalled();
    useRemoteAccessStore.setState({ disconnectedExecutionTargetIds: {} });
  });
});
