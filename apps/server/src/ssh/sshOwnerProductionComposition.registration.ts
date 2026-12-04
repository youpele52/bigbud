import * as Effect from "effect/Effect";

import type { SshOwnerProductionOwner } from "./sshOwnerProductionBoot.ts";
import type { SshOwnerProductionHandle } from "./sshOwnerProductionClient.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import {
  markSshTargetsReconnectingAfterOwnerLoss,
  reprobeSshTargetsOnOwner,
} from "./sshConnectionStates.owner.ts";
import {
  noteSshOwnerProductionLost,
  registerSshOwnerProductionOwner,
} from "./sshOwnerProductionRegistry.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";
import { registerTrustedSshTargetLoader } from "./sshTrustedTargets.ts";

/** Registers the unrestricted owner only after the legacy retirement gate opened. */
export function registerOpenOwner(
  owner: SshOwnerProductionOwner,
  onLost: () => void,
  closeAdmission: () => void,
): () => Effect.Effect<void> {
  const handle = owner as SshOwnerProductionHandle;
  const unregister = registerSshOwnerProductionOwner({
    handle,
    descriptorFor: async (targetId) =>
      tagDescriptorRuntimeId(await resolveProductionTargetDescriptor(targetId), targetId),
  });
  const unregisterTrusted = registerTrustedSshTargetLoader(
    () => handle.listTrustedTargets?.() ?? Promise.resolve([]),
  );
  void reprobeSshTargetsOnOwner(handle);
  handle.onDeath?.(() => {
    noteSshOwnerProductionLost();
    markSshTargetsReconnectingAfterOwnerLoss();
    unregister();
    unregisterTrusted();
    closeAdmission();
    onLost();
  });
  return () =>
    Effect.sync(() => {
      unregister();
      unregisterTrusted();
    }).pipe(Effect.andThen(handle.shutdown?.() ?? Effect.void));
}
