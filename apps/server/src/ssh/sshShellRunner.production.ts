import { Effect } from "effect";

import {
  ThreadShellRunnerError,
  type ThreadShellRunnerShape,
} from "../shell/Services/ThreadShellRunner.ts";
import type { PickerProofBoundTarget } from "./sshOwnerPickerProof.client.session.types.ts";
import { shellLeaseAdmits } from "./sshOwnerPickerProof.codec.shellLease.ts";
import type { TargetBinding } from "./sshOwnerPickerProof.client.session.bind.ts";
import {
  readSshOwnerProductionOwner,
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { OWNER_REATTACH_WAIT_MS, withOwnerReattach } from "./sshOwnerProductionRetry.ts";
import { sshHostLabel } from "./sshHostLabel.ts";
import { boundedTimeout, ownerShellError, truncateShellOutput } from "./sshShellRunner.owner.ts";

/**
 * W2 T-shell production sources. Under production activation the thread shell,
 * the provider workspace shell and the ACP command run as owner exec leases on
 * the exact target (`resolveProductionTargetDescriptor` through the registry),
 * with that target's own trust and identity. There is no legacy fallback: a
 * missing owner or an unresolvable target is a typed refusal before any launch.
 *
 * @module sshShellRunner.production
 */
export type ProductionOwnerSource = () => SshOwnerProductionRegistration | undefined;

export class ProductionShellUnavailableError extends Error {
  constructor(detail: string) {
    super(`The command could not be run: ${detail}. Nothing was started.`);
    this.name = "ProductionShellUnavailableError";
  }
}

async function boundOn(
  live: SshOwnerProductionRegistration,
  executionTargetId: string,
  binding: TargetBinding,
): Promise<PickerProofBoundTarget> {
  const descriptor = await live.descriptorFor(executionTargetId).catch((cause: unknown) => {
    const reason =
      cause instanceof Error && "reason" in cause ? String(cause.reason) : "unresolved target";
    throw new ProductionShellUnavailableError(
      `the SSH settings for ${sshHostLabel(executionTargetId)} could not be used (${reason})`,
    );
  });
  return live.handle.target(descriptor, binding);
}

/** The live owner's bound target for one runtime target id, read per call. */
export async function productionShellTarget(
  owner: ProductionOwnerSource,
  executionTargetId: string,
  /** The caller's cancellation: it reaches the target's connection waits and the queue. */
  signal?: AbortSignal,
): Promise<PickerProofBoundTarget> {
  const live = owner();
  if (!live)
    throw new ProductionShellUnavailableError("bigbud's SSH connection service is not running");
  return boundOn(live, executionTargetId, { signal });
}

/**
 * Runs `use` on the live owner's bound target, across an owner loss: a request that never
 * reached the owner waits for the respawned owner and runs once there; an unsafe request that
 * reached the owner is never repeated (`withOwnerReattach`).
 */
export async function withProductionShellTarget<A>(
  owner: ProductionOwnerSource,
  executionTargetId: string,
  use: (bound: PickerProofBoundTarget) => Promise<A>,
  signal?: AbortSignal,
): Promise<A> {
  if (!owner() && !sshOwnerProductionRecentlyLost(OWNER_REATTACH_WAIT_MS))
    throw new ProductionShellUnavailableError("bigbud's SSH connection service is not running");
  return withOwnerReattach(
    owner,
    async (live, dispatches) => use(await boundOn(live, executionTargetId, { signal, dispatches })),
    signal === undefined ? {} : { signal },
  );
}

/**
 * Thread shell: the backend-resolved thread cwd is both the authorized root and
 * the start directory. One active command per thread, 30 s default / 120 s
 * ceiling, 8 MiB buffered output; abort kills only this lease.
 */
export function makeProductionShellRunner(
  executionTargetId: string,
  owner: ProductionOwnerSource = readSshOwnerProductionOwner,
): ThreadShellRunnerShape {
  const activeThreads = new Set<string>();
  return {
    isActive: (threadId) => Effect.sync(() => activeThreads.has(threadId)),
    run: (input) =>
      Effect.tryPromise({
        try: async (signal) => {
          if (activeThreads.has(input.threadId)) {
            throw new Error("A direct SSH shell command is already running for this thread.");
          }
          if (!shellLeaseAdmits(input.cwd, input.cwd)) {
            throw new Error("The remote shell cwd is not an exact absolute workspace path.");
          }
          activeThreads.add(input.threadId);
          try {
            const result = await withProductionShellTarget(
              owner,
              executionTargetId,
              (bound) =>
                bound.runThreadShell(
                  {
                    workspaceRoot: input.cwd,
                    cwd: input.cwd,
                    threadId: input.threadId,
                    command: input.command,
                    timeoutMs: boundedTimeout(input.timeoutMs),
                  },
                  signal,
                ),
              signal,
            );
            const { output } = truncateShellOutput(result.output);
            if (output.length > 0) input.onOutputChunk?.(output);
            return { output, exitCode: result.exitCode };
          } finally {
            activeThreads.delete(input.threadId);
          }
        },
        catch: (cause) =>
          new ThreadShellRunnerError({ message: ownerShellError(cause, executionTargetId), cause }),
      }),
    closeThread: () => Effect.void,
  };
}
