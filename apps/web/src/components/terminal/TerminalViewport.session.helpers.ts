import { type FitAddon } from "@xterm/addon-fit";
import { type Terminal } from "@xterm/xterm";
import {
  type ExecutionTargetId,
  type TerminalDropPathMode,
  type ThreadId,
} from "@bigbud/contracts";
import { type MutableRefObject, type RefObject } from "react";

import { readNativeApi } from "../../rpc/nativeApi";
import { useTerminalStateStore } from "../../stores/terminal";
import {
  areDisconnectedTargetsLoaded,
  isExecutionTargetDisconnected,
  REMOTE_EXECUTION_TARGET_DISCONNECTED_MESSAGE,
} from "../../stores/remoteAccess/remoteAccess.store";
import { isSshExecutionTargetId } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import { canTerminalAutoFocus } from "~/lib/terminalFocus";
import { writeSystemMessage } from "./ThreadTerminalDrawer.logic";
import type { TerminalViewportIntake } from "./TerminalViewport.intake";
import { ensureThreadMaterialized } from "../../lib/threadMaterialization";
import { recordTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { releaseUnboundCloseFailure } from "./terminalLifecycle.recovery";
import { preserveTerminalScroll } from "./terminalScrollState";
import { terminalProfileOpenOptions } from "./TerminalViewport.profile";
import { terminalPaneOpen } from "./TerminalViewport.session.restored";
import { mountTerminalRecoveryReplacement } from "./TerminalViewport.session.replacement.ts";
import { deferRecoveryFit, terminalResizeGeometry } from "./terminalRecoveryGeometry";
import {
  hasCurrentTerminalBaseline,
  resolveTerminalViewportSnapshot,
} from "./TerminalViewport.snapshot";

export function releaseTerminalViewRefs(
  view: import("./TerminalViewport.view").TerminalView,
  refs: {
    viewRef: MutableRefObject<import("./TerminalViewport.view").TerminalView | null>;
    fontControllerRef: MutableRefObject<
      import("./TerminalFontController").TerminalFontController | null
    >;
    terminalRef: MutableRefObject<Terminal | null>;
    fitAddonRef: MutableRefObject<FitAddon | null>;
  },
) {
  if (refs.viewRef.current === view) refs.viewRef.current = null;
  if (refs.fontControllerRef.current === view.fontController) refs.fontControllerRef.current = null;
  if (refs.terminalRef.current === view.terminal) refs.terminalRef.current = null;
  if (refs.fitAddonRef.current === view.fitAddon) refs.fitAddonRef.current = null;
  view.dispose();
}

interface TerminalOpenSessionInput {
  readonly disposed: () => boolean;
  readonly terminalRef: MutableRefObject<Terminal | null>;
  readonly fitAddonRef: MutableRefObject<FitAddon | null>;
  readonly intake: TerminalViewportIntake;
  readonly threadId: ThreadId;
  readonly terminalId: string;
  readonly surface?: "drawer" | "panel" | undefined;
  readonly onReplacement?: (
    snapshot: import("@bigbud/contracts/workspace/terminal.ts").TerminalSessionSnapshot,
  ) => void;
  readonly executionTargetId?: ExecutionTargetId | undefined;
  readonly cwd: string;
  readonly runtimeEnv?: Record<string, string> | undefined;
  readonly worktreePathRef: MutableRefObject<string | null | undefined>;
  readonly dropPathModeRef: MutableRefObject<TerminalDropPathMode>;
  readonly waitForTypography: () => Promise<void>;
  readonly autoFocusRef: MutableRefObject<boolean>;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly attachOnly?: boolean | (() => boolean);
  /** Retry of a limit refusal: the host closes this pane first (plan §8.8). */
  readonly evict?: import("@bigbud/contracts/workspace/terminal.limit.ts").TerminalEvictTarget;
  /** Subscribes the view; open waits for the server-side registration so no event is missed. */
  readonly beforeOpen?: () => void | Promise<void>;
  readonly onSnapshot?: (
    snapshot: import("@bigbud/contracts/workspace/terminal.ts").TerminalSessionSnapshot,
  ) => void;
}

export function fitTerminalViewport(input: {
  containerRef: RefObject<HTMLDivElement | null>;
  terminalRef: MutableRefObject<Terminal | null>;
  fitAddonRef: MutableRefObject<FitAddon | null>;
}) {
  const activeTerminal = input.terminalRef.current;
  const activeFitAddon = input.fitAddonRef.current;
  if (!activeTerminal || !activeFitAddon || !hasUsableTerminalViewportSize(input.containerRef))
    return false;
  if (!deferRecoveryFit(activeTerminal, activeFitAddon))
    preserveTerminalScroll(activeTerminal, () => activeFitAddon.fit());
  return true;
}

export function resizeServerTerminal(input: {
  terminalRef: MutableRefObject<Terminal | null>;
  threadId: ThreadId;
  terminalId: string;
}) {
  const activeTerminal = input.terminalRef.current;
  if (!activeTerminal) return;
  const api = readNativeApi();
  if (!api) return;
  void api.terminal
    .resize({
      threadId: input.threadId,
      terminalId: input.terminalId,
      ...terminalResizeGeometry(activeTerminal),
    })
    .catch(() => undefined);
}

export function fitAndResizeServerTerminal(input: {
  containerRef: RefObject<HTMLDivElement | null>;
  terminalRef: MutableRefObject<Terminal | null>;
  fitAddonRef: MutableRefObject<FitAddon | null>;
  threadId: ThreadId;
  terminalId: string;
}) {
  if (fitTerminalViewport(input)) resizeServerTerminal(input);
}

export function hasUsableTerminalViewportSize(containerRef: RefObject<HTMLDivElement | null>) {
  const mountElement = containerRef.current;
  if (!mountElement) return false;
  const { width, height } = mountElement.getBoundingClientRect();
  const visibility = getComputedStyle(mountElement).visibility;
  return width >= 32 && height >= 32 && visibility !== "hidden" && visibility !== "collapse";
}

export async function openTerminalSession(input: TerminalOpenSessionInput): Promise<boolean> {
  const api = readNativeApi();
  if (!api) {
    return false;
  }
  // Remote terminals wait (startup recovery retries) until the disconnect list has loaded.
  if (isSshExecutionTargetId(input.executionTargetId) && !areDisconnectedTargetsLoaded()) {
    return false;
  }
  const activeTerminal = input.terminalRef.current;
  if (!activeTerminal || !input.fitAddonRef.current) return true;
  await input.waitForTypography();
  if (input.disposed()) return true;
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
  if (input.disposed()) return true;
  if (!hasUsableTerminalViewportSize(input.containerRef)) {
    return false;
  }
  fitTerminalViewport(input);
  // Subscribe immediately before the snapshot request, not during font/layout waits.
  await input.beforeOpen?.();
  if (input.disposed()) return true;
  const attachOnly = () =>
    typeof input.attachOnly === "function" ? input.attachOnly() : Boolean(input.attachOnly);
  if (!attachOnly()) await ensureThreadMaterialized(input.threadId);
  if (input.disposed()) return true;
  // Lifecycle ownership can change during font/layout, subscription or materialization waits.
  const viewOnly = attachOnly();
  if (viewOnly && !api.terminal.snapshot) {
    throw new Error(
      "View-only recovery is unavailable. Upgrade the server; the running process was not restarted.",
    );
  }
  const viewed = viewOnly
    ? await api.terminal.snapshot!({
        threadId: input.threadId,
        terminalId: input.terminalId,
      }).catch((error: unknown) => {
        // Only a released refused close with no remaining attach-only owner may open.
        if (releaseUnboundCloseFailure({ ...input, error }) && !attachOnly()) return null;
        throw error;
      })
    : null;
  if (input.disposed()) return true;
  if (!viewed && viewOnly) {
    await ensureThreadMaterialized(input.threadId);
    if (input.disposed()) return true;
    // A close or restart begun during materialization owns the pane again.
    if (attachOnly()) return false;
  }
  // Never auto-open a terminal on a user-disconnected SSH target; Connect clears the flag.
  if (!viewed && isExecutionTargetDisconnected(input.executionTargetId))
    throw new Error(REMOTE_EXECUTION_TARGET_DISCONNECTED_MESSAGE);
  // Restored panes only reattach (plan D1): the server never respawns them.
  const pane = await terminalPaneOpen(input.threadId, input.terminalId);
  if (input.disposed()) return true;
  const opened =
    viewed ??
    (await pane.settle(
      api.terminal.open({
        ...terminalProfileOpenOptions(input.threadId, input.terminalId),
        ...pane.options,
        threadId: input.threadId,
        terminalId: input.terminalId,
        ...(input.executionTargetId ? { executionTargetId: input.executionTargetId } : {}),
        cwd: input.cwd,
        ...(input.worktreePathRef.current !== undefined
          ? { worktreePath: input.worktreePathRef.current }
          : {}),
        cols: activeTerminal.cols,
        rows: activeTerminal.rows,
        ...(input.runtimeEnv ? { env: input.runtimeEnv } : {}),
        ...(input.evict ? { evict: input.evict } : {}),
      }),
    ));
  if (input.disposed()) return true;
  if (opened === null) {
    pane.drop();
    return true;
  }
  if (
    mountTerminalRecoveryReplacement({
      requestedTerminalId: input.terminalId,
      ...(input.surface ? { surface: input.surface } : {}),
      snapshot: opened,
      ...(input.onReplacement ? { onReplacement: input.onReplacement } : {}),
    })
  )
    return true;
  const snapshot = await resolveTerminalViewportSnapshot(opened, {
    localUpdatedAt: () => input.intake.snapshotUpdatedAt,
    disposed: input.disposed,
    refresh: api.terminal.snapshot
      ? () => api.terminal.snapshot!({ threadId: input.threadId, terminalId: input.terminalId })
      : undefined,
  });
  if (!snapshot || input.disposed()) return true;
  if (!recordTerminalLaunch(snapshot)) {
    if (!hasCurrentTerminalBaseline(snapshot, input.intake.snapshotUpdatedAt))
      throw new Error(
        "Terminal changed while reconnecting. Reload the view to fetch current output.",
      );
    // A newer streamed baseline may already be staged; open it without adopting old metadata.
    await input.intake.hydrate(snapshot);
    return true;
  }
  input.onSnapshot?.(snapshot);
  // The host closed it, or a restored pane has nothing to show: the pane goes, never respawned.
  if (pane.ended(snapshot)) {
    pane.drop();
    return true;
  }
  if (snapshot.status === "error" || snapshot.pid === null) {
    throw new Error(
      "The terminal did not start. Check the target and shell configuration, then retry startup.",
    );
  }
  useTerminalStateStore.getState().hydrateTerminalAgentFromSnapshot(snapshot);
  if (
    input.intake.snapshotUpdatedAt === null ||
    snapshot.updatedAt >= input.intake.snapshotUpdatedAt
  ) {
    input.dropPathModeRef.current = snapshot.dropPathMode;
  }
  await input.intake.hydrate(snapshot);
  if (input.disposed()) return true;
  // Resize requests made while open was pending may have reached a not-yet-running
  // PTY. Reconcile current geometry after replay, rather than leaving open's old size.
  fitAndResizeServerTerminal(input);
  if (input.autoFocusRef.current && canTerminalAutoFocus()) {
    window.requestAnimationFrame(() => {
      if (!input.disposed() && canTerminalAutoFocus()) {
        activeTerminal.focus();
      }
    });
  }
  return true;
}

export function writeTerminalOpenFailure(terminal: Terminal, error: unknown) {
  writeSystemMessage(terminal, error instanceof Error ? error.message : "Failed to open terminal");
}
