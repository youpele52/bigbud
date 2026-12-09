import { withProductionWorkspaceOwner } from "../../ws/wsSshOwnerProduction.workspace.ts";
import { readSshOwnerProductionOwner } from "../../ssh/sshOwnerProductionRegistry.ts";
import type { ResolvedTransferSpec } from "../transferResolvedSpec.ts";
import { DirectSshTransferError } from "./errors.ts";
import {
  cleanupRemoteDirectory,
  removeOwnedLocalStage,
  type OwnedLocalStage,
} from "./execution.staging.ts";

export async function cleanupDirectSshFailure(input: {
  readonly error: unknown;
  readonly signal: AbortSignal | undefined;
  readonly destination: ResolvedTransferSpec["destination"];
  readonly remoteStages: ReadonlyMap<string, string>;
  readonly localStages: ReadonlyMap<string, OwnedLocalStage>;
}): Promise<void> {
  await Promise.all([...input.localStages.values()].map(removeOwnedLocalStage));
  const cancelled =
    input.signal?.aborted && /cancelled by user/i.test(String(input.signal.reason ?? ""));
  const interrupted = input.signal?.aborted && !cancelled;
  const retryableTransport = !(input.error instanceof DirectSshTransferError);
  if (
    interrupted ||
    (!cancelled && retryableTransport) ||
    (input.error as { code?: string }).code === "DIRECT_SSH_OUTCOME_UNKNOWN"
  )
    return;
  const destination = input.destination;
  if (destination.kind !== "workspace") return;
  for (const stage of input.remoteStages.values()) {
    await withProductionWorkspaceOwner(
      readSshOwnerProductionOwner,
      destination.executionTargetId,
      (owner) =>
        cleanupRemoteDirectory(
          owner,
          destination.executionTargetId,
          destination.workspaceRoot,
          stage,
        ),
    ).catch(() => undefined);
  }
}
