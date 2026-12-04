import { randomUUID } from "node:crypto";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const IMAGE = `FROM alpine:3.22
RUN apk add --no-cache openssh jq bash \\
 && adduser -D -h /home/hookfixture -s /bin/bash hookfixture \\
 && mkdir -p /run/sshd /opt/bigbud
`;
const remoteHome = "/home/hookfixture";
const helperTarget = "/opt/bigbud/agent";
const stateRoot = `${remoteHome}/.bigbud/agent/state`;

function docker(args: ReadonlyArray<string>, input?: string): string {
  return execFileSync("docker", [...args], {
    ...(input === undefined ? {} : { input }),
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TerminalHookSshFixture {
  readonly container: string;
  readonly root: string;
  readonly helperPath: string;
  readonly remoteHome: string;
  readonly stateRoot: string;
  readonly targetId: string;
  spawnSsh(remoteCommand: string): ChildProcessWithoutNullStreams;
  runSsh(
    remoteCommand: string,
    timeoutMs?: number,
  ): Promise<{ code: number; stdout: string; stderr: string }>;
  copyToRemote(localPath: string, remotePath: string): void;
  chmodRemote(remotePath: string, mode: string): void;
  dispose(): Promise<void>;
}

/** A new internal-only Alpine network/container; never mounts or reads host SSH state. */
export async function makeTerminalHookSshFixture(
  helperPath = process.env.BIGBUD_TEST_REMOTE_AGENT_MUSL_BINARY,
): Promise<TerminalHookSshFixture> {
  if (!helperPath) {
    throw new Error(
      "Set BIGBUD_TEST_REMOTE_AGENT_MUSL_BINARY; build it with scripts/build-terminal-hook-musl-fixture.sh.",
    );
  }
  const architecture = process.arch === "arm64" ? "ARM aarch64" : "x86-64";
  const fileInfo = execFileSync("file", [helperPath], { encoding: "utf8" });
  if (
    !fileInfo.includes("ELF") ||
    !fileInfo.includes("statically linked") ||
    !fileInfo.includes(architecture)
  ) {
    throw new Error(
      `Expected a statically linked ${architecture} musl helper, got: ${fileInfo.trim()}`,
    );
  }

  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const container = `bb-hook-e2e-${suffix}`;
  const network = `${container}-net`;
  const image = `bigbud-hook-e2e:${suffix}`;
  const root = await mkdtemp(path.join(os.tmpdir(), "bigbud-terminal-hook-e2e-"));
  let networkCreated = false;
  let imageCreated = false;
  let containerCreated = false;
  try {
    await writeFile(path.join(root, "Dockerfile"), IMAGE);
    await docker(["build", "--tag", image, root]);
    imageCreated = true;
    docker(["network", "create", "--internal", network]);
    networkCreated = true;
    docker([
      "run",
      "--detach",
      "--rm",
      "--name",
      container,
      "--network",
      network,
      image,
      "sh",
      "-c",
      "while :; do sleep 3600; done",
    ]);
    containerCreated = true;
    await chmod(root, 0o700);
    docker([
      "exec",
      container,
      "sh",
      "-eu",
      "-c",
      [
        "mkdir -p /tmp/bigbud-hook-fixture /home/hookfixture/.ssh /home/hookfixture/work /opt/bigbud",
        "password=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \\n') && printf 'hookfixture:%s\\n' \"$password\" | chpasswd && unset password",
        "ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key",
        "ssh-keygen -q -t ed25519 -N '' -f /tmp/bigbud-hook-fixture/identity",
        "cp /tmp/bigbud-hook-fixture/identity.pub /home/hookfixture/.ssh/authorized_keys",
        "chown -R hookfixture:hookfixture /home/hookfixture",
        "chmod 700 /home/hookfixture/.ssh && chmod 600 /home/hookfixture/.ssh/authorized_keys",
      ].join(" && "),
    ]);
    docker(["cp", helperPath, `${container}:${helperTarget}`]);
    docker(["exec", container, "chmod", "0755", helperTarget]);

    const serverConfig = path.join(root, "sshd_config");
    await writeFile(
      serverConfig,
      [
        "Port 2222",
        "ListenAddress 127.0.0.1",
        "HostKey /etc/ssh/ssh_host_ed25519_key",
        "PidFile /run/sshd/terminal-hook-test.pid",
        "AllowUsers hookfixture",
        "AuthorizedKeysFile .ssh/authorized_keys",
        "AuthenticationMethods publickey",
        "PubkeyAuthentication yes",
        "PasswordAuthentication no",
        "KbdInteractiveAuthentication no",
        "PermitRootLogin no",
        "PermitTTY no",
        "PermitUserEnvironment no",
        "PermitUserRC no",
        "AllowTcpForwarding no",
        "AllowAgentForwarding no",
        "X11Forwarding no",
        "DisableForwarding yes",
        "StrictModes yes",
        "LogLevel VERBOSE",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    docker(["cp", serverConfig, `${container}:/etc/ssh/sshd_config.fixture`]);
    docker(["exec", container, "/usr/sbin/sshd", "-t", "-f", "/etc/ssh/sshd_config.fixture"]);
    docker([
      "exec",
      "-d",
      container,
      "/usr/sbin/sshd",
      "-D",
      "-e",
      "-f",
      "/etc/ssh/sshd_config.fixture",
    ]);

    const publicKey = docker([
      "exec",
      container,
      "ssh-keygen",
      "-y",
      "-f",
      "/etc/ssh/ssh_host_ed25519_key",
    ]).split(/\s+/);
    let scannedKey: string[] | undefined;
    for (let attempt = 0; attempt < 40 && !scannedKey; attempt += 1) {
      try {
        const scanned = docker(["exec", container, "ssh-keyscan", "-p", "2222", "127.0.0.1"]);
        scannedKey = scanned
          .split("\n")
          .map((line) => line.split(/\s+/))
          .find((parts) => parts[1] === "ssh-ed25519");
      } catch {
        await delay(100);
      }
    }
    if (!scannedKey || scannedKey[1] !== publicKey[0] || scannedKey[2] !== publicKey[1]) {
      throw new Error("SSH host key scan did not match the freshly generated server key.");
    }
    const knownHosts = `[127.0.0.1]:2222 ${publicKey[0]} ${publicKey[1]}\n`;
    const knownHostsPath = path.join(root, "known_hosts");
    const clientConfigPath = path.join(root, "ssh_config");
    await writeFile(knownHostsPath, knownHosts, { mode: 0o600 });
    await writeFile(
      clientConfigPath,
      [
        "Host hookfixture",
        "  HostName 127.0.0.1",
        "  Port 2222",
        "  User hookfixture",
        "  IdentityFile /tmp/bigbud-hook-fixture/identity",
        "  IdentitiesOnly yes",
        "  IdentityAgent none",
        "  UserKnownHostsFile /tmp/bigbud-hook-fixture/known_hosts",
        "  GlobalKnownHostsFile none",
        "  StrictHostKeyChecking yes",
        "  HostKeyAlgorithms ssh-ed25519",
        "  PubkeyAcceptedAlgorithms ssh-ed25519",
        "  PasswordAuthentication no",
        "  KbdInteractiveAuthentication no",
        "  BatchMode yes",
        "  ConnectTimeout 2",
        "  ConnectionAttempts 1",
        "  ControlMaster no",
        "  ControlPath none",
        "  ClearAllForwardings yes",
        "  ForwardAgent no",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    docker(["cp", knownHostsPath, `${container}:/tmp/bigbud-hook-fixture/known_hosts`]);
    docker(["cp", clientConfigPath, `${container}:/tmp/bigbud-hook-fixture/ssh_config`]);
    docker([
      "exec",
      container,
      "ssh",
      "-F",
      "/tmp/bigbud-hook-fixture/ssh_config",
      "-T",
      "hookfixture",
      "true",
    ]);

    const sshConfig = "/tmp/bigbud-hook-fixture/ssh_config";
    const spawnSsh = (remoteCommand: string) =>
      spawn(
        "docker",
        ["exec", "-i", container, "ssh", "-F", sshConfig, "-T", "hookfixture", remoteCommand],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
    const runSsh = (remoteCommand: string, timeoutMs = 10_000) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawnSsh(remoteCommand);
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`Loopback SSH command timed out: ${remoteCommand}`));
        }, timeoutMs);
        child.stdout.setEncoding("utf8").on("data", (value: string) => (stdout += value));
        child.stderr.setEncoding("utf8").on("data", (value: string) => (stderr += value));
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? -1, stdout, stderr });
        });
      });
    const copyToRemote = (localPath: string, remotePath: string) =>
      docker(["cp", localPath, `${container}:${remotePath}`]);
    const chmodRemote = (remotePath: string, mode: string) =>
      docker(["exec", container, "chmod", mode, remotePath]);

    return {
      container,
      root,
      helperPath,
      remoteHome,
      stateRoot,
      targetId: `ssh:${new URLSearchParams({ host: "127.0.0.1", port: "2222", user: "hookfixture", transport: "direct-ssh" })}`,
      spawnSsh,
      runSsh,
      copyToRemote,
      chmodRemote,
      dispose: async () => {
        docker(["rm", "--force", container]);
        docker(["network", "rm", network]);
        docker(["image", "rm", image]);
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (containerCreated) docker(["rm", "--force", container]);
    if (networkCreated) docker(["network", "rm", network]);
    if (imageCreated) docker(["image", "rm", image]);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
