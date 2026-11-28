/**
 * Owner loss and respawn as published per-host states.
 *
 * Losing the owner moves every usable target to `reconnecting`; if no owner comes back
 * within the respawn window they become `disconnected` (the user can reconnect). A new
 * owner re-probes each reconnecting target with one dialling read through its connection
 * gate, so the gate re-establishes the target (master, trust, bindings) before any
 * buffered request is released, and the published state settles on the outcome.
 *
 * @module sshConnectionStates.owner
 */
import {
  markSshTargetsDisconnected,
  markSshTargetsReconnecting,
  publishSshRuntimePhase,
  reconnectingSshTargets,
  sshRuntimePhase,
} from "./sshConnectionStates.ts";
import { gateCodeOf } from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import type { SshOwnerProductionHandle } from "./sshOwnerProductionClient.ts";
import {
  resolveProductionTargetDescriptor,
  SshOwnerTargetRefusal,
} from "./sshOwnerProductionTargets.ts";
import { SSH_OWNER_RESPAWN_WINDOW_MS } from "./sshOwnerProductionRespawn.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";

/** The shared respawn window (a waiting request gives up at the same moment). */
export const OWNER_RESPAWN_STATUS_WINDOW_MS = SSH_OWNER_RESPAWN_WINDOW_MS;
let lossTimer: ReturnType<typeof setTimeout> | undefined;

export function markSshTargetsReconnectingAfterOwnerLoss(): void {
  markSshTargetsReconnecting("ownerUnavailable");
  if (lossTimer) clearTimeout(lossTimer);
  lossTimer = setTimeout(() => {
    lossTimer = undefined;
    markSshTargetsDisconnected("ownerUnavailable");
  }, OWNER_RESPAWN_STATUS_WINDOW_MS);
  lossTimer.unref?.();
}

/** Spacing between re-probes, so a respawned owner is not hit by every host at once. */
export const REPROBE_SPACING_MS = 250;

/** Why a re-probe failed, value-free (an owner code, or the resolver refusal). */
const reprobeReason = (error: unknown) =>
  gateCodeOf(error) ??
  (error instanceof SshOwnerTargetRefusal ? `targetRefused:${error.reason}` : "reprobeFailed");

/** Re-probes running at once on a new owner (each still started `spacingMs` apart). */
export const REPROBE_CONCURRENCY = 4;
/** One re-probe's deadline: a host that cannot answer settles in this time, not the 60 s default. */
export const REPROBE_DEADLINE_MS = 20_000;

export function reprobeSshTargetsOnOwner(
  handle: Pick<SshOwnerProductionHandle, "target">,
  resolve: (targetId: string) => Promise<{ readonly targetId: string }> = (id) =>
    resolveProductionTargetDescriptor(id),
  spacingMs = REPROBE_SPACING_MS,
  deadlineMs = REPROBE_DEADLINE_MS,
): Promise<void> {
  if (lossTimer) clearTimeout(lossTimer);
  lossTimer = undefined;
  const targets = reconnectingSshTargets();
  const probe = async (runtimeId: string) => {
    try {
      const descriptor = tagDescriptorRuntimeId(await resolve(runtimeId), runtimeId);
      // Background work: a host that needs a sign-in keeps its prompt for the user's next action.
      const bound = handle.target(descriptor as Parameters<typeof handle.target>[0], {
        signal: AbortSignal.timeout(deadlineMs),
        background: true,
      });
      await bound.listRemoteFolders({ executionTargetId: bound.targetId });
    } catch (error) {
      // The gate publishes its own outcomes; a host still shown reconnecting is settled here.
      if (sshRuntimePhase(runtimeId) === "reconnecting")
        publishSshRuntimePhase(runtimeId, {
          phase: "disconnected",
          reason: reprobeReason(error),
        });
    }
  };
  // A few at a time, started apart: the Nth host settles in about N / 4 deadlines, not N.
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next++;
      if (index > 0) await new Promise((done) => setTimeout(done, spacingMs).unref?.());
      await probe(targets[index]!);
    }
  };
  return Promise.all(
    Array.from({ length: Math.min(REPROBE_CONCURRENCY, targets.length) }, worker),
  ).then(() => undefined);
}
