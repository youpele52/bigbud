import { mkdtempSync, rmSync } from "node:fs";
import * as Net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { PtyAgentStatus } from "../terminal/Services/PTY.ts";
import { remoteAgentHookFiles } from "../terminal/shellIntegration/shellIntegration.ts";
import {
  DirectSshHookPolicy,
  relayHostIdentity,
} from "./sshOwnerProductionTerminalHooks.policy.ts";
import type { TerminalHookRelayState } from "./sshOwnerClient.codec.terminalHookRelay.ts";
import {
  makeDirectSshHookRelays,
  type TerminalHookRelayOwner,
} from "./sshOwnerProductionTerminalHooks.ts";
import {
  resetTerminalHookRelayStates,
  terminalHookRelayStates,
} from "./sshOwnerProductionTerminalHooks.state.ts";

type Json = Record<string, unknown>;

const files = [
  { relativePath: "bin/claude", content: Buffer.from("#!/bin/sh\n"), executable: true },
];
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const run of cleanup.splice(0).toReversed()) run();
  resetTerminalHookRelayStates();
});
const TARGET = "ssh:host=box.example&user=dev&transport=direct-ssh";
const stateOf = () => terminalHookRelayStates([TARGET])[0];

/** A fake relay behind the owner's socket: answers in order and lets a test push events. */
async function fakeRelay(
  options: {
    version?: number;
    silent?: boolean;
    exitCode?: number;
    policy?: DirectSshHookPolicy;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "bbrelay-"));
  const path = join(dir, "s");
  const seen: Json[] = [];
  let peer: Net.Socket | undefined;
  const server = Net.createServer((socket) => {
    peer = socket;
    let buffered = "";
    socket.on("data", (chunk) => {
      buffered += chunk.toString("utf8");
      for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
        const message = JSON.parse(buffered.slice(0, at)) as Json;
        buffered = buffered.slice(at + 1);
        seen.push(message);
        if (options.silent) {
          socket.destroy();
          return;
        }
        const reply =
          message.op === "hello"
            ? { op: "hello", version: options.version ?? 1 }
            : message.op === "pane"
              ? { op: "pane", id: message.id, envFile: `/home/t/.bigbud/run/env-${message.id}.sh` }
              : { op: message.op, id: message.id };
        socket.write(`${JSON.stringify(reply)}\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanup.push(() => {
    peer?.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lease = new Uint8Array(32);
  const calls: string[] = [];
  const owner: TerminalHookRelayOwner = {
    openTerminalHookRelay: async (): Promise<TerminalHookRelayState> => {
      calls.push("open");
      return { lease, phase: "listening", socketPath: path };
    },
    terminalHookRelayStatus: async (): Promise<TerminalHookRelayState> =>
      options.exitCode === undefined
        ? { lease, phase: "lost" }
        : { lease, phase: "exited", exitCode: options.exitCode },
    closeTerminalHookRelay: async (): Promise<TerminalHookRelayState> => {
      calls.push("close");
      return { lease, phase: "closed" };
    },
  };
  const relays = makeDirectSshHookRelays((_target, use) => use(owner), undefined, options.policy);
  const push = (event: Json) => peer?.write(`${JSON.stringify(event)}\n`);
  return { relays, seen, calls, push, drop: () => peer?.destroy() };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

describe("Direct SSH terminal hook relays", () => {
  it("registers a pane, routes its status, and closes the relay with the last pane", async () => {
    const relay = await fakeRelay();
    const pane = await relay.relays.register("ssh:a", files);
    expect(pane?.envFile).toMatch(/^\/home\/t\/\.bigbud\/run\/env-[0-9a-f-]+\.sh$/);
    const statuses: PtyAgentStatus[] = [];
    pane!.onStatus((status) => statuses.push(status));
    const id = relay.seen.find((m) => m.op === "pane")!.id;
    // Files travel as text with their paths; no token or credential is part of a request.
    expect(relay.seen.find((m) => m.op === "pane")!.files).toEqual([
      { path: "bin/claude", content: "#!/bin/sh\n", executable: true },
    ]);
    relay.push({
      event: "status",
      id: "other",
      launch: 1,
      revision: 1,
      state: "working",
      completedTurn: 0,
      provider: "claude",
    });
    relay.push({
      event: "status",
      id,
      launch: 1,
      revision: 2,
      state: "needs-approval",
      completedTurn: 0,
      provider: "claude",
    });
    relay.push({
      event: "status",
      id,
      launch: 1,
      revision: 3,
      state: "finished",
      completedTurn: 1,
      provider: "claude",
    });
    await until(() => statuses.length === 2);
    expect(statuses).toMatchObject([
      { state: "needs-approval", completedTurn: 0, revision: 2 },
      { state: "finished", completedTurn: 1, revision: 3 },
    ]);
    const late: PtyAgentStatus[] = [];
    pane!.onStatus((status) => late.push(status));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ state: "finished", completedTurn: 0, revision: 3 });

    pane!.release();
    pane!.release();
    await until(() => relay.calls.includes("close"));
    expect(relay.calls).toEqual(["open", "close"]);
  });

  it("relays the tagged prompt-marker scripts to the pane unchanged", async () => {
    const relay = await fakeRelay();
    const hookFiles = remoteAgentHookFiles();
    const pane = await relay.relays.register("ssh:a", hookFiles);
    expect(pane).toBeDefined();
    const sent = new Map(
      (
        relay.seen.find((m) => m.op === "pane")!.files as Array<{ path: string; content: string }>
      ).map((file) => [file.path, file.content]),
    );
    const decoder = new TextDecoder();
    for (const name of ["zsh/.zshenv", "bash/bigbud.bash", "fish/fish/vendor_conf.d/bigbud.fish"]) {
      const local = hookFiles.find((file) => file.relativePath === name);
      expect(sent.get(name)).toBe(decoder.decode(local?.content));
      expect(sent.get(name)).toContain("133;A;bb=1");
    }
    pane!.release();
  });

  it("shares one relay per target and degrades live panes to unknown when it is lost", async () => {
    const relay = await fakeRelay();
    const first = await relay.relays.register("ssh:a", files);
    const second = await relay.relays.register("ssh:a", files);
    expect(relay.calls).toEqual(["open"]);
    const statuses: PtyAgentStatus[] = [];
    first!.onStatus((status) => statuses.push(status));
    const id = relay.seen.find((m) => m.op === "pane")!.id;
    relay.push({
      event: "status",
      id,
      launch: 3,
      revision: 5,
      state: "working",
      completedTurn: 0,
      provider: "claude",
    });
    await until(() => statuses.length === 1);
    relay.drop();
    await until(() => statuses.length === 2);
    expect(statuses[1]).toMatchObject({ state: "unknown", revision: 6, completedTurn: 0 });
    await until(() => relay.calls.includes("close"));
    second!.release();
    // The next pane opens a fresh relay.
    await relay.relays.register("ssh:a", files);
    expect(relay.calls.filter((call) => call === "open")).toHaveLength(2);
  });

  it("leaves hooks off for an older managed agent", async () => {
    const relay = await fakeRelay({ version: 0 });
    expect(await relay.relays.register("ssh:a", files)).toBeUndefined();
    expect(relay.seen.filter((m) => m.op === "pane")).toEqual([]);
  });

  it("disables only the selected host's relay and allows a new pane after re-enabling it", async () => {
    const policy = new DirectSshHookPolicy();
    const defaults = { terminalAgentHooksEnabled: true, terminalHookHostOverrides: {} };
    policy.apply(defaults);
    const first = await fakeRelay({ policy });
    const second = await fakeRelay({ policy });
    expect(await first.relays.register(TARGET, files)).toBeDefined();
    const other = await second.relays.register("ssh:other", files);
    expect(other).toBeDefined();
    policy.apply({
      ...defaults,
      terminalHookHostOverrides: { [relayHostIdentity(TARGET)!.key]: false },
    });
    await until(() => first.calls.includes("close"));
    expect(second.calls).toEqual(["open"]);
    expect(await first.relays.register(TARGET, files)).toBeUndefined();
    expect(first.calls).toEqual(["open", "close"]);
    policy.apply(defaults);
    const reopened = await first.relays.register(TARGET, files);
    expect(reopened).toBeDefined();
    reopened?.release();
    other?.release();
  });

  it("leaves hooks off when the owner cannot open a relay", async () => {
    const relays = makeDirectSshHookRelays(async () => {
      throw new Error("owner unavailable");
    });
    expect(await relays.register("ssh:a", files)).toBeUndefined();
  });

  it("records each host's relay outcome for Settings without paths or tokens", async () => {
    const active = await fakeRelay();
    const pane = await active.relays.register(TARGET, files);
    expect(stateOf()).toMatchObject({ state: "active", hostLabel: "dev@box.example" });
    expect(JSON.stringify(terminalHookRelayStates())).not.toContain(pane!.envFile);
    active.drop();
    await until(() => stateOf()?.state === "lost");

    for (const [options, state] of [
      [{ version: 0 }, "update-required"],
      [{ silent: true, exitCode: 12 }, "not-installed"],
      [{ silent: true, exitCode: 2 }, "update-required"],
      [{ silent: true }, "unavailable"],
    ] as const) {
      const relay = await fakeRelay(options);
      expect(await relay.relays.register(TARGET, files)).toBeUndefined();
      expect(stateOf()?.state, JSON.stringify(options)).toBe(state);
    }
  });

  it("records an unavailable relay when the owner refuses it", async () => {
    const relays = makeDirectSshHookRelays(async () => {
      throw new Error("owner unavailable");
    });
    await relays.register(TARGET, files);
    expect(stateOf()?.state).toBe("unavailable");
  });
});
