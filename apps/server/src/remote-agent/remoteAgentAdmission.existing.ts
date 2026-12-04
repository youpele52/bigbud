import { openRemoteAgentControl } from "./remoteAgentControl.ts";
import type { RemoteAgentRuntimeBinding } from "./remoteAgentConnectionPool.ts";
import { readyRemoteAgentStableSelection } from "./remoteAgentAdmission.selection.ts";

/**
 * Read the already-selected managed runtime without legacy discovery, update preparation,
 * activation, registry writes, or service restart. Used only by explicit retry actions.
 */
export async function resolveExistingManagedRemoteAgentBinding(
  executionTargetId: string,
): Promise<RemoteAgentRuntimeBinding | undefined> {
  const state = await (await openRemoteAgentControl(executionTargetId)).registry.read();
  if (!state.current) return undefined;
  const selection = readyRemoteAgentStableSelection(state, state.current);
  if (!selection) return undefined;
  const build = state.builds.find((entry) => entry.id === selection.buildId);
  if (!build) return undefined;
  return {
    runtime: build.runtime,
    expectedEpoch: selection.epoch,
    connectionId: state.currentConnectionId ?? build.runtime.generation,
  };
}
