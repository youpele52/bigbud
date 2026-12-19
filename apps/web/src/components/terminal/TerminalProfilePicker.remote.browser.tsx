import "../../index.css";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { forgetTerminalLaunch, recordTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalCloseConfirmationStore } from "../../stores/terminal/terminalCloseConfirmation.store";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { toastManager } from "../ui/toast.manager";
import { TerminalCloseConfirmation } from "./TerminalCloseConfirmation";
import { TerminalProfilePicker } from "./TerminalProfilePicker";

const AGENT = "ssh:host=box&transport=agent";
const mocks = vi.hoisted(() => ({
  shellProfiles: vi.fn(),
  inventory: vi.fn(),
  attach: vi.fn(),
  detach: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    terminal: {
      shellProfiles: mocks.shellProfiles,
      remoteInventory: mocks.inventory,
      remoteAttach: mocks.attach,
      remoteDetach: mocks.detach,
      remoteStop: mocks.stop,
    },
  }),
}));
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: vi.fn() } }));

const threadId = ThreadId.makeUnsafe("remote-menu-thread");
const snapshot = (
  terminalId: string,
  extra: Partial<TerminalSessionSnapshot> = {},
): TerminalSessionSnapshot => ({
  threadId,
  terminalId,
  cwd: "/srv/app",
  worktreePath: null,
  executionTargetId: AGENT,
  status: "running",
  pid: 1,
  history: "",
  exitCode: null,
  exitSignal: null,
  dropPathMode: "posix",
  runtimeGeneration: "gen-1",
  updatedAt: "2026-11-28T00:00:00Z",
  ...extra,
});
const session = (terminalId: string, cwd?: string) => ({
  threadId,
  terminalId,
  executionTargetId: AGENT,
  resourceId: `pty-${terminalId}`,
  generation: "g",
  epoch: "e",
  status: "running" as const,
  ...(cwd ? { cwd } : {}),
});
const actions = {
  closeTerminal: vi.fn(),
  closePanelTerminal: vi.fn(),
  ensureTerminal: vi.fn(),
  hydrateTerminalAgentFromSnapshot: vi.fn(),
};
const original = useTerminalStateStore.getState();

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.shellProfiles.mockResolvedValue({
    exactProfileLaunchesEnabled: false,
    runtimeGeneration: "gen-1",
    host: { kind: "ssh", hostId: AGENT },
    profiles: [],
  });
  mocks.inventory.mockResolvedValue({
    sessions: [
      session("one", "/srv/app"),
      session("term-build", "/srv/api"),
      session("term-quiet", "/srv/jobs"),
      session("term-mystery"),
      { ...session("term-old"), status: "stopped" },
    ],
    nextCursor: "",
  });
  recordTerminalLaunch(snapshot("one"));
  useTerminalStateStore.setState({
    ...actions,
    terminalLabelOverridesByThreadId: { [threadId]: { "term-build": "Build" } },
  });
  useTerminalLivenessStore.setState({
    byThreadId: {
      [threadId]: {
        one: { busy: false, idleClosesAt: null },
        "term-build": { busy: true, idleClosesAt: null },
      },
    },
  });
  useTerminalCloseConfirmationStore.getState().dismiss();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetTerminalLaunch(threadId, "one");
  forgetTerminalLaunch(threadId, "term-quiet");
  useTerminalStateStore.setState(original, true);
  useTerminalLivenessStore.setState({ byThreadId: {} });
});

async function openMenu() {
  mounted = await render(
    <>
      <TerminalProfilePicker threadId={threadId} terminalId="one" onNewTerminal={vi.fn()} />
      <TerminalCloseConfirmation />
    </>,
  );
  await page.getByRole("button", { name: "Terminal actions" }).click();
}
async function openRemoteTerminals() {
  await openMenu();
  await page.getByRole("menuitem", { name: "Remote terminals" }).click();
  await expect.element(page.getByRole("button", { name: "Open Build" })).toBeEnabled();
}

