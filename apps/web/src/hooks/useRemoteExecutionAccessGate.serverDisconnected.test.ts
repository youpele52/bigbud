import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";
import {
  type RemoteExecutionAccessGate,
  useRemoteExecutionAccessGate,
} from "./useRemoteExecutionAccessGate";

const api = vi.hoisted(() => ({
  server: { verifyExecutionTarget: vi.fn(), connectExecutionTarget: vi.fn() },
}));
const toast = vi.hoisted(() => ({ add: vi.fn(), close: vi.fn(), update: vi.fn() }));
vi.mock("../rpc/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../components/ui/toast", () => ({ toastManager: toast }));

const target = "ssh:host=devbox&user=root&port=22&auth=ssh-key";

/** The RPC error the server sends while it (or its SSH owner) holds a user Disconnect. */
function disconnectedError() {
  return Object.assign(new Error("Remote workspace is disconnected. Connect it to continue."), {
    ssh: { reason: "disconnected", details: { target } },
  });
}

function renderGate(): RemoteExecutionAccessGate {
  let gate: RemoteExecutionAccessGate | null = null;
  function Probe() {
    gate = useRemoteExecutionAccessGate();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return gate!;
}

describe("a check the server refuses as user-disconnected", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", globalThis);
    toast.add.mockReturnValue("toast-id");
    // The web did not know: the server's disconnect list did not name this target.
    useRemoteAccessStore.setState({
      verifiedExecutionTargetIds: {},
      disconnectedExecutionTargetIds: {},
      disconnectedTargetsLoaded: true,
      executionTargetChecks: {},
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("marks the target disconnected and offers Connect, which reopens and verifies", async () => {
    api.server.verifyExecutionTarget.mockRejectedValueOnce(disconnectedError());
    api.server.verifyExecutionTarget.mockResolvedValue({});
    api.server.connectExecutionTarget.mockResolvedValue({
      executionTargetId: target,
      disconnected: false,
    });
    const onVerified = vi.fn();

    await expect(
      renderGate().beginRemoteExecutionTargetAccessCheck({ executionTargetId: target, onVerified }),
    ).resolves.toBe(false);

    expect(useRemoteAccessStore.getState().disconnectedExecutionTargetIds[target]).toBe(true);
    const blocked = toast.add.mock.calls.at(-1)?.[0];
    expect(blocked).toMatchObject({
      type: "warning",
      title: "root@devbox is disconnected",
      actionProps: { children: "Connect" },
    });

    blocked.actionProps.onClick();

    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledOnce());
    expect(api.server.connectExecutionTarget).toHaveBeenCalledWith({ executionTargetId: target });
    expect(useRemoteAccessStore.getState().disconnectedExecutionTargetIds[target]).toBeUndefined();
  });

  it("keeps other failures as a Retry toast without marking the target disconnected", async () => {
    api.server.verifyExecutionTarget.mockRejectedValue(
      Object.assign(new Error("Connection refused."), { ssh: { reason: "unreachable" } }),
    );

    await expect(
      renderGate().beginRemoteExecutionTargetAccessCheck({ executionTargetId: target }),
    ).resolves.toBe(false);

    expect(useRemoteAccessStore.getState().disconnectedExecutionTargetIds[target]).toBeUndefined();
    expect(toast.add.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "error",
      actionProps: { children: "Retry" },
    });
  });
});
