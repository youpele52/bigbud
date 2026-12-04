import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type {
  TerminalRemoteInventory,
  TerminalRemoteSession,
} from "@bigbud/contracts/workspace/terminal.remote.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  readTerminalLaunch,
  recordTerminalLaunch,
  subscribeTerminalLaunch,
} from "../../lib/terminalLaunchBinding";
import { readNativeApi } from "../../rpc/nativeApi";
import { useComposerDraftStore } from "../../stores/composer";
import { useProjectById, useThreadById } from "../../stores/main";
import { useTerminalStateStore } from "../../stores/terminal";
import { toastManager } from "../ui/toast.manager";
import { isRemoteAgentTerminalTarget } from "./RemoteTerminalList.logic";
import { rememberRemoteInventory } from "./remoteTerminalInventory.cache";
import {
  MISSING_TERMINAL_CWD,
  remoteStopCwds,
  stopEach,
  stopWithCwds,
} from "./remoteTerminalStop.logic";
import { isTerminalBusy } from "./terminalCloseGuard";
import { withTerminalLifecycleDeadline } from "./terminalLifecycle.operations";
import { resolveTerminalExecutionTargetId } from "./useThreadTerminalDrawer";

/** The pane's remote-agent target, or undefined for local and direct-SSH terminals. */
export function useRemoteAgentTerminalTarget(
  threadId: ThreadId,
  terminalId: string,
): string | undefined {
  const thread = useThreadById(threadId);
  const draft = useComposerDraftStore((state) => state.draftThreadsByThreadId[threadId]);
  const project = useProjectById(thread?.projectId ?? draft?.projectId);
  const launch = useSyncExternalStore(
    subscribeTerminalLaunch,
    () => readTerminalLaunch(threadId, terminalId),
    () => undefined,
  );
  const target =
    launch?.executionTargetId ??
    resolveTerminalExecutionTargetId({ serverThread: thread, project });
  return isRemoteAgentTerminalTarget(target) ? target : undefined;
}

type RemoteTerminalAction = "attach" | "stop" | "detach";

const FAILURE_TITLE: Record<RemoteTerminalAction, string> = {
  attach: "Could not open the remote terminal",
  stop: "Could not stop the remote terminal",
  detach: "Could not keep the terminal running in the background",
};

function removePane(threadId: ThreadId, terminalId: string) {
  const store = useTerminalStateStore.getState();
  store.closeTerminal(threadId, terminalId);
  store.closePanelTerminal(threadId, terminalId);
}

/**
 * Discovery and confirmed actions on one remote-agent host's shells. Mount it where it outlives
 * the menu or popover, keyed by target (and pane, when there is one): a late reply never touches
 * a replaced pane (each action re-checks the pane's runtime generation), every request has a
 * deadline, and one action runs at a time. Attach and stop act in each shell's own thread.
 * `threadId`/`terminalId` name the current pane, for Detach and its saved folder; the sidebar
 * has none.
 */
