import { copyFile, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { expect, it } from "vitest";

import {
  type AliasHop,
  LIVE_ALIAS,
  type LiveTarget,
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { unlockProductionCredential } from "./sshOwnerProductionCredential.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { makeProductionShellRunner } from "./sshShellRunner.production.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";

// U27 live: a passphrase destination behind the two-hop route of
// sshOwnerProduction.jumpRoute.native.test.ts. The hops use the target's key; the destination
// uses BIGBUD_TEST_U27_ENC_KEY (an encrypted key it authorizes, passphrase in
// BIGBUD_TEST_U27_ENC_PASS). Nothing reaches the destination before the in-app unlock; then
// its credential master rides the route and every lane multiplexes over it.
const target = readExternalV2Target(process.env.BIGBUD_TEST_U27_TARGET);
const hops = process.env.BIGBUD_TEST_U27_HOPS
  ? (JSON.parse(process.env.BIGBUD_TEST_U27_HOPS) as ReadonlyArray<AliasHop>)
  : undefined;
const encrypted = process.env.BIGBUD_TEST_U27_ENC_KEY;
const passphrase = process.env.BIGBUD_TEST_U27_ENC_PASS;

const routeHome = async (root: string, live: LiveTarget) => {
  const { descriptor } = live;
  const real = path.join(root, "route-home-real");
  await mkdir(path.join(real, ".ssh"), { recursive: true, mode: 0o700 });
  const home = path.join(root, "route-home");
  await symlink(real, home);
  const hopKey = path.join(home, ".ssh", "hop");
  const destinationKey = path.join(home, ".ssh", "destination");
  const knownHostsFile = path.join(home, ".ssh", "known_hosts");
  await copyFile(descriptor.identityFile, hopKey);
  await copyFile(encrypted!, destinationKey);
  await copyFile(descriptor.knownHostsFile, knownHostsFile);
  const block = (alias: string, host: string, port: number, key: string) => [
    `Host ${alias}`,
    `  HostName ${host}`,
    `  Port ${port}`,
    `  User ${descriptor.user}`,
    `  IdentityFile ${key}`,
    "  IdentitiesOnly yes",
    `  UserKnownHostsFile ${knownHostsFile}`,
  ];
  const config = path.join(home, ".ssh", "config");
  await writeFile(
    config,
    [
      ...block(LIVE_ALIAS, descriptor.host, descriptor.port, destinationKey),
      `  ProxyJump ${hops!.map((hop) => hop.alias).join(",")}`,
      ...hops!.flatMap((hop) => block(hop.alias, hop.host, hop.port, hopKey)),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const resolved = await resolveProductionTargetDescriptor(`ssh:${LIVE_ALIAS}`, { home });
  return { target: { ...live, descriptor: resolved }, config };
};

it.skipIf(!target || !hops || !encrypted || !passphrase)(
  "unlocks a passphrase destination behind a two-hop route and multiplexes every lane over it",
  async () => {
    const output = await withProductionV2Owner(
      target!,
      1,
      async ({ handle, targets }) => {
        const { descriptor, cwd } = targets[0]!;
        const bound = handle.target(descriptor, { signal: undefined });
        const list = () =>
          bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never);
        // Not refused as routeUnavailable any more: the destination needs its passphrase.
        await expect(list()).rejects.toMatchObject({ authMode: "ssh-key-passphrase" });
        const state = await unlockProductionCredential(
          bound,
          "keyPassphrase",
          Buffer.from(passphrase!),
        );
        expect(state.unlocked).toBe(true);
        const folders = await list();
        const live = { handle, descriptorFor: async () => descriptor };
        const runner = makeProductionShellRunner(
          descriptor.targetId,
          () => live as unknown as SshOwnerProductionRegistration,
        );
        const shell = await Effect.runPromise(
          runner.run({ threadId: "t-u27c", cwd, command: 'echo "via=${SSH_CONNECTION%% *}"' }),
        );
        return { folders, shell: shell.output };
      },
      { aliasFirstTarget: true, aliasWriter: routeHome },
    );
    expect(output.folders).toBeDefined();
    expect(output.shell).toMatch(/via=\S+/);
  },
  180_000,
);
