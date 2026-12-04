import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";
import { projectScriptCwd } from "@bigbud/shared/projectScripts";

import { readTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { useStore } from "../../stores/main";

export const MISSING_TERMINAL_CWD =
  "Reopen this terminal from its original workspace to recover its saved directory.";

/**
 * The folders to try, in order, for a confirmed Stop. Owners recorded before the agent saved a
 * cwd have none, but Stop discards the pane, so the owning thread's workspace is a safe
 * stand-in: the server fences the shell by its resource ID, never by folder, and Stop never
 * starts a shell. The thread's worktree comes before the project folder; if the worktree is
 * gone from the host, the project folder is tried next. Attach stays strict because it would
 * bind the pane to the guessed folder.
 */
export function remoteStopCwds(
  row: TerminalRemoteSession,
  currentPaneCwd?: string | undefined,
): string[] {
  const candidates: Array<string | null | undefined> = [
    row.cwd?.trim(),
    currentPaneCwd,
    readTerminalLaunch(row.threadId as ThreadId, row.terminalId)?.cwd,
  ];
  const state = useStore.getState();
  const thread = state.threads.find((candidate) => candidate.id === row.threadId);
  const projectId =
    thread?.projectId ?? state.sidebarThreadsById[row.threadId as ThreadId]?.projectId;
  const project = state.projects.find((candidate) => candidate.id === projectId);
  if (project) {
    candidates.push(
      projectScriptCwd({
        project: { cwd: project.cwd },
        worktreePath: thread?.worktreePath ?? null,
      }),
      project.cwd,
    );
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value) seen.add(value);
  }
  return [...seen];
}

/** Tries each folder until the server accepts the Stop; the last failure is the one reported. */
export async function stopWithCwds(
  cwds: ReadonlyArray<string>,
  stop: (cwd: string) => Promise<void>,
): Promise<void> {
  if (cwds.length === 0) throw new Error(MISSING_TERMINAL_CWD);
  let last: unknown;
  for (const cwd of cwds) {
    try {
      await stop(cwd);
      return;
    } catch (cause) {
      last = cause;
    }
  }
  throw last;
}

function reasonOf(cause: unknown): string {
  return cause instanceof Error && cause.message.trim()
    ? cause.message.trim()
    : "The host did not confirm the stop.";
}

/** One message for a bulk close: how many failed, then each distinct reason with its count. */
export function stopFailureMessage(failures: ReadonlyArray<unknown>): string {
  const counts = new Map<string, number>();
  for (const failure of failures) {
    const reason = reasonOf(failure);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  if (failures.length === 1) return [...counts.keys()][0] ?? "";
  const reasons = [...counts].map(([reason, count]) =>
    counts.size === 1 ? reason : `${reason} (${count})`,
  );
  return `${failures.length} terminals were not stopped. ${reasons.join(" ")}`;
}

/** Stops each row in turn; one unstoppable shell never blocks the rest of a bulk close. */
export async function stopEach<Row>(
  rows: ReadonlyArray<Row>,
  stop: (row: Row) => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const row of rows) {
    try {
      await stop(row);
    } catch (cause) {
      failures.push(cause);
    }
  }
  if (failures.length === 0) return;
  throw new Error(stopFailureMessage(failures));
}
