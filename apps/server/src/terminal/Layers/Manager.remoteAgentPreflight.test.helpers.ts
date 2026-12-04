import type { getConfiguredRemoteAgentComposition } from "../../remote-agent/remoteAgentDefault.ts";
import type { resolveExistingManagedRemoteAgentBinding } from "../../remote-agent/remoteAgentAdmission.existing.ts";

/**
 * Agent-target spawns without a pinned launch preflight the existing managed runtime. Tests that
 * are not about that preflight use this ready, non-owned runtime instead of real control state.
 */
export const readyExistingRemoteAgentComposition = {
  managed: true,
  ptyResolver: {},
  pool: { getBound: async () => ({}) },
} as unknown as NonNullable<ReturnType<typeof getConfiguredRemoteAgentComposition>>;

export const readyExistingRemoteAgentBinding = {
  runtime: { generation: "existing", version: "0.1.0" },
  expectedEpoch: "epoch-1",
  connectionId: "connection-1",
} as unknown as NonNullable<Awaited<ReturnType<typeof resolveExistingManagedRemoteAgentBinding>>>;

type RemoteAgentDefaultModule = typeof import("../../remote-agent/remoteAgentDefault.ts");

/** `vi.mock` factory for remoteAgentDefault.ts with a ready existing runtime. */
export async function readyRemoteAgentDefaultModule(
  importOriginal: () => Promise<RemoteAgentDefaultModule>,
): Promise<RemoteAgentDefaultModule> {
  return {
    ...(await importOriginal()),
    getConfiguredRemoteAgentComposition: () => readyExistingRemoteAgentComposition,
  };
}

/** `vi.mock` factory for remoteAgentAdmission.existing.ts with a ready binding. */
export function readyRemoteAgentAdmissionExistingModule() {
  return {
    resolveExistingManagedRemoteAgentBinding: async () => readyExistingRemoteAgentBinding,
  };
}