describe("terminal menu remote terminals", () => {
  it("replaces the plug button with menu items, hidden for direct-SSH targets", async () => {
    await openMenu();
    await expect.element(page.getByRole("menuitem", { name: "Remote terminals" })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: /Keep running in background/ }))
      .toMatchTextContent("Closes this pane; the shell keeps running on the server.");
    expect(page.getByRole("button", { name: "Persistent remote terminals" }).query()).toBeNull();
    await mounted!.unmount();
    recordTerminalLaunch(
      snapshot("one", {
        executionTargetId: "ssh:host=box&transport=direct-ssh",
        updatedAt: "2026-11-28T00:00:01Z",
      }),
    );
    await openMenu();
    await expect.element(page.getByRole("menuitem", { name: "Search" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Remote terminals" }).query()).toBeNull();
    expect(page.getByRole("menuitem", { name: /Keep running/ }).query()).toBeNull();
  });

  it("discovers on open and lists friendly labels, never raw ids", async () => {
    await openRemoteTerminals();
    expect(mocks.inventory).toHaveBeenCalledExactlyOnceWith({
      executionTargetId: AGENT,
      after: "",
    });
    await expect.element(page.getByText("Running terminals · box")).toBeVisible();
    await expect.element(page.getByText("4 live")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Open app" }))
      .toMatchTextContent("This pane");
    await expect.element(page.getByRole("button", { name: "Open jobs" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open Terminal" })).toBeVisible();
    await expect.element(page.getByText("/srv/api")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Close idle (1)" })).toBeVisible();
    const text = document.body.textContent ?? "";
    for (const raw of ["term-build", "term-quiet", "term-mystery", "term-old", "pty-"])
      expect(text).not.toContain(raw);
  });

  it("attaches a clicked row into this thread and restores its pane", async () => {
    mocks.attach.mockResolvedValue(snapshot("term-quiet", { runtimeGeneration: "restored" }));
    await openRemoteTerminals();
    await page.getByRole("button", { name: "Open jobs" }).click();
    await expect.poll(() => actions.ensureTerminal.mock.calls.length).toBe(1);
    expect(mocks.attach).toHaveBeenCalledWith({
      threadId,
      terminalId: "term-quiet",
      executionTargetId: AGENT,
      resourceId: "pty-term-quiet",
      cwd: "/srv/jobs",
    });
    // Attached, so the pane only reattaches and never respawns a shell.
    expect(actions.ensureTerminal).toHaveBeenCalledWith(threadId, "term-quiet", {
      open: true,
      active: true,
      restored: true,
    });
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("stops an idle row with × at once and asks first for a busy one", async () => {
    mocks.stop.mockResolvedValue(undefined);
    await openRemoteTerminals();
    await page.getByRole("button", { name: "Stop terminal" }).nth(2).click();
    await expect.poll(() => mocks.stop.mock.calls.length).toBe(1);
    expect(mocks.stop).toHaveBeenCalledWith(
      expect.objectContaining({ terminalId: "term-quiet", resourceId: "pty-term-quiet" }),
    );
    await expect.element(page.getByRole("button", { name: "Open Build" })).toBeEnabled();
    await page.getByRole("button", { name: "Stop terminal" }).nth(1).click();
    await expect.element(page.getByText("Stop running terminal?")).toBeVisible();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    await page.getByRole("button", { name: "Stop terminal", exact: true }).last().click();
    await expect.poll(() => mocks.stop.mock.calls.length).toBe(2);
    expect(mocks.stop).toHaveBeenLastCalledWith(
      expect.objectContaining({ terminalId: "term-build" }),
    );
  });

  it("reports a shell without a recoverable folder as an error toast, sending nothing", async () => {
    await openRemoteTerminals();
    await page.getByRole("button", { name: "Stop terminal" }).nth(3).click();
    await expect.poll(() => vi.mocked(toastManager.add).mock.calls.length).toBe(1);
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Could not stop the remote terminal" }),
    );
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("confirms Close all before stopping every listed shell", async () => {
    mocks.stop.mockResolvedValue(undefined);
    mocks.inventory.mockResolvedValue({
      sessions: [
        session("one", "/srv/app"),
        session("term-build", "/srv/api"),
        session("term-quiet", "/srv/jobs"),
      ],
      nextCursor: "",
    });
    await openRemoteTerminals();
    await page.getByRole("button", { name: "Close all" }).click();
    await expect.element(page.getByText("Close all 3 remote terminals?")).toBeVisible();
    await expect.element(page.getByText(/1 is still running \(Build\)/)).toBeVisible();
    expect(mocks.stop).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Close all" }).click();
    await expect.poll(() => mocks.stop.mock.calls.length).toBe(3);
    expect(mocks.stop.mock.calls.map(([input]) => input.terminalId)).toEqual([
      "one",
      "term-build",
      "term-quiet",
    ]);
  });
});

describe("keep running in background", () => {
  it("removes the pane only after detach is acknowledged, without Stop", async () => {
    let done!: () => void;
    mocks.detach.mockImplementation(() => new Promise<void>((resolve) => (done = resolve)));
    await openMenu();
    await page.getByRole("menuitem", { name: /Keep running in background/ }).click();
    expect(mocks.detach).toHaveBeenCalledWith({
      threadId,
      terminalId: "one",
      expectedGeneration: "gen-1",
    });
    expect(actions.closeTerminal).not.toHaveBeenCalled();
    done();
    await expect.poll(() => actions.closeTerminal.mock.calls.length).toBe(1);
    expect(actions.closeTerminal).toHaveBeenCalledWith(threadId, "one");
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("keeps a replaced pane when an old detach reply arrives", async () => {
    let done!: () => void;
    mocks.detach.mockImplementation(() => new Promise<void>((resolve) => (done = resolve)));
    await openMenu();
    await page.getByRole("menuitem", { name: /Keep running in background/ }).click();
    recordTerminalLaunch(
      snapshot("one", { runtimeGeneration: "replacement", updatedAt: "2026-11-28T00:00:02Z" }),
    );
    done();
    // The replaced pane remounts the menu; the stale reply must not touch the new view.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(actions.closeTerminal).not.toHaveBeenCalled();
  });

  it("reports an unconfirmed detach as an error toast and keeps the pane", async () => {
    mocks.detach.mockRejectedValue(new Error("Detach could not be confirmed."));
    await openMenu();
    await page.getByRole("menuitem", { name: /Keep running in background/ }).click();
    await expect.poll(() => vi.mocked(toastManager.add).mock.calls.length).toBe(1);
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: "Detach could not be confirmed." }),
    );
    expect(actions.closeTerminal).not.toHaveBeenCalled();
    expect(mocks.stop).not.toHaveBeenCalled();
  });
});
