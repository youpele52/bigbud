import "../../index.css";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { SidebarRemoteAgentStatus } from "./SidebarRemoteAgentStatus";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";

const api = vi.hoisted(() => ({ current: null as never }));
const toast = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => api.current }));
vi.mock("../ui/toast.manager", () => ({ toastManager: toast }));
beforeEach(() => {
  useRemoteAccessStore.setState({ disconnectedTargetsLoaded: true });
});
afterEach(() => {
  toast.add.mockClear();
  api.current = null as never;
  useRemoteAccessStore.setState({ remoteConnections: {}, disconnectedExecutionTargetIds: {} });
  document.body.innerHTML = "";
});

describe("explicit remote admission outcome", () => {
  it("waits for the disconnect list before verifying on mount", async () => {
    const target = "ssh:loading?transport=agent";
    const verifyExecutionTarget = vi.fn().mockResolvedValue({ message: "ok" });
    useRemoteAccessStore.setState({ disconnectedTargetsLoaded: false });
    api.current = { server: { verifyExecutionTarget, connectRemoteAgent: vi.fn() } } as never;

    await render(<SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />);
    await expect.element(page.getByRole("region", { name: "Remote agent versions" })).toBeVisible();
    expect(verifyExecutionTarget).not.toHaveBeenCalled();

    useRemoteAccessStore.getState().markDisconnectedTargetsLoaded();
    await expect.poll(() => verifyExecutionTarget.mock.calls.length).toBe(1);
  });

  it("does not verify a user-disconnected target and disables manual connection", async () => {
    const target = "ssh:paused?transport=agent";
    const verifyExecutionTarget = vi.fn();
    useRemoteAccessStore.getState().markExecutionTargetDisconnected(target);
    api.current = { server: { verifyExecutionTarget, connectRemoteAgent: vi.fn() } } as never;

    await render(<SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />);

    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("Remote workspace is disconnected. Connect it to continue.");
    await expect.element(page.getByRole("button", { name: "Connect new session" })).toBeDisabled();
    expect(verifyExecutionTarget).not.toHaveBeenCalled();
  });

  it("preserves the verification failure and guides manual transport selection", async () => {
    const connectRemoteAgent = vi.fn();
    api.current = {
      server: {
        verifyExecutionTarget: vi.fn().mockRejectedValue(new Error("Agent handshake timed out")),
        connectRemoteAgent,
      },
    } as never;
    await render(
      <SidebarRemoteAgentStatus executionTargetId="ssh:failed?transport=agent" cwd="/workspace" />,
    );
    await expect.element(page.getByRole("alert")).toMatchTextContent("Agent handshake timed out");
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("choose Direct SSH in Connection method to switch manually");
    expect(connectRemoteAgent).not.toHaveBeenCalled();
  });

  it("keeps the last verified agent visible when a later SSH check fails", async () => {
    const target = "ssh:failed-after-connection?transport=agent";
    useRemoteAccessStore.getState().recordRemoteConnection(target, {
      currentVersion: "0.2.205",
      pendingVersion: "0.2.209",
      fallbackVersion: null,
    });
    api.current = {
      server: {
        verifyExecutionTarget: vi.fn().mockRejectedValue(new Error("SSH connection closed")),
        connectRemoteAgent: vi.fn(),
        getRemoteAgentUpdateStatus: vi.fn().mockRejectedValue(new Error("SSH unavailable")),
      },
    } as never;

    await render(<SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />);

    const versions = page.getByRole("region", { name: "Remote agent versions" });
    await expect.element(versions).toMatchTextContent("Running now");
    await expect.element(versions).toMatchTextContent("0.2.205");
    await expect.element(page.getByRole("alert")).toMatchTextContent("SSH connection closed");
  });

  it("shows same-version fallback after admission and reload without connecting again", async () => {
    const fallback = {
      connectionId: "fallback",
      currentVersion: "0.2.207",
      pendingVersion: null,
      fallbackVersion: null,
      currentBuildId: "healthy-build",
      requestedBuildId: "failed-build",
      outcome: "fallback",
      failureCode: "NOT_READY",
    };
    const verifyExecutionTarget = vi
      .fn()
      .mockResolvedValueOnce({
        remoteAgent: {
          status: "ready",
          version: "0.2.207",
          runtimeSummary: {
            currentVersion: "0.2.207",
            pendingVersion: "0.2.207",
            fallbackVersion: null,
          },
        },
      })
      .mockResolvedValue({
        remoteAgent: { status: "ready", version: "0.2.207", runtimeSummary: fallback },
      });
    const connectRemoteAgent = vi.fn().mockResolvedValue(fallback);
    const getRemoteAgentUpdateStatus = vi.fn().mockResolvedValue({
      executionTargetId: "ssh:test",
      phase: "connected",
      updateRequestId: null,
      reconnectRequestId: null,
      reconnectOutcome: null,
      currentVersion: "0.2.207",
      pendingVersion: "0.2.207",
      predecessorVersion: null,
      reason: null,
    });
    api.current = {
      server: { verifyExecutionTarget, connectRemoteAgent, getRemoteAgentUpdateStatus },
    } as never;
    const screen = await render(
      <SidebarRemoteAgentStatus executionTargetId="ssh:test" cwd="/workspace" />,
    );
    await vi.waitFor(() => expect(verifyExecutionTarget).toHaveBeenCalledOnce());
    const versions = page.getByRole("region", { name: "Remote agent versions" });
    await expect.element(versions).toMatchTextContent("Running now");
    await expect.element(versions).toMatchTextContent("0.2.207");
    await page.getByRole("button", { name: "Connect new session" }).click();
    await expect
      .element(
        page.getByText(
          "Connected using existing agent 0.2.207. The updated agent did not confirm it was ready.",
        ),
      )
      .toBeVisible();
    expect(toast.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "warning",
        description:
          "Connected using existing agent 0.2.207. The updated agent did not confirm it was ready.",
      }),
    );
    await screen.unmount();
    await render(<SidebarRemoteAgentStatus executionTargetId="ssh:test" cwd="/workspace" />);
    await expect
      .element(
        page.getByText(
          "Connected using existing agent 0.2.207. The updated agent did not confirm it was ready.",
        ),
      )
      .toBeVisible();
    expect(connectRemoteAgent).toHaveBeenCalledOnce();
    expect(toast.add).toHaveBeenCalledOnce();
  });

  it("recovers the same request identity after a lost reply and remount", async () => {
    const target = `ssh:recovery-${crypto.randomUUID()}`;
    const verifyExecutionTarget = vi.fn().mockResolvedValue({});
    const getRemoteAgentUpdateStatus = vi.fn().mockResolvedValue({
      executionTargetId: target,
      phase: "ready-for-next-reconnect",
      updateRequestId: "update-1",
      reconnectRequestId: null,
      reconnectOutcome: "pending",
      currentVersion: "0.2.207",
      pendingVersion: "0.2.208",
      predecessorVersion: "0.2.205",
      reason: null,
    });
    const connectRemoteAgent = vi
      .fn()
      .mockRejectedValueOnce(new Error("reply lost"))
      .mockResolvedValue({
        connectionId: "connection",
        currentVersion: "0.2.208",
        pendingVersion: null,
        fallbackVersion: "0.2.207",
      });
    api.current = {
      server: { verifyExecutionTarget, connectRemoteAgent, getRemoteAgentUpdateStatus },
    } as never;

    const firstScreen = await render(
      <SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />,
    );
    await page.getByRole("button", { name: "Connect new session" }).click();
    await expect.element(page.getByText("reply lost")).toBeVisible();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("choose Direct SSH in Connection method to switch manually");
    expect(connectRemoteAgent.mock.calls[0]?.[0].executionTargetId).toBe(target);
    const requestId = connectRemoteAgent.mock.calls[0]?.[0].requestId;
    expect(requestId).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    await firstScreen.unmount();

    await render(<SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />);
    await vi.waitFor(() =>
      expect(getRemoteAgentUpdateStatus).toHaveBeenLastCalledWith({
        executionTargetId: target,
        reconnectRequestId: requestId,
      }),
    );
    await page.getByRole("button", { name: "Connect new session" }).click();
    await expect.element(page.getByText(/Connected to .*0\.2\.208/)).toBeVisible();
    expect(connectRemoteAgent).toHaveBeenCalledTimes(2);
    expect(connectRemoteAgent.mock.calls[1]?.[0].requestId).toBe(requestId);
    expect(getRemoteAgentUpdateStatus).toHaveBeenLastCalledWith({
      executionTargetId: target,
      reconnectRequestId: requestId,
    });
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("renders every persisted phase with exact versions, reasons, and severity", async () => {
    const phases = [
      {
        phase: "installing",
        message: "Installing verified update 0.2.208. Existing work is unchanged.",
        className: "text-blue-600",
      },
      {
        phase: "checking-health",
        message: "Checking update 0.2.208 before it can be selected.",
        className: "text-blue-600",
      },
      {
        phase: "ready-for-next-reconnect",
        message:
          "Update 0.2.208 is downloaded and verified. It starts the next time you choose Connect new session. Open terminals keep running on the current version.",
        className: "text-emerald-600",
      },
      {
        phase: "waiting-for-capacity",
        message: "Update 0.2.208 is waiting for a safe storage slot.",
        className: "text-amber-600",
      },
      {
        phase: "failed-using-stable",
        message: "Update unavailable; continuing with stable 0.2.207.",
        className: "text-amber-600",
      },
      {
        phase: "verification-unavailable",
        message: "Update verification is temporarily unavailable; existing work is unchanged.",
        className: "text-amber-600",
      },
      {
        phase: "connected",
        message: "Connected to the current stable remote agent.",
        className: "text-emerald-600",
      },
    ] as const;

    for (const [index, current] of phases.entries()) {
      const target = `ssh:phase-${index}-${crypto.randomUUID()}`;
      const connectRemoteAgent = vi.fn();
      api.current = {
        server: {
          verifyExecutionTarget: vi.fn().mockResolvedValue({}),
          connectRemoteAgent,
          getRemoteAgentUpdateStatus: vi.fn().mockResolvedValue({
            executionTargetId: target,
            phase: current.phase,
            updateRequestId: "update-1",
            reconnectRequestId: null,
            reconnectOutcome: null,
            currentVersion: "0.2.207",
            pendingVersion: "0.2.208",
            predecessorVersion: "0.2.205",
            reason: current.phase === "failed-using-stable" ? "HEALTH_CHECK_FAILED" : null,
          }),
        },
      } as never;

      const screen = await render(
        <SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />,
      );
      const status = page.getByText(current.message, { exact: true });
      await expect.element(status).toBeVisible();
      await expect.element(status).toHaveClass(current.className);
      await expect.element(page.getByText("0.2.207", { exact: true })).toBeVisible();
      // Only a build that is not running yet is a downloaded update.
      if (
        [
          "installing",
          "checking-health",
          "ready-for-next-reconnect",
          "waiting-for-capacity",
        ].includes(current.phase)
      )
        await expect.element(page.getByText("0.2.208", { exact: true })).toBeVisible();
      else expect(page.getByText("0.2.208", { exact: true }).elements()).toHaveLength(0);
      await expect.element(page.getByText("0.2.205", { exact: true })).toBeVisible();
      if (current.phase === "failed-using-stable")
        await expect.element(page.getByText("HEALTH_CHECK_FAILED", { exact: true })).toBeVisible();
      expect(connectRemoteAgent).not.toHaveBeenCalled();
      await screen.unmount();
    }
  });

  it("labels same-version builds by build type and short digest", async () => {
    const target = `ssh:same-version-${crypto.randomUUID()}`;
    api.current = {
      server: {
        verifyExecutionTarget: vi.fn().mockResolvedValue({}),
        connectRemoteAgent: vi.fn(),
        getRemoteAgentUpdateStatus: vi.fn().mockResolvedValue({
          executionTargetId: target,
          phase: "ready-for-next-reconnect",
          updateRequestId: "update-1",
          reconnectRequestId: null,
          reconnectOutcome: null,
          currentVersion: "0.4.0-beta.5",
          pendingVersion: "0.4.0-beta.5",
          predecessorVersion: null,
          reason: null,
          currentTargetTriple: "x86_64-unknown-linux-gnu",
          currentBuildDigestShort: "aaaaaaaaaaaa",
          pendingTargetTriple: "x86_64-unknown-linux-musl",
          pendingBuildDigestShort: "bbbbbbbbbbbb",
        }),
      },
    } as never;
    await render(<SidebarRemoteAgentStatus executionTargetId={target} cwd="/workspace" />);
    const versions = page.getByRole("region", { name: "Remote agent versions" });
    await expect
      .element(versions)
      .toMatchTextContent("Running now0.4.0-beta.5 (gnu build aaaaaaaaaaaa)");
    await expect
      .element(versions)
      .toMatchTextContent("Downloaded update0.4.0-beta.5 (musl build bbbbbbbbbbbb)");
    await expect.element(versions).toMatchTextContent("Backup versionNone");
    await expect
      .element(versions)
      .toMatchTextContent(
        "Connect new session uses the newest verified agent. Running terminals stay on their version.",
      );
  });
});
