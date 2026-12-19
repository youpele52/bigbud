import "../../index.css";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useStore } from "../../stores/main";
import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { useRemoteInventoryCache } from "../terminal/remoteTerminalInventory.cache";
import { TerminalCloseConfirmation } from "../terminal/TerminalCloseConfirmation";
import { SidebarProjectTerminals } from "./SidebarProjectTerminals";

const AGENT = "ssh:host=box&transport=agent";
const mocks = vi.hoisted(() => ({
  inventory: vi.fn(),
  attach: vi.fn(),
  stop: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    terminal: {
      remoteInventory: mocks.inventory,
      remoteAttach: mocks.attach,
      remoteStop: mocks.stop,
      close: mocks.close,
    },
  }),
}));
vi.mock("../ui/toast.manager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/toast.manager")>()),
  toastManager: { add: vi.fn() },
}));

const projectId = ProjectId.makeUnsafe("project-1");
const main = ThreadId.makeUnsafe("thread-main");
const side = ThreadId.makeUnsafe("thread-side");
const elsewhere = ThreadId.makeUnsafe("thread-elsewhere");
const summary = (id: ThreadId, title: string, project = projectId) => ({
  id,
  projectId: project,
  title,
  archivedAt: null,
  deletingAt: null,
});
const session = (threadId: ThreadId, terminalId: string, cwd?: string) => ({
  threadId,
  terminalId,
  executionTargetId: AGENT,
  resourceId: `pty-${terminalId}`,
  generation: "g",
  epoch: "e",
  status: "running" as const,
  ...(cwd ? { cwd } : {}),
});
const ensureTerminal = vi.fn();
const original = { main: useStore.getState(), terminal: useTerminalStateStore.getState() };

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.inventory.mockResolvedValue({
    sessions: [
      session(main, "pane-1", "/home/me/app"),
      session(main, "bg-a", "/home/me/DevWorld"),
      session(side, "bg-b", "/home/me/DevWorld"),
      session(side, "bg-c", "/srv/api"),
      session(elsewhere, "bg-x", "/srv/other"),
      { ...session(side, "bg-old", "/srv/old"), status: "stopped" as const },
    ],
    nextCursor: "",
  });
  mocks.attach.mockImplementation(async (input: { threadId: string; terminalId: string }) => ({
    ...input,
    cwd: "/home/me/DevWorld",
    worktreePath: null,
    executionTargetId: AGENT,
    status: "running",
    pid: 1,
    history: "",
    exitCode: null,
    exitSignal: null,
    dropPathMode: "posix",
    runtimeGeneration: "attached",
    updatedAt: "2026-11-28T00:00:00Z",
  }));
  mocks.stop.mockResolvedValue(undefined);
  mocks.close.mockResolvedValue(undefined);
  useRemoteInventoryCache.setState({ byTarget: {} });
  useRemoteAccessStore.setState({ verifiedExecutionTargetIds: { [AGENT]: true } });
  useStore.setState({
    sidebarThreadsById: {
      [main]: summary(main, "Main"),
      [side]: summary(side, "Side"),
      [elsewhere]: summary(elsewhere, "Other", ProjectId.makeUnsafe("project-2")),
    },
  } as never);
  useTerminalStateStore.setState({
    ensureTerminal,
    terminalLabelOverridesByThreadId: { [main]: { "pane-1": "Server" } },
  });
  useTerminalLivenessStore.setState({
    byThreadId: { [main]: { "pane-1": { busy: false, idleClosesAt: null } } },
  });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  useStore.setState(original.main, true);
  useTerminalStateStore.setState(original.terminal, true);
  useTerminalLivenessStore.setState({ byThreadId: {} });
  useRemoteAccessStore.setState({ verifiedExecutionTargetIds: {}, executionTargetChecks: {} });
});

