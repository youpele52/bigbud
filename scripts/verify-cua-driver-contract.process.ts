import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

export const CONTRACT_STDERR_TAIL_BYTES = 4_096;
export const CONTRACT_COMMAND_OUTPUT_BYTES = 25 * 1024 * 1024;
export const CONTRACT_STOP_GRACE_MS = 5_000;
export const CONTRACT_KILL_GRACE_MS = 5_000;
const STATUS_CALL_TIMEOUT_MS = 1_000;
const STATUS_POLL_INTERVAL_MS = 100;
// Short `/tmp` prefix keeps the Unix socket path under the sun_path limit (as activation does).
const UNIX_DIRECTORY_PREFIX = "/tmp/bigbud-cua-contract-";

/** The subset of `ChildProcess` the harness relies on, so tests can pass fakes. */
export interface ContractChild {
  /** `undefined` when the process never started (spawn `error`). */
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface ContractPrivateDirectory {
  readonly directory: string;
  readonly endpoint: string;
  readonly pidFile: string;
  readonly stateHome: string;
}

/** One 0700 run directory: socket, PID file, policy, download and Driver state home. */
export function createContractPrivateDirectory(
  platform: NodeJS.Platform = process.platform,
): ContractPrivateDirectory {
  const directory = FS.mkdtempSync(
    platform === "win32" ? Path.join(OS.tmpdir(), "bigbud-cua-contract-") : UNIX_DIRECTORY_PREFIX,
  );
  FS.chmodSync(directory, 0o700);
  const stateHome = Path.join(directory, "state");
  FS.mkdirSync(stateHome, { mode: 0o700 });
  return {
    directory,
    endpoint:
      platform === "win32"
        ? `\\\\.\\pipe\\bigbud-cua-contract-${Crypto.randomUUID()}`
        : Path.join(directory, "cua.sock"),
    pidFile: Path.join(directory, "cua.pid"),
    stateHome,
  };
}

export function hasChildExited(child: ContractChild): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Consume stderr into a bounded tail and, unless a client reads it, discard
 * stdout, so a chatty child never blocks on a full pipe.
 */
export function drainContractChild(
  child: ContractChild,
  options: { readonly drainStdout: boolean },
): { readonly stderrTail: () => string } {
  let tail = "";
  // An unhandled `error` event would crash the harness before children are joined.
  child.on("error", (error) => {
    tail = `${tail} ${error.message}`.slice(-CONTRACT_STDERR_TAIL_BYTES);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    tail = `${tail}${chunk.toString()}`.slice(-CONTRACT_STDERR_TAIL_BYTES);
  });
  if (options.drainStdout) child.stdout?.resume();
  return { stderrTail: () => tail };
}

function waitForExit(child: ContractChild, timeoutMs: number): Promise<boolean> {
  if (hasChildExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(hasChildExited(child)), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** SIGTERM, await the real exit, escalate to SIGKILL after a bounded delay. */
export async function stopAndAwaitContractChild(
  child: ContractChild,
  options: { readonly graceMs?: number; readonly killMs?: number } = {},
): Promise<void> {
  if (hasChildExited(child) || child.pid === undefined) return;
  child.kill("SIGTERM");
  if (await waitForExit(child, options.graceMs ?? CONTRACT_STOP_GRACE_MS)) return;
  child.kill("SIGKILL");
  if (await waitForExit(child, options.killMs ?? CONTRACT_KILL_GRACE_MS)) return;
  throw new Error("Cua Driver child did not exit after SIGKILL.");
}

/**
 * Stop every child in order and only then run `cleanup`. When any child is
 * still alive the private directory is left in place (and reported) rather
 * than removed underneath a running Driver.
 */
export async function stopContractChildrenThenCleanup(
  children: ReadonlyArray<ContractChild>,
  cleanup: () => Promise<void> | void,
  options: { readonly graceMs?: number; readonly killMs?: number } = {},
): Promise<void> {
  const failures: Array<string> = [];
  for (const child of children) {
    try {
      await stopAndAwaitContractChild(child, options);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) {
    throw new Error(`Skipped cleanup: ${failures.join(" ")}`);
  }
  await cleanup();
}

export interface ContractCommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderrTail: string;
}

/** Async, bounded one-shot command: output cap, timeout, and the child is always joined. */
export async function runContractCommand(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv | undefined,
  timeoutMs: number,
): Promise<ContractCommandResult> {
  const child = ChildProcess.spawn(command, [...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  const { stderrTail } = drainContractChild(child, { drainStdout: false });
  const chunks: Array<Buffer> = [];
  let size = 0;
  let failure: Error | null = null;
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > CONTRACT_COMMAND_OUTPUT_BYTES) {
      failure ??= new Error(`${command} output exceeded ${CONTRACT_COMMAND_OUTPUT_BYTES} bytes.`);
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  const timer = setTimeout(() => {
    failure ??= new Error(`${command} ${args.join(" ")} timed out after ${timeoutMs} ms.`);
    void stopAndAwaitContractChild(child).catch(() => undefined);
  }, timeoutMs);
  try {
    const code = await closed;
    if (failure) throw failure;
    return { code, stdout: Buffer.concat(chunks).toString("utf8"), stderrTail: stderrTail() };
  } finally {
    clearTimeout(timer);
  }
}

export async function runContractCommandOrThrow(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv | undefined,
  timeoutMs: number,
): Promise<string> {
  const result = await runContractCommand(command, args, env, timeoutMs);
  if (result.code !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (code=${result.code}): ${(result.stderrTail || result.stdout).trim()}`,
    );
  }
  return result.stdout.trim();
}

/**
 * Poll readiness under one absolute deadline: each status call is bounded by
 * the time left, and an early daemon exit fails immediately.
 */
export async function waitForContractDaemon(input: {
  readonly daemon: ContractChild;
  readonly deadlineAt: number;
  readonly status: (timeoutMs: number) => Promise<boolean>;
  readonly stderrTail: () => string;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (;;) {
    if (hasChildExited(input.daemon)) {
      throw new Error(`Cua Driver daemon exited early. ${input.stderrTail()}`.trim());
    }
    const remaining = input.deadlineAt - now();
    if (remaining <= 0) {
      throw new Error(`Cua Driver daemon did not become ready. ${input.stderrTail()}`.trim());
    }
    const ready = await input
      .status(Math.min(remaining, STATUS_CALL_TIMEOUT_MS))
      .catch(() => false);
    if (ready) return;
    await sleep(Math.min(STATUS_POLL_INTERVAL_MS, Math.max(0, input.deadlineAt - now())));
  }
}
