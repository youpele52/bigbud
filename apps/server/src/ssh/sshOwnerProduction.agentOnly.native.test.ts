import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import {
  LIVE_ALIAS,
  type LiveTarget,
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";

// U33 live: an alias whose key lives only in a disposable ssh-agent (an `IdentityAgent`
// socket inside the alias home, as 1Password's is inside the user's home) authenticates
// through the owner, either by its `.pub` or with no key file at all. The private key never
// reaches the alias home. BIGBUD_TEST_U33_TARGET names a reachable sshd (JSON as in
// sshOwnerProduction.jumpRoute.native.test.ts); its `identityFile` is loaded into the agent.
// The "linked" case mirrors 1Password's documented layout: the socket in a directory whose
// path has a space, reached through `~/.1password/agent.sock`, the account's own symlink.
type Layout = "pub" | "none" | "linked";
const target = readExternalV2Target(process.env.BIGBUD_TEST_U33_TARGET);

async function waitFor(file: string) {
  for (let attempt = 0; attempt < 100 && !existsSync(file); attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 20));
  if (!existsSync(file)) throw new Error("ssh-agent socket did not appear");
}

/** Alias home with only the agent socket (and optionally the `.pub`); the agent holds the key. */
const agentHome =
  (agents: ChildProcess[], layout: Layout) =>
  async (root: string, live: LiveTarget): Promise<{ target: LiveTarget; config: string }> => {
    const { descriptor } = live;
    const publicKey = layout === "pub";
    const home = path.join(root, `agent-home-${layout}`);
    await mkdir(path.join(home, ".ssh"), { recursive: true, mode: 0o700 });
    const group = path.join(home, "Library", "Group Containers", "X.com.1password", "t");
    if (layout === "linked") {
      await mkdir(group, { recursive: true, mode: 0o700 });
      await mkdir(path.join(home, ".1password"), { mode: 0o755 });
    }
    const socket =
      layout === "linked" ? path.join(group, "agent.sock") : path.join(home, ".ssh", "agent.sock");
    const configured = layout === "linked" ? path.join(home, ".1password", "agent.sock") : socket;
    if (layout === "linked") await symlink(socket, configured);
    const agent = spawn("/usr/bin/ssh-agent", ["-D", "-a", socket], { stdio: "ignore" });
    agents.push(agent);
    await waitFor(socket);
    execFileSync("/usr/bin/ssh-add", ["-q", descriptor.identityFile], {
      env: { SSH_AUTH_SOCK: socket },
      stdio: "ignore",
    });
    const knownHostsFile = path.join(home, ".ssh", "known_hosts");
    await copyFile(descriptor.knownHostsFile, knownHostsFile);
    const pub = path.join(home, ".ssh", "agent_key.pub");
    if (publicKey) await copyFile(`${descriptor.identityFile}.pub`, pub);
    const config = path.join(home, ".ssh", "config");
    await writeFile(
      config,
      [
        `Host ${LIVE_ALIAS}`,
        `  HostName ${descriptor.host}`,
        `  Port ${descriptor.port}`,
        `  User ${descriptor.user}`,
        `  IdentityAgent ${configured}`,
        ...(publicKey ? [`  IdentityFile ${pub}`] : []),
        `  UserKnownHostsFile ${knownHostsFile}`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    const resolved = await resolveProductionTargetDescriptor(`ssh:${LIVE_ALIAS}`, { home });
    return { target: { ...live, descriptor: resolved }, config };
  };

for (const layout of ["pub", "none", "linked"] as const)
  it.skipIf(target === undefined)(
    `authenticates an agent-only alias (${layout})`,
    async () => {
      const agents: ChildProcess[] = [];
      try {
        const output = await withProductionV2Owner(
          target!,
          1,
          async ({ handle, targets }) => {
            const { descriptor, cwd } = targets[0]!;
            expect(descriptor).toMatchObject({ authMode: "agent" });
            expect(descriptor.identityFile.endsWith(".pub")).toBe(layout === "pub");
            const bound = handle.target(descriptor, { signal: undefined });
            return bound.listRemoteFolders({
              executionTargetId: descriptor.targetId,
              path: cwd,
            } as never);
          },
          { aliasFirstTarget: true, aliasWriter: agentHome(agents, layout) },
        );
        expect(output).toBeDefined();
      } finally {
        for (const agent of agents) agent.kill("SIGTERM");
      }
    },
    120_000,
  );
