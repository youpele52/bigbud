import "../../index.css";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { TerminalHelperSettings } from "./TerminalHelperSettings";

const fixture = vi.hoisted(() => ({
  projects: [] as Array<Record<string, unknown>>,
  enabled: [] as string[],
  save: vi.fn(),
  setup: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { setupTerminalHelper: fixture.setup } }),
}));
vi.mock("../../stores/main/main.store", () => ({
  useStore: Object.assign(
    (select: (state: { projects: typeof fixture.projects }) => unknown) =>
      select({ projects: fixture.projects }),
    { getState: () => ({ projects: fixture.projects }) },
  ),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (select: (settings: { terminalHelperTargets: string[] }) => unknown) =>
    select({ terminalHelperTargets: fixture.enabled }),
  persistServerSettings: fixture.save,
}));

const first = "ssh:host=devbox&user=me&auth=ssh-key&transport=direct-ssh&keyPath=%2Fprivate%2Fkey";
const second = "ssh:host=devbox&user=me&auth=password&transport=direct-ssh";
const remoteAgent = "ssh:host=devbox&user=me&auth=password&transport=agent";
const project = (name: string, workspaceExecutionTargetId: string) => ({
  name,
  workspaceExecutionTargetId,
  providerRuntimeExecutionTargetId: first,
});

function pendingSetup() {
  let resolve!: (result: { ready: boolean }) => void;
  const promise = new Promise<{ ready: boolean }>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

beforeEach(() => {
  fixture.save.mockReset();
  fixture.setup.mockReset().mockResolvedValue({ ready: true });
  fixture.enabled = [];
  fixture.projects = [
    project("Docs", first),
    project("Tests", first),
    project("Other", second),
    project("Full agent", remoteAgent),
  ];
  useRemoteAccessStore.setState({
    disconnectedTargetsLoaded: true,
    disconnectedChangeVersions: {},
    verifiedExecutionTargetIds: {},
    disconnectedExecutionTargetIds: {},
    executionTargetChecks: {},
  });
});

it("uses verified exact targets, never falls through to another account, and sends only the chosen ID", async () => {
  const access = useRemoteAccessStore.getState();
  access.markExecutionTargetVerified(remoteAgent);
  const screen = await render(<TerminalHelperSettings />);
  try {
    await expect.element(page.getByRole("button")).not.toBeInTheDocument();
    access.markExecutionTargetVerified(first);
    const toggle = page.getByRole("button", { name: /me@devbox · SSH key · Docs, Tests/ });
    await expect.element(toggle).toHaveTextContent("Install & start");
    expect(document.body.innerText).toContain("signed bigbud binary on the remote Linux host");
    expect(document.body.innerText).toContain("Nothing is installed automatically");
    expect(document.body.innerText).toContain(
      "Opening a new default-shell pane may restart the verified helper after an idle shutdown",
    );
    expect(document.body.innerText).toContain("Recovering a terminal never restarts it");
    expect(document.body.innerText).not.toContain("/private/key");
    expect(document.body.innerText).not.toContain("Other");
    expect(document.body.innerText).not.toContain("Full agent");
    access.markExecutionTargetVerified(second);
    await expect.element(page.getByRole("button", { name: /Password · Other/ })).toBeVisible();
    expect(fixture.setup).not.toHaveBeenCalled();
    const pending = pendingSetup();
    fixture.setup.mockReturnValueOnce(pending.promise);
    await toggle.click();
    expect(fixture.setup).toHaveBeenCalledExactlyOnceWith({ executionTargetId: first });
    expect(fixture.save).not.toHaveBeenCalled();
    await expect.element(toggle).toBeDisabled();
    pending.resolve({ ready: true });
    await vi.waitFor(() =>
      expect(fixture.save).toHaveBeenCalledExactlyOnceWith({ terminalHelperTargets: [first] }),
    );
  } finally {
    await screen.unmount();
  }
});

it("keeps disconnected and removed targets removable, and excludes deleted projects", async () => {
  fixture.enabled = [first];
  fixture.projects = [{ ...project("Removed", second), deletingAt: "now" }];
  const access = useRemoteAccessStore.getState();
  access.markExecutionTargetVerified(first);
  access.markExecutionTargetDisconnected(first);
  access.markExecutionTargetVerified(second);
  const screen = await render(<TerminalHelperSettings />);
  try {
    const toggle = page.getByRole("button", { name: /Not connected/ });
    await expect.element(toggle).toHaveTextContent("Remove preference");
    await expect.element(page.getByRole("button", { name: /Retry start/ })).not.toBeInTheDocument();
    expect(document.body.innerText).not.toContain("Removed");
    await toggle.click();
    expect(fixture.setup).not.toHaveBeenCalled();
    expect(fixture.save).toHaveBeenCalledExactlyOnceWith({ terminalHelperTargets: [] });
  } finally {
    await screen.unmount();
  }
});

it("does not silently enable a connection when the server refuses the change", async () => {
  useRemoteAccessStore.getState().markExecutionTargetVerified(second);
  fixture.save.mockRejectedValueOnce(new Error("unavailable"));
  const screen = await render(<TerminalHelperSettings />);
  try {
    const toggle = page.getByRole("button");
    await toggle.click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not save your terminal preference. Try again.");
    await expect.element(toggle).toHaveTextContent("Install & start");
  } finally {
    await screen.unmount();
  }
});

it("retries explicitly without rewriting an enabled preference", async () => {
  fixture.enabled = [first];
  useRemoteAccessStore.getState().markExecutionTargetVerified(first);
  const screen = await render(<TerminalHelperSettings />);
  try {
    expect(fixture.setup).not.toHaveBeenCalled();
    const retry = page.getByRole("button", { name: /Retry start/ });
    await retry.click();
    await expect.element(retry).toBeEnabled();
    expect(fixture.setup).toHaveBeenCalledExactlyOnceWith({ executionTargetId: first });
    expect(fixture.save).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it("does not opt in after unsupported Linux capability or setup failure", async () => {
  useRemoteAccessStore.getState().markExecutionTargetVerified(first);
  fixture.setup.mockResolvedValueOnce({ ready: false }).mockRejectedValueOnce(new Error("failed"));
  const screen = await render(<TerminalHelperSettings />);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByRole("button").click();
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent(
          "Could not start the terminal helper. Check the SSH connection and Linux support, then try again.",
        );
    }
    expect(fixture.setup).toHaveBeenCalledTimes(2);
    expect(fixture.save).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it.each(["reconnect", "retarget"])("discards readiness after %s", async (change) => {
  const access = useRemoteAccessStore.getState();
  access.markExecutionTargetVerified(first);
  access.markExecutionTargetVerified(second);
  const pending = pendingSetup();
  fixture.setup.mockReturnValueOnce(pending.promise);
  const screen = await render(<TerminalHelperSettings />);
  try {
    await page.getByRole("button", { name: /SSH key/ }).click();
    if (change === "reconnect") {
      access.markExecutionTargetDisconnected(first);
      access.clearExecutionTargetDisconnected(first);
    } else fixture.projects = [project("Docs", second)];
    pending.resolve({ ready: true });
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The connection changed during setup. Reconnect and try again.");
    expect(fixture.save).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});