export function useRemoteTerminals({
  threadId,
  terminalId,
  target,
}: {
  threadId?: ThreadId | undefined;
  terminalId?: string | undefined;
  target: string | undefined;
}) {
  const [page, setPage] = useState<TerminalRemoteInventory>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const request = useRef(0);
  const actionPending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const requestCounter = request;
    return () => {
      mounted.current = false;
      requestCounter.current++;
    };
  }, []);
  const launch = useSyncExternalStore(
    subscribeTerminalLaunch,
    () => (threadId && terminalId ? readTerminalLaunch(threadId, terminalId) : undefined),
    () => undefined,
  );

  const refresh = async (after = "") => {
    if (actionPending.current || !target) return;
    const api = readNativeApi();
    const current = ++request.current;
    setBusy(true);
    setError(undefined);
    try {
      if (!api?.terminal.remoteInventory)
        throw new Error("This backend does not support terminal discovery.");
      const result = await withTerminalLifecycleDeadline(
        api.terminal.remoteInventory({ executionTargetId: target, after }),
      );
      if (!after) rememberRemoteInventory(target, result.sessions);
      if (mounted.current && current === request.current) setPage(result);
    } catch (cause) {
      if (mounted.current && current === request.current)
        setError(cause instanceof Error ? cause.message : "Terminal inventory is unavailable.");
    } finally {
      if (mounted.current && current === request.current) setBusy(false);
    }
  };

  /** One confirmed attach or stop; the pane changes only if its view is still the one we saw. */
  const runOne = async (action: "attach" | "stop", row: TerminalRemoteSession) => {
    const api = readNativeApi();
    if (!api || !target) throw new Error("Backend connection is unavailable.");
    // The server routes a shell by its owning thread, so it is attached or stopped there.
    const owner = row.threadId as ThreadId;
    const expectedView = readTerminalLaunch(owner, row.terminalId)?.runtimeGeneration;
    const viewIsCurrent = () =>
      mounted.current &&
      readTerminalLaunch(owner, row.terminalId)?.runtimeGeneration === expectedView;
    const isCurrentPane = row.threadId === threadId && row.terminalId === terminalId;
    const base = {
      threadId: owner,
      terminalId: row.terminalId,
      executionTargetId: target,
      resourceId: row.resourceId,
    };
    if (action === "stop") {
      const remoteStop = api.terminal.remoteStop;
      if (!remoteStop) throw new Error("This backend does not support confirmed Stop.");
      // One resolver owns the folder order; a stale worktree falls back to the project folder.
      await stopWithCwds(remoteStopCwds(row, isCurrentPane ? launch?.cwd : undefined), (cwd) =>
        withTerminalLifecycleDeadline(remoteStop({ ...base, cwd })),
      );
      if (viewIsCurrent()) removePane(owner, row.terminalId);
      return;
    }
    const cwd = row.cwd ?? (isCurrentPane ? launch?.cwd : undefined);
    if (!cwd) throw new Error(MISSING_TERMINAL_CWD);
    const input = { ...base, cwd };
    if (!api.terminal.remoteAttach)
      throw new Error("This backend does not support attach-only recovery.");
    const snapshot = await withTerminalLifecycleDeadline(api.terminal.remoteAttach(input));
    if (!viewIsCurrent()) return;
    recordTerminalLaunch(snapshot);
    const store = useTerminalStateStore.getState();
    store.hydrateTerminalAgentFromSnapshot(snapshot);
    // Attached above: the pane only reattaches and never respawns (D1).
    store.ensureTerminal(owner, row.terminalId, { open: true, active: true, restored: true });
  };

  const detachCurrent = async () => {
    const api = readNativeApi();
    if (!api) throw new Error("Backend connection is unavailable.");
    if (!threadId || !terminalId) throw new Error("Open the terminal before detaching it.");
    const expectedView = readTerminalLaunch(threadId, terminalId)?.runtimeGeneration;
    if (!api.terminal.remoteDetach || !launch?.runtimeGeneration)
      throw new Error("Reconnect this terminal before detaching it.");
    await withTerminalLifecycleDeadline(
      api.terminal.remoteDetach({
        threadId,
        terminalId,
        expectedGeneration: launch.runtimeGeneration,
      }),
    );
    const viewIsCurrent =
      mounted.current &&
      readTerminalLaunch(threadId, terminalId)?.runtimeGeneration === expectedView;
    if (viewIsCurrent) removePane(threadId, terminalId);
  };

  /** Runs one action at a time, reports failures as error toasts, then rediscovers. */
  const perform = async (
    action: RemoteTerminalAction,
    work: () => Promise<void>,
  ): Promise<boolean> => {
    if (busy || actionPending.current) return false;
    actionPending.current = true;
    request.current++;
    setBusy(true);
    setError(undefined);
    try {
      await work();
      actionPending.current = false;
      if (mounted.current) await refresh();
      return true;
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: FAILURE_TITLE[action],
        description:
          cause instanceof Error
            ? cause.message
            : "Terminal action is unconfirmed. Reconnect to inspect it.",
      });
      return false;
    } finally {
      actionPending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return {
    page,
    error,
    busy,
    /** Detach needs the pane's confirmed runtime generation. */
    canDetach: !!launch?.runtimeGeneration,
    refresh: (after?: string) => void refresh(after),
    attach: (row: TerminalRemoteSession) => perform("attach", () => runOne("attach", row)),
    stop: (row: TerminalRemoteSession) => perform("stop", () => runOne("stop", row)),
    /** "Close all" / "Close idle": stops each in turn, then reports any failures together. */
    stopMany: (rows: ReadonlyArray<TerminalRemoteSession>, options?: { skipBusy?: boolean }) =>
      perform("stop", () =>
        stopEach(rows, async (row) => {
          // A shell that turned busy since the list rendered is skipped, never stopped by "idle".
          if (options?.skipBusy && isTerminalBusy(row.threadId, row.terminalId)) return;
          await runOne("stop", row);
        }),
      ),
    detach: () => perform("detach", detachCurrent),
  };
}
