import type {
  RemoteHostProviderAvailability,
  RemoteHostProviderKind,
  ServerProbeRemoteHostProvidersInput,
  ServerProbeRemoteHostProvidersResult,
} from "@bigbud/contracts/server/server.remoteHostProviders.ts";

import { readRemoteOhMyPiProbe } from "../provider/Layers/OhMyPi/Remote.version.ts";
import type { SshOwnerClientProductionProviderClient } from "./sshOwnerClient.client.productionProvider.ts";
import {
  providerLeaseScopeAdmits,
  type ProviderLeaseScope,
} from "./sshOwnerClient.codec.providerLease.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { runExclusiveProviderProbe } from "./sshOwnerProductionProviderGate.ts";
import { bindProductionProviderTarget } from "./sshOwnerProductionProviderSource.ts";

/**
 * "On the remote host" availability through the production owner's `probe_provider` verb
 * (Request 80): the owner discovers each provider on the exact target and runs only its bounded
 * `--version`. No `proof_*` verb, no TypeScript SSH and no fallback: without a live owner every
 * row is `unavailable`. The verb has no "do not arm" option, so a successful probe arms a lease
 * open for that cwd like a session's own probe; `sshOwnerProductionProviderGate` keeps it from
 * overlapping any session probe-then-open on the target.
 *
 * @module sshOwnerProductionProviderProbe
 */
export const REMOTE_HOST_PROBE_THREAD_ID = "remote-host-provider-probe";
const PROVIDERS: ReadonlyArray<RemoteHostProviderKind> = ["codex", "pi", "ohMyPi"];
const LABEL: Record<RemoteHostProviderKind, string> = {
  codex: "Codex",
  pi: "Pi",
  ohMyPi: "oh-my-pi",
};
const MAX_VERSION_CHARS = 80;

export interface RemoteHostProviderProbeOptions {
  /** Test seam; production binds the live registered owner to the exact target. */
  readonly bind?: (targetId: string) => Promise<SshOwnerClientProductionProviderClient | undefined>;
}

const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message.trim() ? cause.message.trim() : fallback;

const every = (
  status: RemoteHostProviderAvailability["status"],
  message: string,
): ServerProbeRemoteHostProvidersResult => ({
  providers: PROVIDERS.map((provider) => ({ provider, status, message })),
});

async function probeOne(
  client: SshOwnerClientProductionProviderClient,
  scope: ProviderLeaseScope & { provider: RemoteHostProviderKind },
): Promise<RemoteHostProviderAvailability> {
  const provider = scope.provider;
  const label = LABEL[provider];
  try {
    const result = await client.probeProvider(scope);
    const version =
      provider === "ohMyPi" && result.code === 0
        ? `omp/${readRemoteOhMyPiProbe(result).version}`
        : result.stdout.trim().split("\n")[0]?.trim().slice(0, MAX_VERSION_CHARS);
    if (result.code === 0 && version)
      return {
        provider,
        status: "available",
        version,
        message: `${label} is installed on the remote host (${version}).`,
      };
    return {
      provider,
      status: "unavailable",
      message: `${label} on the remote host did not report a version (exit ${result.code}).`,
    };
  } catch (cause) {
    if (cause instanceof SshOwnerClientOwnerError && cause.code === "providerExecutableUnavailable")
      return {
        provider,
        status: "not-installed",
        message: `${label} is not installed on the remote host.`,
      };
    return {
      provider,
      status: "unavailable",
      message: messageOf(cause, `bigbud could not check ${label} on the remote host.`),
    };
  }
}

export async function probeRemoteHostProviders(
  input: ServerProbeRemoteHostProvidersInput,
  options: RemoteHostProviderProbeOptions = {},
): Promise<ServerProbeRemoteHostProvidersResult> {
  const scopes = PROVIDERS.map((provider) => ({
    provider,
    threadId: REMOTE_HOST_PROBE_THREAD_ID,
    sessionEpoch: 0,
    cwd: input.cwd,
  }));
  if (!scopes.every((scope) => providerLeaseScopeAdmits(scope, true)))
    return every("unavailable", "Choose an absolute folder on the remote host (not /) first.");
  let client: SshOwnerClientProductionProviderClient | undefined;
  try {
    client = await (options.bind ?? bindProductionProviderTarget)(input.executionTargetId);
  } catch (cause) {
    return every("unavailable", messageOf(cause, "bigbud could not reach the remote host."));
  }
  if (!client)
    return every(
      "unavailable",
      "The SSH owner is not running, so bigbud could not check the remote host.",
    );
  // One at a time, and never while a session's probe-then-open is in flight on this target:
  // the verb always arms, so an overlap could disarm or evict the session's scope.
  const bound = client;
  return runExclusiveProviderProbe(input.executionTargetId, async () => {
    const providers: RemoteHostProviderAvailability[] = [];
    for (const scope of scopes) providers.push(await probeOne(bound, scope));
    return { providers };
  });
}
