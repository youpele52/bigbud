import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";

import type { ThreadTerminalLiveness } from "../../stores/terminal/terminalLiveness.store";
import { deriveProjectTitleFromCwd } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import type {
  RunningTerminalIdentity,
  RunningTerminalListRow,
  RunningTerminalState,
} from "./RunningTerminalList.logic";
import type { TerminalClosePrompt } from "./terminalCloseGuard";

/** A remote agent shell as a running-terminal list shows it. */
export interface RemoteTerminalRow extends RunningTerminalListRow {
  readonly session: TerminalRemoteSession;
}

/** Remote terminal discovery and its actions exist only for remote-agent SSH targets. */
export function isRemoteAgentTerminalTarget(target: string | null | undefined): target is string {
  return !!target?.startsWith("ssh:") && !target.includes("transport=direct-ssh");
}

/** Asked before × stops a remote shell that is running a program. */
export const REMOTE_STOP_PROMPT: TerminalClosePrompt = {
  title: "Stop running terminal?",
  describe: (label) =>
    `A process is still running in “${label}”. Stopping ends it and its shell on the server.`,
  confirmLabel: "Stop terminal",
};

/** The pane identity a session maps to, for de-duplication against open panes. */
export function remoteSessionKey(session: Pick<TerminalRemoteSession, "threadId" | "terminalId">) {
  return `${session.threadId}:${session.terminalId}`;
}

/**
 * The dot: the inventory knows only whether the shell exists; this client's liveness adds
 * busy or idle for shells it has seen. Without liveness the shell is just `running`.
 */
function remoteRowState(
  session: TerminalRemoteSession,
  liveness: ThreadTerminalLiveness | undefined,
): RunningTerminalState {
  if (session.status === "unknown") return "unknown";
  const entry = liveness?.[session.terminalId];
  if (!entry) return "running";
  return entry.busy ? "busy" : "idle";
}

/**
 * The selected shells that still exist on the host, named the way the user knows them: the
 * client's name for the terminal, else its folder, else "Terminal". Never the raw id; repeated
 * names are numbered by `numberDuplicateTitles`.
 */
export function remoteTerminalRows(input: {
  readonly sessions: ReadonlyArray<TerminalRemoteSession>;
  readonly include: (session: TerminalRemoteSession) => boolean;
  readonly current?: { readonly threadId: string; readonly terminalId: string } | undefined;
  readonly identify: (threadId: string, terminalId: string) => RunningTerminalIdentity | null;
  readonly liveness: (threadId: string) => ThreadTerminalLiveness | undefined;
  readonly tooltip?: ((session: TerminalRemoteSession) => string | null) | undefined;
}): RemoteTerminalRow[] {
  return input.sessions
    .filter((session) => session.status !== "stopped" && input.include(session))
    .map((session): RemoteTerminalRow => {
      const cwd = session.cwd?.trim() || null;
      const identity = input.identify(session.threadId, session.terminalId) ?? {
        title: cwd ? deriveProjectTitleFromCwd(cwd) : "Terminal",
        agent: null,
      };
      const current =
        input.current?.threadId === session.threadId &&
        input.current.terminalId === session.terminalId;
      return {
        title: identity.title,
        agent: identity.agent,
        fixed: identity.fixed,
        key: session.resourceId,
        order: remoteSessionKey(session),
        session,
        state: remoteRowState(session, input.liveness(session.threadId)),
        detail: cwd,
        tooltip: input.tooltip?.(session) ?? null,
        marker: current ? "This pane" : null,
      };
    });
}

/** Rows "Close idle" stops: only shells this client knows are idle. */
export function idleRemoteTerminals(rows: ReadonlyArray<RemoteTerminalRow>): RemoteTerminalRow[] {
  return rows.filter((row) => row.state === "idle");
}
