import { WORKSPACE_RECOVERY_WINDOW_MS } from "../../constants/workspaceRecovery";

/**
 * How long the SSH owner lets a whole-machine (`/`) file-name walk run before it answers with
 * what it found so far (`WHOLE_MACHINE_BUDGET` in the owner's `transport/workspace/index.rs`).
 */
export const WHOLE_MACHINE_SEARCH_BUDGET_SECONDS = 20;

const WAIT_SECONDS = WORKSPACE_RECOVERY_WINDOW_MS / 1_000;
const RAN_OUT_OF_TIME = /didn[’']t finish in time|did not respond within|timed out/i;

/** A workspace rooted at the remote machine's root, searched as a whole machine. */
export function isWholeMachineRoot(root: string | null | undefined): boolean {
  return root === "/";
}

/** Shown under a whole-machine search's results when the walk stopped before covering all of it. */
export function wholeMachineSearchNotice(input: {
  readonly root: string | null | undefined;
  readonly truncated: boolean;
}): string | null {
  if (!isWholeMachineRoot(input.root) || !input.truncated) return null;
  return `Searching the whole machine (/) stops after ${WHOLE_MACHINE_SEARCH_BUDGET_SECONDS} seconds, so results may be incomplete. Open a narrower folder to search all of it.`;
}

/**
 * A whole-machine search that ran out of time, explained neutrally instead of as a broken
 * workspace ("Couldn’t load workspace files."). Other roots and failures keep the usual status.
 */
export function wholeMachineSearchTimeout(
  root: string | null | undefined,
  error: string | null,
): string | null {
  if (!isWholeMachineRoot(root) || !error || !RAN_OUT_OF_TIME.test(error)) return null;
  return `Searching the whole machine (/) didn’t finish within ${WAIT_SECONDS} seconds. Open a narrower folder, such as your home folder, to search it.`;
}
