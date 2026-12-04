import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";

import type { PtyAgentStatus } from "../Services/PTY.ts";
import { remoteAgentHookFiles } from "../shellIntegration/shellIntegration.ts";
import { REMOTE_AGENT_STATUS_CAPABILITY } from "../../remote-agent/remoteAgentProtocol.terminalAgent.ts";
import { RemoteAgentConnection } from "../../remote-agent/remoteAgentConnection.ts";
import { RemoteAgentPtyClient } from "../../remote-agent/remoteAgentPtyClient.ts";
import { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import type { RemoteAgentRuntime } from "../../remote-agent/remoteAgentRuntime.ts";
import { terminalHookSshProxyOwner } from "./terminalHookSshE2e.proxyOwner.ts";
import { makeTerminalHookSshFixture } from "./terminalHookSshE2e.container.ts";
import { terminalHookSshProvider } from "./terminalHookSshE2e.provider.ts";

const enabled = process.env.BIGBUD_TEST_TERMINAL_HOOK_SSH_E2E === "1";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Json = Record<string, unknown>;

class JsonSshChannel {
  private buffered = "";
  private readonly queue: Json[] = [];
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private readonly waiters: Array<{
    readonly matches: (value: Json) => boolean;
    resolve: (value: Json) => void;
    reject: (error: Error) => void;
  }> = [];
  private closed: Error | undefined;

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    this.exit = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
    child.once("error", (error) => this.fail(error));
    child.once("close", (code, signal) => {
      if (code !== 0) this.fail(new Error(`SSH relay exited (${code ?? signal}).`));
      else this.fail(new Error("SSH relay closed."));
    });
  }

  async request(message: Json): Promise<Json> {
    const op = message.op;
    if (typeof op !== "string") throw new Error("SSH relay request is missing its operation.");
    const response = this.next((value) => value.op === op);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return response;
  }

  next(matches: (value: Json) => boolean, timeoutMs = 15_000): Promise<Json> {
    const index = this.queue.findIndex(matches);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]!);
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const waiter = { matches, resolve, reject };
      this.waiters.push(waiter);
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error("Timed out waiting for an SSH relay message."));
      }, timeoutMs);
      waiter.resolve = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      waiter.reject = (error) => {
        clearTimeout(timer);
        reject(error);
      };
    });
  }

  end(): void {
    this.child.stdin.end();
  }

  private receive(chunk: string): void {
    this.buffered += chunk;
    for (let at = this.buffered.indexOf("\n"); at >= 0; at = this.buffered.indexOf("\n")) {
      const line = this.buffered.slice(0, at);
      this.buffered = this.buffered.slice(at + 1);
      let value: Json;
      try {
        value = JSON.parse(line) as Json;
      } catch {
        this.fail(new Error(`SSH relay emitted non-JSON stdout: ${line}`));
        return;
      }
      const waiter = this.waiters.find((candidate) => candidate.matches(value));
      if (waiter) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(value);
      } else this.queue.push(value);
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }
}

function hookFilesJson() {
  return remoteAgentHookFiles().map((file) => ({
    path: file.relativePath,
    content: Buffer.from(file.content).toString("utf8"),
    executable: file.executable,
  }));
}

function states(statuses: ReadonlyArray<PtyAgentStatus>) {
  return statuses.map(({ state, completedTurn }) => ({ state, completedTurn }));
}

