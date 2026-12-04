import type { ProjectId, ThreadId } from "@bigbud/contracts";
import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { useStore } from "../../stores/main";
import { useRemoteReachability } from "../project/WorkspaceKindIcon.logic";
import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import {
  isRemoteAgentTerminalTarget,
  remoteSessionKey,
  remoteTerminalRows,
  type RemoteTerminalRow,
} from "../terminal/RemoteTerminalList.logic";
import { identifyKnownTerminal } from "../terminal/RunningTerminalList.identity";
import {
  prefetchRemoteInventory,
  useRemoteInventoryCache,
} from "../terminal/remoteTerminalInventory.cache";
import { useRemoteTerminals } from "../terminal/useRemoteTerminals";

const NO_SESSIONS: ReadonlyArray<TerminalRemoteSession> = [];
const NO_THREADS: ReadonlyArray<string> = [];

/**
 * Warms the host's inventory when the header mounts and when the window regains focus, so a
 * project whose only shells run in the background still shows a badge (there is no badge to
 * hover until then). The shared cache's freshness window and in-flight request make repeats
 * no-ops: one request per host however many projects use it, and never a poll.
 */
function useWarmRemoteInventory(target: string | undefined): void {
  useEffect(() => {
    if (!target) return;
    const warm = () => void prefetchRemoteInventory(target);
    warm();
    window.addEventListener("focus", warm);
    return () => window.removeEventListener("focus", warm);
  }, [target]);
}

/**
 * A remote-agent workspace's shells running in the background: the host's cached inventory
 * (warmed on mount and focus, refreshed when the popover opens or the badge is hovered, never
 * polled), limited to the project's live threads and minus the terminals already listed as
 * open. Other workspaces get no rows and make no requests.
 */
export function useBackgroundProjectTerminals(input: {
  readonly projectId: ProjectId | null;
  readonly executionTargetId: string | undefined;
  readonly openKeys: ReadonlySet<string>;
}) {
  // A host that is not connected lists nothing and is never asked: a cached inventory from
  // before it dropped would show shells nobody can reach (and is cleared on disconnect).
  const connected = useRemoteReachability(input.executionTargetId ?? "local") === "connected";
  const target =
    connected && input.projectId && isRemoteAgentTerminalTarget(input.executionTargetId)
      ? input.executionTargetId
      : undefined;
  const remote = useRemoteTerminals({ target });
  useWarmRemoteInventory(target);
  const sessions = useRemoteInventoryCache((state) =>
    target ? (state.byTarget[target]?.sessions ?? NO_SESSIONS) : NO_SESSIONS,
  );
  // The inventory spans the host; keep the shells of this project's threads only.
  const threadIds = useStore(
    useShallow((state) => {
      if (sessions.length === 0) return NO_THREADS;
      const ids = new Set(sessions.map((session) => session.threadId));
      return [...ids].filter((id) => {
        const thread = state.sidebarThreadsById[id as ThreadId];
        return (
          thread !== undefined &&
          thread.projectId === input.projectId &&
          thread.archivedAt === null &&
          !thread.deletingAt
        );
      });
    }),
  );
  const projectThreads = new Set(threadIds);
  const store = useTerminalStateStore.getState();
  const liveness = useTerminalLivenessStore.getState().byThreadId;
  const threads = useStore.getState().sidebarThreadsById;
  const rows: RemoteTerminalRow[] = target
    ? remoteTerminalRows({
        sessions,
        include: (session) =>
          projectThreads.has(session.threadId) && !input.openKeys.has(remoteSessionKey(session)),
        identify: (threadId, terminalId) =>
          identifyKnownTerminal(store, threadId as ThreadId, terminalId),
        liveness: (threadId) => liveness[threadId],
        tooltip: (session) => {
          const title = threads[session.threadId as ThreadId]?.title;
          return `Opens in ${title || "Untitled thread"}`;
        },
      })
    : [];
  return {
    target,
    remote,
    rows,
    /** Warms the badge's background count; a fresh cache makes it a no-op. */
    prefetch: () => {
      if (target) void prefetchRemoteInventory(target);
    },
  };
}
