import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, win32 } from "node:path";

import { workspaceAgentBinaryName } from "../../../../scripts/lib/workspace-agent-target.ts";
import {
  REMOTE_AGENT_TERMINAL_LIFECYCLE_CAPABILITY,
  REMOTE_AGENT_TERMINAL_LOCAL_LAUNCH_CAPABILITY,
  REMOTE_AGENT_TERMINAL_QUERY_RESPONDER_CAPABILITY,
  REMOTE_AGENT_TERMINAL_SCREEN_CAPABILITY,
} from "../remote-agent/remoteAgentProtocol.ptyLifecycle.ts";
import { latchedTerminalHostPreference } from "./localTerminalHost.preference.ts";

/** One pool target for every local host generation; each generation is its own binding (F2). */
export const LOCAL_TERMINAL_HOST_TARGET_ID = "local-terminal-host";

/** Unix socket paths are capped near 104 bytes on macOS; keep a margin (plan §7.3 item 2). */
export const LOCAL_TERMINAL_HOST_MAX_SOCKET_PATH_BYTES = 100;

/** Flipped only after the Q1 qualification gate passes. */
export const LOCAL_TERMINAL_HOST_QUALIFIED = false;

/**
 * Capabilities a host must advertise before it receives new terminals (plan §7.3 item 6). A host
 * lacking any of them (a pre-1.9 host, or one started without `--local-desktop-host`) keeps its
 * own terminals but drains, and new terminals go to a fresh `state-<n+1>` host.
 */
export const LOCAL_TERMINAL_HOST_REQUIRED_CAPABILITIES: ReadonlyArray<string> = [
  "terminal.pty",
  "terminal.pty-inventory",
  "workspace.files",
  REMOTE_AGENT_TERMINAL_SCREEN_CAPABILITY,
  REMOTE_AGENT_TERMINAL_LIFECYCLE_CAPABILITY,
  REMOTE_AGENT_TERMINAL_LOCAL_LAUNCH_CAPABILITY,
  REMOTE_AGENT_TERMINAL_QUERY_RESPONDER_CAPABILITY,
];

/**
 * `enabled`: new local terminals go to the Rust host.
 * `adopt-only`: the kill switch. Existing hosts are adopted and their live PTYs reattach, but no
 * host is launched and no new host PTY is created; new terminals run in-process.
 */
export type LocalTerminalHostMode = "enabled" | "adopt-only";

/**
 * Before Q1 the host is opt-in (`=== "1"`); after Q1 it is opt-out (`=== "0"`). An explicit
 * `BIGBUD_TERMINAL_HOST` of `"1"` or `"0"` always wins; otherwise the saved Settings preference
 * opts in before Q1.
 */
export function resolveLocalTerminalHostMode(
  environment: NodeJS.ProcessEnv = process.env,
  qualified: boolean = LOCAL_TERMINAL_HOST_QUALIFIED,
  preferenceEnabled: boolean = latchedTerminalHostPreference(),
): LocalTerminalHostMode {
  const value = environment.BIGBUD_TERMINAL_HOST;
  if (value === "1") return "enabled";
  if (value === "0") return "adopt-only";
  if (qualified) return "enabled";
  return preferenceEnabled ? "enabled" : "adopt-only";
}

export interface LocalTerminalHostPaths {
  readonly root: string;
  readonly hostsFile: string;
  readonly runtimesDir: string;
}

export function localTerminalHostPaths(stateDir: string): LocalTerminalHostPaths {
  const root = join(stateDir, "terminal-host");
  return { root, hostsFile: join(root, "hosts.json"), runtimesDir: join(root, "runtimes") };
}

export interface LocalTerminalHostGenerationPaths {
  readonly generation: number;
  /** Also the pool connection id for this generation (F2). */
  readonly name: string;
  readonly statePath: string;
  readonly socketPath: string;
  readonly logPath: string;
}

const GENERATION_PATTERN = /^state-([1-9][0-9]{0,8})$/;

export function localTerminalHostGenerationName(generation: number): string {
  if (!Number.isSafeInteger(generation) || generation < 1 || generation > 999_999_999)
    throw new Error("Invalid local terminal host generation.");
  return `state-${generation}`;
}

export function parseLocalTerminalHostGeneration(name: string): number | undefined {
  const match = GENERATION_PATTERN.exec(name);
  return match ? Number(match[1]) : undefined;
}

const PIPE_PREFIX = "\\\\.\\pipe\\bigbud-terminal-";

/** Match Rust canonicalize on the UTF-8 generation directory, preserving case. */
export function windowsTerminalHostPipe(canonical: string): string {
  const path = canonical.replace(/^\\\\\?\\/, "");
  if (!/^[a-z]:\\/i.test(path)) throw new Error("A Windows terminal host requires a local drive.");
  return PIPE_PREFIX + createHash("sha256").update(path).digest("hex");
}

export function isWindowsTerminalHostPipe(path: string): boolean {
  return path.startsWith(PIPE_PREFIX) && /^[a-f0-9]{64}$/.test(path.slice(PIPE_PREFIX.length));
}

/** Enumerate without connecting: only the owner-checking Rust proxy should open a pipe. */
export async function windowsTerminalHostPipeExists(path: string): Promise<boolean> {
  const namespace = "\\\\.\\pipe\\";
  return (
    isWindowsTerminalHostPipe(path) &&
    (await readdir(namespace)).includes(path.slice(namespace.length))
  );
}

export function localTerminalHostGenerationPaths(
  root: string,
  generation: number,
  platform: NodeJS.Platform = process.platform,
): LocalTerminalHostGenerationPaths {
  const name = localTerminalHostGenerationName(generation);
  // Staging creates the root before discovery; a fresh generation does not exist yet.
  const windows = platform === "win32";
  const statePath = windows ? win32.join(root, name) : join(root, name);
  return {
    generation,
    name,
    statePath,
    socketPath: windows ? windowsTerminalHostPipe(statePath) : join(statePath, "supervisor.sock"),
    logPath: (windows ? win32.join : join)(statePath, "host.log"),
  };
}

export function localTerminalHostSocketPathTooLong(socketPath: string): boolean {
  return Buffer.byteLength(socketPath) > LOCAL_TERMINAL_HOST_MAX_SOCKET_PATH_BYTES;
}

/** A build digest becomes one path segment; anything unusual is hashed instead of trusted. */
export function localTerminalHostRuntimeSegment(buildDigest: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(buildDigest) && !buildDigest.includes(".."))
    return buildDigest;
  return `h-${createHash("sha256").update(buildDigest).digest("hex")}`;
}

export function localTerminalHostStagedBinaryPath(
  paths: LocalTerminalHostPaths,
  buildDigest: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return (platform === "win32" ? win32.join : join)(
    paths.runtimesDir,
    localTerminalHostRuntimeSegment(buildDigest),
    workspaceAgentBinaryName(platform === "win32" ? "win32" : "linux"),
  );
}

/** An explicit `BIGBUD_TERMINAL_HOST` value overrides the Settings toggle. */
export function terminalHostControlledByEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = environment.BIGBUD_TERMINAL_HOST;
  return value === "1" || value === "0";
}
