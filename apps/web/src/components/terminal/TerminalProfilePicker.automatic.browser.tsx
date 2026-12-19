import "../../index.css";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import {
  bindTerminalLaunch,
  recordTerminalLaunch,
  forgetTerminalLaunch,
} from "../../lib/terminalLaunchBinding";
import { TerminalProfilePicker } from "./TerminalProfilePicker";
const mocks = vi.hoisted(() => ({ shellProfiles: vi.fn() }));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ terminal: { shellProfiles: mocks.shellProfiles } }),
}));
const threadId = ThreadId.makeUnsafe("automatic-browser");
const host = { kind: "ssh", hostId: "remote" } as const;
afterEach(() => {
  forgetTerminalLaunch(threadId, "failed");
  vi.clearAllMocks();
});
it("offers explicit Automatic without session, inventory, or a successful snapshot", async () => {
  bindTerminalLaunch(threadId, "failed", {
    cwd: "/original",
    executionTargetId: "ssh:original",
    worktreePath: null,
  });
  mocks.shellProfiles.mockRejectedValue(new Error("No server session"));
  const onNewTerminal = vi.fn();
  const screen = await render(
    <TerminalProfilePicker threadId={threadId} terminalId="failed" onNewTerminal={onNewTerminal} />,
  );
  await screen.getByRole("button", { name: "Terminal actions" }).click();
  // A discovery failure is a non-fatal notice (amber status), not a red alert.
  await expect.element(screen.getByRole("status")).toMatchTextContent("No server session");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await screen.getByRole("menuitem", { name: "Open Automatic terminal" }).click();
  expect(onNewTerminal).toHaveBeenCalledWith({
    shellSelection: { kind: "legacy-auto" },
    source: { terminalId: "failed", runtimeGeneration: undefined },
  });
  await screen.unmount();
});
it("offers the default login shell under New terminal when discovery fails", async () => {
  bindTerminalLaunch(threadId, "failed", {
    cwd: "/original",
    executionTargetId: "ssh:host=dev-1&transport=agent",
    worktreePath: null,
  });
  mocks.shellProfiles.mockRejectedValue(
    Object.assign(new Error("The terminal could not run on this workspace's host."), {
      // Server text is value-free; the menu names the pane's host.
      detail: "Couldn't list the shells on this SSH host (the host did not answer in time).",
    }),
  );
  const onNewTerminal = vi.fn();
  const screen = await render(
    <TerminalProfilePicker threadId={threadId} terminalId="failed" onNewTerminal={onNewTerminal} />,
  );
  await screen.getByRole("button", { name: "Terminal actions" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toMatchTextContent("Couldn't list the shells on dev-1 (the host did not answer in time).");
  await expect.element(screen.getByText(/Refresh profiles and retry/)).not.toBeInTheDocument();
  const submenu = screen.getByRole("menuitem", { name: "New terminal", exact: true });
  await expect.element(submenu).toBeEnabled();
  await submenu.click();
  await screen.getByRole("menuitem", { name: "Default login shell" }).click();
  expect(onNewTerminal).toHaveBeenCalledExactlyOnceWith({
    shellSelection: { kind: "legacy-auto" },
    source: { terminalId: "failed", runtimeGeneration: undefined },
  });
  await screen.unmount();
});
it.each([
  { exactProfileLaunchesEnabled: false, runtimeGeneration: "current" },
  { runtimeGeneration: "current" },
  { exactProfileLaunchesEnabled: true, runtimeGeneration: "stale" },
])("keeps exact actions closed without current server permission: %j", async (capability) => {
  recordTerminalLaunch({
    threadId,
    terminalId: "failed",
    cwd: "/original",
    executionTargetId: "ssh:original",
    worktreePath: null,
    status: "running",
    pid: 10,
    history: "",
    exitCode: null,
    exitSignal: null,
    dropPathMode: "posix",
    updatedAt: "2026-11-11T00:00:00Z",
    runtimeGeneration: "current",
  });
  mocks.shellProfiles.mockResolvedValue({ host, profiles: [], ...capability });
  const screen = await render(
    <TerminalProfilePicker threadId={threadId} terminalId="failed" onNewTerminal={vi.fn()} />,
  );
  await screen.getByRole("button", { name: "Terminal actions" }).click();
  // New terminal stays available for the default login shell; exact profiles stay closed.
  await expect
    .element(screen.getByRole("menuitem", { name: "New terminal", exact: true }))
    .toBeEnabled();
  await expect.element(screen.getByRole("menuitem", { name: "Change shell" })).toBeDisabled();
  await expect
    .element(screen.getByRole("menuitem", { name: "Open Automatic terminal" }))
    .toBeEnabled();
  await screen.unmount();
});
