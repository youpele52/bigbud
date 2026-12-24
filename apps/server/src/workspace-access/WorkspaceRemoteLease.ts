import { Effect } from "effect";
import type {
  RemoteAgentConnectionPool,
  RemoteAgentRuntimeBinding,
} from "../remote-agent/remoteAgentConnectionPool.ts";
import { isRemoteAgentTargetRemoving } from "../remote-agent/remoteAgentConnectionPool.removal.ts";
import {
  installedRemoteAgentStartup,
  installedRemoteAgentStartupRefusal,
} from "../remote-agent/remoteAgentInstalledStartup.state.ts";
import type { RemoteAgentConnectionBindings } from "../remote-agent/remoteAgentOwners.ts";
import { remoteAgentRuntimeEqual } from "../remote-agent/remoteAgentRuntime.ts";
import { isSshTargetDisconnected } from "../ssh/sshTargetDisconnects.ts";

export type WorkspaceRemotePool = Pick<RemoteAgentConnectionPool, "liveConnection" | "snapshot">;

/** No bootstrap composition or pool acquisition. Only an independently observed, admitted
 * installed startup for this exact endpoint can supply the transport. */
export function installedWorkspacePool(target: string): WorkspaceRemotePool | undefined {
  if (installedRemoteAgentStartupRefusal(target)) return;
  const startup = installedRemoteAgentStartup(target);
  return startup?.managed ? startup.pool : undefined;
}

function ready(
  target: string,
  pool: WorkspaceRemotePool | undefined,
  binding: RemoteAgentRuntimeBinding,
) {
  if (!pool || isSshTargetDisconnected(target) || isRemoteAgentTargetRemoving(target)) return;
  const connection = pool.liveConnection(target);
  if (!connection) return;
  const snap = pool.snapshot(target);
  if (
    snap.state !== "ready" ||
    !binding.connectionId ||
    !binding.expectedEpoch ||
    snap.agentEpoch !== binding.expectedEpoch ||
    binding.runtime.origin !== "managed" ||
    snap.agentVersion !== binding.runtime.version ||
    snap.buildDigest !== binding.runtime.buildDigest
  )
    return;
  return connection;
}

export function makeWorkspaceRemoteLease(
  bindings: Pick<RemoteAgentConnectionBindings, "getBinding">,
  poolFor: (target: string) => WorkspaceRemotePool | undefined = installedWorkspacePool,
) {
  const selected = (target: string) =>
    Effect.tryPromise({
      try: () => bindings.getBinding(target),
      catch: () => "unavailable" as const,
    });
  return Effect.fn("WorkspaceRemoteLease.capture")(function* (target: string) {
    const pool = poolFor(target);
    const online = pool?.liveConnection(target);
    if (!pool || !online) return yield* Effect.fail("offline" as const);
    const binding = yield* selected(target);
    if (!binding) return yield* Effect.fail("untrusted" as const);
    const connection = ready(target, pool, binding);
    if (connection !== online) return yield* Effect.fail("untrusted" as const);
    let invalidated = false;
    const current = () =>
      !invalidated && poolFor(target) === pool && ready(target, pool, binding) === connection;
    if (!current()) return yield* Effect.fail("offline" as const);
    const check = Effect.fn("WorkspaceRemoteLease.check")(function* () {
      const next = yield* selected(target);
      if (
        !current() ||
        !next ||
        next.expectedEpoch !== binding.expectedEpoch ||
        next.connectionId !== binding.connectionId ||
        !remoteAgentRuntimeEqual(next.runtime, binding.runtime)
      ) {
        invalidated = true;
        return yield* Effect.fail("untrusted" as const);
      }
    });
    return {
      connection,
      runtime: binding.runtime,
      agentEpoch: binding.expectedEpoch,
      connectionId: binding.connectionId,
      check,
      current,
    };
  });
}
export type WorkspaceRemoteParent = Effect.Success<
  ReturnType<ReturnType<typeof makeWorkspaceRemoteLease>>
>;
export type WorkspaceRemoteLease = Omit<WorkspaceRemoteParent, "runtime"> & {
  /** Derived from the qualified child hello. Older Linux-only leases omit it. */
  readonly platform?: "linux" | "darwin";
};
