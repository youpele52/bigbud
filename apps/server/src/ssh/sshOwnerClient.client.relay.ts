import type {
  ClientRelayDeployment,
  ClientRelayOwnerRequest,
  ClientRelayOwnerLease,
  ClientRelaySshOwner,
} from "../remote-backend/clientRelay.ssh.owner.ts";
import { ClientRelayStdioSocket } from "../remote-backend/clientRelay.stdio.ts";
import {
  makeSshOwnerDuplexClient,
  type SshOwnerClientDuplexLease,
} from "./sshOwnerClient.client.agentProxy.ts";

const STDERR_LIMIT = 64 * 1024;

/** Bind only a trusted installed relay descriptor. The owner also checks the exact tuple. */
export function makeSshOwnerClientRelay(
  targetId: string,
  fixture: ClientRelayDeployment | undefined,
  takeChannels: Parameters<typeof makeSshOwnerDuplexClient>[2],
  execute: Parameters<typeof makeSshOwnerDuplexClient>[3],
): ClientRelaySshOwner["openClientRelay"] {
  const open = makeSshOwnerDuplexClient<ClientRelayOwnerRequest>(
    targetId,
    ({ deployment }) => {
      if (
        !fixture ||
        deployment.nodeBinary !== fixture.nodeBinary ||
        deployment.nodeSha256 !== fixture.nodeSha256 ||
        deployment.helperEntry !== fixture.helperEntry ||
        deployment.helperSha256 !== fixture.helperSha256 ||
        deployment.authorityId !== fixture.authorityId
      )
        return undefined;
      return { kind: "openSshOwnerClientRelay", ...fixture };
    },
    takeChannels,
    execute,
  );

  return async (request, signal) => sshOwnerRelayLease(await open(request, signal));
}

export function sshOwnerRelayLease(lease: SshOwnerClientDuplexLease): ClientRelayOwnerLease {
  const stream = new ClientRelayStdioSocket(lease.pipes.stdout, lease.pipes.stdin);
  stream.on("error", () => {});
  let stderrBytes = 0;
  lease.pipes.stderr.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.byteLength;
    if (stderrBytes > STDERR_LIMIT)
      stream.destroy(new Error("SSH relay diagnostics exceeded limit."));
  });
  const exit = lease.reap.then((outcome): Awaited<ClientRelayOwnerLease["exit"]> => {
    if (outcome.code !== null) return { kind: "exited", code: outcome.code };
    if (outcome.signal) return { kind: "signaled", signal: outcome.signal };
    throw new Error("Rust SSH relay exit was not confirmed.");
  });
  void exit.catch(() => {});
  return { stream, exit, cancel: () => lease.close({ mode: "terminate", timeoutMs: 2_000 }) };
}
