import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isExactRemotePath } from "../../../ssh/sshOwnerClient.codec.gitUpload.ts";
import {
  providerLeaseScopeAdmits,
  type ProviderLeaseScope,
} from "../../../ssh/sshOwnerClient.codec.providerLease.ts";
import { gateSessionProviderClient } from "../../../ssh/sshOwnerProductionProviderGate.ts";
import {
  startProductionProviderLease,
  type ProviderLeaseStart,
} from "../../../ssh/sshOwnerProductionProviderLease.ts";
import { bindProductionProviderTarget } from "../../../ssh/sshOwnerProductionProviderSource.ts";
import { readRemoteOhMyPiProbe } from "./Remote.version.ts";

export interface RemoteOhMyPi {
  readonly cwd: string;
  start(): ProviderLeaseStart;
}

interface RemoteInput {
  executionTargetId: string;
  cwd: string;
  threadId: string;
  sessionEpoch: number;
  sessionFile?: string | undefined;
  access?: string | undefined;
}

/** Probe and open on one exact owner binding. A reconnect always prepares a new binding. */
export async function prepareRemoteOhMyPi(input: RemoteInput, bind = bindProductionProviderTarget) {
  const { executionTargetId, cwd, threadId, sessionEpoch, sessionFile, access } = input;
  const scope: ProviderLeaseScope = {
    provider: "ohMyPi",
    cwd,
    threadId,
    sessionEpoch,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    ...(access !== undefined ? { ompApproval: access } : {}),
  };
  if (!executionTargetId.trim() || !providerLeaseScopeAdmits(scope, true))
    throw new Error("Invalid remote oh-my-pi launch scope.");
  const owner = await bind(executionTargetId);
  if (!owner) throw new Error("No SSH owner for the requested target.");
  const key = createHash("sha256").update(threadId).digest("hex");
  // Validate inside the gate: a refused probe must release the hold immediately,
  // otherwise checking the host again can wait for the full abandoned-start timeout.
  let directory: string | undefined;
  const client = gateSessionProviderClient(
    {
      ...owner,
      async probeProvider(request) {
        const result = await owner.probeProvider(request);
        const path = readRemoteOhMyPiProbe(result).directory;
        if (
          !path ||
          !isExactRemotePath(path) ||
          !path.endsWith(`/.bigbud-omp/${key}`) ||
          (sessionFile !== undefined && posix.dirname(sessionFile) !== path)
        )
          throw new Error("Missing or mismatched remote oh-my-pi transcript directory.");
        directory = path;
        return result;
      },
    },
    executionTargetId,
  );
  await client.probeProvider(scope);
  if (!directory) throw new Error("Missing remote oh-my-pi transcript directory.");
  const remote: RemoteOhMyPi = { cwd, start: () => startProductionProviderLease(client, scope) };
  return { directory, remote };
}
