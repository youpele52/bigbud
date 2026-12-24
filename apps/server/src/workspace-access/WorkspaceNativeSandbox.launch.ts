import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { join } from "node:path";
import { darwinPrivateLaunch, nativeExecutable } from "./WorkspaceNativeSandbox.darwin.ts";
import { linuxNativeExecutable } from "./WorkspaceNativeSandbox.linux.elf.ts";
import {
  type LinuxPrepareContext,
  linuxInsideDirs,
  linuxPrivateLaunch,
} from "./WorkspaceNativeSandbox.linux.launch.ts";

export type { LinuxPrepareContext };

/**
 * A provider's private folders. `host` is where the server writes files the provider
 * reads at start (for example a config file); `state`, `home` and `tmp` are the same
 * folders as the provider sees them. On macOS they are all the host state folder; on
 * Linux the launcher mounts `host` at `/state`.
 */
export interface PrivateDirs {
  readonly host: string;
  readonly state: string;
  readonly home: string;
  readonly tmp: string;
}

export interface PrivateLaunchRequest {
  readonly provider: WorkspaceIsolationProvider;
  /** A pinned executable from {@link pinPrivateExecutable}. */
  readonly binary: string;
  /** An empty host folder owned by the caller, removed by the caller after the process ends. */
  readonly state: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** The single loopback model port, or none for an offline run. */
  readonly port?: string | undefined;
  /** macOS only: the program maps its own executable pages (Seatbelt `file-map-executable`). */
  readonly executableMap?: boolean | undefined;
  /** Linux only: provider files added to the staged payload (see `LinuxPrepareContext`). */
  readonly prepare?: ((context: LinuxPrepareContext) => Promise<readonly string[]>) | undefined;
  /** Linux only: file names in the executable's folder that it loads from beside itself. */
  readonly companions?: readonly string[] | undefined;
}

/** What to spawn. `args` end with the program's own arguments, so callers may append more. */
export interface PrivateLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd: string;
  /** Closes the model channel and releases the staged payload; call after the process ends. */
  readonly release: () => Promise<void>;
}

/** Program names inside a Linux payload; Pi runs the desktop app's own Electron in Node mode. */
const linuxPrograms: Record<WorkspaceIsolationProvider, string> = {
  codex: "codex",
  claudeAgent: "claude",
  copilot: "copilot",
  pi: "electron",
};

function unsupported(platform: NodeJS.Platform): never {
  throw new Error(`No private provider launcher exists for the ${platform} platform.`);
}

export function privateDirs(
  state: string,
  platform: NodeJS.Platform = process.platform,
): PrivateDirs {
  return platform === "linux"
    ? { host: join(state, "data"), ...linuxInsideDirs }
    : { host: state, state, home: state, tmp: state };
}

/** The platform's executable pin; undefined refuses the executable. */
export function pinPrivateExecutable(
  path: string,
  project: string,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform === "darwin") return nativeExecutable(path, project);
  if (platform === "linux") return linuxNativeExecutable(path, project);
  return undefined;
}

/** A launch that needs no staging (macOS only); every other platform refuses. */
export function privateLaunchSync(
  request: PrivateLaunchRequest,
  platform: NodeJS.Platform = process.platform,
): PrivateLaunch {
  if (platform !== "darwin") unsupported(platform);
  return darwinPrivateLaunch(request);
}

/** Wraps `binary` + `args` + `env` for this platform's provider sandbox, or refuses. */
export async function privateLaunch(
  request: PrivateLaunchRequest,
  platform: NodeJS.Platform = process.platform,
): Promise<PrivateLaunch> {
  if (platform === "darwin") return darwinPrivateLaunch(request);
  if (platform !== "linux") unsupported(platform);
  return linuxPrivateLaunch({
    name: linuxPrograms[request.provider],
    binary: request.binary,
    state: request.state,
    args: request.args,
    env: request.env,
    port: request.port,
    ...(request.prepare ? { prepare: request.prepare } : {}),
    ...(request.companions ? { companions: request.companions } : {}),
  });
}
