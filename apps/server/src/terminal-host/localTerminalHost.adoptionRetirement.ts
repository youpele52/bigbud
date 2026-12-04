import type { RemoteAgentConnectionPool } from "../remote-agent/remoteAgentConnectionPool.ts";
import type {
  LocalTerminalHostAdoption,
  LocalTerminalHostAttachedGeneration,
} from "./localTerminalHost.adopt.ts";
import {
  inventoryLocalTerminalHost,
  retireLocalTerminalHostSshSpawn,
  TerminalHostRetirementError,
} from "./localTerminalHost.retirement.ts";

/**
 * Acknowledged retirement before adoption (cutover §c step 3, finding 7): B adopts a surviving
 * terminal host for local panes only after `retireSshSpawn` confirmed every managed-SSH lease in
 * that host's inventory. A host whose inventory or retirement cannot be confirmed (including one
 * without the retirement capability) is not adopted; it must exit (U12). Non-SSH panes on an
 * adopted host continue.
 *
 * @module localTerminalHost.adoptionRetirement
 */

export type LocalTerminalHostAdoptionGate = (
  attached: ReadonlyArray<LocalTerminalHostAttachedGeneration>,
) => Promise<ReadonlySet<number>>;

export function makeLocalTerminalHostAdoptionGate(input: {
  readonly pool: Pick<RemoteAgentConnectionPool, "getBound">;
  readonly log?: (message: string, detail?: Record<string, unknown>) => void;
}): LocalTerminalHostAdoptionGate {
  return async (attached) => {
    const confirmed = new Set<number>();
    for (const entry of attached) {
      try {
        const inventory = await inventoryLocalTerminalHost({
          pool: input.pool,
          binding: entry.binding,
        });
        if (inventory.truncated)
          throw new TerminalHostRetirementError(
            "terminalHostInventoryInvalid",
            "The terminal host has more panes than one inventory page.",
          );
        const leaseIds = inventory.panes
          .filter((pane) => pane.kind === "managed-ssh")
          .map((pane) => pane.leaseId);
        if (leaseIds.length > 0)
          await retireLocalTerminalHostSshSpawn({
            pool: input.pool,
            binding: entry.binding,
            leaseIds,
          });
        confirmed.add(entry.generation.generation);
      } catch (cause) {
        input.log?.("A terminal host was not adopted: its SSH spawns could not be retired.", {
          generation: entry.generation.name,
          cause: String(cause),
        });
      }
    }
    return confirmed;
  };
}

/** Drops every attached generation the gate did not confirm; it is left running, never adopted. */
export function withoutUnretiredGenerations(
  adoption: LocalTerminalHostAdoption,
  confirmed: ReadonlySet<number>,
): LocalTerminalHostAdoption {
  const refused = adoption.attached.filter((entry) => !confirmed.has(entry.generation.generation));
  if (refused.length === 0) return adoption;
  const admitted =
    adoption.admitted && confirmed.has(adoption.admitted.generation.generation)
      ? adoption.admitted
      : undefined;
  return {
    ...adoption,
    admitted,
    attached: adoption.attached.filter((entry) => confirmed.has(entry.generation.generation)),
    notices: [
      ...adoption.notices,
      ...refused.map((entry) => ({
        generation: entry.generation.generation,
        reason: "incompatible" as const,
        firstTime: true,
        canClose: false,
      })),
    ],
  };
}
