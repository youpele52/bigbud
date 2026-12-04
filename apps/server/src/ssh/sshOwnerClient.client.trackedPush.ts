import type { BoundedInitiatingGitTransport } from "../git/Layers/GitCore.initiatingPush.composition.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerClientTrackedGitClient extends BoundedInitiatingGitTransport {
  /** Opaque epoch-bound generation for a trusted isolated approval producer. */
  readonly trackedGitTargetGeneration: string;
}

/** No raw bytes, Git arguments, command launcher or fallback cross this boundary. */
export function makeSshOwnerTrackedGitClient(
  targetId: string,
  generation: () => Uint8Array,
  execute: (
    operation: SshOwnerClientOperation,
    beforeDispatch?: () => void,
  ) => Promise<Exclude<Outcome, { kind: "error" }>>,
): SshOwnerClientTrackedGitClient {
  const denied = { status: "deniedBeforeDispatch" } as const;
  const token = () => Buffer.from(generation()).toString("hex");
  return {
    get trackedGitTargetGeneration() {
      return token();
    },
    async receiveTrackedPush(request, signal) {
      const [destination] = request.destinations;
      if (
        signal.aborted ||
        request.direction !== "push" ||
        request.destinations.length !== 1 ||
        !destination ||
        destination.executionTargetId !== targetId ||
        destination.targetGeneration !== token()
      )
        return denied;
      const receiptIdentity = {
        index: 0,
        effectiveUrl: destination.effectiveUrl,
        executionTargetId: targetId,
        targetGeneration: destination.targetGeneration,
      };
      let dispatched = false;
      try {
        const result = await execute(
          {
            kind: "proofGitTrackedPush",
            direction: "push",
            repository: { ...request.repository },
            remoteName: request.remoteName,
            refs: { ...request.refs },
            sourceOid: request.sourceOid,
            destination: { ...destination },
            timeoutMs: request.timeoutMs,
          },
          () => {
            if (signal.aborted || destination.targetGeneration !== token())
              throw new SshOwnerClientOwnerError("operationDenied");
            dispatched = true;
          },
        );
        if (result.kind !== "proofGitTrackedPush")
          throw new SshOwnerClientOwnerError("protocolError");
        if (result.value === "deniedBeforeDispatch") return denied;
        return { status: "finished", receipts: [{ ...receiptIdentity, outcome: result.value }] };
      } catch {
        return dispatched
          ? { status: "finished", receipts: [{ ...receiptIdentity, outcome: "unconfirmed" }] }
          : denied;
      }
    },
  };
}
