import { execFile } from "node:child_process";
import {
  TerminalAgentHookInstallError,
  type TerminalAgentHookInstallInput,
  type TerminalAgentHookInstallStatus,
} from "@bigbud/contracts/workspace/terminal.agentHooks.ts";

import { resolveTerminalHookBinary } from "./terminalHookBinary.ts";

const INSTALL_TIMEOUT_MS = 5_000;
const STATUSES = new Set(["absent", "installed", "update-required", "foreign"]);

type Runner = (executable: string, args: readonly string[]) => Promise<string>;

const runNative: Runner = (executable, args) =>
  new Promise((resolve, reject) =>
    execFile(
      executable,
      [...args],
      { timeout: INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  );

/** Runs the native installer; it alone writes, inspects or removes bigbud's own hook file. */
export async function runTerminalHookInstall(
  input: TerminalAgentHookInstallInput,
  executable: string | undefined = resolveTerminalHookBinary(),
  run: Runner = runNative,
): Promise<TerminalAgentHookInstallStatus> {
  if (!executable) return { provider: input.provider, status: "unavailable" };
  let parsed: unknown;
  try {
    const output = await run(executable, ["--terminal-hook-install", input.provider, input.action]);
    parsed = JSON.parse(output.trim());
  } catch {
    throw new TerminalAgentHookInstallError({
      message: "The terminal hook helper could not update the hook file.",
    });
  }
  const record = parsed as { status?: unknown; path?: unknown };
  if (typeof record.status !== "string" || !STATUSES.has(record.status))
    throw new TerminalAgentHookInstallError({
      message: "The terminal hook helper returned an unexpected status.",
    });
  return {
    provider: input.provider,
    status: record.status as TerminalAgentHookInstallStatus["status"],
    ...(typeof record.path === "string" ? { path: record.path } : {}),
  };
}
