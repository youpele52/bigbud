import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import path from "node:path";

import { afterEach } from "vitest";

import { resetSshConnectionStatesForTest } from "./sshConnectionStates.ts";

/**
 * Phase 7 live harness: a real `bigbud-ssh-owner --production` against a private loopback
 * sshd this harness starts in `BIGBUD_TEST_SSH_OWNER_LIVE_DIR` (its own keys and known_hosts;
 * never the user's `~/.ssh`), on 127.0.0.1 only, for the current user. Evidence is value-free
 * JSON lines in `BIGBUD_TEST_SSH_OWNER_LIVE_EVIDENCE`. Env-gated:
 * BIGBUD_TEST_SSH_OWNER_LIVE_STATES=1 BIGBUD_TEST_SSH_OWNER_BIN=<owner>.
 *
 * @module sshOwnerConnectionStates.live.fixture
 */
export const enabled =
  process.env.BIGBUD_TEST_SSH_OWNER_LIVE_STATES === "1" &&
  process.env.BIGBUD_TEST_SSH_OWNER_BIN !== undefined &&
  process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR !== undefined &&
  process.platform === "darwin";
const evidenceFile = process.env.BIGBUD_TEST_SSH_OWNER_LIVE_EVIDENCE;
export const record = async (entry: Record<string, unknown>) => {
  if (evidenceFile)
    await appendFile(evidenceFile, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
};
export const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "other";

/** Kills the listener sshd and every session sshd under it (the "network" for this host). */
export function dropNetwork(configPath: string) {
  const listeners = execFileSync("/usr/bin/pgrep", ["-f", configPath])
    .toString()
    .trim()
    .split("\n");
  for (const pid of listeners.filter(Boolean)) {
    const sessions = (() => {
      try {
        return execFileSync("/usr/bin/pgrep", ["-P", pid]).toString().trim().split("\n");
      } catch {
        return [];
      }
    })();
    for (const child of [...sessions.filter(Boolean), pid]) {
      try {
        process.kill(Number(child), "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
}

const restarted: ChildProcess[] = [];
afterEach(() => {
  for (const child of restarted.splice(0)) child.kill("SIGTERM");
  resetSshConnectionStatesForTest();
});

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(),
      );
    });
  });

/**
 * A private sshd: fresh host and client keys, empty known_hosts, loopback only. With `logFile`,
 * sshd logs at VERBOSE there (each authentication is one `Accepted publickey` line).
 * `listen` adds loopback addresses (for example `::1`, where `localhost` resolves first).
 */
export async function startPrivateSshd(
  dir: string,
  permitTty = false,
  logFile?: string,
  listen: ReadonlyArray<"127.0.0.1" | "::1"> = ["127.0.0.1"],
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keygen = (file: string) =>
    execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  keygen(path.join(dir, "host_key"));
  keygen(path.join(dir, "identity"));
  await writeFile(
    path.join(dir, "authorized_keys"),
    await readFile(path.join(dir, "identity.pub")),
    {
      mode: 0o600,
    },
  );
  await writeFile(path.join(dir, "known_hosts"), "", { mode: 0o600 });
  const port = await freePort();
  const configPath = path.join(dir, "sshd_config");
  await writeFile(
    configPath,
    [
      `Port ${port}`,
      ...listen.map((address) => `ListenAddress ${address}`),
      `HostKey ${path.join(dir, "host_key")}`,
      `AuthorizedKeysFile ${path.join(dir, "authorized_keys")}`,
      `PidFile ${path.join(dir, "sshd.pid")}`,
      "UsePAM no",
      "StrictModes no",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      `PermitTTY ${permitTty ? "yes" : "no"}`,
      ...(logFile ? ["LogLevel VERBOSE"] : []),
      "",
    ].join("\n"),
  );
  const start = () => {
    const log = logFile ? ["-E", logFile] : ["-e"];
    const child = spawn("/usr/sbin/sshd", ["-D", ...log, "-f", configPath], { stdio: "ignore" });
    restarted.push(child);
  };
  start();
  await new Promise((resolve) => setTimeout(resolve, 500));
  return {
    configPath,
    start,
    target: {
      host: "127.0.0.1",
      port,
      user: userInfo().username,
      identityFile: path.join(dir, "identity"),
      knownHostsFile: path.join(dir, "known_hosts"),
      cwd: dir,
      remoteBinary: "/unused",
    },
  };
}

/**
 * Kills only this test's own owner: a process running exactly `binary` whose parent is this
 * test process. Never a pattern kill, so another bigbud's owner (the user's dev app) is safe
 * even if it ran the same binary path.
 */
export function killFixtureOwner(binary: string): number {
  const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,args="]).toString().split("\n");
  const mine = rows
    .map((row) => row.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/u))
    .filter((match): match is RegExpMatchArray => match !== null)
    .filter((match) => Number(match[2]) === process.pid && match[3]!.startsWith(binary))
    .map((match) => Number(match[1]));
  if (mine.length !== 1)
    throw new Error(`expected exactly one fixture owner, found ${mine.length}`);
  process.kill(mine[0]!, "SIGKILL");
  return mine[0]!;
}