async function waitForFinished(read: () => ReadonlyArray<PtyAgentStatus>, label: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (read().some((status) => status.state === "finished" && status.completedTurn === 1)) return;
    await wait(25);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function installProvider(fixture: Awaited<ReturnType<typeof makeTerminalHookSshFixture>>) {
  const local = path.join(fixture.root, "provider.sh");
  await writeFile(local, terminalHookSshProvider, { mode: 0o700 });
  fixture.copyToRemote(local, "/tmp/bigbud-hook-fixture/provider.sh");
  fixture.chmodRemote("/tmp/bigbud-hook-fixture/provider.sh", "0755");
}

it.skipIf(!enabled)(
  "qualifies Direct SSH relay and managed remote PTY hook status over a disposable Alpine SSH host",
  async () => {
    const fixture = await makeTerminalHookSshFixture();
    let relay: JsonSshChannel | undefined;
    let connection: RemoteAgentConnection | undefined;
    let pty: Awaited<ReturnType<RemoteAgentPtyClient["create"]>> | undefined;
    try {
      await installProvider(fixture);

      relay = new JsonSshChannel(fixture.spawnSsh("/opt/bigbud/agent --terminal-hook-relay"));
      expect(await relay.request({ op: "hello", version: 1 })).toMatchObject({
        op: "hello",
        version: 1,
      });
      const registration = await relay.request({
        op: "pane",
        id: "direct-pane",
        files: hookFilesJson(),
      });
      expect(registration).toMatchObject({ op: "pane", id: "direct-pane" });
      const envFile = registration.envFile;
      expect(typeof envFile).toBe("string");
      expect(envFile).toMatch(/^\/tmp\/bbh-\d+-\d+\/env-direct-pane\.sh$/);

      const directProvider = await fixture.runSsh(
        `/bin/sh -c '. "${String(envFile)}"; exec "$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-claude /tmp/bigbud-hook-fixture/provider.sh'`,
      );
      expect(directProvider.code, directProvider.stderr).toBe(0);
      const directStatuses: PtyAgentStatus[] = [];
      while (!directStatuses.some((status) => status.state === "finished")) {
        const message = await relay.next((value) => value.event === "status");
        directStatuses.push({
          launch: Number(message.launch),
          revision: Number(message.revision),
          state: String(message.state),
          completedTurn: Number(message.completedTurn),
          provider: String(message.provider),
        });
      }
      expect(states(directStatuses)).toEqual([
        { state: "idle", completedTurn: 0 },
        { state: "working", completedTurn: 0 },
        { state: "needs-approval", completedTurn: 0 },
        { state: "finished", completedTurn: 1 },
      ]);
      expect(directStatuses.every((status) => status.provider === "claude")).toBe(true);
      await relay.request({ op: "release", id: "direct-pane" });
      relay.end();
      expect((await relay.exit).code).toBe(0);
      relay = undefined;

      const setup = await fixture.runSsh(
        `mkdir -p '${fixture.stateRoot}' && chmod 700 '${fixture.stateRoot}' && (nohup env BIGBUD_AGENT_STATE_DIR='${fixture.stateRoot}' /opt/bigbud/agent --supervisor >/tmp/bigbud-hook-supervisor.log 2>&1 </dev/null &) && i=0; while [ ! -S '${fixture.stateRoot}/supervisor.sock' ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; test -S '${fixture.stateRoot}/supervisor.sock'`,
        15_000,
      );
      if (setup.code !== 0) {
        const log = await fixture.runSsh(
          "while IFS= read -r line; do printf '%s\\n' \"$line\"; done < /tmp/bigbud-hook-supervisor.log",
        );
        throw new Error(`Remote supervisor did not start: ${setup.stderr} ${log.stdout}`);
      }
      const sha256 = createHash("sha256")
        .update(await readFile(fixture.helperPath))
        .digest("hex");
      const targetTriple =
        process.arch === "arm64" ? "aarch64-unknown-linux-musl" : "x86_64-unknown-linux-musl";
      const runtime: RemoteAgentRuntime = {
        generation: "e2e",
        version: "fixture",
        sha256,
        buildDigest: `fixture:${sha256}`,
        targetTriple,
        binaryPath: "/opt/bigbud/agent",
        statePath: fixture.stateRoot,
        socketPath: `${fixture.stateRoot}/supervisor.sock`,
        logPath: `${fixture.stateRoot}/supervisor.log`,
        origin: "legacy-external",
      };
      connection = await RemoteAgentConnection.ssh({
        executionTargetId: fixture.targetId,
        runtime,
        owner: terminalHookSshProxyOwner(fixture),
      });
      await connection.handshake();
      expect(connection.supportsCapability(REMOTE_AGENT_STATUS_CAPABILITY)).toBe(true);
      const workspaceHandle = "hook-e2e-workspace";
      await new RemoteAgentWorkspaceClient(connection).openWorkspace(
        workspaceHandle,
        `${fixture.remoteHome}/work`,
      );
      pty = await new RemoteAgentPtyClient(connection).create({
        workspaceHandle,
        cwd: ".",
        shell: "/bin/sh",
        cols: 80,
        rows: 24,
        lifecycle: { agentHooks: { files: remoteAgentHookFiles() } },
      });
      const remoteStatuses: PtyAgentStatus[] = [];
      pty.onAgentStatus((status) => remoteStatuses.push(status));
      pty.write(
        '"$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-claude /tmp/bigbud-hook-fixture/provider.sh\r',
      );
      await waitForFinished(() => remoteStatuses, "managed remote PTY completion");
      expect(states(remoteStatuses)).toEqual([
        { state: "idle", completedTurn: 0 },
        { state: "working", completedTurn: 0 },
        { state: "needs-approval", completedTurn: 0 },
        { state: "finished", completedTurn: 1 },
      ]);
      expect(remoteStatuses.every((status) => status.provider === "claude")).toBe(true);
    } finally {
      await pty?.close().catch(() => undefined);
      await connection?.gracefulClose(5_000).catch(() => undefined);
      if (relay) {
        relay.end();
        relay.child.kill("SIGTERM");
      }
      await fixture.dispose();
    }
  },
  180_000,
);
