import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PrivateDirs,
  type PrivateLaunch,
  pinPrivateExecutable,
  privateDirs,
  privateLaunch,
} from "../../../workspace-access/WorkspaceNativeSandbox.launch.ts";
import { PI_LINUX_ELECTRON } from "../../../workspace-access/WorkspaceNativeSandbox.linux.ts";
import { LINUX_PAYLOAD_DIR } from "../../../workspace-access/WorkspaceNativeSandbox.linux.payload.ts";
import { privatePiPort, refused, stageSdk } from "./Adapter.destination.sdk.ts";

/**
 * What Electron's Node mode loads from beside its own executable (found through
 * `/proc/self/exe`): ICU data, the V8 snapshots and the media library its loader
 * resolves through `$ORIGIN`. Never `resources/` or `app.asar`.
 */
export const piElectronCompanions = [
  "icudtl.dat",
  "snapshot_blob.bin",
  "v8_context_snapshot.bin",
  "libffmpeg.so",
] as const;

const SDK_DIR = `${LINUX_PAYLOAD_DIR}/sdk`;

export function piLinuxEnv(dirs: PrivateDirs) {
  return {
    ELECTRON_RUN_AS_NODE: "1",
    LANG: "C",
    PI_PACKAGE_DIR: SDK_DIR,
    PI_CODING_AGENT_DIR: dirs.state,
    PI_OFFLINE: "1",
    DO_NOT_TRACK: "1",
  };
}

/**
 * Private Pi on Linux runs the desktop app's own pinned Electron in Node mode. A
 * headless backend (plain Node) has no qualified runtime and is refused.
 */
export async function resolveLinuxPrivatePi(project: string, endpoint: string) {
  const port = privatePiPort(project, endpoint);
  if (process.versions.electron !== PI_LINUX_ELECTRON || process.env.ELECTRON_RUN_AS_NODE !== "1")
    refused();
  const binary = pinPrivateExecutable(process.execPath, await realpath(project), "linux");
  if (!binary) refused();
  return { binary, port };
}

const prepareSdk = async (context: { readonly dir: string }) => {
  const root = join(context.dir, "sdk");
  await mkdir(root, { mode: 0o700 });
  await stageSdk(root);
  return [];
};

/** Spawns the staged SDK entry under the Linux launcher; `qualify` runs it with no model channel. */
export async function spawnLinuxPrivatePi(
  project: string,
  endpoint: string,
  signal: AbortSignal,
  qualify = false,
) {
  const { binary, port } = await resolveLinuxPrivatePi(project, endpoint);
  signal.throwIfAborted();
  const state = await mkdtemp(join(await realpath(tmpdir()), "bb-pi-"));
  const remove = () => rm(state, { recursive: true, force: true, maxRetries: 3 });
  let launch: PrivateLaunch | undefined;
  try {
    launch = await privateLaunch(
      {
        provider: "pi",
        binary,
        state,
        args: ["--no-addons", "--max-old-space-size=256", `${SDK_DIR}/entry.mjs`],
        env: piLinuxEnv(privateDirs(state, "linux")),
        port: qualify ? undefined : port,
        companions: piElectronCompanions,
        prepare: prepareSdk,
      },
      "linux",
    );
    signal.throwIfAborted();
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      stdio: "pipe",
      env: launch.env,
    });
    const kill = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.once("error", kill);
    child.stdin.on("error", kill);
    child.stderr.resume();
    signal.addEventListener("abort", kill, { once: true });
    const started = launch;
    return {
      child,
      async close() {
        signal.removeEventListener("abort", kill);
        kill();
        await closed;
        await started.release();
        await remove();
      },
    };
  } catch (error) {
    await launch?.release();
    await remove();
    throw error;
  }
}
