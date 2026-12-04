import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { terminalEventBufferKey, useTerminalStateStore } from "../../stores/terminal";
import { openTerminalSession } from "./TerminalViewport.session.helpers";

const api = vi.hoisted(() => ({ terminal: { open: vi.fn(), snapshot: vi.fn() } }));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../../lib/threadMaterialization", () => ({ ensureThreadMaterialized: vi.fn() }));
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./terminalRecoveryGeometry", () => ({
  deferRecoveryFit: () => true,
  terminalResizeGeometry: () => ({ cols: 80, rows: 24 }),
}));
vi.mock("../../stores/remoteAccess/remoteAccess.store", () => ({
  areDisconnectedTargetsLoaded: () => true,
  isExecutionTargetDisconnected: () => false,
  REMOTE_EXECUTION_TARGET_DISCONNECTED_MESSAGE: "disconnected",
}));

const threadId = ThreadId.makeUnsafe("replacement-open");
const originalTerminalId = "terminal-old";
const replacementId = "terminal-ssh-recovery-0123456789abcdef0123456789abcdef";
const replacement: TerminalSessionSnapshot = {
  recoveryReplacement: { originalTerminalId, reason: "unsafe-reattach" },
  threadId,
  terminalId: replacementId,
  executionTargetId: "ssh:host=recovery&transport=direct-ssh",
  dropPathMode: "posix",
  cwd: "/workspace",
  worktreePath: null,
  status: "running",
  pid: 73,
  runtimeGeneration: "fresh",
  runtimeEnv: {},
  transportOutcome: { actualTransport: "direct-ssh", attemptedAgent: false },
  history: "",
  exitCode: null,
  exitSignal: null,
  updatedAt: "2026-12-03T00:00:00.000Z",
};

const input = () =>
  ({
    disposed: () => false,
    terminalRef: { current: { cols: 80, rows: 24 } },
    fitAddonRef: { current: { fit: vi.fn() } },
    intake: { snapshotUpdatedAt: null, hydrate: vi.fn() },
    threadId,
    terminalId: originalTerminalId,
    surface: "drawer",
    executionTargetId: "ssh:host=recovery&transport=direct-ssh",
    cwd: "/workspace",
    worktreePathRef: { current: undefined },
    dropPathModeRef: { current: "posix" },
    waitForTypography: async () => undefined,
    autoFocusRef: { current: false },
    containerRef: {
      current: { getBoundingClientRect: () => ({ width: 800, height: 400 }) },
    },
  }) as unknown as Parameters<typeof openTerminalSession>[0];

beforeEach(() => {
  vi.stubGlobal("window", { requestAnimationFrame: (callback: () => void) => callback() });
  vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
  useTerminalStateStore.setState({ terminalStateByThreadId: {}, panelTerminalStateByThreadId: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  forgetTerminalLaunch(threadId, originalTerminalId);
  forgetTerminalLaunch(threadId, replacementId);
  useTerminalStateStore.setState({ terminalStateByThreadId: {}, panelTerminalStateByThreadId: {} });
});

describe("terminal recovery replacement mount", () => {
  it("mounts the effective replacement ID while preserving the original pane", async () => {
    api.terminal.open.mockResolvedValueOnce(replacement);
    useTerminalStateStore
      .getState()
      .ensureTerminal(threadId, originalTerminalId, { open: true, active: true });
    const onSnapshot = vi.fn();
    const onReplacement = vi.fn();

    await expect(openTerminalSession({ ...input(), onSnapshot, onReplacement })).resolves.toBe(
      true,
    );

    expect(onReplacement).toHaveBeenCalledExactlyOnceWith(replacement);
    expect(onSnapshot).not.toHaveBeenCalled();
    const state = useTerminalStateStore.getState().terminalStateByThreadId[threadId];
    expect(state?.terminalIds).toContain(originalTerminalId);
    expect(state?.terminalIds).toContain(replacementId);
    expect(state?.activeTerminalId).toBe(replacementId);
    expect(
      useTerminalStateStore.getState().terminalRecoveryReplacementsByKey[
        terminalEventBufferKey(threadId, replacementId)
      ],
    ).toEqual(replacement.recoveryReplacement);
  });
});
