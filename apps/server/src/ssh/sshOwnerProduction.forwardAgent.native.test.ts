import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import {
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { makeProductionShellRunner } from "./sshShellRunner.production.ts";

// U28 live check: a `ForwardAgent yes` alias forwards the launcher's agent (`SSH_AUTH_SOCK`)
// through the production owner; the same alias without it forwards nothing. The agent is a
// disposable `ssh-agent` holding only BIGBUD_TEST_U28_FORWARDED_KEY, never the user's agent.
// BIGBUD_TEST_U28_EXTERNAL_TARGET='{"host":…,"port":…,"user":…,"identityFile":…,
//   "knownHostsFile":…,"cwd":"/home/u/bb-u28/ws","remoteBinary":"/unused"}'
// BIGBUD_TEST_U28_FORWARDED_KEY=/abs/path/to/private-key (comment `u28-forwarded-probe`)
const external = readExternalV2Target(process.env.BIGBUD_TEST_U28_EXTERNAL_TARGET);
const forwardedKey = process.env.BIGBUD_TEST_U28_FORWARDED_KEY;

afterEach(() => {
  vi.unstubAllEnvs();
});

const startAgent = () => {
  const dir = mkdtempSync(path.join(homedir(), ".bb-u28-agent-"));
  const socket = path.join(dir, "agent.sock");
  const output = execFileSync("/usr/bin/ssh-agent", ["-a", socket, "-s"], { encoding: "utf8" });
  const pid = /SSH_AGENT_PID=(\d+)/.exec(output)?.[1];
  execFileSync("/usr/bin/ssh-add", ["-q", forwardedKey!], {
    env: { SSH_AUTH_SOCK: socket },
  });
  return {
    socket,
    stop: () => {
      if (pid) process.kill(Number(pid), "SIGTERM");
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

const remoteAgentList = (forwardAgent: boolean) =>
  withProductionV2Owner(
    external!,
    1,
    async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(descriptor, { signal: undefined });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const live = { handle, descriptorFor: async () => descriptor };
      const runner = makeProductionShellRunner(
        descriptor.targetId,
        () => live as unknown as SshOwnerProductionRegistration,
      );
      const result = await Effect.runPromise(
        runner.run({ threadId: "t-u28", cwd, command: "ssh-add -l; echo rc=$?" }),
      );
      return result.output;
    },
    { aliasFirstTarget: true, aliasExtraLines: forwardAgent ? ["ForwardAgent yes"] : [] },
  );

it.skipIf(external === undefined || forwardedKey === undefined)(
  "forwards the launcher agent only for a ForwardAgent yes alias",
  async () => {
    const agent = startAgent();
    try {
      vi.stubEnv("SSH_AUTH_SOCK", agent.socket);
      const forwarded = await remoteAgentList(true);
      expect(forwarded).toContain("u28-forwarded-probe");
      expect(forwarded).toContain("rc=0");
      const plain = await remoteAgentList(false);
      expect(plain).not.toContain("u28-forwarded-probe");
      expect(plain).toMatch(/rc=2/);
    } finally {
      agent.stop();
    }
  },
  180_000,
);
