import path from "node:path";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { codeOf, record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  resetSshConnectionStatesForTest,
  subscribeSshConnectionStates,
  tagDescriptorRuntimeId,
} from "./sshConnectionStates.ts";
import { vmConfig, vmEnabled } from "./sshOwnerConnectionStates.vm.fixture.ts";

/**
 * Review round 3 (finding 4): a jump host that refuses to forward (`AllowTcpForwarding no`)
 * printed OpenSSH's "administratively prohibited", read as a session quota: the handshake said
 * connected and every request retried as capacity for 60 s. It is a route refusal: typed
 * `routeUnavailable`, and the host settles disconnected at once.
 */
it.skipIf(!vmEnabled)(
  "J1: a jump host that refuses to forward is a route refusal, settled at once",
  { timeout: 120_000 },
  async () => {
    const { host, user, cwd, keyDir } = vmConfig!;
    const target = {
      host,
      port: 42110,
      user,
      identityFile: path.join(keyDir, "identity"),
      knownHostsFile: path.join(keyDir, "known_hosts_route"),
      cwd,
      remoteBinary: "/unused",
    };
    const phases: string[] = [];
    const stop = subscribeSshConnectionStates((event) =>
      phases.push(`${event.phase}:${event.reason ?? ""}`),
    );
    try {
      await withProductionV2Owner(
        target,
        1,
        async ({ handle, targets }) => {
          const { descriptor } = targets[0]!;
          const bound = handle.target(
            tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId),
            {
              signal: undefined,
            },
          );
          const started = Date.now();
          let jumpFailure: unknown;
          const outcome = await bound
            .listRemoteFolders({ executionTargetId: bound.targetId, path: cwd } as never)
            .then(
              () => "ok",
              (error: unknown) => {
                jumpFailure = (error as { jumpFailure?: unknown }).jumpFailure;
                return codeOf(error);
              },
            );
          const ms = Date.now() - started;
          await record({ kind: "J1", outcome, jumpFailure, ms, phases });
          expect(outcome).toBe("routeUnavailable");
          expect(ms).toBeLessThan(30_000);
          expect(phases.at(-1)).toBe("disconnected:routeUnavailable");
        },
        {
          aliasFirstTarget: true,
          aliasHops: [{ alias: "bb-p7-jump", host, port: 42114 }],
        },
      );
    } finally {
      stop();
      resetSshConnectionStatesForTest();
    }
  },
);
