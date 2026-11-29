import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "../models/types";
import { useStore } from "../stores/main/main.store";
import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";
import {
  ensureBackgroundRemoteExecutionToast,
  formatRemoteExecutionToastDescription,
  formatRemoteExecutionToastTitle,
  startRemoteExecutionCheck,
} from "./useRemoteExecutionAccessGate.checks";

vi.mock("../components/ui/toast", () => ({
  toastManager: { add: vi.fn(), close: vi.fn(), update: vi.fn() },
}));

const target = "ssh:host=devbox&user=root&port=22&auth=ssh-key";

describe("startRemoteExecutionCheck", () => {
  beforeEach(() => {
    useRemoteAccessStore.setState({
      verifiedExecutionTargetIds: {},
      disconnectedExecutionTargetIds: {},
      executionTargetChecks: {},
    });
  });

  it("marks the target verified when the check succeeds", async () => {
    await startRemoteExecutionCheck({ executionTargetId: target, verify: async () => {} }).promise;

    expect(useRemoteAccessStore.getState().verifiedExecutionTargetIds[target]).toBe(true);
  });

  it("does not re-mark verified when the user disconnected while the check ran", async () => {
    await startRemoteExecutionCheck({
      executionTargetId: target,
      verify: async () => {
        useRemoteAccessStore.getState().markExecutionTargetDisconnected(target);
      },
    }).promise;

    const state = useRemoteAccessStore.getState();
    expect(state.verifiedExecutionTargetIds[target]).toBeUndefined();
    expect(state.executionTargetChecks[target]).toMatchObject({
      status: "error",
      message: "Remote workspace is disconnected. Connect it to continue.",
    });
  });
});

describe("a background check that ends asking for a password", () => {
  it("opens the password sign-in, not a read-only notice", async () => {
    useRemoteAccessStore.setState({
      verifiedExecutionTargetIds: {},
      disconnectedExecutionTargetIds: {},
      executionTargetChecks: {},
      pendingAction: null,
      isAuthDialogOpen: false,
    });
    vi.stubGlobal("window", { setInterval, clearInterval });
    let fail!: (error: Error) => void;
    const active = startRemoteExecutionCheck({
      executionTargetId: target,
      verify: () => new Promise<void>((_, reject) => (fail = reject)),
    });
    ensureBackgroundRemoteExecutionToast({ executionTargetId: target });
    fail(new Error("SSH password is required for dev 1. Re-enter it before using this target."));
    await active.promise;
    const state = useRemoteAccessStore.getState();
    expect(state.isAuthDialogOpen).toBe(true);
    expect(state.authMode).toBe("password");
    expect(state.pendingAction?.executionTargetId).toBe(target);
    vi.unstubAllGlobals();
  });
});

describe("formatRemoteExecutionToastDescription", () => {
  it("names the target instead of its id and words an unreachable host", () => {
    expect(
      formatRemoteExecutionToastDescription(
        {
          message: `SSH password is required for ${target}. Re-enter it before using this target.`,
          tip: "Enter the SSH password.",
        },
        target,
      ),
    ).toBe(
      "SSH password is required for devbox. Re-enter it before using this target.\nEnter the SSH password.",
    );
    expect(
      formatRemoteExecutionToastDescription(
        {
          message: "ssh: connect to host devbox port 22: Connection timed out",
          tip: "Check the remote host.",
        },
        target,
      ),
    ).toBe("Can't reach devbox. Check your VPN or network connection, then retry.");
  });

  it("names the host by its workspace Display name in the toast", () => {
    useStore.setState({
      projects: [
        {
          id: "p1",
          name: "dev 1",
          cwd: "/srv/app",
          workspaceExecutionTargetId: target,
        } as unknown as Project,
      ],
    });
    try {
      expect(
        formatRemoteExecutionToastDescription(
          { message: "ssh: connect to host devbox port 22: Connection timed out", tip: null },
          target,
        ),
      ).toBe("Can't reach dev 1 (devbox). Check your VPN or network connection, then retry.");
      expect(formatRemoteExecutionToastTitle("Remote project unavailable", target)).toBe(
        "Remote project unavailable: dev 1 (devbox)",
      );
    } finally {
      useStore.setState({ projects: [] });
    }
  });
});
