/**
 * Fresh Codex CLI version check for each new process. Existing sessions keep their binding.
 */

import { type ChildProcess, execFile, type ExecFileException, spawnSync } from "node:child_process";

import {
  formatCodexCliUpgradeMessage,
  isCodexCliVersionSupported,
  parseCodexCliVersion,
} from "../provider/codexCliVersion";
import { killProcessTree } from "../utils/killProcessTree.ts";

/** Maximum time in milliseconds to wait for `codex --version` to respond. */
export const CODEX_VERSION_CHECK_TIMEOUT_MS = 4_000;

interface CodexVersionCheckInput {
  readonly binaryPath: string;
  readonly cwd: string;
  readonly homePath?: string;
}

const VERSION_ARGS = ["--version"];

const versionCheckOptions = (input: CodexVersionCheckInput) => ({
  cwd: input.cwd,
  env: {
    ...process.env,
    ...(input.homePath ? { CODEX_HOME: input.homePath } : {}),
  },
  encoding: "utf8" as const,
  shell: process.platform === "win32",
  maxBuffer: 1024 * 1024,
});

/** Returns the parsed version, or throws the user-facing error for this check result. */
function interpretVersionCheck(
  binaryPath: string,
  result: {
    /** The check could not run or did not finish. */
    readonly error?: Error | undefined;
    readonly status: number | null;
    readonly stdout: string | null;
    readonly stderr: string | null;
  },
): string | undefined {
  if (result.error) {
    const lower = result.error.message.toLowerCase();
    if (
      lower.includes("enoent") ||
      lower.includes("command not found") ||
      lower.includes("not found")
    ) {
      const msg = `Codex CLI (${binaryPath}) is not installed or not executable.`;
      throw new Error(msg);
    }
    const msg = `Failed to execute Codex CLI version check: ${result.error.message || String(result.error)}`;
    throw new Error(msg);
  }

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.status !== 0) {
    const detail = stderr.trim() || stdout.trim() || `Command exited with code ${result.status}.`;
    const msg = `Codex CLI version check failed. ${detail}`;
    throw new Error(msg);
  }

  const parsedVersion = parseCodexCliVersion(`${stdout}\n${stderr}`);
  if (parsedVersion && !isCodexCliVersionSupported(parsedVersion)) {
    const msg = formatCodexCliUpgradeMessage(parsedVersion);
    throw new Error(msg);
  }

  return parsedVersion ?? undefined;
}

/**
 * Asserts that the Codex CLI binary at `binaryPath` meets the minimum
 * supported version requirement.  Throws an `Error` with a human-readable
 * upgrade message when the binary is missing, unexecutable, or too old.
 * Rechecks changed binaries, PATH resolution, homes, and configurations on future starts.
 *
 * Blocks the event loop: session starts use `assertSupportedCodexCliVersionAsync`.
 */
export function assertSupportedCodexCliVersion(input: CodexVersionCheckInput): string | undefined {
  const result = spawnSync(input.binaryPath, VERSION_ARGS, {
    ...versionCheckOptions(input),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CODEX_VERSION_CHECK_TIMEOUT_MS,
  });
  return interpretVersionCheck(input.binaryPath, result);
}

/**
 * The same check without blocking the event loop. An aborted `signal` stops the check and rejects
 * with the abort reason, so the caller never spawns a process for a cancelled start.
 */
export async function assertSupportedCodexCliVersionAsync(
  input: CodexVersionCheckInput,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  const result = await new Promise<Parameters<typeof interpretVersionCheck>[1]>(
    (resolve, reject) => {
      let child: ChildProcess;
      const onExit = (error: ExecFileException | null, stdout: string, stderr: string) => {
        cleanup();
        // A numeric `code` is the exit status of a command that ran; anything else means it
        // could not run, or was killed before it finished.
        const status = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolve({
          error: error !== null && status === null ? error : undefined,
          status,
          stdout,
          stderr,
        });
      };
      try {
        child = execFile(input.binaryPath, VERSION_ARGS, versionCheckOptions(input), onExit);
      } catch (error) {
        // Some start failures, such as a corrupt binary, throw instead of reaching the callback.
        resolve({ error: error as Error, status: null, stdout: null, stderr: null });
        return;
      }
      child.stdin?.end();
      // Settle at the limit itself: a descendant holding the output pipes open would otherwise
      // delay the `execFile` callback for as long as it lives.
      const stop = () => {
        cleanup();
        killProcessTree(child, "SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
      };
      const onAbort = () => {
        stop();
        reject(signal!.reason);
      };
      const timer = setTimeout(() => {
        stop();
        const error = new Error(`timed out after ${CODEX_VERSION_CHECK_TIMEOUT_MS} ms`);
        resolve({ error, status: null, stdout: null, stderr: null });
      }, CODEX_VERSION_CHECK_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    },
  );
  signal?.throwIfAborted();
  return interpretVersionCheck(input.binaryPath, result);
}
