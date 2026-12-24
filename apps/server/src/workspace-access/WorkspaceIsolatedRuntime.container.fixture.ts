import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { label, environment, policy, verify } from "./WorkspaceIsolatedRuntime.policy.ts";
import { privateFixtureTurn } from "./WorkspaceIsolatedRuntime.protocol.ts";

// Offline qualification only. No entry point from server composition, SSH,
// provider selection or the workspace agent. Never use a named base image.
const docker = process.env.BIGBUD_TEST_LOCAL_DOCKER;
const rustc = process.env.BIGBUD_TEST_ISOLATED_RUSTC;
export const enabled = process.env.BIGBUD_TEST_ISOLATED_RUNTIME === "1";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const sentinel = Buffer.from("public test control, must be unreadable by the provider");

// Verify the only startup payload, not a script, an interpreter or a mutable path.
function pinStaticArm64(bytes: Buffer) {
  if (
    bytes.length < 64 ||
    bytes.readUInt32BE(0) !== 0x7f454c46 ||
    bytes[4] !== 2 ||
    bytes[5] !== 1 ||
    ![2, 3].includes(bytes.readUInt16LE(16)) ||
    bytes.readUInt16LE(18) !== 183
  )
    throw new Error("Expected arm64 ELF64");
  const offset = Number(bytes.readBigUInt64LE(32));
  const size = bytes.readUInt16LE(54);
  const count = bytes.readUInt16LE(56);
  if (offset < 64 || size !== 56 || !count || offset + count * size > bytes.length)
    throw new Error("Invalid ELF program table");
  for (let i = 0; i < count; i++)
    if (bytes.readUInt32LE(offset + i * size) === 3) throw new Error("Unexpected interpreter");
  return digest(bytes);
}

type Fault = "stale" | "replay" | "cancel-after-ready";

