import { providerLeaseScopeAdmits } from "../../../ssh/sshOwnerClient.codec.providerLease.ts";
import { runExclusiveProviderProbe } from "../../../ssh/sshOwnerProductionProviderGate.ts";
import { REMOTE_HOST_PROBE_THREAD_ID } from "../../../ssh/sshOwnerProductionProviderProbe.ts";
import { bindProductionProviderTarget } from "../../../ssh/sshOwnerProductionProviderSource.ts";
import { readRemoteOhMyPiProbe } from "./Remote.version.ts";

/** Qualification only: a version proves neither target credentials nor session support. */
export async function probeRemoteOhMyPiVersion(
  executionTargetId: string,
  cwd: string,
  bind = bindProductionProviderTarget,
): Promise<string> {
  const scope = {
    provider: "ohMyPi" as const,
    threadId: REMOTE_HOST_PROBE_THREAD_ID,
    sessionEpoch: 0,
    cwd,
  };
  if (!executionTargetId.trim() || !providerLeaseScopeAdmits(scope, true)) {
    throw new Error("An exact SSH target and absolute remote directory are required.");
  }
  return runExclusiveProviderProbe(executionTargetId, async () => {
    const client = await bind(executionTargetId);
    if (!client) throw new Error("No SSH owner for the requested target.");
    const result = await client.probeProvider(scope);
    return readRemoteOhMyPiProbe(result).version;
  });
}
