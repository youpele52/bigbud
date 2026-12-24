import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { openModelChannel } from "./WorkspaceNativeSandbox.linux.channel.ts";
import type { ReadOnlyBind } from "./WorkspaceNativeSandbox.linux.libraries.ts";
import {
  type LinuxPayloadContext,
  type LinuxPayloadPrepare,
  stageLinuxPayload,
} from "./WorkspaceNativeSandbox.linux.payload.ts";
import { linuxSandboxState } from "./WorkspaceNativeSandbox.linux.probe.ts";

/** How the provider sees its private folders inside the Linux sandbox (fixed by the launcher). */
export const linuxInsideDirs = { state: "/state", home: "/state/home", tmp: "/state/tmp" } as const;

/** The launcher's own `--env` rules: it sets HOME, TMPDIR and PATH itself and refuses `LD_*`. */
const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/u;
const PREPARE_TIMEOUT_MS = 120_000;

export interface LinuxLaunchRequest {
  readonly name: string;
  readonly binary: string;
  /** Host folder for the launcher's `--state`; `data/` inside it is the sandbox's `/state`. */
  readonly state: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly port?: string | undefined;
  /** Extra payload preparation, given a way to run the staged program once offline. */
  readonly prepare?: (context: LinuxPrepareContext) => Promise<readonly string[]>;
  /** File names in the executable's folder, staged beside it. */
  readonly companions?: readonly string[];
}

export interface LinuxPrepareContext extends LinuxPayloadContext {
  /** Runs the staged program once in the sandbox, with no model channel, and returns its host `/state` folder. */
  readonly run: (
    args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) => Promise<{ readonly data: string; readonly dispose: () => Promise<void> }>;
}

function refused(detail: string): never {
  throw new Error(`The Linux sandbox refused this launch: ${detail}.`);
}

/** The installed launcher, set by the desktop app. Only an absolute, normalized path counts. */
export function linuxLauncher(env: NodeJS.ProcessEnv = process.env) {
  const binary = env.BIGBUD_LINUX_SANDBOX_BINARY?.trim();
  return binary && isAbsolute(binary) && normalize(binary) === binary ? binary : undefined;
}

function envFlags(env: Readonly<Record<string, string>>) {
  const flags: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    // The launcher fixes these itself; a provider may only restate the same locations.
    if (key === "PATH") continue;
    if (key === "HOME" || key === "TMPDIR") {
      if (value !== (key === "HOME" ? linuxInsideDirs.home : linuxInsideDirs.tmp))
        refused(`${key} must be the sandbox's own folder`);
      continue;
    }
    if (!ENV_KEY.test(key) || key.startsWith("LD_") || value.includes("\0"))
      refused("invalid environment");
    flags.push("--env", `${key}=${value}`);
  }
  return flags;
}

const bindFlags = (binds: readonly ReadOnlyBind[]) =>
  binds.flatMap((bind) => ["--ro-bind", `${bind.host}=${bind.inside}`]);

function validPort(port: string | undefined) {
  if (port !== undefined && (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535))
    throw new Error("Invalid isolated provider port");
  return port;
}

function launcherArgs(
  payload: LinuxPayloadContext,
  state: string,
  channel: { socket: string; port: string } | undefined,
  env: Readonly<Record<string, string>>,
  args: readonly string[],
) {
  return [
    "run",
    "--payload",
    payload.dir,
    "--state",
    state,
    ...(channel ? ["--model-socket", channel.socket, "--model-port", channel.port] : []),
    ...bindFlags(payload.binds),
    ...envFlags(env),
    "--",
    payload.program,
    ...args,
  ];
}

/** One offline run of the staged program for payload preparation (for example, unpacking). */
const runOnce =
  (launcher: string, payload: LinuxPayloadContext) =>
  async (args: readonly string[], env: Readonly<Record<string, string>>) => {
    const state = await mkdtemp(join(await realpath(tmpdir()), "bigbud-linux-prepare-"));
    const dispose = () => rm(state, { recursive: true, force: true, maxRetries: 3 });
    try {
      await new Promise<void>((resolve) => {
        execFile(
          launcher,
          launcherArgs(payload, state, undefined, env, args),
          {
            cwd: state,
            env: {},
            timeout: PREPARE_TIMEOUT_MS,
            killSignal: "SIGKILL",
            maxBuffer: 1 << 20,
          },
          // The caller checks what the run produced; its exit status alone proves nothing.
          () => resolve(),
        );
      });
      return { data: join(state, "data"), dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  };

/**
 * Wraps a pinned executable for the Linux launcher (`crates/bigbud-linux-sandbox`).
 * Refuses unless the launcher is installed and its qualification probe passed on this
 * host. The returned command runs the program from a staged, read-only payload with
 * the launcher's empty environment plus `env`, and, with a port, one model channel.
 */
export async function linuxPrivateLaunch(request: LinuxLaunchRequest) {
  const launcher = linuxLauncher();
  const probe = linuxSandboxState();
  if (!launcher || probe.kind !== "probed" || !probe.qualified)
    refused("the launcher is not qualified");
  const port = validPort(request.port);
  if (!isAbsolute(request.state) || !statSync(request.state).isDirectory())
    refused("missing state folder");
  const prepare: LinuxPayloadPrepare | undefined = request.prepare
    ? (context) => request.prepare!({ ...context, run: runOnce(launcher, context) })
    : undefined;
  const payload = await stageLinuxPayload({
    binary: request.binary,
    name: request.name,
    ...(prepare ? { prepare } : {}),
    ...(request.companions ? { companions: request.companions } : {}),
  });
  try {
    await mkdir(join(request.state, "data"), { recursive: true, mode: 0o700 });
    const socket = join(request.state, "model.sock");
    // Validate everything before the channel opens, so a refusal leaves nothing listening.
    const args = launcherArgs(
      payload,
      request.state,
      port ? { socket, port } : undefined,
      request.env,
      request.args,
    );
    const channel = port ? await openModelChannel(socket, Number(port)) : undefined;
    let released = false;
    return {
      command: launcher,
      args,
      // The launcher starts the program with an empty environment; nothing is inherited.
      env: {},
      cwd: request.state,
      release: async () => {
        if (released) return;
        released = true;
        payload.release();
        await channel?.close();
      },
    };
  } catch (error) {
    payload.release();
    throw error;
  }
}
