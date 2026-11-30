import { copyFile, mkdir, writeFile } from "node:fs/promises";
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
import type { SshOwnerClientBoundTarget } from "./sshOwnerClient.client.session.types.ts";
import { unlockProductionCredential } from "./sshOwnerProductionCredential.ts";
import { stepKeyboardInteractiveLogin } from "./sshOwnerProductionKeyboardInteractive.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";
import { makeProductionShellRunner } from "./sshShellRunner.production.ts";

// Live: a password (or keyboard-interactive) destination named by its `~/.ssh/config` alias,
// behind the two-hop route of sshOwnerProduction.jumpRoute.native.test.ts, as plain `ssh`
// allows. The runtime id is the structured password form whose host is the alias. The hops use
// the target's key; the destination accepts only BIGBUD_TEST_U27_PASSWORD (`AuthenticationMethods
// password` on the target port, whose block names no key; `keyboard-interactive` on
// BIGBUD_TEST_U27_KBD_PORT, whose block names an unused key). Nothing reaches the destination
// before the in-app unlock.
const target = readExternalV2Target(process.env.BIGBUD_TEST_U27_TARGET);
const hops = process.env.BIGBUD_TEST_U27_HOPS
  ? (JSON.parse(process.env.BIGBUD_TEST_U27_HOPS) as ReadonlyArray<AliasHop>)
  : undefined;
const password = process.env.BIGBUD_TEST_U27_PASSWORD;
const kbdPort = Number(process.env.BIGBUD_TEST_U27_KBD_PORT ?? "0");
const runtimeId = `ssh:${new URLSearchParams({ host: LIVE_ALIAS, auth: "password", transport: "direct-ssh" })}`;

const aliasHome = (port: number, namesKey: boolean) => async (root: string, live: LiveTarget) => {
  const { descriptor } = live;
  const home = path.join(root, "password-home");
  await mkdir(path.join(home, ".ssh"), { recursive: true, mode: 0o700 });
  const hopKey = path.join(home, ".ssh", "hop");
  const knownHostsFile = path.join(home, ".ssh", "known_hosts");
  await copyFile(descriptor.identityFile, hopKey);
  await copyFile(descriptor.knownHostsFile, knownHostsFile);
  const block = (alias: string, host: string, hostPort: number) => [
    `Host ${alias}`,
    `  HostName ${host}`,
    `  Port ${hostPort}`,
    `  User ${descriptor.user}`,
    `  UserKnownHostsFile ${knownHostsFile}`,
  ];
  const config = path.join(home, ".ssh", "config");
  await writeFile(
    config,
    [
      ...block(LIVE_ALIAS, descriptor.host, port),
      // Plain `ssh` lets a password alias configure a key it does not use.
      ...(namesKey ? [`  IdentityFile ${hopKey}`] : []),
      `  ProxyJump ${hops!.map((hop) => hop.alias).join(",")}`,
      ...hops!.flatMap((hop) => [
        ...block(hop.alias, hop.host, hop.port),
        `  IdentityFile ${hopKey}`,
        "  IdentitiesOnly yes",
      ]),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const resolved = await resolveProductionTargetDescriptor(runtimeId, { home });
  expect(resolved).toMatchObject({ kind: "alias", authMode: "password", identityFile: "" });
  return { target: { ...live, descriptor: resolved }, config };
};

async function listAndRun(
  handle: Parameters<Parameters<typeof withProductionV2Owner>[2]>[0]["handle"],
  live: LiveTarget,
  unlock: (bound: SshOwnerClientBoundTarget) => Promise<void>,
) {
  const { descriptor, cwd } = live;
  const bound = handle.target(descriptor, { signal: undefined });
  const list = () =>
    bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never);
  await expect(list()).rejects.toMatchObject({ authMode: "password" });
  await unlock(bound);
  const folders = await list();
  const registration = { handle, descriptorFor: async () => descriptor };
  const runner = makeProductionShellRunner(
    runtimeId,
    () => registration as unknown as SshOwnerProductionRegistration,
  );
  const shell = await Effect.runPromise(
    runner.run({ threadId: "t-u27p", cwd, command: 'echo "via=${SSH_CONNECTION%% *}"' }),
  );
  return { folders, shell: shell.output };
}

const ready = !!target && !!hops && !!password;

it.skipIf(!ready)(
  "unlocks a password destination named by its alias behind a two-hop route",
  async () => {
    const output = await withProductionV2Owner(
      target!,
      1,
      ({ handle, targets }) =>
        listAndRun(handle, targets[0]!, async (bound) => {
          const state = await unlockProductionCredential(bound, "password", Buffer.from(password!));
          expect(state.unlocked).toBe(true);
        }),
      { aliasFirstTarget: true, aliasWriter: aliasHome(target!.port, false) },
    );
    expect(output.folders).toBeDefined();
    expect(output.shell).toMatch(/via=\S+/);
  },
  180_000,
);

it.skipIf(!ready || kbdPort === 0)(
  "logs in to a keyboard-interactive destination named by its alias behind a two-hop route",
  async () => {
    const output = await withProductionV2Owner(
      target!,
      1,
      ({ handle, targets }) =>
        listAndRun(handle, targets[0]!, async (bound) => {
          let step = await stepKeyboardInteractiveLogin(bound, {
            executionTargetId: runtimeId,
            action: "begin",
          });
          const prompts: string[] = [];
          while (step.status === "prompt") {
            prompts.push(step.prompt.prompt);
            step = await stepKeyboardInteractiveLogin(bound, {
              executionTargetId: runtimeId,
              action: "answer",
              round: step.prompt.round,
              answer: password!,
            });
          }
          expect(step.status).toBe("unlocked");
          expect(prompts).toHaveLength(1);
          expect(prompts[0]).toMatch(/Password:/u);
        }),
      { aliasFirstTarget: true, aliasWriter: aliasHome(kbdPort, true) },
    );
    expect(output.folders).toBeDefined();
    expect(output.shell).toMatch(/via=\S+/);
  },
  180_000,
);
