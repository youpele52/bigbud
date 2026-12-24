import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openModelChannel } from "./WorkspaceNativeSandbox.linux.channel.ts";
import { hostMachine, syntheticElf } from "./WorkspaceNativeSandbox.linux.fixture.ts";
import { linuxPrivateLaunch } from "./WorkspaceNativeSandbox.linux.launch.ts";
import { clearLinuxPayloads } from "./WorkspaceNativeSandbox.linux.payload.ts";
import { recordLinuxSandboxState } from "./WorkspaceNativeSandbox.linux.probe.ts";

const LAUNCHER = "/opt/bigbud/bigbud-linux-sandbox";
let root = "";
let binary = "";
let previous: string | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bb-llaunch-")));
  binary = join(root, "codex");
  // Static, so staging never consults a dynamic linker on this host.
  writeFileSync(binary, syntheticElf({ machine: hostMachine }));
  chmodSync(binary, 0o755);
  previous = process.env.BIGBUD_LINUX_SANDBOX_BINARY;
  process.env.BIGBUD_LINUX_SANDBOX_BINARY = LAUNCHER;
  recordLinuxSandboxState({ kind: "probed", qualified: true, reason: null, landlockAbi: 6 });
});

afterEach(() => {
  clearLinuxPayloads();
  recordLinuxSandboxState({ kind: "unconfigured" });
  if (previous === undefined) delete process.env.BIGBUD_LINUX_SANDBOX_BINARY;
  else process.env.BIGBUD_LINUX_SANDBOX_BINARY = previous;
  rmSync(root, { recursive: true, force: true });
});

const state = () => {
  const folder = join(root, `state-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(folder, { mode: 0o700 });
  return folder;
};

const launch = (overrides: Partial<Parameters<typeof linuxPrivateLaunch>[0]> = {}) =>
  linuxPrivateLaunch({
    name: "codex",
    binary,
    state: state(),
    args: ["app-server", "--stdio"],
    env: { HOME: "/state/home", TMPDIR: "/state/tmp", PATH: "/usr/bin:/bin", LC_ALL: "C" },
    port: "4321",
    ...overrides,
  });

describe("linuxPrivateLaunch", () => {
  it("wraps a pinned copy for the launcher with only the allowed environment", async () => {
    const result = await launch();
    try {
      const payload = result.args[2]!;
      const folder = result.args[4]!;
      expect(result.command).toBe(LAUNCHER);
      expect(result.env).toEqual({});
      expect(result.cwd).toBe(folder);
      expect(result.args).toEqual([
        "run",
        "--payload",
        payload,
        "--state",
        folder,
        "--model-socket",
        join(folder, "model.sock"),
        "--model-port",
        "4321",
        "--env",
        "LC_ALL=C",
        "--",
        "/payload/codex",
        "app-server",
        "--stdio",
      ]);
      expect(statSync(join(payload, "codex")).mode & 0o777).toBe(0o500);
      expect(statSync(join(folder, "data")).isDirectory()).toBe(true);
      expect(statSync(join(folder, "model.sock")).isSocket()).toBe(true);
    } finally {
      await result.release();
    }
  });

  it("reuses the staged payload for the same executable and restages a changed one", async () => {
    const first = await launch({ port: undefined });
    const second = await launch({ port: undefined });
    expect(second.args[2]).toBe(first.args[2]);
    await first.release();
    await second.release();
    writeFileSync(
      binary,
      Buffer.concat([syntheticElf({ machine: hostMachine }), Buffer.from([0])]),
    );
    const third = await launch({ port: undefined });
    expect(third.args[2]).not.toBe(first.args[2]);
    await third.release();
  });

  it.each([
    ["another HOME", { HOME: "/home/user" }],
    ["another TMPDIR", { TMPDIR: "/tmp" }],
    ["a loader variable", { LD_PRELOAD: "/state/x.so" }],
    ["a lowercase key", { lower: "1" }],
  ])("refuses %s", async (_label, env) => {
    await expect(launch({ env })).rejects.toThrow(/refused/);
  });

  it("refuses a foreign or untrusted executable", async () => {
    writeFileSync(binary, syntheticElf({ machine: hostMachine === 62 ? 183 : 62 }));
    await expect(launch()).rejects.toThrow(/Unqualified Linux sandbox payload/);
    writeFileSync(binary, syntheticElf({ machine: hostMachine }));
    chmodSync(binary, 0o777);
    await expect(launch()).rejects.toThrow(/Unqualified Linux sandbox payload/);
  });

  it("refuses an unqualified probe, a missing or relative launcher, and a bad port", async () => {
    recordLinuxSandboxState({ kind: "probed", qualified: false, reason: "x", landlockAbi: 6 });
    await expect(launch()).rejects.toThrow(/not qualified/);
    recordLinuxSandboxState({ kind: "probed", qualified: true, reason: null, landlockAbi: 6 });
    process.env.BIGBUD_LINUX_SANDBOX_BINARY = "bigbud-linux-sandbox";
    await expect(launch()).rejects.toThrow(/not qualified/);
    process.env.BIGBUD_LINUX_SANDBOX_BINARY = LAUNCHER;
    await expect(launch({ port: "70000" })).rejects.toThrow(/port/);
  });
});

describe("openModelChannel", () => {
  it("relays the sandbox's connections to the loopback model port", async () => {
    const model = createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const { port } = model.address() as { port: number };
    const path = join(root, "model.sock");
    const channel = await openModelChannel(path, port);
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const client = connect(path, () => client.end("bigbud-probe"));
        let data = "";
        client.on("data", (chunk) => (data += chunk));
        client.on("end", () => resolve(data));
        client.on("error", reject);
      });
      expect(reply).toBe("bigbud-probe");
    } finally {
      await channel.close();
      model.close();
    }
  });
});
