import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { installSshOwnerWriterEpoch } from "./sshOwnerWriterEpoch.ts";
import { readSshOwnerFreshLoginHydrationSnapshot } from "./sshOwnerProductionHydration.ts";
import {
  registerFreshLoginTerminalOwner,
  type FreshLoginTerminalRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import type { SshOwnerProductionHandle } from "./sshOwnerProductionClient.ts";

/**
 * Starts a restricted SSH-owner capability for new ordinary terminal logins while the legacy
 * pane gate remains closed. It hydrates disconnect and alias policy, but never imports legacy
 * panes or retirement records into this admission lane.
 */
export const startFreshLoginTerminalOwner = Effect.fn("startFreshLoginTerminalOwner")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly profileScope: string;
    readonly assertLockHeld: Effect.Effect<void, Error>;
    readonly startOwner: Effect.Effect<SshOwnerProductionHandle, Error>;
  }) {
    yield* input.assertLockHeld;
    const handle = yield* input.startOwner;
    const hydrated = yield* Effect.exit(
      installSshOwnerWriterEpoch(input.sql).pipe(
        Effect.andThen(readSshOwnerFreshLoginHydrationSnapshot(input.sql, input.profileScope)),

        Effect.flatMap((snapshot) =>
          handle.hydrate({ ...snapshot, paneBindings: [], retirementMirror: [] }),
        ),
      ),
    );
    if (hydrated._tag === "Failure") {
      yield* Effect.exit(handle.abortHydration?.() ?? handle.shutdown());
      return yield* Effect.failCause(hydrated.cause);
    }
    return {
      handle,
      unregister: registerFreshLoginOwner(handle),
    };
  },
);

const freshLeaseKey = (targetId: string, lease: Uint8Array | string) =>
  `${targetId}\0${typeof lease === "string" ? lease : Buffer.from(lease).toString("hex")}`;

function registerFreshLoginOwner(handle: SshOwnerProductionHandle): () => void {
  const ownerEpoch = Buffer.from(handle.ownerEpoch).toString("hex");
  const minted = new Map<string, { readonly epoch: string; readonly generation: string }>();
  const registration: FreshLoginTerminalRegistration = {
    freshLoginOnly: true,
    handle: {
      artifactPath: handle.artifactPath,
      ownerEpoch: Uint8Array.from(handle.ownerEpoch),
      state: () => handle.state(),
      target: (descriptor, binding) => {
        const target = handle.target(descriptor, binding);
        const assertOwned = (lease: Uint8Array) => {
          if (!minted.has(freshLeaseKey(descriptor.targetId, lease)))
            throw new Error(
              "This fresh-login capability did not mint or verify the terminal lease.",
            );
        };
        return {
          probeSshOwnerTerminalCwd: target.probeSshOwnerTerminalCwd.bind(target),
          inspectTerminal: (lease) => {
            assertOwned(lease);
            return target.inspectTerminal(lease);
          },
          listTerminalShells: target.listTerminalShells.bind(target),
          async prepareSshOwnerTerminal(prepare) {
            const reservation = await target.prepareSshOwnerTerminal(prepare);
            minted.set(freshLeaseKey(descriptor.targetId, reservation.lease), {
              epoch: Buffer.from(reservation.ownerEpoch).toString("hex"),
              generation: Buffer.from(reservation.targetGeneration).toString("hex"),
            });
            return reservation;
          },
          async cancelSshOwnerTerminalReservation(lease) {
            assertOwned(lease);
            await target.cancelSshOwnerTerminalReservation(lease);
            minted.delete(freshLeaseKey(descriptor.targetId, lease));
          },
          async openReservedSshOwnerTerminal(lease) {
            assertOwned(lease);
            return target.openReservedSshOwnerTerminal(lease);
          },
          async proofTerminalStatus(lease) {
            assertOwned(lease);
            const status = await target.proofTerminalStatus(lease);
            if (!status.live) minted.delete(freshLeaseKey(descriptor.targetId, lease));
            return status;
          },
          async replaySshOwnerTerminal(lease, afterSequence) {
            assertOwned(lease);
            return target.replaySshOwnerTerminal(lease, afterSequence);
          },
          async writeSshOwnerTerminalInput(lease, sequence, data) {
            assertOwned(lease);
            return target.writeSshOwnerTerminalInput(lease, sequence, data);
          },
          async resizeSshOwnerTerminal(lease, cols, rows) {
            assertOwned(lease);
            return target.resizeSshOwnerTerminal(lease, cols, rows);
          },
          async closeSshOwnerTerminal(lease) {
            assertOwned(lease);
            const status = await target.closeSshOwnerTerminal(lease);
            if (!status.live) minted.delete(freshLeaseKey(descriptor.targetId, lease));
            return status;
          },
        };
      },
    },
    descriptorFor: async (targetId) =>
      tagDescriptorRuntimeId(await resolveProductionTargetDescriptor(targetId), targetId),
    async authorizeFreshLoginLease(route, signal) {
      if (
        route.freshLoginOnly !== true ||
        route.epoch !== ownerEpoch ||
        !route.connectionId.startsWith("ssh-owner:") ||
        !/^[a-f0-9]{64}$/.test(route.connectionId.slice("ssh-owner:".length)) ||
        !/^[a-f0-9]{64}$/.test(route.resourceId)
      )
        throw new Error("The retained route is not an exact fresh-login owner binding.");
      const generation = route.connectionId.slice("ssh-owner:".length);
      const key = freshLeaseKey(route.target, route.resourceId);
      const known = minted.get(key);
      if (known) {
        if (known.epoch !== route.epoch || known.generation !== generation)
          throw new Error("The fresh-login capability did not mint this exact pane and lease.");
        return;
      }
      const descriptor = await registration.descriptorFor(route.target);
      const target = handle.target(descriptor, { signal });
      const lease = Buffer.from(route.resourceId, "hex");
      const receipt = await target.proofTerminalStatus(lease);
      if (
        !receipt.live ||
        Buffer.from(receipt.lease).toString("hex") !== route.resourceId ||
        Buffer.from(receipt.birthGeneration ?? []).toString("hex") !== generation
      )
        throw new Error("The retained fresh-login lease could not be verified by its owner.");
      minted.set(key, { epoch: route.epoch, generation });
    },
  };
  return registerFreshLoginTerminalOwner(registration);
}
