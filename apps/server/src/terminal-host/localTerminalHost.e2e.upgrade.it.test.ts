/**
 * In-place host upgrade end to end (`BIGBUD_TERMINAL_HOST_IT=1`): an app that ships another host
 * build starts while a terminal runs, and the terminal continues in the same process. Needs
 * `BIGBUD_TERMINAL_HOST_UPGRADE_BINARY`, a host binary built with another
 * `BIGBUD_AGENT_BUILD_DIGEST`. The first host is `target/debug`, unless
 * `BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY` names another (docs/COMMANDS.md).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { TERMINAL_HOST_UPGRADE_CAPABILITY } from "../remote-agent/remoteAgentProtocol.terminalHost.ts";
import { localTerminalHostPaths } from "./localTerminalHost.paths.ts";
import { makeLocalTerminalHostRegistry } from "./localTerminalHost.registry.ts";
import {
  hostE2eEnabled,
  makeHostE2eWorld,
  paneKey,
  runEffect,
  sleep,
  until,
  watchPane,
  type HostE2eWorld,
} from "./localTerminalHost.e2e.testUtils.ts";

const otherBuild = process.env.BIGBUD_TERMINAL_HOST_UPGRADE_BINARY;
const firstBuild = process.env.BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY;
const worlds: HostE2eWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.cleanup();
  vi.unstubAllEnvs();
});

describe.skipIf(!hostE2eEnabled || !otherBuild)("host upgrade with real binaries", () => {
  it("keeps a running terminal across app versions, both ways", async () => {
    const world = await makeHostE2eWorld();
    worlds.push(world);
    const record = async () =>
      (await makeLocalTerminalHostRegistry(localTerminalHostPaths(world.stateDir)).read())[0]!;
    const pane = { threadId: "thread", terminalId: "pane", cwd: world.cwd, cols: 100, rows: 30 };
    const key = paneKey("thread", "pane");

    const first = await world.backend();
    const opened = await runEffect(first.manager.open(pane));
    await runEffect(first.manager.write({ ...pane, data: "KEPT=still-here; echo before-$KEPT\r" }));
    await until(() => (first.output.get(key) ?? "").includes("before-still-here"), "output");
    // Let the debounced history write land, so the next backend knows to reattach.
    await sleep(600);
    await first.close();
    const launched = await record();
    // A build without the feature, such as an installed app, is rightly left as it is.
    expect(launched.capabilities).toContain(TERMINAL_HOST_UPGRADE_CAPABILITY);

    vi.stubEnv("BIGBUD_TERMINAL_HOST_UPGRADE", "1");
    for (const [round, binary] of [otherBuild, firstBuild, otherBuild].entries()) {
      vi.stubEnv("BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY", binary);
      const next = await world.backend();
      const view = await watchPane(next, "thread", "pane");
      const reopened = await runEffect(next.manager.open({ ...pane, attachOnly: true }));
      expect(reopened.pid).toBe(opened.pid);
      await until(() => view.screens.length > 0, "the screen item");
      expect(view.screens[0]!.ansi).toContain("before-still-here");
      await runEffect(next.manager.write({ ...pane, data: `echo round-${round}-$KEPT\r` }));
      await until(
        () => (next.output.get(key) ?? "").includes(`round-${round}-still-here`),
        "output after the upgrade",
      );
      const upgraded = await record();
      expect(upgraded).toMatchObject({
        generation: launched.generation,
        epoch: launched.epoch,
        pid: launched.pid,
      });
      expect(upgraded.buildDigest === launched.buildDigest).toBe(binary === firstBuild);
      // The upgraded host still takes new terminals.
      const added = { ...pane, terminalId: `added-${round}` };
      expect(await runEffect(next.manager.open(added))).toMatchObject({ status: "running" });
      await runEffect(next.manager.close({ threadId: "thread", terminalId: added.terminalId }));
      view.stop();
      await sleep(600);
      await next.close();
    }
  }, 90_000);
});
