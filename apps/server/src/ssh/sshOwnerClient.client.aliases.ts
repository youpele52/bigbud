import type { SshOwnerClientAliasList } from "./sshOwnerClient.codec.aliases.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerClientAliasClient {
  /** Read-only discovery over the owner's bound config scope. Never dials. */
  listAliases(): Promise<SshOwnerClientAliasList>;
}

type Execute = (
  operation: SshOwnerClientOperation,
  beforeDispatch?: (id: Uint8Array) => void,
) => Promise<Exclude<Outcome, { kind: "error" }>>;

export function makeSshOwnerClientAliasClient(execute: Execute): SshOwnerClientAliasClient {
  return {
    async listAliases() {
      const outcome = await execute({ kind: "listAliases" });
      if (outcome.kind !== "proofAliases") throw new SshOwnerClientOwnerError("protocolError");
      return outcome.value;
    },
  };
}
