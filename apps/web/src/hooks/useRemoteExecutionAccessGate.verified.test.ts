import { beforeEach, describe, expect, it, vi } from "vitest";

import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";
import { beginVerifiedRemoteExecutionTargetAccess } from "./useRemoteExecutionAccessGate.verified";

const api = vi.hoisted(() => ({
  server: { verifyExecutionTarget: vi.fn(), connectExecutionTarget: vi.fn() },
}));
const toast = vi.hoisted(() => ({ add: vi.fn(), close: vi.fn(), update: vi.fn() }));
vi.mock("../rpc/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../components/ui/toast", () => ({ toastManager: toast }));

const target = "ssh:host=devbox&user=root&port=22&auth=ssh-key";

function resetStore() {
  useRemoteAccessStore.setState({
    verifiedExecutionTargetIds: {},
    disconnectedExecutionTargetIds: {},
    disconnectedTargetsLoaded: true,
    executionTargetChecks: {},
    pendingAction: null,
    isAuthDialogOpen: false,
  });
}

describe("beginVerifiedRemoteExecutionTargetAccess", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", globalThis);
    toast.add.mockReturnValue("toast-id");
    resetStore();
  });

  it("runs the continuation only after verification with the caller cwd", async () => {
    api.server.verifyExecutionTarget.mockResolvedValue({});
    const onVerified = vi.fn();

    await expect(
      beginVerifiedRemoteExecutionTargetAccess({
        executionTargetId: target,
        cwd: "/srv/app",
        onVerified,
      }),
    ).resolves.toBe(true);

    expect(api.server.verifyExecutionTarget).toHaveBeenCalledExactlyOnceWith({
      executionTargetId: target,
      cwd: "/srv/app",
    });
    expect(onVerified).toHaveBeenCalledOnce();
  });

  it("does not run while the server disconnect list is unchecked", async () => {
    useRemoteAccessStore.setState({ disconnectedTargetsLoaded: false });
    api.server.verifyExecutionTarget.mockResolvedValue({});
    const onVerified = vi.fn();
    let completed = false;
    const pending = beginVerifiedRemoteExecutionTargetAccess({
      executionTargetId: target,
      onVerified,
    }).then(() => {
      completed = true;
    });

    await Promise.resolve();
    expect(completed).toBe(false);
    expect(api.server.verifyExecutionTarget).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();

    useRemoteAccessStore.getState().markDisconnectedTargetsLoaded();
    await pending;
    expect(api.server.verifyExecutionTarget).toHaveBeenCalledOnce();
    expect(onVerified).toHaveBeenCalledOnce();
  });

  it("waits through slow verification and then opens automatically", async () => {
    let resolveVerification!: (value: {}) => void;
    api.server.verifyExecutionTarget.mockImplementation(
      () => new Promise((resolve) => (resolveVerification = resolve)),
    );
    const onVerified = vi.fn();
    vi.useFakeTimers();
    const pending = beginVerifiedRemoteExecutionTargetAccess({
      executionTargetId: target,
      onVerified,
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(onVerified).not.toHaveBeenCalled();
    resolveVerification({});
    await expect(pending).resolves.toBe(true);
    await vi.waitFor(() =>
      expect(useRemoteAccessStore.getState().verifiedExecutionTargetIds[target]).toBe(true),
    );
    expect(onVerified).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("offers Connect rather than auto-connecting a persisted disconnect", async () => {
    useRemoteAccessStore.getState().markExecutionTargetDisconnected(target);
    const onVerified = vi.fn();

    await expect(
      beginVerifiedRemoteExecutionTargetAccess({ executionTargetId: target, onVerified }),
    ).resolves.toBe(false);
    expect(api.server.connectExecutionTarget).not.toHaveBeenCalled();
    expect(api.server.verifyExecutionTarget).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
    expect(toast.add.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "warning",
      actionProps: { children: "Connect" },
    });
  });

  it("opens the shared auth prompt and retains one guarded continuation", async () => {
    api.server.verifyExecutionTarget.mockRejectedValue(
      new Error("SSH password is required for devbox. Re-enter it before using this target."),
    );
    const onVerified = vi.fn();

    await expect(
      beginVerifiedRemoteExecutionTargetAccess({ executionTargetId: target, onVerified }),
    ).resolves.toBe(false);
    expect(useRemoteAccessStore.getState()).toMatchObject({
      isAuthDialogOpen: true,
      authMode: "password",
      pendingAction: { executionTargetId: target },
    });
    const pendingAction = useRemoteAccessStore.getState().pendingAction!;
    await pendingAction.onVerified();
    await pendingAction.onVerified();
    expect(onVerified).toHaveBeenCalledOnce();
  });
});
