import { Effect } from "effect";
import { expect, it } from "vitest";

import {
  type AliasHop,
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { makeProductionShellRunner } from "./sshShellRunner.production.ts";

// U27 live check: an alias whose ProxyJump names hop aliases (DNS `HostName`s the owner
// resolves) reaches a destination that refuses direct connections. Every lane rides the
// route's last leg. The key and pin file live in a private 0700 directory under $HOME.
// BIGBUD_TEST_U27_TARGET='{"host":"vm.example","port":…,"user":…,"identityFile":…,
//   "knownHostsFile":…,"cwd":"/home/u","remoteBinary":"/unused"}'
// BIGBUD_TEST_U27_HOPS='[{"alias":"bb-u27-edge","host":"vm.example","port":…},…]'
const target = readExternalV2Target(process.env.BIGBUD_TEST_U27_TARGET);
const hops = process.env.BIGBUD_TEST_U27_HOPS
  ? (JSON.parse(process.env.BIGBUD_TEST_U27_HOPS) as ReadonlyArray<AliasHop>)
  : undefined;

it.skipIf(target === undefined || hops === undefined)(
  "runs folder lists and shell commands over a two-hop route resolved by name",
  async () => {
    const output = await withProductionV2Owner(
      target!,
      1,
      async ({ handle, targets }) => {
        const { descriptor, cwd } = targets[0]!;
        const bound = handle.target(descriptor, { signal: undefined });
        const folders = await bound.listRemoteFolders({
          executionTargetId: descriptor.targetId,
          path: cwd,
        } as Parameters<typeof bound.listRemoteFolders>[0]);
        const live = { handle, descriptorFor: async () => descriptor };
        const runner = makeProductionShellRunner(
          descriptor.targetId,
          () => live as unknown as SshOwnerProductionRegistration,
        );
        const first = await Effect.runPromise(
          runner.run({ threadId: "t-u27", cwd, command: 'echo "via=${SSH_CONNECTION%% *}"' }),
        );
        const second = await Effect.runPromise(
          runner.run({ threadId: "t-u27", cwd, command: "echo second" }),
        );
        return { folders, first: first.output, second: second.output };
      },
      { aliasFirstTarget: true, aliasHops: hops! },
    );
    expect(output.folders).toBeDefined();
    // The destination admits only connections forwarded by a hop.
    expect(output.first).toMatch(/via=\S+/);
    expect(output.second).toContain("second");
  },
  180_000,
);

it.skipIf(target === undefined || hops === undefined)(
  "runs a ProxyCommand ssh -W alias as a one-hop route (U27 step 2)",
  async () => {
    const output = await withProductionV2Owner(
      target!,
      1,
      async ({ handle, targets }) => {
        const { descriptor, cwd } = targets[0]!;
        const live = { handle, descriptorFor: async () => descriptor };
        const runner = makeProductionShellRunner(
          descriptor.targetId,
          () => live as unknown as SshOwnerProductionRegistration,
        );
        const result = await Effect.runPromise(
          runner.run({ threadId: "t-u27w", cwd, command: 'echo "via-w=${SSH_CONNECTION%% *}"' }),
        );
        return result.output;
      },
      { aliasFirstTarget: true, aliasHops: hops!.slice(0, 1), aliasHopViaProxyCommand: true },
    );
    expect(output).toMatch(/via-w=\S+/);
  },
  180_000,
);