// Only the synthetic one-turn protocol crosses this pipe. Do not retain partial
// output on cancellation, excess bytes, a child error or unverified shutdown.
async function exchange(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  fault?: Fault,
) {
  const turn = privateFixtureTurn(41);
  const stop = new AbortController();
  const lifetime = AbortSignal.any([
    stop.signal,
    AbortSignal.timeout(10000),
    ...(signal ? [signal] : []),
  ]);
  lifetime.throwIfAborted();
  const child = spawn(executable, args, {
    env,
    stdio: "pipe",
    signal: lifetime,
    killSignal: "SIGKILL",
  });
  return new Promise<number>((resolve, reject) => {
    let failed = false;
    function refuse() {
      failed = true;
      if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    }
    child.on("error", refuse);
    child.stdin.on("error", refuse);
    child.stdout.on("error", refuse);
    child.stderr.on("data", refuse);
    child.stderr.on("error", refuse);
    child.stdout.on("data", (chunk: Buffer) => {
      if (failed) return;
      try {
        const reply = turn.feed(chunk);
        if (!reply) return;
        if (!reply.finish) {
          if (fault === "cancel-after-ready") stop.abort();
          else child.stdin.write(reply.data);
          return;
        }
        if (fault === "stale") reply.data.writeUInt8(reply.data.readUInt8(2) ^ 1, 2);
        child.stdin.end(fault === "replay" ? Buffer.concat([reply.data, reply.data]) : reply.data);
      } catch {
        refuse();
      }
    });
    child.once("close", (code, reason) => {
      if (stop.signal.aborted) return reject(new Error("Cancelled after readiness"));
      if (failed || code !== 0 || reason || lifetime.aborted)
        return reject(new Error(`Private fixture refused (exit ${code})`));
      try {
        resolve(turn.complete());
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function withPrivateContainer<T>(
  run: (fixture: {
    turn: (signal?: AbortSignal, fault?: Fault) => Promise<number>;
    verifyDigest: (expected: string) => void;
    pin: string;
    state: () => { Status: string; ExitCode: number; OOMKilled: boolean };
  }) => Promise<T>,
) {
  if (!enabled || !docker || !rustc || !isAbsolute(docker) || !isAbsolute(rustc))
    throw new Error("Explicit local fixture toolchain required");
  const dir = mkdtempSync("/private/tmp/bb-private-runtime-");
  const token = randomUUID();
  const env = { HOME: dir, TMPDIR: dir, PATH: "/usr/bin:/bin", LANG: "C", COPYFILE_DISABLE: "1" };
  const cli = ["--host", "unix:///var/run/docker.sock", "--config", dir];
  const command = (bin: string, args: string[], input?: Buffer) =>
    execFileSync(bin, args, { cwd: dir, env, input, timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  const local = (args: string[], input?: Buffer) => command(docker, [...cli, ...args], input);
  let image = "";
  const name = `bb-private-${token}`;
  try {
    if (
      local(["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"]).toString().trim() !==
      "linux/arm64"
    )
      throw new Error("Linux arm64 Docker engine required");
    const source = fileURLToPath(new URL("./WorkspaceIsolatedRuntime.fixture.rs", import.meta.url));
    command(rustc, [
      "--edition=2024",
      "--crate-name=isolated_provider_fixture",
      "--target=aarch64-unknown-linux-musl",
      "-C",
      "linker=rust-lld",
      "-C",
      "panic=abort",
      "-C",
      "opt-level=s",
      "-C",
      "strip=symbols",
      "-Dwarnings",
      "-o",
      join(dir, "provider"),
      source,
    ]);
    chmodSync(join(dir, "provider"), 0o555);
    mkdirSync(join(dir, "state"), { mode: 0o700 });
    writeFileSync(join(dir, "sentinel"), sentinel);
    chmodSync(join(dir, "sentinel"), 0o444);
    const pin = pinStaticArm64(readFileSync(join(dir, "provider")));
    const tar = command("/usr/bin/tar", [
      "--format=ustar",
      "--numeric-owner",
      "--uid",
      "65534",
      "--gid",
      "65534",
      "-cf",
      "-",
      "provider",
      "sentinel",
      "state",
    ]);
    image = local(
      ["image", "import", "--platform", "linux/arm64", "--change", `LABEL ${label}=${token}`, "-"],
      tar,
    )
      .toString()
      .trim();
    if (!/^sha256:[0-9a-f]{64}$/u.test(image)) throw new Error("Missing immutable image identity");
    const filter = join(dir, "policy.json");
    writeFileSync(filter, policy, { mode: 0o600 });
    const id = local([
      "create",
      "--pull=never",
      "--name",
      name,
      "--label",
      `${label}=${token}`,
      "--hostname=private-fixture",
      "--network=none",
      "--ipc=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      `--security-opt=seccomp=${filter}`,
      "--pids-limit=1",
      "--memory=64m",
      "--memory-swap=64m",
      "--cpus=0.5",
      "--ulimit=nofile=32:32",
      "--ulimit=core=0",
      "--user=65534:65534",
      "--workdir=/state",
      "--log-driver=none",
      "--no-healthcheck",
      "--interactive",
      ...environment.flatMap((e) => ["--env", e]),
      image,
      "/provider",
    ])
      .toString()
      .trim();
    if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error("Missing private container ID");
    const packaged = (file: string) =>
      command("/usr/bin/tar", ["-xOf", "-"], local(["cp", `${id}:/${file}`, "-"]));
    const verifyDigest = (expected: string) => {
      if (digest(packaged("provider")) !== expected || !packaged("sentinel").equals(sentinel))
        throw new Error("Private fixture image mismatch");
    };
    let started = false;
    const state = (): { Status: string; ExitCode: number; OOMKilled: boolean } =>
      JSON.parse(local(["container", "inspect", "--format", "{{json .State}}", id]).toString());
    const turn = async (signal?: AbortSignal, fault?: Fault) => {
      if (started) throw new Error("Fixture already consumed");
      started = true;
      signal?.throwIfAborted();
      verifyDigest(pin);
      verify(JSON.parse(local(["container", "inspect", id]).toString())[0], image, token);
      const result = await exchange(
        docker,
        [...cli, "start", "--attach", "--interactive", id],
        env,
        signal,
        fault,
      );
      const final = state();
      if (final.Status !== "exited" || final.ExitCode !== 0 || final.OOMKilled || signal?.aborted)
        throw new Error("Unconfirmed private runtime exit");
      return result;
    };
    return await run({ turn, verifyDigest, pin, state });
  } finally {
    try {
      const owned = local([
        "ps",
        "--all",
        "--no-trunc",
        "--filter",
        `label=${label}=${token}`,
        "--format",
        "{{.ID}} {{.Names}}",
      ]);
      for (const row of owned.toString().trim().split("\n")) {
        const [id, ownedName] = row.split(" ");
        if (id && ownedName === name && /^[a-f0-9]{64}$/u.test(id))
          local(["container", "rm", "--force", id]);
      }
      if (
        /^sha256:[0-9a-f]{64}$/u.test(image) &&
        local(["image", "inspect", "--format", `{{index .Config.Labels "${label}"}}`, image])
          .toString()
          .trim() === token
      )
        local(["image", "rm", image]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
