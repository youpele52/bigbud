import { describe, expect, it } from "vitest";

import { TERMINAL_HOST_UPGRADE_CAPABILITY } from "../remote-agent/remoteAgentProtocol.terminalHost.ts";
import { adoptLocalTerminalHosts } from "./localTerminalHost.adopt.ts";
import type { StagedLocalTerminalHostBinary } from "./localTerminalHost.binary.ts";
import { localTerminalHostGenerationPaths } from "./localTerminalHost.paths.ts";
import type { LocalTerminalHostProbe } from "./localTerminalHost.probe.ts";
import {
  adoptionDeps,
  fakeHostHello,
  makeShortTerminalHostRoot,
} from "./localTerminalHost.testUtils.ts";
import {
  localTerminalHostUpgradeEnabled,
  probeUpgradedLocalTerminalHost,
  upgradeLocalTerminalHost,
} from "./localTerminalHost.upgrade.ts";

const generation = localTerminalHostGenerationPaths("/tmp/bbth-u/terminal-host", 1);
const names = ["terminal.pty", "terminal.pty-inventory", "workspace.files"];
const upgradable = [...names, TERMINAL_HOST_UPGRADE_CAPABILITY];
const hello = (buildDigest: string, capabilityNames = upgradable): LocalTerminalHostProbe => ({
  kind: "hello",
  hello: fakeHostHello({ buildDigest, capabilityNames }),
});
const staged: StagedLocalTerminalHostBinary = {
  path: "/staged/digest-b/agent",
  sha256: "a".repeat(64),
  check: {
    version: "0.4.1",
    protocolMajor: 1,
    protocolMinor: 9,
    buildDigest: "digest-b",
    os: "x",
    architecture: "y",
  },
};

async function probeWith(
  first: LocalTerminalHostProbe,
  upgrade: (() => Promise<string>) | undefined,
  verifyStaged = async () => {},
) {
  let running = first;
  const logs: unknown[] = [];
  let upgrades = 0;
  const result = await probeUpgradedLocalTerminalHost({
    generation,
    probe: async () => running,
    upgrade: upgrade
      ? async () => {
          upgrades += 1;
          const outcome = await upgrade();
          if (outcome === "complete") running = hello("digest-b");
          return outcome;
        }
      : undefined,
    stage: async () => staged,
    verifyStaged,
    log: (_message, detail) => logs.push(detail?.outcome),
  });
  return { result, upgrades, logs };
}

describe("local terminal host upgrade", () => {
  it("is off by default and never on Windows", () => {
    expect(localTerminalHostUpgradeEnabled({}, "darwin")).toBe(false);
    expect(localTerminalHostUpgradeEnabled({ BIGBUD_TERMINAL_HOST_UPGRADE: "1" }, "linux")).toBe(
      true,
    );
    expect(localTerminalHostUpgradeEnabled({ BIGBUD_TERMINAL_HOST_UPGRADE: "1" }, "win32")).toBe(
      false,
    );
  });

  it("upgrades a host on another build and reports what it runs afterwards", async () => {
    const { result, upgrades, logs } = await probeWith(hello("digest-a"), async () => "complete");
    expect(result).toEqual(hello("digest-b"));
    expect([upgrades, logs]).toEqual([1, ["complete"]]);
  });

  it.each([
    ["the switch is off", hello("digest-a"), undefined],
    ["the host already runs the staged build", hello("digest-b"), async () => "complete"],
    ["the host cannot replace itself", hello("digest-a", names), async () => "complete"],
    ["no host answers", { kind: "gone" } as const, async () => "complete"],
  ])("asks for nothing when %s", async (_case, first, upgrade) => {
    const { result, upgrades } = await probeWith(first, upgrade);
    expect(result).toEqual(first);
    expect(upgrades).toBe(0);
  });

  it("keeps using the old host after a refusal, a failure or an unverified build", async () => {
    const refused = await probeWith(hello("digest-a"), async () => "refused: transfer-active");
    expect(refused.result).toEqual(hello("digest-a"));
    const failed = await probeWith(hello("digest-a"), () => Promise.reject(new Error("timeout")));
    expect(failed.result).toEqual(hello("digest-a"));
    expect(failed.logs).toEqual(["failed: timeout"]);
    const unverified = await probeWith(
      hello("digest-a"),
      async () => "complete",
      () => Promise.reject(new Error("changed on disk")),
    );
    expect(unverified.result).toEqual(hello("digest-a"));
    expect(unverified.upgrades).toBe(0);
  });

  it("runs the staged program for one generation and accepts only known outcomes", async () => {
    const calls: unknown[] = [];
    const run = (stdout: string) => async (file: string, args: string[], options: unknown) => {
      calls.push([file, args, (options as { env: NodeJS.ProcessEnv }).env.BIGBUD_AGENT_STATE_DIR]);
      return { stdout };
    };
    const input = { binaryPath: staged.path, generation };
    expect(await upgradeLocalTerminalHost(input, run("upgrade-complete\n"))).toBe("complete");
    expect(calls).toEqual([[staged.path, ["--upgrade-supervisor"], generation.statePath]]);
    expect(await upgradeLocalTerminalHost(input, run("upgrade-refused\tinput-pending\n"))).toBe(
      "refused: input-pending",
    );
    await expect(upgradeLocalTerminalHost(input, run("hello\n"))).rejects.toThrow("no valid");
  });

  it("keeps the launch identity in the binding, across repeated upgrades and restarts", async () => {
    const root = await makeShortTerminalHostRoot();
    try {
      const adopt = async (buildDigest: string, agentVersion: string, agentEpoch = "epoch-1") => {
        const probe: LocalTerminalHostProbe = {
          kind: "hello",
          hello: fakeHostHello({ buildDigest, agentVersion, agentEpoch }),
        };
        const deps = adoptionDeps(root.paths, { probes: { 1: probe } });
        const adopted = await adoptLocalTerminalHosts(deps);
        return { binding: adopted.admitted!.binding, record: (await deps.registry.read())[0]! };
      };
      await adoptionDeps(root.paths, { probes: {} }).registry.update(() => [
        { generation: 1, state: "launching", binaryPath: "", capabilities: [], launchedAt: 1 },
      ]);
      const launched = await adopt("digest-a", "0.4.0");
      expect(launched.record.launchedAs).toBeUndefined();
      for (const [digest, version] of [
        ["digest-b", "0.4.1"],
        ["digest-c", "0.4.2"],
      ] as const) {
        const upgraded = await adopt(digest, version);
        expect(upgraded.binding).toEqual(launched.binding);
        // The record names the running program, so its file is kept and later proxies use it.
        expect(upgraded.record).toMatchObject({
          buildDigest: digest,
          binaryPath: `${root.paths.runtimesDir}/${digest}/bigbud-remote-agent`,
          launchedAs: { agentVersion: "0.4.0", buildDigest: "digest-a" },
        });
      }
      // Another epoch is another host: it is bound as it presents itself.
      const other = await adopt("digest-c", "0.4.2", "epoch-2");
      expect(other.binding.runtime.buildDigest).toBe("digest-c");
      expect(other.record.launchedAs).toBeUndefined();
    } finally {
      await root.cleanup();
    }
  });
});
