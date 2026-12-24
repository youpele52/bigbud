import {
  type PrivateDirs,
  type PrivateLaunch,
  pinPrivateExecutable,
  privateDirs,
  privateLaunch,
} from "../../../workspace-access/WorkspaceNativeSandbox.launch.ts";
import { hostIsolationSupported } from "../../../workspace-access/WorkspaceRouteSupport.ts";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { resolveCommandPath } from "../../../utils/commandPath.ts";
import { CLAUDE_AGENT_SDK_VERSION } from "./Adapter.sdk.ts";

export const isolatedClaudeVersion = "2.1.353";
function privateEnvironment(dirs: PrivateDirs) {
  return {
    HOME: dirs.home,
    TMPDIR: dirs.tmp,
    CLAUDE_CODE_TMPDIR: dirs.tmp,
    CLAUDE_TMPDIR: dirs.tmp,
    CLAUDE_CONFIG_DIR: dirs.state,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: dirs.state,
    XDG_CONFIG_HOME: dirs.state,
    XDG_CACHE_HOME: dirs.state,
    PATH: "/usr/bin:/bin",
    LC_ALL: "C",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    CLAUDE_CODE_SIMPLE: "1",
    ENABLE_TOOL_SEARCH: "false",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  };
}

/** The private Claude launch for this platform; the SDK's own arguments are appended. */
const launchFor = (
  binary: string,
  state: string,
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  port?: string,
) =>
  privateLaunch({ provider: "claudeAgent", binary, state, args, env, port, executableMap: true });

export interface ClaudeSandbox {
  readonly binary: string;
  readonly port: string;
}

export async function qualifyClaudeSandbox(
  binaryPath: string,
  endpoint: string,
  cwd: string,
): Promise<ClaudeSandbox> {
  const url = new URL(endpoint);
  if (
    !hostIsolationSupported("claudeAgent") ||
    CLAUDE_AGENT_SDK_VERSION !== "0.3.352" ||
    !url.port ||
    endpoint !== `http://127.0.0.1:${url.port}` ||
    !isAbsolute(cwd)
  ) {
    throw new Error(
      "Isolated Claude requires a qualified provider sandbox, a local project and a trusted loopback Messages endpoint.",
    );
  }
  const executable = resolveCommandPath(binaryPath);
  if (!executable || !isAbsolute(executable)) throw new Error("Missing native Claude executable.");
  const binary = pinPrivateExecutable(executable, await realpath(cwd));
  if (!binary) throw new Error("Untrusted native Claude executable.");
  const state = await mkdtemp(join(await realpath(tmpdir()), "claude-qualify-"));
  let launch: PrivateLaunch | undefined;
  try {
    launch = await launchFor(binary, state, privateEnvironment(privateDirs(state)), ["--version"]);
    const { stdout } = await promisify(execFile)(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: launch.env,
      timeout: 5000,
      maxBuffer: 16384,
      killSignal: "SIGKILL",
    });
    if (stdout.trim() !== `${isolatedClaudeVersion} (Claude Code)`)
      throw new Error("Unqualified native Claude version.");
    return { binary, port: url.port };
  } finally {
    await launch?.release();
    await rm(state, { recursive: true, force: true });
  }
}

export async function privateClaudeProcess(runtime: ClaudeSandbox, signal: AbortSignal) {
  const { binary, port } = runtime;
  if (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535)
    throw new Error("Invalid private endpoint.");
  const root = await mkdtemp(join(await realpath(tmpdir()), "claude-turn-"));
  const dirs = privateDirs(root);
  const env = {
    ...privateEnvironment(dirs),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    // Bare mode requires a nonempty value even for an unauthenticated loopback fixture.
    ANTHROPIC_API_KEY: "offline-placeholder",
  };
  let launch: PrivateLaunch;
  try {
    // The SDK's arguments are known only at spawn time; they follow the launch's own.
    launch = await launchFor(binary, root, env, [], port);
  } catch (error) {
    await rm(root, { force: true, recursive: true, maxRetries: 3 });
    throw error;
  }
  let child: ChildProcessWithoutNullStreams | undefined;
  let closed: Promise<void> | undefined;
  const kill = () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  signal.addEventListener("abort", kill, { once: true });
  return {
    /** The working folder as Claude itself reports it. */
    cwd: dirs.state,
    env,
    alive: () =>
      !signal.aborted &&
      child !== undefined &&
      !child.killed &&
      child.exitCode === null &&
      child.signalCode === null,
    spawnClaudeCodeProcess: ({ command, args }: SpawnOptions) => {
      signal.throwIfAborted();
      if (
        child ||
        command !== binary ||
        ![
          "--bare",
          "--tools=",
          "--strict-mcp-config",
          "--setting-sources=",
          "--disable-slash-commands",
          "--no-session-persistence",
          "--permission-mode=dontAsk",
          "--permission-prompts=none",
        ].every((flag) => args.includes(flag))
      ) {
        throw new Error("Refused an unqualified Claude launch.");
      }
      child = spawn(launch.command, [...launch.args, ...args], {
        cwd: launch.cwd,
        env: launch.env,
        stdio: "pipe",
      });
      child.stderr.resume();
      closed = new Promise<void>((resolve) => child!.once("close", () => resolve()));
      return child;
    },
    dispose: async () => {
      signal.removeEventListener("abort", kill);
      kill();
      await closed;
      await launch.release();
      await rm(root, { force: true, recursive: true, maxRetries: 3 });
    },
  };
}
