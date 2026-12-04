import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  TERMINAL_HOOK_LAUNCH_MAX_FRAME_BYTES,
  TerminalHookLaunchBroker,
} from "./terminalHookLaunchBroker.ts";

const nativeLauncher = path.resolve(process.cwd(), "../../target/debug/bigbud-remote-agent");

const hookEnvironment = {
  BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: "/private/callback.sock",
  BIGBUD_TERMINAL_HOOK_TOKEN: "event-capability",
  BIGBUD_TERMINAL_HOOK_PANE: "11",
  BIGBUD_TERMINAL_HOOK_LAUNCH: "12",
};

async function request(socketPath: string, value: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let response = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      response += chunk;
    });
    socket.once("error", reject);
    socket.once("end", () => resolve(response));
    socket.once("connect", () => socket.end(`${JSON.stringify(value)}\n`));
  });
}

describe("TerminalHookLaunchBroker", () => {
  let directory: string | undefined;
  let broker: TerminalHookLaunchBroker | undefined;
  afterEach(async () => {
    await broker?.close();
    broker = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("accepts one scoped launch request and returns only launch args and hook env", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "bigbud-launch-broker-"));
    const socketPath = path.join(directory, "launch.sock");
    broker = await TerminalHookLaunchBroker.start({ socketPath });
    expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
    let current = true;
    const registration = broker.register(
      () => current,
      async ({ provider, executable, args }) => {
        expect(provider).toBe("claude");
        expect(executable).toBe("/opt/Claude Code/claude");
        return {
          args: ["--settings", JSON.stringify({ hooks: {} }), ...args],
          env: hookEnvironment,
        };
      },
    );
    const args = ["--resume", "session id"];
    const output = await request(socketPath, {
      token: registration.token,
      executable: "/opt/Claude Code/claude",
      args,
    });
    expect(JSON.parse(output)).toEqual({
      args: ["--settings", JSON.stringify({ hooks: {} }), ...args],
      env: hookEnvironment,
    });
    expect(output).not.toContain(registration.token);
    current = false;
    expect(
      await request(socketPath, {
        token: registration.token,
        executable: "/opt/Claude Code/claude",
        args,
      }),
    ).toBe("");
    registration.close();
  });

  it.skipIf(!existsSync(nativeLauncher))(
    "serves the actual native launcher through the broker into the provider child",
    async () => {
      directory = await mkdtemp(path.join(tmpdir(), "bigbud-native-launch-"));
      const socketPath = path.join(directory, "launch.sock");
      const provider = path.join(directory, "claude with spaces");
      const childArgs = ["argument with spaces", "--resume"];
      const providerScript = [
        "#!/bin/sh",
        '[ "$1" = "--settings" ] || exit 21',
        `[ "$2" = '{"hooks":{}}' ] || exit 22`,
        "shift 2",
        'printf "<%s>\\n" "$@"',
        'printf "hook-token=%s\\n" "$BIGBUD_TERMINAL_HOOK_TOKEN"',
        '[ -z "${BIGBUD_TERMINAL_LAUNCH_TOKEN+x}${BIGBUD_TERMINAL_LAUNCH_SOCKET+x}" ]',
        "",
      ].join("\n");
      await writeFile(provider, providerScript, { mode: 0o755 });
      broker = await TerminalHookLaunchBroker.start({ socketPath });
      const registration = broker.register(
        () => true,
        async ({ executable, args, cwd, codexHome }) => {
          expect(executable).toBe(provider);
          expect(cwd).toBe(process.cwd());
          expect(codexHome).toMatch(/\/(\.codex|codex-home)$/u);
          expect(args).toEqual(childArgs);
          return {
            args: ["--settings", JSON.stringify({ hooks: {} }), ...args],
            env: hookEnvironment,
          };
        },
      );
      const child = spawn(nativeLauncher, ["--terminal-launch-claude", provider, ...childArgs], {
        env: {
          ...process.env,
          BIGBUD_TERMINAL_LAUNCH_SOCKET: socketPath,
          BIGBUD_TERMINAL_LAUNCH_TOKEN: registration.token,
          BIGBUD_TERMINAL_HOOK_TOKEN: "stale-hook-token",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      const exitCode = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve(code ?? -1));
      });
      expect({ exitCode, stderr, stdout }).toEqual({
        exitCode: 0,
        stderr: "",
        stdout: "<argument with spaces>\n<--resume>\nhook-token=event-capability\n",
      });
      registration.close();
    },
    5_000,
  );

  it("caps registrations and does not unlink a replacement at close", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "bigbud-launch-broker-"));
    const socketPath = path.join(directory, "launch.sock");
    broker = await TerminalHookLaunchBroker.start({ socketPath, maxRegistrations: 1 });
    broker.register(
      () => true,
      async () => undefined,
    );
    expect(() =>
      broker!.register(
        () => true,
        async () => undefined,
      ),
    ).toThrow("Terminal launch registration limit reached");
    await unlink(socketPath);
    await writeFile(socketPath, "replacement");
    await broker.close();
    broker = undefined;
    expect(await readFile(socketPath, "utf8")).toBe("replacement");
  });

  it("bounds incomplete frames, deadlines, and concurrent connections", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "bigbud-launch-broker-"));
    const socketPath = path.join(directory, "launch.sock");
    broker = await TerminalHookLaunchBroker.start({
      socketPath,
      deadlineMs: 40,
      maxConnections: 1,
    });
    const first = connect(socketPath);
    const firstClosed = new Promise<void>((resolve) => first.once("close", resolve));
    await new Promise<void>((resolve) => first.once("connect", resolve));
    const second = connect(socketPath);
    const secondClosed = new Promise<void>((resolve) => second.once("close", resolve));
    await secondClosed;
    await firstClosed;

    const oversized = connect(socketPath);
    const oversizedClosed = new Promise<void>((resolve) => oversized.once("close", resolve));
    await new Promise<void>((resolve) => oversized.once("connect", resolve));
    oversized.write(Buffer.alloc(TERMINAL_HOOK_LAUNCH_MAX_FRAME_BYTES + 1, 0x61));
    await oversizedClosed;
  });

  it("rejects malformed requests and never returns non-hook environment", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "bigbud-launch-broker-"));
    const socketPath = path.join(directory, "launch.sock");
    broker = await TerminalHookLaunchBroker.start({ socketPath });
    const registration = broker.register(
      () => true,
      async ({ args }) => ({
        args: ["--settings", "{}", ...args],
        env: { ...hookEnvironment, HOME: "/private" },
      }),
    );
    const answer = await request(socketPath, {
      token: registration.token,
      executable: "/usr/bin/claude",
      args: [],
    });
    expect(answer).toBe("");
    expect(
      await request(socketPath, {
        token: registration.token,
        executable: "claude",
        args: [],
      }),
    ).toBe("");
  });
});
