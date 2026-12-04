import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";
import { WorkspaceEntriesError } from "../workspace/Services/WorkspaceEntries.ts";

/** Why a whole-machine (`/`) file-name search failed: it ran out of time, nothing was unreadable. */
export const WHOLE_MACHINE_SEARCH_TIMEOUT_DETAIL =
  "Searching the whole machine (/) didn't finish in time. Choose a narrower folder to search.";

/**
 * The owner reports a whole-machine index it gave up on as `workspaceReadFailed` ("The remote
 * file could not be read."), which misleads at `/`: there the walk skips unreadable folders, so
 * that failure means it ran out of time. Other roots and failures pass through unchanged.
 */
export function explainWholeMachineIndexFailure(
  error: WorkspaceEntriesError,
): WorkspaceEntriesError {
  const cause = error.cause;
  const code = cause instanceof SshOwnerClientOwnerError ? cause.code : undefined;
  if (error.cwd !== "/" || code !== "workspaceReadFailed") return error;
  return new WorkspaceEntriesError({
    cwd: error.cwd,
    operation: error.operation,
    detail: WHOLE_MACHINE_SEARCH_TIMEOUT_DETAIL,
    cause,
  });
}