async function renderBadge(target = AGENT) {
  const navigate = vi.fn();
  mounted = await render(
    <>
      <SidebarProjectTerminals
        scope={{ kind: "project", projectId }}
        title="Proj"
        executionTargetId={target}
        navigateToThread={navigate}
      />
      <TerminalCloseConfirmation />
    </>,
  );
  return navigate;
}
const badge = () => page.getByRole("button", { name: /running terminal|in background/ });
async function openPopover() {
  const navigate = await renderBadge();
  await badge().click();
  await expect.element(page.getByText("In background (3)")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Open api" })).toBeEnabled();
  return navigate;
}

describe("sidebar running terminals with background shells", () => {
  it("counts background shells once on mount as a muted +N with a split tooltip", async () => {
    await renderBadge();
    await expect.element(badge()).toHaveAttribute("title", "1 open · 3 in background");
    await expect.element(badge()).toMatchTextContent("1+3");
    await badge().hover();
    await badge().unhover();
    await badge().hover();
    // A fresh cached count is reused, not fetched again.
    expect(mocks.inventory).toHaveBeenCalledTimes(1);
  });

  it("shows a badge for background shells when no pane is open", async () => {
    useTerminalLivenessStore.setState({ byThreadId: {} });
    await renderBadge();
    await expect.element(badge()).toHaveAccessibleName("4 terminals running in background in Proj");
    await expect.element(badge()).toHaveAttribute("title", "4 in background");
    await expect.element(badge()).toMatchTextContent("4");
    expect(badge().element().textContent).not.toContain("+");
    await badge().click();
    await expect.element(page.getByText("In background (4)")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open Server" })).toBeVisible();
  });

  it("shares one inventory request per host across project headers", async () => {
    useTerminalLivenessStore.setState({ byThreadId: {} });
    mounted = await render(
      <>
        {["One", "Two"].map((title) => (
          <SidebarProjectTerminals
            key={title}
            scope={{ kind: "project", projectId }}
            title={title}
            executionTargetId={AGENT}
            navigateToThread={vi.fn()}
          />
        ))}
      </>,
    );
    await expect.element(page.getByRole("button", { name: /in background in Two/ })).toBeVisible();
    window.dispatchEvent(new Event("focus"));
    expect(mocks.inventory).toHaveBeenCalledTimes(1);
  });

  it("retries a failed count when the window regains focus", async () => {
    useTerminalLivenessStore.setState({ byThreadId: {} });
    mocks.inventory.mockRejectedValueOnce(new Error("agent offline"));
    await renderBadge();
    await expect.poll(() => mocks.inventory.mock.calls.length).toBe(1);
    expect(badge().query()).toBeNull();
    window.dispatchEvent(new Event("focus"));
    await expect.element(badge()).toHaveAttribute("title", "4 in background");
    expect(mocks.inventory).toHaveBeenCalledTimes(2);
  });

  it("lists open panes, then numbered background shells under a divider", async () => {
    await openPopover();
    expect(mocks.inventory).toHaveBeenCalledWith({ executionTargetId: AGENT, after: "" });
    await expect.element(page.getByText("4 live")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Show Server" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open DevWorld 1" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open DevWorld 2" })).toBeVisible();
    await expect.element(page.getByText("/srv/api")).toBeVisible();
    const text = document.body.textContent ?? "";
    for (const hidden of ["bg-", "pty-", "/srv/other", "/srv/old"])
      expect(text).not.toContain(hidden);
  });

  it("attaches a background shell into its own thread and shows it", async () => {
    const navigate = await openPopover();
    await page.getByRole("button", { name: "Open DevWorld 2" }).click();
    expect(navigate).toHaveBeenCalledWith(side);
    await expect.poll(() => ensureTerminal.mock.calls.length).toBeGreaterThan(0);
    expect(mocks.attach).toHaveBeenCalledWith({
      threadId: side,
      terminalId: "bg-b",
      executionTargetId: AGENT,
      resourceId: "pty-bg-b",
      cwd: "/home/me/DevWorld",
    });
    expect(ensureTerminal).toHaveBeenCalledWith(side, "bg-b", {
      open: true,
      active: true,
      restored: true,
    });
  });

  it("stops a background shell with × in its own thread", async () => {
    await openPopover();
    await page.getByRole("button", { name: "Close terminal" }).last().click();
    await expect.poll(() => mocks.stop.mock.calls.length).toBe(1);
    expect(mocks.stop).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: side, terminalId: "bg-c", resourceId: "pty-bg-c" }),
    );
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("confirms Close all once across both sections", async () => {
    await openPopover();
    await page.getByRole("button", { name: "Close all" }).click();
    await expect.element(page.getByText("Close all 4 terminals?")).toBeVisible();
    await expect.element(page.getByText(/1 open, 3 in background\./)).toBeVisible();
    expect(mocks.stop).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Close all" }).click();
    await expect.poll(() => mocks.stop.mock.calls.length).toBe(3);
    await expect.poll(() => mocks.close.mock.calls.length).toBe(1);
    expect(mocks.close).toHaveBeenCalledWith(expect.objectContaining({ terminalId: "pane-1" }));
  });

  it("has no background section or requests for a direct-SSH workspace", async () => {
    await renderBadge("ssh:host=box&transport=direct-ssh");
    await badge().hover();
    await badge().click();
    await expect.element(page.getByRole("button", { name: "Show Server" })).toBeVisible();
    expect(page.getByText(/In background/).query()).toBeNull();
    expect(mocks.inventory).not.toHaveBeenCalled();
  });

  it("shows no background shells, and asks nothing, for a host that is not connected", async () => {
    useRemoteAccessStore.setState({ verifiedExecutionTargetIds: {} });
    useRemoteAccessStore.getState().setExecutionTargetCheck(AGENT, {
      status: "error",
      message: "Unavailable",
      tip: null,
      authMode: null,
      promptLabel: null,
    });
    await renderBadge();
    await badge().click();
    await expect.element(page.getByRole("button", { name: "Show Server" })).toBeVisible();
    expect(page.getByText(/In background/).query()).toBeNull();
    expect(mocks.inventory).not.toHaveBeenCalled();
  });
});
