import type { SshOwnerClientHydratedStorage } from "./sshOwnerClient.client.session.types.ts";
import type { hydrateSshOwnerClientTarget } from "./sshOwnerClient.storage.ts";
import type { SshOwnerHydrationSnapshot } from "./sshOwnerProductionHydration.ts";

/** The empty reconciliation snapshot a production handshake answers with. */
export const EMPTY_SNAPSHOT: SshOwnerHydrationSnapshot = {
  durableDisconnects: [],
  aliasDescriptorBindings: [],
  retirementMirror: [],
  paneBindings: [],
};

/** Project retained storage facts for the owner without exposing native state. */
export function hydrated(
  snapshot: Awaited<ReturnType<typeof hydrateSshOwnerClientTarget>> | undefined,
): SshOwnerClientHydratedStorage | undefined {
  if (snapshot === undefined) return undefined;
  return {
    writerEpoch: snapshot.writerEpoch,
    seq: snapshot.seq,
    disconnected: snapshot.disconnected,
  };
}
